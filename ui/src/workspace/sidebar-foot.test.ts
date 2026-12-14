// The sidebar's foot (sidebar-foot.ts): one ring per agent with a weekly reading, each with the hint its key shows, and
// the words for the sessions that wait on the person. Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentLimits, UsageLimit } from '../../../core/proto/protocol.ts';
import { footRings, waitHint, waitWords } from './sidebar-foot.ts';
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

test('the foot says how many sessions wait, and its hint names the one or counts them', () => {
  assert.equal(waitWords(1), '1 waits');
  assert.equal(waitWords(3), '3 wait');
  assert.equal(waitHint(['Fix the cart total']), 'Fix the cart total waits on you');
  assert.equal(waitHint(['Fix the cart total', 'Check the address form', 'Speed up the tests']), '3 sessions wait on you');
});
