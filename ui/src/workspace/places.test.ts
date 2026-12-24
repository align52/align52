import assert from 'node:assert/strict';
import test from 'node:test';
import { LOCAL_TARGET, Records, type ProjectMembership } from '../client.ts';
import { EnvironmentStore } from './environments.ts';
import { Places, destination, destinations, folderWord, machineLevels, machineStep } from './places.ts';

const owner = { target: LOCAL_TARGET, project_id: 'p', checkout: '/a' };
const dev = { target: 'dev', project_id: 'p', checkout: '/a' };
const bench = { target: 'dev', project_id: 'b', checkout: '/a/' + 'long/'.repeat(40) + 'bench' };
const box = { target: 'box', project_id: 'p', checkout: '/work' };

function setup(linked = true) {
  const environments = new EnvironmentStore(null);
  environments.setEnvironments([
    { id: 'dev', name: 'abcdefghijkl', hops: [{ kind: 'ssh', host: 'devbox' }], state: 'online', offline: false },
    { id: 'box', name: 'Sandbox', hops: [], sandbox: true, sandbox_machine: 'dev', state: 'online', offline: false },
    { id: 'api', name: 'api-dev', hops: [{ kind: 'docker', container: 'api', runtime: 'docker' }], state: 'online', offline: false },
  ]);
  const records = new Records();
  const members = [owner, dev, bench, box];
  const membership: ProjectMembership = { v: 1, projects: linked
    ? [{ project: 'group', owner: owner.target, owner_project_id: owner.project_id, epoch: 1, members }] : [] };
  for (const m of members) {
    const slice = records.forTarget(m.target);
    slice.projects.set(m.project_id, { id: m.project_id, name: 'tapped', kind: 'folder', folder: m.checkout, git: true, open: true, available: true } as never);
    slice.sessions.set(m.project_id, { id: m.project_id, project_id: m.project_id, name: m.checkout, terminal_id: m.project_id, state: 'working' } as never);
    slice.terminals.set(m.project_id, { id: m.project_id, project_id: m.project_id, state: 'running' } as never);
  }
  const calls: { name: string; args: Record<string, unknown>; target: string }[] = [];
  const outboxes = new Map([['dev', ['one','two']]]);
  const send = (target: string) => async (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args, target });
    switch (name) {
      case 'host.environment_projects': return membership;
      case 'host.environment_shared': return args.set ?? { board_level: 'mention', sandbox_network: 'providers' };
      case 'host.environment_place_sandbox': return { runtime: args.target === 'api' ? null : 'docker', sandbox: args.start ? 'new-box' : undefined };
      case 'host.environment_board_pending': {
        const route = String(args.target);
        const discard = args.discard_waiting as string[] | undefined;
        const edits = (outboxes.get(route) ?? []).filter(id => !discard?.includes(id));
        outboxes.set(route, edits);
        return edits.map(request => ({request,conflict:null}));
      }
      case 'settings.folder': return { branch: 'main', ahead: 0, behind: 3, settings: args.set ?? { isolate: 'always' } };
    }
  };
  const peers = new Map(environments.allEnvironments().map(e => [e.id, { call: send(e.id), open: send(e.id) }]));
  const saved = new Map<string,string>();
  const io = { records, environments, peer: (t: string) => peers.get(t), call: send('host'),
    storage: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v) },
    live: (t: string) => !environments.isTargetReconnecting(t) } as unknown as ConstructorParameters<typeof Places>[1];
  return { io, places: new Places(owner, io), environments, records, calls, outboxes };
}

test('membership comes from deliberate links, even for identical project IDs, names and paths', async () => {
  const { places, records } = setup(false);
  await places.refresh();
  assert.deepEqual(places.read().machines.map(m => [m.name, m.places.length]), [['This computer', 1]]);
  assert.deepEqual(places.read().pool.map(m => m.id), ['dev', 'api']);
  records.projects.clear();
  assert.equal(places.read().machines[0]!.places.length, 0);
});

test('each machine and place remembers focus, with separate terminal and agent records counted once', async () => {
  const { places, records, io } = setup();
  await places.refresh();
  const machine = places.read().machines[1]!;
  assert.equal(machine.name.length, 12);
  assert.deepEqual(machine.places.map(p => [p.checkout, p.sessions.length, p.sandbox]),
    [[dev.checkout, 1, false], [bench.checkout, 1, false], ['/work', 1, true]]);
  assert.equal(machine.places[1]!.info?.behind, 3);
  places.used(bench, machine.places[1]!.sessions[0]!);
  places.used(box, machine.places[2]!.sessions[0]!);
  const reopened = new Places(owner, io);
  await reopened.refresh();
  assert.equal(reopened.read().machines[1]?.lastPlace?.target, 'box');
  let updates = 0;
  reopened.subscribe(() => updates++);
  records.publish('box', new Records().forTarget('box'));
  assert.equal(reopened.read().machines[1]?.lastPlace?.project_id, 'b');
  reopened.close();
  records.publish('dev', records.forTarget('dev'));
  assert.equal(updates, 2);
});

test('a disconnect retains the last outbox, sessions and branch but disables operations', async () => {
  const { places, environments, io } = setup();
  await places.refresh();
  environments.onLost({ target: 'dev', generation: 1, code: 'sleep' });
  await places.refresh();
  const m = places.read().machines[1]!;
  assert.deepEqual([m.state, m.pending, m.places[0]?.last?.name, m.places[0]?.info?.branch], ['Reconnecting', 2, '/a', 'main']);
  assert.ok(m.places.every(p => !p.live));
  const reopened = new Places(owner, io);
  await reopened.refresh();
  assert.equal(reopened.read().machines[1]?.pending, 2);
  reopened.close();
  await assert.rejects(places.startSession(bench, 'test'), /Connect/);
  environments.onBack({ target: 'dev', generation: 2 });
  assert.equal(places.read().machines[1]?.state, 'Connected');
});

test('discard addresses the displayed edits once per service and protects later edits and other boards', async () => {
  const { places, io, environments, calls, outboxes } = setup();
  outboxes.set('box',['sandbox']);
  outboxes.set(LOCAL_TARGET,['local']);
  await places.refresh();
  await assert.rejects(places.discardWaiting(places.read().machines[1]!), /Check/);
  environments.onLost({ target:'dev', generation:1, code:'sleep' });
  const away = places.read().machines[1]!;
  assert.equal(away.pending,3);
  outboxes.get('dev')!.push('later');
  await places.discardWaiting(away);
  assert.deepEqual(calls.filter(c=>c.args.discard_waiting).map(c=>c.args), [
    {target:'dev',project_id:'p',project:'group',epoch:1,discard_waiting:['one','two']},
    {target:'box',project_id:'p',project:'group',epoch:1,discard_waiting:['sandbox']},
  ]);
  assert.deepEqual(outboxes.get(LOCAL_TARGET),['local']);
  assert.deepEqual(outboxes.get('dev'),['later']);
  assert.equal(places.read().machines[1]!.pending,1);
  await assert.rejects(places.discardWaiting(away), /Check/);
  const reopened = new Places(owner,io);
  await reopened.refresh();
  const remaining = reopened.read().machines[1]!;
  assert.equal(remaining.pending,1);
  environments.onBack({target:'dev',generation:2});
  await assert.rejects(reopened.discardWaiting(remaining), /Check/);
  environments.onLost({target:'dev',generation:2,code:'sleep'});
  await reopened.discardWaiting(reopened.read().machines[1]!);
  assert.equal(reopened.read().machines[1]!.pending,0);
  reopened.close();
  places.close();
});

test('launch and settings calls carry the requested route and folder, regardless of other snapshots', async () => {
  const { places, records, calls } = setup();
  await places.refresh();
  records.publish('api', new Records().forTarget('api'));
  await places.startSession(bench, 'test', 'hello');
  await places.startTerminal(owner, { cols: 80, rows: 24 });
  await places.setFolder(bench, { isolate: 'never' });
  await places.setShared({ board_level: 'off', sandbox_network: 'none' });
  const [capture, open, folder, shared] = calls.slice(-4);
  assert.deepEqual([capture!.target, capture!.args.project_id, open!.target, open!.args.start],
    ['dev', 'b', LOCAL_TARGET, { argv: [], project: 'p' }]);
  assert.deepEqual([folder!.target, folder!.args.project_id, shared!.args.target], ['dev', 'b', LOCAL_TARGET]);
  assert.equal(places.read().machines[1]?.places[1]?.info?.settings.isolate, 'never');
  assert.equal(places.read().settings?.board_level, 'off');
  await assert.rejects(places.setFolder(box, { isolate: 'never' }), /folder/);
});

test('the tab, its terminal stream and the board each keep their own address', async () => {
  const { places, records, calls } = setup();
  await places.refresh();
  records.publish('api', new Records().forTarget('api'));
  assert.equal(await places.startSession(box, 'codex', '', {}, 'capture-id'), 'capture-id');
  const size = { cols: 99, rows: 31, credit: 65537, id: 'terminal-id' };
  assert.equal((await places.startTerminal(bench, size)).id, size.id);
  await places.publishFolder();
  await places.publishFolder('public/');
  const [capture, open, get, set] = calls.slice(-4);
  assert.deepEqual([capture!.target, capture!.args.project_id, capture!.args.id], ['box', 'p', 'capture-id']);
  assert.deepEqual(open, { target: 'dev', name: 'terminal.open', args: { ...size, start: { project: 'b', argv: [] } } });
  for (const [request, folder] of [[get, null], [set, 'public/']] as const) {
    assert.deepEqual(request, { target: LOCAL_TARGET, name: 'device.publication',
      args: { project_id: 'p', action: { kind: 'folder', set: folder } } });
  }
  assert.equal(places.route({target: LOCAL_TARGET, project_id: 'b'}), undefined);
  records.forTarget('box').projects.clear();
  await assert.rejects(places.startSession(box, 'codex'), /Connect/);
  assert.equal(calls.at(-1), set);
});

test('add and remove name only the requested places and protect busy sessions and the owner', async () => {
  const { places, calls, records } = setup();
  await places.refresh();
  for (const kind of ['existing', 'new'] as const) await places.add('api', { kind, folder: '/folder' });
  assert.deepEqual(calls.filter(c => c.name === 'host.environment_place_add').map(c => c.args.create), [false, true]);
  await assert.rejects(places.add('api', { kind: 'sandbox' }), /Docker unavailable/);
  await assert.rejects(places.add('dev', { kind: 'sandbox', source: owner }), /this machine/);
  await places.add('dev', { kind: 'sandbox', source: bench });
  assert.ok(calls.some(c => c.name === 'host.environment_place_sandbox' && c.args.start));
  await assert.rejects(places.remove(LOCAL_TARGET), /stays/);
  await assert.rejects(places.remove('dev'), /Sessions/);
  for (const target of ['dev', 'box']) {
    records.forTarget(target).sessions.clear();
    records.forTarget(target).terminals.clear();
  }
  await places.remove('dev', 'b');
  await places.remove('dev');
  assert.deepEqual(calls.filter(c => c.name === 'host.environment_place_remove').map(c => c.args.project_id), ['b', undefined]);
});

test('a successful sandbox start remembers the last image on the owner, regardless of the destination history', async () => {
  const { places, records, calls, io } = setup();
  const project = records.forTarget(LOCAL_TARGET).projects.get(owner.project_id)!;
  project.sandbox_images = ['node:22', 'rust:bookworm'];
  records.forTarget('dev').projects.get('p')!.sandbox_images = ['alpine:3'];
  await places.refresh();
  await places.add('dev', { kind: 'sandbox', source: bench });
  assert.deepEqual(calls.find(c => c.name === 'host.environment_place_sandbox' && c.args.start)?.args.start,
    { project_id: owner.project_id, source: bench.project_id, image: 'node:22' });
  assert.equal(calls.some(c => c.name === 'put'), false);
  await places.add('dev', { kind: 'sandbox', image: 'rust:bookworm' });
  assert.deepEqual(calls.filter(c => c.name === 'put'), [{ name: 'put', target: LOCAL_TARGET,
    args: { c: 'projects', id: owner.project_id, patch: { sandbox_images: ['rust:bookworm', 'node:22'] } } }]);
  io.call = async () => { throw Error('Start refused'); };
  await assert.rejects(places.add('dev', { kind: 'sandbox', image: 'alpine:3' }), /Start refused/);
  assert.equal(calls.filter(c => c.name === 'put').length, 1);
});

test('a machine says whether its runtime is missing or stopped, once for all who ask, and no timer asks it', async () => {
  const { places, calls, io } = setup();
  const asked = () => calls.filter(c => c.name === 'host.environment_place_sandbox').length;
  const send = io.call;
  let said: unknown = { runtime: 'docker', running: false };
  io.call = (async (name: string, args: Record<string, unknown>) => {
    const value = await send(name as never, args as never);
    if (name === 'host.environment_place_sandbox' && !said) throw Error('The connection ended.');
    return name === 'host.environment_place_sandbox' ? said : value;
  }) as typeof io.call;
  const dev = () => places.read().machines.find(m => m.id === 'dev')!;
  await places.refresh(true, false);
  assert.deepEqual([dev().runtime, dev().sandboxUnavailable], [undefined, 'Checking Docker']);
  // Two drafts ask at once: one process there. What changed is news once.
  assert.deepEqual(await Promise.all([places.checkSandbox('dev'), places.checkSandbox('dev')]), [true, true]);
  assert.equal(asked(), 1);
  assert.deepEqual([dev().runtime, dev().sandboxUnavailable], [{ runtime: 'docker', running: false }, 'Docker is not running']);
  assert.equal(await places.checkSandbox('dev'), false);
  said = { runtime: 'podman', running: false };
  assert.equal(await places.checkSandbox('dev'), true);
  assert.equal(dev().sandboxUnavailable, 'Podman is not running');
  said = { runtime: null, running: false };
  await places.checkSandbox('dev');
  assert.equal(dev().sandboxUnavailable, 'Docker unavailable');
  // An older machine does not say whether it runs.
  said = { runtime: 'docker' };
  await places.checkSandbox('dev');
  assert.equal(dev().sandboxUnavailable, undefined);
  // No answer is not an answer: a new sandbox is not said to lack Docker there.
  said = undefined;
  assert.equal(await places.checkSandbox('dev'), true);
  assert.deepEqual([dev().runtime, dev().sandboxUnavailable], [undefined, 'Docker unavailable']);
  said = { runtime: 'docker' };
  // The timed refresh leaves the question out; opening and coming back ask it of each of the three machines.
  const before = asked();
  await places.refresh(true, false);
  assert.equal(asked(), before);
  await places.refresh();
  assert.equal(asked(), before + 3);
});

test('a local sandbox uses a live Git checkout, even when the owner is a plain folder', async () => {
  const { places, records, calls, io } = setup();
  const local = records.forTarget(LOCAL_TARGET);
  const primary = local.projects.get(owner.project_id)!;
  local.projects.set(primary.id, { ...primary, git: false });
  await places.refresh();
  assert.equal(places.read().machines[0]?.sandboxUnavailable, 'Git required');
  await assert.rejects(places.add(LOCAL_TARGET, { kind: 'sandbox' }), /Git required/);
  const map = await io.call('host.environment_projects', {});
  map.projects[0]!.members.push({ target: LOCAL_TARGET, project_id: 'other', checkout: '/repo' });
  local.projects.set('other', { ...primary, id: 'other', folder: '/repo', git: true });
  await places.refresh();
  await assert.rejects(places.add(LOCAL_TARGET, { kind: 'sandbox', source: owner }), /Git required/);
  await places.add(LOCAL_TARGET, { kind: 'sandbox' });
  const start = calls.find(c => c.name === 'host.environment_place_sandbox' && c.args.start);
  assert.deepEqual(start?.args.start, { project_id: 'p', source: 'other', image: 'debian:bookworm' });
});

test('one unavailable checkout does not hide a second checkout or the sandbox on that machine', async () => {
  const { io, places } = setup();
  const remote = io.peer('dev')!;
  const read = remote.call;
  remote.call = (name, args) => 'project_id' in args && args.project_id === 'p'
    ? Promise.reject(Error('Folder closed')) : read(name, args);
  await places.refresh();
  assert.deepEqual(places.read().machines[1]?.places.map(p => p.info?.branch), [undefined, 'main', 'main']);
});

test('a late read cannot overwrite a folder setting saved in the meantime', async () => {
  const { io, places } = setup();
  await places.refresh();
  const remote = io.peer('dev')!;
  const read = remote.call;
  let entered!: () => void, release!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  remote.call = async (name, args) => {
    const value = await read(name, args);
    if (name === 'settings.folder' && 'project_id' in args && args.project_id === 'b' && !('set' in args)) {
      entered();
      await held;
    }
    return value;
  };
  const stale = places.refresh();
  await started;
  await places.setFolder(bench, { isolate: 'never' });
  release();
  await stale;
  assert.equal(places.read().machines[1]?.places[1]?.info?.settings.isolate, 'never');
});

test('the sidebar groups only a multi-machine project outside its Machines view', async () => {
  const { places } = setup();
  await places.refresh();
  const machines = destinations(places.read());
  assert.equal(machineLevels(machines, false), true);
  assert.equal(machineLevels(machines, true), false);
  assert.equal(machineLevels(machines.slice(0, 1), false), false);
  assert.equal(machineLevels([], false), false);
  const remote = machines[1]!;
  assert.deepEqual(remote.places.map(p => folderWord(remote, p)), ['a', 'bench', '']);
  const only = { ...remote, places: remote.places.map(p => p.project_id === 'b' ? {...p, sessions: []} : p) };
  assert.equal(folderWord(only, only.places[0]!), '');
  assert.equal(folderWord(remote, {...remote.places[0]!, checkout: 'C:\\work\\test\\'}), 'test');
  places.close();
});

test('both shortcuts cycle in list order, skipping pool entries and machines without a folder', async () => {
  const { places } = setup();
  await places.refresh();
  const snapshot = places.read();
  const machines = destinations({...snapshot, machines: [...snapshot.machines, {...snapshot.machines[0]!, id:'empty', places:[]}]});
  assert.deepEqual(machines.map(m => m.id), [owner.target, dev.target]);
  machines.push({...machines[0]!, id:'third'});
  for (const [from, previous, next] of [[0,2,1], [1,0,2], [2,1,0]] as const) {
    assert.equal(machineStep(machines, machines[from]!.id, 1), machines[next]);
    assert.equal(machineStep(machines, machines[from]!.id, -1), machines[previous]);
  }
  assert.equal(machineStep(machines.slice(0,1), owner.target, 1), undefined);
  assert.equal(machineStep(machines, 'unlinked', -1), undefined);
  places.close();
});

test('choosing a machine restores its session or its last empty folder, a folder chooses only its own session', async () => {
  const { places, records } = setup();
  await places.refresh();
  const remote = () => places.read().machines[1]!;
  const selected = remote().places[1]!;
  places.used(bench, selected.sessions[0]!);
  assert.equal(destination(remote())?.terminal, 'b');
  assert.equal(destination(remote().places[0]!)?.terminal, 'p');
  for (const target of ['dev', 'box']) {
    records.forTarget(target).sessions.clear();
    records.forTarget(target).terminals.clear();
  }
  assert.equal(destination(remote())?.terminal, undefined);
  assert.equal(destination(remote())?.place.project_id, 'b');
  assert.equal(destination({...remote(), lastPlace: undefined})?.place.project_id, 'p');
  places.close();
});

test('a remote sandbox copies a folder on its own machine and sends only the chosen agent and image', async () => {
  const { places, calls, records } = setup();
  const project = records.projects.get('p')!;
  records.projects.set('p', { ...project, sandbox_images: ['node:22-bookworm'] });
  await places.refresh();
  await places.add(dev.target, { kind: 'sandbox' });
  const result = await places.createSandbox(dev.target, { kind: 'sandbox', source: bench, agent: 'codex', image: 'rust:bookworm' });
  assert.equal(result.sandbox, 'new-box');
  await assert.rejects(places.add(dev.target, { kind: 'sandbox', source: box }), /this machine/);
  assert.deepEqual(calls.filter(c => c.name === 'host.environment_place_sandbox' && c.args.start).map(c => c.args), [
    { target: 'dev', start: { project_id: 'p', source: 'p', image: 'node:22-bookworm' } },
    { target: 'dev', start: { project_id: 'p', source: 'b', agent: 'codex', image: 'rust:bookworm' } },
  ]);
});

test('refreshing unchanged machine observations does not republish the surface', async () => {
  const {places, outboxes} = setup();
  await places.refresh();
  let updates = 0;
  const stop = places.subscribe(() => updates++);
  await places.refresh(true);
  assert.equal(updates, 1);
  outboxes.set('dev',['one']);
  await places.refresh(true);
  assert.equal(updates, 2);
  stop();
  places.close();
});

test('a legacy orphan is identified by its folder and cannot start from stale records', async () => {
  const {places,environments,calls}=setup();
  await places.refresh();
  environments.setEnvironments([]);
  const m=places.read().machines.find(machine=>machine.id==='dev')!;
  assert.equal(m.name,'a dev');
  assert.equal(m.kind,'Remote');
  assert.equal(m.state,'Removed from Environments');
  assert.ok(!m.live && !places.route(dev)?.live);
  await assert.rejects(places.startSession(dev,'claude','hello'),/Connect/);
  assert.equal(calls.some(c=>c.name==='thought.capture'),false);
});
