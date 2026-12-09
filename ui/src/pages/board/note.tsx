import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Mark } from '../../kit/index.ts';
import {
  breakLine, joinBackward, joinForward, lineAt, noteLines, restCap, toggleCheck,
  type NoteEdit, type NoteLineKind, type NoteTie,
} from './note-text.ts';

const TICK = 'M3.6 7.3l2.2 2.2 4.6-4.9';
const MARKERS: Record<NoteLineKind, string> = {title:'', text:'', item:'- ', check:'[ ] ', done:'[x] '};

/** A note at rest: the same lines the writer paints, with boxes that tick in place. A box is a key the pointer
 *  presses; in a `picture` of the note (the idea bin's miniature, itself a key) it is only drawn. */
export function NoteLines({text, tick, picture = false}: {text: string; tick?: (line: number) => void; picture?: boolean}) {
  return <>{noteLines(text).map((line, i) => {
    const ticked = line.kind === 'done' && <svg viewBox="0 0 14 14"><path d={TICK}/></svg>;
    return <div key={i} class="pb-note-line" data-kind={line.kind} data-gap={line.gap}>
      {(line.kind === 'check' || line.kind === 'done') && (picture
        ? <i class="pb-note-box" aria-hidden="true">{ticked}</i>
        : <button type="button" class="pb-note-box" role="checkbox" aria-checked={line.kind === 'done'} aria-label={line.content}
          aria-disabled={!tick || undefined} tabIndex={-1} onMouseDown={e => e.preventDefault()}
          onPointerDown={tick && (e => { e.preventDefault(); e.stopPropagation(); tick(i); })}>{ticked}</button>)}
      {line.content || <br/>}
    </div>;
  })}</>;
}

function paint(root: HTMLElement, text: string) {
  root.replaceChildren(...noteLines(text).map(line => {
    const div = document.createElement('div');
    div.className = 'pb-note-line';
    div.dataset.kind = line.kind;
    div.dataset.gap = String(line.gap);
    if (line.kind === 'check' || line.kind === 'done') {
      const box = document.createElement('button');
      box.type = 'button';
      box.className = 'pb-note-box';
      box.tabIndex = -1;
      box.contentEditable = 'false';
      box.setAttribute('role', 'checkbox');
      box.setAttribute('aria-checked', String(line.kind === 'done'));
      if (line.kind === 'done') box.innerHTML = `<svg viewBox="0 0 14 14"><path d="${TICK}"/></svg>`;
      div.append(box);
    }
    div.append(line.content ? document.createTextNode(line.content) : document.createElement('br'));
    return div;
  }));
  root.toggleAttribute('data-empty', !text);
}

/** The DOM still has the lines `text` paints, so the browser's own edit needs no repaint. */
function painted(root: HTMLElement, text: string) {
  const lines = noteLines(text), rows = root.childNodes;
  return rows.length === lines.length && lines.every((line, i) => {
    const row = rows[i];
    return row instanceof HTMLElement && row.dataset.kind === line.kind && row.dataset.gap === String(line.gap)
      && !!row.querySelector('.pb-note-box') === (line.kind === 'check' || line.kind === 'done');
  });
}

/** Rows of the editable text: each line element, or loose nodes the browser left between them. */
function rows(root: HTMLElement): Node[][] {
  const out: Node[][] = [];
  let loose: Node[] | undefined;
  for (const node of root.childNodes) {
    if (node instanceof HTMLDivElement) { loose = undefined; out.push([node]); }
    else if (node instanceof HTMLBRElement) { if (loose) loose = undefined; else out.push([]); }
    else { if (!loose) out.push(loose = []); loose.push(node); }
  }
  return out.length ? out : [[]];
}

function words(nodes: Node[], until?: {node: Node; offset: number}) {
  if (!nodes.length) return 0;
  const range = document.createRange();
  range.setStartBefore(nodes[0]!);
  if (until) range.setEnd(until.node, until.offset); else range.setEndAfter(nodes.at(-1)!);
  const part = range.cloneContents();
  part.querySelectorAll('.pb-note-box').forEach(box => box.remove());
  return part.textContent!.replace(/\n/g, '').length;
}

/** Read the text and the selection back from the editable lines. */
function read(root: HTMLElement) {
  const selection = getSelection();
  const ends = [selection?.anchorNode, selection?.focusNode].map((node, i) =>
    node && root.contains(node) ? {node, offset:i ? selection!.focusOffset : selection!.anchorOffset} : undefined);
  const lines: string[] = [];
  const offsets: (number | undefined)[] = [undefined, undefined];
  let at = 0;
  for (const nodes of rows(root)) {
    const row = nodes[0] instanceof HTMLDivElement ? nodes[0] : undefined;
    const marker = row ? MARKERS[row.dataset.kind as NoteLineKind] ?? '' : '';
    const content = words(nodes);
    ends.forEach((end, i) => {
      if (!end || offsets[i] !== undefined) return;
      const inside = nodes.some(n => n === end.node || n.contains(end.node));
      if (inside) offsets[i] = at + marker.length + Math.min(content, words(nodes, end));
    });
    const text = row ? [...row.childNodes].filter(n => !(n instanceof Element && n.classList.contains('pb-note-box')))
      .map(n => n.textContent).join('') : nodes.map(n => n.textContent).join('');
    lines.push(marker + text.replace(/\n/g, ''));
    at += marker.length + content + 1;
  }
  const text = lines.join('\n');
  const [a = text.length, f = a] = offsets;
  return {text, start:Math.min(a, f), end:Math.max(a, f)};
}

function place(root: HTMLElement, text: string, caret: number) {
  const {line, column} = lineAt(text, Math.max(0, Math.min(caret, text.length)));
  const row = root.children[line] as HTMLElement | undefined;
  if (!row) return;
  let left = Math.max(0, column - (MARKERS[row.dataset.kind as NoteLineKind] ?? '').length);
  const range = document.createRange();
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let target: {node: Node; offset: number} | undefined;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length;
    if (left <= length) { target = {node, offset:left}; break; }
    left -= length;
  }
  if (!target) {
    const br = [...row.childNodes].findIndex(n => n instanceof HTMLBRElement);
    target = {node:row, offset:br < 0 ? row.childNodes.length : br};
  }
  range.setStart(target.node, target.offset);
  range.collapse(true);
  const selection = getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
}

function pointIn(root: HTMLElement, x: number, y: number) {
  const doc = root.ownerDocument as Document & {caretPositionFromPoint?: (x: number, y: number) => {offsetNode: Node; offset: number} | null};
  const at = doc.caretPositionFromPoint?.(x, y);
  let range: Range | null = null;
  if (at) { range = document.createRange(); range.setStart(at.offsetNode, at.offset); }
  else range = doc.caretRangeFromPoint?.(x, y) ?? null;
  if (!range || !root.contains(range.startContainer)) return false;
  range.collapse(true);
  const selection = getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  return true;
}

/** The note in place while it is written: the same lines, an editable text that grows line by line. */
export function NoteWriter({text, point, change, end}: {
  text: string; point?: {x: number; y: number}; change: (text: string) => void; end: (how: 'escape' | 'away') => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const state = useRef({text, before:{text, caret:0}, last:0, undo:[] as NoteEdit[], redo:[] as NoteEdit[], composing:false});
  const apply = (edit: NoteEdit, history = true) => {
    const s = state.current, el = root.current!;
    if (history) { s.undo.push({text:s.text, caret:read(el).start}); s.redo = []; s.last = 0; }
    s.text = edit.text;
    paint(el, edit.text);
    place(el, edit.text, edit.caret);
    change(edit.text);
  };
  useLayoutEffect(() => {
    const el = root.current!;
    paint(el, text);
    el.focus({preventScroll:true});
    if (!point || !pointIn(el, point.x, point.y)) place(el, text, text ? text.length : 0);
  }, []);
  const step = (from: NoteEdit[], to: NoteEdit[]) => {
    const edit = from.pop();
    if (!edit) return;
    to.push({text:state.current.text, caret:read(root.current!).start});
    apply(edit, false);
  };
  return <div ref={root} class="pb-note-text" contentEditable role="textbox" aria-label="Note" aria-multiline="true"
    spellcheck={false}
    // A box is pressed, never focused: the keyboard stays in the text.
    onMouseDown={e => { if ((e.target as Element).closest('.pb-note-box')) e.preventDefault(); }}
    onPointerDown={e => {
      const box = (e.target as Element).closest('.pb-note-box');
      if (!box) return;
      // The repaint below takes the pressed box out of the page, so the board would take the press as one outside
      // the note: the press ends here, and the keyboard and the caret stay in the text.
      e.preventDefault();
      e.stopPropagation();
      const el = root.current!;
      const line = [...el.children].indexOf(box.parentElement!);
      const {start} = read(el);
      if (document.activeElement !== el) el.focus({preventScroll:true});
      apply({text:toggleCheck(state.current.text, line), caret:start});
    }}
    onKeyDown={e => {
      if (e.isComposing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape' || (e.key === 'Enter' && mod)) { e.preventDefault(); e.stopPropagation(); end('escape'); return; }
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault(); e.stopPropagation();
        const s = state.current;
        if (e.shiftKey) step(s.redo, s.undo); else step(s.undo, s.redo);
      }
    }}
    onCompositionStart={() => { state.current.composing = true; }}
    onCompositionEnd={() => { state.current.composing = false; }}
    onBeforeInput={e => {
      const s = state.current, el = root.current!;
      if (s.composing || e.isComposing) return;
      const {text, start, end: stop} = read(el);
      s.before = {text, caret:start};
      const kind = e.inputType;
      let edit: NoteEdit | undefined;
      if (kind === 'historyUndo' || kind === 'historyRedo') {
        e.preventDefault();
        if (kind === 'historyUndo') step(s.undo, s.redo); else step(s.redo, s.undo);
        return;
      }
      if (kind === 'insertParagraph' || kind === 'insertLineBreak') edit = breakLine(text, start, stop);
      else if (kind.startsWith('insertFrom') || (kind === 'insertReplacementText' && start !== stop)) {
        const data = (e.dataTransfer?.getData('text/plain') ?? e.data ?? '').replace(/\r\n?/g, '\n');
        edit = {text:text.slice(0, start) + data + text.slice(stop), caret:start + data.length};
      } else if (start !== stop && text.slice(start, stop).includes('\n')) {
        const data = kind.startsWith('insert') ? e.data ?? '' : '';
        edit = {text:text.slice(0, start) + data + text.slice(stop), caret:start + data.length};
      } else if (start === stop && kind.startsWith('delete') && kind.endsWith('Backward')) edit = joinBackward(text, start);
      else if (start === stop && kind.startsWith('delete') && kind.endsWith('Forward')) edit = joinForward(text, start);
      if (edit) { e.preventDefault(); apply(edit); }
    }}
    onInput={() => {
      const s = state.current, el = root.current!;
      if (s.composing) return;
      const {text, start} = read(el);
      if (!painted(el, text)) { paint(el, text); place(el, text, start); }
      el.toggleAttribute('data-empty', !text);
      if (text === s.text) return;
      const now = Date.now();
      if (now - s.last > 800) { s.undo.push(s.before); s.redo = []; }
      s.last = now;
      s.text = text;
      change(text);
    }}
    onFocusOut={e => {
      const next = e.relatedTarget as Node | null;
      if (next && !root.current!.contains(next)) end('away');
    }}/>;
}

/** Height of the first REST_LINES lines, measured in the note's own units. */
function measureCap(el: HTMLElement) {
  const scale = el.getBoundingClientRect().height / (el.offsetHeight || 1) || 1;
  const top = el.getBoundingClientRect().top;
  const boxes: {top: number; bottom: number}[] = [];
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node);
    for (const r of range.getClientRects()) boxes.push({top:(r.top - top) / scale, bottom:(r.bottom - top) / scale});
  }
  for (const br of el.querySelectorAll('br')) {
    const r = br.parentElement!.getBoundingClientRect();
    boxes.push({top:(r.top - top) / scale, bottom:(r.bottom - top) / scale});
  }
  return restCap(boxes);
}

/** One note on the board. Its maker's mark sits in the top corner when an agent wrote it. */
export function BoardNoteCard({id, text, maker, at, selected, writing, dragging, tie, tick}: {
  id: string; text: string; maker: string; at: {x: number; y: number}; selected: boolean; writing?: ComponentChildren;
  dragging?: boolean; tie?: NoteTie; tick?: (line: number) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const [cap, setCap] = useState<number>();
  const open = selected || !!writing;
  useLayoutEffect(() => {
    if (open || !body.current) { setCap(undefined); return; }
    setCap(measureCap(body.current));
  }, [text, open]);
  const agent = maker !== 'you';
  return <div class="pb-note" data-fits data-note-id={id} data-maker={maker} data-selected={selected || undefined}
    data-writing={writing ? '' : undefined} data-dragging={dragging || undefined} data-capped={cap !== undefined || undefined}
    style={{left:at.x + 'px', top:at.y + 'px', '--cap':cap === undefined ? undefined : cap + 'px'}}>
    {tie && <i class="pb-note-tie" aria-hidden="true" style={{left:tie.x - at.x + 'px', top:tie.y - at.y + 'px', width:tie.length + 'px',
      transform:`rotate(${tie.angle}rad)`}}>{tie.end && <b/>}</i>}
    {agent && <span class="pb-note-mark"><Mark maker={maker} size={16}/></span>}
    {writing ?? <div ref={body} class="pb-note-text">
      <NoteLines text={text} tick={tick}/></div>}
  </div>;
}
