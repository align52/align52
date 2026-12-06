// Pure SVG normalizer preparing Mermaid, Graphviz, Vega-Lite, and MathJax SVGs
// for ui/src/pages/display.ts::paint().
// - Expands <marker> refs on line/polyline/path into inline geometry (paint() drops <marker>)
// - Folds text/tspan dx and dy offsets directly into x and y (paint() drops dx/dy)
// - Moves safe presentation attributes (stroke-dasharray, font-weight, etc.) into inline style
// - Inlines local <use href="#id"> if present (paint() drops <use>)
// - Unwraps SVG <a> links into inert <g>
// - Strips SVG <style>, <script>, <foreignObject>, <image>, filters, animations, and external URLs
// - Preserves exact SVG camelCase element and attribute names in both browser DOMParser and linkedom

import {
  ALLOWED_ATTRIBUTES,
  ALLOWED_SVG_TAGS,
  sanitizeInlineStyle,
  sanitizeLocalUrlRef,
  sanitizePaintValue,
} from './sanitize.ts';
import { escapeHtml } from './slug.ts';

const SVG_TAG_CASE: Record<string, string> = {
  svg: 'svg',
  g: 'g',
  path: 'path',
  rect: 'rect',
  circle: 'circle',
  ellipse: 'ellipse',
  line: 'line',
  polyline: 'polyline',
  polygon: 'polygon',
  text: 'text',
  tspan: 'tspan',
  defs: 'defs',
  lineargradient: 'linearGradient',
  radialgradient: 'radialGradient',
  stop: 'stop',
  clippath: 'clipPath',
  mask: 'mask',
  title: 'title',
  desc: 'desc',
};

const SVG_ATTR_CASE: Record<string, string> = {
  viewbox: 'viewBox',
  preserveaspectratio: 'preserveAspectRatio',
  gradientunits: 'gradientUnits',
  gradienttransform: 'gradientTransform',
};

/** Presentation attributes outside display.ts::paint()'s attribute set that safely serialize into `style`. */
const STYLE_MIGRATED_ATTRS = new Set([
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'font-weight',
  'font-style',
  'text-decoration',
  'dominant-baseline',
  'alignment-baseline',
  'letter-spacing',
  'vector-effect',
  'shape-rendering',
  'fill-rule',
  'clip-rule',
  'visibility',
  'display',
  'paint-order',
  'color',
  'pointer-events',
]);

interface Point {
  x: number;
  y: number;
}

interface MarkerInfo {
  refX: number;
  refY: number;
  orient: string;
  markerUnits: string;
  children: Element[];
}

export interface NormalizeSvgOptions {
  /** Optional prefix added to every internal id and `url(#id)` to avoid collisions between figures. */
  idPrefix?: string;
  /** Default class added to the root `<svg>`. */
  svgClass?: string;
  /** Optional accessible label applied when the SVG has none. */
  ariaLabel?: string;
}

function getAttr(el: Element, name: string): string | null {
  return el.getAttribute(name) ?? el.getAttribute(name.toLowerCase());
}

/** Parse a CSS length in px, pt, or em into SVG user units relative to fontSize. */
function parseLength(raw: string | null, fontSize: number): number | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|em|rem|ex)?$/i.exec(s);
  if (!m) return undefined;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return undefined;
  const unit = (m[2] ?? '').toLowerCase();
  if (unit === 'em' || unit === 'rem') return n * fontSize;
  if (unit === 'ex') return n * fontSize * 0.5;
  if (unit === 'pt') return n * (4 / 3);
  return n;
}

/** Parse numeric coordinate list from SVG `points` attribute. */
function parsePoints(raw: string): Point[] {
  const nums = raw.match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/gi);
  if (!nums || nums.length < 2) return [];
  const pts: Point[] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const x = Number(nums[i]);
    const y = Number(nums[i + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push({ x, y });
  }
  return pts;
}

/** Extract start and end points + tangents from an SVG `<path d="...">`. */
function pathEndpoints(d: string): { start?: [Point, Point]; end?: [Point, Point] } {
  const tokens = d.match(/[a-zA-Z]|[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/g);
  if (!tokens) return {};
  let i = 0;
  let cmd = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  let firstSeg: [Point, Point] | undefined;
  let lastSeg: [Point, Point] | undefined;

  const num = () => Number(tokens[i++]);
  const hasNum = () => i < tokens.length && !/^[a-zA-Z]$/.test(tokens[i]!);
  const record = (from: Point, to: Point) => {
    if (Math.hypot(to.x - from.x, to.y - from.y) < 1e-4) return;
    if (!firstSeg) firstSeg = [from, to];
    lastSeg = [from, to];
  };

  while (i < tokens.length) {
    if (/^[a-zA-Z]$/.test(tokens[i]!)) {
      cmd = tokens[i++]!;
      if (cmd === 'Z' || cmd === 'z') {
        record({ x: cx, y: cy }, { x: sx, y: sy });
        cx = sx;
        cy = sy;
        continue;
      }
    }
    if (!hasNum()) break;
    const rel = cmd === cmd.toLowerCase();
    const u = cmd.toUpperCase();
    if (u === 'M') {
      const x = num() + (rel ? cx : 0);
      const y = num() + (rel ? cy : 0);
      cx = x;
      cy = y;
      sx = x;
      sy = y;
      cmd = rel ? 'l' : 'L';
    } else if (u === 'L' || u === 'T') {
      const x = num() + (rel ? cx : 0);
      const y = num() + (rel ? cy : 0);
      record({ x: cx, y: cy }, { x, y });
      cx = x;
      cy = y;
    } else if (u === 'H') {
      const x = num() + (rel ? cx : 0);
      record({ x: cx, y: cy }, { x, y: cy });
      cx = x;
    } else if (u === 'V') {
      const y = num() + (rel ? cy : 0);
      record({ x: cx, y: cy }, { x: cx, y });
      cy = y;
    } else if (u === 'C') {
      const x1 = num() + (rel ? cx : 0);
      const y1 = num() + (rel ? cy : 0);
      const x2 = num() + (rel ? cx : 0);
      const y2 = num() + (rel ? cy : 0);
      const x = num() + (rel ? cx : 0);
      const y = num() + (rel ? cy : 0);
      if (!firstSeg && Math.hypot(x1 - cx, y1 - cy) > 1e-4) {
        firstSeg = [{ x: cx, y: cy }, { x: x1, y: y1 }];
      }
      record(
        Math.hypot(x - x2, y - y2) > 1e-4 ? { x: x2, y: y2 } : { x: cx, y: cy },
        { x, y },
      );
      cx = x;
      cy = y;
    } else if (u === 'S' || u === 'Q') {
      const x1 = num() + (rel ? cx : 0);
      const y1 = num() + (rel ? cy : 0);
      const x = num() + (rel ? cx : 0);
      const y = num() + (rel ? cy : 0);
      if (!firstSeg && Math.hypot(x1 - cx, y1 - cy) > 1e-4) {
        firstSeg = [{ x: cx, y: cy }, { x: x1, y: y1 }];
      }
      record(
        Math.hypot(x - x1, y - y1) > 1e-4 ? { x: x1, y: y1 } : { x: cx, y: cy },
        { x, y },
      );
      cx = x;
      cy = y;
    } else if (u === 'A') {
      num();
      num();
      num();
      num();
      num();
      const x = num() + (rel ? cx : 0);
      const y = num() + (rel ? cy : 0);
      record({ x: cx, y: cy }, { x, y });
      cx = x;
      cy = y;
    } else {
      break;
    }
  }
  return { start: firstSeg, end: lastSeg };
}

function elementEndpoints(
  el: Element,
  tag: string,
): { start?: [Point, Point]; end?: [Point, Point] } {
  if (tag === 'line') {
    const x1 = Number(el.getAttribute('x1') ?? 0);
    const y1 = Number(el.getAttribute('y1') ?? 0);
    const x2 = Number(el.getAttribute('x2') ?? 0);
    const y2 = Number(el.getAttribute('y2') ?? 0);
    const seg: [Point, Point] = [
      { x: x1, y: y1 },
      { x: x2, y: y2 },
    ];
    return { start: seg, end: seg };
  }
  if (tag === 'polyline' || tag === 'polygon') {
    const pts = parsePoints(el.getAttribute('points') ?? '');
    if (pts.length < 2) return {};
    let start: [Point, Point] | undefined;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-4) {
        start = [a, b];
        break;
      }
    }
    let end: [Point, Point] | undefined;
    for (let i = pts.length - 1; i > 0; i--) {
      const a = pts[i - 1]!;
      const b = pts[i]!;
      if (Math.hypot(b.x - a.x, b.y - a.y) > 1e-4) {
        end = [a, b];
        break;
      }
    }
    return { start, end };
  }
  if (tag === 'path') {
    return pathEndpoints(el.getAttribute('d') ?? '');
  }
  return {};
}

function fmtNum(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

function buildMarkerTransform(
  marker: MarkerInfo,
  kind: 'start' | 'end',
  seg: [Point, Point],
  scale: number,
): string {
  const [a, b] = seg;
  const anchor = kind === 'start' ? a : b;
  let angle = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
  if (marker.orient === 'auto-start-reverse' && kind === 'start') {
    angle += 180;
  } else if (marker.orient !== 'auto' && marker.orient !== 'auto-start-reverse') {
    const parsed = Number.parseFloat(marker.orient);
    if (Number.isFinite(parsed)) angle = parsed;
  }
  const parts = [`translate(${fmtNum(anchor.x)} ${fmtNum(anchor.y)})`];
  if (Math.abs(angle) > 1e-3) parts.push(`rotate(${fmtNum(angle)})`);
  if (Math.abs(scale - 1) > 1e-3) parts.push(`scale(${fmtNum(scale)})`);
  if (Math.abs(marker.refX) > 1e-3 || Math.abs(marker.refY) > 1e-3) {
    parts.push(`translate(${fmtNum(-marker.refX)} ${fmtNum(-marker.refY)})`);
  }
  return parts.join(' ');
}

function extractUrlId(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const m = /^url\(\s*['"]?#([^)'"]+)['"]?\s*\)$/i.exec(raw.trim());
  return m?.[1];
}

/** Parse raw SVG XML into a DOM root element in either a browser or Node (via linkedom). */
export async function parseSvgRoot(rawSvg: string): Promise<Element | null> {
  const stripped = rawSvg
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim();
  const start = stripped.search(/<svg\b/i);
  if (start < 0) return null;
  const source = stripped.slice(start);

  if (typeof DOMParser !== 'undefined') {
    const parsed = new DOMParser().parseFromString(source, 'image/svg+xml');
    const root = parsed.documentElement;
    return root?.localName.toLowerCase() === 'svg' ? root : null;
  }
  const { DOMParser: NodeParser } = await import('linkedom');
  const parsed = new NodeParser().parseFromString(source, 'image/svg+xml');
  const root = parsed.documentElement;
  return root?.localName.toLowerCase() === 'svg' ? root as unknown as Element : null;
}

/** Convert an inert SVG tree into clean markup for the closed frame. */
export function normalizeSvg(root: Element, options: NormalizeSvgOptions = {}): string {
  const prefix = options.idPrefix ? `${options.idPrefix}-` : '';

  const markers = new Map<string, MarkerInfo>();
  const defsById = new Map<string, Element>();
  const idMap = new Map<string, string>();

  const registerIds = (el: Element) => {
    const rawTag = el.localName.toLowerCase();
    const id = el.getAttribute('id');
    if (id && !idMap.has(id)) {
      const safeId = `${prefix}ref-${idMap.size + 1}`;
      idMap.set(id, safeId);
      if (rawTag !== 'marker') defsById.set(id, el);
    }
    if (rawTag === 'marker' && id) {
      const children: Element[] = [];
      for (const child of el.childNodes) {
        if (child.nodeType === 1) children.push(child as Element);
      }
      markers.set(id, {
        refX: Number.parseFloat(getAttr(el, 'refX') ?? '0') || 0,
        refY: Number.parseFloat(getAttr(el, 'refY') ?? '0') || 0,
        orient: (getAttr(el, 'orient') ?? '0').trim(),
        markerUnits: (getAttr(el, 'markerUnits') ?? 'strokeWidth').trim(),
        children,
      });
    }
    for (const child of el.childNodes) {
      if (child.nodeType === 1) registerIds(child as Element);
    }
  };
  registerIds(root);

  const remapUrl = (value: string): string | undefined => {
    const id = extractUrlId(value);
    if (id) {
      const mapped = idMap.get(id);
      return mapped ? sanitizeLocalUrlRef(`url(#${mapped})`) : undefined;
    }
    return sanitizeLocalUrlRef(value);
  };

  const serialize = (
    node: Node,
    inheritedFontSize: number,
    useDepth: number,
    cursor?: Point,
  ): string => {
    if (node.nodeType === 3) {
      return escapeHtml(node.textContent ?? '');
    }
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    const rawTag = el.localName.toLowerCase();

    // Unwrap SVG <a> elements so labels stay visible but completely inert.
    if (rawTag === 'a') {
      let inner = '';
      for (const c of el.childNodes) inner += serialize(c, inheritedFontSize, useDepth, cursor);
      return `<g>${inner}</g>`;
    }

    // Inline local <use href="#id"> when present (paint() drops <use>).
    if (rawTag === 'use' && useDepth < 4) {
      const ref = (el.getAttribute('href') ?? el.getAttribute('xlink:href') ?? '').trim();
      const targetId = ref.startsWith('#') ? ref.slice(1) : undefined;
      const target = targetId ? defsById.get(targetId) : undefined;
      if (!target) return '';
      const ux = Number.parseFloat(el.getAttribute('x') ?? '0') || 0;
      const uy = Number.parseFloat(el.getAttribute('y') ?? '0') || 0;
      const tr = [
        el.getAttribute('transform') ?? '',
        ux || uy ? `translate(${fmtNum(ux)} ${fmtNum(uy)})` : '',
      ]
        .filter(Boolean)
        .join(' ');
      const inner = serialize(target, inheritedFontSize, useDepth + 1, cursor);
      return tr ? `<g transform="${escapeHtml(tr)}">${inner}</g>` : `<g>${inner}</g>`;
    }

    // Drop markers (expanded inline at references) and SVG <style> (paint() strips it and libs put @import there).
    if (rawTag === 'marker' || rawTag === 'style') return '';

    const tag = SVG_TAG_CASE[rawTag];
    if (!tag || !ALLOWED_SVG_TAGS.has(tag)) return '';

    const ownFs = parseLength(getAttr(el, 'font-size'), inheritedFontSize);
    const fontSize = ownFs ?? inheritedFontSize;

    let markerMarkup = '';
    if (tag === 'line' || tag === 'polyline' || tag === 'polygon' || tag === 'path') {
      const mStartId = extractUrlId(getAttr(el, 'marker-start'));
      const mEndId = extractUrlId(getAttr(el, 'marker-end'));
      if (mStartId || mEndId) {
        const eps = elementEndpoints(el, tag);
        const sw = Number.parseFloat(getAttr(el, 'stroke-width') ?? '1') || 1;
        const emitMarker = (id: string, kind: 'start' | 'end', seg?: [Point, Point]) => {
          const info = markers.get(id);
          if (!info || !seg) return;
          const scale =
            info.markerUnits === 'userSpaceOnUse'
              ? 1
              : Math.max(0.85, Math.min(sw, 1.5));
          const tr = buildMarkerTransform(info, kind, seg, scale);
          const shapes = info.children.map((c) => serialize(c, fontSize, useDepth)).join('');
          if (shapes) {
            markerMarkup += `<g class="ft-marker" transform="${escapeHtml(tr)}">${shapes}</g>`;
          }
        };
        if (mStartId) emitMarker(mStartId, 'start', eps.start);
        if (mEndId) emitMarker(mEndId, 'end', eps.end);
      }
    }

    // Fold dx / dy into x / y on <text> and <tspan> because display.ts::paint() drops dx and dy.
    let foldedX: string | undefined;
    let foldedY: string | undefined;
    let childCursor = cursor;
    if (tag === 'text') {
      const ownX = parseLength(getAttr(el, 'x'), fontSize) ?? 0;
      const ownY = parseLength(getAttr(el, 'y'), fontSize) ?? 0;
      const dx = parseLength(getAttr(el, 'dx'), fontSize);
      const dy = parseLength(getAttr(el, 'dy'), fontSize);
      const nextX = ownX + (dx ?? 0);
      const nextY = ownY + (dy ?? 0);
      if (dx !== undefined && Math.abs(dx) > 1e-4) foldedX = fmtNum(nextX);
      if (dy !== undefined && Math.abs(dy) > 1e-4) foldedY = fmtNum(nextY);
      childCursor = { x: nextX, y: nextY };
    } else if (tag === 'tspan') {
      const ownX = parseLength(getAttr(el, 'x'), fontSize);
      const ownY = parseLength(getAttr(el, 'y'), fontSize);
      const dx = parseLength(getAttr(el, 'dx'), fontSize);
      const dy = parseLength(getAttr(el, 'dy'), fontSize);
      const baseX = ownX ?? cursor?.x ?? 0;
      const baseY = ownY ?? cursor?.y ?? 0;
      const nextX = baseX + (dx ?? 0);
      const nextY = baseY + (dy ?? 0);
      if (dx !== undefined && Math.abs(dx) > 1e-4) foldedX = fmtNum(nextX);
      if (dy !== undefined && Math.abs(dy) > 1e-4) foldedY = fmtNum(nextY);
      if (cursor) {
        if (ownX !== undefined || dx !== undefined) cursor.x = nextX;
        if (ownY !== undefined || dy !== undefined) cursor.y = nextY;
      }
    }

    const attrs: string[] = [];
    const seenAttrs = new Set<string>();
    const extraStyles: string[] = [];
    let existingStyle = '';

    for (const { name: rawName, value } of el.attributes) {
      const lower = rawName.toLowerCase();
      if (
        lower === 'marker-start' ||
        lower === 'marker-end' ||
        lower === 'marker-mid' ||
        lower === 'dx' ||
        lower === 'dy' ||
        lower === 'xmlns:xlink' ||
        lower === 'xlink:href' ||
        lower === 'href' ||
        lower === 'version' ||
        lower === 'focusable' ||
        lower === 'xmlns'
      ) {
        continue;
      }
      if (lower === 'style') {
        existingStyle = value;
        continue;
      }
      if (STYLE_MIGRATED_ATTRS.has(lower)) {
        extraStyles.push(`${lower}:${value}`);
        continue;
      }

      const name = SVG_ATTR_CASE[lower] ?? rawName;
      if (name === 'data-piece') {
        attrs.push(`data-piece="${escapeHtml(value)}"`);
        continue;
      }
      if (!ALLOWED_ATTRIBUTES.has(name)) continue;

      let finalValue = value;
      if (name === 'id') {
        finalValue = idMap.get(value) ?? value;
      } else if (name === 'clip-path' || name === 'mask') {
        const cleaned = remapUrl(value);
        if (!cleaned) continue;
        finalValue = cleaned;
      } else if (name === 'fill' || name === 'stroke' || name === 'stop-color') {
        const cleaned = /^url\s*\(/i.test(value.trim()) ? remapUrl(value) : sanitizePaintValue(value);
        if (!cleaned) continue;
        finalValue = cleaned;
      } else if (name === 'x' && foldedX !== undefined) {
        finalValue = foldedX;
      } else if (name === 'y' && foldedY !== undefined) {
        finalValue = foldedY;
      } else if (tag === 'svg' && (name === 'width' || name === 'height')) {
        const pt = /^([+-]?(?:\d+\.?\d*|\.\d+))pt$/i.exec(value.trim());
        if (pt) {
          finalValue = fmtNum(Number(pt[1]) * (4 / 3));
        }
      }

      if (!seenAttrs.has(name)) {
        seenAttrs.add(name);
        attrs.push(`${name}="${escapeHtml(finalValue)}"`);
      }
    }

    if (foldedX !== undefined && !seenAttrs.has('x')) {
      attrs.push(`x="${escapeHtml(foldedX)}"`);
    }
    if (foldedY !== undefined && !seenAttrs.has('y')) {
      attrs.push(`y="${escapeHtml(foldedY)}"`);
    }

    if (tag === 'svg') {
      if (options.svgClass) {
        const clsIdx = attrs.findIndex((a) => a.startsWith('class="'));
        if (clsIdx >= 0) {
          const prev = attrs[clsIdx]!.slice(7, -1);
          attrs[clsIdx] = `class="${`${prev} ${escapeHtml(options.svgClass)}`.trim()}"`;
        } else {
          attrs.push(`class="${escapeHtml(options.svgClass)}"`);
        }
      }
      if (options.ariaLabel && !seenAttrs.has('aria-label')) {
        if (!seenAttrs.has('role')) attrs.push('role="img"');
        attrs.push(`aria-label="${escapeHtml(options.ariaLabel)}"`);
      }
    }

    const mergedStyle = sanitizeInlineStyle(
      [...extraStyles, existingStyle].filter(Boolean).join(';'),
    );
    if (mergedStyle) {
      attrs.push(`style="${escapeHtml(mergedStyle)}"`);
    }

    let inner = '';
    for (const c of el.childNodes) {
      inner += serialize(c, fontSize, useDepth, childCursor);
    }

    if (tag === 'defs' && !inner.trim()) return '';

    const open = attrs.length ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`;
    const body = `${open}${inner}</${tag}>`;
    return markerMarkup ? `${body}${markerMarkup}` : body;
  };

  return serialize(root, 13, 0);
}
