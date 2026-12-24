import assert from 'node:assert/strict';
import test from 'node:test';
import { bytesOf } from '../bridge.ts';
import { moved, WheelLines } from './terminal-moved.ts';
import { travel } from './terminal-wheel.ts';

// A screen with a head, a list from `at`, and a foot whose last row tells something new each time.
const screen = (at: number, said = at, head = [9001, 0], list = 40) =>
  [...head, ...Array.from({ length: list }, (_, y) => ((at + y) % 7 ? 100 + at + y : 0)), 9002, 9003, 9002, 10000 + said];

test('a list that scrolled is found with the rows that came in, its head and foot left alone', () => {
  assert.deepEqual(moved(screen(50), screen(51)), { top: 2, end: 41, by: 1 });
  assert.deepEqual(moved(screen(50), screen(47)), { top: 2, end: 41, by: -3 });
  assert.deepEqual(moved(screen(50), screen(62)), { top: 2, end: 41, by: 12 });
});

test('a row that changed on the way does not part the list', () => {
  const now = screen(51);
  now[20] = 77;
  assert.deepEqual(moved(screen(50), now), { top: 2, end: 41, by: 1 });
});

test('a scrollbar the program draws itself does not part the list', () => {
  // The last cell of a row says whether the thumb covers it.
  const barred = (at: number) => screen(at).map((row, y) => (y > 1 && y < 42 && row ? row * 2 + (y > at / 4 && y < at / 4 + 12 ? 1 : 0) : row));
  assert.deepEqual(moved(barred(51), barred(57)), { top: 2, end: 41, by: 6 });
  assert.deepEqual(moved(barred(57), barred(51)), { top: 2, end: 41, by: -6 });
});

test('what stayed, or shows something else, did not move', () => {
  assert.equal(moved(screen(50), screen(50, 51)), null);
  assert.equal(moved(screen(50), screen(900)), null);
  assert.equal(moved(Array(50).fill(0), screen(50)), null);
  // The same two rows again and again are where they were just as well.
  const stripes = Array.from({ length: 40 }, (_, y) => 1 + (y % 2));
  assert.equal(moved(stripes, stripes), null);
});

test('the moving part stays one from step to step, also with empty rows at its edge', () => {
  const was = { top: 2, end: 41 };
  // 56 is a multiple of 7: the row that came in at the end is empty, as are others within.
  for (let at = 50; at < 64; at++) assert.deepEqual(moved(screen(at), screen(at + 1), was), { ...was, by: 1 }, `from ${at}`);
});

const sum = (deltas: number[], line = 15) => {
  const lines = new WheelLines();
  return deltas.map((d) => lines.take(d, line));
};
test('the lines told are the pixels travelled, however they come', () => {
  const total = (l: number[]) => l.reduce((a, b) => a + b, 0);
  assert.equal(total(sum(Array(300).fill(1))), 20);
  assert.equal(total(sum(Array(100).fill(3))), 20);
  assert.equal(total(sum([300])), 20);
  assert.equal(total(sum(Array(100).fill(-3))), -20);
  // A momentum that dies away: what is told is never more than half a line from the fingers.
  const lines = new WheelLines();
  let px = 0, told = 0;
  for (let v = 90; v > .4; v *= .93) {
    px += v;
    told += lines.take(v, 15);
    assert.ok(Math.abs(px - told * 15) <= 7.5 + 1e-9);
  }
});
test('the first line comes after half of it, and turning back begins anew', () => {
  assert.deepEqual(sum([4, 4, 4, 4, 4, 4]), [0, 1, 0, 0, 0, 1]);
  assert.deepEqual(sum([8, -1, -1, 1]), [1, 0, 0, 0]);
  assert.deepEqual(sum([0, 5]), [0, 0]);
});
test('a wheel that turns in notches moves a line at least', () => {
  const lines = new WheelLines();
  assert.equal(lines.take(4, 15, true), 1);
  assert.equal(lines.take(-4, 15, true), -1);
  assert.equal(lines.take(45, 15, true), 3);
});
test('notches are told from a trackpad', () => {
  // macOS: the slowest notch, and a trackpad, in WebKit's numbers.
  assert.deepEqual(travel({ deltaY: 4.000244140625, deltaMode: 0, wheelDeltaY: -12 }, 15, 50), { pixels: 4.000244140625, notch: true });
  assert.deepEqual(travel({ deltaY: 40, deltaMode: 0, wheelDeltaY: -120 }, 15, 50), { pixels: 40, notch: false });
  assert.deepEqual(travel({ deltaY: 3, deltaMode: 0, wheelDeltaY: -9 }, 15, 50), { pixels: 3, notch: false });
  // Windows: a notch is three lines.
  assert.deepEqual(travel({ deltaY: -100, deltaMode: 0, wheelDeltaY: 120 }, 15, 50), { pixels: -45, notch: true });
  assert.deepEqual(travel({ deltaY: 3, deltaMode: 1 }, 15, 50), { pixels: 45, notch: true });
});

test('a small delivery comes as text and is the same bytes', () => {
  const bytes = Uint8Array.from({ length: 300 }, (_, i) => (i * 7) % 256);
  assert.deepEqual(bytesOf(btoa(String.fromCharCode(...bytes))), bytes);
  assert.deepEqual(bytesOf(bytes.buffer), bytes);
});
