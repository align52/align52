// The update notice's model and its restart window's plan (update-plan.ts): which terminals come back after a restart,
// what stops, and which state of the updater the sidebar's foot shows. Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { HostUpdate } from '../../../core/proto/protocol.ts';
import { classifyRestart, commandOfActivity, headlineFromNotes, noticeModel, plainShellIds, restartLabel } from './update-plan.ts';

const NOW = Date.UTC(2026, 11, 8, 9);
/** A UUID v7 made `ago` milliseconds before NOW, with `n` to tell several apart. */
const id = (ago: number, n: number) => {
  const hex = (NOW - ago).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-${n.toString(16).padStart(12, '0')}`;
};
const PROJECT = id(1e9, 1);
type T = Parameters<typeof classifyRestart>[0];
const terminal = (n: number, kind: 'agent' | 'shell' | 'task', title: string, extra: object = {}) =>
  ({ id: id(60_000 * n, 100 + n), project_id: PROJECT, kind, title, cwd: '/Users/me/projects/cuegrid', state: 'running', agent: kind === 'agent' ? 'claude' : undefined, ...extra }) as T['terminals'] extends Iterable<infer X> ? X : never;
const session = (n: number, terminal: string, agent: string, extra: object = {}) =>
  ({ id: id(30_000 * n, 200 + n), terminal_id: terminal, agent, state: 'working', resume: null, name: null, thought_id: null, activity: [], ...extra }) as T['sessions'] extends Iterable<infer X> ? X : never;
const agents = new Map([
  ['claude', { id: 'claude', name: 'Claude Code', resume: true }],
  ['codex', { id: 'codex', name: 'Codex', resume: true }],
  ['aider', { id: 'aider', name: 'Aider', resume: false }],
]);
const projects = new Map([[PROJECT, { id: PROJECT, name: 'cuegrid', folder: '/Users/me/projects/cuegrid' }]]);

test('agents with a resume handle come back in their panes; the step a working one runs stops', () => {
  const t = terminal(1, 'agent', 'Fix the flaky export test');
  const s = session(1, t.id, 'claude', { resume: 'c1a2-handle', name: 'Fix the flaky export test', activity: ['Read: src/export.test.ts', 'Bash: npm test'] });
  const plan = classifyRestart({ terminals: [t], sessions: [s], agents, projects, thoughts: new Map(), runs: new Map() });
  assert.deepEqual(plan.resuming.map(a => [a.id, a.agent, a.name, a.where]), [[t.id, 'claude', 'Fix the flaky export test', 'cuegrid']]);
  assert.deepEqual(plan.stopping.map(x => [x.kind, x.agent, x.command, x.code, x.where]), [['activity', 'claude', 'npm test', true, 'Fix the flaky export test']]);
  assert.deepEqual(plan.shells, []);
});

test('an idle agent with a resume handle comes back and stops nothing', () => {
  const t = terminal(1, 'agent', 'Upgrade to Vite 7', { agent: 'codex' });
  const s = session(1, t.id, 'codex', { resume: 'thread-9', state: 'idle', activity: ['Bash: npm test'] });
  const plan = classifyRestart({ terminals: [t], sessions: [s], agents, projects, thoughts: new Map(), runs: new Map() });
  assert.equal(plan.resuming.length, 1);
  assert.deepEqual(plan.stopping, []);
});

test('an agent without a resume handle, or whose agent cannot resume, stops', () => {
  const a = terminal(1, 'agent', 'Bump the logging library');
  const b = terminal(2, 'agent', 'Pair on the parser', { agent: 'aider' });
  const c = terminal(3, 'agent', 'Retire the v1 import route');
  const plan = classifyRestart({
    terminals: [a, b, c],
    sessions: [
      session(1, a.id, 'claude', { activity: ['Writing the index query'] }),
      session(2, b.id, 'aider', { resume: 'aider-1', state: 'idle' }),
      session(3, c.id, 'claude', { resume: 'bad\nhandle', state: 'idle', name: 'Retire the v1 import route' }),
    ],
    agents, projects, thoughts: new Map(), runs: new Map(),
  });
  assert.deepEqual(plan.resuming, []);
  assert.deepEqual(plan.stopping.map(x => [x.id, x.kind, x.command, x.code]), [
    [a.id, 'agent', 'Writing the index query', false],
    [b.id, 'agent', 'Aider', false],
    [c.id, 'agent', 'Retire the v1 import route', false],
  ]);
});

test('a plain shell reopens in its folder and what runs in it stops; a task stops by its title', () => {
  const shell = terminal(72, 'shell', 'dev server');
  const quiet = terminal(5, 'shell', 'zsh', { cwd: '' });
  const task = terminal(4, 'task', 'npm run build');
  const plan = classifyRestart({
    terminals: [shell, quiet, task], sessions: [], agents, projects, thoughts: new Map(),
    runs: new Map([[shell.id, { state: 'running', what: ['npm run dev'] }], [quiet.id, { state: 'idle', what: [] }]]),
  });
  assert.deepEqual(plan.shells.map(s => [s.id, s.name, s.folder]), [[shell.id, 'dev server', '~/projects/cuegrid'], [quiet.id, 'zsh', '~/projects/cuegrid']]);
  assert.deepEqual(plan.stopping.map(x => [x.id, x.kind, x.command, x.where, x.since]), [
    [shell.id, 'shell', 'npm run dev', 'dev server', NOW - 72 * 60_000],
    [task.id, 'task', 'npm run build', 'cuegrid', NOW - 4 * 60_000],
  ]);
});

test('a shell with a live agent session in it is the agent, and ended sessions or stopped terminals count for nothing', () => {
  const adopted = terminal(1, 'shell', 'zsh');
  const exited = terminal(2, 'agent', 'Old task', { state: 'exited' });
  const lone = terminal(3, 'shell', 'logs');
  const sessions = [
    session(1, adopted.id, 'claude', { resume: 'adopted-1', state: 'idle' }),
    session(2, exited.id, 'claude', { resume: 'old', state: 'ended' }),
    session(3, lone.id, 'claude', { resume: 'gone', state: 'ended' }),
  ];
  const plan = classifyRestart({ terminals: [adopted, exited, lone], sessions, agents, projects, thoughts: new Map(), runs: new Map() });
  assert.deepEqual(plan.resuming.map(a => a.id), [adopted.id]);
  assert.deepEqual(plan.shells.map(s => s.id), [lone.id]);
  assert.deepEqual(plan.stopping, []);
  assert.deepEqual(plainShellIds([adopted, exited, lone], sessions), [lone.id]);
});

test('a shell tool line names its command; other tools stay words', () => {
  assert.equal(commandOfActivity('Bash: npm test -- export'), 'npm test -- export');
  assert.equal(commandOfActivity('exec_command: cargo test'), 'cargo test');
  assert.equal(commandOfActivity('Read: src/export.ts'), null);
  assert.equal(commandOfActivity('Checking the layout at 390 px'), null);
});

test('the headline is the first line of the notes when it is short, else nothing and the version stands alone', () => {
  assert.equal(headlineFromNotes('Statistics for every agent\n\nMore.', '4.0.2'), 'Statistics for every agent');
  assert.equal(headlineFromNotes('\n# Page tabs beside the board\n', '4.0.2'), 'Page tabs beside the board');
  assert.equal(headlineFromNotes('Align52 4.0.2 opens a page from the board as a tab beside the Project tab.', '4.0.2'), null);
  assert.equal(headlineFromNotes('v4.0.2', '4.0.2'), null);
  assert.equal(headlineFromNotes('- Fixed a bug', '4.0.2'), null);
  assert.equal(headlineFromNotes('', '4.0.2'), null);
});

test('the notice shows each state of the updater, a waiting core, and nothing while nothing waits', () => {
  const at = (u: HostUpdate, retiring = false) => noticeModel(u, retiring, '4.0.1');
  assert.equal(at({ state: 'current', version: '4.0.1' }), null);
  assert.equal(at({ state: 'off' }), null);
  assert.equal(at({ state: 'failed', operation: 'check', kind: 'GitHub not reached', why: 'w', details: 'd', version: null }), null);
  assert.deepEqual(at({ state: 'available', version: '4.0.2', notes: 'Statistics for every agent' }), { mode: 'ready', version: '4.0.2', notes: 'Statistics for every agent', headline: 'Statistics for every agent' });
  assert.deepEqual(at({ state: 'downloading', version: '4.0.2', percent: 62 }), { mode: 'installing', version: '4.0.2', percent: 62, label: '62%' });
  assert.equal((at({ state: 'downloading', version: '4.0.2', percent: null }) as { label: string }).label, 'Downloading');
  assert.deepEqual(at({ state: 'installed', version: '4.0.2' }), { mode: 'restart', version: '4.0.2', source: 'host' });
  assert.deepEqual(at({ state: 'current', version: '4.0.1' }, true), { mode: 'restart', version: '4.0.1', source: 'core' });
  const failed = at({ state: 'failed', operation: 'download', kind: 'GitHub not reached', why: 'Align52 could not reach GitHub', details: 'dns', version: '4.0.2' });
  assert.deepEqual(failed && failed.mode === 'failed' && [failed.operationLabel, failed.kind, failed.running], ['Download', 'GitHub not reached', '4.0.1']);
  const restart = at({ state: 'restart_failed', operation: 'restart', version: '4.0.2', why: 'w', details: 'd' });
  assert.deepEqual(restart && restart.mode === 'failed' && [restart.operation, restart.kind], ['restart', 'Could not start']);
  assert.equal(restartLabel('4.0.2'), 'Restart Align52 4.0.2');
  assert.equal(restartLabel(null), 'Restart Align52');
});
