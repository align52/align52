// A typing field that looks like one and stays light: a faint fill, a hairline, the text caret, and a noun as its
// hint. One line, or several that grow with what is typed.

interface FieldProps {
  /** A noun: what the field holds (“Note”, “Name”). It is the hint and the field's name. */
  hint: string;
  value?: string;
  onInput?: (value: string) => void;
  /** Several lines: the field starts three lines high and grows. */
  lines?: boolean;
  disabled?: boolean;
  /** Holds the focused look still for the gallery's photographs. */
  show?: 'focus';
}

export function Field({ hint, value, onInput, lines = false, disabled, show }: FieldProps) {
  const input = (e: Event) => onInput?.((e.currentTarget as HTMLInputElement | HTMLTextAreaElement).value);
  return lines
    ? <textarea class="kit-field" data-lines rows={3} placeholder={hint} aria-label={hint} value={value} disabled={disabled} data-show={show} onInput={input} spellcheck={false} />
    : <input class="kit-field" type="text" placeholder={hint} aria-label={hint} value={value} disabled={disabled} data-show={show} onInput={input} spellcheck={false} autocomplete="off" />;
}

/** The hidden copy reserves exactly the width of the input's text, including spaces. */
export function DitherField(props: Omit<FieldProps, 'lines' | 'value'> & { value: string }) {
  return <div class="kit-dither-field">
    <div class="kit-field-ground" aria-hidden="true">
      <span>{props.value}</span><div class="kit-raster" />
    </div>
    <Field {...props} />
  </div>;
}
