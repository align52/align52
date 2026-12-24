import { useLayoutEffect, useRef } from 'preact/hooks';
import { nextFrame } from '../frame.ts';

// Keep the last complete components that fit. The full address remains on
// the focusable project label and in its hover/focus hint.
export function FolderPath({ path, inKey }: { path: string; inKey?:boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const textSize = document.documentElement.dataset.text;
  const fitted = useRef<{ path: string; width: number; textSize?: string } | null>(null);
  const fit = () => {
    const row = ref.current!;
    const width = row.clientWidth;
    fitted.current = { path, width, textSize };
    const text = row.firstElementChild!;
    if (text.textContent !== path) text.textContent = path;
    const clipped = text.scrollWidth > width;
    if (inKey) {
      // The key carries the absolute address if this is a shorthand.
      if (clipped && !row.parentElement?.title) row.title = path;
      else row.removeAttribute('title');
    }
    if (!clipped) return;
    const ends = [...path.matchAll(/[/\\]/g)];
    let lo = 0, hi = ends.length;
    const suffix = (at: number) => '…' + path.slice(ends[at]?.index ?? path.length);
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      text.textContent = suffix(mid);
      if (text.scrollWidth <= width) hi = mid;
      else lo = mid + 1;
    }
    text.textContent = lo < ends.length ? suffix(lo) : '';
  };
  // Initial observer delivery sees the final width after the head and
  // pane have both committed, still before paint. Retargeting an existing
  // address must also fit when only its contents change.
  useLayoutEffect(() => {
    const was = fitted.current;
    if (was && (was.path !== path || was.textSize !== textSize || was.width !== ref.current!.clientWidth)) fit();
  });
  useLayoutEffect(() => {
    const update = nextFrame(() => { if (ref.current!.clientWidth !== fitted.current?.width) fit(); });
    const observer = new ResizeObserver(() => {
      if (!fitted.current) fit();
      else update();
    });
    observer.observe(ref.current!);
    return () => { observer.disconnect(); update.cancel(); };
  }, [path, textSize]);
  return <span class="path" title={inKey ? undefined : path} ref={ref} data-path={path}><bdi key={path} dir="ltr">{path}</bdi></span>;
}
