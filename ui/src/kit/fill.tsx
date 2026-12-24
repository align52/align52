// The dither fill as a surface treatment (dither.ts). A surface that takes it carries two attributes kit.css and the
// checks read, and holds one empty child for its lighter cells:
//   data-fill="solid"                    truth: nothing is taken away
//   data-fill="leaving" data-step="n"    leaving for the idea bin: step n of the dissolve; the last step (GONE) is the
//                                        still state it ends in
// The surface is cut to its standing cells, and the cells of the raster itself are a step lighter than the solid
// fill, as the site's cells are. The dissolve moves once: `useDissolve` walks the steps over --t-settle-short and stops
// at GONE. With motion reduced or the app's effects still it is at GONE at once. A thing first shown already leaving
// stands at GONE without moving.
import type { ComponentChildren, RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { duration, motionAllowed, onMotionStop } from '../motion/timing.ts';
import { CELL, GONE, cellsImage, type Fill } from './dither.ts';

export type { Fill };

/** One receipt, also used by the board's note count. */
export function walkDissolve(setStep:(at:number) => void) {
  if (document.hidden || !motionAllowed()) return setStep(GONE);
  setStep(1);
  let at = 1;
  const stop = () => { clearInterval(timer); unwatch(); };
  const finish = () => { stop(); setStep(GONE); };
  const unwatch = onMotionStop(finish);
  const timer = window.setInterval(() => {
    if (++at >= GONE) finish();
    else setStep(at);
  }, duration('--t-settle-short') / (GONE - 1));
  return stop;
}

/** The step a leaving surface shows: 0 while it stays, then 1 … GONE once, then GONE. */
export function useDissolve(leaving: boolean) {
  const [step, setStep] = useState(leaving ? GONE : 0), was = useRef(leaving);
  // The first mask is on screen at t=0. GONE completes the receipt at the end of the last interval.
  useLayoutEffect(() => {
    if (leaving === was.current) return;
    was.current = leaving;
    if (!leaving) return setStep(0);
    return walkDissolve(setStep);
  }, [leaving]);
  // The render in which it starts to leave already shows the first step, never the last.
  return leaving && step === 0 ? (!document.hidden && motionAllowed() ? 1 : GONE) : step;
}

const mask = (el: HTMLElement, image: string) => {
  el.style.setProperty('-webkit-mask-image', image);
  el.style.setProperty('mask-image', image);
};
/** Cut `surface` to its standing cells and `cells`, its child, to the cells of the raster, at the surface's own
 *  size; again whenever that size changes. */
export function useRaster(fill: Fill, step = GONE) {
  const surface = useRef<HTMLDivElement>(null), cells = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = surface.current, light = cells.current;
    if (!el) return;
    if (fill === 'solid') return mask(el, '');
    const port = el.closest('.pb-port');
    const paint = () => {
      if (port) {
        // The plane may be at a fractional zoom. Lay the lattice out on whole screen
        // pixels and map it back once, with the brighter cells at the same origin.
        const box = el.getBoundingClientRect(), z = box.width / el.offsetWidth;
        if (!z) return;
        const cell = Math.max(1, Math.round(CELL * z));
        const x = Math.floor(box.left), y = Math.floor(box.top);
        const cols = Math.ceil((box.right - x) / cell), rows = Math.ceil((box.bottom - y) / cell);
        for (const part of [el,light]) {
          if (!part) continue;
          const rect = part === el ? box : part.getBoundingClientRect();
          part.style.maskPosition = (x - rect.left) / z + 'px ' + (y - rect.top) / z + 'px';
          part.style.maskSize = cols * cell / z + 'px ' + rows * cell / z + 'px';
          mask(part, cellsImage(fill,step,cols,rows,part === light,cell));
        }
        return;
      }
      const cols = Math.ceil(el.offsetWidth / CELL), rows = Math.ceil(el.offsetHeight / CELL);
      mask(el, cellsImage(fill, step, cols, rows));
      if (light) mask(light, cellsImage(fill, step, cols, rows, true));
    };
    paint();
    const watch = new ResizeObserver(paint);
    watch.observe(el);
    port?.addEventListener('boardview',paint);
    return () => {
      watch.disconnect();
      port?.removeEventListener('boardview',paint);
      for (const part of [el,light]) if (part) {
        mask(part, '');
        part.style.maskPosition = part.style.maskSize = '';
      }
    };
  }, [fill, step]);
  return { surface, cells };
}

/** The attributes of a fill, to spread on the element that carries it. */
export const fillOf = (fill: Fill, step = GONE) => ({ 'data-fill': fill, 'data-step': fill === 'leaving' ? step : undefined });
/** The child that holds a rastered surface's lighter cells. It is the surface's last child. */
export const Cells = ({ at }: { at: RefObject<HTMLElement | null> }) => <i class="kit-cells" ref={at} aria-hidden="true" />;

/** A surface with the treatment, for a place that has no element of its own to carry it. */
export function Dither({ fill, step, class: cls, children }: { fill: Fill; step?: number; class?: string; children?: ComponentChildren }) {
  const walked = useDissolve(fill === 'leaving'), at = step ?? walked, raster = useRaster(fill, at);
  return <div class={'kit-dither' + (cls ? ' ' + cls : '')} ref={raster.surface} {...fillOf(fill, at)}>{children}<Cells at={raster.cells} /></div>;
}
