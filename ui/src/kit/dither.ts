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

/** 64 × 32 crisp 1 px alpha masks for the light and dark fine grain beneath the typing-field cells (round 3). */
export const FIELD_LIGHT_GRAIN =
  'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'64\' height=\'32\' shape-rendering=\'crispEdges\'%3E%3Cpath opacity=\'0.42\' d=\'M2 7h1v1h-1ZM3 7h1v1h-1ZM0 15h1v1h-1ZM6 2h1v1h-1ZM5 5h1v1h-1ZM5 17h1v1h-1ZM7 25h1v1h-1ZM8 6h1v1h-1ZM10 5h1v1h-1ZM10 19h1v1h-1ZM9 31h1v1h-1ZM15 13h1v1h-1ZM13 13h1v1h-1ZM13 26h1v1h-1ZM14 31h1v1h-1ZM19 7h1v1h-1ZM16 12h1v1h-1ZM16 14h1v1h-1ZM21 2h1v1h-1ZM27 2h1v1h-1ZM24 7h1v1h-1ZM27 8h1v1h-1ZM25 20h1v1h-1ZM25 31h1v1h-1ZM28 7h1v1h-1ZM29 15h1v1h-1ZM28 18h1v1h-1ZM30 23h1v1h-1ZM32 9h1v1h-1ZM32 12h1v1h-1ZM35 19h1v1h-1ZM37 8h1v1h-1ZM39 17h1v1h-1ZM38 29h1v1h-1ZM40 0h1v1h-1ZM43 2h1v1h-1ZM41 4h1v1h-1ZM40 15h1v1h-1ZM41 18h1v1h-1ZM42 28h1v1h-1ZM47 1h1v1h-1ZM47 0h1v1h-1ZM45 10h1v1h-1ZM46 28h1v1h-1ZM51 8h1v1h-1ZM48 12h1v1h-1ZM53 4h1v1h-1ZM54 7h1v1h-1ZM53 22h1v1h-1ZM55 29h1v1h-1ZM52 30h1v1h-1ZM56 2h1v1h-1ZM56 0h1v1h-1ZM56 5h1v1h-1ZM58 22h1v1h-1ZM61 1h1v1h-1ZM63 1h1v1h-1ZM62 5h1v1h-1ZM60 15h1v1h-1ZM62 31h1v1h-1Z\'/%3E%3Cpath opacity=\'0.6\' d=\'M0 1h1v1h-1ZM3 20h1v1h-1ZM1 20h1v1h-1ZM1 26h1v1h-1ZM0 25h1v1h-1ZM3 29h1v1h-1ZM1 28h1v1h-1ZM5 13h1v1h-1ZM5 14h1v1h-1ZM4 16h1v1h-1ZM8 13h1v1h-1ZM10 21h1v1h-1ZM13 11h1v1h-1ZM12 12h1v1h-1ZM16 0h1v1h-1ZM17 5h1v1h-1ZM16 19h1v1h-1ZM16 20h1v1h-1ZM21 11h1v1h-1ZM23 15h1v1h-1ZM23 14h1v1h-1ZM20 17h1v1h-1ZM21 28h1v1h-1ZM23 29h1v1h-1ZM26 1h1v1h-1ZM27 13h1v1h-1ZM25 20h1v1h-1ZM28 11h1v1h-1ZM30 26h1v1h-1ZM33 19h1v1h-1ZM35 23h1v1h-1ZM34 25h1v1h-1ZM37 3h1v1h-1ZM37 11h1v1h-1ZM39 25h1v1h-1ZM36 30h1v1h-1ZM42 18h1v1h-1ZM41 21h1v1h-1ZM47 5h1v1h-1ZM46 14h1v1h-1ZM45 17h1v1h-1ZM44 20h1v1h-1ZM50 7h1v1h-1ZM51 8h1v1h-1ZM50 15h1v1h-1ZM49 14h1v1h-1ZM50 16h1v1h-1ZM50 19h1v1h-1ZM51 23h1v1h-1ZM50 26h1v1h-1ZM48 25h1v1h-1ZM51 31h1v1h-1ZM54 1h1v1h-1ZM52 10h1v1h-1ZM52 10h1v1h-1ZM55 27h1v1h-1ZM55 25h1v1h-1ZM58 12h1v1h-1ZM56 24h1v1h-1ZM60 5h1v1h-1ZM60 16h1v1h-1ZM63 26h1v1h-1Z\'/%3E%3Cpath opacity=\'0.78\' d=\'M0 3h1v1h-1ZM2 16h1v1h-1ZM6 22h1v1h-1ZM6 30h1v1h-1ZM9 8h1v1h-1ZM8 9h1v1h-1ZM9 16h1v1h-1ZM9 27h1v1h-1ZM8 30h1v1h-1ZM15 3h1v1h-1ZM15 5h1v1h-1ZM15 7h1v1h-1ZM12 4h1v1h-1ZM13 23h1v1h-1ZM12 22h1v1h-1ZM12 30h1v1h-1ZM18 1h1v1h-1ZM17 11h1v1h-1ZM17 19h1v1h-1ZM18 21h1v1h-1ZM18 23h1v1h-1ZM17 24h1v1h-1ZM19 31h1v1h-1ZM21 3h1v1h-1ZM21 6h1v1h-1ZM21 26h1v1h-1ZM20 27h1v1h-1ZM24 28h1v1h-1ZM30 1h1v1h-1ZM31 6h1v1h-1ZM28 13h1v1h-1ZM29 18h1v1h-1ZM29 23h1v1h-1ZM30 31h1v1h-1ZM29 28h1v1h-1ZM32 7h1v1h-1ZM34 9h1v1h-1ZM32 9h1v1h-1ZM35 14h1v1h-1ZM35 31h1v1h-1ZM32 31h1v1h-1ZM36 16h1v1h-1ZM36 31h1v1h-1ZM41 10h1v1h-1ZM42 20h1v1h-1ZM47 17h1v1h-1ZM51 10h1v1h-1ZM53 2h1v1h-1ZM53 1h1v1h-1ZM52 11h1v1h-1ZM59 12h1v1h-1ZM60 13h1v1h-1ZM60 16h1v1h-1ZM61 22h1v1h-1Z\'/%3E%3Cpath opacity=\'1\' d=\'M1 9h1v1h-1ZM3 15h1v1h-1ZM1 17h1v1h-1ZM1 23h1v1h-1ZM5 10h1v1h-1ZM4 21h1v1h-1ZM7 28h1v1h-1ZM8 0h1v1h-1ZM9 20h1v1h-1ZM8 27h1v1h-1ZM8 31h1v1h-1ZM14 0h1v1h-1ZM12 9h1v1h-1ZM12 10h1v1h-1ZM13 19h1v1h-1ZM18 4h1v1h-1ZM18 11h1v1h-1ZM17 12h1v1h-1ZM17 25h1v1h-1ZM23 5h1v1h-1ZM21 11h1v1h-1ZM22 10h1v1h-1ZM20 21h1v1h-1ZM26 9h1v1h-1ZM25 13h1v1h-1ZM27 19h1v1h-1ZM24 20h1v1h-1ZM26 27h1v1h-1ZM29 14h1v1h-1ZM29 27h1v1h-1ZM32 0h1v1h-1ZM35 22h1v1h-1ZM39 2h1v1h-1ZM38 4h1v1h-1ZM38 14h1v1h-1ZM37 15h1v1h-1ZM38 23h1v1h-1ZM36 21h1v1h-1ZM38 26h1v1h-1ZM36 24h1v1h-1ZM42 5h1v1h-1ZM40 13h1v1h-1ZM41 12h1v1h-1ZM40 27h1v1h-1ZM46 5h1v1h-1ZM45 12h1v1h-1ZM46 20h1v1h-1ZM44 27h1v1h-1ZM47 25h1v1h-1ZM50 1h1v1h-1ZM48 6h1v1h-1ZM51 28h1v1h-1ZM54 15h1v1h-1ZM55 17h1v1h-1ZM52 18h1v1h-1ZM53 23h1v1h-1ZM59 3h1v1h-1ZM59 7h1v1h-1ZM59 9h1v1h-1ZM58 17h1v1h-1ZM57 31h1v1h-1ZM61 8h1v1h-1ZM60 9h1v1h-1ZM62 25h1v1h-1Z\'/%3E%3C/svg%3E")';

export const FIELD_DARK_GRAIN =
  'url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' width=\'64\' height=\'32\' shape-rendering=\'crispEdges\'%3E%3Cpath opacity=\'0.42\' d=\'M2 8h1v1h-1ZM3 8h1v1h-1ZM63 16h1v1h-1ZM5 3h1v1h-1ZM4 6h1v1h-1ZM6 18h1v1h-1ZM8 26h1v1h-1ZM9 7h1v1h-1ZM11 6h1v1h-1ZM9 20h1v1h-1ZM8 0h1v1h-1ZM16 14h1v1h-1ZM13 14h1v1h-1ZM13 27h1v1h-1ZM14 0h1v1h-1ZM18 8h1v1h-1ZM16 13h1v1h-1ZM16 15h1v1h-1ZM21 3h1v1h-1ZM28 3h1v1h-1ZM24 8h1v1h-1ZM28 9h1v1h-1ZM25 21h1v1h-1ZM25 0h1v1h-1ZM28 8h1v1h-1ZM30 16h1v1h-1ZM28 19h1v1h-1ZM30 24h1v1h-1ZM31 10h1v1h-1ZM32 13h1v1h-1ZM35 20h1v1h-1ZM37 9h1v1h-1ZM38 18h1v1h-1ZM38 30h1v1h-1ZM40 1h1v1h-1ZM42 3h1v1h-1ZM42 5h1v1h-1ZM41 16h1v1h-1ZM40 19h1v1h-1ZM43 29h1v1h-1ZM48 2h1v1h-1ZM48 1h1v1h-1ZM45 11h1v1h-1ZM47 29h1v1h-1ZM51 9h1v1h-1ZM48 13h1v1h-1ZM53 5h1v1h-1ZM53 8h1v1h-1ZM52 23h1v1h-1ZM55 30h1v1h-1ZM52 31h1v1h-1ZM56 3h1v1h-1ZM57 1h1v1h-1ZM57 6h1v1h-1ZM57 23h1v1h-1ZM61 2h1v1h-1ZM62 2h1v1h-1ZM62 6h1v1h-1ZM61 16h1v1h-1ZM63 0h1v1h-1Z\'/%3E%3Cpath opacity=\'0.6\' d=\'M63 2h1v1h-1ZM3 21h1v1h-1ZM1 21h1v1h-1ZM0 27h1v1h-1ZM0 26h1v1h-1ZM2 30h1v1h-1ZM1 29h1v1h-1ZM5 14h1v1h-1ZM6 15h1v1h-1ZM4 17h1v1h-1ZM9 14h1v1h-1ZM10 22h1v1h-1ZM13 12h1v1h-1ZM13 13h1v1h-1ZM16 1h1v1h-1ZM17 6h1v1h-1ZM16 20h1v1h-1ZM15 21h1v1h-1ZM22 12h1v1h-1ZM23 16h1v1h-1ZM22 15h1v1h-1ZM19 18h1v1h-1ZM20 29h1v1h-1ZM24 30h1v1h-1ZM26 2h1v1h-1ZM27 14h1v1h-1ZM26 21h1v1h-1ZM29 12h1v1h-1ZM30 27h1v1h-1ZM34 20h1v1h-1ZM35 24h1v1h-1ZM34 26h1v1h-1ZM37 4h1v1h-1ZM36 12h1v1h-1ZM39 26h1v1h-1ZM36 31h1v1h-1ZM42 19h1v1h-1ZM41 22h1v1h-1ZM47 6h1v1h-1ZM46 15h1v1h-1ZM46 18h1v1h-1ZM44 21h1v1h-1ZM49 8h1v1h-1ZM50 9h1v1h-1ZM50 16h1v1h-1ZM50 15h1v1h-1ZM49 17h1v1h-1ZM49 20h1v1h-1ZM52 24h1v1h-1ZM50 27h1v1h-1ZM48 26h1v1h-1ZM50 0h1v1h-1ZM54 2h1v1h-1ZM53 11h1v1h-1ZM52 11h1v1h-1ZM55 28h1v1h-1ZM55 26h1v1h-1ZM58 13h1v1h-1ZM55 25h1v1h-1ZM59 6h1v1h-1ZM59 17h1v1h-1ZM63 27h1v1h-1Z\'/%3E%3Cpath opacity=\'0.78\' d=\'M63 4h1v1h-1ZM2 17h1v1h-1ZM7 23h1v1h-1ZM5 31h1v1h-1ZM8 9h1v1h-1ZM8 10h1v1h-1ZM9 17h1v1h-1ZM9 28h1v1h-1ZM8 31h1v1h-1ZM15 4h1v1h-1ZM15 6h1v1h-1ZM14 8h1v1h-1ZM11 5h1v1h-1ZM14 24h1v1h-1ZM11 23h1v1h-1ZM11 31h1v1h-1ZM17 2h1v1h-1ZM18 12h1v1h-1ZM17 20h1v1h-1ZM19 22h1v1h-1ZM19 24h1v1h-1ZM17 25h1v1h-1ZM19 0h1v1h-1ZM20 4h1v1h-1ZM20 7h1v1h-1ZM22 27h1v1h-1ZM20 28h1v1h-1ZM23 29h1v1h-1ZM29 2h1v1h-1ZM32 7h1v1h-1ZM27 14h1v1h-1ZM28 19h1v1h-1ZM30 24h1v1h-1ZM31 0h1v1h-1ZM29 29h1v1h-1ZM32 8h1v1h-1ZM35 10h1v1h-1ZM32 10h1v1h-1ZM35 15h1v1h-1ZM35 0h1v1h-1ZM32 0h1v1h-1ZM35 17h1v1h-1ZM37 0h1v1h-1ZM42 11h1v1h-1ZM43 21h1v1h-1ZM48 18h1v1h-1ZM52 11h1v1h-1ZM53 3h1v1h-1ZM52 2h1v1h-1ZM52 12h1v1h-1ZM59 13h1v1h-1ZM61 14h1v1h-1ZM61 17h1v1h-1ZM61 23h1v1h-1Z\'/%3E%3Cpath opacity=\'1\' d=\'M1 10h1v1h-1ZM3 16h1v1h-1ZM1 18h1v1h-1ZM1 24h1v1h-1ZM5 11h1v1h-1ZM5 22h1v1h-1ZM8 29h1v1h-1ZM7 1h1v1h-1ZM8 21h1v1h-1ZM7 28h1v1h-1ZM7 0h1v1h-1ZM14 1h1v1h-1ZM13 10h1v1h-1ZM12 11h1v1h-1ZM12 20h1v1h-1ZM17 5h1v1h-1ZM18 12h1v1h-1ZM16 13h1v1h-1ZM17 26h1v1h-1ZM23 6h1v1h-1ZM20 12h1v1h-1ZM21 11h1v1h-1ZM20 22h1v1h-1ZM27 10h1v1h-1ZM24 14h1v1h-1ZM26 20h1v1h-1ZM24 21h1v1h-1ZM26 28h1v1h-1ZM29 15h1v1h-1ZM29 28h1v1h-1ZM32 1h1v1h-1ZM36 23h1v1h-1ZM38 3h1v1h-1ZM38 5h1v1h-1ZM38 15h1v1h-1ZM37 16h1v1h-1ZM38 24h1v1h-1ZM37 22h1v1h-1ZM37 27h1v1h-1ZM35 25h1v1h-1ZM42 6h1v1h-1ZM39 14h1v1h-1ZM41 13h1v1h-1ZM39 28h1v1h-1ZM46 6h1v1h-1ZM44 13h1v1h-1ZM46 21h1v1h-1ZM45 28h1v1h-1ZM47 26h1v1h-1ZM51 2h1v1h-1ZM48 7h1v1h-1ZM50 29h1v1h-1ZM53 16h1v1h-1ZM55 18h1v1h-1ZM52 19h1v1h-1ZM54 24h1v1h-1ZM60 4h1v1h-1ZM58 8h1v1h-1ZM60 10h1v1h-1ZM58 18h1v1h-1ZM57 0h1v1h-1ZM61 9h1v1h-1ZM59 10h1v1h-1ZM63 26h1v1h-1Z\'/%3E%3C/svg%3E")';

/** Breakpoint widths (in whole CSS pixels, multiples of CELL) for the typing-field cell ramp, matching the round-3
 *  "Fine grain" drawing. Every SVG keeps exact 4 × 4 CSS-pixel cells so 1× and 2× displays land on whole device pixels. */
export const FIELD_CELL_WIDTHS = [16, 20, 24, 28, 32, 40, 48, 56, 64, 76, 88, 104, 120, 140, 164, 188, 216] as const;

const FIELD_TONE: readonly (readonly number[])[] = [
  [0.98, 0, 0.58, 0],
  [0, 0.4, 0, 0.72],
  [0.66, 0, 1.0, 0],
  [0, 0.77, 0, 0.4],
];
const FIELD_ROW_ENVELOPE = [0.12, 0.67, 1, 1, 0.73, 0.11] as const;

export function quantizeFieldWidth(freeWidth: number): number {
  let chosen: number = FIELD_CELL_WIDTHS[0];
  for (const w of FIELD_CELL_WIDTHS) {
    if (w <= freeWidth) chosen = w;
    else break;
  }
  return chosen;
}

const fieldImages = new Map<string, string>();
/** Deterministic alpha-only SVG mask for a typing field's far-end 4 × 4 cell raster (`paper` tiles vertically for
 *  multiline prompts and notes; single-line fields keep a feathered 24 px vertical envelope). */
export function fieldCellsImage(freeWidth: number, paper = false): string {
  const width = quantizeFieldWidth(freeWidth);
  const key = (paper ? 'p' : 'r') + width;
  let image = fieldImages.get(key);
  if (!image) {
    const cols = width / CELL;
    const rows = paper ? 8 : 6;
    const height = rows * CELL;
    const byOpacity = new Map<number, string>();
    for (let y = 0; y < rows; y++) {
      const env = paper ? 1 : FIELD_ROW_ENVELOPE[y]!;
      const rowTone = FIELD_TONE[y & 3]!;
      for (let x = 0; x < cols; x++) {
        const d = cols - 1 - x;
        if (((d + y) & 1) !== 0) continue;
        let val: number;
        if (d === 0 && width >= 40) {
          val = (y & 3) === 0 ? 0.56 : 0.5;
        } else {
          const u = Math.max(0, Math.min(1, (x * CELL + 2) / width));
          const ramp = width < 40 && d === 0 ? 0.84 : u * u * (3 - 2 * u);
          val = rowTone[d & 3]! * ramp;
        }
        const op = Math.round(val * env * 50) / 50;
        if (op <= 0) continue;
        const path = `M${x * CELL} ${y * CELL}h${CELL}v${CELL}h${-CELL}Z`;
        byOpacity.set(op, (byOpacity.get(op) ?? '') + path);
      }
    }
    const paths = [...byOpacity.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([op, d]) => `<path opacity='${op}' d='${d}'/>`)
      .join('');
    const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${width}' height='${height}' shape-rendering='crispEdges'>${paths}</svg>`;
    image = `url("data:image/svg+xml,${svg.replace(/</g, '%3C').replace(/>/g, '%3E').replace(/#/g, '%23')}")`;
    fieldImages.set(key, image);
  }
  return image;
}
