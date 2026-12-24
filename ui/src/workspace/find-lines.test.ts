// A find's lines (find-lines.ts): matching lines collected from a buffer whose lines wrap, the case a query matches,
// the cap on what is kept, which match is current as the find moves, where a match is on the cells, and a listed row.
import assert from 'node:assert/strict';
import test from 'node:test';
import { type Line, type Rows, CAP, capital, cells, collect, exactCase, excerpt, firstOf, from, lineStart, placeOf, step } from './find-lines.ts';

/** A buffer `cols` wide holding these lines, each wrapped onto as many rows as it needs, as xterm.js wraps them. A
 *  character from 一 to 鿿 is wide: two cells, the second empty. */
function buffer(cols: number, ...lines: string[]): Rows {
  const rows: { isWrapped: boolean; cells: { c: string; w: number }[] }[] = [];
  for (const line of lines) {
    let row: { c: string; w: number }[] = [];
    let wrapped = false;
    const push = () => { rows.push({ isWrapped: wrapped, cells: row }); row = []; wrapped = true; };
    for (const c of line) {
      const w = /[一-鿿]/.test(c) ? 2 : 1;
      if (row.length + w > cols) { while (row.length < cols) row.push({ c: '', w: 1 }); push(); }
      row.push({ c, w });
      if (w === 2) row.push({ c: '', w: 0 });
    }
    push();
  }
  return {
    length: rows.length,
    getLine: (y) => {
      const r = rows[y];
      if (!r) return undefined;
      const full: { c: string; w: number }[] = [...r.cells, ...Array.from({ length: cols - r.cells.length }, () => ({ c: '', w: 1 }))];
      return {
        isWrapped: r.isWrapped,
        length: cols,
        translateToString: (trim) => {
          const s = full.filter((x) => x.w).map((x) => x.c || ' ').join('');
          return trim ? s.trimEnd() : s;
        },
        getCell: (x) => { const c = full[x]; return c && { getChars: () => c.c, getWidth: () => c.w }; },
      };
    },
  };
}
const listed = (rows: Rows, query: string, exact = false, cap?: number) => collect(rows, query, exact, cap).lines.map((l) => [l.row, l.text, l.hits]);

test('each line that holds the text is listed once, with every place it stands in the line', () => {
  const rows = buffer(40, 'test retry::backoff ... ok', 'nothing here', 'retry once, retry twice', '');
  assert.deepEqual(listed(rows, 'retry'), [[0, 'test retry::backoff ... ok', [5]], [2, 'retry once, retry twice', [0, 12]]]);
  const found = collect(rows, 'retry', false);
  assert.deepEqual(found.matches, [{ line: 0, at: 5 }, { line: 1, at: 0 }, { line: 1, at: 12 }]);
  assert.deepEqual(collect(rows, '', false).lines, []);
  assert.deepEqual(collect(rows, 'jitter_max', false).matches, []);
});

test('a line that wraps is one line: rows joined, a match across the wrap found, the line listed once', () => {
  const rows = buffer(10, 'abcdefgh retry tail', 'x');
  assert.equal(rows.length, 3);
  assert.deepEqual(listed(rows, 'retry'), [[0, 'abcdefgh retry tail', [9]]]);
  assert.deepEqual(listed(rows, 'tail'), [[0, 'abcdefgh retry tail', [15]]]);
  assert.equal(lineStart(rows, 1), 0);
  assert.equal(lineStart(rows, 2), 2);
  // The match runs from the last cell of the first row onto the second.
  const line = collect(rows, 'retry', false).lines[0]!;
  assert.deepEqual(cells(rows, line, 9, 5), [{ row: 0, col: 9, width: 1 }, { row: 1, col: 0, width: 4 }]);
});

test('a wide character is one character on two cells', () => {
  const rows = buffer(20, '中文 retry');
  const line = collect(rows, 'retry', false).lines[0]!;
  assert.deepEqual(line.hits, [3]);
  assert.deepEqual(cells(rows, line, 3, 5), [{ row: 0, col: 5, width: 5 }]);
});

test('a query in lower case matches any case; one with a capital matches its case until Aa is turned off', () => {
  const rows = buffer(40, 'WARN core::retry', 'warn: slow', 'Warned');
  assert.equal(capital('warn'), false);
  assert.equal(capital('WARN'), true);
  assert.equal(capital('123 -'), false);
  assert.equal(collect(rows, 'warn', exactCase('warn', false)).matches.length, 3);
  assert.equal(collect(rows, 'WARN', exactCase('WARN', false)).matches.length, 1);
  assert.equal(collect(rows, 'WARN', exactCase('WARN', true)).matches.length, 3);
  assert.equal(collect(rows, 'Warn', exactCase('Warn', false)).matches.length, 1);
  // Characters a pattern would read are found as they are written.
  assert.deepEqual(listed(buffer(40, 'a (b) [c] *', 'a.b'), '(b)'), [[0, 'a (b) [c] *', [2]]]);
  assert.equal(collect(buffer(40, 'axb'), 'a.b', false).matches.length, 0);
});

test('the find keeps the latest matches up to its cap, nearest the end of the output', () => {
  const rows = buffer(40, ...Array.from({ length: 30 }, (_, i) => 'cue ' + i + ' cue'));
  const found = collect(rows, 'cue', false, 7);
  assert.equal(found.matches.length, 7);
  assert.deepEqual(found.lines.map((l) => [l.text, l.hits]), [['cue 26 cue', [7]], ['cue 27 cue', [0, 7]], ['cue 28 cue', [0, 7]], ['cue 29 cue', [0, 7]]]);
  assert.equal(found.matches.at(-1)?.line, 3);
  assert.equal(collect(rows, 'cue', false).matches.length, 60);
  const long = buffer(40, ...Array.from({ length: CAP + 40 }, (_, i) => 'line ' + i));
  const capped = collect(long, 'line', false);
  assert.equal(capped.matches.length, CAP);
  assert.equal(capped.lines[0]?.text, 'line 40');
});

test('the current match starts at the top of the view, steps round the ends and stays put while the text changes', () => {
  const rows = buffer(40, 'cue a', 'nothing', 'cue b cue', 'cue c');
  const found = collect(rows, 'cue', false);
  assert.equal(found.matches.length, 4);
  assert.equal(from(found, { row: 0, at: 0 }), 0);
  assert.equal(from(found, { row: 1, at: 0 }), 1);
  assert.equal(from(found, { row: 2, at: 1 }), 2);
  // Below every match: the last one, the nearest above.
  assert.equal(from(found, { row: 9, at: 0 }), 3);
  assert.equal(from(collect(rows, 'missing', false), { row: 0, at: 0 }), -1);
  assert.equal(step(3, 4, 1), 0);
  assert.equal(step(0, 4, -1), 3);
  assert.equal(step(1, 4, 1), 2);
  assert.equal(step(0, 0, 1), -1);
  assert.equal(firstOf(found, 1), 1);
  assert.equal(firstOf(found, 2), 3);
  // Typing on from “cue” to “cue b” keeps the match the find showed when it still stands there.
  const place = placeOf(found, 1)!;
  assert.deepEqual(place, { row: 2, at: 0 });
  const narrower = collect(rows, 'cue b', false);
  assert.equal(from(narrower, place), 0);
  assert.deepEqual(placeOf(narrower, 0), place);
  assert.equal(placeOf(narrower, 5), null);
});

test('a listed row leaves out the indent and an agent’s marks and starts shortly before a match far in', () => {
  const rows = buffer(200, '  ⎿  test retry::keeps_jitter_in_range ... FAILED', '⏺ Read(core/src/retry.rs)', 'x'.repeat(80) + ' retry end');
  const [a, b, c] = collect(rows, 'retry', false).lines as [Line, Line, Line];
  assert.deepEqual(excerpt(a, 5), { cut: false, parts: [{ text: 'test ', hit: false }, { text: 'retry', hit: true }, { text: '::keeps_jitter_in_range ... FAILED', hit: false }] });
  assert.deepEqual(excerpt(b, 5).parts.map((p) => p.text), ['Read(core/src/', 'retry', '.rs)']);
  const far = excerpt(c, 5);
  assert.equal(far.cut, true);
  assert.deepEqual(far.parts.map((p) => p.text), ['x'.repeat(15) + ' ', 'retry', ' end']);
  // A mark that is itself the match stays.
  assert.deepEqual(excerpt(collect(buffer(40, '  ⏺ done'), '⏺', false).lines[0]!, 1).parts, [{ text: '⏺', hit: true }, { text: ' done', hit: false }]);
});

test('a later match in a long wrapped line owns the excerpt and the exact cell highlight', () => {
  const rows = buffer(32, 't' + 'x'.repeat(310) + ' t t');
  const line = collect(rows, 't', true).lines[0]!;
  const shown = excerpt(line, 1, 16, line.hits[2]);
  assert.ok(shown.cut);
  assert.deepEqual(shown.parts.filter(p => p.hit).map(p => !!p.current), [false, true]);
  assert.equal(shown.parts.at(-1)?.text, 't');
  assert.deepEqual(cells(rows, line, line.hits[2]!, 1), [{ row: 9, col: 26, width: 1 }]);
});
