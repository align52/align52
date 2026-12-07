import { historyBucketAt, historyMask, historySpan, monthPeriod, type Range } from './statistics-data.ts';
import { CELL } from '../kit/dither.ts';
// The Statistics windows' reading of `usage.read` (statistics-read.ts): figures in words, limits as meters, lanes.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentLimits, UsageNow, UsageSession, UsageView } from '../../../core/proto/protocol.ts';
import { DAY, HOUR, MINUTE, dayStartAt, lanes, meters, perDay, percent, periodDays, periodWords, reportsSubAgents, share, shortWords, subAgentsKnown, tokens } from './statistics-read.ts';

// Figures keep their unit on their line with a no-break space; the assertions read it as a plain space.
const plain = (v: unknown) => (v === undefined ? v : JSON.parse(JSON.stringify(v).replace(/\u00a0/g, ' ')));
const deepEqual = assert.deepEqual, equal = assert.equal;
Object.assign(assert, { deepEqual: (a: unknown, b: unknown, m?: string) => deepEqual(plain(a), b, m), equal: (a: unknown, b: unknown, m?: string) => equal(typeof a === 'string' ? plain(a) : a, b, m) });
const T = (total: number) => ({ input: total, output: null, cache_read: null, cache_write: null, reasoning: null, total });

test('a count reads short in a row and whole where it stands alone; a share never reads as a zero it is not', () => {
  assert.deepEqual([954, 9_528, 12_400, 4_210_000, 38_000_000, 2_945_000_000].map(tokens), ['954', '9.5 k', '12 k', '4.2 M', '38 M', '2,945 M']);
  assert.deepEqual([24.94, 17, 1.2].map(percent), ['24.9 %', '17 %', '1.2 %']);
  assert.equal(share(1, 1000), 'under 1 %');
  assert.equal(share(58, 100), '58 %');
  assert.equal(share(0, 100), '0 %');
});

test('a limit is a meter with its reset and the time gone; an absent window is absent and an unknown one says why', () => {
  const at = Date.parse('2026-12-02T14:40:00Z');
  const l: AgentLimits = { agent: 'claude', plan: 'max', limited: true, reading: false, provider: null, windows: [
    { kind: 'five_hour', name: 'five_hour', state: { state: 'absent' }, read: at, source: 'get_usage' },
    { kind: 'weekly', name: 'seven_day', state: { state: 'used', percent: 24.9, resets: at + 5 * DAY }, read: at, source: 'get_usage' },
    { kind: 'model', name: 'Fable', state: { state: 'used', percent: 17, resets: null }, read: at, source: 'get_usage' },
    { kind: 'spend', name: 'spend', state: { state: 'absent' }, read: at, source: 'get_usage' },
    { kind: 'other', name: 'bucket', state: { state: 'unknown', why: 'The agent named no share used.' }, read: at, source: 'get_usage' },
  ] };
  const m = meters(l, at);
  assert.deepEqual(m.map((x) => [x.label, x.value, x.state]), [
    ['Weekly', '24.9 %', 'used'], ['Fable', '17 %', 'used'], ['bucket', 'unknown', 'unknown'],
  ]);
  assert.ok(Math.abs(m[0]!.elapsed! - 2 / 7) < 1e-9);
  assert.equal(m[0]!.span, 'of the week');
  assert.equal(m[0]!.resets, at + 5 * DAY);
  assert.equal(m[1]!.elapsed, undefined, 'a model window of unknown length has no time gone');
  assert.equal(m[2]!.words, 'The agent named no share used.');
  assert.equal(m[2]!.fraction, undefined);

  const spend = l.windows.find(w => w.kind === 'spend')!;
  const credits = (state: typeof spend.state) => meters({ ...l, windows: [{ ...spend, state }] }, at);
  assert.deepEqual(credits({ state: 'absent' }), []);
  const [used] = credits({ state: 'used', percent: 0, resets: null });
  assert.deepEqual([used!.label, used!.value, used!.fraction], ['Usage credits', '0 %', 0]);
  const [on] = credits({ state: 'unknown', why: 'On' });
  assert.deepEqual([on!.label, on!.words, on!.fraction ?? null], ['Usage credits', 'On', null]);
});

const view = (o: Partial<UsageView>): UsageView => ({ read: 1, reading: false, sources: [{ agent: 'claude', tokens: 'measured', turns: true, limits: 'measured', note: null, sub_agents: 'measured', short: false },
  { agent: 'codex', tokens: 'measured', turns: true, limits: 'measured', note: null, sub_agents: 'measured', short: false }, { agent: 'agy', tokens: 'measured', turns: true, limits: 'measured', note: 'short', sub_agents: 'unknown', short: true }],
limits: [], days: [], sessions: [], period: { from: '2026-11-26', to: '2026-12-02' }, now: [], projects: [], project: null, ...o });

test('recorded tokens are grouped by day and agent over the period', () => {
  assert.equal(periodDays({ from: '2026-11-26', to: '2026-12-02' }).length, 7);
  assert.equal(periodWords({ from: '2026-11-24', to: '2026-11-30' }), '24 to 30 November');
  assert.equal(periodWords({ from: '2026-11-26', to: '2026-12-02' }), '26 November to 2 December');
  const d = (day: string, agent: string, total: number, sub = 0, project: string | null = 'p') => ({ day, agent, model: null, project, tokens: T(total), sub_agents: T(sub), known: 'measured' as const });
  const v = view({ days: [d('2026-11-25', 'claude', 99), d('2026-11-26', 'codex', 300), d('2026-11-26', 'claude', 100, 60), d('2026-12-02', 'claude', 50, 0, 'q'), d('2026-12-02', 'agy', 10)] });
  const all = perDay(v);
  assert.deepEqual(all.agents.map((a) => [a.agent, a.tokens, a.sub]), [['claude', 150, 60], ['codex', 300, 0], ['agy', 10, 0]], 'a day before the period is left out');
  assert.equal(all.days[0]!.total, 400);
  assert.equal(all.max, 400);
  assert.deepEqual(perDay(v, 'q').agents.map((a) => a.agent), ['claude']);
});

test('what the service says of a source decides the words: sub-agents reported or not, a count that can run short, and why no line is in a part', () => {
  const v = view({});
  assert.deepEqual(['claude', 'codex', 'agy', 'unlisted'].map((a) => [reportsSubAgents(v, a), subAgentsKnown(v, a)]), [[true, 'measured'], [true, 'measured'], [false, 'unknown'], [false, 'unknown']]);
  assert.deepEqual(['claude', 'agy', 'unlisted'].map((a) => shortWords(v, a) ?? null), [null, 'can be short', null]);
  const other = view({ sources: [{ ...v.sources[0]!, agent: 'agy', sub_agents: 'estimated', short: false }, { ...v.sources[2]!, agent: 'claude' }] });
  assert.deepEqual([reportsSubAgents(other, 'agy'), reportsSubAgents(other, 'claude'), shortWords(other, 'agy') ?? null, shortWords(other, 'claude')], [true, false, null, 'can be short'], 'the words follow the field, never the agent');
});

test("today's lanes: one per session, stretches named by the part written most, waits, and what runs now reaching now", () => {
  const day = Date.parse('2026-12-02T00:00:00Z'), at = day + 14 * HOUR + 40 * MINUTE, m = (h: number, min = 0) => day + h * HOUR + min * MINUTE;
  const turn = (from: number, to: number, total: number, writes: [number, string | null, 'session' | 'time'][] = [], sub = false) =>
    ({ time: from, end: to, model: null, sub_agent: sub, tokens: T(total), writes: writes.map(([time, part, joined]) => ({ time, part, joined })) });
  const s = (session: string, agent: string, turns: ReturnType<typeof turn>[], waits: UsageSession['waits'] = []): UsageSession => ({ agent, session, terminal: null, folder: null, project: 'p', models: [],
    first: turns[0]!.time, last: turns.at(-1)!.end, tokens: T(0), sub_agents: T(0), agent_cost_usd: null, known: 'measured', note: null, unread: 0, read: 0, turns, more_turns: 0, waits, worker: false });
  const names = new Map([['part/core', 'Core'], ['part/site', 'Site'], ['part/board', 'Board']]);
  const sessions = [
    s('b', 'codex', [turn(m(11, 40), m(12, 30), 100, [[m(11, 50), 'part/board', 'time'], [m(12, 0), 'part/board', 'time']]), turn(m(12, 32), m(14, 2), 21, [[m(13), 'part/core', 'session']])]),
    s('a', 'claude', [turn(m(8, 30), m(9, 40), 50, [[m(9), 'part/core', 'session'], [m(9, 10), 'part/site', 'session'], [m(9, 20), 'part/core', 'session']]), turn(m(9, 0), m(9, 30), 7, [], true),
      turn(m(10, 0), m(10, 40), 30, [[m(10, 10), 'part/site', 'session']]), turn(m(14, 20), m(14, 30), 5)], [{ start: m(9, 41), end: m(9, 58), source: 'question' }]),
  ];
  const now: UsageNow[] = [
    { session: 'live-a', agent: 'claude', agent_session: 'a', project: 'p', terminal: null, state: 'working', since: m(14, 20), tokens: 92, tokens_at: m(14, 30), worker: false },
    { session: 'live-c', agent: 'agy', agent_session: null, project: 'p', terminal: null, state: 'waiting', since: m(14, 31), tokens: null, tokens_at: null, worker: false },
  ];
  const got = lanes(sessions, now, names, at, day);
  assert.deepEqual(got.lanes.map((l) => [l.agent, l.tokens, l.state]), [['claude', 92, 'working'], ['codex', 121, null], ['agy', null, 'waiting']]);
  const a = got.lanes[0]!.blocks;
  assert.deepEqual(a.map((b) => [b.kind, b.label, b.live, b.writes]), [['work', 'Core', false, 3], ['wait', null, false, 0], ['work', 'Site', false, 1], ['work', null, true, 0]]);
  assert.equal(a[0]!.tokens, 57, 'a sub-agent under way inside the stretch counts in it');
  assert.equal(a[3]!.end, at, 'the working stretch reaches now');
  const b = got.lanes[1]!.blocks;
  assert.equal(b.length, 1, 'turns two minutes apart run on as one stretch');
  assert.deepEqual([b[0]!.label, b[0]!.byTime, b[0]!.timed, b[0]!.parts], ['Board', true, 2, 2]);
  assert.deepEqual(got.lanes[2]!.blocks.map((x) => [x.kind, x.start, x.live]), [['wait', m(14, 31), true]]);
  assert.equal(got.start, m(8));
  assert.deepEqual(got.hours.map((h) => (h - day) / HOUR), [8, 9, 10, 11, 12, 13, 14]);
  assert.ok(got.end > at);
});

test('calendar months include leap days and cross the year boundary', () => {
  assert.deepEqual(monthPeriod('2024-03-31', -1), {from:'2024-02-01',to:'2024-02-29'});
  assert.deepEqual(monthPeriod('2026-01-03', -1), {from:'2025-12-01',to:'2025-12-31'});
  assert.equal(dayStartAt('2026-11-02',330), Date.parse('2026-11-01T18:30Z'));
});

test('history hover hit range and highlight mask match exact drawn cell columns in every range', () => {
  const cases: [Range, number, number[]][] = [
    ['day', 24, [24, 25, 47, 71, 143, 287, 335]],
    ['week', 168, [168, 169, 251, 335, 350]],
    ['month', 28, [28, 83, 195, 335]],
    ['month', 30, [30, 89, 209, 359]],
    ['month', 31, [31, 61, 185, 309, 340, 370, 371]],
  ];
  for (const [range, count, widths] of cases) {
    for (const cols of widths) {
      const total = cols * CELL;
      for (let i = 0; i < count; i++) {
        const { x, width, end } = historySpan(i, count, cols, range);
        for (let col = x; col < x + width; col++) {
          assert.equal(historyBucketAt((col + 0.5) / cols, count, cols), i);
        }
        const mask = historyMask(i, count, cols, range, CELL);
        const from = (parseFloat(mask.from) / 100) * total;
        const to = (parseFloat(mask.to) / 100) * total;
        for (let b = 0; b < count; b++) {
          const bs = historySpan(b, count, cols, range);
          for (let col = bs.x; col < bs.x + bs.width; col++) {
            const dotStart = col * CELL;
            const dotEnd = col * CELL + 3;
            if (b === i) {
              assert.ok(from <= dotStart && dotEnd <= to, `${range} count=${count} cols=${cols} i=${i} col=${col} should be inside [${from}, ${to}]`);
            } else {
              assert.ok(dotEnd <= from || dotStart >= to, `${range} count=${count} cols=${cols} i=${i} b=${b} col=${col} should be outside [${from}, ${to}]`);
            }
          }
        }
      }
    }
  }
});
