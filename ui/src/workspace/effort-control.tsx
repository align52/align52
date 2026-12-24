// The effort of a session about to start, in the composer's foot. At rest it is a quiet key with the level's name,
// standing among steps that show how many levels there are and where this one is. Under the pointer, or with the
// keyboard on it, the steps are a rail and the key slides: a press on the rail sends it there, a hand carries it with a
// detent at every level. A press that does not move opens the levels as a list. The key stands in the same place in all
// of it, and the room is the same for every agent.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PickerPlacement } from '../picker.ts';
import { keyFace } from '../kit/key.tsx';
import { keyIcon } from '../ui.tsx';
import { ChipMenu } from './form.tsx';
import { effortName, stepEffort, type Selection } from './session-controls.tsx';
import { COLS, ROWS, Stream } from './effort-stream.ts';
import './effort-control.css';

// A press that moves less than this is a press on the key, not a drag.
const TREMBLE = 4;

export function EffortControl({selection: s, locked, placement, caret}: {
  selection: Selection; locked: boolean; placement: PickerPlacement; caret: () => HTMLElement | null | undefined;
}) {
  const track = useRef<HTMLDivElement>(null), rider = useRef<HTMLSpanElement>(null), canvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<Stream | undefined>(undefined);
  // The press under way: where it began, whether on the key, and once it is a drag, where the key stood then.
  const hold = useRef<{x: number; key: boolean; from?: number; keys: AbortController; undo: () => void} | undefined>(undefined);
  const shut = useRef<Event>(undefined);
  const [list, show] = useState<'pointer' | 'keys'>();
  const [id] = useState(() => 'choices-' + crypto.randomUUID());
  // Without a level of its own the agent's default holds the first place.
  const at = s.levels.indexOf(s.effort ?? ''), usual = at < 0 ? 1 : 0, here = at + usual;
  const names = [...(usual ? ['Default'] : []), ...s.levels.map(effortName)], count = names.length;
  const now = useRef(at);
  now.current = at;
  const choose = (k: number) => { const level = s.levels[k - usual]; if (level && k !== here) s.chooseEffort(level); };
  useLayoutEffect(() => { const made = stream.current = new Stream(canvas.current!, track.current!, rider.current!); return () => { made.end(); hold.current?.keys.abort(); }; }, []);
  useLayoutEffect(() => stream.current!.rest(here, count, s.agent), [here, count, s.agent]);
  const letGo = () => {
    const press = hold.current;
    hold.current = undefined;
    press?.keys.abort();
    if (press?.from !== undefined) { track.current!.removeAttribute('data-held'); stream.current!.drop(); }
  };
  // The name stands in the middle of its key. The list's words begin under it all the same.
  const under: PickerPlacement = (key, ...menu) => placement(new DOMRect(rider.current!.firstElementChild!.getBoundingClientRect().left - 9, key.top, key.width, key.height), ...menu);
  // A choice made with the pointer leaves the caret in the prompt, one made by keys leaves it on the key.
  const close = (back: boolean) => { shut.current = window.event; show(undefined); if (back) (list === 'keys' ? track.current : caret())?.focus({preventScroll:true}); };
  return <>
    <div ref={track} class="effort-slide" role="slider" aria-label="Effort" aria-haspopup="menu" aria-controls={list && id} data-open={list}
      tabIndex={locked ? -1 : 0} inert={locked || undefined}
      aria-valuemin={1} aria-valuemax={s.levels.length} aria-valuenow={at < 0 ? undefined : at + 1} aria-valuetext={names[here]}
      style={{'--session-ink': `var(--data-${s.agent}, var(--fg))`, '--n': count, '--at': here}}
      onPointerDown={e => {
        const target = e.target as Element, cell = target.closest<HTMLElement>('.effort-cell');
        // The press beside the key that closed its list does nothing else.
        if (e.button !== 0 || !cell && !target.closest('.effort-rider') || shut.current === e) return;
        const el = track.current!, keys = new AbortController();
        el.setPointerCapture(e.pointerId);
        hold.current = {x:e.clientX, key:!cell, keys, undo() {
          letGo();
          el.releasePointerCapture(e.pointerId);
          if (at >= 0 && at !== now.current) s.chooseEffort(s.levels[at]!);
        }};
        // Escape in the middle of it puts the key back where it was taken.
        document.addEventListener('keydown', esc => {
          if (esc.key !== 'Escape') return;
          esc.preventDefault();
          esc.stopImmediatePropagation();
          hold.current!.undo();
        }, {capture:true, signal:keys.signal});
        if (cell) choose(Number(cell.dataset.k));
      }}
      // The first press of a double click did it all: the key has just come under the pointer, or left it.
      onMouseDown={e => { if (e.detail > 1) hold.current?.undo(); }}
      onPointerMove={e => {
        const press = hold.current, water = stream.current!;
        if (!list) water.hover(true);
        if (!press || press.from === undefined && Math.abs(e.clientX - press.x) < TREMBLE) return;
        if (press.from === undefined) { press.from = here * water.step; track.current!.setAttribute('data-held',''); show(undefined); }
        const x = press.from + e.clientX - press.x;
        water.hold(x);
        choose(Math.max(0, Math.min(count - 1, Math.round(x / water.step))));
      }}
      onPointerUp={() => { if (hold.current?.key && hold.current.from === undefined) list ? close(true) : show('pointer'); }}
      onLostPointerCapture={letGo}
      // Let go outside after a drag, WebKit keeps :hover until the pointer moves again.
      onPointerEnter={() => track.current!.removeAttribute('data-left')}
      onPointerLeave={() => { track.current!.setAttribute('data-left',''); stream.current!.hover(false); }}
      // A press without a pointer: a screen reader's.
      onClick={e => { if (e.detail === 0) show('keys'); }}
      onKeyDown={e => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === 'Enter' || e.key === ' ') show('keys');
        else if (!stepEffort(s, e.key)) return;
        e.stopPropagation();
        e.preventDefault();
      }}>
      <span class="effort-water" aria-hidden="true"><canvas ref={canvas} width={COLS} height={ROWS}/></span>
      {/* The cell under the key only hides: taken away in the middle of a press on it, it would take the caret along. */}
      {names.map((name, k) => <span key={name} class="effort-cell" hidden={k === here} data-k={k} data-side={k < here ? 'lower' : 'higher'}
        data-beside={count > 3 && Math.abs(k - here) === 1 || undefined} style={{'--k': k}}><b>{name}</b></span>)}
      <span key="rider" ref={rider} {...{...keyFace('effort-rider'), type:undefined}}><span>{names[here]}</span>{keyIcon('chev-down')}</span>
    </div>
    {list && rider.current && <ChipMenu id={id} anchor={rider.current} keyboard={list === 'keys'} close={close} placement={under}
      name="Effort" menuClass="effort-levels" value={s.effort ?? ''} options={s.levels.map(level => ({value:level, label:effortName(level), hint:null}))}
      choose={level => { if (level !== s.effort) s.chooseEffort(level); }}/>}
  </>;
}
