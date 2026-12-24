import type { BoardNote } from '../../../../core/proto/protocol.ts';
import type { PagesCaller } from '../person/store.ts';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { FieldSurface, measureLineWidth, measureMultilineWidth } from '../../kit/field.tsx';
import type { Tool } from '../../kit/index.ts';
import {
  breakLine, joinBackward, joinForward, lineAt, noteLines, noteText, toggleCheck,
  type NoteEdit, type NoteLineKind,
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

function measureNote(content: HTMLElement, font: string, innerWidth: number) {
  if (content.hasAttribute('data-empty')) {
    return { empty: true, width: measureLineWidth('Title', font) };
  }
  const rows = [...content.children] as HTMLElement[];
  if (!rows.length) return { empty: true, width: measureLineWidth('Title', font) };
  let widest = 0;
  const boldFont = rows.length > 1
    ? (/\b\d{3}\b/.test(font) ? font.replace(/\b\d{3}\b/, '600') : `600 ${font}`)
    : font;
  for (const row of rows) {
    const kind = row.dataset.kind;
    const indent = kind === 'item' || kind === 'check' || kind === 'done' ? 22 : 0;
    const text = row.textContent ?? '';
    const lineFont = kind === 'title' && rows.length > 1 ? boldFont : font;
    const w = indent + measureMultilineWidth(text, lineFont, Math.max(0, innerWidth - indent));
    if (w > widest) widest = w;
    if (widest >= innerWidth) return { empty: false, width: innerWidth };
  }
  return { empty: false, width: widest };
}

/** The note in place while it is written: the same lines, an editable text that grows line by line. */
function NoteWriter({text, change, end}: {
  text: string; change: (text: string) => void; end: (how: 'escape' | 'away') => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const syncRef = useRef<(() => void) | null>(null);
  const state = useRef({text, before:{text, caret:0}, last:0, undo:[] as NoteEdit[], redo:[] as NoteEdit[], composing:false});
  const apply = (edit: NoteEdit, history = true) => {
    const s = state.current, el = root.current!;
    if (history) { s.undo.push({text:s.text, caret:read(el).start}); s.redo = []; s.last = 0; }
    s.text = edit.text;
    paint(el, edit.text);
    place(el, edit.text, edit.caret);
    syncRef.current?.();
    change(edit.text);
  };
  useLayoutEffect(() => {
    const el = root.current!;
    paint(el, text);
    el.focus({preventScroll:true});
    place(el, text, text.length);
    syncRef.current?.();
  }, []);
  const step = (from: NoteEdit[], to: NoteEdit[]) => {
    const edit = from.pop();
    if (!edit) return;
    to.push({text:state.current.text, caret:read(root.current!).start});
    apply(edit, false);
  };
  return <FieldSurface lines paper="leaf" value={text} hint="Title" class="pb-note" dataAttrs={{'data-writing': true}}
    measure={measureNote} syncRef={syncRef} onClick={e => e.stopPropagation()} onDblClick={e => e.stopPropagation()}>
    <div ref={root} class="pb-note-text" contentEditable role="textbox" aria-label="Note" aria-multiline="true"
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
    onCompositionEnd={() => { state.current.composing = false; syncRef.current?.(); }}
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
      syncRef.current?.();
      if (text === s.text) return;
      const now = Date.now();
      if (now - s.last > 800) { s.undo.push(s.before); s.redo = []; }
      s.last = now;
      s.text = text;
      change(text);
    }}/>
  </FieldSurface>;
}

type Draft = {on?: string; note?: BoardNote; text: string};

/** Both holders use the same writer. Save against the version present when editing began. */
export function useNoteEditor(project: string, notes: BoardNote[], caller: PagesCaller | undefined, tool: Tool, select: (id:string) => void,
  finish: () => void, bin: (note:BoardNote) => void, report: (message:string) => void) {
  const [draft, setDraft] = useState<Draft>();
  // The pane stays open across the interval between a first save and its list snapshot.
  const [saving, setSaving] = useState<string>();
  useLayoutEffect(() => {
    if (saving && notes.some(n => n.id === saving)) setSaving(undefined);
  }, [notes, saving]);
  const current = useRef<Draft | undefined>(undefined);
  const outside = useRef<Event | undefined>(undefined);
  const start = (on?: string, note?: BoardNote) => {
    if (!caller) return;
    select('');
    current.current = {on, note, text:note?.text ?? ''};
    setDraft(current.current);
  };
  const save = async (how: 'escape' | 'away') => {
    const d = current.current;
    if (!d || !caller) return;
    current.current = undefined;
    setDraft(undefined);
    finish();
    const text = noteText(d.text), note = d.note;
    if (!text) { if (note) bin(note); return; }
    if (how === 'escape' && note) select(note.id);
    if (note && text === noteText(note.text)) return;
    const creating = !note && !d.on;
    if (creating) setSaving('');
    try {
      const id = await caller.edit({project_id:project, edit:{kind:'save_note', id:note?.id ?? null,
        version:note?.version ?? null, text, place:null, on:note ? null : d.on ?? null}});
      if (creating) setSaving(id);
    } catch (reason) {
      if (creating) setSaving(undefined);
      report(String(reason));
    }
  };
  useLayoutEffect(() => {
    if (!draft) return;
    const away = (e: PointerEvent) => {
      if ((e.target as Element).closest('.pb-entry[data-writing]')) return;
      outside.current = e;
      void save('away');
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [draft]);
  const tick = (note: BoardNote, line: number) => {
    caller?.edit({project_id:project, edit:{kind:'save_note', id:note.id, version:note.version,
      text:toggleCheck(note.text, line), place:null, on:null}}).catch(reason => report(String(reason)));
  };
  const hand = useRef<{pointer:number; x:number; y:number; moved:boolean} | undefined>(undefined);
  const [target, setTarget] = useState<string>();
  const cardAt = (e:PointerEvent) => {
    const tile = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>('.pb-tile[data-board-key]:not([data-read-only])');
    if (tile && (e.currentTarget as Element).closest('.pb-workspace')?.contains(tile) && !tile.querySelector('[data-state=bin]'))
      return tile.dataset.boardKey;
  };
  const row = (note:BoardNote, on?:string) => ({
    'data-note-id':note.id,
    onPointerDown(e:PointerEvent) {
      if (e.button || hand.current || tool !== 'select' || (e.target as Element).closest('.pb-notes-key,.pb-note-box')) return;
      e.stopPropagation();
      const element = e.currentTarget as Element;
      element.setPointerCapture(e.pointerId);
      hand.current = {pointer:e.pointerId, x:e.clientX, y:e.clientY, moved:false};
    },
    onPointerMove(e:PointerEvent) {
      const h = hand.current;
      if (!caller || !h || h.pointer !== e.pointerId || (!h.moved && Math.hypot(e.clientX-h.x,e.clientY-h.y) < 4)) return;
      h.moved = true;
      const to = cardAt(e);
      setTarget(to !== on ? to : undefined);
    },
    onLostPointerCapture() { hand.current = undefined; setTarget(undefined); },
    onPointerUp(e:PointerEvent) {
      const h = hand.current;
      if (!h || h.pointer !== e.pointerId) return;
      hand.current = undefined;
      setTarget(undefined);
      if (!h.moved) { select(note.id); return; }
      const to = cardAt(e);
      if (!to || to === on || !caller) return;
      select('');
      // The wire still requires a place. A card assignment ignores it.
      caller.edit({project_id:project, edit:{kind:'place_note', id:note.id, on:to, place:{x:0,y:0}}})
        .catch(reason => report(String(reason)));
    },
    onClick(e:MouseEvent) {
      e.stopPropagation();
      if (!e.detail && tool === 'select') select(note.id);
    },
    onDblClick(e:MouseEvent) { e.stopPropagation(); },
  });
  const leave = (e:FocusEvent) => {
    const next = e.relatedTarget as Node | null;
    if (next && !(e.currentTarget as HTMLElement).contains(next)) void save('away');
  };
  const writer = draft && <NoteWriter text={draft.text} change={text => { draft.text = text; }} end={how => void save(how)}/>;
  return {draft, writer, start, commit:() => void save('escape'), leave, outside, row, target, tick:caller && tick, saving:saving !== undefined};
}
export type NoteEditor = ReturnType<typeof useNoteEditor>;
