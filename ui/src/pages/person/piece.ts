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
      out.push({ piece, fullName: fullPieceAddress(pageAddress, piece), rect, ...(pictureRect ? { pictureRect } : {}) });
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
    out.push({ piece, fullName: fullPieceAddress(pageAddress, piece), rect });
  }
  return out;
}

export type RemarkEditorPlacement =
  | { mode: 'rail' }
  | { mode: 'bottom' }
  | { mode: 'snap'; rect: PieceRect };

const COMPACT_ROW_LIMIT = 96;
const RAIL_MIN_HEIGHT = 40;
const RAIL_MIN_WIDTH = 360;
const BOTTOM_MIN_WIDTH = 320;
const SNAP_MIN_HEIGHT = 44;
const SNAP_MIN_WIDTH = 340;

/** Choose where the inline remark editor stands so it rests in the part's own remark slot
 *  (right rail on a compact row, bottom strip on a tall row) without covering or slicing any sibling row.
 *  When a part is too small to hold the editor inside itself, snap the editor to whole sibling row hairlines. */
export function computeRemarkEditorPlacement(
  target: PieceRect,
  siblings: readonly PieceRect[],
  hostSize: { width: number; height: number },
): RemarkEditorPlacement {
  if (target.height >= COMPACT_ROW_LIMIT && target.width >= BOTTOM_MIN_WIDTH) {
    return { mode: 'bottom' };
  }
  if (target.height >= RAIL_MIN_HEIGHT && target.height < COMPACT_ROW_LIMIT && target.width >= RAIL_MIN_WIDTH) {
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
