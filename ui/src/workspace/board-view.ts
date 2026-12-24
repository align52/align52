// Only the board plane moves during wheel and native WebKit gesture events.
// Layout and card rendering stay outside the pointer's hot path.
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { nextFrame } from '../frame.ts';
import { duration, motionAllowed, onMotionStop, token } from '../motion/timing.ts';
import { gridAt, ZOOM } from './board-scale.ts';

export type XY = { x: number; y: number };
export type FrameTarget = string | string[] | { area: string };

function parseCubicBezier(raw: string): (u: number) => number {
  const m = /cubic-bezier\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\)/.exec(raw);
  if (!m) return (u) => u;
  const [x1, y1, x2, y2] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  const ax = 1 - 3 * x2 + 3 * x1, bx = 3 * x2 - 6 * x1, cx = 3 * x1;
  const ay = 1 - 3 * y2 + 3 * y1, by = 3 * y2 - 6 * y1, cy = 3 * y1;
  const sx = (t: number) => ((ax * t + bx) * t + cx) * t;
  const dx = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  const sy = (t: number) => ((ay * t + by) * t + cy) * t;
  return (u: number) => {
    if (u <= 0) return 0;
    if (u >= 1) return 1;
    let t = u;
    for (let i = 0; i < 6; i++) {
      const err = sx(t) - u;
      if (Math.abs(err) < 1e-6) break;
      const d = dx(t);
      if (Math.abs(d) < 1e-6) break;
      t = Math.max(0, Math.min(1, t - err / d));
    }
    return sy(t);
  };
}
/** The zoom at which the camera frames one place (`fit(key)`: Show on board, a place reached with the keyboard): its
 *  words read comfortably, half again their size, while the room around shows its neighbours. A larger place takes the
 *  zoom that fits it. */
export const READ_ZOOM = 1.5;
/** The room of the board that nothing lies over, in the port's own coordinates: the tool tray at its left keeps what
 *  stands under it. */
export function freeRoom(port: HTMLElement) {
  const p = port.getBoundingClientRect(), gap = 8;
  const over = (r?: DOMRect) => !!r && r.width > 0 && r.height > 0 && r.right > p.left && r.left < p.right && r.bottom > p.top && r.top < p.bottom;
  const tray = port.parentElement?.querySelector('.pb-tools')?.getBoundingClientRect();
  const left = over(tray) && tray!.left < p.left + p.width / 2 ? Math.max(0, tray!.right - p.left + gap) : 0;
  return { x: left, y: 0, w: Math.max(1, port.clientWidth - left), h: Math.max(1, port.clientHeight) };
}
/** The boards on screen, so the zoom shortcuts (⌘=, ⌘- and ⌘0, the window's own commands) reach the board in the
 *  focused project pane before they fall back to the terminal's text size. */
const boards = new Set<{ port: HTMLElement; scope: string; zoomBy: (factor: number | 0) => void }>();
export function zoomFocusedBoard(step: 1 | -1 | 0) {
  const active = document.activeElement;
  for (const b of boards) {
    const pane = b.port.closest('.pane') ?? b.port;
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
    plane = useRef<HTMLDivElement>(null),
    grid = useRef<HTMLDivElement>(null);
  const focusedPlace = useRef<FrameTarget | undefined>(undefined);
  const focusedAt = useRef(-Infinity);
  /** Whether the place in focus is framed at reading size, so that a refit keeps that size. */
  const focusedReading = useRef(false);
  const camera = useRef({ x: 0, y: 0, z: 1 });
  const framing = useRef<'opening' | 'all' | 'place' | 'manual'>('opening');
  const glideStop = useRef<(() => void) | null>(null);
  const cancelGlide = () => {
    glideStop.current?.();
    glideStop.current = null;
  };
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
    // The zoom is one transform on a plane that is painted, never cached: the engine draws text, notes, marks and the
    // stills' documents at the final scale, as sharp at every zoom as at 100 %, during a gesture too. A composited plane
    // would be cached at 100 % and resampled; WKWebView composites a transformed element as soon as anything in it is
    // composited or overlaps a composited layer, so stills flatten their documents (thumbnail.tsx) and the port is a
    // layer of its own (board.css). CSS zoom would lay the text out again (WebKit picks other optical sizes and keeps a
    // 9 px floor), so words would change their width with the zoom.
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
    const ground = grid.current!;
    const { pitch, blend } = gridAt(z);
    // The first dot is one quarter of a square in from each edge. It stands at world (0,0).
    ground.style.backgroundPosition = (x - pitch / 4) + 'px ' + (y - pitch / 4) + 'px';
    ground.style.setProperty('--grid-size', pitch + 'px');
    ground.style.setProperty('--grid-blend', String(blend));
  };
  const local = (x: number, y: number) => {
    const rect = port.current!.getBoundingClientRect();
    return { x: x - rect.left, y: y - rect.top };
  };
  const world = (p: XY) => {
    const c = camera.current;
    return { x: Math.round((p.x - c.x) / c.z), y: Math.round((p.y - c.y) / c.z) };
  };
  const stopFollowing = () => { cancelGlide(); focusedPlace.current = undefined; framing.current = 'manual'; frameOn(undefined); };
  /** The person zooms or pans: the zoom control appears for the gesture and a moment after it (section 1 of the
   *  owner's first try, 2026-11-28). A fit or a pointer's arrival is no gesture. */
  const gestured = () => port.current?.dispatchEvent(new Event('boardgesture'));
  const zoom = (point: XY, scale: number) => {
    stopFollowing();
    const c = camera.current,
      z = Math.max(ZOOM.min, Math.min(ZOOM.max, scale)),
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
  const computeTarget = (key?: FrameTarget, opening = false, read = false, fill = false): { x: number; y: number; z: number } | null => {
    if (!port.current || !plane.current) return null;
    const isArea = !!key && typeof key === 'object' && !Array.isArray(key);
    const nodes = [...plane.current.querySelectorAll<HTMLElement>(':scope > [data-board-key], :scope > [data-fits]')].filter(
      (el) => !key || (isArea ? el.dataset.area === key.area : Array.isArray(key) ? key.includes(el.dataset.boardKey ?? '') : el.dataset.boardKey === key),
    );
    if (!nodes.length) return null;
    const left = Math.min(...nodes.map((n) => n.offsetLeft)),
      top = Math.min(...nodes.map((n) => n.offsetTop));
    const width = Math.max(...nodes.map((n) => n.offsetLeft + n.offsetWidth)) - left;
    const height = Math.max(...nodes.map((n) => n.offsetTop + n.offsetHeight)) - top;
    const w = port.current.clientWidth,
      h = port.current.clientHeight;
    if (!w || !h) return null;
    // “Board order”: one place stands in the middle of the free room at a zoom where its words read comfortably, with
    // its docked rows, clear of the tool tray and the task field.
    // “Same page”: framed at reading size, a place shows at 100 % or the largest zoom at which it fits.
    if (key) {
      const room = freeRoom(port.current), margin = 24;
      const z = Math.min(fill ? ZOOM.max : read ? 1 : READ_ZOOM, Math.max(1, room.w - 2 * margin) / width, Math.max(1, room.h - 2 * margin) / height);
      return { z, x: room.x + room.w / 2 - (left + width / 2) * z, y: room.y + room.h / 2 - (top + height / 2) * z };
    }
    // “Same page”: everything is framed in the room the tool tray and the task field leave. A part's canvas that would
    // open smaller than reading size opens at its caption and first groups instead.
    const room = freeRoom(port.current);
    if (scope) {
      const margin = 32;
      const fitted = Math.min(1, Math.max(1, room.w - 2 * margin) / width, Math.max(1, room.h - 2 * margin) / height);
      // A part opens as a page reads, at 100 % from its caption at the top left, never shrunk to fit everything; F
      // frames everything in the middle.
      if (opening) return { z: 1, x: room.x + margin - left, y: room.y + margin - top };
      return { z: fitted, x: room.x + room.w / 2 - (left + width / 2) * fitted, y: room.y + room.h / 2 - (top + height / 2) * fitted };
    }
    // Change 12. Leave the controls clear of the cards. If seeing the whole
    // board would shrink the type, start at its purpose; F still fits everything.
    const innerWidth = Math.max(1, room.w - 32), innerHeight = Math.max(1, room.h - 48);
    let z = Math.min(1, innerWidth / width, innerHeight / height);
    let cx = left + width / 2, cy = top + height / 2;
    if (opening && w <= 460) {
      const anchor = nodes.find(n => n.dataset.boardKey === 'purpose') ?? nodes[0]!;
      return {z:1, x:room.x+12-anchor.offsetLeft, y:Math.max(16,(h-anchor.offsetHeight)/2)-anchor.offsetTop};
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
    return { z, x: room.x + room.w / 2 - cx * z, y: room.y + room.h / 2 - cy * z };
  };
  const fit = (key?: FrameTarget, opening = false, read = false, fill = false) => {
    cancelGlide();
    framing.current = key ? 'place' : opening ? 'opening' : 'all';
    if (key && key !== focusedPlace.current) focusedAt.current = performance.now();
    focusedPlace.current = key;
    focusedReading.current = !!key && read;
    frameOn(typeof key === 'string' ? key : undefined);
    const target = computeTarget(key, opening, read, fill);
    if (!target) return;
    camera.current = target;
    draw(true);
  };
  /** Glide the camera smoothly to frame one page or area using `--t-view-change` and `--ease-glide`;
   *  snaps directly to the end state under Effects: Still, reduced motion, or when already framed. */
  const glide = (key: FrameTarget, read = true, onArrive?: () => void) => {
    cancelGlide();
    framing.current = 'place';
    focusedAt.current = performance.now();
    focusedPlace.current = key;
    focusedReading.current = read;
    frameOn(typeof key === 'string' ? key : undefined);
    const target = computeTarget(key, false, read, false);
    if (!target) return;
    const from = { ...camera.current };
    const close = Math.abs(from.x - target.x) < 0.5 && Math.abs(from.y - target.y) < 0.5 && Math.abs(from.z - target.z) < 0.001;
    const ms = duration('--t-view-change');
    if (close || !motionAllowed() || document.hidden || !(ms > 0)) {
      camera.current = target;
      framing.current = 'manual';
      focusedPlace.current = undefined;
      draw(true);
      onArrive?.();
      return;
    }
    const ease = parseCubicBezier(token('--ease-glide'));
    const start = performance.now();
    let raf = 0;
    let finished = false;
    const stop = () => {
      if (finished) return;
      finished = true;
      cancelAnimationFrame(raf);
      unwatch();
      if (glideStop.current === stop) glideStop.current = null;
    };
    const settleNow = () => {
      if (finished) return;
      stop();
      camera.current = { ...(computeTarget(key, false, read, false) ?? target) };
      framing.current = 'manual';
      focusedPlace.current = undefined;
      draw(true);
      onArrive?.();
    };
    const unwatch = onMotionStop(settleNow);
    glideStop.current = stop;
    const step = (now: number) => {
      if (finished) return;
      const u = Math.max(0, Math.min(1, (now - start) / ms));
      if (u >= 1) {
        settleNow();
        return;
      }
      const t = ease(u);
      camera.current = {
        x: from.x + (target.x - from.x) * t,
        y: from.y + (target.y - from.y) * t,
        z: from.z + (target.z - from.z) * t,
      };
      draw();
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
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
      if (!el.clientWidth || !el.clientHeight) return;
      if (el.clientWidth !== width || el.clientHeight !== height) {
        width = el.clientWidth;
        height = el.clientHeight;
        if (framing.current !== 'manual') fit(focusedPlace.current, framing.current === 'opening', focusedReading.current);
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
      cancelGlide();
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
    else if (key && (typeof key !== 'string' || cards.some(card => card.dataset.boardKey === key))) fit(key, false, focusedReading.current);
  };
  return { port, plane, grid, camera, draw, local, world, fit, glide, resized, stopFollowing, zoomTo, gestured, framed, projectDetail };
}
