import { nextFrame } from '../../frame.ts';
import type { ComponentChildren, RefObject } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

/** Place controls in viewport coordinates so zoom changes the page without shrinking its keys. */
export function SelectionTray({port, selector, above, children}: {port:RefObject<HTMLDivElement | null>; selector:string; above?:boolean; children:ComponentChildren}) {
  const tray = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const board = port.current!, el = tray.current!, target = board.querySelector<HTMLElement>(selector);
    if (!target) return;
    const place = () => {
      const area = board.getBoundingClientRect(), box = target.getBoundingClientRect();
      const gap = 6;
      const left = Math.max(gap, box.left - area.left);
      // Wrap tile keys at the edge before shifting the tray away from its anchor.
      if (!above) el.style.maxWidth = Math.max(0, area.width - left - gap) + 'px';
      const w = el.offsetWidth, h = el.offsetHeight;
      el.style.visibility = box.right < area.left || box.left > area.right || box.bottom < area.top || box.top > area.bottom ? 'hidden' : 'visible';
      el.style.left = Math.max(gap, Math.min(left, area.width-w-gap)) + 'px';
      const bottom = box.bottom-area.top+gap, top = box.top-area.top-h-gap;
      el.style.top = Math.max(gap, Math.min((above || bottom+h > area.height) && top >= gap ? top : bottom, area.height-h-gap)) + 'px';
    };
    place();
    const resized = nextFrame(place);
    const observer = new ResizeObserver(resized);
    for (const node of [board, el, target]) observer.observe(node);
    board.addEventListener('boardview',place);
    const moves = new MutationObserver(place);
    moves.observe(target.closest('[data-area],[data-board-key]') ?? target,{attributes:true,attributeFilter:['style']});
    return () => { resized.cancel(); moves.disconnect(); observer.disconnect(); board.removeEventListener('boardview',place); };
  },[port,selector,above,children]);
  return <div ref={tray} class="kit-selection pb-selection" role="group" aria-label="Selection actions">{children}</div>;
}
