// “Craft”, the shared foundation (docs/build/craft-foundation.md): the cut of a machine string and the signs of work
// (the shimmering word, the running clock).
import type { ButtonHTMLAttributes, ComponentChildren, HTMLAttributes } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { count, installWork, type ClockForm } from './clock.ts';
import { installReveal } from './cut.ts';
import '../draw/draw.css';
import './craft.css';

installWork();
installReveal();

export { fontOf, roomBeside, wholeWords } from './cut.ts';

type Div = Omit<HTMLAttributes<HTMLDivElement>, 'class'>;

/** The shimmering word: words of work (“Running”, “Claude Code writes in Core”), a crest of light crossing them while
 *  the work goes on. Still, it is the words in their own tone. */
export function Shimmer({ children }: { children: string }) {
  return (
    <span class="craft-shimmer">
      {children}
      <span data-work="shimmer" data-words={children} aria-hidden="true" />
    </span>
  );
}

/** The running clock: the time since `since` (ms since the epoch), “0:42”, counted on the window's one timer while it
 *  is on screen. */
export function Clock({ since, form = 'clock' }: { since: number; form?: ClockForm }) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => (ref.current ? count(ref.current, since, form) : undefined), [since, form]);
  return <span class="craft-clock" data-since={since} ref={ref} />;
}
