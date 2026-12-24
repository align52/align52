import { nextFrame } from '../../frame.ts';
import type { ComponentChildren, RefObject } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

/** Place controls in viewport coordinates so zoom changes the page without shrinking its keys. */
/** A card's tray is as wide as its three whole keys need and stands centred on the card, so it reaches past each side by
 *  the same little (inside the gap between cards). Where the card on screen is narrower than that, the tray shrinks with the
 *  card so it never reaches further than the gap, which shrinks with it. */
export const TRAY_GAP = 24;

export function SelectionTray({port, selector, above, trayAbove, card, children}: {port:RefObject<HTMLDivElement | null>; selector:string; above?:boolean; trayAbove?:boolean; card?:boolean; children:ComponentChildren}) {
  const tray = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const board = port.current!, el = tray.current!, anchor = board.querySelector<HTMLElement>(selector);
    const target = trayAbove === undefined ? anchor : anchor?.closest('.pb-tile')?.querySelector<HTMLElement>('.kit-tile');
    if (!target) return;
    const place = () => {
      const area = board.getBoundingClientRect(), box = target.getBoundingClientRect();
      const zoom = card ? Math.min(1, box.width / target.offsetWidth) : 1;
      const gap = 6 * zoom;
      const left = Math.max(gap, box.left - area.left);
      // Wrap tile keys at the edge before shifting the tray away from its anchor.
      if (!card) el.style.maxWidth = above || trayAbove !== undefined ? '' : Math.max(0, area.width - left - gap) + 'px';
      // A card's tray never wraps; it shrinks with a card smaller than its own keys need.
      const natural = el.offsetWidth, shrink = card ? Math.min(1, (box.width + 2 * .75 * TRAY_GAP * zoom) / natural) : 1;
      if (card) el.style.transform = shrink < 1 ? 'scale(' + shrink + ')' : '';
      const w = natural * shrink, h = el.offsetHeight * shrink;
      el.style.visibility = box.right < area.left || box.left > area.right || box.bottom < area.top || box.top > area.bottom ? 'hidden' : 'visible';
      if (card) {
        // Centred on the card. At the window's edge the tray gives way inward to keep its keys whole, as far as it still spans
        // the part of its card the window shows; a card out of the window keeps its tray, which would else lie on another card.
        const centred = box.left - area.left + (box.width - w) / 2, inWindow = Math.max(gap, Math.min(centred, area.width-w-gap));
        const seenLeft = Math.max(box.left, area.left) - area.left, seenRight = Math.min(box.right, area.right) - area.left;
        const flushLeft = seenLeft, flushRight = seenRight - w;
        el.style.left = (seenRight <= seenLeft ? centred
          : Math.max(Math.min(flushLeft, flushRight), Math.min(inWindow, Math.max(flushLeft, flushRight)))) + 'px';
      } else el.style.left = Math.max(gap, Math.min(left, area.width-w-gap)) + 'px';
      const bottom = box.bottom-area.top+gap, top = box.top-area.top-h-gap;
      const useTop = trayAbove === undefined ? (above || bottom+h > area.height) && top >= gap : trayAbove;
      el.style.top = Math.max(gap, Math.min(useTop ? top : bottom, area.height-h-gap)) + 'px';
    };
    place();
    const resized = nextFrame(place);
    const observer = new ResizeObserver(resized);
    for (const node of [board, el, target]) observer.observe(node);
    board.addEventListener('boardview',place);
    const moves = new MutationObserver(place);
    moves.observe(target.closest('[data-area],[data-board-key]') ?? target,{attributes:true,attributeFilter:['style']});
    return () => { resized.cancel(); moves.disconnect(); observer.disconnect(); board.removeEventListener('boardview',place); };
  },[port,selector,above,trayAbove,card,children]);
  return <div ref={tray} class="kit-selection pb-selection" data-card={card || undefined} role="group" aria-label="Selection actions">{children}</div>;
}
