import assert from 'node:assert/strict';
import test from 'node:test';
import { detectForm, forms } from './index.ts';
import { assertAllowlisted, sanitizeInlineStyle } from './sanitize.ts';
import { isNumericString } from './table.ts';
import { normalizeSvg, parseSvgRoot } from './svg-normalize.ts';
import { asInput, fixtures } from './gallery/fixtures.ts';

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
