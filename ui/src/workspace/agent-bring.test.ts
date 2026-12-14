// Bring my setup (agent-bring.ts): the plan is read from this computer's core part by part, each part is applied by the
// environment's core, and the pane's words are the mockup's (design/agent-setup, viewBring, `ready`).
// Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Brought, Plan, PlanPage } from '../../../core/proto/protocol.ts';
import { bringSetup, bringView, SHARED, STAYED, type SetupCaller } from './agent-bring.ts';

const plan = (files: string[], first = false): Plan => ({
  files: files.map(path => ({ path, text: 'x\n' })),
  settings: first ? { model: 'opus' } : {},
  steps: first ? [{ kind: 'plugin', id: 'review-checklist@team-tools' }] : [],
  needs_key: first ? ['poc-http'] : [],
  left: first ? ['The marketplace local-dev is on this computer only, so it is not brought.'] : [],
});
const PARTS: Plan[] = [
  plan(['CLAUDE.md', 'skills/poc-greeter/SKILL.md'], true),
  plan(['skills/poc-greeter/notes.md', 'skills/table-tool/SKILL.md', 'agents/poc-reviewer.md']),
  plan(['commands/poc-status.md', 'keybindings.json']),
];

/** A fake core that answers only the call it is for, and notes what it was asked. */
function core(answer: (name: string, args: any) => unknown, asked: [string, any][]): SetupCaller {
  return { call: (async (name: string, args: unknown) => { asked.push([name, args]); return answer(name, args); }) as SetupCaller['call'] };
}

/** The environment's core: what a part brings, the second time a person's file is there. */
function applied(part: Plan): Brought {
  const kept = part.files.filter(f => f.path === 'keybindings.json').map(f => f.path);
  return {
    files: part.files.map(f => f.path).filter(p => !kept.includes(p)),
    plugins: part.steps.flatMap(s => s.kind === 'plugin' ? [s.id] : []),
    servers: part.needs_key.length ? ['poc-echo', 'poc-http'] : [],
    written: [], kept, needs_key: part.needs_key, failed: [], left: part.left,
  };
}

test('every part is read here and applied there, in order, and the pane says it in the mockup’s words', async () => {
  const asked: [string, any][] = [];
  const here = core((name, args) => {
    assert.equal(name, 'setup.plan');
    return { plan: PARTS[args.part]!, part: args.part, parts: PARTS.length } satisfies PlanPage;
  }, asked);
  const there = core((name, args) => {
    assert.equal(name, 'setup.bring');
    assert.equal(args.shared, false);
    return applied(args.plan);
  }, asked);
  const seen: [number, number][] = [];
  const view = await bringSetup(here, there, 'build-box', false, (done, parts) => seen.push([done, parts]));
  assert.deepEqual(asked.map(([name, args]) => `${name} ${name === 'setup.plan' ? args.part : args.plan.files.length}`),
    ['setup.plan 0', 'setup.bring 2', 'setup.plan 1', 'setup.bring 3', 'setup.plan 2', 'setup.bring 2']);
  assert.deepEqual(seen, [[1, 3], [2, 3], [3, 3]]);
  assert.equal(view.title, 'Claude Code is ready on build-box, set up as on this computer');
  assert.deepEqual(view.rows, [
    ['Instructions', '1 file'], ['Skills', '2'], ['Subagents', '1'], ['Commands', '1'], ['Plugins', '1'], ['MCP servers', '2'],
  ]);
  assert.equal(view.stayed, STAYED);
  assert.equal(view.kept, 'Kept as you have it on build-box: keybindings.json.');
  assert.equal(view.key, 'One MCP server needs its key on build-box.');
  assert.deepEqual(view.left, ['The marketplace local-dev is on this computer only, so it is not brought.']);
});

test('an environment other people use is told nothing and gets nothing', async () => {
  const asked: [string, any][] = [];
  const nothing = core(() => { throw new Error('no call is made'); }, asked);
  await assert.rejects(bringSetup(nothing, nothing, 'build-box', true), { message: SHARED });
  assert.deepEqual(asked, []);
});

test('a refusal there stops the bring with the core’s sentence', async () => {
  const asked: [string, any][] = [];
  const here = core((_, args) => ({ plan: PARTS[args.part], part: args.part, parts: PARTS.length }), asked);
  const there = core(() => { throw new Error('A sandbox gets no setup: Align52 brings one only to an environment.'); }, asked);
  await assert.rejects(bringSetup(here, there, 'sbx', false), /A sandbox gets no setup/);
  assert.equal(asked.length, 2);
});

test('the lines name only kinds there are, and say how many servers need their keys', () => {
  const none: Brought = { files: [], plugins: [], servers: [], written: [], kept: [], needs_key: [], failed: [], left: [] };
  assert.deepEqual(bringView(none, 'build-box').rows, []);
  assert.equal(bringView(none, 'build-box').key, undefined);
  assert.equal(bringView(none, 'build-box').kept, undefined);
  const two = { ...none, files: ['CLAUDE.md'], servers: ['a', 'b'], needs_key: ['a', 'b'] };
  assert.deepEqual(bringView(two, 'build-box').rows, [['Instructions', '1 file'], ['MCP servers', '2']]);
  assert.equal(bringView(two, 'build-box').key, '2 MCP servers need their keys on build-box.');
});
