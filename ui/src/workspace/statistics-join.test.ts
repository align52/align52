// Statistics over every connected machine (statistics-join.ts): nothing counted twice, a machine that drops out, an
// older core, and tokens a far core could not price.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Tokens, UsageSession, UsageShare, UsageView } from '../../../core/proto/protocol.ts';
import { farProject, hasFigures, joinViews, machineView, projectOf, uncountedWords } from './statistics-join.ts';
import { projectRows, totalOf, usageRows, type DayRow } from './statistics-usage.ts';

const T = (n: number): Tokens => ({ input: n, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, total: n });
const row = (day: string, agent: string, project: string | null, n: number, value?: number): DayRow =>
  ({ day, agent, model: agent + '-model', project, tokens: T(n), sub_agents: T(0), known: 'measured', ...(value === undefined ? {} : { value_usd: value }) });
const session = (agent: string, id: string, project: string | null, n: number): UsageSession => ({
  agent, session: id, terminal: 'term-1', folder: null, project, models: [], first: 1, last: 2, tokens: T(n), sub_agents: T(0),
  agent_cost_usd: null, known: 'measured', note: null, unread: 0, read: 1, turns: [], more_turns: 0, waits: [], worker: false,
});
const share = (project: string | null, n: number, sessions: number): UsageShare => ({ project, tokens: T(n), sub_agents: T(0), sessions });
const view = (extra: Partial<UsageView>): UsageView => ({
  instrument: { hours: {}, previous: 0, earliest_month: '2026-10-01', areas: [], page_writes: 0, lines_incomplete: false },
  read: 1, reading: false, sources: [], limits: [], days: [], sessions: [], period: { from: '2026-12-01', to: '2026-12-31' }, now: [], projects: [], project: null, ...extra,
});
const DEC = { from: '2026-12-01', to: '2026-12-31' };
const names = { project: (id: string | null) => id ?? 'Other folders', session: (_: string, s: string) => s };

const here = view({
  days: [row('2026-12-10', 'claude', 'p1', 1000, 1), row('2026-12-11', 'codex', 'p1', 500, 0.5)],
  sessions: [session('claude', 'c-1', 'p1', 1000), session('codex', 'x-1', 'p1', 500)],
  projects: [share('p1', 1500, 2)],
  instrument: { hours: { claude: [1, 2] }, previous: 0, earliest_month: '2026-11-01', areas: [], page_writes: 0, lines_incomplete: false },
});

test('two machines add up: the same day, the same agent and the same account on both are two machines\' use', () => {
  const devbox = view({
    days: [row('2026-12-10', 'claude', 'p1', 300, 0.3)],
    sessions: [session('claude', 'c-9', 'p1', 300)],
    projects: [share('p1', 300, 1)],
    instrument: { hours: { claude: [10, 0] }, previous: 0, earliest_month: '2026-10-01', areas: [], page_writes: 0, lines_incomplete: false },
  });
  const j = joinViews({ key: '', name: 'This computer', view: here }, [{ key: 'env-1', name: 'devbox', view: devbox }]);
  const total = totalOf(j.view, DEC);
  assert.equal(total.total, 1800);
  assert.equal(total.value, 1.8);
  assert.equal(total.sessions, 3);
  assert.deepEqual(j.counted.map((m) => [m.name, m.total]), [['This computer', 1500], ['devbox', 300]]);
  // One day row each; the day's column and the day's group hold both.
  assert.equal(usageRows(j.view, DEC, 'day', '2026-12-14', names).find((r) => r.key === '2026-12-10')?.total, 1300);
  // A far project is its own core's: the same id on two cores is two projects.
  assert.deepEqual(projectRows(j.view, DEC).map((r) => [r.project, r.total]), [['p1', 1500], [farProject('env-1', 'p1'), 300]]);
  assert.deepEqual(projectOf(farProject('env-1', 'p1')), { key: 'env-1', id: 'p1' });
  assert.deepEqual(projectOf('p1'), { key: '', id: 'p1' });
  assert.deepEqual(j.view.instrument?.hours, { claude: [11, 2] });
  assert.equal(j.view.instrument?.earliest_month, '2026-10-01');
  // A far session has no terminal here: its terminal is the far core's.
  assert.equal(j.view.sessions.find((s) => s.session === 'c-9')?.terminal, null);
  assert.deepEqual(j.unpriced, []);
});

test('a machine that reads the same history folder (Windows and WSL sharing ~/.claude) is not counted twice', () => {
  // WSL's core points Claude Code at the Windows folder: it lists the same session c-1 with the same tokens. Its own
  // Codex history is its own.
  const wsl = view({
    days: [row('2026-12-10', 'claude', 'w1', 1000, 1), row('2026-12-12', 'codex', 'w1', 200, 0.2)],
    sessions: [session('claude', 'c-1', 'w1', 1000), session('codex', 'x-7', 'w1', 200)],
    projects: [share('w1', 1200, 2)],
    instrument: { hours: { claude: [5, 5], codex: [1, 0] }, previous: 0, earliest_month: '2026-11-01', areas: [], page_writes: 0, lines_incomplete: false },
  });
  const j = joinViews({ key: '', name: 'This computer', view: here }, [{ key: 'wsl', name: 'Ubuntu', view: wsl }]);
  const total = totalOf(j.view, DEC);
  assert.equal(total.total, 1700);
  assert.equal(total.sessions, 3);
  assert.deepEqual(j.view.sessions.map((s) => s.session), ['c-1', 'x-1', 'x-7']);
  assert.deepEqual(j.view.instrument?.hours, { claude: [1, 2], codex: [1, 0] });
  // The far project keeps only what its own agents used.
  assert.deepEqual(projectRows(j.view, DEC).map((r) => [r.project, r.total, r.sessions]), [['p1', 1500, 2], [farProject('wsl', 'w1'), 200, 1]]);
  // Looked at alone, the machine shows what its core counts.
  assert.equal(totalOf(machineView({ key: 'wsl', name: 'Ubuntu', view: wsl }), DEC).total, 1200);
});

test('a machine that drops out takes its figures with it, and the line beside the total says so', () => {
  const j = joinViews({ key: '', name: 'This computer', view: here }, []);
  assert.equal(totalOf(j.view, DEC).total, 1500);
  assert.equal(j.counted.length, 1);
  assert.equal(uncountedWords([], []), undefined);
  assert.equal(uncountedWords([{ name: 'devbox', why: 'offline' }], []), 'devbox is offline, not counted');
  assert.equal(uncountedWords([{ name: 'devbox', why: 'silent' }, { name: 'lab', why: 'older' }], []),
    'devbox did not answer, not counted · lab runs an older Align52, not counted');
});

test('an older core answers without the dashboard\'s figures and is not joined', () => {
  assert.equal(hasFigures(here), true);
  assert.equal(hasFigures(view({ instrument: undefined, read: 5 })), false);
});

test('tokens a far core could not price are counted as tokens and named, never priced as zero', () => {
  const bare = view({ days: [row('2026-12-10', 'claude', 'p1', 4000)], sessions: [session('claude', 'c-5', 'p1', 4000)], projects: [share('p1', 4000, 1)] });
  const j = joinViews({ key: '', name: 'This computer', view: here }, [{ key: 'env-1', name: 'devbox', view: bare }]);
  const total = totalOf(j.view, DEC);
  assert.equal(total.total, 5500);
  assert.equal(total.value, 1.5);
  assert.deepEqual(j.unpriced, [{ name: 'devbox', tokens: 4000 }]);
  assert.equal(uncountedWords([], j.unpriced), '4,000 tokens from devbox have no price');
  // Where this machine has no price either, nothing is said: the value is absent on the page as a whole.
  const plain = view({ days: [row('2026-12-10', 'claude', 'p1', 10)] });
  assert.deepEqual(joinViews({ key: '', name: 'This computer', view: plain }, [{ key: 'env-1', name: 'devbox', view: bare }]).unpriced, []);
});
