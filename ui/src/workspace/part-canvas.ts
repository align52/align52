export type XY = { x: number; y: number };
/** An item's layout stays in world pixels. Its paint origin also lets WKWebView project it independently. */
export function worldPosition({ x, y }: XY) {
  const left = x + 'px', top = y + 'px';
  return { left, top, '--world-x': left, '--world-y': top };
}
export type Box = { x: number; y: number; w: number; h: number };
export const overlaps = (a: Box, b: Box, pad = 0) =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;
const touches = (b: Box, points: XY[], pad: number) =>
  points.some((p) => p.x > b.x - pad && p.x < b.x + b.w + pad && p.y > b.y - pad && p.y < b.y + b.h + pad);
export function snapPoint(p: XY, pitch: number): XY {
  return { x: Math.round(p.x / pitch) * pitch, y: Math.round(p.y / pitch) * pitch };
}

/** Keep a clear place exactly. On collision choose the closest lattice point, measured from the original place.
 *  At the minimum, each coordinate is either nearest to the request or just outside an obstacle's padded edge. */
export function freeSpot(want: Box, taken: Box[], lines: XY[] = [], pad = 16, step = 16, origin: XY = want): XY {
  const free = (b: Box) => !taken.some((t) => overlaps(b, t, pad)) && !touches(b, lines, pad / 2);
  if (free(want)) return { x: want.x, y: want.y };

  const axis = (key: 'x' | 'y', extent: 'w' | 'h') => {
    const base = origin[key];
    const indices = new Set([Math.round((want[key] - base) / step)]);
    const edges = (lo: number, hi: number) => {
      indices.add(Math.floor((lo - base) / step));
      indices.add(Math.ceil((hi - base) / step));
    };
    for (const t of taken) edges(t[key] - want[extent] - pad, t[key] + t[extent] + pad);
    for (const p of lines) edges(p[key] - want[extent] - pad / 2, p[key] + pad / 2);
    return [...indices].map(n => base + n * step)
      .sort((a, b) => Math.abs(a - want[key]) - Math.abs(b - want[key]) || a - b);
  };
  const xs = axis('x', 'w'), ys = axis('y', 'h');
  let best = { x: want.x, y: want.y }, distance = Infinity;
  for (const y of ys) {
    const dy = (y - want.y) ** 2;
    if (dy >= distance) break;
    for (const x of xs) {
      const d = dy + (x - want.x) ** 2;
      if (d >= distance) break;
      if (free({ ...want, x, y })) {
        best = { x, y };
        distance = d;
        break;
      }
    }
  }
  return best;
}
