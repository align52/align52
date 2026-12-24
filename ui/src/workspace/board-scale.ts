/** Keep the camera's full range, including very large boards. Extend the existing logarithmic
 * scale (10% at 0, 500% at 1000) to the left so each keyboard step keeps its ratio. */
export const ZOOM = { min: 1e-7, max: 5 };
const origin = .1;
const logStep = Math.log(ZOOM.max / origin) / 1000;
export const toBar = (z: number) => Math.round(Math.log(z / origin) / logStep);
export const BAR = { min: toBar(ZOOM.min), max: toBar(ZOOM.max) };
export const fromBar = (v: number) => v === BAR.min ? ZOOM.min : v === BAR.max ? ZOOM.max : origin * Math.exp(v * logStep);
export const barStop = (v: number) => 100 * (v - BAR.min) / (BAR.max - BAR.min) + '%';
export const percent = (z: number) => z < .01 ? '<1%' : Math.round(z * 100) + '%';

/** Each octave starts with the previous one's complete lattice. Keep the four dots in
 * one repeating square, so the three new ones remain halfway between the old ones. */
export function gridAt(z: number) {
  const octave = Math.floor(Math.log2(z));
  const scale = z / 2 ** octave;
  return { pitch: 24 * scale, blend: scale - 1 };
}
