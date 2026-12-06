// Only the board plane moves during wheel and native WebKit gesture events.
// Layout and card rendering stay outside the pointer's hot path.
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { nextFrame } from '../frame.ts';
import { duration, motionAllowed } from '../motion/timing.ts';

export type XY = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
/** The zoom a board can take: the zoom control's bar runs over this range on a logarithmic scale. */
export const ZOOM = { min: 0.1, max: 5 };
/** The zoom at which the camera frames one place (`fit(key)`: Show on board, a place reached with the keyboard): its
 *  words read comfortably, half again their size, while the room around shows its neighbours. A larger place takes the
 *  zoom that fits it. */
export const READ_ZOOM = 1.5;
/** The room of the board that nothing lies over, in the port's own coordinates: the tool tray at its left and the task
 *  field at its foot keep what stands under them. */
export function freeRoom(port: HTMLElement) {
  const p = port.getBoundingClientRect(), gap = 8;
  let left = 0, top = 0, right = port.clientWidth, bottom = port.clientHeight;
  const over = (r?: DOMRect) => !!r && r.width > 0 && r.height > 0 && r.right > p.left && r.left < p.right && r.bottom > p.top && r.top < p.bottom;
  const tray = port.parentElement?.querySelector('.tool-tray, .pb-tools')?.getBoundingClientRect();
  if (over(tray) && tray!.left < p.left + p.width / 2) left = Math.max(left, tray!.right - p.left + gap);
  const path = port.parentElement?.querySelector('.canvas-controls .path-heading')?.getBoundingClientRect();
  if (over(path)) top = path!.bottom - p.top + gap;
  const task = port.closest('.pane, .project-page')?.querySelector('.project-composer')?.getBoundingClientRect();
  if (over(task)) bottom = Math.min(bottom, task!.top - p.top - gap);
  return { x: left, y: top, w: Math.max(1, right - left), h: Math.max(1, bottom - top) };
}
/** The boards on screen, so the zoom shortcuts (⌘=, ⌘- and ⌘0, the window's own commands) reach the board in the
 *  focused project pane before they fall back to the terminal's text size. */
const boards = new Set<{ port: HTMLElement; scope: string; zoomBy: (factor: number | 0) => void }>();
export function zoomFocusedBoard(step: 1 | -1 | 0) {
  const active = document.activeElement;
  for (const b of boards) {
    const pane = b.port.closest('.project-page, .pane') ?? b.port;
    if (!b.port.getClientRects().length || !(active === document.body ? pane.closest('.pane:not([hidden])') && !document.querySelector('.xterm-helper-textarea:focus') : pane.contains(active))) continue;
    b.zoomBy(step === 0 ? 0 : step > 0 ? Math.SQRT2 : Math.SQRT1_2);
    return true;
  }
  return false;
}
/** “Same page”: each canvas keeps its camera while the person is elsewhere, per project and scope; the project board
 *  too. */
const cameras = new Map<string, { x: number; y: number; z: number }>();
export function useBoardView(project: string, scope = '') {
  const kept = project + '\n' + scope;
  const port = useRef<HTMLDivElement>(null),
    plane = useRef<HTMLDivElement>(null);
  const focusedPlace = useRef<string | string[] | undefined>(undefined);
  const focusedAt = useRef(-Infinity);
  /** Whether the place in focus is framed at reading size, so that a refit keeps that size. */
  const focusedReading = useRef(false);
  const camera = useRef({ x: 0, y: 0, z: 1 });
  const framing = useRef<'opening' | 'all' | 'place' | 'manual'>('opening');
  const [projectDetail, setProjectDetail] = useState<'near' | 'title'>('near');
  // The project board switches to title cards around 70%. A part scales its whole drawing.
  const levelAt = (z: number) => {
    if (scope) return 'near';
    const previous = port.current?.dataset.detail;
    if (previous === 'near') return z <= 0.68 + 1e-9 ? 'far' : 'near';
    return z >= (previous === 'far' ? 0.72 : 0.7) - 1e-9 ? 'near' : 'far';
  };
  /** The place the camera frames (`fit(key)`) until the person moves the camera: the purpose card shows its lines whole.
   *  `fit` also runs in the port's size observer, so the state follows in the next frame (ui/src/frame.ts). */
  const [framed, setFramed] = useState<string>();
  const framedNext = useRef<string | undefined>(undefined);
  const showFramed = useMemo(() => nextFrame(() => setFramed(framedNext.current)), []);
  const frameOn = (key?: string) => {
    if (framedNext.current === key) return;
    framedNext.current = key;
    showFramed();
  };
  const draw = (fitted = false) => {
    const c = camera.current, z = c.z;
    // A cached surface translated by half a device pixel is filtered even at the right density.
    const pixel = window.devicePixelRatio || 1;
    const x = Math.round(c.x * pixel) / pixel, y = Math.round(c.y * pixel) / pixel;
    const el = plane.current;
    if (!el) return;
    // A scaled shared layer in WKWebView is resampled when a descendant animates. Above 100% its
    // backing can paint at viewing density. Below 100%, layout zoom would change the intrinsic sizes
    // of text and whole boards, so the native window projects the individual items instead.
    if (el.dataset.zoom !== String(z)) {
      const density = Math.max(1, z);
      el.style.zoom = String(density);
      el.style.scale = String(1 / density);
      el.toggleAttribute('data-project-items', z < 1 && location.protocol === 'tauri:');
      el.style.setProperty('--view-scale', String(z));
    }
    if (el.hasAttribute('data-project-items')) {
      el.style.setProperty('--view-x', x + 'px');
      el.style.setProperty('--view-y', y + 'px');
    }
    el.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + z + ')';
    if (el.dataset.zoom !== String(z) || fitted) {
      el.dataset.zoom = String(z);
      el.style.setProperty('--connection-scale', String(1 / z));
      el.dispatchEvent(new Event('connectionscale'));
      const level = levelAt(z);
      if (port.current!.dataset.detail !== level) {
        port.current!.dataset.detail = level;
        if (!scope) setProjectDetail(level === 'near' ? 'near' : 'title');
      }
      el.dispatchEvent(new Event('boardzoom'));
    }
    port.current!.dispatchEvent(new Event('boardview'));
    const origin = x + 'px ' + y + 'px';
    port.current!.style.backgroundPosition = origin;
    // The grid and its pointer light move. Its origin need not invalidate every descendant's styles.
    port.current!.querySelector<HTMLElement>(':scope > .board-lit-dots')?.style.setProperty('--grid-origin', origin);
    const spacing = 24 * z * Math.pow(2, -Math.round(Math.log2(z)));
    port.current!.style.setProperty('--grid-size', spacing + 'px');
  };
  const local = (x: number, y: number) => {
    const rect = port.current!.getBoundingClientRect();
    return { x: x - rect.left, y: y - rect.top };
  };
  const world = (p: XY) => {
    const c = camera.current;
    return { x: Math.round((p.x - c.x) / c.z), y: Math.round((p.y - c.y) / c.z) };
  };
  const stopFollowing = () => { focusedPlace.current = undefined; framing.current = 'manual'; frameOn(undefined); };
  /** The person zooms or pans: the zoom control appears for the gesture and a moment after it (section 1 of the
   *  owner's first try, 2026-11-28). A fit or a pointer's arrival is no gesture. */
  const gestured = () => port.current?.dispatchEvent(new Event('boardgesture'));
  const zoom = (point: XY, scale: number) => {
    stopFollowing();
    const c = camera.current,
      z = Math.max(1e-7, Math.min(ZOOM.max, scale)),
      ratio = z / c.z;
    camera.current = { x: point.x - (point.x - c.x) * ratio, y: point.y - (point.y - c.y) * ratio, z };
    draw();
    gestured();
  };
  /** Zooms about the board's middle: the bar, the zoom shortcuts; `0` goes back to 100 %. */
  const zoomTo = (scale: number) => {
    const el = port.current;
    if (el) zoom({ x: el.clientWidth / 2, y: el.clientHeight / 2 }, scale);
  };
  const fit = (key?: string | string[], opening = false, read = false, fill = false) => {
    framing.current = key ? 'place' : opening ? 'opening' : 'all';
    if (key && key !== focusedPlace.current) focusedAt.current = performance.now();
    focusedPlace.current = key;
    focusedReading.current = !!key && read;
    frameOn(typeof key === 'string' ? key : undefined);
    if (!port.current || !plane.current) return;
    const nodes = [...plane.current.querySelectorAll<HTMLElement>(':scope > [data-board-key], :scope > [data-fits]')].filter(
      (el) => !key || (Array.isArray(key) ? key.includes(el.dataset.boardKey ?? '') : el.dataset.boardKey === key),
    );
    if (!nodes.length) return;
    const left = Math.min(...nodes.map((n) => n.offsetLeft)),
      top = Math.min(...nodes.map((n) => n.offsetTop));
    const width = Math.max(...nodes.map((n) => n.offsetLeft + n.offsetWidth)) - left;
    const height = Math.max(...nodes.map((n) => n.offsetTop + n.offsetHeight)) - top;
    const w = port.current.clientWidth,
      h = port.current.clientHeight;
    if (!w || !h) return;
    // “Board order”: one place stands in the middle of the free room at a zoom where its words read comfortably, with
    // its docked rows, clear of the tool tray and the task field.
    // “Same page”: framed at reading size, a place shows at 100 % or the largest zoom at which it fits.
    if (key) {
      const room = freeRoom(port.current), margin = 24;
      const z = Math.min(fill ? ZOOM.max : read ? 1 : READ_ZOOM, Math.max(1, room.w - 2 * margin) / width, Math.max(1, room.h - 2 * margin) / height);
      camera.current = { z, x: room.x + room.w / 2 - (left + width / 2) * z, y: room.y + room.h / 2 - (top + height / 2) * z };
      draw(true);
      return;
    }
    // “Same page”: everything is framed in the room the tool tray and the task field leave. A part's canvas that would
    // open smaller than reading size opens at its caption and first groups instead.
    const room = freeRoom(port.current);
    if (scope) {
      const margin = 32;
      const fitted = Math.min(1, Math.max(1, room.w - 2 * margin) / width, Math.max(1, room.h - 2 * margin) / height);
      // A part opens as a page reads, at 100 % from its caption at the top left, never shrunk to fit everything; F
      // frames everything in the middle.
      if (opening) camera.current = { z: 1, x: room.x + margin - left, y: room.y + margin - top };
      else camera.current = { z: fitted, x: room.x + room.w / 2 - (left + width / 2) * fitted, y: room.y + room.h / 2 - (top + height / 2) * fitted };
      draw(true);
      return;
    }
    // Change 12. Leave the controls clear of the cards. If seeing the whole
    // board would shrink the type, start at its purpose; F still fits everything.
    const innerWidth = Math.max(1, room.w - 32), innerHeight = Math.max(1, room.h - 48);
    let z = Math.min(1, innerWidth / width, innerHeight / height);
    let cx = left + width / 2, cy = top + height / 2;
    if (opening && w <= 460) {
      const anchor = nodes.find(n => n.dataset.boardKey === 'purpose') ?? nodes[0]!;
      camera.current = {z:1, x:room.x+12-anchor.offsetLeft, y:Math.max(16,(h-anchor.offsetHeight)/2)-anchor.offsetTop};
      draw(true);
      return;
    }
    if (opening && z < .88) {
      const anchor = nodes.find(n => n.dataset.boardKey === 'purpose') ?? nodes[0]!;
      z = Math.min(1, innerWidth / Math.max(1,anchor.offsetWidth), innerHeight / Math.max(1,anchor.offsetHeight));
      // Keep neighbouring cards in the remaining room on the far side.
      cx = Math.max(left + innerWidth / (2*z), Math.min(cx, anchor.offsetLeft + innerWidth / (2*z)));
      cy = Math.max(top + innerHeight / (2*z), Math.min(cy, anchor.offsetTop + innerHeight / (2*z)));
      if (width*z < innerWidth) cx = left + width/2;
      if (height*z < innerHeight) cy = top + height/2;
    }
    camera.current = { z, x: room.x + room.w / 2 - cx * z, y: room.y + room.h / 2 - cy * z };
    draw(true);
  };
  useLayoutEffect(() => {
    const el = port.current!;
    const wheel = (e: WheelEvent) => {
      stopFollowing();
      e.preventDefault();
      if (e.metaKey || e.ctrlKey)
        zoom(local(e.clientX, e.clientY), camera.current.z * Math.exp(-e.deltaY * 0.009));
      else {
        const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientHeight : 1;
        camera.current.x -= e.deltaX * unit;
        camera.current.y -= e.deltaY * unit;
        draw();
        gestured();
      }
    };
    type Gesture = MouseEvent & { scale: number };
    let base = 1,
      anchor: XY = { x: 0, y: 0 };
    const gesture = (event: Event) => {
      const e = event as Gesture;
      e.preventDefault();
      if (e.type === 'gesturestart') {
        base = camera.current.z;
        anchor = local(e.clientX, e.clientY);
      }
      if (e.type === 'gesturechange') zoom(anchor, base * e.scale);
    };
    let width = el.clientWidth,
      height = el.clientHeight;
    const fitResizedPane = nextFrame(() => {
      if (el.clientWidth !== width || el.clientHeight !== height) {
        width = el.clientWidth;
        height = el.clientHeight;
        // “The board as a working surface”. Keep the field being edited in the
        // window when its pane narrows, including after a manual camera move.
        const editor = plane.current?.querySelector('.vision-edit');
        const edited = editor?.closest<HTMLElement>('[data-board-key]')?.dataset.boardKey;
        if (edited) fit(edited);
        else if (framing.current !== 'manual') fit(focusedPlace.current, framing.current === 'opening', focusedReading.current);
      }
    });
    const resize = new ResizeObserver(fitResizedPane);
    resize.observe(el);
    const shortcut = { port: el, scope, zoomBy: (factor: number) => zoomTo(factor ? camera.current.z * factor : 1) };
    boards.add(shortcut);
    el.addEventListener('wheel', wheel, { passive: false });
    const names = ['gesturestart', 'gesturechange', 'gestureend'];
    names.forEach((n) => el.addEventListener(n, gesture, { passive: false }));
    const surface = plane.current!;
    const was = cameras.get(kept);
    if (was) {
      camera.current = { ...was };
      framing.current = 'manual';
      draw(true);
    } else fit(undefined, true);
    return () => {
      // Leaving an empty board before its first page arrives has no framing to restore.
      if (surface.dataset.zoom) cameras.set(kept, { ...camera.current });
      boards.delete(shortcut);
      showFramed.cancel();
      resize.disconnect();
      fitResizedPane.cancel();
      el.removeEventListener('wheel', wheel);
      names.forEach((n) => el.removeEventListener(n, gesture));
    };
  }, [project, scope]);
  const resized = (cards: HTMLElement[]) => {
    const key = focusedPlace.current;
    // “Same page”: the camera never moves by itself because an agent wrote something; the opening framing follows
    // the boards only while they first take their sizes.
    // Following an agent’s pointer is an explicit camera move. Finish measuring the requested place
    // even while its earlier write is arriving. A later write still leaves the camera alone.
    if (framing.current === 'opening') fit(undefined, true);
    else if (key && (Array.isArray(key) || cards.some(card => card.dataset.boardKey === key))) fit(key, false, focusedReading.current);
  };
  return { port, plane, camera, draw, local, world, fit, resized, stopFollowing, zoomTo, gestured, framed, projectDetail };
}
