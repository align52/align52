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
