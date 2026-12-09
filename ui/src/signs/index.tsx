// “Signs”. Keep the content and its accessible name when the person chooses
// still motion. A timer belongs to the pending read and dies with it.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { duration } from '../motion/timing.ts';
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

export function NeedsYou() {
  return <svg data-sign="needs-you" aria-hidden="true" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4" /></svg>;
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
