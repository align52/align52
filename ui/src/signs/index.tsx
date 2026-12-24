import { Key as ActionKey } from '../kit/key.tsx';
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
      <ActionKey type="button" class="btn danger" onClick={transfer.stop}>
        Stop
      </ActionKey>
    </>
  );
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
      <svg class="kit-refused-mark" width="12" height="12" viewBox="0 0 16 16" aria-hidden="true">
        <path fill="currentColor" d="M2 2h2v2h-2ZM12 2h2v2h-2ZM4 4h2v2h-2ZM10 4h2v2h-2ZM6 6h2v2h-2ZM8 6h2v2h-2ZM6 8h2v2h-2ZM8 8h2v2h-2ZM4 10h2v2h-2ZM10 10h2v2h-2ZM2 12h2v2h-2ZM12 12h2v2h-2Z" />
      </svg>
      <span>{children}</span>
    </p>
  );
}
