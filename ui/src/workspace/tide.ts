import { threshold } from '../kit/dither.ts';

// Two samples of a swell share the same cell thresholds. The first is the resting surface.
export const waves = [
  { crest: (t: number) => 57 + 14 * Math.sin(6*t - 1.6) + 7 * Math.sin(12*t - 1.3) },
  { crest: (t: number) => 67 + 18 * Math.sin(6*t - 2.9) + 7 * Math.sin(11*t + 1.1) },
  { crest: (t: number) => 79 + 10 * Math.sin(7*t - .5) + 4 * Math.sin(11*t - .6) },
];
export const phases = [0, 1];

// One pixel per four-pixel cell. The opaque cut starts at floor(crest), so
// the last spray cell may already have the background under it. The five
// palette entries include both cases and leave clear sky transparent.
export function tidePixels(pixels: Uint32Array, cols: number, rows: number, layer: number, phase: number, palette: Uint32Array) {
  const span = Math.max(208, cols);
  const { crest } = waves[layer]!;
  for (let x = 0; x < cols; x++) {
    const t = .5 + (x + .5 - cols/2) / span;
    const swell = Math.sin((layer === 1 ? -9 : 8) * t - phase * Math.PI / 2 + layer);
    const y0 = rows * (crest(t) + 2.1 * swell - 24) / 85;
    const cut = Math.floor(y0);
    for (let y = 0; y < rows; y++) {
      const depth = (y - y0) * 85 / rows;
      const density = depth < 0 ? .44 * Math.exp(depth / 4)
        : .88 * Math.exp(-depth / 10) + .11 * Math.exp(-depth / 32);
      const base = y < cut ? 0 : 1;
      const index = density <= threshold(x,y,.16) ? base : depth < 0 ? base + 2 : 4;
      pixels[y * cols + x] = palette[index]!;
    }
  }
}
