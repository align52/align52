import { useEffect, useRef, useState } from 'preact/hooks';
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { NotePaper } from '../../kit/index.ts';
import { firstLine } from '../../workspace/markdown.ts';
import { fitSketchPaper, paint, shell } from '../display.ts';
import { pageAddress } from './model.ts';
import type { BoardStills } from './wire.ts';

/** Measure visible ink in the still's own viewport. A short page reflows at a narrower
 * width before scaling, so its few words occupy the face at their natural proportions. */
function fitStill(frame: HTMLIFrameElement, markup: string) {
  const doc = frame.contentDocument;
  if (!doc) return;
  paint(doc, markup, false);
  fitSketchPaper(doc);
  const sketch = doc.querySelector<SVGSVGElement>('svg.align52-sketch');
  if (sketch) {
    const face = frame.closest<HTMLElement>('.kit-tile-face');
    if (face) doc.documentElement.style.backgroundColor = getComputedStyle(face).backgroundColor;
    // Keep fine pencil strokes legible when the whole sheet fits a thumbnail.
    for (const path of sketch.querySelectorAll<SVGElement>('path[stroke],g[stroke] path')) {
      path.style.vectorEffect = 'non-scaling-stroke';
      path.style.strokeWidth = String(Math.max(4,Number(path.getAttribute('stroke-width')) || 0));
    }
    const bounds = sketch.getBBox();
    if (bounds.width || bounds.height) {
      // Frame all the ink, including strokes on a tall sheet, in a landscape tile.
      const pad = Math.max(bounds.width,bounds.height) * .06 + 2;
      sketch.setAttribute('viewBox', [bounds.x-pad,bounds.y-pad,bounds.width+2*pad,bounds.height+2*pad].join(' '));
    }
    Object.assign(sketch.style,{width:'100vw',height:'100vh',maxWidth:'none'});
    return;
  }
  const width = frame.clientWidth, height = frame.clientHeight;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let right = 0, bottom = 0;
  const measure = (box: DOMRect) => {
    if (box.width && box.height) { right = Math.max(right,box.right); bottom = Math.max(bottom,box.bottom); }
  };
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent?.trim() || walker.currentNode.parentElement?.closest('style,svg')) continue;
    range.selectNodeContents(walker.currentNode);
    measure(range.getBoundingClientRect());
  }
  const media = doc.body.querySelectorAll('svg,img,table');
  for (const el of media) measure(el.getBoundingClientRect());
  const diagram = doc.querySelector<SVGSVGElement>('svg.ft-vector, svg.forms-code-entities');
  const face = frame.closest<HTMLElement>('.kit-thumb,.kit-miniature');
  if (!face) return;
  let contentWidth = right + 16;
  if (diagram) {
    // The full page centres a small diagram in a broad column. Frame the diagram
    // itself, keeping its aspect ratio even when it continues below the tile.
    contentWidth = diagram.viewBox.baseVal.width + 32;
    diagram.style.maxWidth = '100%';
    diagram.style.minWidth = '0';
    diagram.style.width = '100%';
    diagram.style.height = 'auto';
  } else {
    if (!right || (right >= width * .8 && (media.length || bottom >= height * .5))) return;
    if (!media.length && bottom < height * .5)
      contentWidth = Math.sqrt(right * bottom * width / height);
  }
  const fitted = Math.min(width, Math.max(face.clientWidth, contentWidth));
  if (diagram?.classList.contains('ft-vector')) {
    // Tall state flows need both endpoints in view.
    diagram.style.maxHeight = Math.max(1, fitted * height / width - 32) + 'px';
  }
  const page = frame.parentElement!;
  page.style.width = fitted + 'px';
  page.style.height = fitted * height / width + 'px';
  page.style.transform = 'scale(' + face.clientWidth / fitted + ')';
}

export function Thumbnail({page, stills, miniature}: {miniature?:boolean; page: BoardPage; stills: BoardStills}) {
  const slot = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState<Awaited<ReturnType<BoardStills['get']>>>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true, request = 0;
    const name = pageAddress(page);
    const load = () => {
      const turn = ++request;
      void stills.get(page).then(value => { if (active && turn === request) setContent(value); },
        e => { if (active && turn === request) setError(String(e)); });
    };
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      stills.addEventListener(name, load);
      load();
    });
    observer.observe(slot.current!);
    return () => { active = false; observer.disconnect(); stills.removeEventListener(name, load); };
  }, [stills, page.version]);
  if (miniature) {
    const color = content && 'markup' in content && content.markup.match(/<rect\b[^>]*\sfill=["'](#[a-f\d]{3,8})["']/i)?.[1];
    return <div ref={slot} class="pb-mini-ink" style={color ? {'--page-ink':color} : undefined}/>;
  }
  return <div ref={slot} class="pb-thumbnail">{content && 'note' in content
    ? <NotePaper value={content.markdown ? content.note.split(/\r?\n/).map(firstLine).join('\n') : content.note}/>
    : content ? <div key={content.markup} class="kit-thumb-page" inert><iframe title={page.title + ' still'} tabIndex={-1}
      sandbox="allow-same-origin" referrerPolicy="no-referrer" srcDoc={shell}
      onLoad={e => fitStill(e.currentTarget, content.markup)}/></div> : error && <span>{error}</span>}</div>;
}
