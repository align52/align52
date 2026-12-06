// The dither fill as a surface treatment (dither.ts). A surface that takes it carries two attributes kit.css and the
// checks read, and holds one empty child for its lighter cells:
//   data-fill="solid"                    truth: nothing is taken away
//   data-fill="leaving" data-step="n"    leaving for the idea bin: step n of the dissolve; the last step (GONE) is the
//                                        still state it ends in
// The surface is cut to its standing cells, and the cells of the raster itself are a step lighter than the solid
// fill, as the site's cells are. The dissolve moves once: `useDissolve` walks the steps, one each --t-step, and stops
// at GONE. With motion reduced or the app's effects still it is at GONE at once. A thing first shown already leaving
// stands at GONE without moving.
import type { ComponentChildren, RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { duration, motionAllowed } from '../motion/timing.ts';
import { CELL, GONE, cellsImage, type Fill } from './dither.ts';

export type { Fill };

/** The step a leaving surface shows: 0 while it stays, then 1 … GONE once, then GONE. */
export function useDissolve(leaving: boolean) {
  const [step, setStep] = useState(leaving ? GONE : 0), was = useRef(leaving);
  // The walk starts with the render that shows the first step, not a frame later, so each step is one --t-step long.
  useLayoutEffect(() => {
    if (leaving === was.current) return;
    was.current = leaving;
    if (!leaving) return setStep(0);
    if (!motionAllowed()) return setStep(GONE);
    setStep(1);
    let at = 1;
    const timer = window.setInterval(() => {
      at += 1;
      setStep(at);
      if (at >= GONE) clearInterval(timer);
    }, duration('--t-step'));
    return () => clearInterval(timer);
  }, [leaving]);
  // The render in which it starts to leave already shows the first step, never the last.
  return leaving && step === 0 ? (motionAllowed() ? 1 : GONE) : step;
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
    const paint = () => {
      const cols = Math.ceil(el.offsetWidth / CELL), rows = Math.ceil(el.offsetHeight / CELL);
      mask(el, cellsImage(fill, step, cols, rows));
      if (light) mask(light, cellsImage(fill, step, cols, rows, true));
    };
    paint();
    const watch = new ResizeObserver(paint);
    watch.observe(el);
    return () => { watch.disconnect(); mask(el, ''); };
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
