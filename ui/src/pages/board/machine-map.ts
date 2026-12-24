import type { Place, ProjectMachine } from '../../workspace/places.ts';
import { plain } from '../../system.ts';

export function folderName(path: string, home?: string) {
  path = plain(path);
  if (home) {
    const prefix = plain(home).replace(/[\\/]$/, '');
    return path === prefix || path.startsWith(prefix + '/') || path.startsWith(prefix + '\\')
      ? '~' + path.slice(prefix.length) : path;
  }
  return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)|^[a-z]:\\Users\\[^\\]+(?=\\|$)/i, '~');
}

// Keep the leaf and the nearest complete parents. The unabridged checkout is
// the accessible name and title. Never pass the displayed form to Places.
export function compactPath(path: string, limit: number, wholeLeaf = false) {
  const chars = Array.from(path);
  if (chars.length <= limit) return path;
  const sep = path.includes('/') ? '/' : '\\';
  const parts = path.split(sep);
  const tail = parts.pop()!;
  const root = parts[0] ?? '';
  let result = tail;
  while (parts.length > 1) {
    const longer = parts.pop() + sep + result;
    if (longer.length + root.length + 3 > limit) break;
    result = longer;
  }
  const short = root + sep + '…' + sep + result;
  if (short.length <= limit) return short;
  if (result.length + 2 <= limit) return '…' + sep + result;
  // An editable field may still show the ends of its value. A folder in a
  // table or map must never suggest that part of its name is a folder.
  if (wholeLeaf) return '…';
  return chars.slice(0, 3).join('') + '…' + chars.slice(4 - limit).join('');
}

export const folders = (places: Place[]) => [...places].sort((a,b) => Number(a.sandbox) - Number(b.sandbox));

type Node = Pick<ProjectMachine, 'live' | 'pending'> & { places: { sessions: unknown[] }[] };
export function waiting(machine: Node) {
  const n = machine.pending;
  return machine.live || !n ? '' : `${n} board change${n === 1 ? '' : 's'} waiting`;
}

const gap = 16;
const cardHeight = (m: Node) => 62 + 44 * m.places.length;
const board = { w: 176, h: 166 };
const center = (size: number, inner: number) => (size - inner) / 2;

// Every wire stays in a clear gutter between the board and one column
// of machines. A narrow pair turns vertical, with the same clear gutters.
export function machineMap(machines: Node[], width: number, height: number) {
  const vertical = machines.length <= 2 && width < 704;
  const compact = width < 944 && !vertical;
  const labels = machines.map(waiting);
  const sides = [0,1].map(side => {
    const rows = machines.filter((_,i) => i % 2 === side);
    const label = Math.max(0, ...labels.map((text,i) => i % 2 === side && text ? 168 + Math.max(0,text.length - 23) * 8 : 0));
    const h = rows.reduce((sum,m) => sum + cardHeight(m),0) + Math.max(0, rows.length - 1) * gap;
    // A longer waiting label grows the wire. The plane fits the whole map.
    const w = !rows.length ? 0 : compact ? 276 : 344;
    const bend = rows.length > 1 && label ? 32 : 0;
    const wire = !rows.length ? 0 : vertical ? label ? 72 : 40 : label + bend || (compact ? 32 : 48);
    return { h, w, wire, label, bend, y: 0 };
  });
  const left = sides[0]!, right = sides[1]!;
  if (!vertical && right.w) {
    const room = Math.max(0, Math.min(1084, width) - 48 - left.w - right.w - board.w - left.wire - right.wire);
    const first = right.label ? room : left.label ? 0 : room / 2;
    left.wire += first;
    right.wire += room - first;
  }
  const w = vertical ? 392 : left.w + left.wire + board.w + right.wire + right.w + 48;
  const h = 32 + (vertical ? left.h + left.wire + board.h + right.wire + right.h : Math.max(left.h, right.h, board.h));
  const x = vertical ? center(w, board.w) : 24 + left.w + left.wire;
  const y = vertical ? 16 + left.h + left.wire : center(h, board.h);
  for (const side of sides) side.y = center(h, side.h);
  const cards = machines.map((m,i) => {
    const end = i % 2 === 1;
    const side = sides[i % 2]!;
    const size = { w:side.w, h:cardHeight(m) };
    const label = labels[i];
    if (vertical) {
      const by = end ? y + board.h : y, my = end ? by + side.wire : by - side.wire;
      return { ...size, x:24, y:end ? my : 16, path:`M${w/2} ${by}V${my}`, label, lx:w/2, ly:(by+my)/2 };
    }
    const top = side.y;
    side.y += size.h + gap;
    const bx = end ? x + board.w : x, mx = end ? w - 24 - side.w : 24 + side.w;
    const mid = top + size.h/2;
    const elbow = bx + (end ? side.bend : -side.bend);
    const path = `M${bx} ${h/2}L${side.bend ? elbow : mx} ${mid}` + (side.bend ? `H${mx}` : '');
    return { ...size, x:end ? mx : 24, y:top, path, label, lx:(elbow+mx)/2, ly:mid };
  });
  return { w, h, board:{...board,x,y}, cards, vertical, scale:Math.min(1, width/w, height/h) };
}
