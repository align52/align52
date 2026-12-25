// The project is the owner's checkout and its explicit links. A sandbox is
// displayed under its parent machine but has a separate authenticated route.
import type { AgentHealth, BoardPage, Capture, FolderInfo, FolderSettings, OpenTerminal, PendingEdit, Session, SharedSettings, StartTerminal, Terminal, Thought } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET, recordKey, uuid7, type BoardMemberRef, type Client, type Environment,
  type ProjectMember, type ProjectMembership, type Records, type Stream } from '../client.ts';
import { environmentKind, environmentStateLabel, LOCAL_ENVIRONMENT, type EnvironmentStore, type StorageLike } from './environments.ts';
import { gitUnfit, preferredSandboxImage, runtimeHeard, runtimeName, sandboxImageUpdate, type RuntimeSaid } from './sandbox.ts';
import { idle } from '../frame.ts';
import { PROJECT, VACANT, isEmptyTab, type Pane } from './layout.ts';

export type { FolderSettings, SharedSettings };
export type PlaceRef = BoardMemberRef;

// A pre-snapshot member has only a folder and an ID. Neither proves which
// current connection, if any, belongs to that checkout.
export function memberName(m: ProjectMember) {
  const folder = m.checkout.split(/[\\/]/).filter(Boolean).at(-1);
  return m.connection?.name ?? [folder, m.target.slice(-6)].filter(Boolean).join(' ');
}
export type Run = {
  key: string;
  session?: Session;
  thought?: Thought;
  terminal?: Terminal;
  name: string;
  agent?: string;
};
export type Place = ProjectMember & {
  machine: string;
  sandbox: boolean;
  live: boolean;
  info?: FolderInfo;
  sessions: Run[];
  last?: Run;
};
export type Machine = {
  id: string;
  name: string;
  kind: string;
  state: string;
  removed?: boolean;
  live: boolean;
  environment: Environment;
  agents: AgentHealth[];
  /** What it last said of its container runtime. Missing until it was asked, and when it did not answer. */
  runtime?: RuntimeSaid;
  sandboxUnavailable?: string;
};
type Outbox = PlaceRef & { project: string; epoch: number; edits: PendingEdit[] };
const outboxKey = (target: string, project: string, epoch: number) => recordKey(target, project) + '/' + epoch;

export type ProjectMachine = Machine & {
  places: Place[];
  last?: Run;
  lastPlace?: Place;
  pending?: number;
  outboxes?: Outbox[];
};
export type ProjectPlaces = {
  project?: string;
  owner: PlaceRef;
  name: string;
  settings?: SharedSettings;
  machines: ProjectMachine[];
  pool: Machine[];
};
/** Machines without a checkout (including the always-present laptop) have no destination. */
export const destinations = (snapshot: ProjectPlaces) => snapshot.machines.filter(m => m.places.length);
export const machineLevels = (machines: ProjectMachine[], managing: boolean) => !managing && machines.length > 1;

export function folderWord(machine: ProjectMachine, place: Place) {
  if (place.sandbox || machine.places.filter(p => !p.sandbox && p.sessions.length).length < 2) return '';
  return place.checkout.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
}

export function machineStep(machines: ProjectMachine[], from: string, delta: 1 | -1) {
  const index = machines.findIndex(m => m.id === from);
  if (machines.length < 2 || index < 0) return;
  return machines[(index + delta + machines.length) % machines.length];
}

export function destination(choice: ProjectMachine | Place) {
  const place = 'places' in choice ? choice.lastPlace ?? choice.places[0] : choice;
  if (!place) return;
  return { place, terminal: choice.last?.terminal?.id ?? choice.last?.session?.terminal_id ?? undefined };
}

export type AddPlace = { kind: 'existing' | 'new'; folder: string } | { kind: 'sandbox'; source?: PlaceRef; image?: string; agent?: string };

type Dependencies = {
  membership?: ProjectMembership;
  records: Records;
  environments: EnvironmentStore;
  live: (target: string) => boolean;
  peer: (target: string) => Pick<Client, 'call' | 'open'> | undefined;
  call: Client['call'];
  storage?: StorageLike;
};
const key = (p: PlaceRef) => recordKey(p.target, p.project_id);
const same = (a: PlaceRef, b: PlaceRef) => a.target === b.target && a.project_id === b.project_id;

function runs(records: Records, place: PlaceRef): Run[] {
  const { sessions, terminals, thoughts } = records.forTarget(place.target);
  const seen = new Set<string>();
  const result: Run[] = [];
  for (const session of sessions.values()) {
    if (session.project_id !== place.project_id || session.state === 'ended') continue;
    const terminal = session.terminal_id ? terminals.get(session.terminal_id) : undefined;
    if (terminal) seen.add(terminal.id);
    result.push({ key: recordKey(key(place), session.id), name: session.name || terminal?.title || session.agent,
      session, terminal, agent: session.agent, thought: session.thought_id ? thoughts.get(session.thought_id) : undefined });
  }
  for (const terminal of terminals.values()) {
    if (terminal.project_id === place.project_id && terminal.state === 'running' && !seen.has(terminal.id)) {
      result.push({ key: recordKey(key(place), terminal.id), name: terminal.title, agent: terminal.agent, terminal });
    }
  }
  return result;
}

/** One instance per open project. Read snapshots synchronously, including
 * the last complete records and Git observations while a machine is away. */
export class Places {
  private readonly io: Dependencies;
  private readonly base: PlaceRef;
  private membership: ProjectMembership = { v: 1, projects: [] };
  private readonly changed = new Map<string, number>();
  private readonly folders = new Map<string, FolderInfo>();
  private readonly pending = new Map<string, PendingEdit[]>();
  private readonly reconnecting = new Set<string>();
  /** Undefined for a machine that was asked and gave no answer: whether it has a runtime is then not known. */
  private readonly runtimes = new Map<string, RuntimeSaid | undefined>();
  private readonly asking = new Map<string, Promise<boolean>>();
  private readonly listeners = new Set<(value: ProjectPlaces) => void>();
  private settings?: SharedSettings;
  private recent: string[] = [];
  private generation = 0;
  private closed = false;
  private readonly cleanup: (() => void)[] = [];
  private get storageKey() { return 'align52.places.' + key(this.base); }

  constructor(base: PlaceRef, io: Dependencies) {
    this.base = base;
    this.io = io;
    // The workspace already watches this map, including links between local folders.
    if (io.membership) this.membership = io.membership;
    this.loadRecent();
    this.cleanup.push(io.records.observe(() => this.emit()));
  }

  private loadRecent() {
    try {
      const value: unknown = JSON.parse(this.io.storage?.getItem(this.storageKey) ?? '[]');
      if (Array.isArray(value)) this.recent = value.filter(id => typeof id === 'string');
    } catch { /* Memory still works without browser storage. */ }
  }

  /** Only a focus action changes recency. A busy background agent cannot steal it. */
  used(place: PlaceRef, run: Run) {
    if (this.recent[0] === run.key || !this.find(place)?.sessions.some(s => s.key === run.key)) return;
    this.recent = [run.key, ...this.recent.filter(id => id !== run.key)].slice(0, 4096);
    try { this.io.storage?.setItem(this.storageKey, JSON.stringify(this.recent)); } catch { /* in memory */ }
    this.emit();
  }

  // Retain the identities behind the last count. A count alone must never
  // authorize deleting the next edits to arrive on a disconnected machine.
  private waiting(id: string) {
    if (!this.pending.has(id)) {
      try {
        const last = JSON.parse(this.io.storage?.getItem('align52.pending.' + id) ?? 'null');
        if (Array.isArray(last) && last.every(e => typeof e?.request === 'string' &&
            (e.conflict === null || typeof e.conflict === 'string'))) this.pending.set(id,last);
      } catch { /* No prior outbox available. */ }
    }
    return this.pending.get(id);
  }

  private remember(id: string, rows: PendingEdit[]) {
    if (JSON.stringify(this.pending.get(id)) === JSON.stringify(rows)) return;
    this.pending.set(id, rows);
    try { this.io.storage?.setItem('align52.pending.' + id, JSON.stringify(rows)); } catch { /* in memory */ }
  }

  async discardWaiting(shown: ProjectMachine) {
    const current = this.read().machines.find(m => m.id === shown.id);
    if (this.closed || shown.live || !current || current.live || !shown.outboxes?.length ||
        JSON.stringify(shown.outboxes) !== JSON.stringify(current.outboxes)) {
      throw Error('Check the waiting board changes again.');
    }
    for (const {target,project_id,project,epoch,edits} of shown.outboxes) {
      const id = outboxKey(target,project,epoch);
      const rows = await this.io.call('host.environment_board_pending', {
        target, project_id, project, epoch, discard_waiting: edits.map(e => e.request),
      });
      // Each service acknowledges its own queue. If another fails, keep that
      // count visible and retry only what remains.
      this.remember(id,rows);
      this.emit();
    }
  }

  private machine(env: Environment): Machine {
    const live = !env.removal && this.io.live(env.id);
    const kind = environmentKind(env);
    const known = this.runtimes.get(env.id);
    return {
      id: env.id, name: env.name, environment: env, live,
      agents: [...this.io.records.forTarget(env.id).agents.values()],
      kind: kind === 'SSH' && env.machine?.os?.toLowerCase() === 'linux' ? 'SSH on Linux' : kind,
      state: this.io.environments.isTargetReconnecting(env.id) ? 'Reconnecting' : environmentStateLabel(env),
      runtime: known,
      sandboxUnavailable: !live ? 'Machine unavailable' : !this.runtimes.has(env.id) ? 'Checking Docker' : !known?.runtime ? 'Docker unavailable' :
        known.running === false ? runtimeName(known.runtime) + ' is not running' : known.git != null ? gitUnfit(known.git) : undefined,
    };
  }

  private members() {
    const { records, environments } = this.io;
    const group = this.membership.projects.find(g => g.members.some(m => same(m, this.base)));
    const owner = group ? { target: group.owner, project_id: group.owner_project_id } : this.base;
    const project = records.getRecord('projects', owner.target, owner.project_id);
    const members: ProjectMember[] = group ? [...group.members] : project?.open && project.kind === 'folder'
      ? [{ ...owner, checkout: project.folder }] : [];
    const envs = environments.environments;
    // Existing local sandboxes predate board links. Their /work ID belongs to
    // the sandbox core, not the source folder.
    for (const env of envs) {
      if (!env.sandbox || (env.sandbox_machine ?? LOCAL_TARGET) !== LOCAL_TARGET || members.some(m => m.target === env.id) ||
        !members.some(m => m.target === LOCAL_TARGET && m.project_id === (env.sandbox_project_id ?? environments.sandboxProjectFor(env.id)))) continue;
      const work = [...records.forTarget(env.id).projects.values()].find(p => p.open && p.folder === '/work');
      if (work) members.push({ target: env.id, project_id: work.id, checkout: work.folder });
    }
    return { group, owner, project, members };
  }

  private location(member: ProjectMember) {
    const env = this.io.environments.environmentById(member.target);
    const sandbox = !!env?.sandbox;
    const machine = sandbox ? env?.sandbox_machine ?? LOCAL_TARGET : member.target;
    const row = this.io.records.getRecord('projects', member.target, member.project_id);
    return { ...member, machine, sandbox, checkout: row?.folder ?? member.checkout,
      live: !!env && !env.removal && this.io.live(machine) && this.io.live(member.target) && !!row?.open && row.available };
  }

  /** The tabs only need the address and availability, not every session in the project. */
  route(ref: PlaceRef) {
    const member = this.members().members.find(m => same(m, ref));
    return member && this.location(member);
  }

  read(): ProjectPlaces {
    const { records, environments } = this.io;
    const { group, owner, project, members } = this.members();
    const envs = environments.environments;
    const machines = new Map<string, ProjectMachine>();
    const ensure = (env: Environment) => {
      let machine = machines.get(env.id);
      if (!machine) {
        machine = { ...this.machine(env), places: [] };
        machines.set(env.id, machine);
      }
      return machine;
    };
    ensure(LOCAL_ENVIRONMENT);
    const rank = new Map(this.recent.map((id, i) => [id, i]));
    const moreRecent = (a: Run, b?: Run) => !b || (rank.get(a.key) ?? Infinity) < (rank.get(b.key) ?? Infinity);
    for (const member of members) {
      const location = this.location(member);
      const id = location.machine;
      const current = environments.environmentById(id);
      const machine = machines.get(id) ?? ensure(current ??
        { id, name: memberName(member), hops: member.connection?.hops ?? [], state: 'offline', offline: true });
      if (!current) {
        machine.live = false;
        machine.kind = machine.environment.hops.length ? environmentKind(machine.environment) : 'Remote';
        machine.removed = environments.loaded && !environments.loadError;
        machine.state = machine.removed ? 'Removed from Environments' : environments.loadError ? 'Offline' : 'Connecting';
      }
      const place: Place = { ...location, sessions: runs(records, member), info: this.folders.get(key(member)) };
      for (const run of place.sessions) if (moreRecent(run, place.last)) place.last = run;
      if (place.last && moreRecent(place.last, machine.last)) {
        machine.last = place.last;
        machine.lastPlace = place;
      }
      machine.places.push(place);
    }
    // After the final session closes, its qualified run key still names its folder.
    for (const machine of machines.values()) {
      if (machine.lastPlace) continue;
      for (const id of this.recent) {
        machine.lastPlace = machine.places.find(p => id.startsWith(key(p) + '\0'));
        if (machine.lastPlace) break;
      }
    }
    const local = machines.get(LOCAL_TARGET)!;
    if (!local.sandboxUnavailable && !local.places.some(p => this.sandboxSource(p))) {
      local.sandboxUnavailable = 'Git required';
    }
    if (group) for (const machine of machines.values()) {
      const seen = new Set<string>();
      for (const {target, project_id} of machine.places) {
        if (seen.has(target)) continue;
        seen.add(target);
        const {project,epoch} = group;
        const edits = this.waiting(outboxKey(target,project,epoch));
        if (!edits) continue;
        machine.pending = (machine.pending ?? 0) + edits.length;
        if (edits.length) (machine.outboxes ??= []).push({target,project_id,project,epoch,edits});
      }
    }
    const pool = envs.filter(e => !e.sandbox && !machines.has(e.id)).map(e => this.machine(e));
    return { project: group?.project, name: project?.name ?? '', owner, settings: this.settings, machines: [...machines.values()], pool };
  }

  sandboxSource(p: Place) {
    return p.live && !p.sandbox && this.io.records.getRecord('projects', p.target, p.project_id)?.git;
  }

  find(ref: PlaceRef) {
    return this.read().machines.flatMap(m => m.places).find(p => same(p, ref));
  }

  private connected(ref: PlaceRef) {
    const place = this.route(ref);
    const peer = place?.live && this.io.peer(ref.target);
    if (this.closed || !peer) throw Error('Connect this machine and open the folder first.');
    return peer;
  }

  /** Asks a machine for its runtime, once for all who wait. Whether it says something new. */
  checkSandbox(target:string): Promise<boolean> {
    let asking = this.asking.get(target);
    if (!asking) {
      asking = this.io.call('host.environment_place_sandbox',{target}).then(said => said ? runtimeHeard(said) : undefined, () => undefined)
        .then((said:RuntimeSaid | undefined) => {
          const asked = this.runtimes.has(target), was = this.runtimes.get(target);
          if (!this.closed) this.runtimes.set(target,said);
          return !asked || was?.runtime !== said?.runtime || was?.running !== said?.running || was?.git !== said?.git;
        }).finally(() => this.asking.delete(target));
      this.asking.set(target,asking);
    }
    return asking;
  }

  /** Discard replies that belong to an earlier refresh or a retired route. `runtimes`: each machine is asked for its
   *  container runtime too, a process there. A timer leaves that out. */
  async refresh(background = false, runtimes = true) {
    const ticket = ++this.generation;
    const current = () => !this.closed && ticket === this.generation;
    const map = await this.io.call('host.environment_projects', {});
    if (!current()) return;
    const changed = !background || JSON.stringify(this.membership) !== JSON.stringify({...this.membership, ...map});
    Object.assign(this.membership, map);
    const view = this.read();
    const { group } = this.members();
    if (changed) this.emit();
    // Only the metadata probes can change these four stores. Never compare
    // terminal buffers, agent catalogues or sessions on a focus refresh.
    const metadata = () => JSON.stringify([this.settings, [...this.runtimes], [...this.folders], [...this.pending]]);
    const before = metadata();
    const jobs: Promise<void>[] = [];
    const pause = () => {
      // Attach rejection handlers before yielding to a different task.
      // Keep outstanding services independent even if one stalls.
      if (jobs.length) {
        const batch = Promise.allSettled(jobs.splice(0)).then(() => {});
        jobs.push(batch);
      }
      return new Promise<void>(resolve => idle(resolve));
    };
    let probes = 0;
    const shared = this.changed.get('shared');
    if (view.name) jobs.push(this.io.call('host.environment_shared', view.owner).then(value => {
      if (current() && this.changed.get('shared') === shared) this.settings = value;
    }));
    if (runtimes) for (const m of [...view.machines, ...view.pool]) {
      if (!m.live) continue;
      if (background && ++probes % 3 === 0) await pause();
      if (!current()) break;
      jobs.push(this.checkSandbox(m.id).then(() => {}));
    }
    for (const m of view.machines) {
      if (!m.live) continue;
      if (background) await pause();
      if (!current()) break;
      // Each service has one outbox per board. Count a second checkout
      // once, and a sandbox's independent service separately.
      const seen = new Set<string>();
      for (const p of m.places) {
        const env = this.io.environments.environmentById(p.target);
        if (p.sandbox && m.id !== LOCAL_TARGET && env?.state === 'offline' &&
            env.generation === undefined && !this.reconnecting.has(p.target)) {
          this.reconnecting.add(p.target);
          jobs.push(this.io.call('host.environment_connect', { target: p.target, background: true }).then(() => {}));
        }
        if (!p.live || seen.has(p.target) || !group) continue;
        seen.add(p.target);
        const id = outboxKey(p.target,group.project,group.epoch);
        jobs.push(this.io.call('host.environment_board_pending',
          { target: p.target, project_id: p.project_id }).then(rows => {
          if (current() && this.io.live(m.id)) this.remember(id,rows);
        }));
      }
      // Serialize checks on one core. Other machines can answer independently.
      jobs.push((async () => {
        for (const p of m.places) {
          if (!p.live || !current()) continue;
          const peer = this.io.peer(p.target);
          if (!peer) continue;
          const version = this.changed.get(key(p));
          try {
            const value = await peer.call('settings.folder', { project_id: p.project_id });
            if (current() && this.io.peer(p.target) === peer && this.changed.get(key(p)) === version) {
              this.folders.set(key(p), value);
            }
          } catch {
            // One closed checkout must not suppress metadata for the rest.
            if (current() && this.io.live(p.target) && this.changed.get(key(p)) === version) this.folders.delete(key(p));
          }
        }
      })());
    }
    await Promise.allSettled(jobs);
    if (current() && metadata() !== before) this.emit();
  }

  /** A sheet starting work needs the exact new target even when two windows
   *  make sandboxes on the same machine. Its /work membership arrives separately. */
  async createSandbox(target: string, choice: Extract<AddPlace, { kind: 'sandbox' }>) {
    if (!this.runtimes.has(target)) await this.checkSandbox(target);
    const view = this.read();
    const machine = [...view.machines, ...view.pool].find(m => m.id === target);
    if (!machine?.live) throw Error('Connect this machine first.');
    if (machine.sandboxUnavailable) throw Error(machine.sandboxUnavailable);
    const source = choice.source ? this.find(choice.source)
      : view.machines.find(m => m.id === target)?.places.find(p => this.sandboxSource(p));
    if (choice.source && (!source?.live || source.target !== target || source.sandbox)) throw Error('Choose a folder on this machine.');
    if (source && !this.sandboxSource(source)) throw Error('Git required');
    const owner = this.io.records.getRecord('projects', view.owner.target, view.owner.project_id);
    const image = choice.image?.trim() || preferredSandboxImage(owner);
    const result = await this.io.call('host.environment_place_sandbox', { target, start: {
      project_id: view.owner.project_id, source: source?.project_id, image,
      ...(view.owner.target !== LOCAL_TARGET && { owner_target: view.owner.target }),
      ...(choice.agent && { agent: choice.agent }),
    } });
    if (!result.sandbox) throw Error('Docker unavailable');
    // Another sandbox may have finished while this image was downloading.
    const latest = this.io.records.getRecord('projects', view.owner.target, view.owner.project_id);
    const update = latest && sandboxImageUpdate(latest, image);
    if (update) await this.io.peer(view.owner.target)?.call('put', update).catch(() => {});
    await this.refresh();
    return { ...result, sandbox: result.sandbox };
  }

  async add(target: string, choice: AddPlace) {
    if (choice.kind === 'sandbox') {
      await this.createSandbox(target, choice);
      return this.read();
    }
    const view = this.read();
    const machine = [...view.machines, ...view.pool].find(m => m.id === target);
    if (!machine?.live) throw Error('Connect this machine first.');
    await this.io.call('host.environment_place_add', { first: view.owner, target, folder: choice.folder, create: choice.kind === 'new' });
    await this.refresh();
    return this.read();
  }

  async remove(target: string, project_id?: string) {
    const view = this.read();
    if (!project_id && target === LOCAL_TARGET) throw Error('This computer stays in the project.');
    const places = view.machines.flatMap(m => m.places).filter(p => project_id
      ? p.target === target && p.project_id === project_id : p.machine === target);
    if (places.some(p => p.sandbox && p.machine === LOCAL_TARGET)) throw Error('End this sandbox first.');
    if (!view.project || !places.length) throw Error('Choose a place in this project.');
    if (places.some(p => p.sessions.length)) throw Error('Sessions are still running here.');
    const removed = !project_id && view.machines.some(m => m.id === target && m.removed);
    if (!removed && places.some(p => !p.live)) throw Error('Connect this machine first.');
    if (places.some(p => same(p, view.owner))) throw Error('This folder holds the board.');
    await this.io.call('host.environment_place_remove', { project: view.project, target, project_id });
    await this.refresh();
  }

  async setFolder(ref: PlaceRef, set: FolderSettings) {
    if (this.find(ref)?.sandbox) throw Error('Choose a folder.');
    const value = await this.connected(ref).call('settings.folder', { project_id: ref.project_id, set });
    this.changed.set(key(ref), (this.changed.get(key(ref)) ?? 0) + 1);
    this.folders.set(key(ref), value);
    this.emit();
    return value;
  }

  async setShared(set: SharedSettings) {
    this.settings = await this.io.call('host.environment_shared', { ...this.read().owner, set });
    this.changed.set('shared', (this.changed.get('shared') ?? 0) + 1);
    this.emit();
    return this.settings;
  }

  /** The personal board publishes only in its owner's checkout. */
  async publishFolder(set: string | null = null) {
    const { owner } = this.members();
    if (owner.target !== LOCAL_TARGET) throw Error('Open the project on This computer.');
    return this.connected(owner).call('device.publication', {
      project_id: owner.project_id, action: { kind: 'folder', set },
    });
  }

  async startSession(ref: PlaceRef, agent: string, prompt = '', options: Pick<Capture, 'model' | 'effort'> = {}, id = uuid7()) {
    await this.connected(ref).call('thought.capture', { id, agent, model: options.model, effort: options.effort,
      source: prompt ? 'sheet' : 'typed', text: prompt, strokes: [], project_id: ref.project_id });
    return id;
  }

  async startTerminal(ref: PlaceRef,
    size: Pick<OpenTerminal, 'cols' | 'rows' | 'from'> & Partial<Pick<OpenTerminal, 'id' | 'credit'>>,
    start: Omit<StartTerminal, 'project'> = { argv: [] },
    on: Partial<Pick<Stream, 'ondata' | 'onmark' | 'onclose'>> = {}) {
    const id = size.id ?? uuid7();
    const stream = await this.connected(ref).open('terminal.open',
      { credit: 65536, ...size, id, start: { ...start, project: ref.project_id } }, on);
    return { id, stream };
  }

  subscribe(listener: (value: ProjectPlaces) => void) {
    this.listeners.add(listener);
    listener(this.read());
    return () => { this.listeners.delete(listener); };
  }
  private emit() {
    if (!this.closed && this.listeners.size) {
      const value = this.read();
      for (const fn of this.listeners) fn(value);
    }
  }
  close() {
    this.closed = true;
    for (const stop of this.cleanup.splice(0)) stop();
    this.listeners.clear();
  }

  static async open(base: PlaceRef, failed: (error: unknown) => void) {
    const [page, targets, env, events] = await Promise.all([import('../page.ts'), import('./target-pages.ts'),
      import('./environments.ts'), import('@tauri-apps/api/event')]);
    const places = new Places(base, { records: page.records, environments: env.envStore,
      live: targets.pageLive, peer: targets.pageClient, call: page.call, storage: localStorage });
    const refresh = () => { void places.refresh().catch(failed); };
    const storage = (e: StorageEvent) => {
      const prefix = 'align52.pending.';
      if (e.key?.startsWith(prefix)) places.pending.delete(e.key.slice(prefix.length));
      places.loadRecent();
      places.emit();
    };
    try {
      for (const event of ['project_environments_changed', 'project_board_ready', 'environments_changed', 'environment_lost', 'environment_back', 'sandboxes_changed']) {
        places.cleanup.push(await events.listen(event, refresh));
      }
      places.cleanup.push(targets.onTargetReady(refresh));
      // Project revisions include settings writes from other windows.
      // Avoid Git and runtime probes for ordinary terminal output.
      const versions = () => page.records.allRecords('projects').map(({ target, id, row }) =>
        [target, id, row.rev].join('/')).join(',');
      let previous = versions();
      places.cleanup.push(page.records.observe(() => {
        const next = versions();
        if (next !== previous) {
          previous = next;
          refresh();
        }
      }));
      let cancel: (() => void) | undefined;
      const revisit = (runtimes: boolean) => {
        if (cancel || document.hidden) return;
        cancel = idle(() => {
          cancel = undefined;
          if (!document.hidden) void places.refresh(true, runtimes).catch(failed);
        });
      };
      const back = () => revisit(true);
      window.addEventListener('focus', back);
      window.addEventListener('storage', storage);
      const periodic = window.setInterval(() => revisit(false), 30000);
      places.cleanup.push(() => {
        window.clearInterval(periodic);
        cancel?.();
        window.removeEventListener('focus', back);
        window.removeEventListener('storage', storage);
      });
      await places.refresh();
      return places;
    } catch (error) {
      places.close();
      throw error;
    }
  }
}

// Only persist the route and last known checkout, never session or machine state.
export type TabPlace = ProjectMember;
export function tabPlace({ target, project_id, checkout }: TabPlace): TabPlace {
  return { target, project_id, checkout };
}

export const emptyTab = ({ target, project_id, checkout }: TabPlace) => 'new:' + JSON.stringify([target, project_id, checkout]);

export function emptyPlace(id: string): TabPlace | undefined {
  if (!isEmptyTab(id) || id === VACANT) return;
  try {
    const pair = JSON.parse(id.slice(4));
    if (Array.isArray(pair) && pair.length === 3 && pair.every(s => typeof s === 'string' && s)) {
      return { target: pair[0], project_id: pair[1], checkout: pair[2] };
    }
  } catch { /* A malformed saved destination has no route. */ }
}

export function panePlace(pane: Pane | undefined, home: TabPlace, session: (id: string) => TabPlace | undefined): TabPlace {
  const id = pane?.active;
  if (!id || id === PROJECT || id === VACANT) return home;
  if (isEmptyTab(id)) return emptyPlace(id) ?? { target: '', project_id: '', checkout: '' };
  return session(id) ?? home;
}

type Page = Pick<BoardPage, 'name' | 'area' | 'generation' | 'time' | 'maker' | 'binned'>;
// A new showing changes generation. Moving, annotating or answering a page
// only changes version. Compare one generation per address, never event totals.
export function pageGenerations(pages: readonly Page[]): Record<string, string> {
  return Object.fromEntries(pages.filter(p => p.maker.agent !== 'you' && !p.binned)
    .map(p => [p.area ? p.area + '/' + p.name : p.name, p.generation ?? String(p.time)]));
}

export function unreadPages(seen: Record<string, string>, current: Record<string, string>) {
  return Object.keys(current).filter(name => current[name] !== seen[name]).length;
}
