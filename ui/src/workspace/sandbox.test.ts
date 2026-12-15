import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { EnvironmentStore } from './environments.ts';
import {
  SANDBOX_TARGET,
  SandboxStore,
  hasSandboxImage,
  fetchBeforeStart,
  fetchStage,
  fetchStopWords,
  laterProgress,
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
  assert.equal(fillStopWords('Codex', true).means, 'The next sandbox with Codex makes it ready again first.');
});

test('the stop says so when another sandbox waits for the same fill, and only then', () => {
  // Nobody else waits: the words as they were.
  assert.deepEqual(fillStopWords('Claude Code', false, 0), fillStopWords('Claude Code', false));
  assert.equal(fillStopWords('Codex', true, 0).means, 'The next sandbox with Codex makes it ready again first.');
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
    'The other sandbox waiting for Codex starts the download over.',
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

// The download of the image a sandbox's way out runs in, before the sandbox starts (sandbox-live.ts
// `startSandboxRequest`). A stand-in host records the calls in their order. The tests wait for what the page does, never
// for a time: `fetching` settles when the page asks for the download, by then the stage is up and the poll is set.
function standIn(answers: { needed?: boolean; fetch?: () => Promise<unknown>; progress?: unknown }) {
  const calls: string[] = [];
  let asked: () => void = () => {};
  const fetching = new Promise<void>((r) => { asked = r; });
  const ask = async (name: string, args: Record<string, unknown>) => {
    calls.push(name);
    if (name === 'host.sandbox_fetch_needed') return { needed: answers.needed ?? false, image: 'docker.io/library/buildpack-deps:bookworm-curl' };
    if (name === 'host.sandbox_fetch_progress') return { progress: answers.progress ?? null };
    if (name === 'host.sandbox_fetch') {
      assert.equal(typeof args.ticket, 'string');
      asked();
      return answers.fetch ? answers.fetch() : { stopped: false };
    }
    throw new Error(`unexpected ${name}`);
  };
  return { calls, ask, fetching };
}

test('a sandbox without a network asks for no image and waits for nothing', async () => {
  const host = standIn({ needed: true });
  const shown: string[] = [];
  const got = await fetchBeforeStart(host.ask, 'none', 't1', { shown: (i) => shown.push(i), progress: () => {} });
  assert.equal(got, 'none');
  assert.deepEqual(host.calls, []);
  assert.deepEqual(shown, []);
});

test('an image that is there shows no download stage', async () => {
  const host = standIn({ needed: false });
  const shown: string[] = [];
  assert.equal(await fetchBeforeStart(host.ask, 'providers', 't1', { shown: (i) => shown.push(i), progress: () => {} }), 'present');
  assert.deepEqual(host.calls, ['host.sandbox_fetch_needed']);
  assert.deepEqual(shown, []);
});

test('the stages show the download before it begins, and how far it is while it runs', async () => {
  // The poll's timer is moved by hand: the test decides when a second has passed, not the machine's speed.
  mock.timers.enable({ apis: ['setInterval'] });
  try {
    let finish: (v: unknown) => void = () => {};
    const host = standIn({ needed: true, progress: { done: 2 }, fetch: () => new Promise((r) => { finish = r; }) });
    const seen: string[] = [];
    let told: () => void = () => {};
    const progressed = new Promise<void>((r) => { told = r; });
    const running = fetchBeforeStart(host.ask, 'full', 't1', {
      shown: (image) => seen.push(`shown ${image}`),
      progress: (p) => { if (p) { seen.push(`progress ${p.done}`); told(); } },
    });
    await host.fetching;
    assert.deepEqual(seen, ['shown docker.io/library/buildpack-deps:bookworm-curl']);
    assert.ok(host.calls.indexOf('host.sandbox_fetch_needed') < host.calls.indexOf('host.sandbox_fetch'));
    assert.ok(!host.calls.includes('host.sandbox_fetch_progress'));
    mock.timers.tick(1000);
    assert.equal(host.calls.filter((c) => c === 'host.sandbox_fetch_progress').length, 1, 'a second on, the page asks how far');
    await progressed;
    assert.deepEqual(seen, ['shown docker.io/library/buildpack-deps:bookworm-curl', 'progress 2']);
    finish({ stopped: false });
    assert.equal(await running, 'fetched');
    const polled = host.calls.length;
    mock.timers.tick(60_000);
    assert.equal(host.calls.length, polled, 'no progress is asked once the download ended');
  } finally {
    mock.timers.reset();
  }
});

test('a stopped or failed download starts nothing', async () => {
  const stopped = standIn({ needed: true, fetch: async () => ({ stopped: true }) });
  assert.equal(await fetchBeforeStart(stopped.ask, 'providers', 't1', { shown: () => {}, progress: () => {} }), 'stopped');
  const failed = standIn({ needed: true, fetch: async () => { throw new Error('The sandbox did not start: Docker could not download it.'); } });
  await assert.rejects(fetchBeforeStart(failed.ask, 'providers', 't1', { shown: () => {}, progress: () => {} }), /did not start/);
  for (const host of [stopped, failed]) assert.ok(!host.calls.includes('host.sandbox_start'));
  // An app without the calls goes on to its start, which downloads the image itself.
  const old = async () => { throw Object.assign(new Error('unknown'), { code: 'unknown' }); };
  assert.equal(await fetchBeforeStart(old, 'providers', 't1', { shown: () => {}, progress: () => {} }), 'present');
});

test('the download stage says what for, once, and how far, with no image name and no total; its stop says what stopping does', () => {
  const image = 'docker.io/library/buildpack-deps:bookworm-curl';
  assert.deepEqual(fetchStage({ image, done: false }), {
    name: 'Getting sandbox networks ready',
    detail: 'Once, for every sandbox',
    hint: image,
    done: false,
    active: true,
  });
  assert.equal(fetchStage({ image, done: false, progress: { done: 0 } }).detail, 'Once, for every sandbox');
  assert.equal(fetchStage({ image, done: false, progress: { done: 1 } }).detail, 'Downloading: 1 part so far');
  assert.equal(fetchStage({ image, done: false, progress: { done: 2 } }).detail, 'Downloading: 2 parts so far');
  assert.equal(fetchStage({ image, done: true, progress: { done: 7 } }).detail, 'Once, for every sandbox');
  for (const p of [0, 1, 5].map((done) => fetchStage({ image, done: false, progress: { done } }))) {
    assert.ok(!/%|buildpack| of /.test(p.detail), p.detail);
  }
  assert.deepEqual(fetchStopWords(), { key: 'Stop download', means: 'The sandbox does not start. The parts already downloaded stay for next time.' });
});

test('the count of parts never goes backwards', () => {
  assert.deepEqual(laterProgress(null, { done: 2 }), { done: 2 });
  assert.deepEqual(laterProgress({ done: 2 }, { done: 3 }), { done: 3 });
  // A download begun again after another start's was stopped tells its lines anew: the parts already there stay.
  assert.deepEqual(laterProgress({ done: 3 }, { done: 1 }), { done: 3 });
  // A runtime that tells no parts leaves what was shown.
  assert.deepEqual(laterProgress({ done: 3 }, null), { done: 3 });
  assert.equal(laterProgress(undefined, null), null);
});

test('a stop pressed as the download ends still starts nothing', async () => {
  // The runtime finished just before the stop reached it: the host answers that it downloaded, but the person pressed
  // the key whose words said no sandbox starts.
  let pressed = false;
  let finish: (v: unknown) => void = () => {};
  const host = standIn({ needed: true, fetch: () => new Promise((r) => { finish = r; }) });
  const running = fetchBeforeStart(host.ask, 'providers', 't1', { shown: () => {}, progress: () => {}, stopped: () => pressed });
  await host.fetching;
  pressed = true;
  finish({ stopped: false });
  assert.equal(await running, 'stopped');
  assert.ok(!host.calls.includes('host.sandbox_start'));
  const untouched = standIn({ needed: true });
  assert.equal(await fetchBeforeStart(untouched.ask, 'providers', 't2', { shown: () => {}, progress: () => {}, stopped: () => false }), 'fetched');
});