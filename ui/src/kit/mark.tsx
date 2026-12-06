// A maker's own mark, as marks.ts records it: the official file where the maker publishes one, else the maker's path
// in the maker's own colour, else its letters. The kit never recolours a mark and names no colour for an agent but
// the maker's token (`--agent-<id>`).
import { MARK_FILES, MARKS, markHref } from '../marks.ts';
import { letters } from '../way.ts';

/** `maker` is the product's id as marks.ts and tokens.css spell it (claude, codex, agy, opencode, pi). `size` is the
 *  mark's width in pixels; `label` names the maker where no word beside the mark does. */
export function Mark({ maker, size = 16, label }: { maker: string; size?: number; label?: string }) {
  const id = maker.trim().toLowerCase(), one = size < 16, file = MARK_FILES[id], path = MARKS[id];
  const known = /^[a-z0-9-]+$/.test(id);
  if (id === 'you') return null;
  return (
    <svg class="amark kit-mark" viewBox="4 4 16 16" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : 'true'} style={{ '--g': size }}>
      {file ? <image href={markHref(file.href)} data-mark={file.href} x={file.x} y={file.y} width={file.size} height={file.size} />
        : path ? <path style={{ fill: `var(--agent-${id}, var(--fg))` }} d={path} transform="translate(5.5 5.5) scale(.542)" />
        : known ? <text class={one ? 'one' : undefined} x="12" y={one ? 17 : 15.6} text-anchor="middle">{letters(id).slice(0, one ? 1 : 2)}</text>
        : <circle cx="12" cy="12" r="3" fill="currentColor" />}
    </svg>
  );
}

/** The maker's own colour as a CSS value, for the one place colour may stand for an agent: its own strand. */
export const makerColour = (maker: string) => {
  const id = maker.trim().toLowerCase();
  return /^[a-z0-9-]+$/.test(id) ? `var(--agent-${id}, var(--fg))` : 'var(--fg)';
};
