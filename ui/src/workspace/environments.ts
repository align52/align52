// Window-side environment store and stage-1/stage-2 tuple-keyed helpers.
// Pure state and reducers live here so Node tests can verify rollout, sign-in, offline and tuple keying directly.
// Typed secrets never enter this module: EnvironmentPrompt stores only the host's challenge metadata.
import {
  LOCAL_TARGET,
  type AgentSetupOffer,
  type DiscoveredEnvironment,
  type Environment,
  type EnvironmentRemoval,
  type EnvironmentBack,
  type EnvironmentLost,
  type EnvironmentProgress,
  type EnvironmentPrompt,
  type EnvironmentsChanged,
  type Hop,
  type RolloutPhase,
  type TargetId,
  recordKey,
} from '../client.ts';
import type { State } from '../ui.tsx';
import type { SetupLaunch, SetupView } from './agent-setup.ts';

export const LOCAL_ENVIRONMENT: Environment = {
  id: LOCAL_TARGET,
  name: 'This computer',
  hops: [],
  state: 'online',
  offline: false,
};

export interface RolloutStepState {
  auth: boolean;
  probe: boolean;
  push: boolean;
  ready: boolean;
}

export interface RolloutView {
  target: TargetId;
  attempt: string;
  generation: number;
  phase: RolloutPhase;
  /** True only on a target's first connection or when a binary push happens; false on warm reconnects. */
  showSteps: boolean;
  done: RolloutStepState;
  os?: string;
  arch?: string;
  sent?: number;
  total?: number;
  code?: string;
}

export interface LostView {
  code: string;
  generation: number;
  reconnecting: boolean;
}

export interface MissingAgentView {
  target: TargetId;
  id: string;
  project: string;
  agent: string;
  pane?: string;
  /** What this computer offers to run to set the agent up there; left out where it offers nothing. */
  setup?: AgentSetupOffer;
  /** What the session was started with, kept for when the agent is there. */
  launch?: SetupLaunch;
}

export interface RemoteTabView {
  target: TargetId;
  id: string;
  project: string;
  agent?: string;
  title: string;
  pane?: string;
  /** True while waiting for the first connection / sign-in / rollout to complete before opening the terminal. */
  connecting: boolean;
}

export interface SessionEnvPresentation {
  target: TargetId;
  /** Quiet tag text when the session is not on this computer; empty for local sessions. */
  tag: string;
  /** Dim the row and disable live actions while the environment is offline. */
  offline: boolean;
  /** True when the environment is reconnecting after sleep. */
  reconnecting: boolean;
  /** True when a container/remote has no installed agent for this session. */
  missingAgent: boolean;
  /** Replacement state line when remote connectivity or missing agent supersedes the live cue. */
  stateLabel?: string;
  /** Second column/part for offline rows ("Last seen waiting", etc.), kept separate without "·". */
  lastSeenLabel?: string;
  /** Preserved last-seen state tone (e.g. 'asks' keeps the amber mark on an offline waiting session). */
  lastSeenState?: State;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const ROLLED_OUT_KEY = 'align52.rolledOutEnvironments';
const SANDBOX_TABS_KEY = 'align52.sandboxTabs';

export function environmentKind(env: Pick<Environment, 'id' | 'hops' | 'sandbox'>): string {
  if (env.id === LOCAL_TARGET || !env.hops.length) return 'Local';
  if (env.sandbox) return 'Sandbox';
  const last = env.hops[env.hops.length - 1]!;
  switch (last.kind) {
    case 'wsl': return 'WSL 2';
    case 'ssh': return 'SSH';
    case 'docker': return 'Container';
    case 'kube': return 'Kubernetes';
  }
}

export function hopsSignature(hops: readonly Hop[]): string {
  return JSON.stringify(hops.map((h) => {
    switch (h.kind) {
      case 'wsl': return ['wsl', h.distro];
      case 'ssh': return ['ssh', h.host];
      case 'docker': return ['docker', h.runtime, h.container];
      case 'kube': return ['kube', h.context, h.namespace, h.pod, h.container ?? ''];
    }
  }));
}

function hopShortName(hop: Hop): string {
  switch (hop.kind) {
    case 'wsl': return hop.distro;
    case 'ssh': return nameFromSshDestination(hop.host);
    case 'docker': return hop.container;
    case 'kube': return hop.pod;
  }
}

export function environmentAddress(env: Pick<Environment, 'id' | 'hops'>, allEnvs: readonly Environment[] = []): string {
  if (env.id === LOCAL_TARGET || !env.hops.length) return 'localhost';
  if (env.hops.length === 1) {
    const hop = env.hops[0]!;
    switch (hop.kind) {
      case 'wsl': return `wsl://${hop.distro}`;
      case 'ssh': return hop.host;
      case 'docker': return `local / ${hop.container}`;
      case 'kube': return `${hop.context} / ${hop.pod}`;
    }
  }
  const last = env.hops[env.hops.length - 1]!;
  const prefix = env.hops.slice(0, -1);
  const parentSig = hopsSignature(prefix);
  const parent = allEnvs.find((e) => e.id !== LOCAL_TARGET && hopsSignature(e.hops) === parentSig);
  const parentLabel = parent?.name ?? prefix.map(hopShortName).join(' / ');
  switch (last.kind) {
    case 'docker': return `${parentLabel} / ${last.container}`;
    case 'kube': return `${parentLabel} / ${last.pod}`;
    case 'ssh': return `${parentLabel} / ${last.host}`;
    case 'wsl': return `wsl://${last.distro}`;
  }
}

export function environmentStateLabel(env: Pick<Environment, 'id' | 'state' | 'offline' | 'asleep'>): string {
  if (env.id === LOCAL_TARGET) return 'Connected';
  if (env.state === 'online') return 'Connected';
  if (env.state === 'connecting') return 'Connecting';
  if (env.asleep) return 'Asleep';
  return 'Offline';
}

/** Which version of the core serves an environment, said in Settings › Environments while it is online, in plain
 *  words: the version alone; the whole build, with its source hash, is the line's hint, for support. An older core
 *  this app asked to end once idle keeps the sessions that run on it; the new build starts once they have ended. */
export function environmentCoreLine(env: Pick<Environment, 'state' | 'core'>): string {
  if (env.state !== 'online' || !env.core?.build) return '';
  const version = env.core.build.split('+')[0] || env.core.build;
  if (env.core.retiring) {
    return `Runs Align52 ${version}. Sessions started before the update keep it until they end.`;
  }
  return `Runs Align52 ${version}.`;
}

/** The hint of that line: the whole build, for support. */
export const environmentCoreHint = (env: Pick<Environment, 'core'>): string => env.core?.build ? `Build ${env.core.build}` : '';

/** What Settings › Environments says about an environment's sessions: how many run there, beside its build, or why
 *  that cannot be known now. */
export function environmentSessionsLine(env: Pick<Environment, 'name' | 'state' | 'asleep'>, sessions: number | undefined): string {
  if (env.state === 'connecting') return `Connecting to ${env.name}. Its sessions show once it is connected.`;
  if (env.state !== 'online') return `${env.name} is ${env.asleep ? 'asleep' : 'offline'}. Its sessions can be stopped once it is connected again.`;
  if (sessions === undefined) return '';
  if (sessions === 0) return 'No sessions running.';
  return sessions === 1 ? 'One session runs here.' : `${sessions} sessions run here.`;
}

/** The line under the sessions Settings lists with a stop: only those this window's sidebar does not show. */
export const environmentStopLine = (env: Pick<Environment, 'name'>) =>
  `Outside the sidebar. Stopping a session on ${env.name} keeps its history.`;

/** The terminals this window's sidebar lists, by `recordKey(target, terminal)`: filled while it draws (sidebar.tsx). */
export const sidebarListed = new Set<string>();

/** Of an environment's live sessions (`host.environment_sessions`), those this window's sidebar does not list: a
 *  session in a project that is not open here, or one without a project where the sidebar has no place for it. The
 *  sidebar is where a session is stopped; Settings lists only what it cannot show, so no state has two places. */
export function notInSidebar<S extends { terminal: string }>(target: string, sessions: readonly S[], listed: ReadonlySet<string>): S[] {
  return sessions.filter((s) => !listed.has(recordKey(target, s.terminal)));
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const folderOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || path;

/** The worktrees with unfinished work that stay when Align52 is removed from an environment, with their folder. */
export function keptWorktreesLine(keep: readonly string[]): string {
  const first = keep[0];
  if (first === undefined) return '';
  return `${plural(keep.length, 'worktree', 'worktrees')} with unfinished work ${keep.length === 1 ? 'stays' : 'stay'} in ${folderOf(first)}.`;
}

/** The question before Align52 is removed from an environment, one line each: what goes and ends, that the
 *  environment leaves this computer's list, and what stays. Nothing is removed while it is open. */
export function removalQuestionLines(name: string, r: Pick<EnvironmentRemoval, 'terminals' | 'keep' | 'projects' | 'projects_unlisted'>): string[] {
  const ends = r.terminals === 0 ? 'No session runs there.' : `${r.terminals === 1 ? 'Its 1 session ends' : `Its ${r.terminals} sessions end`}.`;
  const projects = r.projects.length > 0
    ? `Its entries in ${plural(r.projects.length, 'project', 'projects')} stay and do nothing without Align52.`
    : r.projects_unlisted ? 'Its entries in projects stay and do nothing without Align52.' : '';
  return [
    `Remove Align52 from ${name}? Its builds and data there go. ${ends}`,
    `${name} leaves this computer’s list; adding it again sets it up afresh.`,
    keptWorktreesLine(r.keep),
    projects,
  ].filter(Boolean);
}

const KINDS: Record<string, string> = {
  guide: 'guide in .align52',
  instructions: 'block in AGENTS.md or CLAUDE.md',
  hooks: 'page hooks',
  permissions: 'board permissions',
};

/** What Align52 wrote into the person's projects there and leaves: one plain line, then one per project with its
 *  entries, in a fixed order; or, when a record of them could not be read, that they could not all be listed. */
export function projectsLeft(r: Pick<EnvironmentRemoval, 'projects' | 'projects_unlisted'>): { line: string; rows: string[] } {
  const rows = r.projects.map((p) => {
    const kinds = Object.keys(KINDS).filter((k) => p.kinds.includes(k)).map((k) => KINDS[k]);
    return `${p.folder}: ${kinds.join(', ')}`;
  });
  if (rows.length === 0) {
    return { line: r.projects_unlisted ? 'Align52’s entries in projects stay and do nothing without it; they could not be listed.' : '', rows };
  }
  const more = r.projects_unlisted ? ' Others could not be listed.' : '';
  return { line: `Align52’s entries in these projects stay and do nothing without it.${more}`, rows };
}

/** While the environment removes Align52: nothing else is offered meanwhile. */
export function removingLine(name: string): string {
  return `Removing Align52 from ${name}… This can take a few minutes.`;
}

/** When the environment did not answer: what was removed is not known, where to look, and that it stays listed. */
export function removalUnknownLines(name: string): string[] {
  return [
    `${name} did not answer before the connection ended, so what was removed is not known.`,
    `On ${name}, look at ~/.local/share/align52 and ~/.local/bin/align52.`,
    `${name} stays in this computer’s list and connects only when you choose it here.`,
  ];
}

/** What Settings says once Align52 was removed from an environment: what went, and what stays there. */
export function removedLines(name: string, r: Pick<EnvironmentRemoval, 'remove' | 'keep' | 'left'>, why?: string | null): string[] {
  // A folder that stays only because something named here stays inside it is not named again.
  const inside = [...r.left, ...r.keep];
  const left = r.left.filter((p) => !inside.some((o) => o.startsWith(p + '/'))).map((p) => p.slice(p.lastIndexOf('/') + 1));
  // The removal never deletes a branch: said only when there were worktrees, whose branches these are.
  const worktree = /\/worktrees\/[0-9a-f]{12}$/;
  const branches = [...r.remove, ...r.keep].some((p) => worktree.test(p));
  return [
    `Removed Align52 from ${name}: ${plural(r.remove.length, 'item', 'items')}.`,
    keptWorktreesLine(r.keep),
    branches ? 'The branches of Align52’s worktrees stay in the projects’ repositories, named align52/….' : '',
    left.length ? `${plural(left.length, 'item', 'items')} Align52 did not make or could not remove ${left.length === 1 ? 'stays' : 'stay'} there: ${left.join(', ')}.` : '',
    why ? `${name} stays in this computer’s list. ${why}` : '',
  ].filter(Boolean);
}

export function discoveredSourceLabel(item: DiscoveredEnvironment): string {
  switch (item.source) {
    case 'ssh_config': return 'SSH config';
    case 'wsl': return 'Installed WSL distribution';
    case 'container': return item.parent ? `Running on ${item.parent}` : 'Running on this computer';
  }
}

export function discoveredAddress(item: DiscoveredEnvironment, allEnvs: readonly Environment[] = []): string {
  if (item.address) return item.address;
  const last = item.hops[item.hops.length - 1];
  if (item.source === 'container' && last?.kind === 'docker') {
    return `${item.parent || 'local'} / ${last.container}`;
  }
  return environmentAddress({ id: '', hops: item.hops }, allEnvs);
}

/** Matches core/proto/src/target.rs validation for SSH destinations: no control chars, leading dash, or shell syntax. */
export function validateSshDestination(raw: string): { host: string } | { error: string } {
  const host = raw.trim();
  if (!host) return { error: 'Enter an SSH address such as user@host.' };
  if (host.startsWith('-')) return { error: 'An SSH address cannot start with a dash.' };
  if (!/^[A-Za-z0-9._\-@:%[\]]+$/.test(host)) {
    return { error: 'Use only a host name, alias, or user@host address without spaces or shell characters.' };
  }
  const at = host.indexOf('@');
  if (at === 0 || at === host.length - 1) {
    return { error: 'Include both user and host around @, such as sam@devbox.' };
  }
  return { host };
}

export function nameFromSshDestination(host: string): string {
  const trimmed = host.trim();
  const afterAt = trimmed.includes('@') ? trimmed.slice(trimmed.lastIndexOf('@') + 1) : trimmed;
  if (afterAt.startsWith('[')) {
    const end = afterAt.indexOf(']');
    if (end > 1) return afterAt.slice(1, end);
  }
  const colon = afterAt.indexOf(':');
  if (colon > 0 && afterAt.indexOf(':', colon + 1) < 0) return afterAt.slice(0, colon);
  return afterAt || trimmed;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1_000_000) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

export function formatMachine(os?: string, arch?: string): string {
  const normOs = !os ? '' : os.toLowerCase() === 'linux' ? 'Linux' : os.toLowerCase() === 'darwin' ? 'macOS' : os.toLowerCase() === 'windows' ? 'Windows' : os;
  return [normOs, arch].filter(Boolean).join(' ');
}

export function parseHostKeyLabel(prompt: Pick<EnvironmentPrompt, 'label' | 'algorithm' | 'fingerprint'>): { heading: string; fingerprint: string } {
  if (prompt.fingerprint) {
    const heading = prompt.algorithm ? `${prompt.algorithm} fingerprint` : (prompt.label.trim() || 'Host key fingerprint');
    return { heading, fingerprint: prompt.fingerprint.trim() };
  }
  const algorithm = /\b(ED25519(?:-SK)?|ECDSA(?:-SK)?|RSA|DSA)\b/i.exec(prompt.label)?.[1]?.toUpperCase();
  const match = /SHA256:[A-Za-z0-9+/=]+|MD5:(?:[a-fA-F0-9]{2}:)*[a-fA-F0-9]{2}/.exec(prompt.label);
  if (match) return { heading: algorithm ? `${algorithm} fingerprint` : 'Host key fingerprint', fingerprint: match[0] };
  return { heading: 'Host key fingerprint', fingerprint: prompt.label.trim() };
}

// Trust the check's outcome, not arbitrary stderr in parentheses. A
// shell uses 127 where spawning the program directly reports NotFound.
export function missingCommand(why?:string|null) {
  if (!why) return false;
  const outcome = why.split(' (')[0]!;
  const status = outcome.match(/exited with status (\d+)/);
  if (status) return status[1] === '127';
  return /(?:was not found\.?$|spawn .+ ENOENT\b|no such file or directory\b|cannot find the file specified\b)/i.test(outcome);
}

export function rolloutErrorMessage(envName: string, code?: string): string {
  switch (code) {
    case 'auth':
    case 'denied': return `Sign-in to ${envName} was refused.`;
    case 'timeout': return `Connecting to ${envName} timed out.`;
    case 'checksum': return `The Align52 verification on ${envName} did not match.`;
    case 'unavailable': return `${envName} is unavailable right now.`;
    case 'unsupported': return `${envName} cannot run Align52.`;
    case 'cancelled': return `Connection to ${envName} was cancelled.`;
    case 'busy': return `${envName} is busy right now.`;
    case 'invalid': return `The address for ${envName} could not be used.`;
    default: return code && /^[^\r\n]{2,240}[.!?]$/.test(code) ? code : `Align52 could not connect to ${envName}.`;
  }
}

export function lastSeenWords(last: { s: State; words: string } | undefined): string {
  if (!last) return 'Last seen idle';
  switch (last.s) {
    case 'asks': return 'Last seen waiting';
    case 'working': return 'Last seen working';
    case 'ready': return 'Last seen ready';
    case 'failed': return 'Last seen failed';
    case 'shell': return 'Last seen at shell';
    default: return 'Last seen idle';
  }
}

export function isContainerEnvironment(env: Pick<Environment, 'hops'> | undefined): boolean {
  if (!env?.hops.length) return false;
  const last = env.hops[env.hops.length - 1]!;
  return last.kind === 'docker' || last.kind === 'kube';
}

export class EnvironmentStore {
  environments: Environment[] = [];
  loaded = false;
  loadError = '';
  /** Environment currently selected inside the New session menu. */
  selectedNewSessionTarget: TargetId = LOCAL_TARGET;
  /** Environments that have completed at least one rollout, so a second connection skips the four rollout steps. */
  readonly rolledOut = new Set<TargetId>();
  /** Monotonic generation accepted per target to discard late events. */
  readonly generations = new Map<TargetId, number>();
  /** Active or recently finished rollout state per target. */
  readonly rollouts = new Map<TargetId, RolloutView>();
  /** A new sandbox whose agent is made ready before it connects: one more row among its start stages. */
  readonly preparing = new Map<TargetId, {
    name: string;
    refresh: boolean;
    done: boolean;
    said?: string | null;
    /** How far its fill is, read every second while it runs. */
    progress?: import('./sandbox.ts').SandboxFillProgress | null;
    /** The other sandboxes that wait for this fill, read with its progress: a stop makes them fill from the start. */
    others?: number;
    /** The person pressed Stop: the key keeps its words and waits. */
    stopping?: boolean;
  }>();
  /** A sandbox being started, by the tab its session will take, from the moment it is asked for until the sandbox
   *  exists: its stages show at once, with the download of the image its way out runs in when that is missing. */
  readonly opening = new Map<string, {
    image: string;
    network: import('../../../core/proto/protocol.ts').SandboxNetwork;
    /** Undefined while checking, null if already present. */
    fetch?: {
      image: string;
      ticket: string;
      done: boolean;
      progress?: import('./sandbox.ts').SandboxFetchProgress | null;
      /** The person pressed Stop download: the key keeps its words and waits. */
      stopping?: boolean;
    } | null;
  }>();
  /** A checked network image (null for a cache hit) keeps step 01 through connection. */
  readonly networkImages = new Map<TargetId, string | null>();
  /** Active sign-in prompt per target (metadata only — never holds typed secrets). */
  readonly prompts = new Map<TargetId, EnvironmentPrompt>();
  /** Prompt IDs already answered or cancelled so each prompt is consumed at most once. */
  readonly consumedPrompts = new Set<string>();
  /** Connectivity loss / sleep-reconnecting state per target. */
  readonly lost = new Map<TargetId, LostView>();
  /** Last live session/terminal cue before a target went offline, keyed by `(target, id)`. */
  readonly lastSeen = new Map<string, { s: State; words: string }>();
  /** Sessions started on a container/remote without an installed agent, keyed by `(target, id)`. */
  readonly missingAgents = new Map<string, MissingAgentView>();
  /** Agents being set up on an environment, keyed by the tab of the terminal their installer runs in. */
  readonly setups = new Map<string, SetupView>();
  /** Remote session placeholder tabs (connecting/rollout/sign-in/missing-agent), keyed by `(target, id)`. */
  readonly remoteTabs = new Map<string, RemoteTabView>();
  /** Fast stage-1 lookup from tab/terminal ID to its owning target ID. */
  readonly tabTarget = new Map<string, TargetId>();
  /** Remembers targets known to be ephemeral sandboxes even right after teardown so UI tags never leak a raw UUID. */
  readonly sandboxTargets = new Set<TargetId>();
  /** Real local project ID that each sandbox belongs to, kept even right after teardown. */
  readonly sandboxProjects = new Map<TargetId, string>();

  private readonly storage: StorageLike | null;
  onchange: (connecting?:TargetId) => void = () => {};

  constructor(storage: StorageLike | null = null) {
    this.storage = storage;
    this.restoreRolledOut();
    this.restoreSandboxTabs();
  }

  private restoreSandboxTabs() {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(SANDBOX_TABS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [tabId, target] of Object.entries(parsed)) {
          if (typeof tabId === 'string' && typeof target === 'string' && tabId && target) {
            this.tabTarget.set(tabId, target);
            this.sandboxTargets.add(target);
          }
        }
      }
    } catch {
      // Ignore corrupt local cache.
    }
  }

  private persistSandboxTabs() {
    if (!this.storage) return;
    try {
      const entries: Record<string, string> = {};
      for (const [tabId, target] of this.tabTarget) {
        if (this.isSandboxTarget(target) && !this.remoteTabs.has(recordKey(target, tabId))) {
          entries[tabId] = target;
        }
      }
      this.storage.setItem(SANDBOX_TABS_KEY, JSON.stringify(entries));
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  }

  isSandboxTarget(target: TargetId | undefined): boolean {
    if (!target || target === LOCAL_TARGET) return false;
    return this.sandboxTargets.has(target) || !!this.environmentById(target)?.sandbox;
  }

  sandboxProjectFor(target: TargetId): string | undefined {
    return this.environmentById(target)?.sandbox_project_id ?? this.sandboxProjects.get(target);
  }

  bindSandboxTab(tabId: string, target: TargetId, projectId?: string) {
    this.sandboxTargets.add(target);
    if (projectId) this.sandboxProjects.set(target, projectId);
    const changed = this.tabTarget.get(tabId) !== target;
    this.tabTarget.set(tabId, target);
    if (changed) this.persistSandboxTabs();
  }

  unbindSandboxTabs(target: TargetId): string[] {
    const removed: string[] = [];
    for (const [tabId, t] of [...this.tabTarget]) {
      if (t === target) {
        this.tabTarget.delete(tabId);
        removed.push(tabId);
      }
    }
    for (const key of [...this.remoteTabs.keys()]) {
      if (key.startsWith(target + '\0')) this.remoteTabs.delete(key);
    }
    for (const key of [...this.missingAgents.keys()]) {
      if (key.startsWith(target + '\0')) this.missingAgents.delete(key);
    }
    if (removed.length) this.persistSandboxTabs();
    return removed;
  }

  pruneSandboxTabs(liveSandboxIds: ReadonlySet<string>) {
    let changed = false;
    for (const [tabId, target] of [...this.tabTarget]) {
      if (this.sandboxTargets.has(target) && !liveSandboxIds.has(target) && !this.remoteTabs.has(recordKey(target, tabId))) {
        this.tabTarget.delete(tabId);
        changed = true;
      }
    }
    if (changed) this.persistSandboxTabs();
  }

  private restoreRolledOut() {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(ROLLED_OUT_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const id of parsed) if (typeof id === 'string' && id) this.rolledOut.add(id);
      }
    } catch {
      // Ignore corrupt local cache.
    }
  }

  private persistRolledOut() {
    if (!this.storage) return;
    try {
      this.storage.setItem(ROLLED_OUT_KEY, JSON.stringify([...this.rolledOut]));
    } catch {
      // Storage may be unavailable in restricted contexts.
    }
  }

  hasRemoteEnvironments(): boolean {
    return this.environments.some((e) => !e.sandbox);
  }

  allEnvironments(): Environment[] {
    return [LOCAL_ENVIRONMENT, ...this.environments];
  }

  environmentById(target: TargetId): Environment | undefined {
    if (!target || target === LOCAL_TARGET) return LOCAL_ENVIRONMENT;
    return this.environments.find((e) => e.id === target);
  }

  markRolledOut(target: TargetId) {
    if (!target || target === LOCAL_TARGET) return;
    if (!this.rolledOut.has(target)) {
      this.rolledOut.add(target);
      this.persistRolledOut();
    }
  }

  setEnvironments(list: Environment[]) {
    this.environments = list.filter((e) => e.id !== LOCAL_TARGET);
    this.loaded = true;
    this.loadError = '';
    // Environments that are already online with advertised machine info have already rolled out.
    for (const env of this.environments) {
      if (env.sandbox) {
        this.sandboxTargets.add(env.id);
        if (env.sandbox_project_id) this.sandboxProjects.set(env.id, env.sandbox_project_id);
      }
      if (env.state === 'online' && env.machine) this.markRolledOut(env.id);
      // A replacement page snapshot releases the cached rows in onBack.
    }
    const ids = new Set(this.environments.map((e) => e.id));
    if (this.selectedNewSessionTarget !== LOCAL_TARGET && !ids.has(this.selectedNewSessionTarget)) {
      this.selectedNewSessionTarget = LOCAL_TARGET;
    }
    // Drop transient state for removed environments.
    for (const id of this.refusals.keys()) if (!ids.has(id)) this.refusals.delete(id);
    for (const id of [...this.rollouts.keys()]) if (!ids.has(id)) this.rollouts.delete(id);
    for (const id of [...this.preparing.keys()]) if (!ids.has(id)) this.preparing.delete(id);
    for (const id of [...this.networkImages.keys()]) if (!ids.has(id)) this.networkImages.delete(id);
    for (const id of [...this.prompts.keys()]) if (!ids.has(id)) this.prompts.delete(id);
    for (const id of [...this.lost.keys()]) if (!ids.has(id)) this.lost.delete(id);
    this.onchange();
  }

  onEnvironmentsChanged(payload: EnvironmentsChanged) {
    this.setEnvironments(payload.environments ?? []);
  }

  // The host returns an attempt id before the connection completes. Share
  // both that first request and the subsequent rollout across open pickers.
  readonly pendingConnections = new Map<TargetId, Promise<string>>();
  readonly refusals = new Map<TargetId, string>();

  connecting(target: TargetId) {
    const rollout = this.rollouts.get(target);
    return this.pendingConnections.has(target) || this.prompts.has(target) ||
      !!rollout && rollout.phase !== 'failed' && rollout.phase !== 'ready';
  }

  canOfferConnection(target: TargetId) {
    const env = this.environmentById(target);
    return !!env && env.id !== LOCAL_TARGET && !env.sandbox && !env.removal &&
      env.state === 'offline' && !this.connecting(target) && !this.isTargetReconnecting(target);
  }

  requestConnection(target: TargetId, asked: boolean, start: () => Promise<{attempt:string}>) {
    const env = this.environmentById(target);
    if (env?.removal === 'removing') return Promise.reject(Error(removingLine(env.name)));
    const pending = this.pendingConnections.get(target);
    if (pending) return pending;
    const previous = this.rollouts.get(target);
    if (previous && this.connecting(target)) return Promise.resolve(previous.attempt);
    if (env?.removal === 'unknown' && !asked) return Promise.reject(Error(removalUnknownLines(env.name)[0]));
    this.refusals.delete(target);
    const request = start().then(({attempt}) => {
      // Progress, a prompt or the live page may beat the call's reply.
      if (this.environmentById(target)?.state !== 'online' && previous === this.rollouts.get(target)) {
        this.beginConnect(target, attempt);
      }
      return attempt;
    }, (error:unknown) => {
      this.refusals.set(target, error instanceof Error ? error.message : String(error));
      throw error;
    }).finally(() => { this.pendingConnections.delete(target); });
    this.pendingConnections.set(target, request);
    return request;
  }

  beginConnect(target: TargetId, attempt: string): RolloutView {
    const generation = this.generations.get(target) ?? 0;
    const prev = this.rollouts.get(target);
    if (prev?.attempt === attempt) return prev;
    const showSteps = !this.rolledOut.has(target);
    const env = this.environmentById(target);
    if (env && env.id !== LOCAL_TARGET) {
      this.environments = this.environments.map((e) => e.id === target ? { ...e, state: 'connecting', offline: false } : e);
    }
    const existingLost = this.lost.get(target);
    if (existingLost) this.lost.set(target, { ...existingLost, reconnecting: true });
    const view: RolloutView = {
      target,
      attempt,
      generation,
      phase: 'auth',
      showSteps,
      done: { auth: false, probe: false, push: false, ready: false },
      os: prev?.os ?? env?.machine?.os,
      arch: prev?.arch ?? env?.machine?.arch,
    };
    this.rollouts.set(target, view);
    this.onchange(target);
    return view;
  }

  onProgress(payload: EnvironmentProgress): boolean {
    const prevGen = this.generations.get(payload.target) ?? 0;
    if (payload.generation < prevGen) return false;
    if (payload.generation > prevGen) {
      this.generations.set(payload.target, payload.generation);
      // Newer generation clears any stale prompt from an older attempt.
      const activePrompt = this.prompts.get(payload.target);
      if (activePrompt && activePrompt.generation < payload.generation) this.prompts.delete(payload.target);
    }
    const existing = this.rollouts.get(payload.target);
    const sameAttempt = existing && existing.attempt === payload.attempt;
    const env = this.environmentById(payload.target);
    const showSteps = payload.phase === 'push'
      ? true
      : sameAttempt
        ? existing.showSteps
        : !this.rolledOut.has(payload.target);

    const done: RolloutStepState = sameAttempt
      ? { ...existing.done }
      : { auth: false, probe: false, push: false, ready: false };

    switch (payload.phase) {
      case 'probe':
        done.auth = true;
        break;
      case 'push':
        done.auth = true;
        done.probe = true;
        if (payload.total !== undefined && payload.sent !== undefined && payload.sent >= payload.total && payload.total > 0) {
          done.push = true;
        }
        break;
      case 'start':
        done.auth = true;
        done.probe = true;
        done.push = true;
        break;
      case 'ready':
        done.auth = true;
        done.probe = true;
        done.push = true;
        done.ready = true;
        this.markRolledOut(payload.target);
        this.preparing.delete(payload.target);
        this.prompts.delete(payload.target);
        break;
      case 'failed':
        this.prompts.delete(payload.target);
        break;
    }

    const next: RolloutView = {
      target: payload.target,
      attempt: payload.attempt,
      generation: payload.generation,
      phase: payload.phase,
      showSteps,
      done,
      os: payload.os ?? (sameAttempt ? existing.os : undefined) ?? env?.machine?.os,
      arch: payload.arch ?? (sameAttempt ? existing.arch : undefined) ?? env?.machine?.arch,
      sent: payload.sent ?? (sameAttempt ? existing.sent : undefined),
      total: payload.total ?? (sameAttempt ? existing.total : undefined),
      code: payload.code,
    };
    this.refusals.delete(payload.target);
    this.rollouts.set(payload.target, next);
    const lost = this.lost.get(payload.target);
    if (lost && payload.phase === 'failed') lost.reconnecting = false;

    if (env && env.id !== LOCAL_TARGET) {
      const state = payload.phase === 'ready' ? 'online' : payload.phase === 'failed' ? 'offline' : 'connecting';
      const offline = payload.phase === 'failed';
      const machine = (next.os || next.arch)
        ? { build: env.machine?.build ?? '', os: next.os ?? env.machine?.os ?? '', arch: next.arch ?? env.machine?.arch ?? '', home: env.machine?.home, data: env.machine?.data, capabilities: env.machine?.capabilities }
        : env.machine;
      this.environments = this.environments.map((e) => e.id === payload.target ? { ...e, state, offline, asleep: offline ? e.asleep : false, machine } : e);
    }

    this.onchange(payload.target);
    return true;
  }

  onPrompt(payload: EnvironmentPrompt): boolean {
    const prevGen = this.generations.get(payload.target) ?? 0;
    if (payload.generation < prevGen) return false;
    if (payload.generation > prevGen) this.generations.set(payload.target, payload.generation);
    if (this.consumedPrompts.has(payload.prompt)) return false;
    const lost = this.lost.get(payload.target);
    if (lost) this.lost.set(payload.target, { ...lost, reconnecting: true });
    // Keep only bounded prompt metadata — never any secret or answer value.
    this.prompts.set(payload.target, {
      target: payload.target,
      attempt: payload.attempt,
      generation: payload.generation,
      prompt: payload.prompt,
      kind: payload.kind,
      label: payload.label,
      ...(payload.algorithm ? { algorithm: payload.algorithm } : {}),
      ...(payload.fingerprint ? { fingerprint: payload.fingerprint } : {}),
    });
    this.onchange(payload.target);
    return true;
  }

  consumePrompt(target: TargetId, promptId: string): boolean {
    if (this.consumedPrompts.has(promptId)) return false;
    this.consumedPrompts.add(promptId);
    const active = this.prompts.get(target);
    if (active?.prompt === promptId) this.prompts.delete(target);
    this.onchange(target);
    return true;
  }

  onLost(payload: EnvironmentLost, snapshotLiveCues?: () => Array<{ target: TargetId; id: string; cue: { s: State; words: string } }>): boolean {
    const prevGen = this.generations.get(payload.target) ?? 0;
    if (payload.generation < prevGen) return false;
    if (payload.generation > prevGen) this.generations.set(payload.target, payload.generation);
    if (snapshotLiveCues) {
      for (const item of snapshotLiveCues()) {
        if (item.target === payload.target) this.lastSeen.set(recordKey(item.target, item.id), item.cue);
      }
    }
    this.prompts.delete(payload.target);
    const reconnecting = payload.code === 'sleep';
    this.lost.set(payload.target, { code: payload.code, generation: payload.generation, reconnecting });
    this.environments = this.environments.map((e) => e.id === payload.target
      ? { ...e, state: reconnecting ? 'connecting' : 'offline', offline: !reconnecting }
      : e);
    this.onchange();
    return true;
  }

  onBack(payload: EnvironmentBack): boolean {
    const prevGen = this.generations.get(payload.target) ?? 0;
    if (payload.generation < prevGen) return false;
    this.generations.set(payload.target, payload.generation);
    this.lost.delete(payload.target);
    // A subscribed page proves readiness even if the last progress event
    // was missed. A stale attempt must not veto a later reconnection.
    if (this.rollouts.get(payload.target)?.phase !== 'ready') this.rollouts.delete(payload.target);
    this.refusals.delete(payload.target);
    this.prompts.delete(payload.target);
    this.markRolledOut(payload.target);
    this.environments = this.environments.map((e) => e.id === payload.target
      ? { ...e, state: 'online', offline: false, asleep: false, removal:e.removal === 'unknown' ? undefined : e.removal }
      : e);
    this.onchange();
    return true;
  }

  recordLiveCue(target: TargetId, id: string, cue: { s: State; words: string }) {
    if (target === LOCAL_TARGET) return;
    if (this.isTargetOffline(target)) return;
    this.lastSeen.set(recordKey(target, id), cue);
  }

  isTargetOffline(target: TargetId): boolean {
    if (!target || target === LOCAL_TARGET) return false;
    const lost = this.lost.get(target);
    if (lost) return !lost.reconnecting;
    const env = this.environmentById(target);
    return !!env && (env.offline || env.state === 'offline');
  }

  isTargetReconnecting(target: TargetId): boolean {
    if (!target || target === LOCAL_TARGET) return false;
    const lost = this.lost.get(target);
    return !!lost?.reconnecting;
  }

  registerRemoteTab(tab: RemoteTabView) {
    this.remoteTabs.set(recordKey(tab.target, tab.id), tab);
    this.tabTarget.set(tab.id, tab.target);
    this.onchange();
  }

  remoteTabById(id: string): RemoteTabView | undefined {
    const target = this.tabTarget.get(id);
    return target ? this.remoteTabs.get(recordKey(target, id)) : undefined;
  }

  clearRemoteTab(target: TargetId, id: string) {
    this.remoteTabs.delete(recordKey(target, id));
    if (this.tabTarget.get(id) === target) this.tabTarget.delete(id);
    this.missingAgents.delete(recordKey(target, id));
    this.onchange();
  }

  setMissingAgent(info: MissingAgentView) {
    const key = recordKey(info.target, info.id);
    this.missingAgents.set(key, info);
    this.tabTarget.set(info.id, info.target);
    this.onchange();
  }

  missingAgentFor(target: TargetId, id: string): MissingAgentView | undefined {
    return this.missingAgents.get(recordKey(target, id));
  }

  clearMissingAgent(target: TargetId, id: string) {
    if (this.missingAgents.delete(recordKey(target, id))) this.onchange();
  }

  sessionPresentation(target: TargetId, id: string, fallbackCue?: { s: State; words: string }): SessionEnvPresentation {
    if (!target || target === LOCAL_TARGET) {
      return { target: LOCAL_TARGET, tag: '', offline: false, reconnecting: false, missingAgent: false };
    }
    const env = this.environmentById(target);
    const tag = env ? (env.sandbox ? 'Sandbox' : env.name) : (this.sandboxTargets.has(target) ? 'Sandbox' : '');
    const missing = this.missingAgentFor(target, id);
    if (missing) {
      return {
        target,
        tag,
        offline: false,
        reconnecting: false,
        missingAgent: true,
        stateLabel: 'No agent installed',
      };
    }
    if (this.isTargetReconnecting(target)) {
      return {
        target,
        tag,
        offline: false,
        reconnecting: true,
        missingAgent: false,
        stateLabel: this.lost.get(target)?.code === 'sleep' ? 'Reconnecting after sleep' : 'Reconnecting',
      };
    }
    if (this.isTargetOffline(target)) {
      const last = this.lastSeen.get(recordKey(target, id)) ?? fallbackCue;
      return {
        target,
        tag,
        offline: true,
        reconnecting: false,
        missingAgent: false,
        stateLabel: 'Offline',
        lastSeenLabel: lastSeenWords(last),
        lastSeenState: last?.s,
      };
    }
    return { target, tag, offline: false, reconnecting: false, missingAgent: false };
  }

  /** Clears a rollout view once the session has moved on to its live terminal. */
  clearRollout(target: TargetId) {
    if (this.rollouts.delete(target)) this.onchange();
  }
}

const browserStorage: StorageLike | null = typeof localStorage !== 'undefined' ? localStorage : null;
export const envStore = new EnvironmentStore(browserStorage);
