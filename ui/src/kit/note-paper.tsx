import type { RefObject } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';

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
  if (onInput) return <textarea class="kit-note-paper" aria-label="Note" ref={inputRef} readOnly={readOnly}
    placeholder="Write a note" value={value} onInput={e => onInput(e.currentTarget.value)}/>;
  return <div ref={page} class="kit-note-paper">{value}</div>;
}
