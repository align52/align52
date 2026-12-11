// Statistics, direction A (statistics-usage.ts): periods and their slices, the value rule, This device and Elsewhere,
// usage grouped by day, model, session and project, and the live lanes.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentLimits, Tokens, UsageSpent, UsageView } from '../../../core/proto/protocol.ts';
import {
  DAY, HOUR, MINUTE, askedOf, canStep, chooseSpan, columnsOf, exact, groupsOf, isNow, laneBlocks, laneWindow, limitRows, monthGrid,
  monthOf, nowTokens, partsOf, periodName, periodOf, priced, projectRows, ran, rowsIn, startWords, totalOf, typesIn, usageRows, usd, weekOf,
  type DayRow, type NowRow, type Selection,
} from './statistics-usage.ts';

const plain = (s: string) => s.replace(/\u00a0/g, ' ');
const T = (input: number | null, output: number | null, reasoning: number | null, cache_write: number | null, cache_read: number | null): Tokens =>
  ({ input, output, reasoning, cache_write, cache_read, total: (input ?? 0) + (output ?? 0) + (cache_write ?? 0) + (cache_read ?? 0) });
const row = (day: string, agent: string, model: string | null, project: string | null, t: Tokens, value?: number): DayRow =>
  ({ day, agent, model, project, tokens: t, sub_agents: T(0, 0, 0, 0, 0), known: 'measured', ...(value === undefined ? {} : { value_usd: value }) });
const view = (days: DayRow[], extra: Partial<UsageView> = {}): UsageView => ({
  instrument: { hours: {}, previous: 0, earliest_month: '2025-12-01', areas: [], page_writes: 0, lines_incomplete: false },
  read: 1, reading: false, sources: [], limits: [], days, sessions: [], period: { from: '2026-12-01', to: '2026-12-31' }, now: [], projects: [], project: null, ...extra,
});
const names = { project: (id: string | null) => id ?? 'Other folders', session: (_: string, s: string) => 'session ' + s };

test('a period is a day, a Monday-to-Sunday week, a calendar month or a chosen range, and steps by its own length', () => {
  const today = '2026-12-09';
  assert.deepEqual(periodOf({ range: 'day', offset: -2 }, today), { from: '2026-12-07', to: '2026-12-07' });
  assert.deepEqual(periodOf({ range: 'week', offset: 0 }, today), { from: '2026-12-07', to: '2026-12-13' });
  assert.deepEqual(weekOf('2026-12-13'), { from: '2026-12-07', to: '2026-12-13' });
  assert.deepEqual(periodOf({ range: 'month', offset: -2 }, today), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(monthOf('2024-03-31', -1), { from: '2024-02-01', to: '2024-02-29' });
  assert.deepEqual(monthOf('2026-01-03', -1), { from: '2025-12-01', to: '2025-12-31' });
  const range: Selection = { range: 'range', offset: -1, from: '2026-11-24', to: '2026-12-04' };
  assert.deepEqual(periodOf(range, today), { from: '2026-11-13', to: '2026-11-23' });
  // The service counts no day after today, except in a whole month.
  assert.deepEqual(askedOf(periodOf({ range: 'week', offset: 0 }, today), today), { from: '2026-12-07', to: '2026-12-09' });
  assert.deepEqual(askedOf(periodOf({ range: 'month', offset: 0 }, today), today), { from: '2026-12-01', to: '2026-12-31' });
  assert.equal(canStep({ range: 'month', offset: 0 }, 1, today), false);
  assert.equal(canStep({ range: 'month', offset: -1 }, 1, today), true);
  assert.equal(canStep({ range: 'month', offset: -12 }, -1, today, '2025-12-01'), false);
  assert.equal(isNow({ range: 'week', offset: 0 }), true);
  assert.equal(isNow({ range: 'range', offset: 0, from: '2026-12-01', to: '2026-12-09' }), false);
});

test('a period is named without a separator dot: month, day, week and range', () => {
  const today = '2026-12-09';
  const name = (s: Selection) => periodName(s, periodOf(s, today));
  assert.equal(name({ range: 'month', offset: 0 }), 'December 2026');
  assert.equal(name({ range: 'day', offset: -2 }), 'Mon 7 Dec 2026');
  assert.equal(name({ range: 'week', offset: 0 }), '7 to 13 Dec 2026');
  assert.equal(name({ range: 'week', offset: -1 }), '30 Nov to 6 Dec 2026');
  assert.equal(name({ range: 'range', offset: 0, from: '2025-12-29', to: '2026-01-04' }), '29 Dec 2025 to 4 Jan 2026');
});

test('a chosen span is in order, at most 31 days, never after today nor before the oldest retained day', () => {
  const today = '2026-12-09';
  assert.deepEqual(chooseSpan('2026-12-04', '2026-11-24', today), { from: '2026-11-24', to: '2026-12-04' });
  assert.deepEqual(chooseSpan('2026-12-01', '2026-12-20', today), { from: '2026-12-01', to: '2026-12-09' });
  assert.deepEqual(chooseSpan('2026-10-01', '2026-12-09', today), { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(chooseSpan('2026-12-09', '2026-10-01', today), { from: '2026-11-09', to: '2026-12-09' });
  assert.deepEqual(chooseSpan('2025-11-20', '2025-12-03', today, '2025-12-01'), { from: '2025-12-01', to: '2025-12-03' });
  const grid = monthGrid('2026-12-01');
  assert.equal(grid.indexOf('2026-12-01'), 1, 'December 2026 starts on a Tuesday');
  assert.equal(grid.at(-1), '2026-12-31');
});

test('the five parts add up to the total: Output is what the agent output less its reasoning', () => {
  assert.deepEqual(partsOf(T(10, 30, 12, 5, 100)), { input: 10, output: 18, reasoning: 12, cache_write: 5, cache_read: 100, total: 145 });
  assert.deepEqual(typesIn(partsOf(T(10, null, null, 0, 100))).map((t) => t.key), ['input', 'cache_read'], 'a type at zero or never reported has no entry');
});

test('a range slices the days: only rows of its days, of the project asked for, with tokens', () => {
  const v = view([
    row('2026-11-30', 'claude', 'opus', 'a', T(1, 1, 0, 1, 1)), row('2026-12-01', 'claude', 'opus', 'a', T(2, 2, 0, 2, 2)),
    row('2026-12-02', 'codex', 'astra', 'b', T(3, 3, 0, 3, 3)), row('2026-12-02', 'codex', 'astra', 'b', T(0, 0, 0, 0, 0)),
    row('2026-12-05', 'claude', 'opus', 'a', T(4, 4, 0, 4, 4)),
  ]);
  const p = { from: '2026-12-01', to: '2026-12-04' };
  assert.deepEqual(rowsIn(v, p).map((r) => r.day), ['2026-12-01', '2026-12-02']);
  assert.deepEqual(rowsIn(v, p, 'a').map((r) => r.day), ['2026-12-01']);
  const total = totalOf(v, p);
  assert.equal(total.total, 20);
  assert.deepEqual(total.agents.map((a) => [a.agent, a.total]), [['codex', 12], ['claude', 8]]);
  const cols = columnsOf(v, { from: '2026-12-01', to: '2026-12-07' }, 'week', '2026-12-03', 0, Date.parse('2026-12-03T12:00Z'));
  assert.deepEqual(cols.map((c) => [c.label, c.total, c.future]), [
    ['Tue 1', 8, false], ['2', 12, false], ['3', 0, false], ['4', 0, true], ['5', 16, true], ['6', 0, true], ['Mon 7', 0, true],
  ]);
});

test('the value at list prices is the sum of the rows that have one, and none where no row has one', () => {
  const p = { from: '2026-12-01', to: '2026-12-31' };
  const all = view([row('2026-12-01', 'claude', 'opus', 'a', T(5, 5, 0, 0, 0), 1.25), row('2026-12-02', 'codex', 'astra', 'b', T(5, 5, 0, 0, 0), 2.5)]);
  assert.equal(totalOf(all, p).value, 3.75);
  assert.equal(usd(3.75), '$3.75');
  assert.deepEqual(usageRows(all, p, 'day', '2026-12-09', names).map((r) => r.value), [2.5, 1.25]);
  // A model without a list price (Codex's own review model) takes nothing away from the priced ones.
  const one = view([
    row('2026-12-01', 'claude', 'opus', 'a', T(5, 5, 0, 0, 0), 1.25), row('2026-12-02', 'codex', 'astra', 'b', T(5, 5, 0, 0, 0), 2.5),
    row('2026-12-02', 'codex', 'codex-auto-review', 'b', T(4, 0, 0, 0, 0)),
  ]);
  assert.equal(priced(rowsIn(one, p)), true);
  assert.equal(totalOf(one, p).value, 3.75, 'the total is the sum of the priced rows');
  assert.deepEqual(totalOf(one, p).agents.map((a) => [a.agent, a.value]), [['codex', 2.5], ['claude', 1.25]]);
  assert.deepEqual(usageRows(one, p, 'day', '2026-12-09', names).map((r) => r.value), [2.5, 1.25], 'a day sums its priced parts');
  assert.deepEqual(usageRows(one, p, 'day', '2026-12-09', names)[0]!.detail.map((d) => [d.label, d.value]), [['astra', 2.5], ['codex-auto-review', undefined]]);
  assert.deepEqual(usageRows(one, p, 'model', '2026-12-09', names).map((r) => [r.label, r.value]), [['opus', 1.25], ['astra', 2.5], ['codex-auto-review', undefined]]);
  assert.deepEqual(usageRows(one, p, 'project', '2026-12-09', names).map((r) => [r.key, r.value]), [['b', 2.5], ['a', 1.25]], 'a project sums its priced parts');
  const none = view([row('2026-12-02', 'codex', 'codex-auto-review', 'b', T(4, 0, 0, 0, 0))]);
  assert.equal(priced(rowsIn(none, p)), false);
  assert.equal(totalOf(none, p).value, undefined, 'no priced row is no value at all');
  assert.deepEqual(usageRows(none, p, 'day', '2026-12-09', names).map((r) => r.value), [undefined]);
  assert.equal(totalOf(view([]), p).value, undefined, 'nothing counted has no value either');
});

test('a start is day, month and time, and a run is its two largest units', () => {
  const at = Date.parse('2026-11-29T11:59Z');
  assert.equal(plain(startWords(at, 0)), '29 Nov 11:59');
  assert.equal(plain(startWords(at, 60)), '29 Nov 12:59', 'in the zone of the reading');
  assert.equal(plain(startWords(Date.parse('2026-11-30T23:30Z'), 60)), '1 Dec 00:30', 'a zone can move the day and the month');
  assert.equal(plain(ran(182 * HOUR + 51 * MINUTE)), '7 d 14 h', 'over a day, days and hours');
  assert.equal(plain(ran(7 * DAY + 15 * HOUR + 59 * MINUTE)), '7 d 15 h');
  assert.equal(plain(ran(DAY)), '1 d 0 h');
  assert.equal(plain(ran(20 * HOUR + 30 * MINUTE)), '20 h 30 min', 'under a day, hours and minutes');
  assert.equal(plain(ran(HOUR)), '1 h 0 min');
  assert.equal(plain(ran(38 * MINUTE + 59_000)), '38 min', 'under an hour, minutes');
  assert.equal(plain(ran(0)), '0 min');
  assert.equal(plain(ran(-5)), '0 min');
});

test('a limit splits into This device and Elsewhere only where the service says Elsewhere; an unknown or absent window has no row', () => {
  const at = Date.parse('2026-12-09T16:40Z');
  const l = { agent: 'claude', plan: 'max', limited: true, reading: false, provider: null, windows: [
    { kind: 'five_hour', name: 'five_hour', state: { state: 'used', percent: 67, resets: at + HOUR }, read: at, source: 'get_usage', elsewhere: 6 },
    { kind: 'weekly', name: 'seven_day', state: { state: 'used', percent: 59, resets: at + 6 * DAY }, read: at, source: 'get_usage', elsewhere: 12 },
    { kind: 'model', name: 'Fable', state: { state: 'used', percent: 22, resets: null }, read: at, source: 'get_usage' },
    { kind: 'model', name: 'Haiku', state: { state: 'used', percent: 10, resets: null }, read: at, source: 'get_usage', elsewhere: 30 },
    { kind: 'spend', name: 'spend', state: { state: 'absent' }, read: at, source: 'get_usage' },
    { kind: 'other', name: 'bucket', state: { state: 'unknown', why: 'The agent named no share used.' }, read: at, source: 'get_usage' },
  ] } as AgentLimits;
  assert.deepEqual(limitRows(l).map((r) => [r.label, r.used, r.here, r.elsewhere]), [
    ['Weekly', 59, 47, 12], ['Five hours', 67, 61, 6], ['Fable', 22, undefined, undefined], ['Haiku', 10, 0, 10],
  ]);
});

test('usage groups by day, model and project, each row with its exact parts and its models in their makers', () => {
  const p = { from: '2026-12-01', to: '2026-12-31' };
  const v = view([
    row('2026-12-01', 'claude', 'opus', 'a', T(10, 0, 0, 0, 90), 1), row('2026-12-01', 'codex', 'astra', 'a', T(5, 0, 0, 0, 5), 1),
    row('2026-12-02', 'claude', 'opus', 'b', T(20, 0, 0, 0, 0), 1), row('2026-12-02', 'claude', null, null, T(1, 0, 0, 0, 0), 1),
  ]);
  const days = usageRows(v, p, 'day', '2026-12-02', names);
  assert.deepEqual(days.map((r) => [r.label, r.total, r.today, r.models]), [['Wed 2 Dec', 21, true, ['opus']], ['Tue 1 Dec', 110, false, ['opus', 'astra']]]);
  assert.deepEqual(days[1]!.detail.map((d) => [d.agent, d.label, d.total]), [['claude', 'opus', 100], ['codex', 'astra', 10]]);
  assert.deepEqual([days[1]!.parts.input, days[1]!.parts.cache_read], [15, 95]);
  const models = usageRows(v, p, 'model', '2026-12-02', names);
  assert.deepEqual(models.map((r) => [r.label, r.agents, r.total]), [['opus', ['claude'], 120], ['astra', ['codex'], 10], ['Claude Code', ['claude'], 1]]);
  assert.deepEqual(models[0]!.detail.map((d) => [d.label, d.total]), [['a', 100], ['b', 20]]);
  assert.deepEqual(usageRows(v, p, 'project', '2026-12-02', names).map((r) => [r.label, r.total]), [['a', 110], ['b', 20], ['Other folders', 1]]);
  assert.deepEqual(groupsOf(v, p), ['day', 'model', 'project'], 'no session key where the view counts no sessions over its period');
  const session = (id: string, project: string, total: number) => ({ agent: 'claude', session: id, terminal: null, folder: null, project, models: ['opus'], first: 0, last: 5 * MINUTE,
    tokens: T(total, 0, 0, 0, 0), sub_agents: T(0, 0, 0, 0, 0), agent_cost_usd: null, known: 'measured', note: null, unread: 0, read: 0, turns: [], more_turns: 0, waits: [], worker: false }) as UsageView['sessions'][number];
  const ranged = { ...v, sessions: [session('one', 'a', 40), session('two', 'b', 70)] };
  assert.deepEqual(groupsOf(ranged, p), ['day', 'model', 'session', 'project'], 'the sessions of the range asked for group too');
  assert.deepEqual(usageRows(ranged, p, 'session', '2026-12-02', names).map((r) => [r.label, r.total, r.models]), [['session two', 70, ['opus']], ['session one', 40, ['opus']]]);
  v.projects = [{ project: 'a', tokens: T(15, 0, 0, 0, 95), sub_agents: T(0, 0, 0, 0, 0), sessions: 3 }, { project: null, tokens: T(1, 0, 0, 0, 0), sub_agents: T(0, 0, 0, 0, 0), sessions: 1 }];
  assert.deepEqual(projectRows(v, p).map((r) => [r.project, r.sessions, r.total, r.agents.map((a) => a.agent), r.value]), [['a', 3, 110, ['claude', 'codex'], 2]]);
});

test("a project's sessions group with the rest in one row whose figures close the period's total", () => {
  const p = { from: '2026-12-01', to: '2026-12-31' };
  const spent = (i: number, total: number): UsageSpent => ({ agent: 'claude', session: 's' + i, terminal: null, worker: false, first: i * HOUR, last: i * HOUR + 30 * MINUTE,
    tokens: T(total, 0, 0, 0, 0), main: T(total, 0, 0, 0, 0), sub_agents: [{ id: 'x', name: null, models: [], tokens: total / 2 }], more_sub_agents: 0 });
  const v = view([row('2026-12-01', 'claude', 'opus', 'a', T(1000, 0, 0, 0, 0))], {
    project: { project: 'a', parts: [], writes: {} as never, lines: [], lines_known: 'measured', lines_note: null, lines_read: null,
      sessions: [spent(1, 300), spent(2, 200), spent(3, 100)], more_sessions: 4, registry: false } as unknown as UsageView['project'],
  });
  assert.deepEqual(groupsOf(v, p, 'a'), ['day', 'model', 'session', 'project']);
  const rows = usageRows(v, p, 'session', '2026-12-09', names, 'a', 2);
  assert.deepEqual(rows.map((r) => [r.label, r.total, r.sub, r.ran]), [
    ['session s1', 300, 150, 30 * MINUTE], ['session s2', 200, 100, 30 * MINUTE], [exact(5) + ' more sessions', 500, undefined, undefined],
  ]);
  // Where the service lists the range's sessions with their values, they stand instead of the project's largest.
  const listed = { ...v, sessions: [{ agent: 'claude', session: 'all', terminal: null, folder: null, project: 'a', models: ['opus'], first: 0, last: MINUTE,
    tokens: T(1000, 0, 0, 0, 0), sub_agents: T(0, 0, 0, 0, 0), agent_cost_usd: null, known: 'measured', note: null, unread: 0, read: 0, turns: [], more_turns: 0,
    waits: [], worker: false, value_usd: 4 }] as unknown as UsageView['sessions'] };
  assert.deepEqual(usageRows(listed, p, 'session', '2026-12-09', names, 'a').map((r) => [r.label, r.total, r.value]), [['session all', 1000, 4]]);
});

test('a live lane is drawn from its spans, else its turns, else from when it was seen; a wait runs from its since to now', () => {
  const at = Date.parse('2026-12-09T16:40Z'), m = (h: number, mm: number) => Date.parse('2026-12-09T00:00Z') + h * HOUR + mm * MINUTE;
  const n = (state: NowRow['state'], since: number | null, spans?: NowRow['spans']): NowRow =>
    ({ session: 'a', agent: 'claude', agent_session: 'x', project: 'p', terminal: null, state, since, tokens: null, tokens_at: null, worker: false, ...(spans ? { spans } : {}) });
  assert.deepEqual(laneBlocks(n('working', m(16, 0), [{ start: m(15, 0), end: m(15, 30) }, { start: m(16, 0), end: null }]), undefined, at).map((b) => [b.kind, b.start, b.end, b.live]),
    [['work', m(15, 0), m(15, 30), false], ['work', m(16, 0), at, true]]);
  assert.deepEqual(laneBlocks(n('working', m(16, 10)), undefined, at).map((b) => [b.start, b.end]), [[m(16, 10), at]]);
  assert.deepEqual(laneBlocks(n('waiting', m(16, 20), [{ start: m(16, 0), end: null }]), undefined, at).map((b) => [b.kind, b.start, b.end]),
    [['work', m(16, 0), m(16, 20)], ['wait', m(16, 20), at]]);
  assert.deepEqual(laneBlocks(n('working', m(16, 30)), [{ kind: 'work', start: m(14, 0), end: at, live: true }], at).map((b) => b.start), [m(14, 0)]);
  assert.equal(nowTokens(n('working', null)), null, 'no tokens counted is no figure');
  assert.equal(nowTokens({ ...n('working', null), tokens: 4_200 }), 4_200);
  assert.equal(nowTokens({ ...n('working', null), tokens: T(100, 20, 5, 0, 900) }), 1_020, 'the parts the service names count as their total');
  const win = laneWindow([m(14, 58)], at);
  assert.equal(win.start, m(14, 50));
  assert.deepEqual(win.ticks.map((t) => (t - m(0, 0)) / MINUTE), [900, 930, 960, 990]);
});
