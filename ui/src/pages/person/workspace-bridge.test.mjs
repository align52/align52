// Feed workspace snapshots and xterm attachments into the actual bridge without a host, PTY or agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const moduleUrl = code => 'data:text/javascript,' + encodeURIComponent(code);
const mocks = {
  '../../workspace/model.ts': moduleUrl('export const { records, ui, redraw, focusSession, focusTerminal, attach, runs, show, call, fail, awaitAgentTab, shownElsewhere, sendTo } = globalThis.fixture;'),
  '../../workspace/terminal.ts': moduleUrl('export const engines = globalThis.fixture.engines;'),
  '../../page.ts': moduleUrl('export async function takeWindowRequest(key) { const raw = localStorage.getItem(key); localStorage.removeItem(key); return JSON.parse(raw); }'),
};
register(moduleUrl(`const mocks = ${JSON.stringify(mocks)};
export async function resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/workspace-bridge.ts') && mocks[specifier]) return { url: mocks[specifier], shortCircuit: true };
  return next(specifier, context);
}`));
const data = new Map(), writes = [], launches = [], routes = [], attachments = [], failures = [];
const records = {
  activeTarget: '00000000-0000-0000-0000-000000000000', sessions: new Map(), thoughts: new Map(), terminals: new Map(), agents: new Map([['pi', { resume: true, installed: true, supported: true }], ['claude', { resume: false, installed: true, supported: true }]]),
  projects: new Map([['p', { open: true }]]), questions: new Map(),
};
const ui = { out: new Set(), stopping: new Set(), openErrors: new Map(), full: new Map() };
/** Terminals another of the project's windows shows, by that tab window's id (model.ts placeOf). */
const shownIn = new Map();
const windows = [];
const engines = new Map();
Object.assign(globalThis, {
  localStorage: { setItem: (k, v) => data.set(k, v), getItem: k => data.get(k), removeItem: k => data.delete(k) },
  fixture: { records, ui, engines, redraw() {}, attach: id => { attachments.push(id); }, focusSession() {}, focusTerminal() {},
    fail: e => failures.push(e.message), runs: Boolean, show() {}, awaitAgentTab: () => () => {},
    shownElsewhere: (project, tab) => ui.out.has(project) || shownIn.has(tab),
    sendTo: (project, tab, at) => globalThis.fixture.call('host.window', { do: 'front', project, at, ...(shownIn.has(tab) ? { window: shownIn.get(tab) } : {}) }),
    async call(name, args) {
      if (name === 'pages.give') writes.push([args.session_id,args.text]);
      else if (name === 'host.window') (routes.push(args.at), windows.push(args.window));
      else if (name === 'thought.capture') launches.push(args);
      else throw Error('Unexpected call ' + name);
    } },
});
const { createWorkspacePromptBridge, flushPendingGives, receivePersonGive } = await import('./workspace-bridge.ts');
const bridge = createWorkspacePromptBridge('p');
function openSession(id, state = 'idle') {
  records.sessions.set(id, { id, agent: 'pi', project_id: 'p', state, terminal_id: id });
  records.terminals.set(id, { state: 'running' });
}
function attached(id) { engines.set(id, { attached: true, term:{modes:{bracketedPasteMode:false}} }); }

test('a pasted draft survives attachment and is delivered exactly once to its original session', async () => {
  openSession('existing', 'working');
  assert.equal(await bridge.pasteIntoSession('existing', 'poolside: Keep this\r\nshape'), 'queued');
  assert.deepEqual(attachments, ['existing']);
  attached('existing');
  await Promise.all([flushPendingGives(), flushPendingGives()]);
  assert.deepEqual(writes, [['existing', 'poolside: Keep this shape']]);
});

test('a new session starts with empty task text and receives its draft only after the linked session starts', async () => {
  const size = writes.length;
  assert.equal(await bridge.startSessionWithPaste('p', 'pi', 'poolside: Show the lap', {model:'fast', effort:'high'}), 'queued');
  const launch = launches.at(-1);
  assert.equal(launch.text, '');
  assert.equal(launch.agent, 'pi');
  assert.deepEqual([launch.model, launch.effort], ['fast', 'high']);
  openSession('unrelated');
  attached('unrelated');
  await flushPendingGives();
  records.thoughts.set(launch.id, { session_id: 'requested', phase: 'working' });
  openSession('requested', 'starting');
  attached('requested');
  await flushPendingGives();
  assert.equal(writes.length, size + 1);
  openSession('requested');
  await flushPendingGives();
  assert.deepEqual(writes.at(-1), ['requested', 'poolside: Show the lap']);
});

test('a detached project transfers a one-use request and the owner pastes into the named session', async () => {
  openSession('detached', 'starting');
  attached('detached');
  ui.out.add('p');
  const size = writes.length;
  assert.equal(await bridge.pasteIntoSession('detached', 'lap-counter '), 'queued');
  assert.equal(writes.length, size);
  ui.out.delete('p');
  const route = routes.at(-1);
  assert.match(route, /^person-give:[0-9a-f-]+$/);
  await receivePersonGive(route.slice('person-give:'.length));
  assert.equal(data.size, 0);
  assert.deepEqual(writes.at(-1), ['detached', 'lap-counter']);
});

test('a session whose terminal is in a tab window gets its draft in that window', async () => {
  openSession('aside');
  attached('aside');
  shownIn.set('aside', 'w1');
  const size = writes.length;
  assert.equal(await bridge.pasteIntoSession('aside', 'Look at the lap'), 'queued');
  assert.equal(writes.length, size);
  assert.equal(windows.at(-1), 'w1');
  shownIn.delete('aside');
  await receivePersonGive(routes.at(-1).slice('person-give:'.length));
  assert.deepEqual(writes.at(-1), ['aside', 'Look at the lap']);
});

test('a closed queued terminal reports failure and never pastes into the shell after exit', async () => {
  openSession('ending', 'starting');
  const size = writes.length;
  await bridge.pasteIntoSession('ending', 'Do this');
  openSession('ending', 'ended');
  await flushPendingGives();
  assert.equal(failures.length, 1);
  assert.equal(writes.length, size);
});

test('resuming an ended creator session captures with session_id and text and hands off from detached windows', async () => {
  records.sessions.set('creator', { id: 'creator', agent: 'pi', project_id: 'p', state: 'ended', terminal_id: null, resume: 'conv-7' });
  const writeCount = writes.length;
  assert.equal(await bridge.resumeSession('p', 'creator', 'app/header: Keep this\r\nshape'), 'queued');
  const capture = launches.at(-1);
  assert.equal(capture.project_id, 'p');
  assert.equal(capture.session_id, 'creator');
  assert.equal(capture.text, 'app/header: Keep this shape');
  assert.equal(writes.length, writeCount);

  ui.out.add('p');
  const launchCount = launches.length;
  assert.equal(await bridge.resumeSession('p', 'creator', 'app/header'), 'queued');
  assert.equal(launches.length, launchCount);
  ui.out.delete('p');
  const route = routes.at(-1);
  assert.match(route, /^person-give:[0-9a-f-]+$/);
  await receivePersonGive(route.slice('person-give:'.length));
  assert.equal(launches.at(-1).session_id, 'creator');
  assert.equal(launches.at(-1).text, 'app/header');

  records.sessions.set('no-handle', { id: 'no-handle', agent: 'pi', project_id: 'p', state: 'ended', terminal_id: null, resume: null });
  records.sessions.set('no-resume-agent', { id: 'no-resume-agent', agent: 'claude', project_id: 'p', state: 'ended', terminal_id: null, resume: 'conv-8' });
  await assert.rejects(bridge.resumeSession('p', 'no-handle', 'app/header'), /resumed/);
  await assert.rejects(bridge.resumeSession('p', 'no-resume-agent', 'app/header'), /resumed/);
});

test('a remote start with an open question submits the draft to the core queue exactly once', async () => {
  records.activeTarget = 'remote';
  records.agents.set('codex', {installed:true, supported:true});
  const before = writes.length;
  await bridge.startSessionWithPaste('p','codex','first prompt');
  const id = 'remote-codex';
  openSession(id,'starting');
  Object.assign(records.sessions.get(id), {agent:'codex', resume:'old-handle'});
  records.thoughts.set(launches.at(-1).id, {session_id:id, phase:'working'});
  records.questions.set('trust', {session_id:id, state:'open', prompt:'Trust this folder?'});
  attached(id);
  await Promise.all([flushPendingGives(),flushPendingGives()]);
  records.questions.delete('trust');
  await flushPendingGives();
  assert.deepEqual(writes.slice(before), [[id,'first prompt']]);
});
