import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { NotePaper } from '../../kit/index.ts';
import { firstLine } from '../../workspace/markdown.ts';
import { fitSketchPaper, paint, shell } from '../display.ts';
import { pageAddress } from './model.ts';
import { memo } from 'preact/compat';
import type { BoardStills } from './wire.ts';

// Reading even a default computed transform asks the browser for layout.
// Only elements matched by a declaration (or with inline/presentation
// attributes) can have a non-default position, transform or scroller.
// Unfamiliar or nested selectors fall back to the full style pass.
function candidates(doc:Document) {
  const all = () => doc.querySelectorAll<HTMLElement | SVGElement>('body,body *');
  const selectors = ['body','[style]','[transform]'];
  const inspect = (rules:CSSRuleList): boolean => {
    for (const rule of rules) {
      if ('selectorText' in rule && 'style' in rule) {
        const {style,selectorText,cssRules} = rule as CSSStyleRule;
        if (cssRules?.length) return false;
        if (style.position || style.transform || style.overflowX || style.overflowY || style.all ||
            /(?:^|;)\s*(?:overflow|-(?:webkit|moz)-transform)\b/i.test(style.cssText)) {
          if (selectorText.includes('&') || selectorText.includes(':scope')) return false;
          selectors.push(selectorText);
        }
      } else if ('cssRules' in rule && !inspect((rule as CSSGroupingRule).cssRules)) return false;
    }
    return true;
  };
  try {
    for (const sheet of doc.styleSheets) if (!inspect(sheet.cssRules)) return all();
    return doc.querySelectorAll<HTMLElement | SVGElement>(selectors.join(','));
  } catch { return all(); }
}

// An inert disclosure can only show its summary. Asking for a box in
// its skipped contents forces the engine to lay out the entire section.
function concealed(el:Element) {
  for (let box = el.closest('details:not([open])'); box; box = box.parentElement?.closest('details:not([open])') ?? null) {
    if (box !== el && !box.querySelector(':scope > summary')?.contains(el)) return true;
  }
  return false;
}

/** A still is painted with the board at the board's zoom. Anything in it that an engine composites (a scroller, a fixed
 *  bar, a sticky line, a backdrop blur, will-change, a 3D transform, an animation, even paused) would make the whole
 *  board plane composited, which WKWebView caches at 100 % and resamples at every other zoom. A still never scrolls or
 *  moves, so each becomes its flat equivalent: the same picture, painted. */
function flattenStill(doc: Document) {
  const style = doc.createElement('style');
  // Nor does it show a scrollbar: an overlay bar would flash in the tile when the still's size changes.
  style.textContent = '*,*::before,*::after{animation:none!important;transition:none!important;will-change:auto!important;' +
    'backdrop-filter:none!important;-webkit-backdrop-filter:none!important;transform-style:flat!important;scrollbar-width:none!important}' +
    '::-webkit-scrollbar{display:none!important}';
  doc.head.append(style);
  doc.documentElement.style.setProperty('overflow', 'hidden', 'important');
  const view = doc.defaultView;
  if (!view) return;
  // Read every element first, then write, so the styles are worked out once.
  const flat: [HTMLElement | SVGElement, [string,string][]][] = [];
  for (const el of candidates(doc)) {
    if (concealed(el)) continue;
    const css = view.getComputedStyle(el), changes: [string, string][] = [];
    if (/auto|scroll|overlay/.test(css.overflowX + css.overflowY)) changes.push(['overflow', 'hidden']);
    if (css.position === 'fixed') changes.push(['position', 'absolute']);
    // Unscrolled, a sticky box stands where it would flow.
    if (css.position === 'sticky') changes.push(['position', 'relative'], ['inset', 'auto']);
    // Written out as a 2D matrix, translateZ(0) and its kin stop promoting a box; a turn in depth keeps its outline.
    if ((el instanceof view.HTMLElement || el.localName === 'svg') && css.transform !== 'none') {
      const m = new view.DOMMatrixReadOnly(css.transform);
      changes.push(['transform', 'matrix(' + [m.a, m.b, m.c, m.d, m.e, m.f].join(',') + ')']);
    }
    if (changes.length) flat.push([el, changes]);
  }
  for (const [el, changes] of flat) for (const [name, value] of changes) el.style.setProperty(name, value, 'important');
}

/** Measure visible ink in the still's own viewport. A short page reflows at a narrower
 * width before scaling, so its few words occupy the face at their natural proportions. */
function fitStill(frame: HTMLIFrameElement, markup: string) {
  const doc = frame.contentDocument;
  if (!doc) return;
  paint(doc, markup, false, false, true);
  flattenStill(doc);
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
  const diagram = doc.querySelector<SVGSVGElement>('svg.ft-vector, svg.forms-code-entities');
  const media = doc.body.querySelectorAll('svg,img,table');
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  let right = 0, bottom = 0;
  const measure = (box: DOMRect) => {
    if (box.width && box.height) { right = Math.max(right,box.right); bottom = Math.max(bottom,box.bottom); }
  };
  // Both bounds only grow. A page with media that already fills the
  // width cannot be reflowed by any of the remaining text ranges.
  if (!diagram) for (const el of media) {
    if (concealed(el)) continue;
    measure(el.getBoundingClientRect());
    if (right >= width * .8) return;
  }
  while (!diagram && walker.nextNode()) {
    if (!walker.currentNode.textContent?.trim() || walker.currentNode.parentElement?.closest('style,svg') || concealed(walker.currentNode.parentElement!)) continue;
    range.selectNodeContents(walker.currentNode);
    measure(range.getBoundingClientRect());
    if (right >= width * .8 && (media.length || bottom >= height * .5)) return;
  }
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

// Keep the last frame through a gesture. An intersection that has already
// passed when the camera settles costs no read and no document.
const previews = new WeakMap<Element, (near:boolean) => void>();
const observers = new WeakMap<Element, IntersectionObserver>();
function observePreview(slot:HTMLElement, change:(near:boolean) => void) {
  const port = slot.closest('.pb-port');
  if (!port) {
    const once = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { once.disconnect(); change(true); }
    });
    once.observe(slot);
    return () => once.disconnect();
  }
  let observer = observers.get(port);
  if (!observer) {
    const pending = new Map<Element,boolean>();
    let frame = 0, turn = 0;
    const flush = () => {
      frame = 0;
      if (port.getClientRects().length) {
        for (const [el, visible] of pending) previews.get(el)?.(visible);
      }
      pending.clear();
    };
    port.addEventListener('boardview', () => {
      cancelAnimationFrame(frame);
      const expected = ++turn;
      frame = requestAnimationFrame(() => {
        if (expected !== turn) return;
        frame = requestAnimationFrame(() => { if (expected === turn) flush(); });
      });
    });
    observer = new IntersectionObserver(entries => {
      if (!port.getClientRects().length) return;
      for (const entry of entries) {
        const visible = entry.isIntersecting;
        if (frame) pending.set(entry.target,visible);
        else previews.get(entry.target)?.(visible);
      }
    }, {root:port});
    observers.set(port,observer);
  }
  previews.set(slot,change);
  observer.observe(slot);
  return () => { observer.unobserve(slot); previews.delete(slot); };
}

function Thumbnail({page, stills}: {page: BoardPage; stills: BoardStills}) {
  const slot = useRef<HTMLDivElement>(null);
  const [content, setContent] = useState<Awaited<ReturnType<BoardStills['get']>>>();
  const [error, setError] = useState('');
  useLayoutEffect(() => {
    let active = true, request = 0;
    const name = pageAddress(page);
    let transfer: AbortController | undefined;
    const load = () => {
      transfer?.abort();
      transfer = new AbortController();
      setError('');
      const turn = ++request;
      void stills.get(page, transfer.signal).then(value => { if (active && turn === request) setContent(value); },
        e => { if (active && turn === request) setError(String(e)); });
    };
    let visible = false;
    const stop = observePreview(slot.current!, near => {
      if (near === visible) return;
      visible = near;
      if (!near) {
        request++;
        transfer?.abort();
        stills.removeEventListener(name,load);
        // A personal note sizes its own tile. Its paper stays in flow at every zoom.
        setContent(value => value && 'markup' in value ? undefined : value);
        return;
      }
      stills.addEventListener(name, load);
      load();
    });
    return () => { active = false; transfer?.abort(); stop(); stills.removeEventListener(name, load); };
  }, [stills, page.version]);
  return <div ref={slot} class="pb-thumbnail">{content && 'note' in content
    ? <NotePaper value={content.markdown ? content.note.split(/\r?\n/).map(firstLine).join('\n') : content.note}/>
    : content ? <div key={content.markup} class="kit-thumb-page" inert><iframe title={page.title + ' still'} tabIndex={-1}
      sandbox="allow-same-origin" referrerPolicy="no-referrer" scrolling="no" srcDoc={shell}
      onLoad={e => fitStill(e.currentTarget, content.markup)}/></div> : error && <span>{error}</span>}</div>;
}

const MemoThumbnail = memo(Thumbnail);
export { MemoThumbnail as Thumbnail };
