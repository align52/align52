// A page tile shares its paper, caption and state sign with the on-canvas editor.
import type { ComponentChildren } from 'preact';
import { Cells, fillOf, useDissolve, useRaster } from './fill.tsx';
import { Mark } from './mark.tsx';
import { PlainName } from './name.tsx';
import type { PageFacts } from './page.tsx';
import { Thumb } from './page.tsx';
import { ChangedSign, STATE_WORDS, StateSign } from './state.tsx';

export interface TileProps extends PageFacts {
  face?: ComponentChildren;
  caption?: ComponentChildren;
  captionLabel?: string;
  nameField?: ComponentChildren;
  editing?: boolean;
  onEditName?: () => void;
  selected?: boolean;
  /** The files this page describes have changed since it was made. */
  changed?: boolean;
  fileCount?: number;
  /** The page was not taken and leaves for the idea bin. */
  leaving?: boolean;
  /** The page area, drawn small as the thumbnail; or `picture`, a stored picture of it. */
  children?: ComponentChildren;
  picture?: string;
  onPress?: () => void;
  onOpen?: () => void;
  /** Holds the pointer's or the keyboard's look still for the gallery's photographs. */
  show?: 'hover' | 'focus';
  /** Lines under the title: the board puts a card's notes here. */
  notes?: ComponentChildren;
  runMark?: ComponentChildren;
  /** No session works on the draft any more: the maker's mark dims and `by` says so. */
  free?: boolean;
  /** The date place says something newly due, in the colour of arrivals. */
  dateNew?: boolean;
}

export function Tile({ caption, captionLabel, title, name, state, maker, by, date, dateTime, selected = false, changed = false, fileCount, leaving = false, children, picture, face, nameField, editing, onEditName, onPress, onOpen, show, notes, runMark, free, dateNew }: TileProps) {
  const step = useDissolve(leaving), shown = leaving ? 'bin' : state;
  const whole = useRaster(leaving ? 'leaving' : 'solid', step);
  const says = captionLabel ?? `${title}, ${name}, ${STATE_WORDS[shown]}${changed ? ', described files have changed' : ''}, ${by}, ${date}`;
  return (
    <div class="kit-tile" ref={whole.surface} data-personal={maker==='you' || undefined} role={editing ? "group" : "button"} tabIndex={editing ? undefined : 0} aria-label={says} aria-pressed={editing ? undefined : selected} data-state={shown} data-selected={selected ? '' : undefined} data-show={show} data-free={free || undefined}
      {...fillOf(leaving ? 'leaving' : 'solid', step)}
      onClick={onPress} onDblClick={onOpen}
      onKeyDown={(e) => { if (editing || e.target !== e.currentTarget) return; if (e.key === 'Enter') onOpen?.(); else if (e.key === ' ') { e.preventDefault(); onPress?.(); } }}>
      <div class="kit-tile-face" data-fill="solid">
        {face !== undefined ? <div class="kit-thumb">{face}</div> : <Thumb src={picture}>{children}</Thumb>}
      </div>
      {caption ?? <div class="kit-tile-words">
        <Mark maker={maker} size={16} />
        <strong class="kit-tile-title" title={title}>{title}{runMark}</strong>
        <StateSign state={shown} />
        {maker === 'you' && <span class="kit-note-label">Note</span>}
        {notes}
        {nameField ?? (onEditName ? <button class="kit-edit-name" aria-label={'Edit name ' + name}
          onClick={e => { e.stopPropagation(); onEditName(); }}><PlainName name={name} /><span class="kit-note-edit">Note</span></button> : <PlainName name={name} />)}
        {changed ? <ChangedSign count={fileCount} /> : <span />}
        <span class="kit-tile-by">{by}</span>
        <span class="kit-tile-date" data-new={dateNew || undefined}><time dateTime={dateTime}>{date}</time></span>
      </div>}
      <Cells at={whole.cells} />
    </div>
  );
}
