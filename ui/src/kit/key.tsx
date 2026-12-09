// A key in the three ranks the app has (tokens.css, “Depth by rank”): the one main key of a surface in metal, an
// ordinary key in raised graphite, and a quiet key that is words with a wash under the pointer.
// A key names its thing and its outcome.
import type { ComponentChildren, ButtonHTMLAttributes } from 'preact';

export type KeyRank = 'primary' | 'ordinary' | 'quiet';
export type KeyTone = 'gone';
/** `cap` is the key's shortcut, shown after its words; `show` holds a state still for the gallery's photographs. */
export function Key({ rank = 'ordinary', tone, cap, show, icon, children, ...rest }: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'class'> & {
  icon?:ComponentChildren; rank?: KeyRank; tone?: KeyTone; cap?: string; show?: 'hover' | 'pressed' | 'focus'; children: string;
}) {
  return (
    <button type="button" class="kit-key" data-rank={rank} data-tone={tone} data-show={show} {...rest}>
      {icon}<span>{children}</span>
      {cap && <kbd>{cap}</kbd>}
    </button>
  );
}
