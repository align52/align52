// “Signs”. Keep the content and its accessible name when the person chooses
// still motion. A timer belongs to the pending read and dies with it.
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { duration } from '../motion/timing.ts';
import { cheer } from '../prism/effects.tsx';
import './signs.css';

interface Transfer {
  have: number;
  total: number;
  stop: () => void;
}

export function Loading({
  label = 'Loading',
  local = false,
  transfer,
}: {
  label?: string;
  local?: boolean;
  transfer?: Transfer;
}) {
  const [phase, show] = useState<'waiting' | 'loading' | 'progress'>('waiting');
  const start = useRef({ time: Date.now(), have: transfer?.have ?? 0 });
  const measured = !!transfer;
  useEffect(() => {
    const timer = window.setTimeout(() => show('loading'), duration('--t-loading-delay'));
    const slow = measured ? window.setTimeout(() => show('progress'), duration('--t-progress-delay')) : undefined;
    return () => {
      clearTimeout(timer);
      clearTimeout(slow);
    };
  }, [measured]);
  const loading = phase === 'loading' && (
    <span role="status" aria-label={label} data-sign="loading" class={local ? 'loading-spinner' : 'loading-skeleton'} />
  );
  if (!transfer) return loading || null;
  // Rule 7. Estimate from bytes observed during this transfer. A stalled
  // transfer has no measured rate yet and keeps its Stop key available.
  const rate = (transfer.have - start.current.have) / Math.max(1, Date.now() - start.current.time);
  const seconds = rate > 0 ? Math.ceil((transfer.total - transfer.have) / rate / 1000) : null;
  return (
    <>
      {loading}
      {phase === 'progress' && (
        <>
          <progress class="got" max={transfer.total} value={transfer.have} aria-label={label} />
          <span class="v">
            {seconds === null
              ? 'Estimating time left…'
              : seconds > 60
                ? 'About ' + Math.ceil(seconds / 60) + ' min left'
                : 'About ' + Math.max(1, seconds) + ' s left'}
          </span>
        </>
      )}
      <button type="button" class="btn danger" onClick={transfer.stop}>
        Stop
      </button>
    </>
  );
}

// “Signs”. The place keeps the mark when a person leaves and comes back.
export interface Arrival {
  revision: number;
  seen: boolean;
}
export function Arrived({ arrival, label = 'Changed' }: { arrival?: Arrival; label?: string }) {
  const [first] = useState(() => !arrival?.seen);
  useLayoutEffect(() => {
    if (arrival) arrival.seen = true;
  }, [arrival]);
  return (
    <span data-sign="arrived" data-seen={!first || undefined} role="img" aria-label={label} title={label}>
      <svg width="7" height="7" viewBox="0 0 8 8" aria-hidden="true">
        <circle cx="4" cy="4" r="4" fill="currentColor" />
      </svg>
    </span>
  );
}

export function NeedsYou() {
  return <svg data-sign="needs-you" aria-hidden="true" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" /></svg>;
}

// “Realignment”, rule 6: open points belong to the agent that drew the part. The count is a quiet fact in the
// Challenge tool's colour; amber stays for a terminal that waits at an agent's prompt.
export function ChallengeCount({count, open = false}: {count: number; open?: boolean}) {
  return count > 0 ? <small class="challenge-count"><svg data-sign="challenge-point" aria-hidden="true" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" /></svg>{count} {open ? 'open' : count === 1 ? 'challenge' : 'challenges'}</small> : null;
}

interface Message {
  children: ComponentChildren;
  class?: string;
  as?: 'p' | 'span' | 'pre' | 'section' | 'div';
}
// A result row already carries its red agent mark in the leading column.
export function Failed({ as: Tag = 'p', class: cls, children, hasMark = false }: Message & { hasMark?: boolean }) {
  return (
    <Tag role="alert" class={cls} data-sign="failed" data-marked={hasMark || undefined}>
      {children}
    </Tag>
  );
}
export function Refused({ children, class: cls, id }: Message & { id?: string }) {
  return (
    <p id={id} role="alert" class={cls} data-sign="refused">
      {children}
    </p>
  );
}
export function Done({ children, celebrate = true }: { children: ComponentChildren; celebrate?: boolean }) {
  const id = useId();
  // “Package 30”, point 6. Sparks when something is kept, at the press that kept it and never when shown again.
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (celebrate && ref.current) cheer(ref.current);
  }, []);
  return (
    <span data-sign="done" ref={ref}>
      <svg aria-hidden="true" viewBox="0 0 12 12">
        <defs>
          <clipPath id={id}>
            <rect width="12" height="12" />
          </clipPath>
        </defs>
        <path clip-path={'url(#' + id + ')'} d="m1.5 6 3 3 6-6.5" />
      </svg>
      {children}
    </span>
  );
}
