import type { RefObject } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Field } from './field.tsx';

/** Editing and reading use the same inset and measure. Fade only text that extends below the paper. */
export function NotePaper({value, onInput, inputRef, readOnly}: {
  value: string; onInput?: (value:string) => void; inputRef?: RefObject<HTMLTextAreaElement | null>; readOnly?: boolean;
}) {
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = page.current;
    if (!el) return;
    const measure = () => el.toggleAttribute('data-overflow', el.scrollHeight > el.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [value, !!onInput]);
  if (onInput) {
    return (
      <Field
        lines
        paper="leaf"
        hint="Note"
        placeholder="Write a note"
        value={value}
        onInput={onInput}
        inputRef={inputRef}
        readOnly={readOnly}
        class="kit-note-paper-box"
        inputClass="kit-note-paper"
      />
    );
  }
  return <div ref={page} class="kit-note-paper">{value}</div>;
}
