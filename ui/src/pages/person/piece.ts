// Pointing at a piece in an open page: discovering piece boxes (HTML/SVG [data-piece] and Markdown headings),
// and picking the innermost piece at a point.
import type { BoardPage, PagePiece } from '../../../../core/proto/protocol.ts';
import { fullPieceAddress, slugSegment } from './names.ts';

export interface PieceRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PieceBox {
  /** Normalized piece name (matching BoardPage.pieces[].name). */
  piece: string;
  /** Full copyable address: `page/piece` or `area/page/piece`. */
  fullName: string;
  /** Bounding box relative to the PagePointer overlay container (CSS pixels). */
  rect: PieceRect;
  /** The piece of it that can be seen: what the window and the page's own scrolling areas leave of it.
   * Its width or height is 0 when it is scrolled out of sight. */
  seen?: PieceRect;
  /** The plain dark colour of the page under the part. Absent over a picture, a gradient or a light colour. */
  ground?: string;
  /** Bounding box of the part's primary inline `<svg>` illustration, if any. */
  pictureRect?: PieceRect;
}

const HEADING_RE = /^h[1-6]$/i;

/** Metadata for the representation that the pane actually opened. An archived piece can have
 * the same source selector as a current piece. Only the displayed revision can own its outline. */
export function piecesForStill(page: BoardPage, opened: string) {
  const name = [page.area, page.name].filter(Boolean).join('/');
  const whole = opened === name ? page.selected : page.pieces.find(p => name + '/' + p.name === opened)?.name;
  if (whole) return { name, wholePiece: whole, pieces: [] };
  const digest = page.files[0]?.digest;
  return { name, pieces: page.pieces.filter(p => !p.source || p.source.file.digest === digest) };
}

/** Only the service can assign an address, including alternate and original names retained from older revisions. */
export function resolvePieceName(
  rawSelector: string,
  declared: readonly Pick<PagePiece, 'name' | 'source'>[],
): string | undefined {
  const exact = declared.find(p => p.source?.selector === rawSelector);
  if (exact) return exact.name;
  const named = declared.find(p => p.name === rawSelector && (!p.source || slugSegment(p.source.selector ?? p.name) === p.name));
  if (named) return named.name;
  const selector = slugSegment(rawSelector);
  return declared.find(p => (p.source ? p.source.selector : p.name) === selector)?.name;
}

/** Return the smallest (innermost) piece box covering `(x, y)`, so nested pieces select cleanly. */
export function pieceAtPoint(boxes: readonly PieceBox[], x: number, y: number): PieceBox | undefined {
  let best: PieceBox | undefined;
  let bestArea = Infinity;
  for (const box of boxes) {
    const r = box.rect;
    if (x < r.left || x > r.left + r.width || y < r.top || y > r.top + r.height) continue;
    const area = Math.max(0, r.width) * Math.max(0, r.height);
    if (area <= bestArea) {
      best = box;
      bestArea = area;
    }
  }
  return best;
}

function unionRects(rects: readonly PieceRect[]): PieceRect | null {
  const nonEmpty = rects.filter((r) => r.width > 0 || r.height > 0);
  if (!nonEmpty.length) return null;
  const left = Math.min(...nonEmpty.map((r) => r.left));
  const top = Math.min(...nonEmpty.map((r) => r.top));
  const right = Math.max(...nonEmpty.map((r) => r.left + r.width));
  const bottom = Math.max(...nonEmpty.map((r) => r.top + r.height));
  return { left, top, width: right - left, height: bottom - top };
}

function relativeRect(domRect: DOMRectReadOnly, origin: { left: number; top: number }): PieceRect {
  return {
    left: domRect.left - origin.left,
    top: domRect.top - origin.top,
    width: domRect.width,
    height: domRect.height,
  };
}

function intersectRects(a: PieceRect, b: PieceRect): PieceRect {
  const left = Math.max(a.left, b.left);
  const top = Math.max(a.top, b.top);
  return {
    left,
    top,
    width: Math.max(0, Math.min(a.left + a.width, b.left + b.width) - left),
    height: Math.max(0, Math.min(a.top + a.height, b.top + b.height) - top),
  };
}

/** The page's visible field in the overlay container's coordinates, without the page's own scrollbars. */
export function fieldOf(container: HTMLElement, iframe?: HTMLIFrameElement | null): PieceRect {
  const host = container.getBoundingClientRect();
  const frame = iframe?.getBoundingClientRect() ?? host;
  const root = iframe?.contentDocument?.documentElement;
  return {
    left: frame.left - host.left + container.scrollLeft,
    top: frame.top - host.top + container.scrollTop,
    width: Math.min(frame.width, root?.clientWidth || frame.width),
    height: Math.min(frame.height, root?.clientHeight || frame.height),
  };
}

/** Red, green, blue (0 to 255) and alpha of a computed colour in sRGB. */
function readColour(css: string): [number, number, number, number] | undefined {
  const parts = /^(rgba?|color)\((?:srgb )?([^)]+)\)$/.exec(css);
  const values = parts?.[2]!.split(/[\s,/]+/).filter(Boolean).map(Number);
  if (!parts || !values || values.length < 3 || values.some((v) => !Number.isFinite(v))) return undefined;
  const scale = parts[1] === 'color' ? 255 : 1;
  return [values[0]! * scale, values[1]! * scale, values[2]! * scale, values[3] ?? 1];
}

/** The app's light words must stay readable on a ground taken over from the page. */
const DARK_ENOUGH = 0.04;

/** The one plain colour an element stands on, when the app's keys can stand on it too. */
export function plainGround(el: Element): string | undefined {
  const win = el.ownerDocument.defaultView;
  if (!win?.getComputedStyle) return undefined;
  const seen = [0, 0, 0];
  let open = 1;
  for (let at: Element | null = el; at && open > 0; at = at.parentElement) {
    const css = win.getComputedStyle(at);
    if (css.backgroundImage !== 'none') return undefined;
    const colour = readColour(css.backgroundColor);
    if (!colour) return undefined;
    const share = colour[3] * open;
    for (let i = 0; i < 3; i++) seen[i]! += colour[i]! * share;
    open -= share;
    if (open < 0.004) open = 0;
  }
  if (open > 0) return undefined;
  const [r, g, b] = seen.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  if (0.2126 * r! + 0.7152 * g! + 0.0722 * b! > DARK_ENOUGH) return undefined;
  return `rgb(${seen.map((v) => Math.round(v)).join(' ')})`;
}

/** What the page's own scrolling and cropping areas leave visible of an element, one style read per ancestor. */
function clipReader(origin: { left: number; top: number }, field: PieceRect) {
  const known = new Map<Element, PieceRect>();
  const clip = (el: Element | null): PieceRect => {
    if (!el || el.localName === 'body' || el.localName === 'html') return field;
    const kept = known.get(el);
    if (kept) return kept;
    let area = clip(el.parentElement);
    const css = el.ownerDocument.defaultView?.getComputedStyle?.(el);
    if (css && css.display !== 'contents' && /auto|scroll|hidden|clip/.test(css.overflowX + css.overflowY)) {
      const box = relativeRect(el.getBoundingClientRect(), origin);
      area = intersectRects(area, el.clientWidth && el.clientHeight
        ? { left: box.left + el.clientLeft, top: box.top + el.clientTop, width: el.clientWidth, height: el.clientHeight }
        : box);
    }
    known.set(el, area);
    return area;
  };
  return clip;
}

/** Measure declared piece boxes inside an HTML/SVG/Markdown DOM root (or same-origin still iframe document). */
export function measurePieces(
  contentRoot: ParentNode,
  container: HTMLElement,
  pageAddress: string,
  opts: {
    form?: string;
    declared: readonly Pick<PagePiece, 'name' | 'source'>[];
    iframe?: HTMLIFrameElement | null;
  },
): PieceBox[] {
  const hostRect = container.getBoundingClientRect();
  const frameRect = opts.iframe ? opts.iframe.getBoundingClientRect() : null;
  // An iframe's getBoundingClientRect() reports child positions in the iframe's viewport coordinates;
  // translate them into the overlay container's scroll-aware coordinate system.
  const origin = {
    left: hostRect.left - container.scrollLeft - (frameRect ? frameRect.left : 0),
    top: hostRect.top - container.scrollTop - (frameRect ? frameRect.top : 0),
  };

  const clip = clipReader(origin, fieldOf(container, opts.iframe));

  const tagged = [...contentRoot.querySelectorAll('[data-piece]')];
  if (tagged.length) {
    const out: PieceBox[] = [];
    for (const el of tagged) {
      const raw = el.getAttribute('data-piece')?.trim();
      if (!raw) continue;
      const piece = resolvePieceName(raw, opts.declared);
      if (!piece) continue;
      const rect = relativeRect(el.getBoundingClientRect(), origin);
      if (rect.width <= 0 && rect.height <= 0) continue;
      let pictureRect: PieceRect | undefined;
      const svg = el.localName === 'svg' ? el : [...el.querySelectorAll('svg')].find((s) => {
        const sr = s.getBoundingClientRect();
        return sr.width >= 24 && sr.height >= 16;
      });
      if (svg) {
        const pr = relativeRect(svg.getBoundingClientRect(), origin);
        if (pr.width > 0 && pr.height > 0) pictureRect = pr;
      }
      const seen = intersectRects(rect, clip(el.parentElement));
      out.push({ piece, fullName: fullPieceAddress(pageAddress, piece), rect, seen, ground: plainGround(el), ...(pictureRect ? { pictureRect } : {}) });
    }
    return out;
  }

  // Markdown sections: each heading (h1-h6) plus its following siblings up to the next heading at any level.
  if (opts.form !== 'markdown') return [];
  const headings = [...contentRoot.querySelectorAll('h1, h2, h3, h4, h5, h6')];
  if (!headings.length) return [];
  const out: PieceBox[] = [];
  for (const heading of headings) {
    const label = heading.textContent?.trim();
    if (!label) continue;
    const piece = resolvePieceName(label, opts.declared);
    if (!piece) continue;
    const rects: PieceRect[] = [relativeRect(heading.getBoundingClientRect(), origin)];
    let cursor = heading.nextElementSibling;
    while (cursor && !HEADING_RE.test(cursor.localName)) {
      rects.push(relativeRect(cursor.getBoundingClientRect(), origin));
      cursor = cursor.nextElementSibling;
    }
    const rect = unionRects(rects);
    if (!rect) continue;
    out.push({ piece, fullName: fullPieceAddress(pageAddress, piece), rect, seen: intersectRects(rect, clip(heading.parentElement)),
      ground: plainGround(heading) });
  }
  return out;
}

const COMPACT_ROW_LIMIT = 96;
/** The distance of the keys from a part's edges (--sp2), the height of their line (--action-h)
 *  and the space between two lines (--sp1). */
const KEY_INSET = 8;
const KEY_LINE = 28;
const LINE_GAP = 4;
/** Two parts whose right edges lie further apart than this do not share a corner. */
const CORNER_REACH = 320;

/** A flat row carries its keys in its middle. Anything taller carries them in its top right corner. */
export function isFlatRow(rect: PieceRect): boolean {
  return rect.height < COMPACT_ROW_LIMIT;
}

/** Where the line of keys stands on a tall part. The line may use the whole visible field, so that keys wider
 *  than their part stay whole; all lengths are CSS pixels. */
export interface CornerPlace {
  /** From the part's left edge to the start of the line. */
  left: number;
  width: number;
  /** From the part's top edge down to the line. */
  down: number;
  /** The space kept free between the keys and the end of the line. */
  beside: number;
  /** The width the part itself offers its keys. */
  room: number;
  /** The part is scrolled out of sight. */
  unseen: boolean;
}

/** Stand the keys of every tall part in the top right corner of what can be seen of it.
 *  Parts inside one another that carry something at rest take turns by their places alone, so that nothing moves
 *  when one is pointed at: a tall part inside another stands a line below it, and around a flat row the outer part
 *  makes way. */
export function placeCorners(
  boxes: readonly PieceBox[],
  field: PieceRect,
  carries: (piece: string) => boolean,
  pointed: (piece: string) => boolean,
): Map<string, CornerPlace> {
  const places = new Map<string, CornerPlace>();
  const right = (r: PieceRect) => r.left + r.width;
  const bottom = (r: PieceRect) => r.top + r.height;
  const inside = (inner: PieceRect, outer: PieceRect) =>
    inner.left >= outer.left - 1 && right(inner) <= right(outer) + 1 &&
    inner.top >= outer.top - 1 && bottom(inner) <= bottom(outer) + 1 &&
    right(inner) > right(outer) - CORNER_REACH;
  const rows = boxes.filter((box) => isFlatRow(box.rect) && carries(box.piece));
  const tall = boxes.filter((box) => !isFlatRow(box.rect))
    .sort((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
  const lines: { rect: PieceRect; top: number }[] = [];

  for (const { piece, rect, seen = intersectRects(rect, field) } of tall) {
    if (seen.width <= 0 || seen.height <= 0) {
      places.set(piece, { left: KEY_INSET, width: Math.max(0, rect.width - 2 * KEY_INSET), down: KEY_INSET, beside: 0,
        room: Math.max(0, rect.width - 2 * KEY_INSET), unseen: true });
      continue;
    }
    let natural = rect.top + KEY_INSET;
    const inner = rows.filter((row) => inside(row.rect, rect));
    const keysOf = (row: PieceBox) => row.rect.top + (row.rect.height - KEY_LINE) / 2;
    const meets = (top: number) => inner.find((row) => top < keysOf(row) + KEY_LINE + 2 && top + KEY_LINE + 2 > keysOf(row));
    const first = meets(natural);
    if (first && !meets(keysOf(first) + KEY_LINE + 2)) natural = keysOf(first) + KEY_LINE + 2;

    let top = Math.max(natural, seen.top + KEY_INSET);
    for (const line of lines) {
      if (inside(rect, line.rect) && top < line.top + KEY_LINE + LINE_GAP && top + KEY_LINE + LINE_GAP > line.top) {
        top = line.top + KEY_LINE + LINE_GAP;
      }
    }
    if (carries(piece)) lines.push({ rect, top });
    // At rest the mark of a part around flat rows scrolls with them instead of standing over each as it passes.
    if (inner.length && !pointed(piece)) top = natural;
    places.set(piece, {
      left: field.left + KEY_INSET - rect.left,
      width: Math.max(0, field.width - 2 * KEY_INSET),
      down: top - rect.top,
      beside: Math.max(0, right(field) - right(seen)),
      room: Math.max(0, Math.min(seen.width, field.width) - 2 * KEY_INSET),
      unseen: false,
    });
  }
  return places;
}

/** Of controls that would cover one another only the first keep standing. Returns the indexes that give way. */
export function coveredControls(groups: readonly (readonly PieceRect[])[]): Set<number> {
  const covered = new Set<number>();
  const standing: PieceRect[] = [];
  groups.forEach((rects, index) => {
    const meets = rects.some((a) => standing.some((b) => {
      const shared = intersectRects(a, b);
      return shared.width >= 1 && shared.height >= 1;
    }));
    if (meets) covered.add(index);
    else standing.push(...rects);
  });
  return covered;
}

export type RemarkEditorPlacement =
  | { mode: 'rail' }
  | { mode: 'corner' }
  | { mode: 'snap'; rect: PieceRect };

const RAIL_MIN_HEIGHT = 40;
const RAIL_MIN_WIDTH = 360;
const SNAP_MIN_HEIGHT = 44;
const SNAP_MIN_WIDTH = 340;

/** Choose where the inline remark editor stands so it rests in the part's own remark slot
 *  (right rail on a compact row, the corner of the keys on a tall part) without covering or slicing any sibling row.
 *  When a part is too small to hold the editor inside itself, snap the editor to whole sibling row hairlines. */
export function computeRemarkEditorPlacement(
  target: PieceRect,
  siblings: readonly PieceRect[],
  hostSize: { width: number; height: number },
): RemarkEditorPlacement {
  if (!isFlatRow(target)) return { mode: 'corner' };
  if (target.height >= RAIL_MIN_HEIGHT && target.width >= RAIL_MIN_WIDTH) {
    return { mode: 'rail' };
  }

  // Part is too small to fit the editor inside its own box: snap strictly to whole sibling row boundaries.
  const hostW = Math.max(hostSize.width, target.left + target.width);
  const hostH = Math.max(hostSize.height, target.top + target.height);
  const width = Math.min(hostW, Math.max(target.width, SNAP_MIN_WIDTH));
  const left = Math.max(0, Math.min(target.left, hostW - width));
  const right = left + width;

  const overlapsX = (s: PieceRect) => s.left < right - 1 && s.left + s.width > left + 1;
  const peers = siblings.filter(overlapsX);

  const expandDown = (startTop: number, initialBottom: number): number => {
    let bottom = initialBottom;
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of peers) {
        const sBottom = s.top + s.height;
        if (s.top < bottom - 1 && sBottom > bottom + 1 && sBottom > startTop + 1) {
          bottom = sBottom;
          changed = true;
        }
      }
    }
    return bottom;
  };

  const expandUp = (initialTop: number, endBottom: number): number => {
    let top = initialTop;
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of peers) {
        const sBottom = s.top + s.height;
        if (s.top < top - 1 && sBottom > top + 1 && s.top < endBottom - 1) {
          top = s.top;
          changed = true;
        }
      }
    }
    return top;
  };

  const downTop = target.top;
  const downBottom = expandDown(downTop, downTop + Math.max(target.height, SNAP_MIN_HEIGHT));
  if (downBottom <= hostH + 1) {
    return {
      mode: 'snap',
      rect: { left, top: downTop, width, height: downBottom - downTop },
    };
  }

  const upBottom = target.top + target.height;
  const upTop = Math.max(0, expandUp(Math.max(0, upBottom - Math.max(target.height, SNAP_MIN_HEIGHT)), upBottom));
  return {
    mode: 'snap',
    rect: { left, top: upTop, width, height: Math.max(SNAP_MIN_HEIGHT, upBottom - upTop) },
  };
}

/** Cut a saved remark at the last whole-word boundary that fits in `maxWidth`, appending `…`
 *  when shortened. Leaves the full text intact when it fits without cutting. */
export function truncateAtWord(
  text: string,
  maxWidth: number,
  measure: (candidate: string) => number,
): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  if (maxWidth <= 0) return `“${trimmed}”`;
  const full = `“${trimmed}”`;
  if (measure(full) <= maxWidth) return full;

  const words = trimmed.split(/\s+/);
  let lo = 0;
  let hi = words.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const prefix = words.slice(0, mid).join(' ').replace(/[,;:—–-]+$/, '');
    if (prefix && measure(`“${prefix}…”`) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  if (lo > 0) {
    const prefix = words.slice(0, lo).join(' ').replace(/[,;:—–-]+$/, '');
    return `“${prefix}…”`;
  }

  const chars = [...trimmed];
  let clo = 1;
  let chi = Math.max(1, chars.length - 1);
  while (clo < chi) {
    const mid = (clo + chi + 1) >> 1;
    if (measure(`“${chars.slice(0, mid).join('')}…”`) <= maxWidth) clo = mid;
    else chi = mid - 1;
  }
  return `“${chars.slice(0, clo).join('')}…”`;
}
