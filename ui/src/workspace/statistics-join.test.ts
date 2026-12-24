// Statistics over every connected machine (statistics-join.ts): nothing counted twice, a machine that drops out, an
// older core, and tokens a far core could not price.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { AgentLimits, Tokens, UsageSession, UsageShare, UsageView } from '../../../core/proto/protocol.ts';
import {
  asOne, countedIn, dayTotals, farProject, hasFigures, joinViews, leftOut, machineChoice, machineView, mergeSandboxViews, projectOf, projectView, shownView, uncountedWords,
  completeReading, wholeAnswers,
} from './statistics-join.ts';
import { projectRows, totalOf, usageRows, type DayRow } from './statistics-usage.ts';
import { sessionWeekly } from './accounts.ts';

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

test('the range includes sessions without details on a sandbox and another machine', () => {
  const part = view({
    days: [row('2026-12-10', 'claude', 'p1', 300)],
    sessions: [session('claude', 'other', 'p1', 200)], more_sessions: 2,
    projects: [share('p1', 300, 3)],
  });
  const local = mergeSandboxViews(here, [{project:'p1', view:part}]);
  const other = { ...part, sessions: [session('claude', 'remote', 'p1', 200)] };
  const joined = joinViews({key:'', name:'Local', view:local}, [{key:'dev', name:'Dev', view:other}]).view;
  const shared = joinViews({key:'', name:'Local', view:local}, [{key:'dev', name:'Dev', view:part}]).view;
  assert.equal(totalOf(shared, DEC).missing, 2);
  assert.equal(totalOf(joined, DEC).missing, 4);
  assert.equal(totalOf(joined, DEC, 'p1').missing, 2);
  assert.equal(totalOf(joined, DEC).total, 2100);
  assert.equal(usageRows(joined, DEC, 'session', DEC.to, names).at(-1)?.total, 200);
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
    'devbox did not answer, not counted. lab runs an older Align52, not counted');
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
  assert.deepEqual(j.unpriced, [{ key: 'env-1', name: 'devbox', tokens: 4000 }]);
  assert.equal(uncountedWords([], j.unpriced), '4,000 tokens from devbox have no price');
  // Where this machine has no price either, nothing is said: the value is absent on the page as a whole.
  const plain = view({ days: [row('2026-12-10', 'claude', 'p1', 10)] });
  assert.deepEqual(joinViews({ key: '', name: 'This computer', view: plain }, [{ key: 'env-1', name: 'devbox', view: bare }]).unpriced, []);
});

// The range calendar's day bars and a project's own Statistics count what the total counts, by the same join.
const NOV = { from: '2026-11-01', to: '2026-11-30' };
const nov = view({ days: [row('2026-11-20', 'claude', 'p1', 70, 0.07)], sessions: [session('claude', 'c-0', 'p1', 70)], projects: [share('p1', 70, 1)] });
const devbox = view({
  days: [row('2026-12-10', 'claude', 'p1', 300, 0.3), row('2026-12-13', 'codex', 'p2', 40, 0.04)],
  sessions: [session('claude', 'c-9', 'p1', 300), session('codex', 'x-9', 'p2', 40)],
  projects: [share('p1', 300, 1), share('p2', 40, 1)],
});
const devNov = view({ days: [row('2026-11-20', 'claude', 'p1', 5, 0.005)], sessions: [session('claude', 'c-8', 'p1', 5)], projects: [share('p1', 5, 1)] });
const HERE = (v: UsageView) => ({ key: '', name: 'This computer', view: v });
const DEV = (v: UsageView) => ({ key: 'env-1', name: 'devbox', view: v });
const months = (far: boolean) => [
  { here: HERE(nov), far: far ? [DEV(devNov)] : [], ...NOV },
  { here: HERE(here), far: far ? [DEV(devbox)] : [], ...DEC },
];

test('the calendar\'s day bars add the machines up as the total does: a day with work on both is one bar of both', () => {
  const bars = dayTotals(months(true));
  assert.deepEqual([...bars].sort(), [['2026-11-20', 75], ['2026-12-10', 1300], ['2026-12-11', 500], ['2026-12-13', 40]]);
  // The bars of the period hold exactly the total's tokens.
  const total = totalOf(joinViews(HERE(here), [DEV(devbox)]).view, DEC).total;
  assert.equal([...bars].filter(([d]) => d >= DEC.from).reduce((t, [, n]) => t + n, 0), total);
  // One machine looked at alone: its days only.
  assert.deepEqual([...dayTotals(months(true), undefined, 'env-1')].sort(), [['2026-11-20', 5], ['2026-12-10', 300], ['2026-12-13', 40]]);
  assert.deepEqual([...dayTotals(months(true), undefined, '')].sort(), [['2026-11-20', 70], ['2026-12-10', 1000], ['2026-12-11', 500]]);
  assert.equal(totalOf(shownView(HERE(here), [DEV(devbox)], 'env-1')!, DEC).total, 340);
  // The limits are an account's, not a machine's: picking a machine leaves them as they are.
  const mine = view({ ...here, limits: [{ agent: 'claude', plan: null, limited: true, reading: false, provider: null, windows: [], current: true }] });
  assert.equal(shownView(HERE(mine), [DEV(devbox)], 'env-1')!.limits, mine.limits);
  // A month this machine has not answered yet has no bars.
  assert.deepEqual([...dayTotals([{ far: [DEV(devNov)], ...NOV }])], []);
});

test('the calendar counts a shared history folder once', () => {
  const wsl = view({ days: [row('2026-12-10', 'claude', 'w1', 1000, 1)], sessions: [session('claude', 'c-1', 'w1', 1000)], projects: [share('w1', 1000, 1)] });
  assert.equal(dayTotals([{ here: HERE(here), far: [{ key: 'wsl', name: 'Ubuntu', view: wsl }], ...DEC }]).get('2026-12-10'), 1000);
});

test('an offline machine and one that did not answer are left out of the bars and named once beside the total', () => {
  // devbox is offline; lab answered the period but not the calendar's months.
  const bars = dayTotals(months(false));
  assert.equal(bars.get('2026-12-10'), 1000);
  const j = joinViews(HERE(here), [{ key: 'env-2', name: 'lab', view: devbox }]);
  const offline = [{ target: 'env-1', name: 'devbox' }];
  assert.equal(leftOut(j, offline, [[{ target: 'env-2', name: 'lab', view: devbox }], [{ target: 'env-2', name: 'lab', why: 'silent' }], [{ target: 'env-2', name: 'lab', why: 'silent' }]]),
    'devbox is offline, not counted. lab did not answer, not counted');
  assert.equal(leftOut(j, [], [[]]), undefined);
});

test('a project on a far machine is that machine\'s: its bars, its figures and what it leaves out are that machine\'s only', () => {
  const far = farProject('env-1', 'p1');
  assert.deepEqual([...dayTotals(months(true), far)].sort(), [['2026-11-20', 5], ['2026-12-10', 300]]);
  // The project on this machine with the same id is another project: devbox adds nothing to it.
  assert.deepEqual([...dayTotals(months(true), 'p1')].sort(), [['2026-11-20', 70], ['2026-12-10', 1000], ['2026-12-11', 500]]);
  const j = joinViews(HERE(here), [DEV(devbox)]);
  assert.equal(totalOf(j.view, DEC, far).total, 300);
  assert.equal(totalOf(j.view, DEC, 'p1').total, 1500);
  // Its share of all is of the total the whole page counts.
  assert.equal(totalOf(j.view, DEC).total, 1840);
  // Another machine dropping out leaves nothing out of a project on this machine, and is named for a project on it.
  const silent = [[{ target: 'env-3', name: 'lab', why: 'silent' as const }]];
  assert.equal(leftOut(j, [{ target: 'env-1', name: 'devbox' }], silent, ['p1']), undefined);
  assert.equal(leftOut(j, [{ target: 'env-1', name: 'devbox' }], silent, [far]), 'devbox is offline, not counted');
  // Tokens without a price are the project's own, not its machine's whole.
  const bare = view({
    days: [row('2026-12-10', 'claude', 'p1', 300), row('2026-12-13', 'codex', 'p2', 40)],
    sessions: [session('claude', 'c-9', 'p1', 300)], projects: [share('p1', 300, 1), share('p2', 40, 1)],
  });
  const u = joinViews(HERE(here), [DEV(bare)]);
  assert.equal(leftOut(u, [], [[]]), '340 tokens from devbox have no price');
  assert.equal(leftOut(u, [], [[]], [far]), '300 tokens from devbox have no price');
  assert.equal(leftOut(u, [], [[]], ['p1']), undefined);
});

const hours = (h: Record<string, number[]>, project: string | null = null) => ({
  instrument: { hours: h, previous: 0, earliest_month: '2026-10-01', areas: [], page_writes: 0, lines_incomplete: false },
  project: (project ? { project } : null) as UsageView['project'],
});
test('a project\'s hours and own view are those of the machines asked for it; the rest is the whole page\'s', () => {
  // This core asked over all projects and for p1; devbox asked over all its projects.
  const full = view({ ...here, ...hours({ claude: [9, 9] }) });
  const mine = view({ ...here, ...hours({ claude: [7, 0] }, 'p1') });
  const dev = view({ ...devbox, ...hours({ claude: [5, 5] }) });
  const j = joinViews(HERE(full), [DEV(dev)]);
  const v = projectView(j.view, [HERE(mine)], 'p1', j.left);
  assert.deepEqual(v.instrument?.hours, { claude: [7, 0] });
  assert.equal(v.project?.project, 'p1');
  assert.equal(v.instrument?.earliest_month, '2026-10-01');
  // Its share of all is of the whole page's total.
  assert.equal(totalOf(v, DEC).total, 1840);
  assert.equal(totalOf(v, DEC, 'p1').total, 1500);
});
test('a far project asked of its own machine has that machine\'s hours and view, under the id the page knows it by', () => {
  const far = farProject('env-1', 'p1');
  const devAll = view({ ...devbox, ...hours({ claude: [5, 5] }) });
  const devP1 = view({ ...devbox, ...hours({ claude: [3, 0] }, 'p1') });
  const j = joinViews(HERE(here), [DEV(devAll)]);
  const v = projectView(j.view, [DEV(devP1)], far, j.left);
  assert.deepEqual(v.instrument?.hours, { claude: [3, 0] });
  assert.equal(v.project?.project, far);
  // Nothing asked for it, nothing known: no hours and no project view, and the day shows whole.
  assert.deepEqual(projectView(j.view, [], far).instrument?.hours, {});
  assert.equal(projectView(j.view, [], far).project, null);
});
test('a machine counts in a view only when everything the view asked of it has come; else it is left out whole', () => {
  // devbox answered the period and both months; lab answered the period but not the calendar's December; pending
  // answered nothing yet.
  const period = { asked: ['env-1', 'env-2', 'env-3'], answers: [{ target: 'env-1', name: 'devbox', view: devbox }, { target: 'env-2', name: 'lab', view: devbox }] };
  const inNov = { asked: ['env-1', 'env-2', 'env-3'], answers: [{ target: 'env-1', name: 'devbox', view: devNov }, { target: 'env-2', name: 'lab', view: devNov }] };
  const inDec = { asked: ['env-1', 'env-2', 'env-3'], answers: [{ target: 'env-1', name: 'devbox', view: devbox }, { target: 'env-2', name: 'lab', why: 'silent' as const }] };
  assert.deepEqual([...wholeAnswers([period])].sort(), ['env-1', 'env-2']);
  const ok = wholeAnswers([period, inNov, inDec]);
  assert.deepEqual([...ok].sort(), ['env-1']);
  // With the calendar shown, lab is out of the total and of the bars, and the words beside the total are true of both.
  const counted = (l: { answers: { target: string; name: string; view?: UsageView }[] }) => l.answers.filter((a) => ok.has(a.target) && a.view).map((a) => ({ key: a.target, name: a.name, view: a.view! }));
  const j = joinViews(HERE(here), counted(period));
  const bars = dayTotals([{ here: HERE(nov), far: counted(inNov), ...NOV }, { here: HERE(here), far: counted(inDec), ...DEC }]);
  assert.equal(totalOf(j.view, DEC).total, [...bars].filter(([d]) => d >= DEC.from).reduce((t, [, n]) => t + n, 0));
  assert.equal(totalOf(j.view, DEC).total, 1840);
  assert.equal(leftOut(j, [], [period.answers, inNov.answers, inDec.answers]), 'lab did not answer, not counted');
  // A machine the view did not ask (the project question goes only to the project's machines) is not held back by it.
  assert.deepEqual([...wholeAnswers([period, { asked: ['env-1'], answers: [{ target: 'env-1', name: 'devbox', view: devbox }] }])].sort(), ['env-1', 'env-2']);
});
test('two machines sharing a history folder count once in a project\'s share of all, also when the project has no session of that agent', () => {
  // This computer: p1 used Claude Code only; Codex worked in p2. WSL reads the same Codex folder, so it lists x-1 again.
  const full = view({
    days: [row('2026-12-10', 'claude', 'p1', 1000, 1), row('2026-12-11', 'codex', 'p2', 500, 0.5)],
    sessions: [session('claude', 'c-1', 'p1', 1000), session('codex', 'x-1', 'p2', 500)],
    projects: [share('p1', 1000, 1), share('p2', 500, 1)],
  });
  // Asked for p1, this core lists p1's sessions only: no Codex session to see the shared folder by.
  const p1 = view({ ...full, sessions: [session('claude', 'c-1', 'p1', 1000)], project: { project: 'p1' } as UsageView['project'] });
  const wsl = view({ days: [row('2026-12-11', 'codex', 'w1', 500, 0.5)], sessions: [session('codex', 'x-1', 'w1', 500)], projects: [share('w1', 500, 1)] });
  const wslP = { key: 'wsl', name: 'Ubuntu', view: wsl };
  // Joined from the narrowed answer, Codex would count twice: 2000 of all.
  assert.equal(totalOf(joinViews(HERE(p1), [wslP]).view, DEC).total, 2000);
  // Joined from the whole answers, as the page does: once.
  const j = joinViews(HERE(full), [wslP]);
  const v = projectView(j.view, [HERE(p1)], 'p1', j.left);
  assert.equal(totalOf(v, DEC).total, 1500);
  assert.equal(totalOf(v, DEC, 'p1').total, 1000);
  assert.deepEqual(j.left, { wsl: ['codex'] });
});
const sessionsOfProject = (v: UsageView, p: string) => v.sessions.filter((s) => s.project === p).length;
test('a project linked to another machine\'s in Project environments is one project over both machines', () => {
  // This computer's p1 and devbox's p1 are the same repository, linked by the person; devbox's p2 is not linked.
  const linked = [['p1', farProject('env-1', 'p1')]];
  const j = joinViews(HERE(here), [DEV(devbox)]);
  const one = asOne(j.view, linked);
  // One row in Projects, named as this machine's, with both machines' tokens and sessions; the unlinked one stays apart.
  assert.deepEqual(projectRows(one, DEC).map((r) => [r.project, r.total, r.sessions]), [['p1', 1800, 3], [farProject('env-1', 'p2'), 40, 1]]);
  assert.equal(usageRows(one, DEC, 'project', '2026-12-14', names).length, 2);
  // Nothing added twice: the whole stays the whole.
  assert.equal(totalOf(one, DEC).total, totalOf(j.view, DEC).total);
  // Its Statistics: both machines' figures, the picker with both machines, its bars over both.
  assert.equal(totalOf(one, DEC, 'p1').total, 1800);
  assert.equal(totalOf(one, DEC, 'p1').sessions, 3);
  assert.equal(sessionsOfProject(one, 'p1'), 3);
  assert.deepEqual(countedIn(j, linked[0]!).map((m) => [m.name, m.total]), [['This computer', 1500], ['devbox', 300]]);
  assert.deepEqual(countedIn(j, ['p1']).map((m) => m.name), ['This computer']);
  assert.deepEqual([...dayTotals(months(true), 'p1', undefined, linked)].sort(), [['2026-11-20', 75], ['2026-12-10', 1300], ['2026-12-11', 500]]);
  assert.deepEqual([...dayTotals(months(true), 'p1', 'env-1', linked)].sort(), [['2026-11-20', 5], ['2026-12-10', 300]]);
  // Its hours: those of both machines, each asked for its own part of it.
  const mine = { ...HERE(view({ ...here, ...hours({ claude: [7, 0] }, 'p1') })) }, theirs = DEV(view({ ...devbox, ...hours({ claude: [3, 1] }, 'p1') }));
  assert.deepEqual(projectView(j.view, [mine, theirs], 'p1', j.left).instrument?.hours, { claude: [10, 1] });
  // Beside its total: devbox is one of its machines now.
  assert.equal(leftOut(j, [{ target: 'env-1', name: 'devbox' }], [[]], linked[0]), 'devbox is offline, not counted');
  // Not linked: nothing changes.
  assert.equal(asOne(j.view, []), j.view);
});
test('a session\'s weekly figure is the account signed in where it runs, named only where more than one is known', () => {
  const week = (percent: number) => ({ kind: 'weekly' as const, name: 'seven_day', read: 1, source: 'get_usage' as const, state: { state: 'used' as const, percent, resets: null } });
  const entry = (key: string, name: string, percent: number, current: boolean) =>
    ({ agent: 'claude', plan: null, limited: true, reading: false, provider: null, windows: [week(percent)], account: { key, name }, current }) as AgentLimits;
  // The session runs on devbox, signed in to B there; this computer is signed in to A.
  const devbox = [entry('b', 'bo@example.com', 30, true)];
  const thisComputer = [{ ...entry('a', 'ada@example.com', 80, true), from: 'this computer' }];
  assert.deepEqual(sessionWeekly('claude', devbox, thisComputer), { percent: 30, account: 'bo@example.com' });
  // One account known anywhere: the figure alone.
  assert.deepEqual(sessionWeekly('claude', devbox, []), { percent: 30, account: undefined });
  assert.deepEqual(sessionWeekly('claude', devbox, [{ ...entry('b', 'bo@example.com', 31, true), from: 'this computer' }]), { percent: 30, account: undefined });
  // Two accounts on the session's machine: the one signed in now.
  assert.deepEqual(sessionWeekly('claude', [entry('a', 'ada@example.com', 80, false), ...devbox]), { percent: 30, account: 'bo@example.com' });
  // No weekly reading there: nothing, never another machine's.
  assert.equal(sessionWeekly('claude', [], thisComputer), undefined);
});

test('the choice of machines does not follow the period: a machine without figures in a month stays, marked', () => {
  const answering = [{ key: '', name: 'this computer' }, { key: 'vm', name: 'devbox' }];
  // December: both have figures. November: only this computer has; the other machine stays in the choice.
  assert.deepEqual(machineChoice(answering, [{ key: '', name: 'this computer', total: 5 }, { key: 'vm', name: 'devbox', total: 2 }])
    ?.map((m) => [m.key, m.none]), [['', false], ['vm', true]].map(([k]) => [k, false]));
  assert.deepEqual(machineChoice(answering, [{ key: '', name: 'this computer', total: 5 }])?.map((m) => [m.key, m.none]), [['', false], ['vm', true]]);
  assert.deepEqual(machineChoice(answering, [])?.map((m) => m.none), [true, true]);
  assert.equal(machineChoice([answering[0]!], [{ key: '', name: 'this computer', total: 5 }]), undefined);
});

test('a new period waits for the local project, whole view and every far question', () => {
  const asked = ['dev'], answer = { target: 'dev', name: 'Dev', view: view({}) };
  const answered = { asked, answers: [answer] };
  assert.equal(completeReading([true, false], [answered]), false);
  assert.equal(completeReading([true, true], [answered, { asked, answers: [] }]), false);
  assert.equal(completeReading([true, true], [answered, answered]), true);
});

test('offline, timed out and older machines do not hold the next period open', () => {
  assert.equal(completeReading([true], [{ asked: [], answers: [] }]), true);
  const answers = [{ target: 'dev', name: 'Dev', why: 'silent' as const }, { target: 'old', name: 'Old', why: 'older' as const }];
  assert.equal(completeReading([true], [{ asked: ['dev', 'old'], answers }]), true);
  assert.equal(completeReading([true], [{ asked: ['another'], answers }]), false);
});

test('sandbox usage folds into its real local project without exposing /work or taking sandbox limits', () => {
  const localLimit: AgentLimits = { agent: 'claude', plan: null, limited: true, reading: false, provider: null, windows: [], current: true };
  const sandboxLimit: AgentLimits = { agent: 'codex', plan: null, limited: true, reading: false, provider: null, windows: [], current: true };
  const local = view({
    days: [row('2026-12-10', 'claude', 'tidepool', 1000, 1.0)],
    sessions: [session('claude', 'local-1', 'tidepool', 1000)],
    projects: [share('tidepool', 1000, 1)],
    limits: [localLimit],
    instrument: { hours: { claude: [2, 0] }, previous: 0, earliest_month: '2026-10-01', areas: [], page_writes: 0, lines_incomplete: false },
  });
  const sandbox = view({
    days: [row('2026-12-10', 'claude', 'work-id', 400, 0.4), row('2026-12-11', 'codex', null, 200, 0.2)],
    sessions: [session('claude', 'sb-1', 'work-id', 400)],
    projects: [share('work-id', 600, 1)],
    now: [{ session: 'sb-now', terminal: 'sb-term', agent: 'claude', agent_session: 'sb-1', project: 'work-id', state: 'working', since: 100, tokens: T(400), tokens_at: null, spans: [], worker: false }],
    limits: [sandboxLimit],
    instrument: { hours: { claude: [1, 3] }, previous: 0, earliest_month: '2026-12-01', areas: [], page_writes: 0, lines_incomplete: false },
  });
  const merged = mergeSandboxViews(local, [{ project: 'tidepool', view: sandbox }]);
  assert.deepEqual(projectRows(merged, DEC).map((r) => [r.project, r.total, r.sessions]), [['tidepool', 1600, 2]]);
  assert.equal(totalOf(merged, DEC, 'tidepool').total, 1600);
  assert.equal(merged.projects.some((p) => p.project === 'work-id' || p.project === null), false);
  assert.equal(merged.days.every((d) => d.project === 'tidepool'), true);
  assert.equal(merged.now[0]?.project, 'tidepool');
  assert.deepEqual(merged.instrument?.hours, { claude: [3, 3] });
  assert.deepEqual(merged.limits, [localLimit], 'sandbox limits are never merged');
});

test('a sandbox whose usage this computer kept before its container went counts once, live or gone', () => {
  // Kept here under the real project as the host ends the sandbox (`usage.keep`), named after the sandbox.
  const local = view({
    days: [row('2026-12-10', 'claude', 'tidepool', 400, 0.4)],
    sessions: [session('claude', 'sandbox-sb-9-s1', 'tidepool', 400)],
    projects: [share('tidepool', 400, 1)],
  });
  // The same sandbox still answers live for a moment: it is not added again.
  const live = view({
    days: [row('2026-12-10', 'claude', 'work-id', 400, 0.4)],
    sessions: [session('claude', 's1', 'work-id', 400)],
    projects: [share('work-id', 400, 1)],
  });
  const merged = mergeSandboxViews(local, [{ target: 'sb-9', project: 'tidepool', view: live }]);
  assert.equal(totalOf(merged, DEC, 'tidepool').total, 400);
  assert.equal(merged.sessions.length, 1);
  // Gone: only what this computer kept, under the real project.
  assert.equal(totalOf(mergeSandboxViews(local, []), DEC, 'tidepool').total, 400);
  // Another sandbox still running counts beside it.
  const other = mergeSandboxViews(local, [{ target: 'sb-10', project: 'tidepool', view: live }]);
  assert.equal(totalOf(other, DEC, 'tidepool').total, 800);
});
