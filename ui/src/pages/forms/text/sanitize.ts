// Presentational allowlist matching ui/src/pages/display.ts::paint() plus strict URL/CSS guards.
// Untrusted page bytes never produce scripts, event attributes, forms, or external resource URLs.

import { escapeHtml } from './slug.ts';
import { wrapPage } from './tokens.ts';

export const ALLOWED_HTML_TAGS = new Set(
  'article aside section main header footer nav div span p pre code blockquote figure figcaption h1 h2 h3 h4 h5 h6 ol ul li dl dt dd b strong i em s small sup sub br hr table thead tbody tfoot tr td th caption colgroup col details summary button img style a label time picture kbd samp mark'.split(
    ' ',
  ),
);

export const ALLOWED_SVG_TAGS = new Set(
  'svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask title desc'.split(
    ' ',
  ),
);

export const ALLOWED_ATTRIBUTES = new Set(
  'id class style title role aria-label alt width height colspan rowspan dir lang viewBox preserveAspectRatio d x y x1 y1 x2 y2 cx cy r rx ry points fill stroke stroke-width stroke-linecap stroke-linejoin opacity fill-opacity stroke-opacity transform text-anchor font-family font-size offset stop-color stop-opacity gradientUnits gradientTransform clip-path mask'.split(
    ' ',
  ),
);

// The HTML parser in Node lowercases SVG names that browsers adjust to camel case.
const svgTagsLower = new Set([...ALLOWED_SVG_TAGS].map((tag) => tag.toLowerCase()));
const attributesLower = new Set([...ALLOWED_ATTRIBUTES].map((attr) => attr.toLowerCase()));

/** Only self-contained base64 raster data URIs survive `display.ts::paint()` and the frame CSP. */
export const SAFE_RASTER_DATA_URI =
  /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z\d+/=\s]+$/i;

/** Fragment-only `url(#id)` references stay strictly inside the document. */
const SAFE_LOCAL_URL = /^url\(\s*(['"]?)#([A-Za-z_][\w:.-]*)\1\s*\)$/i;

/** SVG engines only need these inline presentation properties. The page CSS is app-owned. */
const SVG_STYLE = new Set(
  'color fill fill-opacity stroke stroke-opacity stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-miterlimit font font-family font-size font-weight font-style text-decoration dominant-baseline alignment-baseline letter-spacing vertical-align vector-effect shape-rendering fill-rule clip-rule visibility display paint-order pointer-events opacity mix-blend-mode'.split(' '),
);

export function hasUnsafeCss(css: string): boolean {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  return /@import\b|image-set\s*\(|expression\s*\(|behavior\s*:|-moz-binding\s*:/i.test(clean) ||
    [...clean.matchAll(/url\s*\([^)]*\)/gi)].some(([url]) => !SAFE_LOCAL_URL.test(url));
}

export function sanitizeInlineStyle(style: string): string {
  const safe: string[] = [];
  for (const decl of style.split(';')) {
    const idx = decl.indexOf(':');
    if (idx <= 0) continue;
    const prop = decl.slice(0, idx).trim();
    const value = decl.slice(idx + 1).trim();
    if (!SVG_STYLE.has(prop) || !value || /[\\@{}<>/]/.test(value)) continue;
    if (prop === 'fill' || prop === 'stroke' || prop === 'color') {
      // Fragment paints are rewritten from attributes, so inline paints only take colours.
      if (!sanitizePaintValue(value) || /url\s*\(/i.test(value)) continue;
    } else if (hasUnsafeCss(value)) continue;
    safe.push(`${prop}:${value}`);
  }
  return safe.join(';');
}

/** A clip or mask may only reference another element in the same still. */
export function sanitizeLocalUrlRef(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed === 'none') return 'none';
  const match = SAFE_LOCAL_URL.exec(trimmed);
  return match ? `url(#${match[2]})` : undefined;
}

export function sanitizePaintValue(value: string): string | undefined {
  const trimmed = value.trim();
  if (/^url\s*\(/i.test(trimmed)) return sanitizeLocalUrlRef(trimmed);
  if (/^(?:[a-z]+|#[\da-f]{3,8}|var\(--[\w-]+\)|(?:rgba?|hsla?)\([\d.% ,+/-]+\))$/i.test(trimmed)) {
    return trimmed;
  }
}

export interface AllowlistViolation {
  readonly kind: 'tag' | 'attribute' | 'style' | 'url';
  readonly detail: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Inspect rendered markup after parsing into a DOM document and report every element, attribute,
 * or CSS rule that violates `display.ts::paint()` or introduces an external URL or script.
 * Note: `data-piece` is allowed when `allowDataPiece` is true (default), as `paint()` safely ignores
 * unknown attributes while piece extractors can inspect it.
 */
export function checkAllowlistInDocument(
  doc: Document,
  markup: string,
  options: { allowDataPiece?: boolean } = {},
): AllowlistViolation[] {
  const allowDataPiece = options.allowDataPiece ?? true;
  const violations: AllowlistViolation[] = [];
  const tpl = doc.createElement('template');
  tpl.innerHTML = markup;

  const visit = (node: Node, inSvg: boolean) => {
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.localName;
    const isSvg = inSvg || el.namespaceURI === SVG_NS || tag === 'svg';

    if (tag === 'html' || tag === 'head' || tag === 'body') {
      for (const child of el.childNodes) visit(child, false);
      return;
    }

    const allowed = isSvg ? svgTagsLower : ALLOWED_HTML_TAGS;
    if (!allowed.has(tag.toLowerCase())) {
      violations.push({ kind: 'tag', detail: `${isSvg ? 'svg:' : ''}${tag}` });
      return;
    }

    if (!isSvg && tag === 'style') {
      const css = el.textContent ?? '';
      if (hasUnsafeCss(css)) {
        violations.push({ kind: 'style', detail: 'unsafe CSS inside <style>' });
      }
      return;
    }

    for (const { name, value } of el.attributes) {
      if (name === 'data-page-node') continue;
      if (allowDataPiece && name === 'data-piece') continue;
      if (tag === 'img' && name === 'src') {
        if (!SAFE_RASTER_DATA_URI.test(value)) {
          violations.push({ kind: 'url', detail: `unsafe img src: ${value.slice(0, 64)}` });
        }
        continue;
      }
      if (!attributesLower.has(name.toLowerCase())) {
        violations.push({ kind: 'attribute', detail: `${tag}[${name}]` });
        continue;
      }
      if (name === 'style' && hasUnsafeCss(value)) {
        violations.push({ kind: 'style', detail: `${tag}[style]: ${value.slice(0, 80)}` });
      }
      if ((name === 'clip-path' || name === 'mask') && !sanitizeLocalUrlRef(value)) {
        violations.push({ kind: 'url', detail: `${tag}[${name}]=${value}` });
      }
      if ((name === 'fill' || name === 'stroke' || name === 'stop-color') && !sanitizePaintValue(value)) {
        violations.push({ kind: 'url', detail: `${tag}[${name}]=${value}` });
      }
    }

    for (const child of el.childNodes) visit(child, isSvg);
  };

  for (const child of tpl.content.childNodes) visit(child, false);
  return violations;
}

async function getScratchDocument(): Promise<Document> {
  if (typeof document !== 'undefined') return document;
  const { parseHTML } = await import('linkedom');
  return parseHTML('<!doctype html><body></body>').document as unknown as Document;
}

/**
 * Assert that rendered markup passes the frame's allowlist cleanly (throws with exact details on failure).
 */
export async function assertAllowlisted(
  markup: string,
  options: { allowDataPiece?: boolean } = {},
): Promise<void> {
  const doc = await getScratchDocument();
  const violations = checkAllowlistInDocument(doc, markup, options);
  if (violations.length > 0) {
    throw new Error(
      `Presentational allowlist violation: ${violations.map((v) => `${v.kind}(${v.detail})`).join(', ')}`,
    );
  }
}

/** One diagnostic and the original source. Parser messages can contain several lines. */
export async function renderFormError(location: string, reason: string, source: string): Promise<string> {
  const message = reason.trim().split(/\r?\n/).find(line => line.trim()) ?? 'Invalid source';
  return wrapPage('ft-failed', '', `<section class="ft-error" role="alert"><p class="ft-error-title">${escapeHtml(location)} — ${escapeHtml(message)}</p><pre class="ft-source"><code>${escapeHtml(source)}</code></pre></section>`);
}

/** Calm empty-page state using quiet secondary tone between hairlines. */
export async function renderFormEmpty(formLabel: string): Promise<string> {
  return wrapPage(
    'ft-empty-page',
    '',
    `<p class="ft-empty">${escapeHtml(formLabel)} is empty.</p>`,
  );
}
