// The board pen and the sketch editor share these tools and shape geometry.
import type { ShapeKind } from './drawing-types.ts';

export type PenTool = 'free' | ShapeKind;
/** The drawing bar's shape keys, in order, each with its name and its shortcut. */
export const penTools: { tool: PenTool; name: string; key: string }[] = [
  { tool: 'free', name: 'Free line', key: 'P' },
  { tool: 'line', name: 'Straight line', key: 'L' },
  { tool: 'arrow', name: 'Arrow', key: 'A' },
  { tool: 'box', name: 'Box', key: 'B' },
  { tool: 'ellipse', name: 'Ellipse', key: 'E' },
  { tool: 'diamond', name: 'Diamond', key: 'D' },
  { tool: 'text', name: 'Text', key: 'T' },
];
/** The shape a key picks, when no modifier is held: the same keys on the board and in the Draw pane. */
export function penShortcut(e: KeyboardEvent): PenTool | undefined {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.repeat || e.isComposing) return;
  return penTools.find((t) => t.key === e.key.toUpperCase())?.tool;
}
export const shapeColor = (color: string) => color.startsWith('#') ? color : 'var(--sketch-' + color + ')';
/** Three line weights, thin to bold: the width of a stroke in the canvas's own units. */
export const weights = [1, 2, 3] as const;
export const strokeWidth = (weight = 2) => (weight === 1 ? 1.5 : weight === 3 ? 4.5 : 2.5);
export const isLine = (kind: ShapeKind) => kind === 'line' || kind === 'arrow';
export const holdsWords = (kind: ShapeKind) => kind === 'box' || kind === 'ellipse' || kind === 'diamond';

export type Geometry = { x: number; y: number; w: number; h: number };
/** The box a shape covers: for a line or an arrow its start may lie on any corner. */
export const bounds = ({ x, y, w, h }: Geometry) => ({ x: Math.min(x, x + w), y: Math.min(y, y + h), w: Math.abs(w), h: Math.abs(h) });

/** A drag from `a` to `b` as a shape: Shift keeps a line straight (45° steps) and a box, an ellipse or a diamond
 *  square. A box kind always has its corner top left and a positive size. */
export function dragShape(kind: ShapeKind, a: { x: number; y: number }, b: { x: number; y: number }, shift: boolean): Geometry {
  let w = b.x - a.x,
    h = b.y - a.y;
  if (isLine(kind)) {
    if (shift) {
      const len = Math.hypot(w, h),
        angle = Math.round(Math.atan2(h, w) / (Math.PI / 4)) * (Math.PI / 4);
      w = Math.round(Math.cos(angle) * len);
      h = Math.round(Math.sin(angle) * len);
    }
    return { x: Math.round(a.x), y: Math.round(a.y), w: Math.round(w), h: Math.round(h) };
  }
  if (shift) {
    const side = Math.max(Math.abs(w), Math.abs(h));
    w = Math.sign(w || 1) * side;
    h = Math.sign(h || 1) * side;
  }
  return bounds({ x: Math.round(a.x), y: Math.round(a.y), w: Math.round(w), h: Math.round(h) });
}
/** A click without a drag still makes a shape of a readable size. */
export function clickShape(kind: ShapeKind, p: { x: number; y: number }): Geometry {
  if (isLine(kind)) return { x: p.x, y: p.y, w: 120, h: 0 };
  if (kind === 'text') return { x: p.x, y: p.y - 14, w: 180, h: 32 };
  if (kind === 'diamond') return { x: p.x - 60, y: p.y - 48, w: 120, h: 96 };
  return { x: p.x - 70, y: p.y - 36, w: 140, h: 72 };
}
/** Whether a drag was long enough to be a shape of its own size rather than a click. */
export const dragged = (g: Geometry) => Math.hypot(g.w, g.h) >= 8;

/** The outline of a shape in its own box (0,0 is the box's top left), as SVG. A line or an arrow runs from its start
 *  to its end inside that box. */
export function ShapeOutline({ kind, w, h, color, weight, hit = false }: {
  kind: ShapeKind;
  w: number;
  h: number;
  color: string;
  weight?: number;
  hit?: boolean;
}) {
  const aw = Math.abs(w),
    ah = Math.abs(h);
  const sw = strokeWidth(weight);
  const common = { stroke: color, 'stroke-width': sw, fill: 'none', 'vector-effect': 'non-scaling-stroke' as never };
  const inset = sw / 2;
  if (isLine(kind)) {
    const sx = w < 0 ? aw : 0,
      sy = h < 0 ? ah : 0,
      ex = sx + w,
      ey = sy + h;
    const angle = Math.atan2(ey - sy, ex - sx),
      head = 8 + sw * 2;
    const wing = (side: number) =>
      (ex - head * Math.cos(angle + side * 0.45)).toFixed(1) + ' ' + (ey - head * Math.sin(angle + side * 0.45)).toFixed(1);
    return (
      <>
        {hit && <line class="shape-hit" x1={sx} y1={sy} x2={ex} y2={ey} stroke="transparent" stroke-width="14" />}
        <line x1={sx} y1={sy} x2={ex} y2={ey} {...common} stroke-linecap="round" />
        {kind === 'arrow' && <path d={'M' + wing(1) + ' L' + ex + ' ' + ey + ' L' + wing(-1)} {...common} stroke-linecap="round" stroke-linejoin="round" />}
      </>
    );
  }
  const fill = hit ? 'transparent' : 'none';
  if (kind === 'box') return <rect x={inset} y={inset} width={Math.max(0, aw - sw)} height={Math.max(0, ah - sw)} rx="6" {...common} fill={fill} />;
  if (kind === 'ellipse') return <ellipse cx={aw / 2} cy={ah / 2} rx={Math.max(0, aw / 2 - inset)} ry={Math.max(0, ah / 2 - inset)} {...common} fill={fill} />;
  if (kind === 'diamond')
    return <polygon points={`${aw / 2},${inset} ${aw - inset},${ah / 2} ${aw / 2},${ah - inset} ${inset},${ah / 2}`} {...common} fill={fill} stroke-linejoin="round" />;
  return hit ? <rect width={aw} height={ah} fill="transparent" /> : null;
}

/** A shape key's small drawing for the bar: what the key draws, at 18 px. */
export function PenGlyph({ tool }: { tool: PenTool }) {
  const line = { fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round' as const, 'stroke-linejoin': 'round' as const };
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
      {tool === 'free' && <path d="M3 13c2-6 4-7 5-4s2 3 3 0 2-5 4-4" {...line} />}
      {tool === 'line' && <path d="M3.5 14.5 14.5 3.5" {...line} />}
      {tool === 'arrow' && <path d="M3.5 14.5 14.5 3.5M8.5 3.5h6v6" {...line} />}
      {tool === 'box' && <rect x="3" y="4.5" width="12" height="9" rx="1.5" {...line} />}
      {tool === 'ellipse' && <ellipse cx="9" cy="9" rx="6.5" ry="4.75" {...line} />}
      {tool === 'diamond' && <path d="M9 2.5 15.5 9 9 15.5 2.5 9Z" {...line} />}
      {tool === 'text' && <path d="M4 4.5h10M9 4.5v10M7 14.5h4" {...line} />}
    </svg>
  );
}
/** A weight key's drawing: one line at that weight. */
export function WeightGlyph({ weight }: { weight: number }) {
  return (
    <svg viewBox="0 0 18 18" width="18" height="18" aria-hidden="true">
      <path d="M3 12c3-4 6-6 12-6" fill="none" stroke="currentColor" stroke-width={strokeWidth(weight) * 0.8} stroke-linecap="round" />
    </svg>
  );
}
/** The noun a shape goes by on screen: the kind's name, or its words. */
export const shapeName = (kind: ShapeKind) => penTools.find((t) => t.tool === kind)!.name;
