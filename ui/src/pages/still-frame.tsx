import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { paint, shell } from './display.ts';
import tokens from '../tokens.css?raw';

// Page content has its own document. It shares the window's type and spacing
// tokens, while the frame's existing still painter owns all guest markup.
import sheet from '../kit/code-output.css?raw';

export function StillFrame({ markup, title }: { markup: string; title: string }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const [doc, loaded] = useState<Document | null>(null);
  useLayoutEffect(() => {
    if (!doc?.body || !iframe.current) return;
    paint(doc, markup, false);
    const style = doc.createElement('style');
    style.textContent = tokens + sheet;
    doc.head.appendChild(style);
    const frame = iframe.current;
    const size = () => { frame.style.height = Math.ceil(doc.body.getBoundingClientRect().height) + 'px'; };
    size();
    const observer = new ResizeObserver(size);
    observer.observe(doc.body);
    return () => { observer.disconnect(); style.remove(); };
  }, [doc, markup]);
  return <iframe ref={iframe} title={title} sandbox="allow-same-origin" referrerPolicy="no-referrer"
    srcDoc={shell} style={{ display: 'block', border: 0, width: '100%', height: 0 }}
    onLoad={() => loaded(iframe.current?.contentDocument ?? null)} />;
}
