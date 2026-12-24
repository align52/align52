// The water under the effort's key while it slides: the app's raster, sparse at the first level and dense at the
// strongest, in the agent's colour as far as the key has come. The key rides it like a hull: it follows the hand with a
// detent at every level and leaves a low wave (a one-dimensional wave equation, one value per column of cells). Alive
// only while it is touched. Without motion only the still picture is drawn.
import { grain, weave } from '../kit/dither.ts';
import { motionAllowed } from '../motion/timing.ts';

const CELL = 2, SPEED = 190, STEP = 1 / 240, REST = 1400;
/** The canvas has one size for every track, so it never makes the page lay out again: 320 px is more than the widest. */
export const COLS = 160, ROWS = 14;

export class Stream {
  private canvas: HTMLCanvasElement; private track: HTMLElement; private rider: HTMLElement;
  private g: CanvasRenderingContext2D; private image: ImageData; private sized: ResizeObserver;
  private at = 0; private count = 2; private agent = ''; private width = 0; private key = 0; private cols = 0;
  private x = 0; private v = 0; private held?: number; private over = -Infinity; private flow = 0; private phase = 0;
  private lift = new Float32Array(0); private rate = new Float32Array(0);
  private tint = ''; private ink = [255, 255, 255]; private quiet = [175, 176, 184];
  private frame = 0; private last = 0;
  constructor(canvas: HTMLCanvasElement, track: HTMLElement, rider: HTMLElement) {
    this.canvas = canvas; this.track = track; this.rider = rider;
    this.g = canvas.getContext('2d')!;
    this.image = this.g.createImageData(COLS, ROWS);
    // Sizes come with the observer's own report. Asking for them would lay out a page that is still being put together.
    this.sized = new ResizeObserver(all => {
      for (const {target, borderBoxSize} of all) this[target === track ? 'width' : 'key'] = borderBoxSize[0]!.inlineSize;
      if (this.width && this.key) this.fit();
    });
    this.sized.observe(track, {box:'border-box'});
    this.sized.observe(rider, {box:'border-box'});
  }
  end() { this.sized.disconnect(); cancelAnimationFrame(this.frame); }
  /** One level's way along the track. */
  get step() { return (this.width - this.key) / Math.max(1, this.count - 1); }
  private get goal() { return this.at * this.step; }

  private fit() {
    const cols = Math.min(COLS, Math.ceil(this.width / CELL));
    if (cols !== this.cols) { this.cols = cols; this.lift = new Float32Array(cols); this.rate = new Float32Array(cols); }
    if (this.held === undefined && !this.frame) { this.x = this.goal; this.v = 0; }
    this.place(); this.draw();
  }
  /** Where the key belongs now. It goes there by itself unless a hand holds it. */
  rest(at: number, count: number, agent: string) {
    const same = count === this.count && agent === this.agent, moved = at !== this.at;
    this.at = at; this.count = count; this.agent = agent;
    if (!this.width) return;
    if (!same || !motionAllowed()) { this.x = this.goal; this.v = 0; }
    this.place();
    // Before the next picture, together with what the page changed.
    if (same && moved && motionAllowed()) this.run();
    else if (!this.frame) requestAnimationFrame(() => { if (!this.frame) this.draw(); });
  }
  /** The pointer has the key by `x` on the track. It gives way between two levels and sits in each. */
  hold(x: number) {
    const s = this.step, inside = Math.max(0, Math.min((this.count - 1) * s, x));
    const k = Math.round(inside / s), r = (inside - k * s) / (s / 2);
    this.held = k * s + s / 2 * (r * r * r * .6 + r * .4) + Math.tanh((x - inside) / 24) * 4;
    if (motionAllowed()) this.run();
  }
  drop() { this.held = undefined; this.run(); }
  /** The pointer moves over the water, or left it. A pointer that only lies there, while the person types, lets it calm. */
  hover(over: boolean) { this.over = over ? performance.now() : -Infinity; if (over) this.run(); }

  private place() {
    const slip = this.x - this.goal;
    this.rider.style.transform = Math.abs(slip) < .05 ? '' : 'translateX(' + slip.toFixed(2) + 'px)';
    this.track.toggleAttribute('data-moving', Math.abs(slip) > 1);
  }
  private run() {
    if (this.frame || !this.width) return;
    if (!motionAllowed()) { this.x = this.goal; this.place(); this.draw(); return; }
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }
  private tick = (now: number) => {
    let dt = Math.min(1 / 30, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    const {lift, rate, cols} = this, pull = now - this.over < REST || this.held !== undefined;
    this.flow += (Number(pull) - this.flow) * Math.min(1, dt * (pull ? 9 : 3));
    this.phase += dt * this.flow * (9 + 30 * this.at / Math.max(1, this.count - 1));
    while (dt > 0) {
      const h = Math.min(STEP, dt), before = this.x;
      dt -= h;
      if (this.held !== undefined) { this.x += (this.held - this.x) * Math.min(1, h * 60); this.v = (this.x - before) / h; }
      else { this.v += ((this.goal - this.x) * 520 - this.v * 41) * h; this.x += this.v * h; }
      // The hull heaps the water before it and draws it down behind.
      const ahead = this.v > 0 ? this.key : 0, push = Math.min(700, Math.abs(this.v)) * h * .6;
      for (const [edge, force] of [[this.x + ahead, 1], [this.x + this.key - ahead, -.55]] as const) {
        const at = edge / CELL;
        for (let i = Math.max(0, Math.floor(at) - 4); i < Math.min(cols, at + 5); i++) rate[i]! += force * push * Math.exp(-((i - at) ** 2) / 6);
      }
      for (let i = 0; i < cols; i++)
        rate[i]! += ((SPEED / CELL) ** 2 * (lift[i ? i - 1 : 0]! - 2 * lift[i]! + lift[Math.min(cols - 1, i + 1)]!) - 60 * lift[i]! - 5.2 * rate[i]!) * h;
      for (let i = 0; i < cols; i++) lift[i] = Math.max(-.9, Math.min(1.1, lift[i]! + rate[i]! * h));
    }
    const still = this.held === undefined && Math.abs(this.x - this.goal) < .1 && Math.abs(this.v) < 3;
    if (still) { this.x = this.goal; this.v = 0; }
    this.place();
    const over = still && !pull && this.flow < .02 && lift.every(v => Math.abs(v) < .012);
    if (over) { lift.fill(0); rate.fill(0); this.flow = 0; }
    this.draw();
    this.frame = over ? 0 : requestAnimationFrame(this.tick);
  };
  private draw() {
    if (!this.canvas.isConnected) return;
    const tint = this.agent + document.documentElement.dataset.theme;
    if (tint !== this.tint) {
      const style = getComputedStyle(this.canvas), rgb = (s: string) => s.match(/[\d.]+/g)!.slice(0, 3).map(v => Number(v) * (s.startsWith('color') ? 255 : 1));
      this.tint = tint; this.ink = rgb(style.color); this.quiet = rgb(style.outlineColor);
    }
    const {image, cols, lift, ink, quiet, key, count, at} = this, out = image.data, s = this.step;
    const left = this.x, right = left + key, power = at / Math.max(1, count - 1);
    // Quieter until a hand is on it.
    const calm = .8 + .2 * this.flow;
    // The cells' own edges stay open: one column of ground between two of them.
    const edges = new Set<number>();
    for (let k = 1; k < count; k++) edges.add(Math.round((k <= at ? k * s - 1 : key + (k - 1) * s + 1) / CELL - .5));
    out.fill(0);
    for (let i = 0; i < cols; i++) {
      const px = (i + .5) * CELL, far = px / this.width, lit = px < left + key / 2, wave = lift[i]!;
      if (edges.has(i) || px > left && px < right) continue;
      // The key's light falls on the water beside it, the more the stronger the level.
      const near = Math.exp(-Math.max(0, lit ? left - px : px - right) / 15) * power;
      const base = .1 + .6 * far ** 1.15 + (lit ? .1 : 0) + near * .14;
      const crest = Math.max(0, Math.min(1, wave)), warm = lit ? 1 : Math.min(1, near * 1.5), white = crest * .62 + near * .12;
      const alpha = ((lit ? .36 + .48 * far : .13 + .1 * far) + near * .22) * calm + crest * (lit ? .4 : .5);
      for (let y = 0; y < ROWS; y++) {
        const drift = Math.sin(i * .21 - this.phase * .9 + y * .55) * .5 + Math.sin(i * .083 - this.phase * .47 - y * .9) * .5;
        // However high the wave, the raster keeps its holes.
        if (Math.min(.9, base + wave * .5 + drift * .13) <= weave(i, y) * .86 + grain(i, y) * .14) continue;
        const o = (y * COLS + i) * 4;
        for (let c = 0; c < 3; c++) { const tone = quiet[c]! + (ink[c]! - quiet[c]!) * warm; out[o + c] = tone + (247 - tone) * white; }
        out[o + 3] = 255 * Math.min(1, alpha);
      }
    }
    this.g.putImageData(image, 0, 0);
  }
}
