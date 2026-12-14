// Live host bridge bindings for SandboxStore (Package R6).
import { listen } from '@tauri-apps/api/event';
import type { Project } from '../../../core/proto/protocol.ts';
import { CallError, uuid7 } from '../client.ts';
import { agentName, call, records, redraw } from '../page.ts';
import { connectEnvironment } from './environments-live.ts';
import { envStore } from './environments.ts';
import {
  type SandboxDiffResponse,
  type SandboxSettleResponse,
  type SandboxSummary,
  type SandboxesChanged,
  sandboxDiffTab,
  sandboxStore,
} from './sandbox.ts';
import type { SessionPick } from './session-choice.ts';

let wired = false;

export function wireSandboxEvents() {
  if (wired) return;
  wired = true;
  sandboxStore.onchange = redraw;
  void listen<SandboxesChanged>('sandboxes_changed', ({ payload }) => {
    sandboxStore.setSandboxes(payload?.sandboxes ?? []);
  });
}

export async function loadSandboxes(): Promise<SandboxSummary[]> {
  try {
    const res = await call('host.sandbox_list', {});
    sandboxStore.setSandboxes(res?.sandboxes ?? []);
    return sandboxStore.sandboxes;
  } catch (e) {
    if (e instanceof CallError && e.code === 'unknown') {
      sandboxStore.setSandboxes([]);
      return [];
    }
    throw e;
  }
}

/** `shown` is called once the session's tab exists: before its agent is made ready, so the tab shows that stage. */
export async function startSandboxRequest(
  project: Project,
  agent: string,
  pick?: SessionPick,
  prompt?: string,
  shown?: (tabId: string) => void,
): Promise<{ target: string; tabId: string; attempt: string; sandbox: SandboxSummary; stopped?: boolean }> {
  return enterSandbox(project, agent, await openSandbox(project, agent), pick, prompt, shown);
}

/** A sandbox started for a project, not entered yet: `enterSandbox` takes this window there. */
export type OpenedSandbox = {
  env: { id: string };
  sandbox: SandboxSummary;
  /** The agent whose shared install is filled before the page connects, when one is. */
  preparing?: { name: string; refresh: boolean } | null;
};

/** Starts a sandbox for a project with the project's image and network (a copy of the project may carry another
 *  network for this one sandbox), and lists it; this window stays where it is. */
export async function openSandbox(project: Project, agent: string): Promise<OpenedSandbox> {
  const image = project.sandbox_image?.trim();
  if (!image) throw new Error(`Set a sandbox image for ${project.name} in Settings first.`);
  const network = project.sandbox_network ?? 'providers';
  const res = await call('host.sandbox_start', {
    project_id: project.id,
    project_name: project.name,
    repo: project.folder,
    image,
    network,
    agent,
  });
  const env = res.environment;
  const sandbox = res.sandbox;
  sandboxStore.upsert(sandbox);
  if (env && !envStore.environments.some((e) => e.id === env.id)) {
    envStore.setEnvironments([...envStore.environments, env]);
  }
  return { env, sandbox, preparing: res.preparing ?? null };
}

/** Takes this window to a started sandbox, where `agent` starts in the project. */
export async function enterSandbox(
  project: Project,
  agent: string,
  { env, sandbox, preparing }: OpenedSandbox,
  pick?: SessionPick,
  prompt?: string,
  shown?: (tabId: string) => void,
): Promise<{ target: string; tabId: string; attempt: string; sandbox: SandboxSummary; stopped?: boolean }> {
  const tabId = uuid7();
  const launch = {
    target: env.id,
    id: tabId,
    agent,
    source: records.activeTarget,
    project: project.id,
    pick, prompt,
  };
  sessionStorage.setItem('align52.environment.launch', JSON.stringify(launch));
  envStore.registerRemoteTab({
    target: env.id,
    id: tabId,
    project: project.id,
    agent,
    title: agent ? agentName(agent) : 'Terminal',
    connecting: true,
  });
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
    if (stopped) {
      // The person stopped it, and the stop ended the sandbox: nothing connects, nothing is said.
      sessionStorage.removeItem('align52.environment.launch');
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
    attempt = await connectEnvironment(env.id);
  } catch (error) {
    sessionStorage.removeItem('align52.environment.launch');
    await endSandbox(sandbox.id);
    throw error;
  }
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

export async function endSandbox(
  sandboxId: string,
  openDiff?: (projectId: string, tabId: string) => void,
): Promise<SandboxSummary | null> {
  // Remember this sandbox across a window reload if ending it switches the page back to this computer.
  try {
    sessionStorage.setItem(OPEN_DIFF_KEY, sandboxId);
  } catch {
    // Ignore restricted sessionStorage.
  }
  try {
    const res = await call('host.sandbox_end', { sandbox: sandboxId });
    try {
      sessionStorage.removeItem(OPEN_DIFF_KEY);
    } catch {
      // Ignore restricted sessionStorage.
    }
    const remaining = res?.sandbox ?? null;
    if (remaining) {
      sandboxStore.upsert(remaining);
      openDiff?.(remaining.project_id, sandboxDiffTab(remaining.id));
    } else {
      sandboxStore.remove(sandboxId);
    }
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
