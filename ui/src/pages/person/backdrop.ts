// Build a self-contained SVG backdrop from a still iframe's declared part (or whole page)
// so the drawing dialog can open it large without altering the still or tainting any canvas.
import type { PagePiece } from '../../../../core/proto/protocol.ts';
import { resolvePieceName } from './piece.ts';

export interface SketchBounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CapturedBackdrop {
  bounds: SketchBounds;
  /** Safe inner SVG markup placed inside `<g class="align52-sketch-backdrop">`. */
  innerMarkup: string;
  /** True when the backdrop came directly from an inline `<svg>` picture inside the part. */
  hasPicture: boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SAFE_SVG_TAGS = new Set(
  'svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask title desc image'.split(' '),
);
const SAFE_SVG_ATTRS = new Set(
  'viewBox preserveAspectRatio d x y x1 y1 x2 y2 cx cy r rx ry width height points fill stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray opacity fill-opacity stroke-opacity transform text-anchor dominant-baseline font-family font-size font-weight style offset stop-color stop-opacity gradientUnits gradientTransform href'.split(' '),
);

const escapeXml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

/** Resolve CSS `var(--name[, fallback])` references against the still's and window's computed styles. */
function resolveCssVars(value: string, styles: readonly CSSStyleDeclaration[]): string {
  let out = value;
  for (let pass = 0; pass < 4 && out.includes('var('); pass++) {
    out = out.replace(/var\(\s*(--[a-zA-Z0-9_-]+)(?:\s*,\s*([^)]+))?\)/g, (_m, name: string, fallback?: string) => {
      for (const s of styles) {
        const resolved = s.getPropertyValue(name).trim();
        if (resolved) return resolved;
      }
      return fallback?.trim() ?? '';
    });
  }
  return out;
}

function visibleColor(color: string | null | undefined): string | null {
  if (!color) return null;
  const c = color.trim();
  if (!c || c === 'none' || c === 'transparent' || /^rgba\([^)]*,\s*0(?:\.0+)?\)$/.test(c)) return null;
  return c;
}

function cloneInlineSvg(source: SVGSVGElement, styles: readonly CSSStyleDeclaration[]): { bounds: SketchBounds; inner: string } {
  const vb = source.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  const rect = source.getBoundingClientRect();
  const bounds: SketchBounds =
    vb && vb.length === 4 && vb.every(Number.isFinite) && vb[2]! > 0 && vb[3]! > 0
      ? { x: vb[0]!, y: vb[1]!, w: vb[2]!, h: vb[3]! }
      : { x: 0, y: 0, w: Math.max(1, Math.round(rect.width || 520)), h: Math.max(1, Math.round(rect.height || 190)) };

  const container = document.createElementNS(SVG_NS, 'g');
  const copyNode = (node: Node, target: Element) => {
    if (node.nodeType === 3) {
      target.appendChild(document.createTextNode(node.textContent ?? ''));
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.localName;
    if (!SAFE_SVG_TAGS.has(tag)) return;
    const copy = document.createElementNS(SVG_NS, tag);
    for (const attr of el.attributes) {
      if (!SAFE_SVG_ATTRS.has(attr.name)) continue;
      if (attr.name === 'href' && !/^data:image\//i.test(attr.value)) continue;
      const resolved = resolveCssVars(attr.value, styles);
      if (/url\s*\(/i.test(resolved)) continue;
      copy.setAttribute(attr.name, resolved);
    }
    for (const child of el.childNodes) copyNode(child, copy);
    target.appendChild(copy);
  };
  for (const child of source.childNodes) copyNode(child, container);
  return { bounds, inner: container.innerHTML };
}

/** Synthesize a clean vector backdrop from an HTML subtree (either a part without an `<svg>` or the whole page). */
function snapshotHtmlSubtree(
  doc: Document,
  root: Element,
  styles: readonly CSSStyleDeclaration[],
  wholePage: boolean,
): CapturedBackdrop {
  const win = doc.defaultView;
  const rootRect = root.getBoundingClientRect();
  const bodyRect = doc.body.getBoundingClientRect();
  const originX = wholePage ? Math.min(0, rootRect.left) : rootRect.left;
  const originY = wholePage ? Math.min(0, rootRect.top) : rootRect.top;
  const width = Math.max(
    120,
    Math.round(wholePage ? Math.max(doc.documentElement.clientWidth, bodyRect.width) : rootRect.width),
  );
  const rawHeight = wholePage
    ? Math.max(doc.documentElement.clientHeight, doc.documentElement.scrollHeight, bodyRect.height)
    : rootRect.height;
  const height = Math.max(64, Math.min(1600, Math.round(rawHeight)));

  const parts: string[] = [];
  const bg =
    visibleColor(win?.getComputedStyle(root).backgroundColor) ??
    visibleColor(win?.getComputedStyle(doc.body).backgroundColor) ??
    visibleColor(win?.getComputedStyle(doc.documentElement).backgroundColor) ??
    resolveCssVars('var(--bg, #0a0a0b)', styles);
  parts.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="${escapeXml(bg)}"/>`);

  const walk = (el: Element) => {
    const cs = win?.getComputedStyle(el);
    if (!cs || cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) return;
    const x = r.left - originX;
    const y = r.top - originY;
    if (y > height + 40) return;

    if (el instanceof SVGSVGElement) {
      const cloned = cloneInlineSvg(el, styles);
      parts.push(
        `<svg x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${r.width.toFixed(1)}" height="${r.height.toFixed(1)}" viewBox="${cloned.bounds.x} ${cloned.bounds.y} ${cloned.bounds.w} ${cloned.bounds.h}">${cloned.inner}</svg>`,
      );
      return;
    }

    if (el.localName === 'img') {
      const src = el.getAttribute('src') ?? '';
      if (/^data:image\//i.test(src)) {
        parts.push(
          `<image x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${r.width.toFixed(1)}" height="${r.height.toFixed(1)}" href="${escapeXml(src)}"/>`,
        );
      }
      return;
    }

    if (el !== root) {
      const fill = visibleColor(cs.backgroundColor);
      const radius = parseFloat(cs.borderTopLeftRadius) || 0;
      if (fill) {
        parts.push(
          `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${r.width.toFixed(1)}" height="${r.height.toFixed(1)}" rx="${radius.toFixed(1)}" fill="${escapeXml(fill)}"/>`,
        );
      }
      const topW = parseFloat(cs.borderTopWidth) || 0;
      const topC = visibleColor(cs.borderTopColor);
      if (topW > 0 && topC) {
        parts.push(
          `<line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${(x + r.width).toFixed(1)}" y2="${y.toFixed(1)}" stroke="${escapeXml(topC)}" stroke-width="${topW}"/>`,
        );
      }
      const botW = parseFloat(cs.borderBottomWidth) || 0;
      const botC = visibleColor(cs.borderBottomColor);
      if (botW > 0 && botC) {
        const by = y + r.height;
        parts.push(
          `<line x1="${x.toFixed(1)}" y1="${by.toFixed(1)}" x2="${(x + r.width).toFixed(1)}" y2="${by.toFixed(1)}" stroke="${escapeXml(botC)}" stroke-width="${botW}"/>`,
        );
      }
    }

    for (const child of el.childNodes) {
      if (child.nodeType === 3) {
        const text = (child.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const range = doc.createRange();
        range.selectNodeContents(child);
        const tr = range.getBoundingClientRect();
        if (tr.width <= 0 || tr.height <= 0 || tr.top - originY > height + 20) continue;
        const fontSize = parseFloat(cs.fontSize) || 13;
        const tx = tr.left - originX;
        const ty = tr.top - originY + tr.height * 0.78;
        const color = visibleColor(cs.color) ?? '#f5f5f7';
        const family = cs.fontFamily.includes('mono') ? 'ui-monospace,monospace' : 'system-ui,sans-serif';
        parts.push(
          `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" fill="${escapeXml(color)}" font-family="${family}" font-size="${fontSize.toFixed(1)}" font-weight="${escapeXml(cs.fontWeight)}">${escapeXml(text)}</text>`,
        );
      } else if (child.nodeType === 1) {
        walk(child as Element);
      }
    }
  };

  walk(root);
  return {
    bounds: { x: 0, y: 0, w: width, h: height },
    innerMarkup: parts.join(''),
    hasPicture: false,
  };
}

/** Find a declared piece's primary DOM element inside a still document. */
export function findPieceElement(
  doc: Document,
  pieceName: string,
  declared: readonly Pick<PagePiece, 'name' | 'source'>[],
): Element | null {
  for (const el of doc.querySelectorAll('[data-piece]')) {
    const raw = el.getAttribute('data-piece')?.trim();
    if (!raw) continue;
    if (resolvePieceName(raw, declared) === pieceName) return el;
  }
  for (const heading of doc.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    const label = heading.textContent?.trim();
    if (label && resolvePieceName(label, declared) === pieceName) return heading;
  }
  return null;
}

/** Capture an editable-ready backdrop from the still iframe for a part (`pieceName !== null`) or the whole page (`null`). */
export function capturePartBackdrop(
  doc: Document | null,
  pieceName: string | null,
  declared: readonly Pick<PagePiece, 'name' | 'source'>[],
): CapturedBackdrop {
  const styles: CSSStyleDeclaration[] = [];
  if (doc?.defaultView) styles.push(doc.defaultView.getComputedStyle(doc.documentElement));
  if (typeof document !== 'undefined') styles.push(getComputedStyle(document.documentElement));

  if (!doc?.body) {
    return { bounds: { x: 0, y: 0, w: 640, h: 400 }, innerMarkup: '', hasPicture: false };
  }

  if (pieceName !== null) {
    const el = findPieceElement(doc, pieceName, declared);
    if (el) {
      if (el instanceof SVGSVGElement) {
        const cloned = cloneInlineSvg(el, styles);
        return { bounds: cloned.bounds, innerMarkup: cloned.inner, hasPicture: true };
      }
      // When the part is an inline SVG `<g data-piece="...">` inside a larger SVG, frame that group's bounds.
      if (el instanceof SVGElement && el.ownerSVGElement) {
        const svg = el.ownerSVGElement;
        const cloned = cloneInlineSvg(svg, styles);
        return { bounds: cloned.bounds, innerMarkup: cloned.inner, hasPicture: true };
      }
      // If the part has a primary inline `<svg>` illustration (width >= 24px), open that picture directly.
      const picture = [...el.querySelectorAll('svg')].find((s) => {
        const r = s.getBoundingClientRect();
        return r.width >= 24 && r.height >= 16;
      });
      if (picture) {
        const cloned = cloneInlineSvg(picture, styles);
        return { bounds: cloned.bounds, innerMarkup: cloned.inner, hasPicture: true };
      }
      return snapshotHtmlSubtree(doc, el, styles, false);
    }
  }

  // Whole page: if the page itself is a single SVG still, clone it directly; otherwise snapshot the body.
  const onlySvg =
    doc.body.children.length === 1 && doc.body.firstElementChild instanceof SVGSVGElement
      ? doc.body.firstElementChild
      : null;
  if (onlySvg) {
    const cloned = cloneInlineSvg(onlySvg, styles);
    return { bounds: cloned.bounds, innerMarkup: cloned.inner, hasPicture: true };
  }
  return snapshotHtmlSubtree(doc, doc.body, styles, true);
}
