// Rows between hairlines: a mark, a label, and a value at the right. A row the person acts on is the whole target.
import type { ComponentChildren } from 'preact';
import { h, type ButtonHTMLAttributes, type HTMLAttributes } from 'preact';

export interface RowProps {
  /** What stands before the label: a maker's mark or a small icon. */
  mark?: ComponentChildren;
  label: string;
  /** A second, quieter word after the label (what a session works on). It leaves first where the row is narrow. */
  note?: string;
  /** The right-hand value: a figure, a state word, a key cap. */
  value?: ComponentChildren;
  /** With it the row is a key; `says` is the whole outcome for assistive technology. */
  onPress?: () => void;
  says?: string;
  show?: 'hover' | 'pressed' | 'focus';
}

/** One boundary shared by list items and form rows, without changing their native semantics. */
export function RowSurface({as = 'div', class: classes = '', ...props}: HTMLAttributes<HTMLElement> & Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'type'|'disabled'|'value'> & {as?:'li'|'div'|'button'|'section'}) {
  return h(as, {...props, class:'kit-row-surface ' + classes});
}

export function ListRow({children, label, selected, className = ''}: {children:ComponentChildren; label?:string; selected?:boolean; className?:string}) {
  return <RowSurface as="li" class={'kit-row ' + className} aria-label={label} data-selected={selected || undefined}>{children}</RowSurface>;
}

export function Row({ mark, label, note, value, onPress, says, show }: RowProps) {
  const inner = (
    <>
      <span class="kit-row-mark">{mark}</span>
      <span class="kit-row-label">{label}</span>
      {note && <span class="kit-row-note">{note}</span>}
      {value !== undefined && <span class="kit-row-value">{value}</span>}
    </>
  );
  return (
    <ListRow>
      {onPress ? <button type="button" aria-label={says} data-show={show} onClick={onPress}>{inner}</button> : <div>{inner}</div>}
    </ListRow>
  );
}

export function RowList({ label, children, variant = 'tone' }: { variant?: 'tone' | 'raster'; label: string; children: ComponentChildren }) {
  return <ul class="kit-rows" data-variant={variant} aria-label={label}>{children}</ul>;
}

export interface GiveSession {
  id: string;
  maker: string;
  by: string;
  works?: string;
  state: string;
  creator?: boolean;
  resumes?: boolean;
}
