// What a full-screen program did to its screen, and what the wheel asks of it: plain sums, tested without a page.

/** Compares a screen with the one before, row by row (a row is a number for its cells, 0 for an empty one). When a part
 *  of it shows what stood `by` rows further down (or up, below 0) before, says which part: its first and last row, with
 *  the rows that came in. A part named by `was` that covers it is kept, so it stays one part from step to step. */
export function moved(before: number[], now: number[], was: { top: number; end: number } | null = null): { top: number; end: number; by: number } | null {
  const rows = now.length;
  let best: { top: number; end: number; by: number } | null = null, most = 2;
  for (let by = 1 - rows; by < rows; by++) {
    if (!by) continue;
    // The longest stretch of rows found `by` rows further on. An empty row fits in, and a few that differ: a clock, a
    // mark, the ends of a scrollbar's thumb (as many as the step is long, and what the thumb moved). A row that stayed
    // where it was ends it.
    const few = 2 + Math.abs(by);
    let top = -1, end = -1, found = 0, other = 0;
    const close = () => {
      if (found > most) (most = found), (best = { top: Math.max(0, Math.min(top, top + by)), end: Math.min(rows - 1, Math.max(end, end + by)), by });
      top = -1;
      found = other = 0;
    };
    for (let y = Math.max(0, -by); y < Math.min(rows, rows - by); y++) {
      if (now[y] && now[y] === before[y + by] && now[y] !== before[y]) {
        if (top < 0) top = y;
        end = y;
        found++;
        other = 0;
      } else if (top < 0) continue;
      else if (now[y] && now[y] === before[y] && now[y] !== before[y + by]) close();
      else if (now[y] !== before[y + by] && ++other > few) close();
    }
    close();
  }
  if (!best) return null;
  const { top, end, by } = best as { top: number; end: number; by: number };
  // Moving fewer rows than stayed would build more than it keeps.
  let stayed = 0;
  for (let y = top; y <= end; y++) if (now[y] && now[y] === before[y]) stayed++;
  if (stayed >= most) return null;
  if (was && was.top <= top && was.end >= end) {
    let fixed = false;
    for (let y = was.top; y <= was.end && !fixed; y++) fixed = (y < top || y > end) && !!now[y] && now[y] === before[y];
    if (!fixed) return { top: was.top, end: was.end, by };
  }
  return { top, end, by };
}

/** Turns the wheel's pixels into lines for a program that scrolls itself: a line for each line's height the fingers
 *  moved, none lost and none added, however many or few events bring them. The first comes after half a line, so what
 *  the program shows is never more than half a line from the fingers. */
export class WheelLines {
  private way = 0;
  /** Lines travelled and not yet told, between half a line too many told and half a line too few. */
  private rest = 0;
  /** `notch`: a wheel that turns in steps. Each step is at least one line. */
  take(pixels: number, line: number, notch = false): number {
    const way = Math.sign(pixels);
    if (!way || !(line > 0)) return 0;
    if (way !== this.way || notch) this.rest = 0;
    this.way = way;
    const travelled = Math.abs(pixels) / line;
    if (notch) return way * Math.max(1, Math.round(travelled));
    this.rest += travelled;
    const lines = Math.floor(this.rest + .5);
    this.rest -= lines;
    return lines ? way * lines : 0;
  }
}
