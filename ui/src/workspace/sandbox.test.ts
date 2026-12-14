import assert from 'node:assert/strict';
import test from 'node:test';
import { EnvironmentStore } from './environments.ts';
import {
  SANDBOX_TARGET,
  SandboxStore,
  hasSandboxImage,
  fillProgressWords,
  fillStopWords,
  isSandboxDiffTab,
  preparingStage,
  sandboxChoiceForProject,
  sandboxDiffTab,
  sandboxIdFromDiffTab,
  sandboxNetworkHint,
  sandboxNetworkLabel,
  validateSandboxImage,
} from './sandbox.ts';

test('sandbox helpers offer Sandbox only for git projects with a configured image', () => {
  assert.equal(hasSandboxImage(undefined), false);
  assert.equal(hasSandboxImage({ git: true, sandbox_image: undefined }), false);
  assert.equal(hasSandboxImage({ git: true, sandbox_image: '   ' }), false);
  assert.equal(hasSandboxImage({ git: false, sandbox_image: 'debian:bookworm' }), false);
  assert.equal(hasSandboxImage({ git: true, sandbox_image: 'debian:bookworm' }), true);
});

test('a sandbox that makes its agent ready shows one stage for it, and a failed fill in one sentence', () => {
  const first = preparingStage({ name: 'Claude Code', refresh: false, done: false });
  assert.deepEqual(first, { name: 'Getting Claude Code ready for sandboxes', detail: 'Once, for every sandbox: up to a few minutes', said: '', done: false, active: true });
  const weekly = preparingStage({ name: 'Codex', refresh: true, done: true });
  assert.deepEqual(weekly, { name: 'Getting Codex ready for sandboxes', detail: 'Its weekly refresh: up to a few minutes', said: '', done: true, active: false });
  const said = 'Claude Code could not be made ready for sandboxes, so this sandbox starts without it.';
  const failed = preparingStage({ name: 'Claude Code', refresh: false, done: true, said });
  assert.deepEqual(failed, { name: 'Getting Claude Code ready for sandboxes', detail: 'Once, for every sandbox: up to a few minutes', said, done: false, active: false });
});

test('a fill tells its step and the bytes so far, never a share, and its stop says what it throws away', () => {
  const row = (progress: { step: string; bytes: number | null } | null, done = false) =>
    preparingStage({ name: 'Claude Code', refresh: false, done, progress }).detail;
  assert.equal(row({ step: 'download', bytes: 86_016 * 1024 }), 'Downloading: 88 MB so far');
  assert.equal(row({ step: 'download', bytes: null }), 'Downloading');
  assert.equal(row({ step: 'check', bytes: 292_000_000 }), 'Checking Claude Code');
  assert.equal(row({ step: 'finish', bytes: null }), 'Finishing');
  // Before its first step, a step it does not know, and once done: what it waits for and how long.
  for (const p of [null, { step: 'unpack', bytes: 5 }]) assert.equal(row(p), 'Once, for every sandbox: up to a few minutes');
  assert.equal(row({ step: 'download', bytes: 1 }, true), 'Once, for every sandbox: up to a few minutes');
  assert.ok(!/%/.test(fillProgressWords('Codex', { step: 'download', bytes: 475_000_000 })));
  assert.deepEqual(fillStopWords('Claude Code', false), {
    key: 'Stop and end sandbox',
    means: 'What was downloaded is thrown away; the next sandbox with Claude Code starts over.',
  });
  assert.equal(fillStopWords('Codex', true).means, 'Codex keeps its last copy; the next sandbox refreshes it.');
});

test('the stop says so when another sandbox waits for the same fill, and only then', () => {
  // Nobody else waits: the words as they were.
  assert.deepEqual(fillStopWords('Claude Code', false, 0), fillStopWords('Claude Code', false));
  assert.equal(fillStopWords('Codex', true, 0).means, 'Codex keeps its last copy; the next sandbox refreshes it.');
  // Others wait: the key does what its words say, and the line says what it does to them.
  assert.equal(fillStopWords('Claude Code', false, 1).key, 'Stop and end sandbox');
  assert.equal(
    fillStopWords('Claude Code', false, 1).means,
    'What was downloaded is thrown away; the other sandbox waiting for Claude Code starts the download over.',
  );
  assert.equal(
    fillStopWords('Claude Code', false, 2).means,
    'What was downloaded is thrown away; the 2 other sandboxes waiting for Claude Code start the download over.',
  );
  assert.equal(
    fillStopWords('Codex', true, 1).means,
    'Codex keeps its last copy; the other sandbox waiting for it starts the download over.',
  );
});

test('the preparing row leaves with the environment and once the sandbox is connected', () => {
  const store = new EnvironmentStore();
  const env = { id: '0190f5c8-0000-7000-8000-00000000abcd', name: 'Sandbox', hops: [], state: 'offline', offline: true, sandbox: true } as never;
  store.setEnvironments([env]);
  store.preparing.set('0190f5c8-0000-7000-8000-00000000abcd', { name: 'Claude Code', refresh: false, done: true });
  store.beginConnect('0190f5c8-0000-7000-8000-00000000abcd', 'a1');
  store.onProgress({ target: '0190f5c8-0000-7000-8000-00000000abcd', attempt: 'a1', generation: 0, phase: 'ready' } as never);
  assert.equal(store.preparing.size, 0);
  store.preparing.set('0190f5c8-0000-7000-8000-00000000abcd', { name: 'Claude Code', refresh: false, done: false });
  store.setEnvironments([]);
  assert.equal(store.preparing.size, 0);
});

test('validateSandboxImage accepts OCI image references and rejects flags or shell syntax', () => {
  assert.deepEqual(validateSandboxImage(''), { image: '' });
  assert.deepEqual(validateSandboxImage('  debian:bookworm  '), { image: 'debian:bookworm' });
  assert.deepEqual(validateSandboxImage('ghcr.io/acme/dev:1.0'), { image: 'ghcr.io/acme/dev:1.0' });
  assert.ok('error' in validateSandboxImage('--privileged'));
  assert.ok('error' in validateSandboxImage('alpine;rm -rf /'));
  assert.ok('error' in validateSandboxImage('alpine latest'));
  assert.ok('error' in validateSandboxImage('alpine:'));
});

test('sandbox network labels, New session choice, and session tag', () => {
  assert.equal(sandboxNetworkLabel('none'), 'No network');
  assert.equal(sandboxNetworkLabel('providers'), 'Model providers');
  assert.equal(sandboxNetworkLabel('full'), 'Full network');
  assert.equal(sandboxNetworkHint('none'), 'No network inside the sandbox container.');
  assert.equal(sandboxNetworkHint('providers'), 'Only model providers’ hosts are reachable from the sandbox container.');
  // Only the open network says what a program inside could do with the sign-in.
  assert.equal(
    sandboxNetworkHint('full'),
    'The sandbox proxy can reach public addresses on any port. A program in the sandbox could then send your sandbox sign-in anywhere.',
  );
  const env = sandboxChoiceForProject({ sandbox_image: 'alpine:latest', sandbox_network: 'none' });
  assert.equal(env.id, SANDBOX_TARGET);
  assert.equal(env.name, 'Sandbox');
  assert.equal(env.sandbox, true);
  assert.equal(env.sandbox_image, 'alpine:latest');
  assert.equal(env.sandbox_network, 'none');

  const envStore = new EnvironmentStore();
  const id = '11111111-1111-7111-8111-111111111111';
  envStore.setEnvironments([{
    id,
    name: 'Sandbox (payments)',
    hops: [{ kind: 'docker', container: 'align52-sb-a1b2c3d4e5f6', runtime: 'docker' }],
    state: 'online',
    offline: false,
    sandbox: true,
    sandbox_image: 'debian:bookworm',
    sandbox_network: 'providers',
  }]);
  assert.equal(envStore.sessionPresentation(id, 'term-1').tag, 'Sandbox');
});

test('SandboxStore tracks running and awaiting_settle sandboxes and diff tab IDs', () => {
  const store = new SandboxStore();
  const id = '11111111-1111-7111-8111-111111111111';
  const tab = sandboxDiffTab(id);
  assert.equal(isSandboxDiffTab(tab), true);
  assert.equal(sandboxIdFromDiffTab(tab), id);
  store.upsert({
    id,
    name: 'sandbox-a1b2c3',
    project_id: 'p1',
    project_name: 'payments-api',
    image: 'debian:bookworm',
    runtime: 'docker',
    network: 'providers',
    network_label: 'Model providers',
    container: 'align52-sb-a1b2c3d4e5f6',
    state: 'running',
    branch: 'align52/a1b2c3d4e5f6',
    destination: 'main',
    left_out: false,
    files: 0,
    insertions: 0,
    deletions: 0,
    created: 1,
  });
  assert.equal(store.forProject('p1').length, 1);
  assert.equal(store.awaitingSettle('p1').length, 0);
  store.upsert({ ...store.byId(id)!, state: 'awaiting_settle', files: 2, insertions: 10, deletions: 3 });
  assert.equal(store.awaitingSettle('p1').length, 1);
  store.remove(id);
  assert.equal(store.byId(id), undefined);
});
