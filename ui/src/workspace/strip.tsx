// A strip at the foot of a session's pane (design/agent-setup: `.strip`, `tellStrip`, `askStrip`): one sign, a line
// that says what happened, one that says who asked or why, and at most a key or two. A strip that asks has a quiet
// close key; one that only tells has none, and leaves by itself (strips.ts).
import type { ComponentChildren } from 'preact';
import { Key as ActionKey } from '../kit/key.tsx';
import { I } from '../ui.tsx';

export type FootStripProps = {
  /** `asks` in the attention colour, `done` in the cool one; none for a plain strip. */
  tone?: 'asks' | 'done';
  title: string;
  sub: string;
  /** The strip's keys, in the kit's `Key`. */
  keys?: ComponentChildren;
  /** Given for a strip that asks: its close key. The session's row keeps its sign. */
  onClose?: () => void;
  /** What closing does, on the close key: say what is left undone. */
  closeHint?: string;
  /** The second line wraps instead of being cut: for a line whose every word matters. */
  wrap?: boolean;
};

export function FootStrip({ tone, title, sub, keys, onClose, closeHint = 'Close. The sign on the session’s row brings it back.', wrap }: FootStripProps) {
  return (
    <div class="strip foot-strip" data-s={tone} role={onClose ? 'group' : 'status'} aria-label={title}>
      <span class="foot-sign" data-s={tone} aria-hidden="true" />
      <div class="strip-words"><b title={title}>{title}</b><span class={wrap ? 'wrap' : undefined} title={sub}>{sub}</span></div>
      {keys}
      {onClose && (
        <ActionKey rank="quiet" square type="button" aria-label={closeHint} title={closeHint} onClick={onClose}>
          <I n="x" />
        </ActionKey>
      )}
    </div>
  );
}
