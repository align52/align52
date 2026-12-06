// A thread between two tiles, as geometry: a calm strand in the language of the site's weave. A thread that says
// “builds on” is a few fine fibres that leave the newer page side by side and gather into one point at the page they
// build on; a draft's link is the same course drawn as a dashed line. Nothing here moves.
import { CELL } from './dither.ts';

export interface Box { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }
/** A course: a cubic curve from `a` to `b` with its two handles. */
export interface Course { a: Point; c1: Point; c2: Point; b: Point }

/** Where a thread leaves one box and lands on another: the facing sides' middles, with handles that leave each side
 *  squarely, so two tiles side by side are joined by a level line and two above each other by an upright one. */
export function course(from: Box, to: Box): Course {
  const fx = from.x + from.w / 2, fy = from.y + from.h / 2, tx = to.x + to.w / 2, ty = to.y + to.h / 2;
  const gapX = Math.max(to.x - (from.x + from.w), from.x - (to.x + to.w));
  const gapY = Math.max(to.y - (from.y + from.h), from.y - (to.y + to.h));
  if (gapX >= gapY) {
    const right = tx > fx, a = { x: right ? from.x + from.w : from.x, y: fy }, b = { x: right ? to.x : to.x + to.w, y: ty };
    const reach = Math.max(24, Math.abs(b.x - a.x) / 2) * (right ? 1 : -1);
    return { a, c1: { x: a.x + reach, y: a.y }, c2: { x: b.x - reach, y: b.y }, b };
  }
  const down = ty > fy, a = { x: fx, y: down ? from.y + from.h : from.y }, b = { x: tx, y: down ? to.y : to.y + to.h };
  const reach = Math.max(24, Math.abs(b.y - a.y) / 2) * (down ? 1 : -1);
  return { a, c1: { x: a.x, y: a.y + reach }, c2: { x: b.x, y: b.y - reach }, b };
}

type Sample = Point & { nx: number; ny: number };
interface RoutedCourse { b: Point; length: number; sample: (t: number) => Sample; turns: number[] }
type ThreadCourse = Course | RoutedCourse;

const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const toward = (from: Point, to: Point, amount: number) => {
  const scale = amount / distance(from, to);
  return { x: from.x + (to.x - from.x) * scale, y: from.y + (to.y - from.y) * scale };
};

/** Walk the router's straight corridors with tangent quarter circles at each turn.
 * Distances are measured along the entire strand so the fibres gather only once. */
export function routedCourse(route: Point[], land: number): RoutedCourse | undefined {
  const points = route.filter((p, i) => !i || distance(p, route[i - 1]!) > 0);
  if (points.length < 2) return;
  const edge = points.at(-1)!, before = points.at(-2)!;
  const b = toward(edge, before, Math.min(land, distance(edge, before) / 2));
  points[points.length - 1] = b;
  const spans: { start: number; end: number; sample: (u: number) => Sample }[] = [];
  const turns: number[] = [];
  let length = 0, cursor = points[0]!;
  function span(size: number, sample: (u: number) => Sample) {
    spans.push({ start: length, end: length + size, sample });
    length += size;
  }
  function line(a: Point, z: Point) {
    const size = distance(a, z);
    if (!size) return;
    const dx = z.x - a.x, dy = z.y - a.y;
    span(size, u => ({ x: a.x + dx * u, y: a.y + dy * u, nx: -dy / size, ny: dx / size }));
  }
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i - 1]!, corner = points[i]!, next = points[i + 1]!;
    const radius = Math.min(2 * CELL, distance(a, corner) / 2, distance(corner, next) / 2);
    const enter = toward(corner, a, radius), exit = toward(corner, next, radius);
    line(cursor, enter);
    const center = { x: enter.x + exit.x - corner.x, y: enter.y + exit.y - corner.y };
    const angle = Math.atan2(enter.y - center.y, enter.x - center.x);
    const sign = Math.sign((corner.x - a.x) * (next.y - corner.y) - (corner.y - a.y) * (next.x - corner.x));
    const arc = radius * Math.PI / 2;
    for (let step = 0; step <= 8; step++) turns.push(length + arc * step / 8);
    span(arc, u => {
      const theta = angle + sign * Math.PI / 2 * u, x = Math.cos(theta), y = Math.sin(theta);
      return { x: center.x + radius * x, y: center.y + radius * y, nx: -sign * x, ny: -sign * y };
    });
    cursor = exit;
  }
  line(cursor, b);
  return { b, length, turns: turns.map(d => d / length), sample(t) {
    const d = t * length, span = spans.find(s => s.end >= d) ?? spans.at(-1)!;
    return span.sample((d - span.start) / (span.end - span.start));
  } };
}

/** The point of a course at `t` and the unit normal there. */
export function at(c: ThreadCourse, t: number) {
  if ('sample' in c) return c.sample(t);
  const { a, c1, c2, b } = c;
  const u = 1 - t;
  const x = u * u * u * a.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * b.x;
  const y = u * u * u * a.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * b.y;
  let dx = 3 * u * u * (c1.x - a.x) + 6 * u * t * (c2.x - c1.x) + 3 * t * t * (b.x - c2.x);
  let dy = 3 * u * u * (c1.y - a.y) + 6 * u * t * (c2.y - c1.y) + 3 * t * t * (b.y - c2.y);
  const length = Math.hypot(dx, dy) || 1;
  dx /= length; dy /= length;
  return { x, y, nx: -dy, ny: dx };
}

/** The fibres of a strand: where each stands across the strand at its start (in pixels from the middle), how far it
 *  swings as it goes, and how bright it is. The middle fibre is the brightest; the outer ones are fainter. */
export const FIBRES = [
  { start: -5, swing: 2.6, light: 0.34 },
  { start: -2.5, swing: -1.6, light: 0.62 },
  { start: 0, swing: 0.7, light: 1 },
  { start: 2.5, swing: 1.9, light: 0.55 },
  { start: 5, swing: -2.4, light: 0.3 },
] as const;

const round = (n: number) => Math.round(n * 100) / 100;
/** One fibre of a “builds on” strand as a path: side by side at the start, crossing its neighbours once on the way,
 *  and gathered into the course's end. */
export function fibrePath(c: ThreadCourse, fibre: { start: number; swing: number }, steps = 28) {
  let d = '';
  const times = Array.from({length: steps + 1}, (_, i) => i / steps);
  if ('turns' in c) times.push(...c.turns);
  for (const t of new Set(times.sort((a, b) => a - b))) {
    const p = at(c, t);
    const gather = (1 - t) * (1 - t) * (1 + 2 * t);          // 1 at the start, 0 at the end, level at both
    const across = fibre.start * gather + fibre.swing * Math.sin(Math.PI * t) * Math.sin(Math.PI * t);
    d += (d ? 'L' : 'M') + round(p.x + p.nx * across) + ' ' + round(p.y + p.ny * across);
  }
  return d;
}
