// Feed workspace snapshots and xterm attachments into the actual bridge without a host, PTY or agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
const moduleUrl = code => 'data:text/javascript,' + encodeURIComponent(code);
const mocks = {
  '../../workspace/model.ts': moduleUrl('export const { records, ui, focusSession, focusTerminal, attach, runs, show, call, fail, awaitAgentTab } = globalThis.fixture; export const projectWindow = false, drawWindow = false;'),
  '../../workspace/terminal.ts': moduleUrl('export const engines = globalThis.fixture.engines;'),
  '../../capture.tsx': moduleUrl('export async function takeWindowRequest(key) { const raw = localStorage.getItem(key); localStorage.removeItem(key); return JSON.parse(raw); }'),
};
register(moduleUrl(`const mocks = ${JSON.stringify(mocks)};
export async function resolve(specifier, context, next) {
  if (context.parentURL?.endsWith('/workspace-bridge.ts') && mocks[specifier]) return { url: mocks[specifier], shortCircuit: true };
  return next(specifier, context);
}`));
const data = new Map(), writes = [], launches = [], routes = [], attachments = [], failures = [];
const records = {
  sessions: new Map(), thoughts: new Map(), terminals: new Map(), agents: new Map([['pi', true]]),
  projects: new Map([['p', { open: true }]]),
};
const ui = { out: new Set(), stopping: new Set(), openErrors: new Map(), full: new Map() };
const engines = new Map();
Object.assign(globalThis, {
  localStorage: { setItem: (k, v) => data.set(k, v), getItem: k => data.get(k), removeItem: k => data.delete(k) },
  fixture: { records, ui, engines, attach: id => { attachments.push(id); }, focusSession() {}, focusTerminal() {},
    fail: e => failures.push(e.message), runs: Boolean, show() {}, awaitAgentTab: () => () => {},
    async call(name, args) {
      if (name === 'pages.give') writes.push([args.session_id,args.text]);
      else if (name === 'host.window') routes.push(args.at);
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
  assert.equal(await bridge.startSessionWithPaste('p', 'pi', 'poolside: Show the lap'), 'queued');
  const launch = launches.at(-1);
  assert.equal(launch.text, '');
  assert.equal(launch.agent, 'pi');
  openSession('unrelated');
  attached('unrelated');
  await flushPendingGives();
  records.thoughts.set(launch.id, { session_id: 'requested', phase: 'working' });
  openSession('requested', 'starting');
  attached('requested');
  await flushPendingGives();
  assert.equal(writes.length, size);
  openSession('requested');
  await flushPendingGives();
  assert.deepEqual(writes.at(-1), ['requested', 'poolside: Show the lap']);
});

test('a detached project transfers a one-use request and the owner pastes into the named session', async () => {
  openSession('detached');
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

test('a closed queued terminal reports failure and never pastes into the shell after exit', async () => {
  openSession('ending', 'starting');
  const size = writes.length;
  await bridge.pasteIntoSession('ending', 'Do this');
  openSession('ending', 'ended');
  await flushPendingGives();
  assert.equal(failures.length, 1);
  assert.equal(writes.length, size);
});
