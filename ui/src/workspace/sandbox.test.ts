import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { LOCAL_TARGET } from '../client.ts';
import { EnvironmentStore } from './environments.ts';
import {
  DEFAULT_SANDBOX_IMAGE,
  MAX_SANDBOX_IMAGES,
  READY_SANDBOX_IMAGES,
  SANDBOX_TARGET,
  SandboxStore,
  canHaveSandbox,
  fetchBeforeStart,
  fetchStage,
  fetchStopWords,
  laterProgress,
  localSandboxReviewSessions,
  fillProgressWords,
  fillStopWords,
  isSandboxDiffTab,
  preferredSandboxImage,
  preparingStage,
  rememberSandboxImage,
  sandboxChoiceForProject,
  sandboxDiffTab,
  sandboxDisplayTitle,
  sandboxFirstLine,
  sandboxIdFromDiffTab,
  sandboxImageOptions,
  sandboxNetworkHint,
  sandboxNetworkLabel,
  sandboxStateWords,
  sandboxStartStages,
  validateSandboxImage,
  sandboxReach,
  sandboxWay,
} from './sandbox.ts';

test('sandbox helpers offer Sandbox for every local git folder project and preselect the last used image, or debian', () => {
  assert.equal(canHaveSandbox(undefined), false);
  assert.equal(canHaveSandbox({ git: false, kind: 'folder' }), false);
  assert.equal(canHaveSandbox({ git: true, kind: 'scratch' }), false);
  assert.equal(canHaveSandbox({ git: true, kind: 'folder' }), true);

  assert.equal(preferredSandboxImage(undefined), DEFAULT_SANDBOX_IMAGE);
  assert.equal(preferredSandboxImage({ sandbox_images: [] }), 'debian:bookworm');
  assert.equal(
    preferredSandboxImage({ sandbox_images: ['ghcr.io/tidepool/web:2', 'ghcr.io/tidepool/api:1'] }),
    'ghcr.io/tidepool/web:2',
  );
  const legacy = { sandbox_images: ['ghcr.io/tidepool/web:2'], sandbox_default: 'rust:bookworm' };
  assert.equal(preferredSandboxImage(legacy), 'ghcr.io/tidepool/web:2');
});

test('sandbox image menu lists remembered images first, deduplicates ready images, and remembers at most eight', () => {
  assert.deepEqual(
    READY_SANDBOX_IMAGES,
    [
      { image: 'debian:bookworm', label: 'Shell' },
      { image: 'node:22-bookworm', label: 'JavaScript' },
      { image: 'python:3.12-bookworm', label: 'Python scripts' },
      { image: 'rust:bookworm', label: 'Cargo' },
    ],
  );

  // Fresh project: only the four ready images.
  assert.deepEqual(
    sandboxImageOptions({ sandbox_images: [] }).map((o) => [o.image, o.note]),
    [
      ['debian:bookworm', 'Shell'],
      ['node:22-bookworm', 'JavaScript'],
      ['python:3.12-bookworm', 'Python scripts'],
      ['rust:bookworm', 'Cargo'],
    ],
  );

  // Remembered images come first (Last used, then Saved); a remembered ready image appears once in its remembered place.
  const project = {
    sandbox_images: ['node:22-bookworm', 'ghcr.io/tidepool/web:2', 'ghcr.io/tidepool/api:1'],
  };
  assert.deepEqual(
    sandboxImageOptions(project).map((o) => [o.image, o.note]),
    [
      ['node:22-bookworm', 'Last used'],
      ['ghcr.io/tidepool/web:2', 'Saved'],
      ['ghcr.io/tidepool/api:1', 'Saved'],
      ['debian:bookworm', 'Shell'],
      ['python:3.12-bookworm', 'Python scripts'],
      ['rust:bookworm', 'Cargo'],
    ],
  );
  let list: string[] = [];
  for (let i = 1; i <= MAX_SANDBOX_IMAGES; i++) {
    list = rememberSandboxImage(list, `ghcr.io/acme/img:${i}`);
  }
  assert.equal(list.length, MAX_SANDBOX_IMAGES);
  assert.equal(list[0], 'ghcr.io/acme/img:8');
  assert.equal(list[7], 'ghcr.io/acme/img:1');

  list = rememberSandboxImage(list, 'ghcr.io/acme/img:9');
  assert.equal(list.length, MAX_SANDBOX_IMAGES);
  assert.equal(list[0], 'ghcr.io/acme/img:9');
  assert.ok(!list.includes('ghcr.io/acme/img:1'));
  assert.ok(list.includes('ghcr.io/acme/img:2'));

  // Reusing an existing image moves it to index 0 without growing the list.
  list = rememberSandboxImage(list, 'ghcr.io/acme/img:5');
  assert.equal(list.length, MAX_SANDBOX_IMAGES);
  assert.equal(list[0], 'ghcr.io/acme/img:5');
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
  store.networkImages.set('0190f5c8-0000-7000-8000-00000000abcd', null);
  store.setEnvironments([]);
  assert.equal(store.preparing.size, 0);
  assert.equal(store.networkImages.size, 0);
});

test('validateSandboxImage accepts OCI image references and rejects empty, flags or shell syntax', () => {
  assert.ok('error' in validateSandboxImage(''));
  assert.ok('error' in validateSandboxImage('   '));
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
  const env = sandboxChoiceForProject({ sandbox_images: ['alpine:latest'], sandbox_network: 'none' });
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

test('sandbox sidebar titles and state labels cover getting ready, running and awaiting review', () => {
  assert.equal(sandboxStateWords('getting_ready'), 'Starting');
  assert.equal(sandboxStateWords('running'), 'Running');
  assert.equal(sandboxStateWords('awaiting_review'), 'Review');
  assert.equal(sandboxFirstLine('  Fix lap count\nMore detail'), 'Fix lap count');
  assert.equal(sandboxFirstLine('   \n  '), undefined);
  assert.equal(
    sandboxDisplayTitle({ name: 'sandbox-a1b2c3', title: 'Pool export', agent: 'claude' }, 'Fix lap count', 'Claude Code'),
    'Fix lap count',
  );
  assert.equal(
    sandboxDisplayTitle({ name: 'sandbox-a1b2c3', title: 'Pool export', agent: 'claude' }, undefined, 'Claude Code'),
    'Pool export',
  );
  assert.equal(
    sandboxDisplayTitle({ name: 'sandbox-a1b2c3', title: null, agent: 'codex' }, undefined, 'Codex'),
    'Codex',
  );
  assert.equal(
    sandboxDisplayTitle({ name: 'Packaging sandbox', title: null, agent: 'claude' }, undefined, 'Claude Code'),
    'Packaging sandbox',
  );
});

test('EnvironmentStore tracks sandbox project links, persists sandbox tabs across restarts, and excludes sandboxes from hasRemoteEnvironments', () => {
  const backing = new Map<string, string>();
  const storage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => { backing.set(k, v); },
  };
  const store = new EnvironmentStore(storage);
  const sbId = '66666666-6666-7666-8666-666666666666';
  store.setEnvironments([{
    id: sbId,
    name: 'sandbox-666666',
    hops: [{ kind: 'docker', container: 'align52-sb-666666', runtime: 'docker' }],
    state: 'online',
    offline: false,
    sandbox: true,
    sandbox_project_id: 'proj-tidepool',
    sandbox_image: 'node:22-bookworm',
    sandbox_network: 'providers',
  }]);
  assert.equal(store.isSandboxTarget(sbId), true);
  assert.equal(store.sandboxProjectFor(sbId), 'proj-tidepool');
  assert.equal(store.hasRemoteEnvironments(), false, 'ephemeral sandboxes alone do not count as linked remote environments');
  store.bindSandboxTab('term-sb-1', sbId, 'proj-tidepool');

  // After restart, a fresh EnvironmentStore recovers the sandbox tab mapping so reconcile keeps the tab until reconnect.
  const restarted = new EnvironmentStore(storage);
  assert.equal(restarted.tabTarget.get('term-sb-1'), sbId);
  assert.equal(restarted.isSandboxTarget(sbId), true);
  restarted.pruneSandboxTabs(new Set());
  assert.equal(restarted.tabTarget.has('term-sb-1'), false);
});

test('localSandboxReviewSessions keeps only live local sessions of this project and excludes sandbox and remote sessions', () => {
  const sandboxTarget = '66666666-6666-7666-8666-666666666666';
  const sshTarget = '77777777-7777-7777-8777-777777777777';
  const sessions = [
    { id: 's-local', project_id: 'p1', agent: 'codex', terminal_id: 't-local', state: 'idle' as const, name: 'Lap tests', thought_id: null },
    { id: 's-sandbox-tab', project_id: 'p1', agent: 'claude', terminal_id: 't-sb', state: 'working' as const, name: 'In sandbox', thought_id: null },
    { id: 's-sandbox-row', project_id: 'p1', agent: 'claude', terminal_id: 't-sb2', state: 'idle' as const, name: 'Sandbox row', thought_id: null, sourceTarget: sandboxTarget },
    { id: 's-ssh', project_id: 'p1', agent: 'codex', terminal_id: 't-ssh', state: 'idle' as const, name: 'Remote box', thought_id: null, sourceTarget: sshTarget },
    { id: 's-other-proj', project_id: 'p2', agent: 'claude', terminal_id: 't-other', state: 'idle' as const, name: 'Other project', thought_id: null },
    { id: 's-ended', project_id: 'p1', agent: 'claude', terminal_id: null, state: 'ended' as const, name: 'Old', thought_id: null },
  ];
  const running = { state: 'running' as const };
  const terminals = new Map<string, { state: 'running'; sourceTarget?: string }>([
    ['t-local', running],
    ['t-sb', running],
    ['t-sb2', running],
    ['t-ssh', { state: 'running', sourceTarget: sshTarget }],
    ['t-other', running],
  ]);
  const tabTargets = new Map([['t-sb', sandboxTarget]]);
  const got = localSandboxReviewSessions('p1', sessions, terminals, new Map(), new Set(), tabTargets);
  assert.deepEqual(got, [
    { id: 's-local', maker: 'codex', by: 'Codex', works: 'Lap tests', state: 'idle' },
  ]);
});

test('the sandbox network check, transfer and cache hit all keep Start at step 02', () => {
  const image = 'debian:bookworm';
  const pulling = {image:'network', done:false};
  for (const [network, detail, cells, ready] of [
    [undefined, 'Checking', 0, false],
    [pulling, 'Downloading', 0, false],
    [{...pulling, progress:{done:3}}, 'Downloading: 3 parts so far', 3, false],
    [{...pulling, done:true}, 'Image ready', 'ready', true],
    [null, 'Image ready', 'ready', true],
  ] as const) {
    const rows = sandboxStartStages(image, network);
    assert.deepEqual(rows.map(s => s.name), ['Prepare', 'Start sandbox']);
    const prepare = rows[0]!;
    assert.equal(prepare.detail, detail);
    assert.equal('cells' in prepare && prepare.cells, cells);
    assert.equal(prepare.done, ready);
    assert.equal(rows[1]!.active, ready);
  }
  assert.deepEqual(sandboxStartStages(image, 'none'), [{name:'Start sandbox', detail:image, done:false, active:true}]);
});

test('a new sandbox says the one fact in its way, the nearest first, and only what a press here can remedy', () => {
  const folder = { kind: 'folder' as const, git: true, folder: '/Users/sam/projects/tapped' }, agent = { id: 'claude', name: 'Claude Code' };
  const here = { folder, agent, here: true, machine: 'This computer', runtime: { runtime: 'docker' } };
  assert.deepEqual(sandboxWay(here), { can: true });
  assert.deepEqual(sandboxWay({ ...here, runtime: { runtime: 'podman', running: true } }), { can: true });
  assert.deepEqual(sandboxWay({ ...here, folder: { kind: 'scratch', git: false, folder: '' } }), { can: false, why: 'No folder in Scratch' });
  assert.deepEqual(sandboxWay({ ...here, folder: { ...folder, git: false }, runtime: { runtime: null } }), { can: false, why: 'No Git repository in tapped' });
  assert.equal(sandboxWay({ ...here, folder: { ...folder, git: false, folder: 'C:\\work\\notes\\' } }).why, 'No Git repository in notes');
  assert.deepEqual(sandboxWay({ ...here, runtime: { runtime: null } }), { can: false, why: 'Docker is not installed', remedy: 'get-docker' });
  assert.deepEqual(sandboxWay({ ...here, runtime: { runtime: 'docker', running: false } }), { can: false, why: 'Docker is not running' });
  assert.deepEqual(sandboxWay({ ...here, runtime: { runtime: 'podman', running: false } }), { can: false, why: 'Podman is not running' });
  assert.deepEqual(sandboxWay({ ...here, agent: { id: 'pi', name: 'Pi' } }), { can: false, why: 'Pi does not run in sandboxes' });
  // The runtime first, then the Git that would review what a sandbox changed.
  assert.deepEqual(sandboxWay({ ...here, runtime: { runtime: 'docker', running: true, git: '2.39.5' } }), { can: false, why: 'Git 2.39.5 is older than 2.41' });
  assert.deepEqual(sandboxWay({ ...here, runtime: { runtime: 'docker', running: true, git: '' } }), { can: false, why: 'Git is not installed' });
  assert.equal(sandboxWay({ ...here, runtime: { runtime: 'docker', running: false, git: '2.39.5' } }).why, 'Docker is not running');
  assert.deepEqual(sandboxWay({ ...here, runtime: { runtime: 'docker', running: true, git: null } }), { can: true });
  // Another machine is not this computer's to change.
  assert.deepEqual(sandboxWay({ ...here, here: false, machine: 'devbox', runtime: { runtime: null } }), { can: false, why: 'No Docker on devbox' });
  assert.deepEqual(sandboxWay({ ...here, here: false, machine: 'devbox', runtime: { runtime: 'podman', running: false } }), { can: false, why: 'Podman is not running on devbox' });
  const far = { ...here, here: false, machine: 'devbox' };
  assert.equal(sandboxWay({ ...far, runtime: { runtime: 'docker', running: true, git: '2.39.5' } }).why, 'Git 2.39.5 on devbox is older than 2.41');
  assert.equal(sandboxWay({ ...far, runtime: { runtime: 'docker', running: true, git: '' } }).why, 'No Git on devbox');
  // An older machine does not say whether its runtime runs, and one not asked yet says nothing: the start asks it.
  assert.deepEqual(sandboxWay({ ...here, here: false, machine: 'devbox', runtime: { runtime: 'docker', running: null } }), { can: true });
  assert.deepEqual(sandboxWay({ ...here, runtime: undefined }), { can: true });
  // Said by the line that says why nothing starts at all.
  assert.deepEqual(sandboxWay({ ...here, agent: undefined }), { can: false });
});

test('what a sandbox can reach is said in the words of its setting', () => {
  assert.deepEqual([undefined, 'none', 'providers', 'full'].map(n => sandboxReach(n as never)), ['Only model providers', 'Nothing', 'Only model providers', 'Any public address']);
});
