// The sidebar's foot (sidebar-foot.ts): one ring per agent with a known weekly figure, each with the card its key shows, and
// how the foot keeps to its one row. Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentLimits, UsageLimit } from '../../../core/proto/protocol.ts';
import { CLOSE_KEY, MORE_KEY, RING_KEY, foldLines, footFit, footRings, ringWords } from './sidebar-foot.ts';
import { DAY, HOUR, MINUTE } from './statistics-usage.ts';

const plain = (s: string) => s.replace(/ /g, ' ');
const AT = Date.parse('2026-12-14T16:40Z');
const used = (kind: UsageLimit['kind'], name: string, percent: number, resets: number | null): UsageLimit =>
  ({ kind, name, state: { state: 'used', percent, resets }, read: AT, source: 'get_usage' });
const agent = (id: string, windows: UsageLimit[], extra: Partial<AgentLimits> = {}): AgentLimits =>
  ({ agent: id, plan: null, limited: true, reading: false, provider: null, windows, ...extra });
const shown = (limits: AgentLimits[] | undefined, zone = 0) =>
  footRings(limits, AT, zone).map(({ agent, name, used, lines }) => ({ agent, name, used, lines: lines.map(plain) }));

test('one ring per agent with a known weekly figure, filled to the share of the week used, its card the week first and then every other known limit', () => {
  const limits = [
    agent('claude', [
      used('five_hour', 'five_hour', 67, AT + 2 * HOUR),
      used('weekly', 'seven_day', 59, AT + 6 * DAY + 8 * HOUR),
      used('model', 'Fable', 22, null),
    ], { plan: 'max' }),
    agent('codex', [used('weekly', 'codex', 34.26, null)]),
  ];
  assert.deepEqual(shown(limits), [
    { agent: 'claude', name: 'Claude Code', used: 59, lines: ['Weekly 59 % · resets 21 Dec 00:40', 'Five hours 67 % · resets 18:40', 'Fable 22 %'] },
    { agent: 'codex', name: 'Codex', used: 34.26, lines: ['Weekly 34.3 %'] },
  ]);
  // The resets are said in the zone of the person's clock, as the Limits panel says them.
  assert.deepEqual(shown(limits, 60)[0]!.lines, ['Weekly 59 % · resets 21 Dec 01:40', 'Five hours 67 % · resets 19:40', 'Fable 22 %']);
  // The card: the week as its main line, then the others under their own names, a model's own week among them.
  const [claude] = footRings(limits, AT, 0);
  assert.deepEqual([claude!.week.label, plain(claude!.week.percent), claude!.week.resets], ['Weekly', '59 %', '21 Dec 00:40']);
  assert.deepEqual(claude!.others.map((o) => [o.label, plain(o.percent), o.resets]), [['Five hours', '67 %', '18:40'], ['Fable', '22 %', null]]);
  assert.equal(plain(ringWords(claude!)), 'Claude Code: Weekly 59 % · resets 21 Dec 00:40; Five hours 67 % · resets 18:40; Fable 22 %. Opens Statistics.');
  // Each limit carries what its meter draws, as Statistics' Limits panel draws it: the share used, and no split the
  // service did not give.
  assert.deepEqual([claude!.week, ...claude!.others].map((l) => [l.used, l.here, l.elsewhere]), [[59, undefined, undefined], [67, undefined, undefined], [22, undefined, undefined]]);
});

test('a card\'s meter splits this device from elsewhere where the service tells them apart, as the Limits panel does', () => {
  const [ring] = footRings([agent('claude', [{ ...used('weekly', 'seven_day', 59, null), elsewhere: 20 }])], AT, 0);
  assert.deepEqual([ring!.week.used, ring!.week.here, ring!.week.elsewhere], [59, 39, 20]);
});

test('an agent without a weekly reading has no ring: an API key, a window the provider does not have, a figure nobody knows', () => {
  assert.deepEqual(shown([
    agent('claude', [], { limited: false }),
    agent('codex', [used('five_hour', 'codex', 42, AT + HOUR)]),
    agent('agy', [{ kind: 'weekly', name: 'weekly', state: { state: 'absent' }, read: AT, source: 'get_usage' }]),
    agent('pi', [{ kind: 'weekly', name: 'weekly', state: { state: 'unknown', why: 'The agent named no share used.' }, read: AT, source: 'rollout' }]),
  ]), []);
  // No agent with a reading, and no answer yet: the foot draws its Statistics key instead.
  assert.deepEqual(shown([]), []);
  assert.deepEqual(shown(undefined), []);
});

test('a ring stands only for a known weekly figure: none while the first figures are read, and no line without a figure', () => {
  // One agent's figure known, another's not yet: one ring, no placeholder.
  assert.deepEqual(shown([
    agent('claude', [used('weekly', 'seven_day', 59, null)]),
    agent('codex', [], { limited: null, reading: true }),
  ]).map((r) => r.agent), ['claude']);
  assert.deepEqual(shown([agent('claude', [], { limited: null, reading: true })]), []);
  assert.deepEqual(shown([agent('claude', [], { limited: false, reading: true })]), []);
  // Read again, an agent known to have only a five-hour window gets no ring.
  assert.deepEqual(shown([agent('codex', [used('five_hour', 'codex', 42, AT + HOUR)], { reading: true })]), []);
  // A reading under way keeps the last figure in its ring.
  assert.deepEqual(shown([agent('claude', [used('weekly', 'seven_day', 12, AT + 3 * DAY)], { reading: true })]).map((r) => r.used), [12]);
  // A five-hour window whose figure is unknown adds no line to the hint; a figure that is not a number makes no ring.
  assert.deepEqual(shown([agent('claude', [
    used('weekly', 'seven_day', 59, null),
    { kind: 'five_hour', name: 'five_hour', state: { state: 'unknown', why: 'No figure.' }, read: AT, source: 'get_usage' },
  ])]).map((r) => r.lines), [['Weekly 59 %']]);
  assert.deepEqual(shown([agent('claude', [used('weekly', 'seven_day', Number.NaN, null)])]), []);
});

test('a ring is never more than full, takes the first of several weekly windows, and names an added agent as the person does', () => {
  const rings = footRings([
    agent('claude', [used('weekly', 'seven_day', 104, AT + 30 * MINUTE), used('weekly', 'seven_day_overflow', 3, AT + DAY)]),
    agent('a1b2', [used('weekly', 'week', 0, AT + 2 * DAY)]),
  ], AT, 0, (id) => (id === 'a1b2' ? 'My agent' : 'Claude Code'));
  assert.deepEqual(rings.map((r) => [r.name, r.used, r.lines.map(plain)]), [
    // The second weekly window is another limit in the card, under the name the service gives it.
    ['Claude Code', 100, ['Weekly 104 % · resets 17:10', 'Weekly seven_day_overflow 3 % · resets 15 Dec 16:40']],
    ['My agent', 0, ['Weekly 0 % · resets 16 Dec 16:40']],
  ]);
});

// The narrowest sidebar (tokens.css --side-w 224 px, less its 1 px edge): 223 less the foot's padding (12 + 6), Settings
// (28) and the gap before it (6) leaves 171 px for the rings.
const ROOM = 223 - 18 - 28 - 6;
test('the foot keeps to one row: the rings stand closer first, then the last rings fold', () => {
  // Two rings: as they are; all five agents the app knows and a sixth: as they are.
  assert.deepEqual(footFit(2, ROOM), { close: false, shown: 2 });
  assert.deepEqual(footFit(5, ROOM), { close: false, shown: 5 });
  assert.deepEqual(footFit(6, ROOM), { close: false, shown: 6 });
  // Seven close; eight fold the last three into "+3", never a second row.
  assert.deepEqual(footFit(7, ROOM), { close: true, shown: 7 });
  assert.deepEqual(footFit(8, ROOM), { close: true, shown: 5 });
  // A narrower room, as the large text size leaves it, closes the five.
  assert.deepEqual(footFit(5, 130), { close: true, shown: 5 });
  // Whatever the count, what is drawn fits the room: the rings shown and the "+N" key; up to five, every ring.
  for (let n = 1; n <= 12; n++) {
    const fit = footFit(n, ROOM);
    const width = fit.shown * (fit.close ? CLOSE_KEY : RING_KEY) + (fit.shown < n ? MORE_KEY : 0);
    assert.ok(width <= ROOM, `${n} rings take ${width} of ${ROOM} px`);
    if (n <= 5) assert.equal(fit.shown, n, `${n} rings: all of the known agents are drawn, no "+N"`);
    assert.ok(fit.shown >= 1);
  }
});

test('the "+N" key names each folded agent with its weekly reading', () => {
  const rings = shown([agent('opencode', [used('weekly', 'week', 12, null)]), agent('pi', [used('weekly', 'week', 40.5, null)])]);
  assert.deepEqual(foldLines(rings).map(plain), ['OpenCode · Weekly 12 %', 'Pi · Weekly 40.5 %']);
});