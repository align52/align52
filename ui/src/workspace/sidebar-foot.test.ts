// The sidebar's foot (sidebar-foot.ts): one ring per agent with a weekly reading, each with the hint its key shows, and
// the words for the sessions that wait on the person. Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentLimits, UsageLimit } from '../../../core/proto/protocol.ts';
import { CLOSE_KEY, MORE_KEY, RING_KEY, foldLines, footFit, footRings, waitHint, waitWords } from './sidebar-foot.ts';
import { DAY, HOUR, MINUTE } from './statistics-usage.ts';

const plain = (s: string) => s.replace(/ /g, ' ');
const AT = Date.parse('2026-12-14T16:40Z');
const used = (kind: UsageLimit['kind'], name: string, percent: number, resets: number | null): UsageLimit =>
  ({ kind, name, state: { state: 'used', percent, resets }, read: AT, source: 'get_usage' });
const agent = (id: string, windows: UsageLimit[], extra: Partial<AgentLimits> = {}): AgentLimits =>
  ({ agent: id, plan: null, limited: true, reading: false, provider: null, windows, ...extra });
const shown = (limits: AgentLimits[] | undefined, zone = 0) =>
  footRings(limits, AT, zone).map((r) => ({ ...r, lines: r.lines.map(plain) }));

test('one ring per agent with a weekly reading, filled to the share of the week used, with the week and the five hours in its hint', () => {
  const limits = [
    agent('claude', [
      used('five_hour', 'five_hour', 67, AT + 2 * HOUR),
      used('weekly', 'seven_day', 59, AT + 6 * DAY + 8 * HOUR),
      used('model', 'Fable', 22, null),
    ], { plan: 'max' }),
    agent('codex', [used('weekly', 'codex', 34.26, null)]),
  ];
  assert.deepEqual(shown(limits), [
    { agent: 'claude', name: 'Claude Code', used: 59, lines: ['Weekly 59 % · resets 21 Dec 00:40', 'Five hours 67 % · resets 18:40'] },
    { agent: 'codex', name: 'Codex', used: 34.26, lines: ['Weekly 34.3 %'] },
  ]);
  // The resets are said in the zone of the person's clock, as the Limits panel says them.
  assert.deepEqual(shown(limits, 60)[0]!.lines, ['Weekly 59 % · resets 21 Dec 01:40', 'Five hours 67 % · resets 19:40']);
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

test('an agent whose figures are being read for the first time has an empty ring that says so; one known to have no limits has none', () => {
  assert.deepEqual(shown([agent('claude', [], { limited: null, reading: true })]), [
    { agent: 'claude', name: 'Claude Code', used: null, lines: ['Reading the figures'] },
  ]);
  assert.deepEqual(shown([agent('claude', [], { limited: false, reading: true })]), []);
  // Read again, an agent known to have only a five-hour window gets no empty ring that leaves when the read ends.
  assert.deepEqual(shown([agent('codex', [used('five_hour', 'codex', 42, AT + HOUR)], { reading: true })]), []);
  // A reading under way keeps the last figure in its ring.
  assert.deepEqual(shown([agent('claude', [used('weekly', 'seven_day', 12, AT + 3 * DAY)], { reading: true })]).map((r) => r.used), [12]);
});

test('a ring is never more than full, takes the first of several weekly windows, and names an added agent as the person does', () => {
  const rings = footRings([
    agent('claude', [used('weekly', 'seven_day', 104, AT + 30 * MINUTE), used('weekly', 'seven_day_overflow', 3, AT + DAY)]),
    agent('a1b2', [used('weekly', 'week', 0, AT + 2 * DAY)]),
  ], AT, 0, (id) => (id === 'a1b2' ? 'My agent' : 'Claude Code'));
  assert.deepEqual(rings.map((r) => [r.name, r.used, r.lines.map(plain)]), [
    ['Claude Code', 100, ['Weekly 104 % · resets 17:10']],
    ['My agent', 0, ['Weekly 0 % · resets 16 Dec 16:40']],
  ]);
});

// The narrowest sidebar (tokens.css --side-w 224 px, less its 1 px edge): 223 less the foot's padding (12 + 6), Settings
// (28) and the gap before it (6) leaves 171 px for the rings and the waits key.
const ROOM = 223 - 18 - 28 - 6;
test('the foot keeps to one row: the rings stand closer first, then the waits key shows its count, then the last rings fold', () => {
  // Two rings and nothing waiting: as they are.
  assert.deepEqual(footFit(2, ROOM, null), { close: false, short: false, shown: 2 });
  // All five agents the app knows with "3 wait" (47 px with its gap as Edge draws it): the rings close.
  assert.deepEqual(footFit(5, ROOM, [47, 21]), { close: true, short: false, shown: 5 });
  // At the large text size (52 px) or with longer words: the count alone, all five rings, no "+N".
  assert.deepEqual(footFit(5, ROOM, [52, 22]), { close: true, short: true, shown: 5 });
  assert.deepEqual(footFit(5, ROOM, [60, 29]), { close: true, short: true, shown: 5 });
  // Six rings and nothing waiting fit as they are; seven close; eight fold the last three into "+3", never a second row.
  assert.deepEqual(footFit(6, ROOM, null), { close: false, short: false, shown: 6 });
  assert.deepEqual(footFit(7, ROOM, null), { close: true, short: false, shown: 7 });
  assert.deepEqual(footFit(8, ROOM, null), { close: true, short: false, shown: 5 });
  assert.deepEqual(footFit(8, ROOM, [55, 27]), { close: true, short: true, shown: 4 });
  // Whatever the count, what is drawn fits the room: the rings shown and the "+N" key; up to five, every ring.
  for (let n = 1; n <= 12; n++)
    for (const waits of [null, [55, 27] as const, [66, 37] as const]) {
      const fit = footFit(n, ROOM, waits);
      const width = fit.shown * (fit.close ? CLOSE_KEY : RING_KEY) + (fit.shown < n ? MORE_KEY : 0) + (waits ? waits[fit.short ? 1 : 0] : 0);
      assert.ok(width <= ROOM, `${n} rings ${waits ? 'and waits ' : ''}take ${width} of ${ROOM} px`);
      if (n <= 5) assert.equal(fit.shown, n, `${n} rings: all of the known agents are drawn, no "+N"`);
      assert.ok(fit.shown >= 1);
    }
});

test('the "+N" key names each folded agent with its weekly reading', () => {
  const rings = shown([agent('opencode', [used('weekly', 'week', 12, null)]), agent('pi', [used('weekly', 'week', 40.5, null)])]);
  assert.deepEqual(foldLines(rings).map(plain), ['OpenCode · Weekly 12 %', 'Pi · Weekly 40.5 %']);
});

test('the foot says how many sessions wait, and its hint names the one or counts them', () => {
  assert.equal(waitWords(1), '1 waits');
  assert.equal(waitWords(3), '3 wait');
  assert.equal(waitHint(['Fix the cart total']), 'Fix the cart total waits on you');
  assert.equal(waitHint(['Fix the cart total', 'Check the address form', 'Speed up the tests']), '3 sessions wait on you');
});
