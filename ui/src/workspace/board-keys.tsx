// Controls that appear when their situation arises, laid over the board and never in its layout (the owner,
// 2026-11-28: "when a user is zooming around show a zoom bar in the bottom right … so its there when it matters").
// No standing row under the board: the zoom control comes with a zoom or a pan, the keys of a selection stand at
// the selection, Undo stands at the lower left for a moment after an edit, and a failed board action is one line
// over the board's lower edge until the next action works. Each control shows its shortcut.
import type { RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { duration } from '../motion/timing.ts';
import { Key } from '../kit/key.tsx';
import { ZOOM } from './board-view.ts';

const lastSurface = new WeakMap<Element, Element>();
const surfaceAt = (target: Element) => target.closest('.person-sketch,.pb-workspace,.scratch-paper,.project-board') ??
  target.closest('.board-worktable')?.querySelector('.project-board');
function rememberSurface(event: Event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const pane = target.closest('.pane'), surface = surfaceAt(target);
  if (!pane) return;
  if (surface) lastSurface.set(pane, surface);
  else if (!target.closest('.tabs')) lastSurface.delete(pane);
}
document.addEventListener('focusin', rememberSurface, true);
document.addEventListener('pointerdown', rememberSurface, true);

/** Resolve the same owner for a physical shortcut and the native Edit menu. */
export function historySurface(target: Element | null) {
  if (!target || target.closest('.xterm,.side,.sheet,.capture,input,textarea,[contenteditable=true],.picture-panel') ||
      document.querySelector('.popup-layer:not([inert]) .sheet,[popover]:popover-open')) return;
  const pane = target.closest('.pane');
  if (pane && !pane.matches('.focus:not([hidden])')) return;
  const surface = surfaceAt(target) ?? (pane && target.closest('.tabs') && lastSurface.get(pane));
  if (surface instanceof Element && surface.isConnected && surface.getClientRects().length &&
      !surface.closest('[inert],[hidden],.picture-workspace[data-inspecting]')) return surface;
}

/** The bar's place for a zoom, on a logarithmic scale between ZOOM.min and ZOOM.max: 0 to 1000. */
const toBar = (z: number) => Math.round((1000 * Math.log(Math.min(ZOOM.max, Math.max(ZOOM.min, z)) / ZOOM.min)) / Math.log(ZOOM.max / ZOOM.min));
const fromBar = (v: number) => ZOOM.min * Math.pow(ZOOM.max / ZOOM.min, v / 1000);
export const percent = (z: number) => Math.round(z * 100) + '%';

/** Shows a situational control while its gesture runs and `--t-linger` after it, and for as long as the pointer or
 *  the keyboard is on the control. Hidden, the control takes no pointer events and no keyboard. */
function useLinger(source: RefObject<HTMLElement | null>, event: string) {
  const [shown, show] = useState(false);
  const held = useRef({ pointer: false, focus: false });
  const timer = useRef<number | undefined>(undefined);
  const linger = useRef<number | undefined>(undefined);
  const later = () => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!held.current.pointer && !held.current.focus) show(false);
    }, linger.current ??= duration('--t-linger'));
  };
  useLayoutEffect(() => {
    const el = source.current;
    if (!el) return;
    const on = () => (show(true), later());
    el.addEventListener(event, on);
    return () => (el.removeEventListener(event, on), clearTimeout(timer.current));
  }, []);
  const hold = (what: 'pointer' | 'focus', on: boolean) => {
    held.current[what] = on;
    if (on) (clearTimeout(timer.current), show(true));
    else later();
  };
  return { shown, hold };
}

export function ZoomControl({ port, camera, zoomTo, fit }: {
  port: RefObject<HTMLDivElement | null>;
  camera: RefObject<{ x: number; y: number; z: number }>;
  zoomTo: (z: number) => void;
  fit: () => void;
}) {
  const { shown, hold } = useLinger(port, 'boardgesture');
  const slider = useRef<HTMLInputElement>(null), value = useRef<HTMLOutputElement>(null);
  const z = camera.current?.z ?? 1;
  useLayoutEffect(() => {
    const el = port.current;
    if (!el) return;
    let last: number | undefined;
    const read = () => {
      const zoom = camera.current!.z;
      if (zoom === last) return;
      last = zoom;
      const bar = toBar(zoom), label = percent(zoom);
      slider.current!.value = String(bar);
      slider.current!.style.setProperty('--stop', bar / 10 + '%');
      slider.current!.setAttribute('aria-valuetext', label);
      value.current!.value = label;
    };
    read();
    el.addEventListener('boardview', read);
    return () => el.removeEventListener('boardview', read);
  }, []);
  return (
    <div class="board-zoom" role="group" aria-label="Zoom" data-shown={shown || undefined} inert={!shown}
      onPointerDown={(e) => e.stopPropagation()}
      onPointerEnter={() => hold('pointer', true)} onPointerLeave={() => hold('pointer', false)}
      onFocusIn={() => hold('focus', true)}
      onFocusOut={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && hold('focus', false)}>
      <input ref={slider} class="zoom-bar" type="range" min={0} max={1000} step={1} value={toBar(z)} aria-label="Zoom"
        aria-valuetext={percent(z)} style={{ '--stop': toBar(z) / 10 + '%' }}
        onInput={(e) => zoomTo(fromBar(Number(e.currentTarget.value)))} />
      <output ref={value} class="zoom-value"/>
      <Key cap="F" title="Fit board (F)" aria-label="Fit board" aria-keyshortcuts="F" onClick={fit}>Fit</Key>
    </div>
  );
}
