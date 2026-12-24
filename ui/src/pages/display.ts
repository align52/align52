import { stillPolicy } from './still-policy.ts';
import { pageDocument, pageGround, themedKit } from './document.ts';
import { basicMarkup, rasterURL } from './markup.ts';
import { firstFrame } from './first-frame.ts';
import { isRunForm, renderRunStill, type RunFile } from './forms/run/still.ts';
export { escapeText, rasterURL } from './markup.ts';

// Documents are built in an inert template inside the script-disabled frame.
// Rebuild presentational elements with a positive list. No URL-bearing
// attribute is copied except a self-contained raster image.
export const shell = `<!doctype html><meta charset="utf-8">${stillPolicy}<meta name="referrer" content="no-referrer"><body></body>`;

// WebKit scales WebP differently through an <img> than through its bitmap
// decoder. Keep the existing sampling for the pictures actually shown.
// A clipped image costs nothing until it comes into view.
function matchWebKitSampling(doc:Document) {
  if (!/AppleWebKit/.test(navigator.userAgent) || /Chrom(e|ium)/.test(navigator.userAgent)) return;
  const images = doc.querySelectorAll<HTMLImageElement>('img[src^="data:image/webp" i]');
  if (!images.length) return;
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const image = entry.target as HTMLImageElement;
      observer.unobserve(image);
      const own = image.getAttribute('src')!;
      if (!/^data:image\/webp/i.test(own)) continue;
      void firstFrame(own, true).then(frozen => {
        if (frozen && image.getAttribute('src') === own) image.setAttribute('src', frozen);
      });
    }
  }, {root:doc});
  for (const image of images) observer.observe(image);
}

export function paint(doc: Document, markup: string, running: boolean, disclosure = false, tile = false) {
  const htmlTags = new Set(
    'article aside section main header footer nav div span p pre code blockquote figure figcaption h1 h2 h3 h4 h5 h6 ol ul li dl dt dd b strong i em s small sup sub br hr table thead tbody tfoot tr td th caption colgroup col details summary button img style a label time picture kbd samp mark'.split(
      ' ',
    ),
  );
  const svgTags = new Set(
    'svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask title desc'.split(
      ' ',
    ),
  );
  const attributes = new Set(
    'id class style title role aria-label alt width height colspan rowspan dir lang viewBox preserveAspectRatio d x y x1 y1 x2 y2 cx cy r rx ry points fill stroke stroke-width stroke-linecap stroke-linejoin opacity fill-opacity stroke-opacity transform text-anchor font-family font-size offset stop-color stop-opacity gradientUnits gradientTransform clip-path mask'.split(
      ' ',
    ),
  );
  const svg = 'http://www.w3.org/2000/svg';
  const raster = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z\d+/=\s]+$/i;
  const sourcePage = pageDocument(markup);
  // Keep the frame's CSP and copy only presentational root attributes.
  for (const [source, target] of [[sourcePage.documentElement, doc.documentElement], [sourcePage.body, doc.body]] as const) {
    for (const attr of ['class', 'style', 'id', 'dir', 'lang', 'bgcolor', 'text']) {
      const value = source.getAttribute(attr);
      if (value === null) target.removeAttribute(attr);
      else target.setAttribute(attr, value);
    }
  }
  doc.head.querySelector('[data-page-ground]')?.remove();
  if (sourcePage.querySelector('style.align52-window-tokens')) doc.documentElement.dataset.theme = document.documentElement.dataset.theme;
  else delete doc.documentElement.dataset.theme;
  const ground = pageGround(doc);
  ground.dataset.pageGround = '';
  doc.head.append(ground);
  const copy = (node: Node, parent: Node) => {
    if (node.nodeType === 3) {
      parent.appendChild(doc.createTextNode(node.textContent ?? ''));
      return;
    }
    if (node.nodeType !== 1) return;
    const source = node as Element,
      name = source.localName;
    if (['html', 'head', 'body'].includes(name)) {
      for (const n of source.childNodes) copy(n, parent);
      return;
    }
    const vector = source.namespaceURI === svg;
    if (!(vector ? svgTags : htmlTags).has(name)) return;
    const el = vector ? doc.createElementNS(svg, name) : doc.createElement(name);
    for (const { name: attr, value } of source.attributes) {
      if (
        attributes.has(attr) ||
        attr === 'data-page-node' || attr === 'data-piece' ||
        (name === 'img' && attr === 'src' && raster.test(value))
      )
        el.setAttribute(attr, value);
    }
    if (!running && name === 'img' && el.hasAttribute('src')) {
      // An animated raster holds still: swap in its first frame once it is read. The picture keeps its own
      // address until then, and for good when the frame cannot be read, so that it is never left empty.
      const image = el as HTMLImageElement, own = image.getAttribute('src')!;
      void firstFrame(own).then((frozen) => {
        if (frozen && image.getAttribute('src') === own) image.setAttribute('src', frozen);
      });
    }
    for (const n of source.childNodes) copy(n, el);
    parent.appendChild(el);
  };
  const fragment = doc.createDocumentFragment();
  for (const el of sourcePage.head.querySelectorAll(':scope > style')) copy(el, fragment);
  for (const n of sourcePage.body.childNodes) copy(n, fragment);
  doc.body.replaceChildren(fragment);
  if (!running) {
    doc.body.inert = !(disclosure && doc.querySelector('details.forms-code-fold > summary'));
    const style = doc.createElement('style');
    style.textContent =
      '*,*::before,*::after{animation-play-state:paused!important;transition:none!important}';
    doc.body.append(style);
    matchWebKitSampling(doc);
    // Without keyframes there is no animation to commit. Avoid resolving
    // styles until the tile's flat stylesheet is also in place.
    if (tile && !Array.from(doc.querySelectorAll('style')).some(style => /keyframes|\\/i.test(style.textContent ?? ''))) return;
    for (const animation of doc.getAnimations()) {
      animation.pause();
      animation.currentTime = 0;
      if (tile) {
        try { animation.commitStyles(); } catch { /* No rendered target. */ }
        animation.cancel();
      }
    }
  }
}
/** Carry the exported drawing paper to the edges of its still, including unused space below it. */
export function fitSketchPaper(doc: Document) {
  const svg = doc.body.querySelector<SVGSVGElement>('svg.align52-sketch');
  if (!svg) return;
  const paper = svg.querySelector(':scope > rect:first-of-type')?.getAttribute('fill');
  if (paper) doc.documentElement.style.backgroundColor = paper;
  doc.body.style.margin = '0';
  svg.style.display = 'block';
}

export function companionName(attr: string, raw: string | null, files: string[]) {
  if (!raw) return null;
  const name = raw.trim().replace(/^(?:\.\/)+/, '');
  if (files.includes(name)) return name;
  if (attr === 'href' && /^(?:\.\.\/)*\.align52\/kit\.css$/.test(name) && files.includes('kit.css')) {
    return 'kit.css';
  }
  return null;
}

// Resolve only literal references to the uploaded manifest. The template's
// contents stay inert and never attach to the app document.
export async function embedCompanions(
  markup: string,
  files: string[],
  read: (name: string) => Promise<Uint8Array>,
) {
  const page = pageDocument(markup);
  const loaded = new Map<string, Uint8Array>();
  for (const node of page.querySelectorAll('link[rel~="stylesheet"][href], img[src]')) {
    const attr = node.localName === 'link' ? 'href' : 'src';
    const name = companionName(attr, node.getAttribute(attr), files);
    if (!name) continue;
    const bytes = loaded.get(name) ?? (await read(name));
    loaded.set(name, bytes);
    if (node.localName === 'img') {
      const url = rasterURL(name, bytes);
      if (url) node.setAttribute('src', url);
    } else if (node.localName === 'link') {
      const style = page.createElement('style');
      const css = new TextDecoder().decode(bytes);
      style.textContent = (name === 'kit.css' ? themedKit(css) : css).replace(/<(?=\/style)/gi, '\\3c ');
      node.replaceWith(style);
    }
  }
  return page.documentElement.outerHTML;
}

/** Only this branch creates an interactive still. Authored HTML and stored
 * output always use the inert painter, irrespective of classes in the bytes. */
export async function renderPage(form: string, file: string, bytes: Uint8Array, selector?: string, picture?: RunFile) {
  const input = { file, bytes, selector };
  const legacy = form === 'file' || form === 'text';
  if (legacy || ['mermaid','dot','vega-lite','json-table','latex','markdown','csv'].includes(form)) {
    const text = await import('./forms/text/index.ts');
    const exact = Object.hasOwn(text.forms, form) ? form as keyof typeof text.forms : undefined;
    const detected = exact ?? text.detectForm(input);
    if (detected) {
      const explicitSuffix = text.forms[detected].extensions.some(ext => file.toLowerCase().endsWith(ext));
      const code = legacy && !explicitSuffix ? await import('./forms/code/index.ts') : undefined;
      const codeSuffix = code && Object.entries(code.forms).some(([id, entry]) =>
        id !== 'code' && entry.extensions.some(ext => file.toLowerCase().endsWith(ext)));
      if (!codeSuffix) {
        const { markup } = await text.forms[detected].render(input);
        return { markup, textStill: true, disclosure: false, run: false };
      }
    }
  }
  if (legacy || ['typescript','sql','prisma','dbml','diff','openapi','json-schema','graphql','asyncapi','protobuf','code'].includes(form)) {
    const { forms, detectForm } = await import('./forms/code/index.ts');
    const detected = Object.hasOwn(forms, form) ? form as keyof typeof forms : detectForm(input);
    // Old file pages can be executable. A query stays a cell, a table definition an outline.
    if (
      detected &&
      !(
        isRunForm(form, file) &&
        (detected === 'code' || (detected === 'sql' && !forms.sql.render(input).pieces.length))
      )
    ) {
      const { styleCodeStill } = await import('./forms/code/frame.ts');
      return { markup: styleCodeStill(forms[detected].render(input).markup), disclosure: true, run: false };
    }
  }
  if (isRunForm(form, file)) {
    const { styleRunStill } = await import('./forms/run/style.ts');
    return { markup: styleRunStill(renderRunStill({ form, file, bytes, picture })), disclosure: false, run: true };
  }
  return { markup: basicMarkup(form, file, bytes), disclosure: false, run: false };
}
