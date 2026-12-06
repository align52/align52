// “Package 30. Prism, the picked hand”, point 6. Light that celebrates: a short burst of sparks when something is
// kept, when a part reaches Built, where a challenge hits, and along the way of an agent's light. The canvas exists
// only while sparks fly, and with motion reduced no spark starts.
import { duration, motionAllowed, token } from '../motion/timing.ts';

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  g: number;
  left: number;
  life: number;
  colour: string;
  size: number;
}
export interface Burst {
  n?: number;
  speed?: number;
  dir?: number;
  arc?: number;
  g?: number;
  life?: number;
  size?: number;
  colour?: string;
}
let canvas: HTMLCanvasElement | undefined,
  pen: CanvasRenderingContext2D | null = null,
  all: Spark[] = [],
  frame = 0,
  timer = 0,
  expires = 0,
  last = 0,
  ratio = 1;
const size = () => {
  if (!canvas) return;
  ratio = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(innerWidth * ratio);
  canvas.height = Math.round(innerHeight * ratio);
};
// A suspended window can stop receiving frames mid-burst. Release the canvas
// at the last spark's deadline even if the compositor never requests a frame.
function finish() {
  cancelAnimationFrame(frame);
  clearTimeout(timer);
  removeEventListener('resize', size);
  canvas?.remove();
  canvas = undefined;
  pen = null;
  expires = 0;
  all = [];
}
function tick(now: number) {
  if (!canvas || !pen) return;
  const dt = Math.min(0.034, Math.max(0.001, (now - last) / 1000));
  last = now;
  pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  pen.clearRect(0, 0, innerWidth, innerHeight);
  pen.globalCompositeOperation = 'lighter';
  pen.lineCap = 'round';
  all = all.filter((p) => (p.left -= dt) > 0);
  const drag = Math.pow(0.03, dt);
  for (const p of all) {
    p.vx *= drag;
    p.vy = p.vy * drag + p.g * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    pen.globalAlpha = Math.min(1, (p.left / p.life) * 1.8);
    pen.strokeStyle = p.colour;
    pen.lineWidth = p.size;
    pen.beginPath();
    pen.moveTo(p.x, p.y);
    pen.lineTo(p.x - p.vx * 0.05, p.y - p.vy * 0.05);
    pen.stroke();
  }
  if (all.length) frame = requestAnimationFrame(tick);
  else finish();
}
/** Sparks from a point of the window. */
export function sparks(x: number, y: number, o: Burst = {}) {
  if (!motionAllowed()) return;
  if (!canvas) {
    canvas = document.createElement('canvas');
    pen = canvas.getContext('2d');
    if (!pen) return void (canvas = undefined);
    canvas.className = 'prism-sparks';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.appendChild(canvas);
    addEventListener('resize', size);
    size();
    last = performance.now();
    frame = requestAnimationFrame(tick);
  }
  // Token colours that are plain values: the two mixed tool colours are left to the drawings.
  const colours = ['--lit-white', '--patina', '--bloom-ice', '--bloom-steel', '--bloom-mauve', '--lit-ice', '--lit-mauve'].map(token);
  const life = (o.life ?? duration('--t-cheer')) / 1000,
    arc = o.arc ?? Math.PI * 2;
  const end = performance.now() + life * 1000;
  if (end > expires) {
    expires = end;
    clearTimeout(timer);
    timer = window.setTimeout(finish, life * 1000);
  }
  for (let i = 0; i < (o.n ?? 18); i++) {
    const a = (o.dir ?? 0) + (Math.random() - 0.5) * arc,
      v = (o.speed ?? 260) * (0.35 + Math.random() * 0.65);
    all.push({
      x,
      y,
      vx: Math.cos(a) * v,
      vy: Math.sin(a) * v,
      g: o.g ?? 170,
      left: life * (0.55 + Math.random() * 0.45),
      life,
      colour: o.colour ?? colours[i % colours.length]!,
      size: o.size ?? 1.5,
    });
  }
}
/** Sparks from the middle of an element. */
export function sparksAt(el: Element, o?: Burst) {
  const b = el.getBoundingClientRect();
  if (b.width || b.height) sparks(b.left + b.width / 2, b.top + b.height / 2, o);
}
