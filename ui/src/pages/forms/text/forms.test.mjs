import assert from 'node:assert/strict';
import test from 'node:test';
import { detectForm, forms } from './index.ts';
import { assertAllowlisted, sanitizeInlineStyle } from './sanitize.ts';
import { isNumericString } from './table.ts';
import { computeColumnLayout, computeOptionGrid, isShortHyphenatedWord, splitLongToken } from './table-layout.ts';
import { suppressDuplicateTitle } from './frame.ts';
import { normalizeSvg, parseSvgRoot } from './svg-normalize.ts';
import { asInput, fixtures, STREAK_FIXTURE } from './gallery/fixtures.ts';

const input = (source, file = 'page', selector) =>
  ({ file, bytes: new TextEncoder().encode(source), selector });

test('registry uses specific suffixes before disjoint source signatures', () => {
  const cases = [
    ['Notes.MARKDOWN', 'plain text', 'markdown'],
    ['Notes', 'Poolside\n========', 'markdown'],
    ['draw.txt', '%% comment\nflowchart LR\nA-->B', 'mermaid'],
    ['draw.txt', '---\ntitle: Plan\n---\ntimeline\n2026 : Release', 'mermaid'],
    ['graph', '// topology\nstrict graph "LR" { a -- b }', 'dot'],
    ['graph', 'graph LR { a -- b }', 'dot'],
    ['report', 'Lane,Count\nNorth,12\nSouth,2', 'csv'],
    ['report.json', '[{"Lane":"North","Count":12}]', 'json-table'],
    ['report.json', '{"schema":true}', undefined],
    ['report.table.json', '[]', 'json-table'],
    ['report.json', '{"data":{"values":[]},"mark":"bar"}', 'vega-lite'],
    ['chart.VL.JSON', '{}', 'vega-lite'],
    ['formula', String.raw`\[x^2\]`, 'latex'],
    ['flow.svg', 'flowchart LR\na --> b', undefined],
  ];
  for (const [file, text, expected] of cases) assert.equal(detectForm(input(text, file)), expected, file);
});

for (const fixture of fixtures) {
  test(`${fixture.label} draws the gallery example and passes the still allowlist`, async () => {
    const still = await forms[fixture.form].render(asInput(fixture));
    assert.equal(Boolean(still.error), Boolean(fixture.failure), still.error);
    await assertAllowlisted(still.markup);
    if (['mermaid', 'dot', 'vega-lite', 'latex'].includes(fixture.form) && !fixture.failure) {
      assert.match(still.markup, /<svg[\s>]/);
    }
    if (fixture.form === 'mermaid' || fixture.form === 'dot') assert.ok(still.pieces.length > 0);
  });
}

test('Markdown renders GFM structures and keeps links and HTML inert', async () => {
  const source = [
    '# Café **Plan**', 'Notes\n-----', '```md\n# Hidden\n```', '# Notes',
    '3. Three\n4. Four', '- [ ] Waiting\n- [x] Done\n- An ordinary item',
    '| Name | Count |\n|---|---:|\n| Laps | 12 |',
    '[Open](https://example.invalid/) ![Cover](https://example.invalid/p.png) ~~old~~',
    '<script>danger()</script>\n\n<strong onmouseover="danger()">words</strong>',
    'A &amp; B &lt; C',
  ].join('\n\n');
  const { markup, pieces } = await forms.markdown.render(input(source));
  assert.deepEqual(pieces, [
    { name: 'café-plan', selector: 'café-plan' },
    { name: 'notes', selector: 'notes' },
  ]);
  assert.match(markup, /<h1[^>]*data-piece="café-plan"/);
  assert.match(markup, /<h2[^>]*data-piece="notes"/);
  assert.match(markup, /<ol[^>]*counter-reset:ft-ol 2/);
  assert.match(markup, /aria-label="Open".*aria-label="Done"/s);
  assert.match(markup, /<td class="ft-align-right">12<\/td>/);
  assert.match(markup, /<span class="ft-link">Open<\/span>/);
  assert.match(markup, /&lt;script&gt;danger\(\)&lt;\/script&gt;/);
  assert.match(markup, /A &amp; B &lt; C/);
  assert.doesNotMatch(markup, /https:\/\/example\.invalid|\s(?:href|src)="|<input|<script/);
  await assertAllowlisted(markup);
});

test('Markdown renders 2 to 4 option tables with a (chosen) column as kit option cards', async () => {
  const cardsMd = [
    '| | Local `YYYY-MM-DD` (chosen) | UTC midnight | Exact epoch |',
    '|---|---|---|---|',
    '| DST | Safe | Wrong locally | Skips days |',
    '| Storage | 10 bytes | Verbose | Compact |',
    '',
    '| Criterion | A (Chosen) | B | C | D |',
    '|---|---|---|---|---|',
    '| Speed | Fast | Fast | Slow | Slow |',
  ].join('\n');
  const rendered = await forms.markdown.render(input(cardsMd));
  assert.doesNotMatch(rendered.markup, /<table\b/);
  assert.match(rendered.markup, /class="opts ft-opts ft-opts-3"/);
  assert.match(rendered.markup, /class="opts ft-opts ft-opts-4"/);
  assert.match(rendered.markup, /<div class="opt chosen"><h3><span>Local <code class="ft-inline-code">YYYY-MM-DD<\/code><\/span><span class="tag">CHOSEN<\/span><\/h3>/);
  assert.match(rendered.markup, /<dt>DST<\/dt><dd>Safe<\/dd>/);
  await assertAllowlisted(rendered.markup);

  const staysTable = [
    // Only 1 option column.
    '| | Solo (chosen) |\n|---|---|\n| Fit | Fine |',
    // 5 option columns (over limit of 4).
    '| | A (chosen) | B | C | D | E |\n|---|---|---|---|---|---|\n| Fit | 1 | 2 | 3 | 4 | 5 |',
    // No (chosen) header.
    '| | A | B |\n|---|---|---|\n| Fit | 1 | 2 |',
    // (chosen) in label column.
    '| Label (chosen) | A | B |\n|---|---|---|\n| Fit | 1 | 2 |',
    // Empty row label.
    '| | A (chosen) | B |\n|---|---|---|\n| | 1 | 2 |',
  ];
  for (const src of staysTable) {
    const out = await forms.markdown.render(input(src));
    assert.match(out.markup, /<table class="ft-md-table">/, src);
    assert.doesNotMatch(out.markup, /<div class="opts\b/, src);
  }
});

test('CSV preserves quoted cells, right-aligns numbers and keeps zero-prefixed ids as text', async () => {
  for (const value of ['200', '800', '1,250.25', '-1.5e-2']) assert.equal(isNumericString(value), true, value);
  for (const value of ['00412', '$00412', '2026-12-05', '3.0.1']) assert.equal(isNumericString(value), false, value);
  const { markup } = await forms.csv.render(input('Id,Distance,Note\r\n002,1.25,"One, two"\r\n003,-3,"<tag>"', 'sets.csv'));
  assert.match(markup, /<th class="ft-num">Distance<\/th>/);
  assert.match(markup, /<td class="ft-num">1\.25<\/td>/);
  assert.match(markup, /<td class="ft-short">002<\/td>/);
  assert.match(markup, /One, two/);
  assert.match(markup, /&lt;tag&gt;/);
  const tsv = await forms.csv.render(input('Lane\tLaps\nNorth\t42', 'sets.tsv'));
  assert.match(tsv.markup, /<th class="ft-num">Laps<\/th>/);
  const bad = await forms.csv.render(input('Lane,Laps\n"North,42', 'sets.csv'));
  assert.match(bad.error, /quote/i);
  await assertAllowlisted(bad.markup);
});

test('JSON tables use the union of keys, distinguish missing data and escape cells', async () => {
  const { markup } = await forms['json-table'].render(input(
    '[{"lane":"<north>","laps":0,"constructor":5},{"lane":"salty","x":{"note":"<b>"}}]',
  ));
  assert.match(markup, /<th>lane<\/th><th class="ft-num">laps<\/th><th class="ft-num">constructor<\/th><th>x<\/th>/);
  assert.match(markup, /<td class="ft-num">0<\/td>/);
  assert.match(markup, /<td class="ft-num ft-null">—<\/td>/);
  assert.match(markup, /&quot;note&quot;:&quot;&lt;b&gt;&quot;/);
  assert.doesNotMatch(markup, /<north>|function Object/);
  const empty = await forms['json-table'].render(input('[]'));
  assert.match(empty.markup, /JSON table is empty/);
  const bad = await forms['json-table'].render(input('[42]'));
  assert.match(bad.error, /plain object/);
});

test('diagram pieces retain source ids, including collisions, and a selected node has a still glow', async () => {
  const mermaid = await forms.mermaid.render(input('flowchart LR\nStart[Ready] --> End[Saved]', 'graph.mmd', 'Start'));
  assert.deepEqual(mermaid.pieces, [
    { name: 'start', selector: 'Start' }, { name: 'end', selector: 'End' },
  ]);
  assert.match(mermaid.markup, /<g(?=[^>]*class="node ft-node-selected")(?=[^>]*data-piece="Start")/);
  assert.match(mermaid.markup, /class="ft-marker"/);
  assert.doesNotMatch(mermaid.markup, /<marker\b|fonts\.googleapis/);
  const dot = await forms.dot.render(input(
    'digraph { "Ready!" [href="https://example.invalid" label="Next"]; ready; "ready-option"; "Ready!" -> ready; }',
    'graph.dot', 'Ready!',
  ));
  assert.deepEqual(dot.pieces, [
    { name: 'ready', selector: 'Ready!' },
    { name: 'ready-option-option', selector: 'ready' },
    { name: 'ready-option', selector: 'ready-option' },
  ]);
  assert.match(dot.markup, /<g(?=[^>]*class="node ft-node-selected")(?=[^>]*data-piece="Ready!")/);
  assert.doesNotMatch(dot.markup, /https:\/\/example|<a[\s>]/);
  await assertAllowlisted(dot.markup);
});

test('a timeline draws sections and continuations in order and names periods', async () => {
  const { markup, pieces, error } = await forms.mermaid.render(input(
    'timeline\n    title Notes\n    section Ship\n        May : Pair a watch\n            : Test sync\n        June : Release',
    'plan.mmd', 'May',
  ));
  assert.equal(error, undefined);
  assert.deepEqual(pieces.map(({ selector }) => selector), ['May', 'June']);
  assert.match(markup, /Ship.*May.*Pair a watch.*Test sync.*June.*Release/s);
  assert.match(markup, /<g(?=[^>]*class="ft-node-selected")(?=[^>]*data-piece="May")/);
  const bad = await forms.mermaid.render(input('timeline\n: Missing period'));
  assert.match(bad.error, /preceding period/);
});

test('charts use fixed inline data, keep filter expressions and output stable markup', async () => {
  const chart = input(JSON.stringify({
    data: { values: [{ kind: 'Keep', n: 1 }, { kind: 'Removed', n: 0 }] },
    transform: [{ filter: 'datum.n > 0' }],
    mark: { type: 'bar', clip: true },
    encoding: { x: { field: 'kind', type: 'nominal' }, y: { field: 'n', type: 'quantitative' } },
  }), 'chart.vl.json');
  const first = await forms['vega-lite'].render(chart);
  const second = await forms['vega-lite'].render(chart);
  assert.equal(first.error, undefined);
  assert.equal(first.markup, second.markup);
  assert.match(first.markup, /Keep/);
  assert.doesNotMatch(first.markup, /Removed/);
  await assertAllowlisted(first.markup);
  const blocked = await forms['vega-lite'].render(input('{"data":{"url":"https://example.invalid/data.json"},"mark":"point"}'));
  assert.match(blocked.error, /inline chart data/);
  const image = await forms['vega-lite'].render(input('{"data":{"values":[{}]},"mark":"image"}'));
  assert.match(image.error, /image mark/);
  const clock = await forms['vega-lite'].render(input('{"data":{"values":[{}]},"transform":[{"calculate":"now()","as":"time"}],"mark":"point"}'));
  assert.match(clock.error, /fixed values/);
});

test('MathJax keeps document-local macros, supports SVG math and rejects link commands', async () => {
  const first = input(String.raw`\newcommand{\lapdist}{100}\frac{\lapdist}{t}`, 'pace.tex');
  const macro = await forms.latex.render(first);
  assert.equal(macro.error, undefined);
  assert.match(macro.markup, /<svg[^>]*viewBox=/);
  assert.match(macro.markup, /<path\b/);
  assert.doesNotMatch(macro.markup, /<(?:use|mjx-container)\b/);
  assert.equal((await forms.latex.render(first)).markup, macro.markup);
  assert.match((await forms.latex.render(input(String.raw`\lapdist`))).error, /Undefined control sequence/);
  assert.match((await forms.latex.render(input(String.raw`\href{https://example.invalid}{x}`))).error, /Undefined control sequence/);
});

test('SVG normalization preserves local geometry and drops resource-bearing SVG and CSS', async () => {
  const tree = await parseSvgRoot(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
    <style>@import url(https://example.invalid/x)</style>
    <defs><clipPath id="window"><rect width="32" height="32"/></clipPath><path id="glyph" d="M0 0L1 1"/></defs>
    <a href="https://example.invalid"><g clip-path="url(#window)"><use href="#glyph"/></g></a>
    <text x="2" y="2" dy="2" style="font-weight:600;background-image:url(https://example.invalid/x)">Name</text>
    <circle r="2" fill="url(https://example.invalid/x)"/><script/><image href="https://example.invalid/x"/>
  </svg>`);
  const markup = normalizeSvg(tree, { idPrefix: 'fixture' });
  assert.match(markup, /<clipPath id="fixture-ref-1"/);
  assert.match(markup, /clip-path="url\(#fixture-ref-1\)"/);
  assert.match(markup, /<text x="2" y="4" style="font-weight:600">Name/);
  assert.doesNotMatch(markup, /https:|<a\b|<use\b|<script|<image|<style/);
  assert.equal(sanitizeInlineStyle('fill:u\\72 l(https://example.invalid);stroke:#fff'), 'stroke:#fff');
  await assertAllowlisted(markup);
});

test('table layout protects row labels, distributes full width, and stacks below minimum', () => {
  const comparison = [
    { wordMin: 86, naturalMax: 148, typical: 136, compact: false, prose: false, rowLabel: true, padX: 12 },
    { wordMin: 112, naturalMax: 390, typical: 320, compact: false, prose: true, rowLabel: false, padX: 24 },
    { wordMin: 104, naturalMax: 320, typical: 280, compact: false, prose: true, rowLabel: false, padX: 12 },
  ];
  // Too narrow (360 px pane inner width ~316 px): stacks into row blocks.
  const narrow = computeColumnLayout(comparison, 316);
  assert.equal(narrow.stacked, true);
  assert.ok(narrow.minRequired > 316);

  // Split pane width (620 px pane inner width ~560 px): fits and keeps short row labels on one line.
  const split = computeColumnLayout(comparison, 560);
  assert.equal(split.stacked, false);
  assert.equal(split.widths.reduce((a, b) => a + b, 0), 560);
  assert.ok(split.widths[0] >= 148, 'short row label gets its full single-line width');
  assert.ok(split.widths[1] > split.widths[2], 'wider prose column receives more room');

  // Wide column (900 px): fills 100% of the column width without underfilling or overflowing.
  const wide = computeColumnLayout(comparison, 900);
  assert.equal(wide.stacked, false);
  assert.equal(wide.widths.reduce((a, b) => a + b, 0), 900);
  assert.ok(wide.widths.every((w, i) => w >= comparison[i].wordMin));

  // Seven-column table stacks at 660 px and lays out side by side at 900 px.
  const seven = [
    { wordMin: 98, naturalMax: 124, typical: 112, compact: false, prose: false, rowLabel: true, padX: 12 },
    { wordMin: 68, naturalMax: 72, typical: 68, compact: true, prose: false, rowLabel: false, padX: 24 },
    { wordMin: 86, naturalMax: 92, typical: 86, compact: false, prose: false, rowLabel: false, padX: 24 },
    { wordMin: 96, naturalMax: 98, typical: 96, compact: false, prose: false, rowLabel: false, padX: 24 },
    { wordMin: 108, naturalMax: 120, typical: 110, compact: false, prose: false, rowLabel: false, padX: 24 },
    { wordMin: 116, naturalMax: 152, typical: 136, compact: false, prose: false, rowLabel: false, padX: 24 },
    { wordMin: 96, naturalMax: 96, typical: 96, compact: false, prose: false, rowLabel: false, padX: 12 },
  ];
  assert.equal(computeColumnLayout(seven, 660).stacked, true);
  const sevenWide = computeColumnLayout(seven, 900);
  assert.equal(sevenWide.stacked, false);
  assert.equal(sevenWide.widths.reduce((a, b) => a + b, 0), 900);
});

test('token helpers keep short hyphenated words intact and split long tokens at code boundaries', () => {
  assert.equal(isShortHyphenatedWord('un-check'), true);
  assert.equal(isShortHyphenatedWord('past-day'), true);
  assert.equal(isShortHyphenatedWord('3-day'), true);
  assert.equal(isShortHyphenatedWord('ordinary'), false);
  assert.deepEqual(
    splitLongToken('align52_storage_history_compute_reversible_streak'),
    ['align52_', 'storage_', 'history_', 'compute_', 'reversible_', 'streak'],
  );
  assert.deepEqual(
    splitLongToken('ReversibleStreakComputationStrategy'),
    ['Reversible', 'Streak', 'Computation', 'Strategy'],
  );
  assert.deepEqual(splitLongToken('checkIns[habitId]'), ['checkIns[habitId]']);
});

test('suppressDuplicateTitle removes a matching leading heading and returns its piece slug', async () => {
  const { parseHTML } = await import('linkedom');
  const { markup } = await forms.markdown.render(asInput(STREAK_FIXTURE));
  const { document: doc } = parseHTML(`<!doctype html><body>${markup}</body>`);
  const dropped = suppressDuplicateTitle(doc, 'Streak counting rules');
  assert.equal(dropped, 'streak-counting-rules');
  assert.equal(doc.querySelectorAll('h1').length, 0);
  assert.match(doc.querySelector('.ft-md')?.firstElementChild?.textContent ?? '', /derive streaks from history/);

  const { document: other } = parseHTML(`<!doctype html><body>${markup}</body>`);
  assert.equal(suppressDuplicateTitle(other, 'Different title'), undefined);
  assert.equal(other.querySelectorAll('h1').length, 1);
});

test('option grid keeps balanced columns, avoids 2+1 orphans, and aligns single-line labels', () => {
  const two = {
    count: 2, cardPadX: 34, gridGap: 12, critColGap: 16,
    maxTitleWord: 96, maxDtWord: 72, maxDtNatural: 132, p75DtNatural: 118,
    maxDdWord: 92, hasProseDd: true,
  };
  assert.deepEqual(computeOptionGrid(two, 900), { cols: 2, crit: 'inline', labelWidthPx: 132 });
  assert.deepEqual(computeOptionGrid(two, 612), { cols: 2, crit: 'stacked' });
  assert.deepEqual(computeOptionGrid(two, 448), { cols: 1, crit: 'inline', labelWidthPx: 132 });
  assert.deepEqual(computeOptionGrid(two, 328), { cols: 1, crit: 'inline', labelWidthPx: 118 });
  assert.deepEqual(computeOptionGrid(two, 290), { cols: 1, crit: 'stacked' });

  const three = {
    count: 3, cardPadX: 34, gridGap: 12, critColGap: 16,
    maxTitleWord: 100, maxDtWord: 82, maxDtNatural: 188, p75DtNatural: 130,
    maxDdWord: 88, hasProseDd: true,
  };
  assert.equal(computeOptionGrid(three, 900).cols, 3);
  // 612 px cannot hold 3 readable cards; stacks to 1 full-width column instead of a 2+1 orphan.
  assert.deepEqual(computeOptionGrid(three, 612), { cols: 1, crit: 'inline', labelWidthPx: 188 });
  assert.equal(computeOptionGrid(three, 448).cols, 1);
  assert.equal(computeOptionGrid(three, 328).cols, 1);

  const fourOutlier = {
    count: 4, cardPadX: 34, gridGap: 12, critColGap: 16,
    maxTitleWord: 104, maxDtWord: 76, maxDtNatural: 228, p75DtNatural: 140,
    maxDdWord: 86, hasProseDd: true,
  };
  // 2x2 grid wide, using typical label width so 3 short labels stay on one line despite one long outlier.
  assert.deepEqual(computeOptionGrid(fourOutlier, 900), { cols: 2, crit: 'inline', labelWidthPx: 140 });
  assert.deepEqual(computeOptionGrid(fourOutlier, 612), { cols: 2, crit: 'stacked' });
  assert.deepEqual(computeOptionGrid(fourOutlier, 448), { cols: 1, crit: 'inline', labelWidthPx: 140 });
  assert.deepEqual(computeOptionGrid(fourOutlier, 328), { cols: 1, crit: 'stacked' });
});
