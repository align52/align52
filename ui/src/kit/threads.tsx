// The lines between tiles, drawn under them and completely still. “Builds on” is a strand of fine fibres that gathers
// into one cell on the edge of the page it builds on; a draft's link is a dashed fibre.
import type { ComponentChildren } from 'preact';
import { CELL } from './dither.ts';
import { FIBRES, course, routedCourse, fibrePath, type Box, type Point } from './thread.ts';

export type ThreadKind = 'builds-on' | 'draft';
/** The truth strand's knot straddles the edge. A draft line ends directly on it. */
const LAND = { 'builds-on': CELL / 2, draft: 0 } as const;

/** The layer threads stand in: as large as the board's plane, under its tiles. */
export function Threads({ width, height, children }: { width: number; height: number; children: ComponentChildren }) {
  return <svg class="kit-threads" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">{children}</svg>;
}

/** From the box of the page that builds on (or the draft) to the box of the page it builds on. */
export function Thread({ from, to, route, single = false, kind = 'builds-on' }: { single?: boolean; from: Box; to: Box; route?: Point[]; kind?: ThreadKind }) {
  const land = LAND[kind];
  const c = route ? routedCourse(route, land)
    : course(from, { x: to.x - land, y: to.y - land, w: to.w + land * 2, h: to.h + land * 2 });
  if (!c) return null;
  if (single || kind === 'draft') {
    return <g class="kit-thread" data-kind={kind}><path d={fibrePath(c, {start:0, swing:0})} /></g>;
  }
  const knot = { x: Math.round(c.b.x - CELL / 2), y: Math.round(c.b.y - CELL / 2) };
  return (
    <g class="kit-thread" data-kind="builds-on">
      {FIBRES.map((f) => <path key={f.start} d={fibrePath(c, f)} style={{ '--light': f.light }} />)}
      <rect x={knot.x} y={knot.y} width={CELL} height={CELL} shape-rendering="crispEdges" />
    </g>
  );
}
