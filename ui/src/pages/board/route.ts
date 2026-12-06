// Orthogonal visibility grid. Only obstacle boundaries and the four edge ports
// can change the set of free corridors, regardless of the board's world size.
import type { Box, XY } from '../../workspace/part-canvas.ts';

export function threadRoute(from: Box, to: Box, obstacles: Box[], clearance = 12): XY[] {
  const edges = (b: Box) => [
    {x:b.x, y:b.y+b.h/2}, {x:b.x+b.w, y:b.y+b.h/2},
    {x:b.x+b.w/2, y:b.y}, {x:b.x+b.w/2, y:b.y+b.h},
  ];
  const inflate = (b: Box) => ({x:b.x-clearance, y:b.y-clearance, w:b.w+2*clearance, h:b.h+2*clearance});
  const blocks = [from, to, ...obstacles].map(inflate);
  const ports = blocks.slice(0,2).map(edges);
  const sorted = (values: number[]) => [...new Set(values)].sort((a,b) => a-b);
  const xs = sorted([...blocks.flatMap(b => [b.x,b.x+b.w]), ...ports.flat().map(p => p.x)]);
  const ys = sorted([...blocks.flatMap(b => [b.y,b.y+b.h]), ...ports.flat().map(p => p.y)]);
  const id = (p: XY) => ys.indexOf(p.y)*xs.length + xs.indexOf(p.x);
  const point = (n: number) => ({x:xs[n%xs.length]!, y:ys[Math.floor(n/xs.length)]!});
  const clear = (a: XY,b: XY) => blocks.every(r => Math.max(a.x,b.x) <= r.x || Math.min(a.x,b.x) >= r.x+r.w ||
    Math.max(a.y,b.y) <= r.y || Math.min(a.y,b.y) >= r.y+r.h);
  const starts = ports[0]!.map(id), ends = ports[1]!.map(id);
  const queue = [...starts], parent = new Map(starts.map(n => [n,-1]));
  for (let pos = 0; pos < queue.length; pos++) {
    const n = queue[pos]!, end = ends.indexOf(n);
    if (end >= 0) {
      const path = [edges(to)[end]!];
      let first = n;
      while (first >= 0) {
        path.push(point(first));
        const prev = parent.get(first)!;
        if (prev === -1) break;
        first = prev;
      }
      path.push(edges(from)[starts.indexOf(first)]!);
      return path.reverse().filter((p,i,all) => {
        const a = all[i-1], b = all[i+1];
        return !a || !b || !(a.x === p.x && p.x === b.x || a.y === p.y && p.y === b.y);
      });
    }
    const a = point(n);
    const adjacent = [n-xs.length,n+xs.length];
    if (n%xs.length) adjacent.push(n-1);
    if ((n+1)%xs.length) adjacent.push(n+1);
    for (const m of adjacent) {
      if (m < 0 || m >= xs.length*ys.length || parent.has(m) || !clear(a,point(m))) continue;
      parent.set(m,n);
      queue.push(m);
    }
  }
  return [];
}
