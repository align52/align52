import type { RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { BoardNote } from '../../../../core/proto/protocol.ts';
import { motionAllowed, onMotionStop, timing } from '../../motion/timing.ts';
import { NoteReading } from './receipt.tsx';
import { nextFrame } from '../../frame.ts';
import { Key, Mark } from '../../kit/index.ts';
import { I } from '../../ui.tsx';
import { formatPageDate, makerLabel } from './model.ts';
import { NoteLines, type NoteEditor } from './note.tsx';
import { leafPlacement, readLabel } from './leaf-layout.ts';

function NoteMaker({maker}: {maker:string}) {
  return maker === 'you' ? <svg class="kit-mark" viewBox="0 0 16 16" aria-hidden="true"
    fill="none" stroke="currentColor" stroke-width="1.4">
    <circle cx="8" cy="5" r="2.6"/><path d="M3 14a5 5 0 0 1 10 0"/>
  </svg> : <Mark maker={maker} size={18}/>;
}

/** Both holders use the same byline, writer and note actions. A project row reads in full on selection. */
export function NoteEntry({editor, note, name, selected, action, toggle, covered, count, previousCount}: {
  editor:NoteEditor; note?:BoardNote; name?:string; selected?:boolean; action?:string; toggle?:()=>void; covered?:boolean; count?:number; previousCount?:number;
}) {
  const writing = !covered && (!note || editor.draft?.note?.id === note.id);
  const maker = note?.maker.agent ?? 'you';
  const date = note && formatPageDate(note.time);
  const full = name ? !count : selected;
  return <div class={'pb-entry' + (name ? '' : ' pb-project-note')} data-selected={selected || undefined}
    data-writing={writing || undefined} onFocusOut={writing ? editor.leave : undefined}
    {...(writing || covered || !note ? {} : editor.row(note,name))}>
    <div class="pb-byline">
      <NoteMaker maker={maker}/><strong>{makerLabel(maker)}</strong>
      {writing ? <Key class="pb-notes-key" rank="quiet" onMouseDown={e => e.preventDefault()} onClick={editor.commit}>Save note</Key> :
        action ? <Key class="pb-notes-key" rank="quiet" aria-label={action} aria-expanded={full} trailing={<I n="chev"/>}
          onClick={e => { e.stopPropagation(); toggle?.(); }}>
            {count ? <NoteReading count={count} previous={previousCount ?? count} open={!!covered}/> : action}
          </Key> :
        date && <time dateTime={date.dateTime}>{date.label}</time>}
    </div>
    {writing ? editor.writer : !count && note && (full ? <div class="pb-note-text">
      <NoteLines text={note.text} tick={editor.tick && (line => editor.tick?.(note,line))}/>
    </div> : <button type="button" class="pb-preview"><span class="pb-preview-text">{note.text}</span></button>)}
  </div>;
}

/** The woven join at the seam, above the writer's mark: three tones of raster cells. */
function Stitches() {
  return <span class="pb-stitches" aria-hidden="true"><svg viewBox="0 0 24 12">
    <path d="M12 0h4v4h-4zM8 4h4v4h-4zM16 4h4v4h-4zM4 8h4v4h-4zM12 8h4v4h-4zM20 8h4v4h-4z"/>
    <path d="M8 0h4v4h-4zM4 4h4v4h-4zM12 4h4v4h-4zM0 8h4v4h-4zM16 8h4v4h-4z"/>
    <path d="M8 8h4v4h-4z"/></svg></span>;
}

type LeafProps = {
  name:string; notes:BoardNote[]; previousCount:number; selected:string; editor:NoteEditor; open:boolean; toggle:()=>void;
  port:RefObject<HTMLDivElement | null>; setTrayAbove:(above:boolean)=>void;
  scrollToNote?: { id: string; seq: number };
};

export function CardLeaf({name, notes, previousCount, selected, editor, open, toggle, port, setTrayAbove, scrollToNote}: LeafProps) {
  const preview = useRef<HTMLDivElement>(null), layer = useRef<HTMLDivElement>(null);
  const [retained, keep] = useState(false);
  const showing = open || retained;
  const hidden = useRef(1);
  const anchor = useRef<{id:string; offset:number} | undefined>(undefined);
  const newest = notes[0];
  const draft = editor.draft?.on === name ? editor.draft : undefined;
  const adding = draft && !draft.note;

  // Keep the first visible line attached to its note when entries are inserted above it.
  useLayoutEffect(() => {
    const scroller = layer.current?.querySelector<HTMLElement>('.pb-leaf-scroll');
    const saved = anchor.current;
    if (!saved || !scroller || draft) return;
    const line = scroller.querySelector<HTMLElement>('[data-note-id="'+CSS.escape(saved.id)+'"] .pb-note-text');
    if (line) scroller.scrollTop = line.offsetTop - saved.offset;
  }, [notes]);

  // Scroll an opened leaf straight to a searched note.
  useLayoutEffect(() => {
    if (!open || !scrollToNote?.id) return;
    const scroller = layer.current?.querySelector<HTMLElement>('.pb-leaf-scroll');
    if (!scroller) return;
    const entry = scroller.querySelector<HTMLElement>('[data-note-id="' + CSS.escape(scrollToNote.id) + '"]');
    if (!entry) return;
    const sticky = scroller.querySelector<HTMLElement>('.pb-byline:has(.pb-notes-key)')?.offsetHeight ?? 0;
    scroller.scrollTop = Math.max(0, entry.offsetTop - sticky);
  }, [open, scrollToNote?.id, scrollToNote?.seq]);

  // The layer shares the card's transform. Only its available space depends on the camera.
  useLayoutEffect(() => {
    const leaf = layer.current, board = port.current;
    if (!leaf || !board) return;
    const tile = leaf.parentElement!, card = tile.querySelector<HTMLElement>('.kit-tile')!;
    const scroller = leaf.querySelector<HTMLElement>('.pb-leaf-scroll')!;
    // A reader takes its height once per visit. A writer still grows with the draft.
    const readingHeight = draft ? undefined : scroller.scrollHeight;
    // The window hides system scrollbars. Show the remaining extent even when a note ends exactly at the fold.
    const indicate = () => {
      const {clientHeight, scrollHeight, scrollTop} = scroller;
      anchor.current = undefined;
      if (!draft && scrollTop > 0) {
        const edge = scrollTop + (scroller.querySelector<HTMLElement>('.pb-byline')?.offsetHeight ?? 0);
        const line = [...scroller.querySelectorAll<HTMLElement>('.pb-note-text')].find(el => el.offsetTop + el.offsetHeight > edge);
        const id = line?.closest<HTMLElement>('[data-note-id]')?.dataset.noteId;
        if (id && line) anchor.current = {id, offset:line.offsetTop - scrollTop};
      }
      const range = scrollHeight - clientHeight;
      const track = Math.max(0, clientHeight - 16);
      const thumb = range ? Math.min(track, Math.max(12, track * clientHeight / scrollHeight)) : 0;
      leaf.style.setProperty('--thumb-height', thumb + 'px');
      leaf.style.setProperty('--thumb-top', (range ? (track - thumb) * scrollTop / range : 0) + 'px');
    };
    const place = () => {
      const box = card.getBoundingClientRect(), zoom = box.width / card.offsetWidth;
      if (!zoom) return;
      const side = leafPlacement(board.getBoundingClientRect(), box, (readingHeight ?? scroller.scrollHeight) * zoom);
      leaf.toggleAttribute('data-up', side.up);
      leaf.style.top = side.up ? '' : box.height / zoom + 'px';
      leaf.style.maxHeight = Math.floor(side.maxHeight / zoom) + 'px';
      leaf.style.height = readingHeight === undefined ? '' : readingHeight + 'px';
      setTrayAbove(side.trayAbove);
    };
    place();
    const writing = scroller.querySelector<HTMLElement>('.pb-entry[data-writing]');
    if (writing) scroller.scrollTop = Math.max(writing.offsetTop, writing.offsetTop + writing.offsetHeight - scroller.clientHeight);
    indicate();
    // What is typed stays in view. An engine does not bring the caret into view by itself for
    // every way text arrives, so the place of the caret is read after each input.
    const follow = () => {
      const chosen = getSelection(), at = chosen?.rangeCount ? chosen.getRangeAt(0).cloneRange() : undefined;
      if (!at || !scroller.contains(at.endContainer)) return;
      at.collapse(false);
      const holder = at.endContainer instanceof Element ? at.endContainer : at.endContainer.parentElement;
      const caret = at.getClientRects()[0] ?? holder?.getBoundingClientRect();
      const box = scroller.getBoundingClientRect(), zoom = box.height / scroller.offsetHeight;
      if (!caret || !zoom) return;
      if (caret.bottom > box.bottom) scroller.scrollTop += (caret.bottom - box.bottom) / zoom + 12;
      else if (caret.top < box.top) scroller.scrollTop -= (box.top - caret.top) / zoom + 12;
    };
    scroller.addEventListener('input',follow);
    const update = nextFrame(() => { place(); indicate(); }), resize = new ResizeObserver(update);
    for (const el of [board, card, scroller, scroller.firstElementChild!]) resize.observe(el);
    scroller.addEventListener('scroll',indicate);
    const moves = new MutationObserver(place);
    moves.observe(tile,{attributes:true,attributeFilter:['style']});
    board.addEventListener('boardview',place);
    return () => {
      anchor.current = undefined;
      resize.disconnect(); moves.disconnect(); update.cancel();
      scroller.removeEventListener('scroll',indicate);
      scroller.removeEventListener('input',follow);
      board.removeEventListener('boardview',place);
    };
  },[showing, draft]);

  // Keep the same scroller until the last sliver folds away. A reversal continues from
  // the displayed cut, without zooming the type or reserving any space in the grid.
  useLayoutEffect(() => {
    const leaf = layer.current;
    if (!leaf || draft) { keep(false); hidden.current = 1; return; }
    const from = hidden.current, to = open ? 0 : 1;
    const finish = () => { hidden.current = to; keep(open); };
    if (from === to || document.hidden || !motionAllowed()) { finish(); return; }
    if (open) keep(true);
    const up = leaf.hasAttribute('data-up');
    const travel = Math.max(0, leaf.offsetHeight - (up ? 0 : preview.current?.offsetHeight ?? 0));
    const cut = (at:number) => up ? `inset(${at * travel}px 0 -8px)` : `inset(-8px 0 ${at * travel}px)`;
    const clock = timing('--t-settle-short');
    const options = {...clock, duration:clock.duration * Math.abs(to - from), fill:'both' as const};
    const fold = leaf.animate({clipPath:[cut(from),cut(to)]}, {...options,id:'board-leaf'});
    const angle = (at:number) => 'rotate(' + (180 * at - 90) + 'deg)';
    const arrow = leaf.querySelector('.pb-notes-key .i')?.animate({transform:[angle(from),angle(to)]},
      {...options,id:'board-leaf-arrow'});
    let done = false;
    const settle = () => {
      if (done) return;
      done = true;
      unwatch();
      fold.cancel(); arrow?.cancel();
      finish();
    };
    const unwatch = onMotionStop(settle);
    fold.finished.then(settle, () => {});
    return () => {
      if (done) return;
      done = true;
      hidden.current = from + (to - from) * (fold.effect?.getComputedTiming().progress ?? 0);
      unwatch();
      fold.cancel(); arrow?.cancel();
    };
  },[open, draft]);

  return <>
    {newest && <div ref={preview} class="pb-leaf pb-closed" aria-hidden={open || undefined}>
      <Stitches/>
      <NoteEntry editor={editor} name={name} note={newest} count={notes.length} previousCount={previousCount} covered={open} selected={!open && newest.id===selected}
        action={readLabel(notes.length)} toggle={toggle}/>
    </div>}
    {showing && <div class="pb-leaf pb-open" ref={layer} aria-hidden={!open || undefined} inert={!open}>
      <Stitches/>
      <div class="pb-leaf-scroll" onWheel={e => { if (!e.metaKey && !e.ctrlKey) e.stopPropagation(); }}>
        <div>
          {adding && <NoteEntry editor={editor} name={name}/>}
          {notes.map((note,i) => <NoteEntry key={note.id} editor={editor} name={name} note={note} selected={note.id===selected}
            action={!draft && !i ? 'Fold notes' : undefined} toggle={toggle}/>)}
        </div>
      </div>
    </div>}
  </>;
}
