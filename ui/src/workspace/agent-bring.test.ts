// Bring my setup (agent-bring.ts): the plan is read from this computer's core part by part, each part is applied by the
// environment's core, and the pane's words are the mockup's (design/agent-setup, viewBring, `ready`).
// Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import type { Brought, Plan, PlanPage } from '../../../core/proto/protocol.ts';
import { bringEnded, bringSetup, bringStrip, bringView, bringWords, leftLine, offersBring, planHolds, SHARED, STAYED, type BringPlace, type SetupCaller } from './agent-bring.ts';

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

// ——— The offer at the foot of the pane ———

const WSL: BringPlace = { agent: 'claude', hop: 'wsl', sandbox: false, live: true };

test('what was left out is said, by name when few and by kind and count when many, and only when there is some', () => {
  const key = 'commands/deploy.md holds a key, so it is not brought.';
  const link = 'skills/linked is a link that leads outside Claude Code’s folder, so it is not brought.';
  assert.equal(leftLine([]), undefined);
  assert.equal(leftLine([key, link]), `${key} ${link}`);
  assert.equal(
    leftLine([key, 'skills/keys/id_fake holds a private key, so it is not brought.', link, 'The plugin mine@local-dev comes from this computer only, so it is not brought.']),
    'Left out: 2 files that hold a key, 1 link that leads outside Claude Code’s folder, 1 other thing.',
  );
  // The offer says it after what it brings, and the result after what was brought.
  assert.equal(planHolds([{ ...plan(['commands/plain.md']), left: [key] }]), `1 command. ${key}`);
  const view = { ...bringView({ ...emptyBroughtForTest(), files: ['commands/plain.md'], left: [key] }, 'build-box') };
  assert.ok(bringStrip({ phase: 'done', view }, 'build-box').lines.includes(key));
  const clean = bringView({ ...emptyBroughtForTest(), files: ['commands/plain.md'] }, 'build-box');
  assert.ok(!bringStrip({ phase: 'done', view: clean }, 'build-box').lines.some(line => line.includes('not brought')));
});

function emptyBroughtForTest(): Brought {
  return { files: [], plugins: [], servers: [], written: [], kept: [], needs_key: [], failed: [], left: [] };
}

test('the offer says what the plan holds in its own counts, and nothing is offered when there is nothing to bring', () => {
  const steps: Plan['steps'] = [
    { kind: 'marketplace', name: 'team-tools', source: 'acme/team-tools' },
    { kind: 'plugin', id: 'review-checklist@team-tools' },
    { kind: 'server', name: 'poc-echo', definition: { type: 'stdio', command: 'echo' } },
    { kind: 'server', name: 'poc-http', definition: { type: 'http', url: 'https://mcp.example.invalid' } },
  ];
  const first: Plan = { ...plan(['CLAUDE.md', 'skills/a/SKILL.md', 'skills/a/notes.md', 'skills/b/SKILL.md', 'commands/x.md']), steps };
  const second = plan(['skills/c/SKILL.md', 'commands/y.md']);
  assert.equal(planHolds([first, second]), 'Instructions, 3 skills, 2 commands, 1 plugin, 2 MCP servers.');
  assert.equal(planHolds([plan(['agents/r.md', 'keybindings.json'], true)]), '1 subagent, 1 plugin, keybindings, 1 setting. The marketplace local-dev is on this computer only, so it is not brought.');
  assert.equal(planHolds([plan([])]), null);
  assert.equal(offersBring(WSL, null), false);
  const strip = bringStrip({ phase: 'offer', holds: 'Instructions, 3 skills, 2 commands, 1 plugin, 2 MCP servers.' }, 'build-box');
  assert.equal(strip.title, 'Bring your Claude Code setup to build-box');
  assert.deepEqual(strip.lines, [
    'Instructions, 3 skills, 2 commands, 1 plugin, 2 MCP servers.',
    'Permissions, plugins and server commands will run on build-box. Sign-ins stay on this computer; key detection is best effort.',
  ]);
  assert.deepEqual(strip.keys, ['bring', 'close']);
  assert.equal(strip.closeHint, 'Not now. Nothing is brought.');
  assert.equal(bringWords.bring, 'Bring my setup');
  assert.equal(strip.leaves, false);
});

test('only Claude Code on a WSL distribution or an SSH machine is offered, and only while both cores answer', () => {
  const holds = 'Instructions.';
  assert.equal(offersBring(WSL, holds), true);
  assert.equal(offersBring({ ...WSL, hop: 'ssh' }, holds), true);
  assert.equal(offersBring({ ...WSL, agent: 'codex' }, holds), false);
  assert.equal(offersBring({ ...WSL, hop: 'docker' }, holds), false);
  assert.equal(offersBring({ ...WSL, sandbox: true }, holds), false);
  assert.equal(offersBring({ ...WSL, hop: undefined }, holds), false, 'this computer has no hop');
  assert.equal(offersBring({ ...WSL, live: false }, holds), false);
});

test('bringing shows the parts done; what was brought leaves by itself; a failure says what failed and offers another try', () => {
  const bringing = bringStrip({ phase: 'bringing', done: 1, parts: 3 }, 'build-box');
  assert.equal(bringing.title, 'Bringing your setup to build-box');
  assert.deepEqual(bringing.lines, ['1 of 3 parts brought']);
  assert.deepEqual(bringing.keys, []);
  assert.deepEqual(bringStrip({ phase: 'bringing', done: 0, parts: 1 }, 'build-box').lines, ['0 of 1 part brought']);

  const none: Brought = { files: [], plugins: [], servers: [], written: [], kept: [], needs_key: [], failed: [], left: [] };
  const brought = { ...none, files: ['CLAUDE.md', 'skills/a/SKILL.md'], servers: ['poc-http'], kept: ['keybindings.json'], needs_key: ['poc-http'] };
  const ended = bringEnded(bringView(brought, 'build-box'));
  assert.equal(ended.phase, 'done');
  const done = bringStrip(ended, 'build-box');
  assert.equal(done.title, 'Claude Code is ready on build-box, set up as on this computer');
  assert.deepEqual(done.rows, [['Instructions', '1 file'], ['Skills', '1'], ['MCP servers', '1']]);
  assert.deepEqual(done.lines, [STAYED, 'Kept as you have it on build-box: keybindings.json.', 'One MCP server needs its key on build-box.']);
  assert.equal(done.leaves, true);
  assert.deepEqual(done.keys, []);

  const refused = bringStrip({ phase: 'failed', reason: 'Align52 brings a setup only to an environment, not to this computer.' }, 'build-box');
  assert.equal(refused.title, 'Your setup was not brought to build-box');
  assert.deepEqual(refused.lines, ['Align52 brings a setup only to an environment, not to this computer.']);
  assert.deepEqual(refused.keys, ['again', 'close']);
  assert.equal(refused.failed, true);
  assert.equal(refused.leaves, false);

  const partly = bringEnded(bringView({ ...brought, failed: ['Claude Code could not install the plugin a@b.', 'Claude Code could not install the plugin c@d.'] }, 'build-box'));
  assert.deepEqual(partly, { phase: 'failed', partly: true, reason: 'Claude Code could not install the plugin a@b. One more step did not work either.' });
  assert.equal(bringStrip(partly, 'build-box').title, 'Part of your setup was not brought to build-box');
});

test('the offer states that permissions, plugins and server commands will run there and that key detection is best effort', () => {
  const strip = bringStrip({ phase: 'offer', holds: 'Instructions, 1 plugin.' }, 'build-box');
  const joined = strip.lines.join(' ');
  assert.ok(joined.includes('Permissions, plugins and server commands will run on build-box.'), joined);
  assert.ok(joined.toLowerCase().includes('best effort'), joined);
  assert.ok(!joined.includes('No sign-in and no key is copied.'), joined);
});