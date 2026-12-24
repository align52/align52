// What a find in a terminal shows (terminal-find.tsx): every line of the terminal's buffer that holds the text, once,
// with the places the text stands in it; which match is the current one; where a match is drawn on the screen's cells;
// and how a line reads in the list under the field.

/** A row of a terminal's buffer as xterm.js has it: whether it continues the row above, its text, and its cells. */
export interface Row {
  readonly isWrapped: boolean;
  readonly length: number;
  translateToString(trimRight?: boolean): string;
  getCell(x: number): { getChars(): string; getWidth(): number } | undefined;
}
export interface Rows { readonly length: number; getLine(y: number): Row | undefined }

/** A line of output: the rows from `row` up to `end` joined into one text, and the offsets where the query stands in it. */
export type Line = { row: number; end: number; text: string; hits: number[] };
/** One match: its line in `lines` and its offset in that line's text. */
export type Match = { line: number; at: number };
export type Found = { query: string; exact: boolean; lines: Line[]; matches: Match[] };
export const NONE: Found = { query: '', exact: false, lines: [], matches: [] };

/** The most matches a find keeps: the latest ones, nearest the end of the output, where the person usually is. */
export const CAP = 500;

/** A query with a capital letter matches its case, unless the person turned Aa off. */
export const capital = (query: string) => query !== query.toLowerCase();
export const exactCase = (query: string, loose: boolean) => capital(query) && !loose;

const pattern = (query: string, exact: boolean) => new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), exact ? 'g' : 'gi');

/** The first row of the line that row `y` belongs to. */
export function lineStart(rows: Rows, y: number) {
  while (y > 0 && rows.getLine(y)?.isWrapped) y--;
  return y;
}

/** Every line that holds `query`, read from the end of the buffer back until `cap` matches are found, in buffer order.
 *  A line that wraps is one line, so a match across the wrap is found and the line is listed once. */
export function collect(rows: Rows, query: string, exact: boolean, cap = CAP): Found {
  if (!query) return NONE;
  const re = pattern(query, exact), lines: Line[] = [];
  let count = 0;
  for (let end = rows.length; end > 0 && count < cap;) {
    const row = lineStart(rows, end - 1);
    let text = '';
    for (let y = row; y < end; y++) text += rows.getLine(y)?.translateToString(y === end - 1) ?? '';
    const hits: number[] = [];
    re.lastIndex = 0;
    for (let m: RegExpExecArray | null; (m = re.exec(text));) hits.push(m.index);
    if (hits.length) {
      const kept = hits.slice(Math.max(0, hits.length - (cap - count)));
      lines.push({ row, end, text, hits: kept });
      count += kept.length;
    }
    end = row;
  }
  lines.reverse();
  return { query, exact, lines, matches: lines.flatMap((l, line) => l.hits.map((at) => ({ line, at }))) };
}

/** Where a match stands in the buffer, comparable across finds: its line's first row and its offset in the line. */
export type Place = { row: number; at: number };
export function placeOf(found: Found, index: number): Place | null {
  const m = found.matches[index];
  return m ? { row: found.lines[m.line]!.row, at: m.at } : null;
}

/** The first match at or after `place`, else the last one; -1 without matches. A find starts at the top of the view
 *  and, while its text is typed or the output grows, stays at the match it showed or the next one after it. */
export function from(found: Found, place: Place): number {
  const { lines, matches } = found;
  if (!matches.length) return -1;
  const i = matches.findIndex((m) => { const row = lines[m.line]!.row; return row > place.row || (row === place.row && m.at >= place.at); });
  return i < 0 ? matches.length - 1 : i;
}

/** The match `by` steps from `index`, round the ends. */
export const step = (index: number, count: number, by: number) => (count ? (((index + by) % count) + count) % count : -1);

/** The first match of a line in the list. */
export const firstOf = (found: Found, line: number) => found.matches.findIndex((m) => m.line === line);

/** The cells a match is drawn on: one piece per row it covers. A wide character is one character on two cells. */
export function cells(rows: Rows, line: Line, at: number, length: number) {
  const out: { row: number; col: number; width: number }[] = [];
  let offset = 0;
  for (let y = line.row; y < line.end && offset < at + length; y++) {
    const r = rows.getLine(y);
    if (!r) break;
    for (let x = 0; x < r.length && offset < at + length; x++) {
      const cell = r.getCell(x), w = cell ? cell.getWidth() : 1;
      if (!w) continue;
      const n = (cell?.getChars() || ' ').length;
      if (offset + n > at) {
        const last = out[out.length - 1];
        if (last?.row === y) last.width = x + w - last.col;
        else out.push({ row: y, col: x, width: w });
      }
      offset += n;
    }
  }
  return out;
}

/** The indent and the marks an agent draws before its words (⏺, ⎿, box lines, bullets), which a listed line leaves out. */
const LEAD = /^[\s•›⎿⏺─-➿]*/;
/** How much of a line a listed row keeps after where it starts: more than a row can show. */
const KEEP = 240;

/** A line as its row in the list reads: without its indent and leading marks, and where its first match stands
 *  further in than `room` characters, from shortly before it behind an ellipsis; each match its own part. */
export function excerpt(line: Line, length: number, room = 32, selected?: number) {
  const first = selected ?? line.hits[0] ?? 0;
  let start = Math.min(LEAD.exec(line.text)![0].length, first);
  const cut = first - start > room;
  if (cut) start = first - Math.floor(room / 2);
  const stop = Math.max(start + KEEP, first + length);
  const parts: { text: string; hit: boolean; current?: true }[] = [];
  let at = start;
  for (const h of line.hits) {
    if (h + length <= start) continue;
    if (h >= stop) break;
    if (h > at) parts.push({ text: line.text.slice(at, h), hit: false });
    parts.push({ text: line.text.slice(Math.max(h, at), h + length), hit: true, ...(h === selected ? { current: true } : {}) });
    at = h + length;
  }
  if (at < stop) parts.push({ text: line.text.slice(at, stop).trimEnd(), hit: false });
  return { cut, parts: parts.filter((p) => p.text) };
}
