import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// Use the installed extension source with a fixture for its subprocess. The Rust
// dialect fixtures exercise the other half of the bridge through the CLI.
async function extension(agent) {
  const source = await readFile(new URL('../core/src/agents/' + agent + '-pages.js', import.meta.url), 'utf8');
  const calls = [];
  const text = 'You changed what these pages describe: timer.';
  const pages = async (id, payload) => {
    assert.equal(id, agent);
    calls.push(payload);
    return { context: text };
  };
  const make = Function('pages', 'process', 'watchShell', source.replace('export default', 'return'));
  return { plugin: make(pages, {env: {ALIGN52_TOKEN: 'fixture'}}, true), calls, text };
}

test('Pi appends one hidden message and requests one continuation', async () => {
  const {plugin, calls, text} = await extension('pi');
  const events = new Map();
  plugin({on: (name, fn) => events.set(name, fn)});
  await events.get('before_agent_start')();
  const entry = {type: 'fixture'};
  const settle = () => events.get('agent_before_settle')({entries: [entry], aborted: false});
  assert.deepEqual(await settle(), {entries: [entry, {
    type: 'custom_message', customType: 'align52-pages', content: text, display: false,
  }], continue: true});
  assert.equal(await settle(), undefined);
  assert.deepEqual(calls.map(c => c.event), ['before_agent_start', 'agent_before_settle']);
});

test('OpenCode sends one prompt to the completed root session', async () => {
  const {plugin, calls, text} = await extension('opencode');
  const hooks = new Map(), prompts = [];
  const hook = async (name, fn) => {
    hooks.set(name, fn);
    return {dispose: () => hooks.delete(name)};
  };
  const done = Promise.withResolvers();
  const dispose = await plugin.setup({
    session: {hook, get: async () => ({}), prompt: async input => prompts.push(input)},
    tool: {hook}, location: {directory: '/project'},
    event: {subscribe: async function* () {
      await hooks.get('model.request')({kind: 'primary', sessionID: 'root'});
      for (const id of ['other', 'root', 'root'])
        yield {type: 'session.execution.succeeded', data: {sessionID: id}};
      done.resolve();
    }},
  });
  await done.promise;
  assert.deepEqual(prompts, [{sessionID: 'root', text}]);
  assert.deepEqual(calls.map(c => c.type), ['session.execution.started', 'session.execution.succeeded']);
  await dispose();
  assert.equal(hooks.size, 0);
});

test('Session-scoped opencode-board.js injects start instructions and delivers Remind without project plugin', async () => {
  const raw = await readFile(new URL('../core/src/agents/opencode-board.js', import.meta.url), 'utf8');
  const calls = [];
  const reminder = 'You changed timer.ts without a page.';
  // Replace the spawn-based helpers with a deterministic in-process stub while running the real setup().
  const body = raw
    .replace(/^import .*$/m, '')
    .replace('const ALIGN52 = "@ALIGN52@";', 'const ALIGN52 = "/fixture/align52";')
    .replace(/function runHook[\s\S]*?\n\}\n/, `
      function runHook(exe, args, payload) {
        calls.push({exe, args, payload});
        if (args[2] === 'pages' && payload.type === 'session.execution.succeeded') {
          return Promise.resolve({context: ${JSON.stringify(reminder)}});
        }
        return Promise.resolve({});
      }
    `)
    .replace('export default', 'return');
  const plugin = Function('process', 'calls', body)({
    env: {
      ALIGN52_TOKEN: 'fixture-token',
      ALIGN52_START_INSTRUCTIONS: 'Board sentence for OpenCode.',
    },
  }, calls);

  const hooks = new Map(), toolHooks = new Map(), prompts = [];
  const makeHook = map => async (name, fn) => {
    map.set(name, fn);
    return {dispose: () => map.delete(name)};
  };
  const done = Promise.withResolvers();
  const dispose = await plugin.setup({
    session: {hook: makeHook(hooks), get: async () => ({}), prompt: async input => prompts.push(input)},
    tool: {hook: makeHook(toolHooks)},
    location: {directory: '/project'},
    event: {subscribe: async function* () {
      const ctxEvent1 = {system: []};
      await hooks.get('context')(ctxEvent1);
      assert.deepEqual(ctxEvent1.system, [{type: 'text', text: 'Board sentence for OpenCode.'}]);
      // Decision 12: second context request must NOT repeat the start sentence.
      const ctxEvent2 = {system: []};
      await hooks.get('context')(ctxEvent2);
      assert.deepEqual(ctxEvent2.system, []);
      await hooks.get('model.request')({kind: 'primary', sessionID: 'root'});
      await toolHooks.get('execute.after')({status: 'completed', sessionID: 'root', tool: 'write', callID: 'c1', input: {path: 'timer.ts'}});
      yield {type: 'session.execution.succeeded', data: {sessionID: 'root'}};
      done.resolve();
    }},
  });
  await done.promise;
  assert.deepEqual(prompts, [{sessionID: 'root', text: reminder}]);
  assert.deepEqual(
    calls.filter(c => c.args[2] === 'pages').map(c => c.payload.type),
    ['session.execution.started', 'tool.completed', 'session.execution.succeeded'],
  );
  await dispose();
  assert.equal(hooks.size, 0);
  assert.equal(toolHooks.size, 0);
});
