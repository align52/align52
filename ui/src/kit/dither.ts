// The deterministic four-pixel raster for the leaving dissolve.
/** One cell's edge in CSS pixels (kit.css `--kit-cell`). */
export const CELL = 4;

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** The ordered threshold of a cell, 0..1: the regular weave. */
export const weave = (x: number, y: number) => (BAYER[(y & 3) * 4 + (x & 3)]! + 0.5) / 16;
/** A fixed per-cell random, 0..1: the same cell gives the same number on every machine. */
export function grain(x: number, y: number) {
  let h = Math.imul(x + 0x52, 0x27d4eb2d) ^ Math.imul(y + 0x9e37, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
}
/** A cell's threshold: the weave, giving way to the grain by `loose` (0 the regular weave, 1 all grain), so that a
 *  thin raster never reads as a checkerboard. */
export const threshold = (x: number, y: number, loose = 0) => weave(x, y) * (1 - loose) + grain(x, y) * loose;

export type Fill = 'solid' | 'leaving';
/** The dissolve: where its front stands at each step, as a share of the way from the upper left corner to the lower
 *  right, and how wide the band of raster before the front is. Behind the front the surface is not empty: a thin
 *  raster of it stays, thinner towards the lower right (GHOST at the upper left, GHOST_END at the lower right). The
 *  last step is the still state it ends in: that thin raster alone, in the surface's own outline. */
export const FRONTS = [1.15, 0.94, 0.73, 0.52, 0.3] as const, BAND = 0.5, GHOST = 0.4, GHOST_END = 0.05;
/** Below this level a standing cell is drawn lighter than the solid fill, since thin raster would otherwise vanish. */
export const LIGHT = 0.5;
/** The dissolve's still end: the number of its last step (`data-step`), one-based. */
export const GONE: number = FRONTS.length;
const LOOSE = 0.5;
const clamp = (n: number) => Math.min(1, Math.max(0, n));

/** Density at a given step of the leaving dissolve. */
export function level(fill: Fill, step: number, x: number, y: number, cols: number, rows: number) {
  if (fill === 'solid') return 1;
  const way = ((x + 0.5) / cols + (y + 0.5) / rows) / 2;
  const front = FRONTS[Math.min(GONE, Math.max(1, step)) - 1]!;
  return Math.max(clamp((front - way) / BAND), GHOST + (GHOST_END - GHOST) * way);
}
/** Whether a cell stands. A cell that is gone at one step of the dissolve is gone at every later one. */
export function stands(fill: Fill, step: number, x: number, y: number, cols: number, rows: number) {
  const l = level(fill, step, x, y, cols, rows);
  return l >= 1 || (l > 0 && threshold(x, y, LOOSE) < l);
}

/** The cells of a surface `cols` by `rows` as an SVG path, neighbours in a row joined into one run: every standing
 *  cell, or with `loose` only the standing cells of the thin raster (those under LIGHT). */
export function cellsPath(fill: Fill, step: number, cols: number, rows: number, loose = false, cell = CELL) {
  let d = '';
  const on = (x: number, y: number) => stands(fill, step, x, y, cols, rows) && (!loose || level(fill, step, x, y, cols, rows) < LIGHT);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      if (!on(x, y)) continue;
      let run = 1;
      while (x + run < cols && on(x + run, y)) run++;
      d += `M${x * cell} ${y * cell}h${run * cell}v${cell}h${-run * cell}z`;
      x += run;
    }
  }
  return d;
}

const images = new Map<string, string>();
/** The same cells as a CSS image for `mask-image`: black where a cell stands. It names no colour. One image per
 *  size and state is kept, since tiles share their size. */
export function cellsImage(fill: Fill, step: number, cols: number, rows: number, loose = false, cell = CELL) {
  const key = [fill, step, cols, rows, loose, cell].join(' ');
  let image = images.get(key);
  if (!image) {
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${cols * cell}' height='${rows * cell}' shape-rendering='crispEdges'><path d='${cellsPath(fill, step, cols, rows, loose, cell)}'/></svg>`;
    image = `url("data:image/svg+xml,${svg.replace(/</g, '%3C').replace(/>/g, '%3E').replace(/#/g, '%23')}")`;
    if (images.size > 64) images.clear();
    images.set(key, image);
  }
  return image;
}
