// A note is a piece of text. Its first line is the title; below it, a line starting "- " is a list item,
// "[ ] " a box to tick and "[x] " a ticked box. Every other line is a paragraph.

export type NoteLineKind = 'title' | 'text' | 'item' | 'check' | 'done';

export interface NoteLine {
  kind: NoteLineKind;
  /** What the line says after its marker. */
  content: string;
  /** The marker as written: '', '- ', '[ ] ' or '[x] '. */
  marker: string;
  /** Space above the line: after the title, between blocks, none inside a list. */
  gap: 0 | 2 | 10;
}

/** Lines a note shows whole at rest; a longer note shows this many with the last one fading. */
export const REST_LINES = 14;

const MARKER = /^(- |\[ \] |\[[xX]\] )/;

function kindOf(marker: string): NoteLineKind {
  if (marker === '- ') return 'item';
  if (marker === '[ ] ') return 'check';
  if (marker) return 'done';
  return 'text';
}

const family = (kind: NoteLineKind) => kind === 'done' ? 'check' : kind;

export function noteLines(text: string): NoteLine[] {
  const raw = text.replace(/\r\n?/g, '\n').split('\n');
  const lines: NoteLine[] = [];
  raw.forEach((line, index) => {
    if (index === 0) { lines.push({kind:'title', content:line, marker:'', gap:0}); return; }
    const marker = MARKER.exec(line)?.[0] ?? '';
    const kind = kindOf(marker);
    const before = lines[index - 1]!;
    const listed = kind !== 'text' && family(before.kind) === family(kind);
    lines.push({kind, content:line.slice(marker.length), marker, gap:before.kind === 'title' ? 2 : listed ? 0 : 10});
  });
  return lines;
}

export const noteTitle = (text: string) => text.replace(/\r\n?/g, '\n').split('\n').map(l => l.trim()).find(Boolean) ?? '';

/** Text as the service keeps it: no blank lines around it, no spaces at line ends. */
export function noteText(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(l => l.trimEnd());
  while (lines.length && !lines[0]) lines.shift();
  while (lines.length && !lines.at(-1)) lines.pop();
  return lines.join('\n');
}

/** Tick or untick the box on one line, leaving every other character in place. */
export function toggleCheck(text: string, line: number): string {
  const lines = text.split('\n');
  const at = lines[line];
  if (line === 0 || at === undefined) return text;
  if (at.startsWith('[ ] ')) lines[line] = '[x] ' + at.slice(4);
  else if (/^\[[xX]\] /.test(at)) lines[line] = '[ ] ' + at.slice(4);
  return lines.join('\n');
}

/** Where each line starts in the text, for mapping a caret between the text and its lines. */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return starts;
}

/** Return the line and the column within it for an offset in the text. */
export function lineAt(text: string, offset: number): {line: number; column: number} {
  const starts = lineStarts(text);
  let line = 0;
  while (line + 1 < starts.length && starts[line + 1]! <= offset) line++;
  return {line, column:offset - starts[line]!};
}

export interface NoteEdit { text: string; caret: number }

/** Enter: a new line that keeps the list going; on an empty item it ends the list instead. */
export function breakLine(text: string, start: number, end = start): NoteEdit {
  const {line, column} = lineAt(text, start);
  const info = noteLines(text)[line]!;
  if (start === end && info.kind !== 'title' && info.kind !== 'text' && !info.content.trim() && column >= info.marker.length) {
    const from = lineStarts(text)[line]!;
    return {text:text.slice(0, from) + text.slice(from + info.marker.length), caret:from};
  }
  const carry = info.kind === 'item' ? '- ' : info.kind === 'check' || info.kind === 'done' ? '[ ] ' : '';
  const insert = '\n' + (column >= info.marker.length ? carry : '');
  return {text:text.slice(0, start) + insert + text.slice(end), caret:start + insert.length};
}

/** Backspace at the start of a line's words: drop its marker, or join it to the line above. */
export function joinBackward(text: string, offset: number): NoteEdit | undefined {
  const {line, column} = lineAt(text, offset);
  const info = noteLines(text)[line]!;
  const from = lineStarts(text)[line]!;
  if (column > info.marker.length) return;
  if (info.marker) return {text:text.slice(0, from) + text.slice(from + info.marker.length), caret:from};
  if (line === 0) return {text, caret:0};
  return {text:text.slice(0, from - 1) + text.slice(from), caret:from - 1};
}

/** Delete at the end of a line: the next line's words join this one, without their marker. */
export function joinForward(text: string, offset: number): NoteEdit | undefined {
  const {line} = lineAt(text, offset);
  const starts = lineStarts(text);
  const next = starts[line + 1];
  if (next === undefined || offset !== next - 1) return;
  const marker = noteLines(text)[line + 1]!.marker;
  return {text:text.slice(0, offset) + text.slice(next + marker.length), caret:offset};
}

/** Given the note's visual line boxes from the top of its text, the height to show at rest, or none to show it whole. */
export function restCap(lines: readonly {top: number; bottom: number}[], max = REST_LINES): number | undefined {
  const rows: {top: number; bottom: number}[] = [];
  for (const box of [...lines].sort((a, b) => a.top - b.top)) {
    const last = rows.at(-1);
    if (last && box.top < last.bottom - 2) last.bottom = Math.max(last.bottom, box.bottom);
    else rows.push({...box});
  }
  return rows.length > max ? rows[max - 1]!.bottom : undefined;
}

/** A straight line from a note to the tile of the element it is on, drawn from the note's side. */
export type NoteTie = {x: number; y: number; length: number; angle: number; end: boolean};

/** The tie from a note to the element it is on: a straight line between the two boxes. A piece's tie ends inside the
 *  page's tile in a small square. */
export function noteTie(note: {x: number; y: number; w: number; h: number}, tile: {x: number; y: number; w: number; h: number},
  piece: boolean): NoteTie | undefined {
  const into = piece ? 18 : 0, y = note.y + 24;
  if (y >= tile.y && y <= tile.y + tile.h) {
    if (note.x >= tile.x + tile.w) return {x:note.x, y, length:note.x - tile.x - tile.w + into, angle:Math.PI, end:piece};
    if (note.x + note.w <= tile.x) {
      const x = note.x + note.w;
      return {x, y, length:tile.x + into - x, angle:0, end:piece};
    }
  }
  const a = {x:note.x + note.w / 2, y:note.y + note.h / 2}, b = {x:tile.x + tile.w / 2, y:tile.y + tile.h / 2};
  const dx = b.x - a.x, dy = b.y - a.y;
  const exit = (box: {w: number; h: number}) => {
    const tx = dx ? box.w / 2 / Math.abs(dx) : Infinity, ty = dy ? box.h / 2 / Math.abs(dy) : Infinity;
    return Math.min(tx, ty);
  };
  const from = exit(note), to = 1 - exit(tile);
  if (to <= from) return;
  const length = Math.hypot(dx, dy);
  const extra = into / (length || 1);
  return {x:a.x + dx * from, y:a.y + dy * from, length:length * (to + extra - from), angle:Math.atan2(dy, dx), end:piece};
}
