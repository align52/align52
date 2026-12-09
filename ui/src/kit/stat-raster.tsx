// The Instrument uses the same four-by-four ordered weave as the kit's dissolves.
// Batch cells by pigment and arrival step, keeping the DOM independent of the cell count.
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { nextFrame } from '../frame.ts';
import { CELL, weave } from './dither.ts';
import type { ComponentChildren } from 'preact';

export type Band = { agent: string; value: number };
export class Print {
  paths = new Map<string, string>();
  readonly cols: number;
  readonly rows: number;
  constructor(cols: number, rows: number) {
    this.cols = cols;
    this.rows = rows;
  }
  dot(x: number, y: number, pigment: string) {
    if (pigment === 'opencode' && x & 1 && y & 1) return;
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const step = Math.floor(12 * ((0.49 * x) / this.cols + 0.34 * weave(x, y) + 0.17 * (1 - y / this.rows)));
    const key = pigment + ':' + step;
    this.paths.set(key, (this.paths.get(key) ?? '') + 'M' + x * CELL + ' ' + y * CELL + 'h3v3h-3z');
  }
  stack(x: number, y: number, width: number, height: number, bands: Band[], max: number, up = false, track = false) {
    const length = up ? height : width;
    let edge = 0;
    const edges = bands
      .filter((b) => b.value > 0)
      .map((b) => ({ agent: b.agent, end: (edge += (b.value * length) / (max || 1)) }));
    for (let dx = 0; dx < width; dx++)
      for (let dy = 0; dy < height; dy++) {
        const col = x + dx,
          row = y + dy,
          at = (up ? height - dy - 1 : dx) + 0.5;
        if (edges.length && at + weave(col, row) - 0.5 < edge) {
          const sample = at + weave(col + 2, row + 1) - 0.5;
          this.dot(col, row, (edges.find((e) => sample < e.end) ?? edges[edges.length - 1]!).agent);
        } else if (track) this.dot(col, row, 'well');
      }
  }
}

function Ink({ print }: { print: Print }) {
  return (
    <>
      {Array.from(print.paths, ([key, d]) => {
        const [pigment, step] = key.split(':');
        return (
          <g key={key} data-pigment={pigment}>
            <path class="stat-ink" style={{ '--step': step, fill: 'var(--data-' + pigment + ',var(--fg))' }} d={d} />
          </g>
        );
      })}
    </>
  );
}
export function Raster({
  rows,
  draw,
  minCols = 1,
  onCols,
  children,
}: {
  rows: number;
  minCols?: number;
  draw: (p: Print) => void;
  onCols?: (cols: number) => void;
  children?: ComponentChildren;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [cols, resize] = useState(minCols);
  // Square cells: the raster is its rows of cells tall, and less where it is asked for more columns than its width holds.
  const [height, setHeight] = useState(rows * CELL);
  useLayoutEffect(() => {
    const host = box.current!;
    const size = () => {
      const next = Math.max(minCols, Math.floor(host.clientWidth / CELL));
      resize(next);
      setHeight(Math.min(rows * CELL, (host.clientWidth * rows) / next));
      onCols?.(next);
    };
    size();
    // The observer measures; the columns and height it finds are drawn in the next frame (frame.ts).
    const later = nextFrame(size), ro = new ResizeObserver(later);
    ro.observe(host);
    return () => {
      ro.disconnect();
      later.cancel();
    };
  }, [minCols, rows, onCols]);
  const print = useMemo(() => {
    const p = new Print(cols, rows);
    draw(p);
    return p;
  }, [cols, rows, draw]);
  return (
    <div ref={box} class="stat-raster" style={{ height: height + 'px' }}>
      <svg aria-hidden="true" viewBox={'0 0 ' + cols * CELL + ' ' + rows * CELL} preserveAspectRatio="none">
        <Ink print={print} />
      </svg>
      {children}
    </div>
  );
}
export function Bar({
  bands,
  max,
  rows = 4,
  tick,
  track = false,
  children,
}: {
  bands: Band[];
  max: number;
  rows?: number;
  tick?: number;
  track?: boolean;
  children?: ComponentChildren;
}) {
  return (
    <Raster rows={rows} draw={(p) => p.stack(0, 0, p.cols, p.rows, bands, max, false, track)}>
      {tick !== undefined && <i class="stat-tick" style={{ left: Math.min(100, Math.max(0, tick * 100)) + '%' }} />}
      {children}
    </Raster>
  );
}

function glyphs(text: string, size: number) {
  const c = document.createElement('canvas'),
    ctx = c.getContext('2d')!;
  const font = '500 ' + size * 2 + 'px Menlo, monospace';
  ctx.font = font;
  const m = ctx.measureText(text),
    asc = Math.ceil(m.actualBoundingBoxAscent / 8);
  const p = new Print(
    Math.max(1, Math.ceil(m.width / 8)),
    Math.max(1, asc + Math.ceil(m.actualBoundingBoxDescent / 8)),
  );
  c.width = p.cols * 8;
  c.height = p.rows * 8;
  ctx.font = font;
  ctx.fillText(text, 0, asc * 8);
  const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let y = 0; y < p.rows; y++)
    for (let x = 0; x < p.cols; x++) {
      let alpha = 0;
      for (let j = 0; j < 8; j++)
        for (let i = 0; i < 8; i++) alpha += pixels[((y * 8 + j) * c.width + x * 8 + i) * 4 + 3]!;
      if (alpha / (64 * 255) >= 0.3 + 0.4 * weave(x, y)) p.dot(x, y, 'numeral');
    }
  return p;
}
export function Numeral({ text, large = false, label }: { text: string; large?: boolean; label: string }) {
  const [number, unit] = text.split(/\s+/);
  const p = useMemo(() => glyphs(number!, large ? 152 : 76), [number, large]);
  return (
    <div class={'stat-numeral' + (large ? ' large' : '')} role="img" aria-label={label}>
      <svg
        aria-hidden="true"
        width={p.cols * CELL}
        height={p.rows * CELL}
        viewBox={'0 0 ' + p.cols * CELL + ' ' + p.rows * CELL}
      >
        <Ink print={p} />
      </svg>
      {unit && <span>{unit}</span>}
    </div>
  );
}
