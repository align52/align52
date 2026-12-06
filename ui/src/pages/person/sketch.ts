// Sketch model, curve smoothing and self-contained SVG serialization.
// Coordinate space matches the existing draw pad (640 x 400 in workspace/scratch-canvas.tsx and workspace/draw.tsx).
// Arrowheads are serialized as explicit <path> wings (matching workspace/shapes.tsx) rather than <marker>, so they
// survive the closed frame's presentational allowlist in ui/src/pages/display.ts without changes.
import type { ShapeKind } from '../../workspace/drawing-types.ts';

export const SKETCH_WIDTH = 640;
export const SKETCH_HEIGHT = 400;
export const INK_NAMES = ['violet', 'green', 'pink', 'blue'] as const;


export interface SketchStroke {
  color: number;
  points: [number, number][];
  weight?: number;
}

export interface SketchShape {
  kind: ShapeKind;
  color: number;
  weight?: number;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

export interface SketchLabel {
  color: number;
  x: number;
  y: number;
  text: string;
}

export interface SketchSnapshot {
  strokes: SketchStroke[];
  shapes: SketchShape[];
  labels: SketchLabel[];
}

export interface SketchDraft extends SketchSnapshot {
  colors: string[];
  names: string[];
}

export interface SketchSwatch {
  value: string;
  name: string;
}

export const blankSketch = (): SketchDraft => ({
  strokes: [],
  shapes: [],
  labels: [],
  colors: [],
  names: [],
});

export function sketchHasContent(draft: SketchSnapshot): boolean {
  return (
    draft.strokes.some((s) => s.points.length > 0) ||
    draft.shapes.length > 0 ||
    draft.labels.some((l) => l.text.trim().length > 0)
  );
}

/** First words inside a sketch, used to build its default readable page name (top-to-bottom, left-to-right). */
export function sketchFirstWords(draft: SketchDraft): string {
  const entries: { y: number; x: number; text: string }[] = [];
  for (const l of draft.labels) {
    const text = l.text.trim();
    if (text) entries.push({ x: l.x, y: l.y, text });
  }
  for (const s of draft.shapes) {
    const text = s.text.trim();
    if (!text) continue;
    const x = Math.min(s.x, s.x + s.w);
    const y = Math.min(s.y, s.y + s.h);
    entries.push({ x, y, text });
  }
  entries.sort((a, b) => (a.y - b.y || a.x - b.x));
  if (entries.length) return entries[0]!.text;
  const named = draft.names.find((n) => n.trim().length > 0);
  return named?.trim() ?? '';
}

/** Convert a stroke's points into one smooth quadratic curve (matches workspace/scratch-canvas.tsx::line). */
export function strokePath(s: SketchStroke): string {
  const p = s.points;
  const n = p.length;
  if (!n) return '';
  const at = (i: number) => `${p[i]![0]} ${p[i]![1]}`;
  if (n === 1) return `M${at(0)}l0.1 0`;
  if (n === 2) return `M${at(0)}L${at(1)}`;
  let d = `M${at(0)}`;
  for (let i = 1; i < n - 1; i++) {
    d += `Q${at(i)} ${(p[i]![0] + p[i + 1]![0]) / 2} ${(p[i]![1] + p[i + 1]![1]) / 2}`;
  }
  return `${d}L${at(n - 1)}`;
}

/** Default token references for live canvas display. */
export function tokenPalette(extra: readonly string[]): string[] {
  return [...INK_NAMES.map((name) => `var(--sketch-${name})`), ...extra];
}

/** Resolve `--sketch-*` CSS custom properties to concrete values so exported SVGs work inside isolated frames. */
export function resolvePalette(
  extra: readonly string[],
  readVar?: (name: string) => string,
): string[] {
  const read =
    readVar ??
    ((name: string) =>
      typeof document !== 'undefined'
        ? getComputedStyle(document.documentElement).getPropertyValue(name).trim()
        : '');
  const base = INK_NAMES.map((name) => read(`--sketch-${name}`) || `var(--sketch-${name})`);
  return [...base, ...extra];
}

export function swatchesOf(palette: readonly string[]): SketchSwatch[] {
  return palette.map((value, i) => ({
    value,
    name: i < INK_NAMES.length ? INK_NAMES[i]![0]!.toUpperCase() + INK_NAMES[i]!.slice(1) : value,
  }));
}

const escapeXml = (s: string) =>
  s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

const lineWeight = (weight = 2) => (weight === 1 ? 1.5 : weight === 3 ? 4.5 : 2.5);

function arrowWings(sx: number, sy: number, ex: number, ey: number, sw: number): string {
  const angle = Math.atan2(ey - sy, ex - sx);
  const head = 8 + sw * 2;
  const wing = (side: number) =>
    `${(ex - head * Math.cos(angle + side * 0.45)).toFixed(1)} ${(ey - head * Math.sin(angle + side * 0.45)).toFixed(1)}`;
  return `M${wing(1)} L${ex} ${ey} L${wing(-1)}`;
}

/** Serialize a sketch to clean, standalone SVG markup safe for the closed still frame and readable by agents. */
export function sketchToSvg(
  draft: SketchDraft,
  opts: { title?: string; palette?: readonly string[]; textColor?: string; background?: string } = {},
): string {
  const palette = opts.palette ?? resolvePalette(draft.colors);
  const textColor = opts.textColor;
  const colourName = (i: number) => INK_NAMES[i] ?? palette[i] ?? 'ink';
  const used = palette
    .map((_, i) => i)
    .filter(
      (i) =>
        draft.strokes.some((s) => s.color === i && s.points.length > 0) ||
        draft.shapes.some((s) => s.color === i) ||
        draft.labels.some((l) => l.color === i && l.text.trim().length > 0),
    );
  const groups = used.map((i) => {
    const stroke = escapeXml(palette[i] ?? 'currentColor');
    const groupTitle = escapeXml(draft.names[i]?.trim() || `Unnamed ${colourName(i)} colour`);
    const paths = draft.strokes
      .filter((s) => s.color === i && s.points.length > 0)
      .map((s) => {
        const w = s.weight ? ` stroke-width="${lineWeight(s.weight) + 0.5}"` : '';
        return `<path d="${strokePath(s)}"${w}/>`;
      })
      .join('');
    const shapes = draft.shapes
      .filter((s) => s.color === i)
      .map((s) => {
        const rx = Math.min(s.x, s.x + s.w);
        const ry = Math.min(s.y, s.y + s.h);
        const rw = Math.abs(s.w);
        const rh = Math.abs(s.h);
        const sw = lineWeight(s.weight);
        const words = s.text.trim() ? escapeXml(s.text.trim()) : '';
        let outline = '';
        if (s.kind === 'box') {
          outline = `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="6"/>`;
        } else if (s.kind === 'ellipse') {
          outline = `<ellipse cx="${rx + rw / 2}" cy="${ry + rh / 2}" rx="${rw / 2}" ry="${rh / 2}"/>`;
        } else if (s.kind === 'diamond') {
          const pts = `${rx + rw / 2},${ry} ${rx + rw},${ry + rh / 2} ${rx + rw / 2},${ry + rh} ${rx},${ry + rh / 2}`;
          outline = `<polygon points="${pts}"/>`;
        } else if (s.kind === 'line' || s.kind === 'arrow') {
          const ex = s.x + s.w;
          const ey = s.y + s.h;
          outline = `<line x1="${s.x}" y1="${s.y}" x2="${ex}" y2="${ey}"/>`;
          if (s.kind === 'arrow') {
            outline += `<path d="${arrowWings(s.x, s.y, ex, ey, sw)}"/>`;
          }
        }
        const labelFill = s.kind === 'text' ? stroke : escapeXml(textColor || palette[i] || 'currentColor');
        const label = words
          ? `<text x="${s.kind === 'text' ? rx : rx + rw / 2}" y="${ry + rh / 2}" stroke="none" fill="${labelFill}" text-anchor="${s.kind === 'text' ? 'start' : 'middle'}" style="dominant-baseline:middle" font-family="system-ui,sans-serif" font-size="16">${words}</text>`
          : '';
        const heading = `${s.kind}${words ? ' ' + words : ''}`;
        return `<g stroke-width="${sw}"><title>${heading}</title>${outline}${label}</g>`;
      })
      .join('');
    const labels = draft.labels
      .filter((l) => l.color === i && l.text.trim().length > 0)
      .map(
        (l) =>
          `<text x="${l.x}" y="${l.y}" stroke="none" fill="${stroke}" font-family="system-ui,sans-serif" font-size="20">${escapeXml(l.text.trim())}</text>`,
      )
      .join('');
    return `<g stroke="${stroke}"><title>${groupTitle}</title>${paths}${shapes}${labels}</g>`;
  });
  const title = opts.title?.trim() ? `<title>${escapeXml(opts.title.trim())}</title>` : '';
  const ground = opts.background ? `<rect width="${SKETCH_WIDTH}" height="${SKETCH_HEIGHT}" fill="${escapeXml(opts.background)}" />` : '';
  return `<svg class="align52-sketch" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SKETCH_WIDTH} ${SKETCH_HEIGHT}" fill="none" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">${title}${ground}${groups.join('')}</svg>`;
}
