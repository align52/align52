import { Key as ActionKey } from './key.tsx';
// A readable name such as start-button/paper: a thing the person copies into a chat. The page's part is quiet, the
// piece's part bright, the slash between them faint. Pressed, the name is on the clipboard and its sign is the check
// for a moment; its width never changes.
import { useEffect, useRef, useState } from 'preact/hooks';
import { duration } from '../motion/timing.ts';

function Words({ name }: { name: string }) {
  const address = /^(https?:\/\/)([^/]+)(.*)$/.exec(name);
  if (address) return <><span class="kit-address-prefix">{address[1]}</span><span class="kit-name-piece">{address[2]}{address[3] === '/' ? '' : address[3]}</span></>;
  const cut = name.indexOf('/');
  if (cut < 0) return <span class="kit-name-piece">{name}</span>;
  return <><span class="kit-name-page">{name.slice(0, cut)}</span><span class="kit-name-slash">/</span><span class="kit-name-piece">{name.slice(cut + 1)}</span></>;
}

/** The name as words only, for a place that is itself the thing to press (a tile). */
export function PlainName({ name }: { name: string }) {
  return <span class="kit-name" data-plain><Words name={name} /></span>;
}

/** The name as a thing to copy. `onCopy` replaces the clipboard write where the host has its own; `show` holds a
 *  state still for the gallery's photographs. */
export function Name({ name, onCopy, show, copyLabel }: { name: string; copyLabel?: string; onCopy?: (name: string) => void | Promise<void>; show?: 'hover' | 'pressed' | 'focus' | 'copied' }) {
  const [copied, setCopied] = useState(false), timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    await (onCopy ? onCopy(name) : navigator.clipboard.writeText(name));
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), duration('--t-linger'));
  };
  const done = copied || show === 'copied';
  return (
    <ActionKey rank="quiet" type="button" class="kit-name" data-copied={done ? '' : undefined} data-show={show === 'copied' ? undefined : show}
      aria-label={done ? `Copied ${name}` : copyLabel ?? `Copy the name ${name}`} onClick={() => void copy()}>
      <PlainName name={name} />
      <svg viewBox="0 0 16 16" aria-hidden="true">
        {done ? <path d="M3.25 8.25l3 3 6.5-6.5" /> : <><rect x="5.75" y="5.75" width="7.5" height="7.5" rx="1.75" /><path d="M10.25 3.25v-.5h-7.5v7.5h.5" /></>}
      </svg>
    </ActionKey>
  );
}
