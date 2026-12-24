import assert from 'node:assert/strict';
import test from 'node:test';
import { BAND, CELL, FIELD_CELL_WIDTHS, FIELD_DARK_GRAIN, FIELD_LIGHT_GRAIN, FRONTS, GHOST, GHOST_END, GONE, LIGHT, cellsImage, cellsPath, fieldCellsImage, grain, level, quantizeFieldWidth, stands, threshold, weave } from './dither.ts';
import { FIBRES, at, course, fibrePath } from './thread.ts';

const COLS = 66, ROWS = 60;   // a tile: 264 by 240 pixels
const count = (fill: 'solid' | 'leaving', step: number) => {
  let n = 0;
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) if (stands(fill, step, x, y, COLS, ROWS)) n++;
  return n;
};

test('the raster is the same on every machine', () => {
  assert.equal(weave(0, 0), 0.5 / 16);
  assert.equal(weave(1, 0), 8.5 / 16);
  assert.equal(grain(3, 7), grain(3, 7));
  assert.ok(grain(3, 7) >= 0 && grain(3, 7) < 1);
  assert.ok(grain(3, 7) !== grain(7, 3));
  assert.equal(threshold(5, 9, 0), weave(5, 9));
  assert.equal(threshold(5, 9, 1), grain(5, 9));
});

test('truth is solid', () => {
  assert.equal(count('solid', 0), COLS * ROWS);
  assert.equal(level('solid', 0, 0, 0, COLS, ROWS), 1);
});

test('the dissolve only takes away, and ends at its defined still state', () => {
  assert.equal(GONE, FRONTS.length);
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLS; x++) {
    let there = true;
    for (let step = 1; step <= GONE; step++) {
      const now = stands('leaving', step, x, y, COLS, ROWS);
      assert.ok(there || !now, `cell ${x},${y} came back at step ${step}`);
      there = now;
    }
  }
  const counts = FRONTS.map((_, i) => count('leaving', i + 1));
  for (let i = 1; i < counts.length; i++) assert.ok(counts[i]! < counts[i - 1]!, counts.join(' '));
  assert.ok(counts[0]! > COLS * ROWS * 0.8, 'the first step keeps most of the surface');
  // At rest: a thin raster in the whole outline, thinner towards the lower right, and nothing solid beyond the
  // upper left corner.
  const rest = (x: number, y: number) => level('leaving', GONE, x, y, COLS, ROWS);
  assert.ok(rest(COLS - 1, ROWS - 1) > 0 && rest(COLS - 1, ROWS - 1) <= GHOST_END + 0.01);
  assert.ok(rest(COLS / 2, ROWS / 2) < LIGHT && rest(COLS / 2, ROWS / 2) > rest(COLS - 1, ROWS - 1));
  assert.ok(FRONTS[GONE - 1]! < BAND, 'the last front leaves no solid part');
  assert.ok(GHOST < LIGHT, 'what stays is drawn as light cells');
  assert.ok(counts[GONE - 1]! > COLS * ROWS * 0.1 && counts[GONE - 1]! < COLS * ROWS * 0.35, String(counts[GONE - 1]));
});

test('a mask holds exactly the standing cells, on the grid', () => {
  for (const [fill, step] of [['leaving', 3], ['leaving', GONE]] as const) {
    const path = cellsPath(fill, step, COLS, ROWS);
    let cells = 0;
    for (const [, x, y, w] of path.matchAll(/M(\d+) (\d+)h(\d+)v4h-\d+z/g)) {
      assert.equal(Number(x) % CELL, 0); assert.equal(Number(y) % CELL, 0); assert.equal(Number(w) % CELL, 0);
      cells += Number(w) / CELL;
    }
    assert.equal(cells, count(fill, step));
    const light = cellsPath(fill, step, COLS, ROWS, true);
    assert.ok(light.length > 0 && light.length < path.length);
  }
  const image = cellsImage('leaving', GONE, COLS, ROWS);
  assert.ok(/^url\("data:image\/svg\+xml,%3Csvg /.test(image));
  assert.ok(!/#|rgb|hsl/.test(image), 'a mask names no colour');
  assert.equal(cellsImage('leaving', GONE, COLS, ROWS), image);
});

test('a thread leaves and lands squarely on the facing sides', () => {
  const a = { x: 0, y: 0, w: 100, h: 60 }, right = { x: 200, y: 10, w: 100, h: 60 }, below = { x: 20, y: 200, w: 100, h: 60 };
  const level = course(a, right);
  assert.deepEqual([level.a, level.b], [{ x: 100, y: 30 }, { x: 200, y: 40 }]);
  assert.equal(level.c1.y, level.a.y); assert.equal(level.c2.y, level.b.y);
  const upright = course(a, below);
  assert.deepEqual([upright.a, upright.b], [{ x: 50, y: 60 }, { x: 70, y: 200 }]);
  assert.equal(upright.c1.x, upright.a.x); assert.equal(upright.c2.x, upright.b.x);
  const back = course(right, a);
  assert.deepEqual([back.a, back.b], [{ x: 200, y: 40 }, { x: 100, y: 30 }]);
});

test('the fibres of a strand start side by side and gather into its end', () => {
  const c = course({ x: 300, y: 100, w: 100, h: 60 }, { x: 0, y: 0, w: 100, h: 60 });
  const ends = FIBRES.map((f) => {
    const points = [...fibrePath(c, f).matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map((m) => [Number(m[1]), Number(m[2])]);
    return { first: points[0]!, last: points.at(-1)! };
  });
  for (const e of ends) assert.deepEqual(e.last, [c.b.x, c.b.y]);
  const starts = ends.map((e) => e.first[1]!);
  assert.equal(new Set(starts).size, FIBRES.length);
  assert.ok(Math.max(...starts) - Math.min(...starts) <= 10);
  assert.equal(FIBRES.filter((f) => f.light === 1).length, 1);
  assert.deepEqual(at(c, 0), { x: c.a.x, y: c.a.y, nx: -0, ny: -1 });
});

test('the typing-field cell ramp stays on whole 4 px cells with a dense far edge', () => {
  assert.equal(quantizeFieldWidth(0), 16);
  assert.equal(quantizeFieldWidth(19), 16);
  assert.equal(quantizeFieldWidth(20), 20);
  assert.equal(quantizeFieldWidth(500), 216);
  for (const w of FIELD_CELL_WIDTHS) {
    assert.equal(w % CELL, 0);
    for (const paper of [false, true]) {
      const image = fieldCellsImage(w, paper);
      assert.equal(fieldCellsImage(w, paper), image, 'cached per width and mode');
      assert.ok(/^url\("data:image\/svg\+xml,%3Csvg /.test(image));
      assert.ok(!/#|rgb|hsl/.test(image), 'a mask names no colour');
      const decoded = decodeURIComponent(image);
      const expectedHeight = paper ? 32 : 24;
      assert.ok(decoded.includes(`width='${w}' height='${expectedHeight}' shape-rendering='crispEdges'`));
      let cells = 0, maxX = -1;
      for (const [, x, y, cw, ch] of decoded.matchAll(/M(\d+) (\d+)h(\d+)v(\d+)h-\d+Z/g)) {
        const nx = Number(x), ny = Number(y);
        assert.equal(nx % CELL, 0);
        assert.equal(ny % CELL, 0);
        assert.equal(Number(cw), CELL);
        assert.equal(Number(ch), CELL);
        if (nx > maxX) maxX = nx;
        cells++;
      }
      assert.ok(cells > 0, `cells present at width ${w}`);
      assert.equal(maxX, w - CELL, `far-right column populated at width ${w}`);
    }
  }
  for (const grainMask of [FIELD_LIGHT_GRAIN, FIELD_DARK_GRAIN]) {
    assert.ok(/^url\("data:image\/svg\+xml,%3Csvg /.test(grainMask));
    assert.ok(!/#|rgb|hsl/.test(grainMask), 'fine grain mask names no colour');
    const decoded = decodeURIComponent(grainMask);
    assert.ok(decoded.includes("width='64' height='32' shape-rendering='crispEdges'"));
  }
});
