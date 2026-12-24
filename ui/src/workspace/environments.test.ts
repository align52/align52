import assert from 'node:assert/strict';
import test from 'node:test';
import { LOCAL_TARGET, type Environment, recordKey } from '../client.ts';
import {
  EnvironmentStore,
  missingCommand,
  LOCAL_ENVIRONMENT,
  discoveredAddress,
  discoveredSourceLabel,
  environmentAddress,
  environmentCoreHint,
  environmentCoreLine,
  environmentKind,
  environmentSessionsLine,
  environmentStopLine,
  notInSidebar,
  keptWorktreesLine,
  projectsLeft,
  removalQuestionLines,
  removalUnknownLines,
  removingLine,
  removedLines,
  environmentStateLabel,
  formatBytes,
  formatMachine,
  nameFromSshDestination,
  parseHostKeyLabel,
  rolloutErrorMessage,
  validateSshDestination,
} from './environments.ts';

const DEVBOX_ID = '22222222-2222-7222-8222-222222222222';
const STAGING_ID = '33333333-3333-7333-8333-333333333333';
const API_DEV_ID = '44444444-4444-7444-8444-444444444444';
const UBUNTU_ID = '55555555-5555-7555-8555-555555555555';

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
  };
}

const sampleEnvs = (): Environment[] => [
  { id: UBUNTU_ID, name: 'Ubuntu', hops: [{ kind: 'wsl', distro: 'Ubuntu' }], state: 'offline', offline: true, asleep: true },
  { id: DEVBOX_ID, name: 'devbox', hops: [{ kind: 'ssh', host: 'sam@devbox' }], state: 'online', offline: false },
  { id: STAGING_ID, name: 'staging', hops: [{ kind: 'ssh', host: 'sam@staging' }], state: 'offline', offline: true },
  { id: API_DEV_ID, name: 'api-dev', hops: [{ kind: 'ssh', host: 'sam@devbox' }, { kind: 'docker', container: 'api-dev', runtime: 'docker' }], state: 'online', offline: false },
];

test('environment kind, address and state labels match the decided screens', () => {
  const envs = sampleEnvs();
  assert.equal(environmentKind(LOCAL_ENVIRONMENT), 'Local');
  assert.equal(environmentAddress(LOCAL_ENVIRONMENT, envs), 'localhost');
  assert.equal(environmentStateLabel(LOCAL_ENVIRONMENT), 'Connected');

  assert.equal(environmentKind(envs[0]!), 'WSL 2');
  assert.equal(environmentAddress(envs[0]!, envs), 'wsl://Ubuntu');
  assert.equal(environmentStateLabel(envs[0]!), 'Asleep');

  assert.equal(environmentKind(envs[1]!), 'SSH');
  assert.equal(environmentAddress(envs[1]!, envs), 'sam@devbox');
  assert.equal(environmentStateLabel(envs[1]!), 'Connected');

  assert.equal(environmentKind(envs[2]!), 'SSH');
  assert.equal(environmentStateLabel(envs[2]!), 'Offline');

  assert.equal(environmentKind(envs[3]!), 'Container');
  assert.equal(environmentAddress(envs[3]!, envs), 'devbox / api-dev');

  assert.equal(discoveredSourceLabel({ name: 'buildbox', hops: [{ kind: 'ssh', host: 'sam@buildbox' }], source: 'ssh_config' }), 'SSH config');
  assert.equal(discoveredSourceLabel({ name: 'Debian', hops: [{ kind: 'wsl', distro: 'Debian' }], source: 'wsl' }), 'Installed WSL distribution');
  assert.equal(discoveredSourceLabel({ name: 'web-dev', hops: [{ kind: 'docker', container: 'web-dev', runtime: 'docker' }], source: 'container' }), 'Running on this computer');
  assert.equal(discoveredSourceLabel({ name: 'worker-dev', hops: [{ kind: 'ssh', host: 'sam@devbox' }, { kind: 'docker', container: 'worker-dev', runtime: 'docker' }], source: 'container', parent: 'devbox' }), 'Running on devbox');
  assert.equal(discoveredAddress({ name: 'worker-dev', hops: [{ kind: 'ssh', host: 'sam@devbox' }, { kind: 'docker', container: 'worker-dev', runtime: 'docker' }], source: 'container', parent: 'devbox' }, envs), 'devbox / worker-dev');
});

test('SSH destination validation matches the contract target rules', () => {
  assert.deepEqual(validateSshDestination('sam@devbox'), { host: 'sam@devbox' });
  assert.deepEqual(validateSshDestination(' [::1] '), { host: '[::1]' });
  assert.equal(nameFromSshDestination('sam@buildbox'), 'buildbox');
  assert.equal(nameFromSshDestination('devbox:2222'), 'devbox');
  assert.ok('error' in validateSshDestination(''));
  assert.ok('error' in validateSshDestination('-oProxyCommand=evil'));
  assert.ok('error' in validateSshDestination('sam@devbox; id'));
  assert.ok('error' in validateSshDestination('sam@devbox $(whoami)'));
  assert.ok('error' in validateSshDestination('@devbox'));
  assert.ok('error' in validateSshDestination('sam@'));
});

test('first rollout shows the four steps and a second connection shows none', () => {
  const storage = memoryStorage();
  const store = new EnvironmentStore(storage);
  store.setEnvironments(sampleEnvs().map((e) => e.id === DEVBOX_ID ? { ...e, state: 'offline', offline: true } : e));

  const first = store.beginConnect(DEVBOX_ID, 'attempt-1');
  assert.equal(first.showSteps, true);
  assert.equal(first.done.auth, false);

  store.onProgress({ target: DEVBOX_ID, attempt: 'attempt-1', generation: 1, phase: 'probe', os: 'linux', arch: 'x86_64' });
  assert.equal(store.rollouts.get(DEVBOX_ID)?.done.auth, true);
  assert.equal(formatMachine(store.rollouts.get(DEVBOX_ID)?.os, store.rollouts.get(DEVBOX_ID)?.arch), 'Linux x86_64');

  store.onProgress({ target: DEVBOX_ID, attempt: 'attempt-1', generation: 1, phase: 'push', sent: 2_100_000, total: 2_100_000 });
  assert.equal(store.rollouts.get(DEVBOX_ID)?.done.probe, true);
  assert.equal(store.rollouts.get(DEVBOX_ID)?.done.push, true);
  assert.equal(formatBytes(store.rollouts.get(DEVBOX_ID)!.total!), '2.1 MB');

  store.onProgress({ target: DEVBOX_ID, attempt: 'attempt-1', generation: 1, phase: 'ready' });
  assert.deepEqual(store.rollouts.get(DEVBOX_ID)?.done, { auth: true, probe: true, push: true, ready: true });
  assert.equal(store.rolledOut.has(DEVBOX_ID), true);

  // Second connection skips the four steps on warm cache (including after a fresh window reload).
  const reloaded = new EnvironmentStore(storage);
  reloaded.setEnvironments(sampleEnvs().map((e) => e.id === DEVBOX_ID ? { ...e, state: 'offline', offline: true } : e));
  const second = reloaded.beginConnect(DEVBOX_ID, 'attempt-2');
  assert.equal(second.showSteps, false);
  reloaded.onProgress({ target: DEVBOX_ID, attempt: 'attempt-2', generation: 2, phase: 'probe' });
  reloaded.onProgress({ target: DEVBOX_ID, attempt: 'attempt-2', generation: 2, phase: 'start' });
  reloaded.onProgress({ target: DEVBOX_ID, attempt: 'attempt-2', generation: 2, phase: 'ready' });
  assert.equal(reloaded.rollouts.get(DEVBOX_ID)?.showSteps, false);
});

test('sign-in prompts respect generation fencing, consume once, and parse host key fingerprints', () => {
  const store = new EnvironmentStore(memoryStorage());
  store.setEnvironments(sampleEnvs());
  assert.equal(store.onPrompt({ target: DEVBOX_ID, attempt: 'a1', generation: 2, prompt: 'p1', kind: 'password', label: 'Password for sam' }), true);
  assert.equal(store.prompts.get(DEVBOX_ID)?.prompt, 'p1');
  // Stale generation prompt is ignored.
  assert.equal(store.onPrompt({ target: DEVBOX_ID, attempt: 'a0', generation: 1, prompt: 'p0', kind: 'password', label: 'Stale' }), false);
  assert.equal(store.prompts.get(DEVBOX_ID)?.prompt, 'p1');
  // Consumed once only.
  assert.equal(store.consumePrompt(DEVBOX_ID, 'p1'), true);
  assert.equal(store.consumePrompt(DEVBOX_ID, 'p1'), false);
  assert.equal(store.prompts.get(DEVBOX_ID), undefined);

  assert.deepEqual(parseHostKeyLabel({
    label: 'ED25519 fingerprint\nSHA256:LRc9+jdYYjhVtzIcH8gy7GFvjiPkUn0HkiED0Mv4xaQ',
  }), {
    heading: 'ED25519 fingerprint',
    fingerprint: 'SHA256:LRc9+jdYYjhVtzIcH8gy7GFvjiPkUn0HkiED0Mv4xaQ',
  });
  assert.equal(rolloutErrorMessage('devbox', 'timeout'), 'Connecting to devbox timed out.');
});

test('offline rows keep their last seen state, sleep shows reconnecting, and local rows have no tag', () => {
  const store = new EnvironmentStore(memoryStorage());
  store.setEnvironments(sampleEnvs());

  // Local session never shows an environment tag.
  const localPres = store.sessionPresentation(LOCAL_TARGET, 't-local', { s: 'working', words: 'Working' });
  assert.equal(localPres.tag, '');
  assert.equal(localPres.offline, false);

  // Offline staging session preserves its last seen state keyed by (target, id).
  store.lastSeen.set(recordKey(STAGING_ID, 't-1'), { s: 'asks', words: 'Asks permission' });
  const offPres = store.sessionPresentation(STAGING_ID, 't-1');
  assert.equal(offPres.tag, 'staging');
  assert.equal(offPres.offline, true);
  assert.equal(offPres.stateLabel, 'Offline');
  assert.equal(offPres.lastSeenLabel, 'Last seen waiting');
  assert.equal(offPres.lastSeenState, 'asks');

  // Sleep loss shows Reconnecting after sleep (not dimmed offline), and environment_back clears it.
  store.onLost({ target: DEVBOX_ID, generation: 3, code: 'sleep' }, () => [{ target: DEVBOX_ID, id: 't-2', cue: { s: 'working', words: 'Working' } }]);
  const sleepPres = store.sessionPresentation(DEVBOX_ID, 't-2');
  assert.equal(sleepPres.tag, 'devbox');
  assert.equal(sleepPres.offline, false);
  assert.equal(sleepPres.reconnecting, true);
  assert.equal(sleepPres.stateLabel, 'Reconnecting after sleep');

  store.onBack({ target: DEVBOX_ID, generation: 4 });
  const backPres = store.sessionPresentation(DEVBOX_ID, 't-2');
  assert.equal(backPres.reconnecting, false);
  assert.equal(backPres.offline, false);
  assert.equal(backPres.tag, 'devbox');

  // Container without agent reports No agent installed keyed by (target, id).
  store.setMissingAgent({ target: API_DEV_ID, id: 't-3', project: 'p1', agent: 'claude' });
  const missingPres = store.sessionPresentation(API_DEV_ID, 't-3');
  assert.equal(missingPres.tag, 'api-dev');
  assert.equal(missingPres.missingAgent, true);
  assert.equal(missingPres.stateLabel, 'No agent installed');
});

test('Settings names the build of the core that serves an environment, and says when an older one stays for its sessions', () => {
  assert.equal(environmentCoreLine({ state: 'offline', core: { build: '4.1.0+aaaaaaaaaaaa', retiring: false } }), '');
  assert.equal(environmentCoreLine({ state: 'online' }), '');
  assert.equal(environmentCoreLine({ state: 'online', core: { build: '4.1.0+aaaaaaaaaaaa', retiring: false } }), 'Runs Align52 4.1.0.', 'the version in plain words');
  assert.equal(environmentCoreHint({ core: { build: '4.1.0+aaaaaaaaaaaa', retiring: false } }), 'Build 4.1.0+aaaaaaaaaaaa', 'the source hash only in the hint, for support');
  assert.equal(environmentCoreLine({ state: 'online', core: { build: '4.0.9+bbbbbbbbbbbb', retiring: true } }),
    'Runs Align52 4.0.9. Sessions started before the update keep it until they end.');
});

test('an environment that is not connected says so instead of offering a stop', () => {
  assert.equal(environmentSessionsLine({ name: 'devbox', state: 'offline' }, undefined), 'devbox is offline. Its sessions can be stopped once it is connected again.');
  assert.equal(environmentSessionsLine({ name: 'devbox', state: 'offline', asleep: true }, 3), 'devbox is asleep. Its sessions can be stopped once it is connected again.');
  assert.equal(environmentSessionsLine({ name: 'devbox', state: 'connecting' }, undefined), 'Connecting to devbox. Its sessions show once it is connected.');
  assert.equal(environmentSessionsLine({ name: 'devbox', state: 'online' }, undefined), '');
  assert.equal(environmentSessionsLine({ name: 'devbox', state: 'online' }, 0), 'No sessions running.');
  assert.equal(environmentSessionsLine({ name: 'devbox', state: 'online' }, 1), 'One session runs here.');
  assert.equal(environmentSessionsLine({ name: 'devbox', state: 'online' }, 2), '2 sessions run here.');
  assert.equal(environmentStopLine({ name: 'devbox' }), 'Outside the sidebar. Stopping a session on devbox keeps its history.');
});

test('Settings lists with a stop only the sessions of an environment that the sidebar does not show', () => {
  const sessions = [{ terminal: 't1' }, { terminal: 't2' }, { terminal: 't3' }];
  const listed = new Set([recordKey('env-a', 't1'), recordKey('env-a', 't3'), recordKey('env-b', 't2')]);
  assert.deepEqual(notInSidebar('env-a', sessions, listed), [{ terminal: 't2' }], 'the same terminal on another environment is another session');
  assert.deepEqual(notInSidebar('env-a', sessions, new Set([recordKey('env-a', 't1'), recordKey('env-a', 't2'), recordKey('env-a', 't3')])), [], 'all in the sidebar: none listed again');
  assert.deepEqual(notInSidebar('env-a', [], listed), []);
});

test('the question before removing Align52 names the environment, the sessions that end, the list it leaves and what stays', () => {
  assert.deepEqual(removalQuestionLines('devbox', { terminals: 2, keep: [], projects: [], projects_unlisted: false }), [
    'Remove Align52 from devbox? Its builds and data there go. Its 2 sessions end.',
    'devbox leaves this computer’s list; adding it again sets it up afresh.',
  ]);
  assert.equal(removalQuestionLines('devbox', { terminals: 1, keep: [], projects: [], projects_unlisted: false })[0], 'Remove Align52 from devbox? Its builds and data there go. Its 1 session ends.');
  assert.equal(removalQuestionLines('devbox', { terminals: 0, keep: [], projects: [], projects_unlisted: false })[0], 'Remove Align52 from devbox? Its builds and data there go. No session runs there.');
  const keep = ['/home/ada/.local/share/align52/worktrees/0123456789ab', '/home/ada/.local/share/align52/worktrees/0123456789ac', '/home/ada/.local/share/align52/worktrees/0123456789ad'];
  assert.equal(removalQuestionLines('devbox', { terminals: 0, keep, projects: [], projects_unlisted: false }).at(-1), '3 worktrees with unfinished work stay in /home/ada/.local/share/align52/worktrees.');
  assert.equal(keptWorktreesLine(keep.slice(0, 1)), '1 worktree with unfinished work stays in /home/ada/.local/share/align52/worktrees.');
  assert.equal(keptWorktreesLine([]), '');
});

test('after the removal Settings says what went and what stays, and when the environment could not leave the list', () => {
  const removal = { remove: ['/h/a', '/h/b'], keep: [], left: ['/h/.local/share/align52/notes.txt', '/h/.local/share/align52'] };
  assert.deepEqual(removedLines('devbox', removal), [
    'Removed Align52 from devbox: 2 items.',
    '1 item Align52 did not make or could not remove stays there: notes.txt.',
  ]);
  assert.deepEqual(removedLines('devbox', { remove: ['/h/a'], keep: [], left: [] }, 'It is a member of a linked project.'), [
    'Removed Align52 from devbox: 1 item.',
    'devbox stays in this computer’s list. It is a member of a linked project.',
  ]);
});

test('after the removal Settings says that the branches of removed or kept worktrees stay', () => {
  const gone = { remove: ['/h/.local/share/align52/worktrees/0123456789ab'], keep: [], left: [] };
  assert.deepEqual(removedLines('devbox', gone), [
    'Removed Align52 from devbox: 1 item.',
    'The branches of Align52’s worktrees stay in the projects’ repositories, named align52/….',
  ]);
  const kept = { remove: [], keep: ['/h/.local/share/align52/worktrees/0123456789ab'], left: [] };
  assert.ok(removedLines('devbox', kept).includes('The branches of Align52’s worktrees stay in the projects’ repositories, named align52/….'));
});
test('what Align52 wrote into projects is said in the question, and listed by project and kind after the removal', () => {
  const projects = [
    { folder: '/home/ada/shop', kinds: ['permissions', 'guide', 'hooks', 'instructions'] },
    { folder: '/home/ada/notes', kinds: ['hooks'] },
  ];
  assert.equal(removalQuestionLines('devbox', { terminals: 0, keep: [], projects, projects_unlisted: false }).at(-1), 'Its entries in 2 projects stay and do nothing without Align52.');
  assert.deepEqual(projectsLeft({ projects, projects_unlisted: false }), {
    line: 'Align52’s entries in these projects stay and do nothing without it.',
    rows: [
      '/home/ada/shop: guide in .align52, block in AGENTS.md or CLAUDE.md, page hooks, board permissions',
      '/home/ada/notes: page hooks',
    ],
  });
  assert.equal(projectsLeft({ projects, projects_unlisted: true }).line, 'Align52’s entries in these projects stay and do nothing without it. Others could not be listed.');
  assert.deepEqual(projectsLeft({ projects: [], projects_unlisted: true }), { line: 'Align52’s entries in projects stay and do nothing without it; they could not be listed.', rows: [] });
  assert.equal(removalQuestionLines('devbox', { terminals: 0, keep: [], projects: [], projects_unlisted: true }).at(-1), 'Its entries in projects stay and do nothing without Align52.');
  assert.deepEqual(projectsLeft({ projects: [], projects_unlisted: false }), { line: '', rows: [] });
  assert.equal(removalQuestionLines('devbox', { terminals: 0, keep: [], projects: [], projects_unlisted: false }).length, 2);
});

test('while the removal runs that is said, and when no answer came the outcome is said to be unknown, never failed', () => {
  assert.equal(removingLine('devbox'), 'Removing Align52 from devbox… This can take a few minutes.');
  const lines = removalUnknownLines('devbox');
  assert.deepEqual(lines, [
    'devbox did not answer before the connection ended, so what was removed is not known.',
    'On devbox, look at ~/.local/share/align52 and ~/.local/bin/align52.',
    'devbox stays in this computer’s list and connects only when you choose it here.',
  ]);
  assert.ok(!lines.some((l) => /fail/i.test(l)));
});
test('pickers share a request, then the rollout, without losing early progress or retrying removal', async () => {
  const store = new EnvironmentStore(memoryStorage());
  store.setEnvironments(sampleEnvs());
  let calls = 0;
  const start = async () => ({attempt:String(++calls)});
  const id = STAGING_ID;
  assert.equal(store.canOfferConnection(id),true);
  assert.equal(store.canOfferConnection(DEVBOX_ID),false);
  assert.equal(store.canOfferConnection('missing'),false);
  const a = store.requestConnection(id,false,start);
  assert.equal(store.canOfferConnection(id),false);
  const b = store.requestConnection(id,false,start);
  store.onProgress({target:id,generation:1,attempt:'1',phase:'probe'});
  assert.deepEqual(await Promise.all([a,b]),['1','1']);
  assert.equal(await store.requestConnection(id,false,start),'1');
  assert.equal(store.rollouts.get(id)?.phase,'probe');
  store.onProgress({target:id,generation:1,attempt:'1',phase:'failed',code:'timeout'});
  assert.ok(store.canOfferConnection(id));
  for (const removal of ['removing','unknown'] as const) {
    store.setEnvironments([{...sampleEnvs()[2]!,removal}]);
    assert.ok(!store.canOfferConnection(id));
    await assert.rejects(store.requestConnection(id,false,start));
    if (removal === 'removing') await assert.rejects(store.requestConnection(id,true,start));
  }
  assert.equal(calls,1);
  assert.equal(await store.requestConnection(id,true,start),'2');
  store.onBack({target:id,generation:2});
  assert.equal(store.environmentById(id)?.removal,undefined);
  assert.equal(store.connecting(id),false);
  store.onLost({target:id,generation:2,code:'disconnected'});
  assert.equal(store.canOfferConnection(id),true);
});

test('a missing agent command is distinct from a failing check', () => {
  for (const reason of ['exited with status 127 (pi: command not found).', 'was not found.',
    'spawn pi ENOENT','No such file or directory (os error 2)']) {
    assert.ok(missingCommand('For Pi on this computer, pi --version '+reason));
  }
  for (const reason of [null,'exited with status 1270.', 'exited with status 2 (was not found).',
    'denied permission.', 'did not answer within 4 seconds.']) assert.ok(!missingCommand(reason));
});
