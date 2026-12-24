// Live host bridge bindings for SandboxStore (Package R6).
import { listen } from '@tauri-apps/api/event';
import type { Project } from '../../../core/proto/protocol.ts';
import { CallError, LOCAL_TARGET, uuid7 } from '../client.ts';
import { connectionTarget, agentName, call, records, redraw } from '../page.ts';
import { connectEnvironment, onEnvironmentsUpdated } from './environments-live.ts';
import { envStore } from './environments.ts';
import { pageClient, pageLive } from './target-pages.ts';
import {
  SANDBOX_TARGET,
  type SandboxDiffResponse,
  type SandboxSettleResponse,
  type SandboxSummary,
  type SandboxesChanged,
  fetchBeforeStart,
  laterProgress,
  preferredSandboxImage,
  sandboxImageUpdate,
  sandboxDiffTab,
  sandboxFirstLine,
  sandboxStore,
} from './sandbox.ts';
import type { SessionPick } from './session-choice.ts';
import { noteSandboxSignIn, noteSignInBusy } from './sandbox-signin.ts';

export interface PendingSandboxLaunch {
  target: string;
  tabId: string;
  agent: string;
  source: string;
  project: string;
  pick?: SessionPick;
  prompt?: string;
  /** The sandbox as its start made it: what the New session menu needs to sign the agent in there when the agent says
   *  it is not signed in (sandbox-signin-menu.ts). */
  opened?: OpenedSandbox;
  /** The menu has just signed the agent in there: its word is not asked again. */
  signedIn?: boolean;
}

/** Sandboxes waiting for their background core snapshot so their agent can start inside `/work` without reloading. */
export const pendingSandboxLaunches = new Map<string, PendingSandboxLaunch>();

const connectingRunning = new Set<string>();
const syncedTitles = new Map<string, string>();
let onSandboxReady: ((target: string) => void) | null = null;
let onSandboxStopped: ((sandboxId: string, openDiff?: { project: string; tabId: string }) => void) | null = null;

export function setSandboxLifecycleHooks(hooks: {
  onReady: (target: string) => void;
  onStopped: (sandboxId: string, openDiff?: { project: string; tabId: string }) => void;
}) {
  onSandboxReady = hooks.onReady;
  onSandboxStopped = hooks.onStopped;
}

/** Reconnects running sandboxes (e.g. surviving an app restart) in the background so their sessions appear under their
 *  real project without switching the window target away from this computer. */
export function connectRunningSandboxes() {
  if (connectionTarget() !== LOCAL_TARGET) return;
  const liveIds = new Set(sandboxStore.sandboxes.filter((s) => s.state === 'running').map((s) => s.id));
  if (sandboxStore.loaded) envStore.pruneSandboxTabs(liveIds);
  for (const sb of sandboxStore.sandboxes) {
    envStore.sandboxTargets.add(sb.id);
    envStore.sandboxProjects.set(sb.id, sb.project_id);
    if (sb.state !== 'running') {
      connectingRunning.delete(sb.id);
      continue;
    }
    const env = envStore.environmentById(sb.id);
    if (!env || env.state !== 'offline' || envStore.rollouts.has(sb.id) || envStore.preparing.has(sb.id) || connectingRunning.has(sb.id)) {
      continue;
    }
    connectingRunning.add(sb.id);
    void connectEnvironment(sb.id, { background: true })
      .catch(() => {})
      .finally(() => connectingRunning.delete(sb.id));
  }
}

function liveTitleOf(sandboxId: string): string | undefined {
  const slice = records.forTarget(sandboxId);
  let latest: { id: string; title: string } | undefined;
  for (const s of slice.sessions.values()) {
    const thought = s.thought_id ? slice.thoughts.get(s.thought_id) : undefined;
    const title = sandboxFirstLine(s.name) ?? sandboxFirstLine(thought?.text);
    if (title && (!latest || s.id > latest.id)) latest = { id: s.id, title };
  }
  return latest?.title;
}

export function syncSandboxTitle(sandboxId: string, title: string | undefined) {
  const clean = sandboxFirstLine(title);
  if (!clean) return;
  const sb = sandboxStore.byId(sandboxId);
  if (!sb || sb.title === clean || syncedTitles.get(sandboxId) === clean) return;
  syncedTitles.set(sandboxId, clean);
  void call('host.sandbox_title', { sandbox: sandboxId, title: clean }).catch(() => {
    if (syncedTitles.get(sandboxId) === clean) syncedTitles.delete(sandboxId);
  });
}

let wired = false;

export function wireSandboxEvents() {
  if (wired) return;
  wired = true;
  sandboxStore.onchange = redraw;
  onEnvironmentsUpdated(() => connectRunningSandboxes());
  void listen<SandboxesChanged>('sandboxes_changed', ({ payload }) => {
    const prev = sandboxStore.sandboxes;
    const next = payload?.sandboxes ?? [];
    sandboxStore.setSandboxes(next);
    const runningNow = new Set(next.filter((s) => s.state === 'running').map((s) => s.id));
    for (const old of prev) {
      if (old.state === 'running' && !runningNow.has(old.id)) {
        pendingSandboxLaunches.delete(old.id);
        syncedTitles.delete(old.id);
        onSandboxStopped?.(old.id);
      }
    }
    connectRunningSandboxes();
  });
}

/** Refresh just the tab being opened. A late reply cannot restore an ended sandbox. */
export async function refreshRefusedHosts(id: string) {
  const { sandboxes } = await call('host.sandbox_list', { sandbox: id });
  const reply = sandboxes.find(s => s.id === id);
  const current = sandboxStore.byId(id);
  if (current?.state === 'running' && reply?.state === 'running') {
    sandboxStore.upsert({ ...current, refused_hosts: reply.refused_hosts });
  }
}

export async function loadSandboxes(): Promise<SandboxSummary[]> {
  try {
    const res = await call('host.sandbox_list', {});
    sandboxStore.setSandboxes(res?.sandboxes ?? []);
    connectRunningSandboxes();
    return sandboxStore.sandboxes;
  } catch (e) {
    if (e instanceof CallError && e.code === 'unknown') {
      sandboxStore.setSandboxes([]);
      return [];
    }
    throw e;
  }
}

/** `shown` is called once the session's tab exists: at once, so the tab shows the start's stages from the moment the
 *  sandbox is asked for, the download of the image its way out runs in first when that is missing. `stopped`: the person
 *  stopped a download or a fill, or closed the tab before the sandbox existed; nothing of the sandbox is left. */
export async function startSandboxRequest(
  project: Project,
  agent: string,
  pick?: SessionPick,
  prompt?: string,
  shown?: (tabId: string) => void,
  chosenImage?: string,
): Promise<{ target: string; tabId: string; attempt: string; sandbox: SandboxSummary | null; stopped?: boolean }> {
  const tabId = uuid7();
  const image = chosenImage?.trim() || preferredSandboxImage(project);
  const network = project.sandbox_network ?? 'providers';
  const stoppedHere = { target: '', tabId, attempt: '', sandbox: null, stopped: true };
  const initialTitle = sandboxFirstLine(prompt) || (agent ? agentName(agent) : 'Terminal');
  // Until the sandbox exists its tab waits under SANDBOX_TARGET, and the pane shows the stages from `envStore.opening`.
  envStore.opening.set(tabId, { image, network });
  envStore.registerRemoteTab({ target: SANDBOX_TARGET, id: tabId, project: project.id, agent,
    title: initialTitle, connecting: true });
  shown?.(tabId);
  const closed = () => !envStore.remoteTabById(tabId);
  const leave = () => {
    envStore.opening.delete(tabId);
    envStore.clearRemoteTab(SANDBOX_TARGET, tabId);
    redraw();
  };
  let opened: OpenedSandbox;
  try {
    const ticket = uuid7();
    const ask = (name: string, args: Record<string, unknown>) => call(name as 'host.sandbox_fetch', args as never);
    const fetched = await fetchBeforeStart(ask, network, ticket, {
      shown: (image) => {
        const now = envStore.opening.get(tabId);
        if (now) envStore.opening.set(tabId, { ...now, fetch: { image, ticket, done: false } });
        redraw();
      },
      progress: (progress) => {
        const now = envStore.opening.get(tabId);
        // A tab closed while it downloads stops the download, as its key would.
        if (closed() && now?.fetch && !now.fetch.stopping) return void stopFetch(tabId);
        if (!now?.fetch || now.fetch.done || !progress) return;
        envStore.opening.set(tabId, { ...now, fetch: { ...now.fetch, progress: laterProgress(now.fetch.progress, progress) } });
        redraw();
      },
      stopped: () => !!envStore.opening.get(tabId)?.fetch?.stopping,
    });
    if (fetched === 'stopped' || closed()) {
      leave();
      return stoppedHere;
    }
    const now = envStore.opening.get(tabId);
    if (now) envStore.opening.set(tabId, { ...now, fetch: now.fetch ? { ...now.fetch, done: true } : null });
    redraw();
    opened = await openSandbox(project, agent, image, sandboxFirstLine(prompt));
  } catch (e) {
    leave();
    throw e;
  }
  if (closed()) {
    // The person closed the tab while the sandbox started: it ends, and no session starts.
    leave();
    await endSandbox(opened.sandbox.id).catch(() => null);
    return stoppedHere;
  }
  if (network !== 'none') envStore.networkImages.set(opened.env.id, envStore.opening.get(tabId)?.fetch?.image ?? null);
  // The same tab goes on under the sandbox: `enterSandbox` puts it there before the waiting one goes.
  return enterSandbox(project, agent, opened, pick, prompt, shown, tabId);
}

/** The person pressed Stop download: the download ends, and the waiting start answers `stopped`. */
export async function stopFetch(tabId: string) {
  const now = envStore.opening.get(tabId);
  if (!now?.fetch || now.fetch.done || now.fetch.stopping) return;
  envStore.opening.set(tabId, { ...now, fetch: { ...now.fetch, stopping: true } });
  redraw();
  try {
    await call('host.sandbox_fetch_stop', { ticket: now.fetch.ticket });
  } catch (e) {
    const again = envStore.opening.get(tabId);
    if (again?.fetch) envStore.opening.set(tabId, { ...again, fetch: { ...again.fetch, stopping: false } });
    redraw();
    throw e;
  }
}

/** A sandbox started for a project, not entered yet: `enterSandbox` takes this window there. */
export type OpenedSandbox = {
  env: { id: string };
  sandbox: SandboxSummary;
  /** The agent whose shared install is filled before the page connects, when one is. */
  preparing?: { name: string; refresh: boolean } | null;
  /** Its start made the place its agent keeps its sign-in in (`signin_kept`), which holds nothing yet. */
  made?: boolean;
  /** Its start did without that place (`signin_busy`): the agent signs in for this sandbox alone. */
  alone?: boolean;
};

/** Starts a sandbox for a project with `chosenImage` (or its preselected image) and network (a copy of the project
 *  may carry another network for this one sandbox), records the image on the project once started, and lists it;
 *  this window stays where it is. */
export async function openSandbox(
  project: Project,
  agent: string,
  chosenImage?: string,
  title?: string,
  /** `quiet`: the New session menu signs the agent in first (sandbox-signin-menu.ts): the image is remembered once the
   *  session starts. */
  quiet = false,
): Promise<OpenedSandbox> {
  const image = chosenImage?.trim() || preferredSandboxImage(project);
  const network = project.sandbox_network ?? 'providers';
  const res = await call('host.sandbox_start', {
    project_id: project.id,
    project_name: project.name,
    repo: project.folder,
    image,
    network,
    agent,
    ...(title ? { title } : {}),
    // Made for the menu's sign-in: the host ends it if the window leaves before its session starts.
    ...(quiet ? { signin: true } : {}),
  });
  const env = res.environment;
  const sandbox = res.sandbox;
  sandboxStore.upsert(sandbox);
  envStore.sandboxTargets.add(sandbox.id);
  envStore.sandboxProjects.set(sandbox.id, project.id);
  if (env && !envStore.environments.some((e) => e.id === env.id)) {
    envStore.setEnvironments([...envStore.environments, env]);
  }
  const latest = records.forTarget(LOCAL_TARGET).projects.get(project.id) ?? project;
  const used = sandbox?.image?.trim() || image;
  if (!quiet) await rememberImage(latest, used);
  // Its start made the place its agent keeps its own sign-in in, which holds no sign-in yet: the New session menu
  // signs the agent in (sandbox-signin-menu.ts), so no line in the pane says so any more.
  if (res.signin_kept) noteSandboxSignIn(agent, false);
  if (env && !quiet) noteSignInBusy(env.id, res.signin_busy, res.signin_busy_why);
  return { env, sandbox, preparing: res.preparing ?? null, made: !!res.signin_kept, alone: !!res.signin_busy };
}

/** Puts the image a sandbox started with first among the project's remembered images. */
export async function rememberImage(project: Project, used: string) {
  const latest = records.forTarget(LOCAL_TARGET).projects.get(project.id) ?? project;
  const update = sandboxImageUpdate(latest, used);
  if (!update) return;
  const localClient = pageClient(LOCAL_TARGET);
  await (localClient ? localClient.call('put', update) : call('put', update)).catch(() => {});
}

/** Connects a started sandbox in the background while keeping this window on the real local project, then starts
 *  `agent` inside the sandbox's `/work` copy once its core snapshot arrives. */
export async function enterSandbox(
  project: Project,
  agent: string,
  opened: OpenedSandbox,
  pick?: SessionPick,
  prompt?: string,
  shown?: (tabId: string) => void,
  tabId = uuid7(),
  /** `signedIn`: the New session menu has just signed the agent in there (sandbox-signin-menu.ts). */
  signedIn = false,
): Promise<{ target: string; tabId: string; attempt: string; sandbox: SandboxSummary; stopped?: boolean }> {
  const { env, sandbox, preparing } = opened;
  const title = sandboxFirstLine(prompt) || sandboxFirstLine(sandbox.title) || (agent ? agentName(agent) : 'Terminal');
  const launch: PendingSandboxLaunch = {
    target: env.id,
    tabId,
    agent,
    source: connectionTarget(),
    project: project.id,
    pick,
    prompt,
    opened,
    signedIn,
  };
  pendingSandboxLaunches.set(env.id, launch);
  envStore.sandboxTargets.add(env.id);
  envStore.sandboxProjects.set(env.id, project.id);
  envStore.registerRemoteTab({
    target: env.id,
    id: tabId,
    project: project.id,
    agent,
    title,
    connecting: true,
  });
  // The tab that waited while the sandbox started is this one now.
  envStore.opening.delete(tabId);
  envStore.clearRemoteTab(SANDBOX_TARGET, tabId);
  // Restore tabTarget binding because clearRemoteTab deleted only SANDBOX_TARGET if it matched.
  envStore.tabTarget.set(tabId, env.id);
  if (preparing) {
    // The start stages show at once, with one more row while the agent's install is filled.
    const row = { name: preparing.name, refresh: preparing.refresh };
    envStore.preparing.set(env.id, { ...row, done: false });
    envStore.beginConnect(env.id, `prepare-${sandbox.id}`);
    shown?.(tabId);
    let said: string | null = null;
    let stopped = false;
    // How far the fill is, every second while it runs: its step, and the bytes so far; and how many other
    // sandboxes wait for it, which the stop's line names.
    const ask = setInterval(() => {
      void call('host.sandbox_prepare_progress', { sandbox: sandbox.id })
        .then((res) => {
          const now = envStore.preparing.get(env.id);
          const others = res?.others ?? 0;
          if (!now || now.done || (!res?.progress && others === (now.others ?? 0))) return;
          envStore.preparing.set(env.id, { ...now, progress: res?.progress ?? now.progress, others });
          redraw();
        })
        .catch(() => {});
    }, 1000);
    try {
      const res = await call('host.sandbox_prepare', { sandbox: sandbox.id });
      said = res?.said ?? null;
      stopped = !!res?.stopped || !!envStore.preparing.get(env.id)?.stopping;
    } catch (e) {
      // An app without the call has nothing to fill; the start goes on either way.
      if (!(e instanceof CallError && e.code === 'unknown')) said = e instanceof Error ? e.message : String(e);
    } finally {
      clearInterval(ask);
    }
    if (stopped || !envStore.remoteTabById(tabId)) {
      // The person stopped it, and the stop ended the sandbox: nothing connects, nothing is said.
      pendingSandboxLaunches.delete(env.id);
      envStore.preparing.delete(env.id);
      envStore.clearRemoteTab(env.id, tabId);
      redraw();
      return { target: env.id, tabId, attempt: '', sandbox, stopped: true };
    }
    envStore.preparing.set(env.id, { ...row, done: true, said });
    redraw();
  }
  let attempt: string;
  try {
    attempt = await connectEnvironment(env.id, { background: true });
  } catch (error) {
    pendingSandboxLaunches.delete(env.id);
    await endSandbox(sandbox.id);
    throw error;
  }
  if (pageLive(env.id)) onSandboxReady?.(env.id);
  return { target: env.id, tabId, attempt, sandbox };
}

/** The person pressed Stop at "Getting {agent} ready for sandboxes": the fill stops and the sandbox ends. The waiting
 *  `host.sandbox_prepare` then answers `stopped`, and `enterSandbox` closes the session's tab. */
export async function stopPreparing(target: string) {
  const row = envStore.preparing.get(target);
  if (!row || row.done || row.stopping) return;
  envStore.preparing.set(target, { ...row, stopping: true });
  redraw();
  try {
    await call('host.sandbox_prepare_stop', { sandbox: target });
  } catch (e) {
    const now = envStore.preparing.get(target);
    if (now) envStore.preparing.set(target, { ...now, stopping: false });
    redraw();
    throw e;
  }
}

const OPEN_DIFF_KEY = 'align52.sandbox.openDiff';

export function consumePendingSandboxDiff(): string | null {
  try {
    const id = sessionStorage.getItem(OPEN_DIFF_KEY);
    if (id) sessionStorage.removeItem(OPEN_DIFF_KEY);
    return id;
  } catch {
    return null;
  }
}

// A double click, a menu and the tab can all ask while teardown is still in flight.
type Ending = Promise<SandboxSummary | null>;
export const sandboxEndState = new Map<string, { ending?: Ending; error?: string }>();

export function endSandbox(sandboxId: string, openDiff?: (projectId: string, tabId: string) => void): Ending {
  const pending = sandboxEndState.get(sandboxId)?.ending;
  if (pending) return pending;
  const ending = finishSandbox(sandboxId, openDiff);
  sandboxEndState.set(sandboxId, { ending });
  redraw();
  void ending.then(() => {
    sandboxEndState.delete(sandboxId);
    redraw();
  }, e => {
    sandboxEndState.set(sandboxId, { error: e instanceof Error ? e.message : String(e) });
    redraw();
  });
  return ending;
}

async function finishSandbox(
  sandboxId: string,
  openDiff?: (projectId: string, tabId: string) => void,
): Promise<SandboxSummary | null> {
  const title = liveTitleOf(sandboxId);
  pendingSandboxLaunches.delete(sandboxId);
  // Remember this sandbox across a window reload only when the caller wants its diff tab opened afterwards.
  if (openDiff) {
    try {
      sessionStorage.setItem(OPEN_DIFF_KEY, sandboxId);
    } catch {
      // Ignore restricted sessionStorage.
    }
  }
  try {
    const res = await call('host.sandbox_end', { sandbox: sandboxId, ...(title ? { title } : {}) });
    try {
      sessionStorage.removeItem(OPEN_DIFF_KEY);
    } catch {
      // Ignore restricted sessionStorage.
    }
    const remaining = res?.sandbox ?? null;
    if (remaining) {
      sandboxStore.upsert(remaining);
      const tabId = sandboxDiffTab(remaining.id);
      if (onSandboxStopped) onSandboxStopped(sandboxId, openDiff ? { project: remaining.project_id, tabId } : undefined);
      else openDiff?.(remaining.project_id, tabId);
    } else {
      sandboxStore.remove(sandboxId);
      onSandboxStopped?.(sandboxId);
    }
    syncedTitles.delete(sandboxId);
    return remaining;
  } catch (e) {
    try {
      sessionStorage.removeItem(OPEN_DIFF_KEY);
    } catch {
      // Ignore restricted sessionStorage.
    }
    throw e;
  }
}

export async function readSandboxDiff(sandboxId: string, path?: string): Promise<SandboxDiffResponse> {
  return call('host.sandbox_diff', {
    sandbox: sandboxId,
    ...(path ? { path } : {}),
  });
}

export async function settleSandbox(sandboxId: string, keep: boolean): Promise<SandboxSettleResponse> {
  const res = await call('host.sandbox_settle', { sandbox: sandboxId, keep });
  if (res.sandbox) sandboxStore.upsert(res.sandbox);
  else sandboxStore.remove(sandboxId);
  return res;
}
