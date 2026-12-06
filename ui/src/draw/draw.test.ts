import test from 'node:test';
import assert from 'node:assert/strict';
import { layoutModel, LIMITS } from './layout.ts';
import { faults } from './faults.ts';
import { LANES_MAX } from './lanes.ts';
import { ROW_MAX, twoLines } from './flow.ts';
import { FONTS } from './text.ts';
import { parse } from './parse.ts';
import { SAMPLES, PAIRS, PINNED, LANES, CHOICES, lanesModel, choiceModel } from './samples.ts';
import { overlaps, boxOf } from './geom.ts';
import type { Font, Kind, Laid, Measure, Model, Previous } from './model.ts';

// A measure without a page: widths per character in em, about those of Inter, a little wider at weight 600.
const NARROW = new Set("iljtfr.,:;!|'I()");
const WIDE = new Set('mwMW');
const em = (c: string): number => {
  if (c === ' ') return 0.28;
  if (NARROW.has(c)) return 0.3;
  if (WIDE.has(c)) return 0.88;
  if (c >= 'A' && c <= 'Z') return 0.68;
  if (c >= '0' && c <= '9') return 0.62;
  if (c === '-' || c === '>') return 0.5;
  return 0.57;
};
const measure: Measure = Object.assign(
  (text: string, f: Font): number => [...text].reduce((s, c) => s + em(c), 0) * f.size * (f.weight >= 600 ? 1.05 : 1),
  { metrics: (f: Font) => ({ asc: 0.97 * f.size, desc: 0.24 * f.size }) },
);

const laidOf = (model: Model, opts?: { previous?: Previous | null }): { laid: Laid; previous: Previous } => {
  const r = layoutModel(model, measure, opts);
  if ('refused' in r) throw new Error('refused: ' + r.refused);
  return r;
};
const SIX = ['textOverflow', 'wordOnNode', 'wordOnWord', 'lineThroughNode', 'lineThroughWord', 'outside'] as const;
const six = (c: Record<string, number>): number => SIX.reduce((s, k) => s + (c[k] ?? 0), 0);
const line = (c: Record<string, number>): string => Object.entries(c).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(' ') || 'none';

test('every sample lays out without a fault', () => {
  let slowest = { name: '', ms: 0 };
  for (const [name, text] of Object.entries(SAMPLES)) {
    const model = parse(text);
    const t0 = performance.now();
    const { laid } = laidOf(model);
    const ms = performance.now() - t0;
    if (ms > slowest.ms) slowest = { name, ms };
    const f = faults(laid, model, measure);
    console.log(`sample ${name}: ${ms.toFixed(1)} ms, ${laid.meta.family} ${laid.meta.dir ?? ''}, ${Math.round(laid.width)}x${Math.round(laid.height)}, faults ${line(f.counts)}`);
    assert.equal(six(f.counts), 0, `${name}: ${JSON.stringify(f.found)}`);
    assert.equal(f.counts.groupClash, 0, `${name} group clash: ${JSON.stringify(f.found.groupClash)}`);
  }
  console.log(`slowest sample: ${slowest.name} ${slowest.ms.toFixed(1)} ms`);
});

// Random graphs for the limits: names and words from a small vocabulary, seeded.
function rng(seed: number): () => number { let s = seed >>> 0; return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32); }
const WORDS = ['Core', 'Board', 'Record', 'Speech', 'Plan', 'Build', 'Site', 'Menu', 'Window', 'Agent', 'Terminal', 'Package', 'Review', 'Check', 'Release', 'Device', 'Settings', 'Proxy', 'Model', 'Cache'];
const VERBS = ['reads', 'writes', 'starts', 'asks', 'keeps', 'sends', 'shows', 'checks', 'waits for', 'opens'];
function randomGraph(kind: Kind, n: number, e: number, seed: number): string {
  const r = rng(seed);
  const pick = <T>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
  const names: string[] = [];
  while (names.length < n) {
    const k = 1 + Math.floor(r() * 3);
    const nm = Array.from({ length: k }, () => pick(WORDS)).join(' ') + ' ' + names.length;
    names.push(nm);
  }
  const lines = [`${kind} "Random ${n} by ${e}."`];
  const seen = new Set<string>();
  for (let i = 1; i < n; i++) { const j = Math.floor(r() * i); lines.push(`  "${names[j]}" -> "${names[i]}" : ${pick(VERBS)}`); seen.add(j + '>' + i); }
  let guard = 0;
  while (lines.length - 1 < e && guard++ < 1000) {
    const a = Math.floor(r() * n), b = Math.floor(r() * n);
    if (a === b || seen.has(a + '>' + b)) continue;
    seen.add(a + '>' + b);
    lines.push(`  "${names[a]}" -> "${names[b]}" : ${pick(VERBS)}`);
  }
  return lines.join('\n');
}

test('random graphs up to the limits lay out without a fault', () => {
  let laidCount = 0, refused = 0, slowest = 0, slowestName = '';
  const bad: string[] = [];
  for (const kind of ['states', 'architecture', 'flow'] as const) for (const n of [4, 6, 8, 10, 12, 14, 16, 20, 24, 30]) for (const f of [1, 1.4, 1.8]) {
    const e = Math.max(n - 1, Math.round(n * f));
    for (const seed of [1, 2, 3]) {
      const model = parse(randomGraph(kind, n, e, seed * 7919 + n * 31 + Math.round(f * 10)));
      const name = `${kind} ${n} nodes ${e} lines (${seed})`;
      const t0 = performance.now();
      const r = layoutModel(model, measure);
      const ms = performance.now() - t0;
      if ('refused' in r) {
        refused++;
        assert.ok(model.nodes.length > LIMITS.maxNodes || model.edges.length > LIMITS.maxEdges, `${name} refused within the limits`);
        continue;
      }
      laidCount++;
      if (ms > slowest) { slowest = ms; slowestName = name; }
      const c = faults(r.laid, model, measure).counts;
      if (six(c) > 0) bad.push(`${name}: ${line(c)}`);
    }
  }
  console.log(`random graphs: ${laidCount} laid out, ${refused} refused, slowest ${slowestName} ${slowest.toFixed(0)} ms, with faults: ${bad.length}`);
  for (const b of bad) console.log('  fault ' + b);
  assert.equal(laidCount, 270 - refused);
  assert.ok(laidCount > 0);
  assert.deepEqual(bad, []);
});

test('a diagram over the limits is refused with a sentence', () => {
  const nodes = (n: number): string => Array.from({ length: n }, (_, i) => `  Node ${i}`).join('\n');
  const many = layoutModel(parse('architecture "Too many."\n' + nodes(25)), measure);
  assert.deepEqual(many, { refused: 'This diagram holds 25 things and 0 lines; the app draws up to 24 things and 40 lines, so it reads best split into parts.' });
  const lines = Array.from({ length: 41 }, (_, i) => `  Node ${i % 10} -> Node ${(i + 1 + (i >= 10 ? 1 : 0) + Math.floor(i / 20)) % 10} : link ${i}`).join('\n');
  const model = parse('architecture "Too many lines."\n' + lines);
  assert.equal(model.edges.length, 41);
  assert.ok(model.nodes.length <= 24);
  const refused = layoutModel(model, measure);
  assert.deepEqual(refused, { refused: `This diagram holds ${model.nodes.length} things and 41 lines; the app draws up to 24 things and 40 lines, so it reads best split into parts.` });
  const fits = layoutModel(parse('architecture "Fits."\n' + nodes(24)), measure);
  assert.ok('laid' in fits);
});

test('a pinned node stays at its pin and nothing overlaps it', () => {
  for (const [name, { text, pins }] of Object.entries(PINNED)) {
    const first = laidOf(parse(text)).laid;
    const at = new Map(first.nodes.map((n) => [n.name, n]));
    const want = Object.entries(pins).map(([nm, [dx, dy]]) => ({ nm, x: Math.round(at.get(nm)!.x + dx), y: Math.round(at.get(nm)!.y + dy) }));
    const model = parse(text + '\n' + want.map((p) => `  pin "${p.nm}" at ${p.x} ${p.y}`).join('\n'));
    const { laid } = laidOf(model);
    const got = new Map(laid.nodes.map((n) => [n.name, n]));
    let worst = 0;
    for (const p of want) {
      const n = got.get(p.nm)!;
      assert.ok(n.pinned, `${name}: ${p.nm} is marked pinned`);
      worst = Math.max(worst, Math.hypot(n.x - laid.offset.x - p.x, n.y - laid.offset.y - p.y));
    }
    assert.ok(worst < 1e-6, `${name}: pin deviation ${worst}`);
    for (const a of laid.nodes) for (const b of laid.nodes) {
      if (a !== b && (a.pinned || b.pinned)) assert.ok(!overlaps(boxOf(a), boxOf(b)), `${name}: ${a.name} overlaps ${b.name}`);
    }
    console.log(`pins ${name}: deviation ${worst}, faults ${line(faults(laid, model, measure).counts)}`);
  }
});

const names = (laid: Laid): Map<string, { x: number; y: number }> => new Map(laid.nodes.map((n) => [n.name, { x: n.x, y: n.y }]));
function moves(a: Map<string, { x: number; y: number }>, b: Map<string, { x: number; y: number }>): { nodes: number; rawMean: number; rawMax: number; alignedMean: number; alignedMax: number } {
  const common = [...a.keys()].filter((k) => b.has(k));
  const d = common.map((k) => ({ dx: b.get(k)!.x - a.get(k)!.x, dy: b.get(k)!.y - a.get(k)!.y }));
  const mx = d.reduce((s, v) => s + v.dx, 0) / d.length, my = d.reduce((s, v) => s + v.dy, 0) / d.length;
  const raw = d.map((v) => Math.hypot(v.dx, v.dy)), aligned = d.map((v) => Math.hypot(v.dx - mx, v.dy - my));
  const mean = (xs: number[]): number => xs.reduce((s, v) => s + v, 0) / xs.length;
  return { nodes: common.length, rawMean: mean(raw), rawMax: Math.max(...raw), alignedMean: mean(aligned), alignedMax: Math.max(...aligned) };
}

// The PoC's stability mode measures how far the existing nodes move, by their mean and largest
// move, as they are and after taking out the move all of them share. Its worst measured values
// with the previous layout were a largest raw move of 105 px and a largest aligned move of 83 px.
const BOUND = { rawMax: 110, alignedMax: 90 };

test('adding one node or one edge moves the existing nodes little', () => {
  for (const [name, [before, after]] of Object.entries(PAIRS)) {
    const a = laidOf(parse(before));
    const afterModel = parse(after);
    const fresh = laidOf(afterModel);
    const hinted = laidOf(afterModel, { previous: JSON.parse(JSON.stringify(a.previous)) as Previous });
    const mf = moves(names(a.laid), names(fresh.laid)), mh = moves(names(a.laid), names(hinted.laid));
    const r1 = (x: number): number => Math.round(x * 10) / 10;
    console.log(`stability ${name}: fresh rawMax ${r1(mf.rawMax)} alignedMax ${r1(mf.alignedMax)} alignedMean ${r1(mf.alignedMean)}; hinted rawMax ${r1(mh.rawMax)} alignedMax ${r1(mh.alignedMax)} alignedMean ${r1(mh.alignedMean)} (${a.laid.meta.family} ${a.laid.meta.dir ?? ''} to ${hinted.laid.meta.family} ${hinted.laid.meta.dir ?? ''})`);
    assert.ok(mh.rawMax <= BOUND.rawMax, `${name}: largest move ${mh.rawMax}`);
    assert.ok(mh.alignedMax <= BOUND.alignedMax, `${name}: largest move after the shared move ${mh.alignedMax}`);
    assert.ok(mh.alignedMean <= mf.alignedMean + 0.5, `${name}: hinted ${mh.alignedMean} is no steadier than fresh ${mf.alignedMean}`);
    assert.equal(six(faults(hinted.laid, afterModel, measure).counts), 0);
  }
});

test('the same input gives the same coordinates, and the previous layout survives JSON', () => {
  for (const [name, text] of Object.entries(SAMPLES)) {
    const a = laidOf(parse(text)), b = laidOf(parse(text));
    assert.deepEqual(a.laid, b.laid, name);
    assert.deepEqual(a.previous, b.previous, name);
    assert.deepEqual(JSON.parse(JSON.stringify(a.previous)), a.previous, name);
  }
});

// “Two drawings”: who does what and how a choice was made.
const fit = (laid: Laid): number => laid.fit ?? 1;

test('every drawing of who does what and every choice lays out without a fault', () => {
  for (const [name, model] of [...Object.entries(LANES), ...Object.entries(CHOICES)]) {
    const { laid } = laidOf(model);
    const f = faults(laid, model, measure);
    console.log(`${model.kind} ${name}: ${Math.round(laid.width)}x${Math.round(laid.height)}${laid.fit ? ' shown at ' + laid.fit.toFixed(2) : ''}, faults ${line(f.counts)}`);
    assert.equal(six(f.counts), 0, `${name}: ${JSON.stringify(f.found)}`);
  }
});

test('who does what: one lane per actor, one column per position, a line turns only where the work passes on', () => {
  const model = LANES['how-a-part-gets-built']!;
  const { laid } = laidOf(model);
  assert.deepEqual(laid.lanes!.map((l) => [l.name, l.actor, l.agent ?? null]), [['You', 'person', null], ['Claude Code', 'agent', 'claude'], ['Codex', 'agent', 'codex'], ['Align52', 'app', null]]);
  const at = new Map(laid.nodes.map((n) => [n.name, n]));
  // Steps run left to right in order; a lane holds its steps on one height.
  const xs = model.nodes.map((n) => at.get(n.name)!.x);
  assert.deepEqual(xs, [...xs].sort((a, b) => a - b));
  assert.equal(at.get('States the aim')!.y, at.get('Answers')!.y);
  assert.equal(at.get('Raises points')!.y, at.get('Builds it')!.y);
  for (const n of laid.nodes) {
    const lane = laid.lanes![n.lane!]!;
    assert.ok(n.y - n.h / 2 >= lane.top && n.y + n.h / 2 <= lane.top + lane.h, n.name + ' stands outside its lane');
  }
  // Every line has its words beside it, none on a step; a handover turns once with rounded elbows, a straight one none.
  for (const e of laid.edges) {
    const quads = e.segs.filter((s) => s.t === 'Q').length;
    const same = at.get(laid.nodes.find((n) => n.id === e.from)!.name)!.y === laid.nodes.find((n) => n.id === e.to)!.y;
    assert.equal(quads, same ? 0 : 2, e.from + '>' + e.to);
  }
  const words = laid.edges.find((e) => e.label)!;
  assert.deepEqual(words.label!.lines, ['4 points']);
});

test('steps that happen together share a column', () => {
  const { laid } = laidOf(LANES['together-and-words']!);
  const at = new Map(laid.nodes.map((n) => [n.name, n]));
  assert.equal(at.get('Runs the checks')!.x, at.get('Writes the notes')!.x);
  assert.equal(at.get('Reads the notes')!.x, at.get('Publishes')!.x);
  assert.ok(at.get('Runs the checks')!.y !== at.get('Writes the notes')!.y);
  assert.equal(laid.edges.filter((e) => e.label).length, 3, 'every handover keeps its words');
});

test('a drawing too wide narrows its gaps, then its steps, then is shown smaller, and never wraps', () => {
  const { laid } = laidOf(LANES['wide']!);
  const rows = new Set(laid.nodes.map((n) => n.lane));
  assert.equal(rows.size, 4, 'the steps stay in their four lanes');
  const columns = [...new Set(laid.nodes.map((n) => Math.round(n.x)))];
  assert.equal(columns.length, 14, 'one column per position');
  assert.ok(laid.width * fit(laid) <= LANES_MAX.width + 12 + 0.5, 'wider than its widest width: ' + laid.width * fit(laid));
  const narrow = laidOf(LANES['how-a-part-gets-built']!).laid;
  assert.equal(narrow.fit, undefined, 'a drawing that fits is shown at its own size');
  const card = laid.nodes[0]!.w, natural = narrow.nodes[0]!.w;
  assert.ok(card <= natural, 'the steps did not narrow');
});

test('how a choice was made: the question, its options in order down one trunk, the one taken carrying its ground', () => {
  const model = CHOICES['when-the-core-exits']!;
  const { laid } = laidOf(model);
  const [q, ...options] = laid.nodes;
  assert.ok(q!.question && !options.some((o) => o.question));
  const ys = options.map((o) => o.y);
  assert.deepEqual(ys, [...ys].sort((a, b) => a - b), 'the options stand in the order written');
  assert.ok(options.every((o) => o.w === options[0]!.w && o.x === options[0]!.x), 'the options are one width under each other');
  const taken = options.filter((o) => o.taken);
  assert.equal(taken.length, 1);
  assert.deepEqual(taken[0]!.ground!.lines, ['Proven by core/src/serve.rs:20']);
  assert.ok(options.filter((o) => !o.taken).every((o) => o.caption && !o.ground), 'every option not taken keeps its words and no ground');
  // One line per option, all from one point at the question's foot.
  assert.equal(laid.edges.length, options.length);
  const starts = new Set(laid.edges.map((e) => Math.round(e.segs[0]!.x) + ',' + Math.round(e.segs[0]!.y)));
  assert.equal(starts.size, 1);
  for (const e of laid.edges) assert.ok(e.segs.every((s) => s.t !== 'C'), 'a line with a curve');
});

// Random drawings up to the limits, seeded.
function randomLanes(seed: number, lanes: number, steps: number): Model {
  const r = rng(seed);
  const who = ['You', 'Claude Code', 'Codex', 'Align52', 'Antigravity', 'The release server', 'GitHub Actions', 'OpenCode'].slice(0, lanes);
  const list: [string, string, string?, boolean?][] = [];
  let prev: string[] = [];
  for (let i = 0; i < steps; i++) {
    const together = i > 0 && r() < 0.25 && prev.length < lanes;
    const free = together ? who.filter((w) => !prev.includes(w)) : who;
    const by = free[Math.floor(r() * free.length)]!;
    const k = 1 + Math.floor(r() * 4);
    const name = Array.from({ length: k }, () => WORDS[Math.floor(r() * WORDS.length)]!.toLowerCase()).join(' ') + ' ' + i;
    list.push([by, name[0]!.toUpperCase() + name.slice(1), r() < 0.5 ? 'in the ' + WORDS[Math.floor(r() * WORDS.length)]!.toLowerCase() : undefined, together]);
    prev = together ? [...prev, by] : [by];
  }
  const model = lanesModel('Random ' + seed, list);
  // Words on some handovers, between a step and one of the next column.
  const words: [string, string, string][] = [];
  for (const e of model.edges) if (r() < 0.3) words.push([model.nodes.find((n) => n.id === e.from)!.name, model.nodes.find((n) => n.id === e.to)!.name, VERBS[Math.floor(r() * VERBS.length)]!]);
  return lanesModel('Random ' + seed, list, words);
}
function randomChoice(seed: number, count: number): Model {
  const r = rng(seed);
  const phrase = (n: number) => Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]!.toLowerCase()).join(' ');
  const taken = Math.floor(r() * count);
  const options = Array.from({ length: count }, (_, i): [string, string?, string?] => [
    'Option ' + phrase(1 + Math.floor(r() * 12)), r() < 0.7 ? 'It would ' + phrase(2 + Math.floor(r() * 20)) + '.' : undefined,
    i === taken ? (r() < 0.5 ? 'Proven by core/src/' + phrase(1).replace(/ /g, '-') + '.rs:' + (1 + i) : 'You said “' + phrase(3 + Math.floor(r() * 30)) + '”') : undefined]);
  return choiceModel('Which ' + phrase(1 + Math.floor(r() * 10)) + '?', options);
}

test('random drawings of who does what and random choices up to the limits lay out without a fault', () => {
  const bad: string[] = [];
  let n = 0, slowest = 0;
  for (const lanes of [1, 2, 3, 4, 6, 8]) for (const steps of [1, 3, 6, 10, 16, 24]) for (const seed of [1, 2, 3]) {
    const model = randomLanes(seed * 131 + lanes * 7 + steps, lanes, steps);
    const t0 = performance.now();
    const r = layoutModel(model, measure);
    slowest = Math.max(slowest, performance.now() - t0);
    if (!('laid' in r)) throw new Error('refused within the limits: ' + r.refused);
    n++;
    const c = faults(r.laid, model, measure).counts;
    if (six(c) > 0) bad.push(`lanes ${lanes} steps ${steps} (${seed}): ${line(c)}`);
    assert.ok(r.laid.width * (r.laid.fit ?? 1) <= LANES_MAX.width + 12 + 0.5, 'wider than the widest width');
  }
  for (const count of [2, 3, 5, 8, 10]) for (const seed of [1, 2, 3, 4, 5]) {
    const model = randomChoice(seed * 17 + count, count);
    const r = layoutModel(model, measure);
    if (!('laid' in r)) throw new Error('refused within the limits: ' + r.refused);
    n++;
    const c = faults(r.laid, model, measure).counts;
    if (six(c) > 0) bad.push(`choice ${count} (${seed}): ${line(c)}`);
  }
  console.log(`random two drawings: ${n} laid out, slowest ${slowest.toFixed(0)} ms, with faults: ${bad.length}`);
  for (const b of bad) console.log('  fault ' + b);
  assert.deepEqual(bad, []);
});

test('a drawing of who does what or a choice over its limits is refused with a sentence', () => {
  assert.deepEqual(layoutModel(randomLanes(9, 8, 25), measure), { refused: 'This drawing holds 25 steps in 8 lanes; the app draws up to 24 steps in 8 lanes, so it reads best split into parts.' });
  const nine = lanesModel('Nine', Array.from({ length: 9 }, (_, i): [string, string] => ['Service ' + i, 'Step ' + i]));
  assert.deepEqual(layoutModel(nine, measure), { refused: 'This drawing holds 9 steps in 9 lanes; the app draws up to 24 steps in 8 lanes, so it reads best split into parts.' });
  const many = choiceModel('Which?', Array.from({ length: 11 }, (_, i): [string] => ['Option ' + i]));
  assert.deepEqual(layoutModel(many, measure), { refused: 'This choice weighs 11 options; the app draws up to 10, so it reads best split into parts.' });
});

test('the same drawing of who does what or choice gives the same coordinates', () => {
  for (const model of [...Object.values(LANES), ...Object.values(CHOICES)]) assert.deepEqual(laidOf(model).laid, laidOf(model).laid);
});

// A flow's names: whole words in one row, the letter where they stand in columns.
const LONG = ['Ask the stage manager whether every cue of the second act is ready to run tonight', 'Reconfigure the rehearsal timer settings for the whole touring company before the dress rehearsal', 'Verify', 'Synchronisation of everything the company keeps in its shared calendars and desk notes today'];
const flowOf = (n: number): Model => parse('flow "Names."\n' + Array.from({ length: n }, (_, i) => '  ' + LONG[i % LONG.length] + ' ' + (i + 1)).join('\n'));

test('a name too long for two lines is cut after a whole word, or at the letter where steps stand in columns', () => {
  const f = FONTS.step, limit = 120, name = 'Reconfigure the rehearsal timer settings completely';
  const words = twoLines(name, f, limit, measure);
  const letters = twoLines(name, f, limit, measure, true);
  assert.equal(words.length, 2);
  assert.ok(words[1]!.endsWith('…') && name.split(' ').some((w) => w === words[1]!.slice(0, -1).split(' ').at(-1)), 'the whole-word cut ends in a whole word: ' + words[1]);
  assert.equal(letters.length, 2);
  assert.ok(letters.every((l) => measure(l, f) <= limit), 'a line is wider than the card: ' + letters);
  assert.equal(letters.join(' ').split('…').length - 1, 1, 'cut once');
  const tail = letters[1]!.slice(0, -1);
  assert.ok(!name.split(' ').includes(tail.split(' ').at(-1)!) || name.endsWith(tail), 'the letter cut ends inside a word: ' + letters[1]);
  assert.ok(measure(tail + name[name.indexOf(tail) + tail.length]! + '…', f) > limit, 'the letter cut leaves room for another letter: ' + letters[1]);
  assert.ok(measure(letters[1]!, f) > measure(words[1]!, f), 'the letter cut fills the line further than the word cut');
  // A name that fits in two lines is not cut in either way, and a word wider than the card is cut at its letters.
  assert.deepEqual(twoLines('Check the desk', f, limit, measure, true), twoLines('Check the desk', f, limit, measure));
  const one = twoLines('Synchronisation-of-everything-at-once-today and then some more words after it for the lines', f, limit, measure, true);
  assert.deepEqual([one.length, one.every((l) => measure(l, f) <= limit), one.at(-1)!.endsWith('…')], [1, true, true]);
});

test('a flow of ten steps cuts at whole words; eleven wrap into rows and cut at the letter, and neither overflows a card or shows a fault', () => {
  for (const n of [ROW_MAX, ROW_MAX + 1, 14]) {
    const model = flowOf(n), { laid } = laidOf(model);
    const cut = laid.nodes.flatMap((x) => x.lines).filter((l) => l.endsWith('…'));
    assert.ok(cut.length > 0, n + ' steps: no name is cut');
    const ends = cut.map((l) => l.slice(0, -1).split(' ').at(-1)!);
    const inWords = ends.every((e) => LONG.some((nm) => nm.split(' ').concat(String(n)).includes(e)));
    assert.equal(!inWords, n > ROW_MAX, n + ' steps: ' + (n > ROW_MAX ? 'a name in columns is cut at a word' : 'a name in one row is cut inside a word') + ' ' + cut.join(' | '));
    for (const x of laid.nodes) for (const l of x.lines) assert.equal(l.split('…').length - 1, l.endsWith('…') ? 1 : 0, 'cut twice: ' + l);
    assert.equal(six(faults(laid, model, measure).counts), 0, n + ' steps: ' + JSON.stringify(faults(laid, model, measure).found));
  }
});
