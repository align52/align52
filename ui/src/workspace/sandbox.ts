// Pure sandbox state, validation and presentation helpers (Package R6).
// Kept DOM-free so Node tests verify New session visibility, network labels,
// image validation and store transitions directly.
import type { Project, SandboxNetwork, Terminal, Thought } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET, type Environment, type Runtime, type TargetId, targetOf } from '../client.ts';
import type { GiveSession } from '../kit/rows.tsx';
import { type GiveSessionSource, toGiveSessions } from '../pages/person/give.ts';

/** Sentinel target ID offered in New session for every local Git project. */
export const SANDBOX_TARGET = 'sandbox';

/** Maximum number of remembered sandbox images per project. */
export const MAX_SANDBOX_IMAGES = 8;

/** Ready container image preselected when a project has no remembered image. */
export const DEFAULT_SANDBOX_IMAGE = 'debian:bookworm';

/** The four ready sandbox images offered in New session, with their right-hand nouns. */
export const READY_SANDBOX_IMAGES: readonly { image: string; label: string }[] = [
  { image: 'debian:bookworm', label: 'Shell' },
  { image: 'node:22-bookworm', label: 'JavaScript' },
  { image: 'python:3.12-bookworm', label: 'Python scripts' },
  { image: 'rust:bookworm', label: 'Cargo' },
];

/** Tab prefix for reviewing an ended sandbox's worktree diff before Keep / Discard. */
export const SANDBOX_DIFF_PREFIX = 'sandbox-diff:';

export const isSandboxDiffTab = (id: string): boolean => id.startsWith(SANDBOX_DIFF_PREFIX);
export const sandboxDiffTab = (sandboxId: string): string => SANDBOX_DIFF_PREFIX + sandboxId;
export const sandboxIdFromDiffTab = (id: string): string => id.slice(SANDBOX_DIFF_PREFIX.length);

export type SandboxState = 'running' | 'awaiting_settle';

/** The agent a new sandbox waits for: its one install for all sandboxes is filled, or refreshed weekly, first. */
export interface SandboxPreparing {
  agent: string;
  name: string;
  refresh: boolean;
}

/** How far a fill is, from what it can know (core/src/sandbox/agents.rs `Progress`): the step its script is at,
 *  and the bytes in the install so far. The makers give no size before they download, so there is no share. */
export interface SandboxFillProgress {
  step: string;
  bytes: number | null;
}

/** The step in words, with the bytes so far while it downloads; nothing for a step it does not know. */
export function fillProgressWords(name: string, p: SandboxFillProgress): string {
  if (p.step === 'download') return p.bytes ? `Downloading: ${Math.round(p.bytes / 1_000_000)} MB so far` : 'Downloading';
  if (p.step === 'check') return `Checking ${name}`;
  if (p.step === 'finish') return 'Finishing';
  return '';
}

/** The network check owns step 01 from the outset. Undefined is unanswered, null
 *  is a cached image. A sandbox without networking never asks for this image. */
export type NetworkImage = { image: string; done: boolean; progress?: SandboxFetchProgress | null } | null | undefined;
export function sandboxPreparation(network: NetworkImage) {
  const pulling = network && fetchStage(network);
  const ready = network === null || !!pulling?.done;
  const parts = network?.progress?.done ?? 0;
  return {
    name: 'Prepare',
    detail: ready ? 'Image ready' : !pulling ? 'Checking' : parts ? pulling.detail : 'Downloading',
    hint: pulling ? [pulling.name, 'Once, for every sandbox', pulling.hint].join('\n') : 'Getting sandbox networks ready',
    cells: ready ? 'ready' as const : parts,
    done: ready, active: !ready,
  };
}
export function sandboxStartStages(image: string, network: NetworkImage | 'none') {
  const prepare = network === 'none' ? null : sandboxPreparation(network);
  return [
    ...(prepare ? [prepare] : []),
    { name: 'Start sandbox', detail: image, done: false, active: !prepare || prepare.done },
  ];
}

/** The stop key at that stage, and what pressing it means, beside it. A first fill's half install is thrown away
 *  (core: `discard`); a stopped refresh may have left part of a new version, so the record no longer vouches for that
 *  copy and the next sandbox with the agent makes it ready again before it is used (core: `record_fill`). `others`:
 *  the other sandboxes that wait for this fill (host: `others` of the progress answer), which then fill from the
 *  start; the line says so only when there are. */
export function fillStopWords(name: string, refresh: boolean, others = 0) {
  const waiting = others === 1
    ? `the other sandbox waiting for ${name} starts`
    : `the ${others} other sandboxes waiting for ${name} start`;
  const over = `${waiting} the download over.`;
  return {
    key: 'Stop and end sandbox',
    means: refresh
      ? (others > 0 ? over.charAt(0).toUpperCase() + over.slice(1) : `The next sandbox with ${name} makes it ready again first.`)
      : `What was downloaded is thrown away; ${others > 0 ? over : `the next sandbox with ${name} starts over.`}`,
  };
}

/** The start stage for it, in the words of the other stages. `said` is the sentence of a fill that failed: it
 *  stands under the stages, and the row gets no check. */
export function preparingStage(p: {
  name: string;
  refresh: boolean;
  done: boolean;
  said?: string | null;
  progress?: SandboxFillProgress | null;
}) {
  // A fill took 22 s (Codex) to 122 s (Claude Code) on a home line: until it tells its step, the row says what it
  // waits for and how long.
  const told = !p.done && p.progress ? fillProgressWords(p.name, p.progress) : '';
  return {
    name: `Getting ${p.name} ready for sandboxes`,
    detail: told || (p.refresh ? 'Its weekly refresh: up to a few minutes' : 'Once, for every sandbox: up to a few minutes'),
    said: p.said || '',
    done: p.done && !p.said,
    active: !p.done,
  };
}

/** How far the download of the image a sandbox's way out runs in is, as the runtime tells it (core:
 *  `container::PullProgress`): the parts downloaded so far. No total: Docker names a part only as it begins it, so a
 *  total would grow. Podman names none: then no count at all. Never a share. */
export interface SandboxFetchProgress {
  done: number;
}

/** The newer of two readings, so that the count never goes backwards: a download that starts again after another
 *  start's was stopped begins its lines anew, while the parts already downloaded stay. */
export function laterProgress(was: SandboxFetchProgress | null | undefined, now: SandboxFetchProgress | null) {
  if (!now) return was ?? null;
  return was && was.done > now.done ? was : now;
}

/** The stage of that download, in the form of the fill's: what it is for, that it happens once, and how far it is when
 *  the runtime says so. An image's name is no word for a person: it stands in the row's hint, for support. Done, the
 *  row stays among the stages with a check. */
export function fetchStage(p: { image: string; done: boolean; progress?: SandboxFetchProgress | null }) {
  const n = p.progress?.done ?? 0;
  return {
    name: 'Getting sandbox networks ready',
    detail: !p.done && n > 0 ? `Downloading: ${n} ${n === 1 ? 'part' : 'parts'} so far` : 'Once, for every sandbox',
    hint: p.image,
    done: p.done,
    active: !p.done,
  };
}
/** The stop key at that stage, and what pressing it means, beside it: nothing of the sandbox exists yet, and the
 *  runtime keeps the parts it has (a stopped `docker pull` keeps its finished layers). */
export function fetchStopWords() {
  return { key: 'Stop download', means: 'The sandbox does not start. The parts already downloaded stay for next time.' };
}

/** Asks the host; `host.sandbox_*` in the app, a stand-in in tests. */
export type SandboxAsk = (name: string, args: Record<string, unknown>) => Promise<any>;

/** Before a sandbox with a network starts, the image its way out runs in is downloaded when it is missing, as a stage
 *  the person sees (`shown`, then `progress` every `every` ms), and only then may it start. A sandbox without a network
 *  starts at once and asks for no image. 'stopped': the person stopped the download, and nothing may start. A failed
 *  download throws its sentence, and nothing was started. An app without the calls answers 'present'; its start
 *  downloads the image itself. */
export async function fetchBeforeStart(
  ask: SandboxAsk,
  network: SandboxNetwork,
  ticket: string,
  hooks: {
    shown: (image: string) => void;
    progress: (p: SandboxFetchProgress | null) => void;
    /** The person pressed the stop: in the last moment the download may have ended before the stop reached it. */
    stopped?: () => boolean;
  },
  every = 1000,
): Promise<'none' | 'present' | 'fetched' | 'stopped'> {
  if (network === 'none') return 'none';
  let needed: { needed: boolean; image: string } | null;
  try {
    needed = await ask('host.sandbox_fetch_needed', { network });
  } catch (e) {
    if ((e as { code?: string } | null)?.code === 'unknown') return 'present';
    throw e;
  }
  if (!needed?.needed) return 'present';
  hooks.shown(needed.image);
  const poll = setInterval(() => {
    void ask('host.sandbox_fetch_progress', { ticket }).then((r) => hooks.progress(r?.progress ?? null)).catch(() => {});
  }, every);
  try {
    const res = await ask('host.sandbox_fetch', { ticket });
    // A stop the person pressed counts, also one that came after the runtime had finished: the key said no sandbox starts.
    return res?.stopped || hooks.stopped?.() ? 'stopped' : 'fetched';
  } finally {
    clearInterval(poll);
  }
}

export interface SandboxSummary {
  sandbox_machine?: TargetId;
  refused_hosts?: string[];
  stop_reason?: string;
  low_disk_discard_bytes?: number;
  removed_files?: {path: string; bytes: number}[];
  id: string;
  name: string;
  project_id: string;
  project_name: string;
  image: string;
  runtime: Runtime;
  network: SandboxNetwork;
  network_label: string;
  container: string;
  agent?: string | null;
  title?: string | null;
  state: SandboxState;
  branch: string;
  destination?: string | null;
  left_out: boolean;
  files: number;
  insertions: number;
  deletions: number;
  conflict_files?: string[] | null;
  created: number;
}

export interface SandboxDiffFile {
  path: string;
  change: string;
  insertions: number | null;
  deletions: number | null;
}

export interface SandboxDiffResponse {
  oversized?: string | null;
  notices?: [string, string][];
  sandbox: SandboxSummary;
  files: SandboxDiffFile[];
  diff: string;
  size: number;
  cut: boolean;
}

export interface SandboxSettleResponse {
  outcome: 'kept' | 'discarded' | 'copy_remains';
  sandbox: SandboxSummary | null;
}

export interface SandboxesChanged {
  sandboxes: SandboxSummary[];
}

export type SandboxRowState = 'getting_ready' | 'running' | 'awaiting_review';

export function sandboxStateWords(state: SandboxRowState): string {
  switch (state) {
    case 'getting_ready': return 'Starting';
    case 'running': return 'Running';
    case 'awaiting_review': return 'Review';
  }
}

export function sandboxStateHint(state: SandboxRowState): string {
  switch (state) {
    case 'getting_ready': return 'Getting the sandbox ready';
    case 'running': return 'The sandbox is running';
    case 'awaiting_review': return 'The sandbox ended with changes to review';
  }
}

export function sandboxFirstLine(text: string | null | undefined): string | undefined {
  const line = text?.trim().split(/\r?\n/, 1)[0]?.trim();
  return line || undefined;
}

const DEFAULT_SANDBOX_NAME = /^sandbox-[0-9a-f]{6}$/i;

/** The session title shown for a sandbox row: its live session name, saved title, custom name, or agent name. */
export function sandboxDisplayTitle(
  sb: Pick<SandboxSummary, 'name' | 'title' | 'agent'>,
  liveTitle?: string | null,
  agentLabel?: string | null,
): string {
  const live = sandboxFirstLine(liveTitle);
  if (live) return live;
  const saved = sandboxFirstLine(sb.title);
  if (saved) return saved;
  if (sb.name && !DEFAULT_SANDBOX_NAME.test(sb.name)) return sb.name;
  return agentLabel?.trim() || sb.name || 'Sandbox';
}

export function canHaveSandbox<T extends Pick<Project, 'git' | 'kind'>>(project: T | undefined): project is T {
  return !!project && project.kind === 'folder' && project.git;
}

/** What a machine says of its container runtime: one that is installed may be stopped. An older machine does not say
 *  whether it runs, and it then counts as running: a start asks it anyway. `git`: the version of a Git that is too old
 *  for the review of a sandbox, empty where there is none (core: isolate.rs `unfit_for_sandboxes`); such a machine
 *  refuses every start. */
export type RuntimeSaid = { runtime: string | null; running?: boolean | null; git?: string | null };
export const runtimeHeard = (said: RuntimeSaid): RuntimeSaid =>
  ({ runtime: said.runtime, running: said.running, ...(said.git != null && { git: said.git }) });
/** What is wrong with that Git, on the machine named, or here. */
export const gitUnfit = (git: string, machine?: string) =>
  git ? `Git ${git}${machine ? ` on ${machine}` : ''} is older than 2.41` : machine ? `No Git on ${machine}` : 'Git is not installed';

/** The agents a sandbox can hold (core: sandbox::agents::Family). */
const SANDBOX_AGENTS: readonly string[] = ['claude', 'codex', 'opencode', 'agy'];

/** Whether the session about to start may start in a new sandbox, a copy of the chosen folder. Where it may not, `why`
 *  is the one fact that stands in the way, in as few words as name it, and `remedy` that a press here can help. Before
 *  the runtime has answered a sandbox counts as possible, since its start asks the same runtime. */
export type SandboxWay = { can: boolean; why?: string; remedy?: 'get-docker' };
export function sandboxWay(at: {
  folder?: Pick<Project, 'kind' | 'git' | 'folder'>; agent?: { id: string; name: string };
  here: boolean; machine: string; runtime: RuntimeSaid | undefined;
}): SandboxWay {
  const { folder, agent, runtime } = at;
  if (folder?.kind === 'scratch') return { can: false, why: 'No folder in Scratch' };
  if (!folder || !agent) return { can: false };
  if (!folder.git) return { can: false, why: `No Git repository in ${folder.folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder.folder}` };
  const there = at.here ? '' : ` on ${at.machine}`;
  if (runtime && !runtime.runtime) return at.here ? { can: false, why: 'Docker is not installed', remedy: 'get-docker' } : { can: false, why: `No Docker${there}` };
  if (runtime?.running === false) return { can: false, why: `${runtimeName(runtime.runtime!)} is not running${there}` };
  if (runtime?.git != null) return { can: false, why: gitUnfit(runtime.git, at.here ? undefined : at.machine) };
  if (!SANDBOX_AGENTS.includes(agent.id)) return { can: false, why: `${agent.name} does not run in sandboxes` };
  return { can: true };
}
export const runtimeName = (runtime: string) => runtime === 'podman' ? 'Podman' : 'Docker';

/** Preselected sandbox image: last used remembered image, else debian:bookworm. */
export function preferredSandboxImage(
  project: Pick<Project, 'sandbox_images'> | undefined,
): string {
  const last = project?.sandbox_images?.[0]?.trim();
  if (last) return last;
  return DEFAULT_SANDBOX_IMAGE;
}

export interface SandboxImageOption {
  image: string;
  note: string;
  remembered: boolean;
}

/** Entries of the New session sandbox image menu: remembered images first (Last used, then Saved),
 *  then the four ready images skipping any already remembered. */
export function sandboxImageOptions(
  project: Pick<Project, 'sandbox_images'> | undefined,
): SandboxImageOption[] {
  const out: SandboxImageOption[] = [];
  const seen = new Set<string>();
  for (const raw of project?.sandbox_images ?? []) {
    const image = raw.trim();
    if (!image || seen.has(image)) continue;
    seen.add(image);
    out.push({ image, note: out.length === 0 ? 'Last used' : 'Saved', remembered: true });
  }
  for (const ready of READY_SANDBOX_IMAGES) {
    if (seen.has(ready.image)) continue;
    seen.add(ready.image);
    out.push({ image: ready.image, note: ready.label, remembered: false });
  }
  return out;
}

/** Move the used image to the front, evicting the oldest when full. */
export function rememberSandboxImage(
  remembered: readonly string[] | undefined,
  used: string,
): string[] {
  const image = used.trim();
  if (!image) return [...(remembered ?? [])];
  return [image, ...(remembered ?? []).filter(x => x !== image)].slice(0, MAX_SANDBOX_IMAGES);
}

/** Save history only after a successful start, on the project's owning machine. */
export function sandboxImageUpdate(project: Pick<Project, 'id' | 'sandbox_images'>, used: string) {
  const current = project.sandbox_images ?? [];
  const images = rememberSandboxImage(current, used);
  if (images.length === current.length && images.every((value, i) => value === current[i])) return;
  return { c: 'projects' as const, id: project.id, patch: { sandbox_images: images } };
}

export function sandboxNetworkLabel(network: SandboxNetwork | undefined): string {
  switch (network) {
    case 'none': return 'No network';
    case 'full': return 'Full network';
    case 'providers':
    default:
      return 'Model providers';
  }
}

/** What a sandbox can reach, in the words of the project's setting of that name. */
export const SANDBOX_REACH: readonly [SandboxNetwork, string][] = [['none', 'Nothing'], ['providers', 'Only model providers'], ['full', 'Any public address']];
export const sandboxReach = (network: SandboxNetwork | undefined) => SANDBOX_REACH.find(([id]) => id === (network ?? 'providers'))![1];

export function sandboxNetworkHint(network: SandboxNetwork | undefined): string {
  switch (network) {
    case 'none': return 'No network inside the sandbox container.';
    case 'full':
      return 'The sandbox proxy can reach public addresses on any port. A program in the sandbox could then send your sandbox sign-in anywhere.';
    case 'providers':
    default:
      return 'Only model providers’ hosts are reachable from the sandbox container.';
  }
}

/** Matches core/proto/src/sandbox.rs validation for container image references. */
export function validateSandboxImage(raw: string): { image: string } | { error: string } {
  const image = raw.trim();
  if (!image) return { error: 'Enter a container image name such as debian:bookworm.' };
  if (image.length > 256) return { error: 'The container image name is too long.' };
  if (image.startsWith('-') || image.startsWith('/') || image.startsWith(':')) {
    return { error: 'A container image name cannot start with a dash, slash or colon.' };
  }
  if (image.includes('..') || image.includes('//')) {
    return { error: 'Enter a valid container image name.' };
  }
  if (!/^[A-Za-z0-9._:/@-]+$/.test(image)) {
    return { error: 'Use an image name without spaces or shell characters.' };
  }
  if (image.endsWith('/') || image.endsWith(':') || image.endsWith('@')) {
    return { error: 'Enter a complete container image name.' };
  }
  return { image };
}

/** Synthetic environment option shown in New session for every local Git project. */
export function sandboxChoiceForProject(
  project: Pick<Project, 'sandbox_images' | 'sandbox_network'>,
  image?: string,
): Environment {
  return {
    id: SANDBOX_TARGET,
    name: 'Sandbox',
    hops: [{ kind: 'docker', container: 'sandbox', runtime: 'docker' }],
    state: 'online',
    offline: false,
    sandbox: true,
    sandbox_image: image?.trim() || preferredSandboxImage(project),
    sandbox_network: project.sandbox_network ?? 'providers',
  };
}

/** What a sandbox is shown by wherever none in particular is meant. */
export const ANY_SANDBOX = sandboxChoiceForProject({ sandbox_images: [], sandbox_network: 'providers' });

export class SandboxStore {
  sandboxes: SandboxSummary[] = [];
  loaded = false;
  onchange: () => void = () => {};

  setSandboxes(list: SandboxSummary[]) {
    this.sandboxes = list.slice();
    this.loaded = true;
    this.onchange();
  }

  upsert(item: SandboxSummary) {
    const idx = this.sandboxes.findIndex((s) => s.id === item.id);
    if (idx >= 0) this.sandboxes = [...this.sandboxes.slice(0, idx), item, ...this.sandboxes.slice(idx + 1)];
    else this.sandboxes = [...this.sandboxes, item];
    this.loaded = true;
    this.onchange();
  }

  remove(id: string) {
    const next = this.sandboxes.filter((s) => s.id !== id);
    if (next.length !== this.sandboxes.length) {
      this.sandboxes = next;
      this.onchange();
    }
  }

  byId(id: string): SandboxSummary | undefined {
    return this.sandboxes.find((s) => s.id === id);
  }

  forProject(projectId: string): SandboxSummary[] {
    return this.sandboxes.filter((s) => s.project_id === projectId);
  }

  awaitingSettle(projectId?: string): SandboxSummary[] {
    return this.sandboxes.filter(
      (s) => s.state === 'awaiting_settle' && (!projectId || s.project_id === projectId),
    );
  }
}

export const sandboxStore = new SandboxStore();

/** Filter sessions to only live supported sessions of `projectId` running on this computer:
 *  never the sandbox's own sessions, never sessions on another environment, never another project's. */
export function localSandboxReviewSessions(
  projectId: string,
  sessions: Iterable<GiveSessionSource & { sourceTarget?: TargetId; target?: unknown }>,
  terminals: ReadonlyMap<string, Pick<Terminal, 'state'> & { sourceTarget?: TargetId; target?: unknown }>,
  thoughts?: ReadonlyMap<string, Pick<Thought, 'text'>>,
  stopping?: ReadonlySet<string>,
  tabTargets?: ReadonlyMap<string, TargetId>,
): GiveSession[] {
  const localOnly = [...sessions].filter((s) => {
    if (targetOf(s, LOCAL_TARGET) !== LOCAL_TARGET) return false;
    if (tabTargets?.has(s.id) && tabTargets.get(s.id) !== LOCAL_TARGET) return false;
    if (s.terminal_id) {
      if (tabTargets?.has(s.terminal_id) && tabTargets.get(s.terminal_id) !== LOCAL_TARGET) return false;
      if (targetOf(terminals.get(s.terminal_id), LOCAL_TARGET) !== LOCAL_TARGET) return false;
    }
    return true;
  });
  return toGiveSessions(projectId, localOnly, terminals, thoughts, stopping);
}
