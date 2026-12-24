// The one client every page uses for the core (design §1, §12): the handshake's answer, typed
// calls, records kept from a snapshot and the ordered changes after it, and streams with
// credit. It knows only the Bridge, so it runs the same in a page and in a test.
import type {
  AgentHealth, Calls, Card, Change, Close, CloseWhy, Code, Collection, Control, Credit, Device, Dictation, Diff, FileRead, Glance, HostUpdateCalls, Layout, Listening, Mark, Opened,
  Look, Pref, Preview,
  Project, Question, SandboxNetwork, Session, SessionId, Set as RowSet, Shortcut, Terminal, Thought, TurnResult, Welcome,
} from '../../core/proto/protocol.ts';
import type { SandboxDiffResponse, SandboxFetchProgress, SandboxFillProgress, SandboxPreparing, SandboxSettleResponse, SandboxSummary } from './workspace/sandbox.ts';
import type { KeptSignIn } from './workspace/sandbox-signin.ts';
import { MAX_DATA, MAX_FRAME, VERSION } from '../../core/proto/protocol.ts';

/** What the host gives each page (design §12). */
export interface Bridge {
  readonly remote?: boolean;
  invalidFrame?(): void;
  readonly route?: { target: TargetId; generation: number };
  send(frame: string | Uint8Array): void;
  sendTo?(target: TargetId, generation: number, frame: string | Uint8Array): void;
  onTargetFrame?: (target: TargetId, generation: number, frame: string | Uint8Array) => void;
  openTarget?(target: TargetId, generation: number): Promise<void>;
  onDisconnect?: (target: TargetId, generation: number) => void;
  host(frame: string): void;
  onframe: (frame: string | Uint8Array) => void;
}

/** Keyboard focus and the place of a terminal prompt. */
export type Where = {
  front: boolean;
  target?: TargetId | null;
  place: 'pane' | 'line' | 'icon' | null;
  question: string | null;
  /** The workspace window in front (its label): the one that has or last had the keyboard. */
  window?: string;
};

/** The nil UUID reserved for this computer. */
export const LOCAL_TARGET = '00000000-0000-0000-0000-000000000000';
export type TargetId = string;
export type BoardMemberRef = { target: TargetId; project_id: string };
export type ProjectBoard = { project: string; owner: TargetId; epoch: number; members: (BoardMemberRef & { checkout: string })[] };
export type Runtime = 'docker' | 'podman';
export type Hop =
  | { kind: 'wsl'; distro: string }
  | { kind: 'ssh'; host: string }
  | { kind: 'docker'; container: string; runtime: Runtime }
  | { kind: 'kube'; context: string; namespace: string; pod: string; container?: string | null };

export interface EnvironmentMachine {
  build: string;
  os: string;
  arch: string;
  home?: string;
  data?: string;
  capabilities?: string[];
}

export type EnvironmentState = 'offline' | 'connecting' | 'online';

export interface Environment {
  removal?: 'removing' | 'unknown';
  generation?: number;
  providers?: Array<'speech_transcription'>;
  id: TargetId;
  name: string;
  hops: Hop[];
  state: EnvironmentState;
  offline: boolean;
  /** True when a WSL 2 distribution is stopped/asleep rather than unreachable. */
  asleep?: boolean;
  /** True for an ephemeral sandbox environment. */
  sandbox?: boolean;
  /** Real local project that this sandbox was started from, when `sandbox` is true. */
  sandbox_project_id?: string;
  sandbox_source?: string;
  sandbox_machine?: TargetId;
  /** Container image running this sandbox, when `sandbox` is true. */
  sandbox_image?: string;
  /** Outbound network policy enforced for this sandbox, when `sandbox` is true. */
  sandbox_network?: SandboxNetwork;
  machine?: EnvironmentMachine | null;
  /** The core that serves the environment while it is online: its build, which may be older than the one just
   *  installed there, and whether this app asked it to end once its sessions have ended (host/src/targets/life.rs). */
  core?: { build: string; retiring: boolean };
}

/** What removing Align52 from an environment takes away (`remove`), the worktrees with unfinished work that stay
 *  (`keep`) and what else stays (`left`); `applied` once it was done (core `remote.remove`). */
export interface EnvironmentRemoval {
  applied: boolean;
  terminals: number;
  terminal_set: string | null;
  remove: string[];
  keep: string[];
  left: string[];
  /** What Align52 wrote into the person's projects there, which stays: by folder, `guide`, `instructions`, `hooks`
   *  or `permissions`; `projects_unlisted` when a record of it could not be read. */
  projects: { folder: string; kinds: string[] }[];
  projects_unlisted: boolean;
}

/** A live session of an environment, as Settings › Environments lists it. */
export interface EnvironmentSession {
  id: string;
  terminal: string;
  agent: string;
  name?: string | null;
  state: string;
}

/** What this computer would run to set an agent up on an environment: the maker's installer from the table this
 *  build ships. `command` is what the person reads, `argv` what the terminal there runs, and `refusal` the line the
 *  installer gets when it asks for administrator rights. */
export interface AgentSetupOffer {
  agent: string;
  name: string;
  command: string;
  argv: string[];
  refusal: string;
}

export type DiscoverySource = 'ssh_config' | 'wsl' | 'container';

export interface DiscoveredEnvironment {
  name: string;
  hops: Hop[];
  source: DiscoverySource;
  /** Parent environment name when discovered inside a remote host; absent for this computer. */
  parent?: string | null;
  image?: string | null;
  address?: string | null;
  /** The private home this app gives a WSL 2 distribution (ALIGN52_WSL_HOME); absent for the account's own. */
  home?: string;
}

export interface RemoteFolderEntry {
  name: string;
  path: string;
}

export interface RemoteContainer {
  id: string;
  name: string;
  image: string;
}

export type RolloutPhase = 'auth' | 'probe' | 'push' | 'start' | 'ready' | 'failed';

export interface EnvironmentProgress {
  target: TargetId;
  attempt: string;
  generation: number;
  phase: RolloutPhase;
  sent?: number;
  total?: number;
  code?: string;
  os?: string;
  arch?: string;
}

export type PromptKind = 'password' | 'passphrase' | 'challenge' | 'host_key';

export interface EnvironmentPrompt {
  target: TargetId;
  attempt: string;
  generation: number;
  prompt: string;
  kind: PromptKind;
  label: string;
  algorithm?: string;
  fingerprint?: string;
}

export interface EnvironmentLost {
  target: TargetId;
  generation: number;
  code: string;
}

export interface EnvironmentBack {
  target: TargetId;
  generation: number;
}

/** Settings › Agents › Open pages from environments in my browser, and the environments it is off for
 *  (`host.environment_pages`, event `environment_pages_changed`). */
export interface EnvironmentPages {
  on: boolean;
  off: TargetId[];
}

export interface EnvironmentsChanged {
  environments: Environment[];
}

/** A record addressed by `(target, id)` so stage 2 can hold every environment side by side. */
export type RecordRef = { target: TargetId; id: string };
export type Scoped<T> = T & { sourceTarget?: TargetId } & ('target' extends keyof T ? object : { target?: TargetId });

export const recordKey = (target: TargetId, id: string): string => `${target}\0${id}`;
export const parseRecordKey = (key: string): RecordRef => {
  const at = key.indexOf('\0');
  return at < 0 ? { target: LOCAL_TARGET, id: key } : { target: key.slice(0, at), id: key.slice(at + 1) };
};
/** Target owning a view record; an absent target on a legacy local record means the nil UUID. */
export const targetOf = (row: { sourceTarget?: TargetId; target?: unknown } | undefined, fallback: TargetId = LOCAL_TARGET): TargetId =>
  row?.sourceTarget || (typeof row?.target === 'string' && row.target) || fallback;

/** The host's abilities this slice has. */
export type HostCalls = HostUpdateCalls & {
  /** The workspace window, in front, showing a session's or terminal's tab when `at` names one. */
  'host.show': { args: { surface: 'workspace'; at?: SessionId }; result: null };
  'host.pick': { args: { folder: true; at?: string }; result: string | null };
  /** Reads the clipboard's text, or with `text` writes it. */
  'host.clipboard': { args: { text?: string }; result: string | null };
  /** The workspace page has drawn: its window may show. */
  'host.ready': { args: Record<string, never>; result: null };
  /** The window minimised, maximised or put back, or closed: for the page's own caption buttons and menu (Windows);
   *  `quit` ends the app, which closing its window does not. `pop` takes a workspace out into a window of its own, of
   *  the size `w` by `h`, or with `window` opens the project's tab window of that id, at `x`, `y` on the screen when
   *  given; `front` brings either forward, at `at`, and with `focus` false leaves the keyboard where it is; `title`
   *  names this window; `out` says which workspaces are out (their projects) and which tab windows the host keeps
   *  (`<project>_<window>`); `under` names the workspace windows under a point of the screen, this one aside, the one
   *  most likely in front first;
   *  `menu` is a command only the main window carries out. */
  'host.window': {
    args:
      | { do: 'minimize' | 'maximize' | 'close' | 'quit' | 'out' }
      | { do: 'fit-session'; height: number }
      | { do: 'title'; text: string }
      | { do: 'menu'; id: string }
      | { do: 'under'; x: number; y: number }
      | { do: 'pop'; project: string; window?: string; w: number; h: number; x?: number; y?: number }
      | { do: 'front'; project: string; window?: string; at?: string; focus?: false };
    result: string[] | null;
  };
  /** Where Align52 shows itself (host presence rules), as the host decides it for both
   *  pages at once; the host says it again whenever it changes (the `ui` event `where`). With `shows`, the workspace
   *  says what its window shows: a workspace's visible terminals, or anything else. */
  'host.where': { args: { shows?: 'terminals' | 'elsewhere'; terminals?: string[] }; result: Where };
  /** Has the system open a web address, or a path inside a folder the person opened (a file of text in the default
   *  text editor; anything else, and with `reveal`, shown in Finder). The host refuses everything else. `probe`:
   *  nothing is opened, and the reply is what would be, or null. A path is taken from `cwd` unless it is whole. */
  'host.open': { args: { target: string; terminal?: string; cwd?: string; reveal?: boolean; probe?: boolean; environment?: TargetId }; result: string | null };
  /** Whether the Mac is in Low Power Mode; the host says when that changes (the `ui` event `power`). */
  'host.power': { args: Record<string, never>; result: boolean };
  /** A Mac: what each key prints in the keyboard layout in use, by its place (`KeyboardEvent.code`), lower case;
   *  for the keys named by what they print (keys.ts `watchLayout`). Windows' host has no such call: its web view
   *  says itself. */
  'host.layout': { args: Record<string, never>; result: Record<string, string> };
  /** The capture key. With `key`, a shortcut or null for the system's own: the host asks the system for it and only
   *  then stores the preference; refused, by the rule of a shortcut or because another app holds it, the error says
   *  so and the old key goes on working. The reply, and the reply to a call with no `key`, is the key registered
   *  now, or null when none is. */
  // `takes`: whether this copy takes global keys at all (a review build takes none, and names none).
  'host.capture_key': { args: { key?: Shortcut | null }; result: { key: Shortcut | null; takes?: boolean } };
  'host.answer_key': { args: { which?: 'question'; key?: Shortcut | null }; result: { question: Shortcut | null; takes?: boolean } };
  'host.talk_key': { args: { key?: Shortcut | null }; result: { key: Shortcut | null } };
  /** What a preview's frame is given (host/src/frames.rs): `base`, the address of this machine a file's whole path
   *  is added to for a frame to load it; and with `listens`, a local web address, whether anything answers there
   *  now. Refused, in a sentence, by a host that cannot hold a frame to this machine. */
  'host.frame': { args: { listens?: string; preview?: string }; result: { base: string; listens?: boolean; url?: string; posix?: boolean } };
  'host.login': { args: { on?: boolean; open?: boolean }; result: HostLogin };
  /** Stage-1 remote environment host calls. */
  'host.environment_place_sandbox': { args: { target: TargetId; start?: { project_id: string; owner_target?: TargetId; source?: string; image: string; agent?: string } };
    result: { runtime: Runtime | null; running?: boolean | null; sandbox?: TargetId; warning?: string | null; signin_kept?: string | null; signin_busy?: string | null; signin_busy_why?: string | null } };
  'host.environment_place_add': { args: { first: BoardMemberRef; target: TargetId; folder: string; create: boolean }; result: ProjectBoard };
  'host.environment_place_remove': { args: { project: string; target: TargetId; project_id?: string }; result: ProjectMembership };
  'host.environment_shared': { args: BoardMemberRef & { set?: Calls['settings.shared']['result'] }; result: Calls['settings.shared']['result'] };
  'host.environment_projects': { args: Record<string, never>; result: ProjectMembership };
  'host.environments_list': { args: Record<string, never>; result: { environments: Environment[] } };
  'host.environments_discover': { args: Record<string, never>; result: { discovered: DiscoveredEnvironment[] } };
  'host.environment_project_boards': { args: Record<string, never>; result: { projects: ProjectBoard[]; transfers?: { movement: { project: string; to: TargetId } }[] } };
  'host.environment_board_transfer': { args: { project: string; owner: TargetId }; result: ProjectBoard };
  'host.environment_board_pending': {
    args: BoardMemberRef & ({ discard?: string } | { project: string; epoch: number; discard_waiting: string[] });
    result: { request: string; conflict: string | null }[];
  };
  'host.environment_board_sessions': { args: BoardMemberRef; result: { target: TargetId; id: string; agent: string; name?: string; state: string }[] };
  'host.environment_add': { args: { name: string; hops: Hop[] }; result: { environment: Environment } };
  'host.environment_remove': { args: { target: TargetId }; result: Record<string, never> };
  'host.environment_commands': { args: { target: TargetId }; result: { commands: Record<string, string> } };
  /** An environment's live sessions, and a stop for one of them by its terminal; refused while it is offline. */
  'host.environment_sessions': { args: { target: TargetId }; result: { sessions: EnvironmentSession[] } };
  'host.environment_session_stop': { args: { target: TargetId; terminal: string }; result: Record<string, never> };
  /** What removing Align52 from an environment would take away and keep; then the removal, after which the
   *  environment leaves this computer's list (`forgotten`, or `why` not). */
  'host.environment_removal': { args: { target: TargetId }; result: EnvironmentRemoval };
  /** `unknown`: the connection ended, or the removal ran past half an hour, before the environment answered; it
   *  stays in the list and connects only when the person asks (`asked` below). */
  'host.environment_remove_align52': { args: { target: TargetId; terminal_set: string }; result: { removal: EnvironmentRemoval; forgotten: boolean; why: string | null; unknown?: undefined } | { unknown: true } };
  'host.environment_command_set': { args: { target: TargetId; agent: string; command: string }; result: { commands: Record<string, string> } };
  /** Whether this computer sets `agent` up on the environment, and with which command (its maker's installer). */
  'host.environment_agent_setup': { args: { target: TargetId; agent: string }; result: { setup: AgentSetupOffer | null } };
  /** `asked`: the person asked in Settings; only that reaches an environment whose removal has no known outcome. */
  'host.environment_connect': { args: { target: TargetId; background?: boolean; asked?: boolean }; result: { attempt: string } };
  'host.environment_cancel': { args: { target: TargetId; attempt: string }; result: Record<string, never> };
  'host.environment_key_use': { args: { target: TargetId; usage: 'speech_transcription' }; result: Record<string, never> };
  'host.environment_answer': { args: { target: TargetId; attempt: string; prompt: string; answer: string | null }; result: Record<string, never> };
  'host.environment_folders': { args: { target: TargetId; path?: string; cursor?: string }; result: { path: string; entries: RemoteFolderEntry[]; next?: string; warning?: string; can_create: boolean } };
  'host.environment_create_folder': { args: { target: TargetId; path: string; name: string }; result: { path: string } | { refusal: 'exists' | 'permission' | 'failed' } };
  'host.environment_containers': { args: { target: TargetId; runtime: Runtime }; result: { containers: RemoteContainer[] } };
  /** Pages programs on environments ask for (host/src/targets/pages.rs): the switch, the session in front of this
   *  window (none without a target), and the key of a page that waits. */
  'host.environment_pages': { args: Record<string, never>; result: EnvironmentPages };
  'host.environment_pages_set': { args: { on?: boolean; target?: TargetId; open?: boolean }; result: EnvironmentPages };
  'host.environment_front': { args: { target?: TargetId; terminal?: string }; result: null };
  /** The code page a sandbox's waiting sign-in printed, if the host finds it the sandbox agent's own; opened in the
   *  browser with `open` (host targets/answer.rs `code_page_of`). */
  'host.environment_signin_code': { args: { target: TargetId; address: string; open?: boolean }; result: { host: string | null } };
  'host.environment_page_open': { args: { ask: string }; result: { host: string | null; paste?: { port: number; taken: boolean; sandbox?: boolean; many?: boolean; elsewhere?: boolean; closing?: boolean } | null } };
  /** Package R6 ephemeral container sandbox host calls. */
  'host.sandbox_list': { args: { project_id?: string; sandbox?: TargetId }; result: { sandboxes: SandboxSummary[] } };
  'host.sandbox_start': {
    args: { project_id: string; project_name: string; repo: string; image: string; network?: SandboxNetwork; runtime?: Runtime; agent?: string; title?: string; signin?: boolean };
    /** `preparing`: the agent whose shared install is filled before the page connects (core/src/sandbox/agents.rs). */
    /** `signin_kept`: the name of the session's agent whose place for its own sign-in this start made
     *  (core/src/sandbox/signin.rs). */
    result: { environment: Environment; sandbox: SandboxSummary; preparing?: SandboxPreparing | null; signin_kept?: string | null; signin_busy?: string | null; signin_busy_why?: string | null };
  };
  /** The container runtime a sandbox would start on, or null when this computer has none (core sandbox/container.rs
   *  `runtime_said`), and whether it answers: an installed one may be stopped. */
  'host.sandbox_runtime': { args: Record<string, never>; result: { runtime: Runtime | null; running: boolean } };
  /** The New session menu's sign-in in a sandbox (sandbox-signin-menu.ts): one taken over from a refused start, one
   *  whose session now starts, and its Cancel, which ends the sandbox and the kept place its start made. The host ends
   *  one a window leaves unfinished (reloaded, closed, or the app quit) the same way. */
  'host.sandbox_signin_own': { args: { sandbox: TargetId; made: boolean }; result: Record<string, never> };
  'host.sandbox_signin_done': { args: { sandbox: TargetId }; result: Record<string, never> };
  'host.sandbox_signin_leave': { args: { sandbox: TargetId }; result: Record<string, never> };
  /** The places agents keep their own sign-in in for sandboxes, on `runtime` or on each there is: only that they exist,
   *  never what they hold. Null: no runtime asked answers, so nothing is known of them. */
  'host.sandbox_signins': { args: { runtime?: Runtime }; result: { kept: KeptSignIn[] | null } };
  /** Removes `agent`'s place on every runtime; a sandbox that is open keeps it, and the call says to end it first. */
  'host.sandbox_signin_remove': { args: { agent: string }; result: Record<string, never> };
  /** Fills or refreshes that install; `said` is the one sentence when it failed, and the start goes on. */
  /** `stopped`: the person stopped the fill (`host.sandbox_prepare_stop`), and the sandbox ended. */
  'host.sandbox_prepare': { args: { sandbox: TargetId }; result: { said: string | null; stopped?: boolean } };
  /** How far that fill is: its step and the bytes in the install so far; null before it runs. */
  'host.sandbox_prepare_progress': { args: { sandbox: TargetId }; result: { progress: SandboxFillProgress | null; others?: number } };
  /** Stops that fill and ends the sandbox; `discarded` when the half install was thrown away. */
  'host.sandbox_prepare_stop': { args: { sandbox: TargetId }; result: { sandbox: SandboxSummary | null; discarded: boolean } };
  /** Whether a start with `network` first waits for the image its way out runs (`image`, Align52's own); never for
   *  network none. Then the page shows that download as a stage before `host.sandbox_start`. */
  'host.sandbox_fetch_needed': { args: { network?: SandboxNetwork; runtime?: Runtime }; result: { needed: boolean; image: string } };
  /** Downloads that image under the page's `ticket`; `stopped` when the person stopped it. A failure is the sentence. */
  'host.sandbox_fetch': { args: { ticket: string; runtime?: Runtime }; result: { stopped: boolean } };
  /** How far that download is, when the runtime tells its parts; null otherwise. */
  'host.sandbox_fetch_progress': { args: { ticket: string }; result: { progress: SandboxFetchProgress | null } };
  'host.sandbox_fetch_stop': { args: { ticket: string }; result: Record<string, never> };
  'host.sandbox_title': { args: { sandbox: TargetId; title: string }; result: { sandbox: SandboxSummary | null } };
  'host.sandbox_end': { args: { sandbox: TargetId; title?: string }; result: { sandbox: SandboxSummary | null } };
  'host.sandbox_diff': { args: { sandbox: TargetId; path?: string }; result: SandboxDiffResponse };
  'host.sandbox_settle': { args: { sandbox: TargetId; keep: boolean }; result: SandboxSettleResponse };
};
/** Whether Align52 opens when the computer starts, as the system says (host/src/login.rs); or why this copy cannot. */
export type HostLogin = { state: 'off' | 'on' | 'approve' } | { state: 'unavailable'; why: 'review' | 'check' | 'unsigned' | 'uninstalled' | 'unsupported' };
export type { HostUpdate } from '../../core/proto/protocol.ts';
type AllCalls = { [K in keyof Calls]: { args: Calls[K]['args']; result: Calls[K]['result'] } } & HostCalls;
export type Name = keyof AllCalls;
export type Args<N extends Name> = AllCalls[N]['args'];
export type Result<N extends Name> = AllCalls[N]['result'];

export class CallError extends Error {
  readonly code: Code;
  readonly details?: string;
  constructor(code: Code, message: string, details?: string) {
    super(message);
    this.code = code;
    this.details = details;
  }

  // During an update the previous core can still put an OS cause in its message.
  static reply(name: Name, error: { code: Code; message: string; details?: string }) {
    if (!error.details && /\(os error \d+\)/.test(error.message)) return CallError.system(name, error.code, error.message);
    return new CallError(error.code, error.message, error.details);
  }

  static system(name: Name, code: Code, diagnosis: string) {
    const action = name === 'pages.edit' ? 'save the page' : name === 'pages.list' ? 'read the page index'
      : name === 'terminal.open' ? 'open the terminal' : `complete the ${name.replace(/[._]/g, ' ')}`;
    return new CallError(code, `Align52 could not ${action}. Try again.`, diagnosis);
  }

  // Workspace controls that render a refusal as text use its action sentence.
  override toString(): string { return this.message; }
}

/** Every collection a target slice can hold, each row by its id within that target. */
export interface TargetRecords {
  thoughts: Map<string, Scoped<Thought>>;
  projects: Map<string, Scoped<Project>>;
  sessions: Map<string, Scoped<Session>>;
  terminals: Map<string, Scoped<Terminal>>;
  questions: Map<string, Scoped<Question>>;
  results: Map<string, Scoped<TurnResult>>;
  layouts: Map<string, Scoped<Layout>>;
  prefs: Map<string, Scoped<Pref>>;
  devices: Map<string, Scoped<Device>>;
  previews: Map<string, Scoped<Preview>>;
  cards: Map<string, Scoped<Card>>;
  looks: Map<string, Scoped<Look>>;
  agents: Map<string, Scoped<AgentHealth>>;
  dictations: Map<string, Scoped<Dictation>>;
  glance: Glance | null;
  rev: number;
  generation: number;
}

export type ProjectMember = { target: TargetId; project_id: string; checkout: string; connection?: Pick<Environment, 'name' | 'hops'> };
export type ProjectMembership = {
  v: 1;
  projects: Array<{ project: string; owner: TargetId; owner_project_id: string; epoch: number; members: ProjectMember[] }>;
};

export type MapCollection = Exclude<keyof TargetRecords, 'glance' | 'rev' | 'generation'>;

const MAP_COLLECTIONS: readonly MapCollection[] = [
  'thoughts', 'projects', 'sessions', 'terminals', 'questions', 'results',
  'layouts', 'prefs', 'devices', 'previews', 'cards', 'looks', 'agents', 'dictations',
];

const REMOTE_ROWS = 1024;
const MAX_FILE = 16 << 20; // core/proto/src/args.rs

/** Check the whole change before replacing a target's last complete snapshot. */
function checkRemoteRows(slice: TargetRecords, sets: RowSet[], snapshot: boolean) {
  const changed = new Map<MapCollection, Set<string>>();
  for (const set of sets) {
    if (set.c === 'glance') continue;
    let ids = changed.get(set.c);
    if (!ids) {
      ids = new Set(snapshot ? [] : slice[set.c].keys());
      changed.set(set.c, ids);
    }
    const removed = new Set(set.del ?? []);
    for (const id of removed) ids.delete(id);
    for (const { id } of set.put ?? []) {
      if (!removed.has(id)) ids.add(id);
      if (ids.size > REMOTE_ROWS) throw new Error('The environment sent too many records.');
    }
  }
}

function createTargetRecords(): TargetRecords {
  return {
    thoughts: new Map(),
    projects: new Map(),
    sessions: new Map(),
    terminals: new Map(),
    questions: new Map(),
    results: new Map(),
    layouts: new Map(),
    prefs: new Map(),
    devices: new Map(),
    previews: new Map(),
    cards: new Map(),
    looks: new Map(),
    agents: new Map(),
    dictations: new Map(),
    glance: null,
    rev: 0,
    generation: 0,
  };
}

/** Every collection a page can hold, partitioned by target so `(target, id)` addresses every record
 *  independently. Unqualified reads belong to the transport that supplied the initial snapshot. */
export class Records {
  private readonly slices = new Map<TargetId, TargetRecords>([[LOCAL_TARGET, createTargetRecords()]]);
  private readonly origin: () => TargetId;
  constructor(origin: () => TargetId = () => LOCAL_TARGET) { this.origin = origin; }
  /** A snapshot or a mixed transaction invalidates the whole slice. */
  onchange: (target?: TargetId, collection?: Collection) => void = () => {};

  private readonly observers = new Set<(target?: TargetId) => void>();
  observe(fn: (target?: TargetId) => void) {
    this.observers.add(fn);
    return () => { this.observers.delete(fn); };
  }
  private changed(target?: TargetId, collection?: Collection) {
    this.onchange(target,collection);
    for (const fn of this.observers) fn(target);
  }

  forTarget(target: TargetId = this.origin()): TargetRecords {
    let slice = this.slices.get(target);
    if (!slice) {
      slice = createTargetRecords();
      this.slices.set(target, slice);
    }
    return slice;
  }

  publish(target: TargetId, slice: TargetRecords) {
    this.slices.set(target, slice);
    this.changed(target);
  }

  /** Known target IDs that currently hold a slice. */
  targets(): TargetId[] {
    return [...this.slices.keys()];
  }

  /** Look up any record by `(target, id)`. */
  getRecord<C extends MapCollection>(c: C, target: TargetId, id: string): TargetRecords[C] extends Map<string, infer V> ? V | undefined : never {
    const map = this.slices.get(target)?.[c];
    return map?.get(id) as TargetRecords[C] extends Map<string, infer V> ? V | undefined : never;
  }

  /** Enumerate every `(target, id, row)` entry across all targets for a collection. */
  allRecords<C extends MapCollection>(c: C): Array<{ target: TargetId; id: string; row: TargetRecords[C] extends Map<string, infer V> ? V : never }> {
    const out: Array<{ target: TargetId; id: string; row: TargetRecords[C] extends Map<string, infer V> ? V : never }> = [];
    for (const [target, slice] of this.slices) {
      for (const [id, row] of slice[c]) {
        out.push({ target, id, row: row as TargetRecords[C] extends Map<string, infer V> ? V : never });
      }
    }
    return out;
  }

  /** Removes a forgotten remote target's cached records without touching any other target. */
  dropTarget(target: TargetId): void {
    if (target === LOCAL_TARGET) return;
    if (!this.slices.delete(target)) return;
    this.changed();
  }

  get thoughts(): Map<string, Scoped<Thought>> { return this.forTarget().thoughts; }
  get projects(): Map<string, Scoped<Project>> { return this.forTarget().projects; }
  get sessions(): Map<string, Scoped<Session>> { return this.forTarget().sessions; }
  get terminals(): Map<string, Scoped<Terminal>> { return this.forTarget().terminals; }
  get questions(): Map<string, Scoped<Question>> { return this.forTarget().questions; }
  get results(): Map<string, Scoped<TurnResult>> { return this.forTarget().results; }
  get layouts(): Map<string, Scoped<Layout>> { return this.forTarget().layouts; }
  get prefs(): Map<string, Scoped<Pref>> { return this.forTarget().prefs; }
  get devices(): Map<string, Scoped<Device>> { return this.forTarget().devices; }
  /** What is shown beside a terminal (design §9, "Previews"). */
  get previews(): Map<string, Scoped<Preview>> { return this.forTarget().previews; }
  /** What Align52 knows of the person's projects (docs/projects-design.md): one row per folder, and where it looks. */
  get cards(): Map<string, Scoped<Card>> { return this.forTarget().cards; }
  get looks(): Map<string, Scoped<Look>> { return this.forTarget().looks; }
  /** In the order the core lists its agents. */
  get agents(): Map<string, Scoped<AgentHealth>> { return this.forTarget().agents; }
  /** Speech under way or failed; none is kept across a restart of the core. */
  get dictations(): Map<string, Scoped<Dictation>> { return this.forTarget().dictations; }
  get glance(): Glance | null { return this.forTarget().glance; }
  set glance(v: Glance | null) { this.forTarget().glance = v; }
  get rev(): number { return this.forTarget().rev; }
  set rev(v: number) { this.forTarget().rev = v; }

  /** Apply a transaction scoped to `(target, generation)`. Late generations are discarded, snapshots replace only
   *  `target`'s collections atomically, and every stored row is stamped with its authenticated source `target`. */
  applyFor(target: TargetId, generation: number, change: Change, sets: RowSet[], preserveRowTarget = false): boolean {
    const slice = this.forTarget(target);
    if (generation < slice.generation) return false;
    if (generation > slice.generation && !change.snap) return false;
    if (generation === slice.generation && !change.snap && change.rev <= slice.rev) return false;
    if (!preserveRowTarget && target !== LOCAL_TARGET) checkRemoteRows(slice, sets, !!change.snap);
    slice.generation = generation;
    if (change.snap) {
      for (const name of MAP_COLLECTIONS) slice[name].clear();
      slice.glance = null;
    }
    const only = !change.snap && sets.length && sets.every(set => set.c === sets[0]!.c) ? sets[0]!.c : undefined;
    let changed = false, labelsChanged = false;
    for (const set of sets) {
      // Detection can repeat the entire inventory to publish a change to
      // one command. Keep the other rows and unchanged model lists stable.
      if (set.c === 'agents') {
        for (const agent of set.put ?? []) {
          const source = preserveRowTarget && 'target' in agent && typeof agent.target === 'string' ? agent.target : target;
          const previous = slice.agents.get(agent.id);
          const next = {...agent, target:source, sourceTarget:source};
          if (previous && JSON.stringify(previous) === JSON.stringify(next)) continue;
          if (previous?.choices && JSON.stringify(previous.choices) === JSON.stringify(next.choices)) next.choices = previous.choices;
          if (previous && (previous.name !== next.name || previous.events !== next.events)) labelsChanged = true;
          slice.agents.set(agent.id,next);
          changed = true;
        }
        for (const id of set.del ?? []) if (slice.agents.delete(id)) changed = labelsChanged = true;
        continue;
      }
      if (set.c === 'glance') {
        slice.glance = set.put.at(-1) ?? slice.glance;
        continue;
      }
      // Preview.target is a path or URL. Dictation.target describes the
      // microphone destination. Both are protocol data, including locally.
      const payloadTarget = set.c === 'previews' || set.c === 'dictations';
      const map = slice[set.c] as Map<string, { id: string; target?: unknown; sourceTarget?: TargetId }>;
      for (const row of (set.put ?? []) as Array<{ id: string; target?: TargetId }>) {
        const source = preserveRowTarget && !payloadTarget && row.target ? row.target : target;
        map.set(row.id, payloadTarget ? { ...row, sourceTarget: source } : { ...row, target: source, sourceTarget: source });
      }
      for (const id of set.del ?? []) map.delete(id);
    }
    slice.rev = change.rev;
    if (changed || only !== 'agents') this.changed(target, labelsChanged ? undefined : only);
    return true;
  }

  apply(change: Change, sets: RowSet[]): void {
    const slice = this.forTarget(this.origin());
    this.applyFor(this.origin(), slice.generation, change, sets, true);
  }
}

/** A byte stream the core opened as the reply to a call. */
export class Stream {
  ondata: (bytes: Uint8Array) => void = () => {};
  onmark: (mark: Mark) => void = () => {};
  onclose: (why: CloseWhy | null) => void = () => {};
  closed = false;
  private queue: Uint8Array[] = [];
  private owed = 0;
  private readonly client: Client;
  readonly s: number;
  /** Bytes this page may still send. */
  credit: number;
  private readonly window: number;
  /** Where in the source the stream starts (a terminal's output offset). */
  readonly from: number | null;

  constructor(client: Client, s: number, credit: number, window: number, from: number | null) {
    this.client = client;
    this.s = s;
    this.credit = credit;
    this.window = window;
    this.from = from;
  }

  /** Sends what the core's credit allows now and the rest as more is granted. */
  write(bytes: Uint8Array): void {
    if (this.closed) return;
    this.queue.push(bytes);
    this.flush();
  }

  /** The page has dealt with `n` bytes: the core may send them again, in batches of half the window. */
  consumed(n: number): void {
    this.owed += n;
    if (this.closed || this.owed < this.window / 2) return;
    this.client.control({ t: 'credit', s: this.s, n: this.owed });
    this.owed = 0;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.client.control({ t: 'close', s: this.s });
  }

  /** @internal */
  flush(): void {
    while (this.queue.length && this.credit > 0) {
      const head = this.queue[0]!;
      const n = Math.min(head.length, this.credit, MAX_DATA);
      const frame = new Uint8Array(4 + n);
      new DataView(frame.buffer).setUint32(0, this.s, true);
      frame.set(head.subarray(0, n), 4);
      this.client.bridge.send(frame);
      this.credit -= n;
      if (n === head.length) this.queue.shift();
      else this.queue[0] = head.subarray(n);
    }
  }
}

/** What a page asks of the host before the core has answered: the host answers these itself, and the window needs
 *  them at once (shown once the page has drawn, and its own buttons and menu; and whether it is in front, for what
 *  moves only then). Every other call waits for the welcome. */
const UNWAITED: ReadonlySet<Name> = new Set<Name>([
  'host.ready', 'host.window', 'host.where',
  'host.environments_list', 'host.environments_discover', 'host.environment_add', 'host.environment_remove',
  'host.environment_commands', 'host.environment_command_set', 'host.environment_connect', 'host.environment_cancel', 'host.environment_answer',
  'host.environment_folders', 'host.environment_create_folder', 'host.environment_containers', 'host.environment_project_boards',
  'host.environment_board_transfer', 'host.environment_board_sessions',
  'host.environment_sessions', 'host.environment_session_stop', 'host.environment_removal', 'host.environment_remove_align52',
]);

export class Client {
  /** The core's answer to the host's hello on this connection. */
  readonly welcome: Promise<Welcome>;
  incompatible = false;
  private greeted?: { ok: (w: Welcome) => void; no: (e: Error) => void };
  private next = 0;
  private readonly waiting = new Map<number, { name: Name; ok: (v: unknown) => void; no: (e: CallError) => void }>();
  private readonly streams = new Map<number, Stream>();
  /** Frames of a transaction marked `more`, applied whole with its last. */
  private partial: RowSet[] = [];
  private partialBytes = 0;
  private invalid = false;
  private records: Records | null = null;
  /** The calls the core answers, as its welcome lists them. A core of an earlier build lists fewer: the one an update
   *  keeps using while its terminals run on (host core.rs). */
  private calls: ReadonlySet<string> = new Set();

  readonly bridge: Bridge;

  private ended = false;
  private receivedSnapshot = false;
  private readonly secondary: boolean;
  constructor(bridge: Bridge, secondary = false) {
    this.secondary = secondary;
    this.bridge = bridge;
    this.welcome = new Promise((ok, no) => (this.greeted = { ok, no }));
    bridge.onframe = (frame) => this.receive(frame);
  }

  call<N extends Name>(name: N, args: Args<N>): Promise<Result<N>> {
    return this.request(name, args, (v) => v as Result<N>);
  }

  /** Whether the core answers `name`, as its welcome said; nothing before the welcome. What only a newer core does is
   *  not offered while an earlier one is in use: no control for it, and nothing asked of it. */
  offers(name: Name): boolean {
    return this.calls.has(name);
  }

  /** Subscribes `records` to `collections`: the snapshot, then every change in order. */
  sub(collections: Collection[], records: Records): Promise<number> {
    this.records = records;
    return this.call('sub', { collections }).then(r => {
      if (this.secondary && !this.receivedSnapshot) throw Error('The environment sent no complete snapshot.');
      return r.rev;
    });
  }

  /** Publish the fully subscribed slice, then deliver future changes to the same store. */
  publishTo(target: TargetId, records: Records) {
    if (!this.records || this.ended) return;
    const slice = this.records.forTarget(target);
    this.records = records;
    records.publish(target, slice);
  }

  /** Makes a call that opens a stream, granting the core `credit` bytes, kept topped up by
   *  `consumed`. The handlers are in place when the reply arrives: bytes can follow it at once. */
  open(
    name: 'terminal.open' | 'fixture.stream',
    args: Args<'terminal.open'> | Args<'fixture.stream'>,
    on: Partial<Pick<Stream, 'ondata' | 'onmark' | 'onclose'>>,
  ): Promise<Stream> {
    return this.request(name, args, (v) => this.stream(v as Opened, args.credit, on));
  }

  /** `thought.changes`: the files in the reply, and the diff on the stream it opens. */
  changes(args: Args<'thought.changes'>, on: Partial<Pick<Stream, 'ondata' | 'onclose'>>): Promise<{ diff: Diff; stream: Stream }> {
    return this.request('thought.changes', args, (v) => ({ diff: v as Diff, stream: this.stream((v as Diff).stream, args.credit, on) }));
  }

  /** `file.read`: what the file is in the reply, and its bytes on the stream the reply opens, where it opens one
   *  (none for a file that still has the stamp `unless` names, and for one of a kind nothing shows). */
  read(args: Args<'file.read'>, on: Partial<Pick<Stream, 'ondata' | 'onclose'>>): Promise<{ file: FileRead; stream: Stream | null }> {
    return this.request('file.read', args, (v) => {
      const file = v as FileRead;
      if (!file.stream) return { file, stream: null };
      const stream = this.stream(file.stream, args.credit, on);
      if (this.bridge.remote) {
        let received = 0;
        stream.ondata = (bytes) => {
          received += bytes.length;
          if (received > MAX_FILE) {
            stream.close();
            this.closeStream({ s: stream.s, why: 'overflow' });
          } else if (bytes.length) on.ondata?.call(stream, bytes);
        };
      }
      return { file, stream };
    });
  }

  /** `dictation.start`: the stream the recording goes on, within the credit the core gives it, when the core
   *  transcribes; and the longest a recording lasts. */
  dictate(args: Args<'dictation.start'>, on: Partial<Pick<Stream, 'onclose'>>): Promise<{ stream: Stream | null; seconds: number }> {
    return this.request('dictation.start', args, (v) => {
      const l = v as Listening;
      return { seconds: l.seconds, stream: l.stream ? this.stream(l.stream, 0, on) : null };
    });
  }

  private stream(opened: Opened, window: number, on: Partial<Pick<Stream, 'ondata' | 'onmark' | 'onclose'>>) {
    const stream = Object.assign(new Stream(this, opened.s, opened.credit, window, opened.from ?? null), on);
    this.streams.set(opened.s, stream);
    return stream;
  }

  /** A call whose reply `map` turns into its result as it arrives, before any later frame. */
  private async request<T>(name: Name, args: unknown, map: (ok: unknown) => T): Promise<T> {
    if (this.ended && !name.startsWith('host.')) throw new Error('The environment page is disconnected.');
    if (!UNWAITED.has(name) && !name.startsWith('host.environment') && !name.startsWith('host.sandbox_')) {
      const welcome = await this.welcome;
      // Core design §3 freezes these two calls even when no protocol version is shared.
      if (welcome.v === 0 && !name.startsWith('host.') && name !== 'core.status' && name !== 'core.retire')
        throw new Error('The workspace is waiting for the core update.');
    }
    if (this.ended && !name.startsWith('host.')) throw new Error('The environment page is disconnected.');
    const id = (this.next = (this.next + 1) >>> 0);
    const frame = JSON.stringify({ t: 'call', id, name, args });
    const reply = new Promise<T>((ok, no) => this.waiting.set(id, { name, ok: (v: unknown) => ok(map(v)), no }));
    if (name.startsWith('host.')) this.bridge.host(frame);
    else this.bridge.send(frame);
    return reply;
  }

  /** @internal */
  control(frame: Control): void {
    this.bridge.send(JSON.stringify(frame));
  }

  private receive(frame: string | Uint8Array): void {
    if (this.invalid) return;
    if (this.ended && (typeof frame !== 'string' || JSON.parse(frame).t !== 'reply')) return;
    if (typeof frame !== 'string') {
      const s = new DataView(frame.buffer, frame.byteOffset, 4).getUint32(0, true);
      const stream = this.streams.get(s);
      if (stream && (!this.bridge.remote || !stream.closed)) stream.ondata(frame.subarray(4));
      return;
    }
    const c = JSON.parse(frame) as Control;
    switch (c.t) {
      case 'welcome':
        this.calls = new Set(c.calls);
        this.incompatible = c.v === 0;
        if (this.incompatible || c.v === VERSION) this.greeted?.ok(c);
        else this.greeted?.no(new Error(`the core speaks version ${c.v}, this page ${VERSION}`));
        return;
      case 'refuse':
        this.greeted?.no(new Error(`the core refused this device: ${c.why}`));
        return;
      case 'reply': {
        const waiter = this.waiting.get(c.id);
        this.waiting.delete(c.id);
        if ('err' in c) waiter?.no(CallError.reply(waiter.name, c.err));
        else if (waiter?.name === 'pages.edit' && c.ok && typeof c.ok === 'object' && 'state' in c.ok && c.ok.state === 'queued') {
          waiter.no(new CallError('gone', 'Your board edit is queued.'));
        } else waiter?.ok(c.ok);
        return;
      }
      case 'change':
        if (this.bridge.remote) {
          this.partialBytes += new TextEncoder().encode(frame).length + 5;
          if (this.partialBytes > 4 * MAX_FRAME) {
            this.partial = [];
            this.invalid = true;
            this.bridge.invalidFrame?.();
            return;
          }
        }
        for (const set of c.sets) this.partial.push(set);
        if (c.more) return;
        if (c.snap) this.receivedSnapshot = true;
        if (this.records && this.bridge.route) {
          const { target, generation } = this.bridge.route;
          this.records.applyFor(target, generation, c, this.partial);
        } else this.records?.apply(c, this.partial);
        this.partial = [];
        this.partialBytes = 0;
        return;
      case 'credit':
        return this.credit(c);
      case 'mark':
        this.streams.get(c.s)?.onmark(c);
        return;
      case 'close':
        return this.closeStream(c);
      case 'call':
        // Pages offer no abilities.
        this.control({ t: 'reply', id: c.id, err: { code: 'unknown', message: `this page has no ${c.name}` } });
        return;
    }
  }

  disconnect(): void {
    this.ended = true;
    const error = new CallError('gone', 'The environment page is disconnected.');
    this.greeted?.no(error);
    for (const [id, waiter] of this.waiting) {
      if (waiter.name.startsWith('host.')) continue;
      this.waiting.delete(id);
      waiter.no(error);
    }
    this.partial = [];
    for (const stream of this.streams.values()) {
      stream.closed = true;
      stream.onclose('gone');
    }
    this.streams.clear();
  }

  private credit(c: Credit): void {
    const stream = this.streams.get(c.s);
    if (!stream) return;
    stream.credit += c.n;
    stream.flush();
  }

  private closeStream(c: Close): void {
    const stream = this.streams.get(c.s);
    this.streams.delete(c.s);
    if (!stream) return;
    stream.closed = true;
    stream.onclose(c.why ?? null);
  }
}

/** A UUID v7, as the core expects for every id a client mints. */
export function uuid7(): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  const ms = Date.now();
  for (let i = 0; i < 6; i++) b[i] = Math.floor(ms / 2 ** (8 * (5 - i))) & 0xff;
  b[6] = 0x70 | (b[6]! & 0x0f);
  b[8] = 0x80 | (b[8]! & 0x3f);
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** One authenticated socket owns its call table, split transactions and streams until it ends. */
export class TargetLinks {
  private links = new Map<TargetId, { generation: number; client: Client }>();
  private retired = new Map<TargetId, number>();
  readonly bridge: Bridge;

  constructor(bridge: Bridge) {
    this.bridge = bridge;
    bridge.onTargetFrame = (target, generation, frame) => {
      const link = this.links.get(target);
      if (link?.generation === generation) link.client.bridge.onframe(frame);
    };
  }

  get(target: TargetId) { return this.links.get(target)?.client; }

  attach(target: TargetId, generation: number): Client | undefined {
    const current = this.links.get(target);
    if (current?.generation === generation) return current.client;
    if (generation <= (this.retired.get(target) ?? -1) || current && generation < current.generation) return;
    if (current) this.lost(target, current.generation);
    const bridge: Bridge = {
      route: { target, generation },
      remote: target !== LOCAL_TARGET,
      invalidFrame: () => this.bridge.invalidFrame?.(),
      send: frame => this.bridge.sendTo!(target, generation, frame),
      host: () => { throw Error('Host actions belong to the primary page.'); },
      onframe: () => {},
    };
    const client = new Client(bridge, true);
    this.links.set(target, { generation, client });
    return client;
  }

  lost(target: TargetId, generation: number) {
    this.retired.set(target, Math.max(this.retired.get(target) ?? -1, generation));
    const current = this.links.get(target);
    if (current && current.generation <= generation) {
      this.links.delete(target);
      current.client.disconnect();
    }
  }
}
