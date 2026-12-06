// A fold animates its grid row height. Reduced motion makes the change immediate.
import type { ComponentChildren, Ref } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { duration, motionAllowed } from '../motion/timing.ts';

/** Explicit lifecycle state of a fold: absent when closed, opening/closing while transitioning, open at rest. */
export type FoldState = 'opening' | 'open' | 'closing';

/** What the fold's own element takes: its class, whether it stands open, whether its row is on its way, and its state. */
export type FoldProps = {
  ref: Ref<HTMLDivElement>;
  class: string;
  'data-open'?: true;
  'data-moving'?: true;
  'data-fold-state'?: FoldState;
  onTransitionEnd: (e: TransitionEvent) => void;
};

/** A fold that is `open`. While it closes it stays in the page until its row has gone to nothing. `still`: this
 *  change is no answer to a press on the fold (the window travels to an entry), so the fold opens or closes at once. */
export function useFold(open: boolean, still = false): { shown: boolean; props: FoldProps } {
  const [shown, show] = useState(open);
  const [unfolded, unfold] = useState(open);
  const [moving, move] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) return void (first.current = false);
    if (still || !motionAllowed()) {
      show(open);
      unfold(open);
      move(false);
      return;
    }
    move(true);
    if (open) show(true);
    else unfold(false);
  }, [open]);
  // Opening: the fold stands closed for a frame, so that its row has a height to grow from, and then opens.
  useEffect(() => {
    if (!open || !shown || unfolded) return;
    let inner = 0;
    const outer = requestAnimationFrame(() => (inner = requestAnimationFrame(() => unfold(true))));
    return () => (cancelAnimationFrame(outer), cancelAnimationFrame(inner));
  }, [open, shown, unfolded]);
  // The row's time is the fold's: it settles when its transition ends, or when that time has passed without one.
  const settle = () => {
    move(false);
    if (!open) show(false);
  };
  useEffect(() => {
    if (!moving || (open && !unfolded)) return;
    const timer = setTimeout(settle, duration(open ? '--t-menu-in' : '--t-menu-out') + duration('--t-fold-grace'));
    return () => clearTimeout(timer);
  }, [moving, open, unfolded]);
  // A fold that does not move follows `open` in the same drawing, so whatever reads the page after it (a scroll to the
  // entry it holds) finds it as it will stand.
  const atOnce = still || !motionAllowed();
  const state: FoldState | undefined = atOnce
    ? (open ? 'open' : undefined)
    : moving ? (open ? 'opening' : 'closing') : (open ? 'open' : undefined);
  return {
    shown: atOnce ? open : shown,
    props: {
      ref,
      class: 'fold-row',
      'data-open': (atOnce ? open : unfolded) || undefined,
      'data-moving': (!atOnce && moving) || undefined,
      'data-fold-state': state,
      onTransitionEnd: (e) => {
        if (e.target === ref.current && e.propertyName === 'grid-template-rows' && unfolded === open) settle();
      },
    },
  };
}

/** A fold drawn by its caller: `children` receives the fold's own element's properties, and nothing is drawn while
 *  the fold is closed and still. */
export function Fold({ open, still, children }: { open: boolean; still?: boolean; children: (fold: FoldProps) => ComponentChildren }) {
  const { shown, props } = useFold(open, still);
  return shown ? <>{children(props)}</> : null;
}
