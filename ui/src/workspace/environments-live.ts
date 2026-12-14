// Live Tauri bridge binding for EnvironmentStore.
// Handles host.environment* calls and native environment_* events; never logs or retains secrets.
import { listen } from '@tauri-apps/api/event';
import {
  CallError,
  LOCAL_TARGET,
  type DiscoveredEnvironment,
  type Environment,
  type EnvironmentBack,
  type EnvironmentLost,
  type EnvironmentProgress,
  type EnvironmentPrompt,
  type EnvironmentsChanged,
  type Hop,
  type RemoteFolderEntry,
  type TargetId,
  recordKey,
  targetOf,
} from '../client.ts';
import { call, records, redraw } from '../page.ts';
import type { State } from '../ui.tsx';
import { envStore, hopsSignature } from './environments.ts';

import { subscribe, subscribeSaved, forgetPage, lostPage } from './target-pages.ts';
let wired = false;
let cueSnapshotter: (() => Array<{ target: TargetId; id: string; cue: { s: State; words: string } }>) | null = null;

export function setCueSnapshotter(fn: () => Array<{ target: TargetId; id: string; cue: { s: State; words: string } }>) {
  cueSnapshotter = fn;
}

export function wireEnvironmentEvents() {
  if (wired) return;
  wired = true;
  envStore.onchange = redraw;

  void listen<EnvironmentsChanged>('environments_changed', ({ payload }) => {
    for (const e of envStore.environments) if (!payload.environments.some(next => next.id === e.id)) forgetPage(e.id);
    envStore.onEnvironmentsChanged(payload);
    subscribeSaved();
  });
  void listen<EnvironmentProgress>('environment_progress', ({ payload }) => {
    envStore.onProgress(payload);
  });
  void listen<EnvironmentPrompt>('environment_prompt', ({ payload }) => {
    envStore.onPrompt(payload);
  });
  void listen<EnvironmentLost>('environment_lost', ({ payload }) => {
    if (envStore.onLost(payload, cueSnapshotter ?? undefined)) lostPage(payload.target, payload.generation);
  });
  void listen<EnvironmentBack>('environment_back', ({ payload }) => {
    const env = envStore.environmentById(payload.target);
    if (env) env.generation = payload.generation;
    subscribe(payload);
  });
}

export async function loadEnvironments(): Promise<Environment[]> {
  try {
    const res = await call('host.environments_list', {});
    const list = res?.environments ?? [];
    envStore.setEnvironments(list);
    subscribeSaved();
    return envStore.environments;
  } catch (e) {
    // Hosts without remote target support yet behave as local-only.
    if (e instanceof CallError && e.code === 'unknown') {
      envStore.setEnvironments([]);
      return [];
    }
    envStore.loadError = e instanceof Error ? e.message : String(e);
    envStore.loaded = true;
    redraw();
    throw e;
  }
}

export async function discoverEnvironments(): Promise<DiscoveredEnvironment[]> {
  const savedSigs = new Set(envStore.environments.map((e) => hopsSignature(e.hops)));
  const seenSigs = new Set<string>(savedSigs);
  const found: DiscoveredEnvironment[] = [];

  const addUnique = (item: DiscoveredEnvironment) => {
    const sig = hopsSignature(item.hops);
    if (seenSigs.has(sig)) return;
    seenSigs.add(sig);
    found.push(item);
  };

  let discoverFailed: unknown = null;
  try {
    const res = await call('host.environments_discover', {});
    for (const item of res?.discovered ?? []) addUnique(item);
  } catch (e) {
    if (!(e instanceof CallError && e.code === 'unknown')) discoverFailed = e;
  }

  // Also enumerate running containers via the contract's host.environment_containers on this computer
  // and connected non-container environments, deduplicated against any containers already discovered.
  const containerHosts: Array<{ target: TargetId; parent?: string; prefix: Hop[] }> = [
    ...envStore.environments
      .filter((e) => e.state === 'online' && !e.offline && e.hops.every((h) => h.kind !== 'docker' && h.kind !== 'kube'))
      .map((e) => ({ target: e.id, parent: e.name, prefix: e.hops })),
  ];

  await Promise.all(containerHosts.map(async (host) => {
    for (const runtime of ['docker', 'podman'] as const) {
      try {
        const res = await call('host.environment_containers', { target: host.target, runtime });
        for (const c of res?.containers ?? []) {
          const name = c.name || c.id;
          addUnique({
            name,
            hops: [...host.prefix, { kind: 'docker', container: name, runtime }],
            source: 'container',
            parent: host.parent ?? null,
            image: c.image,
          });
        }
      } catch {
        // Runtime unavailable on that host is ordinary; skip quietly.
      }
    }
  }));

  if (discoverFailed && !found.length) throw discoverFailed;
  return found;
}

export async function addEnvironment(name: string, hops: Hop[]): Promise<Environment> {
  const res = await call('host.environment_add', { name, hops });
  const env = res.environment;
  if (env && !envStore.environments.some((e) => e.id === env.id)) {
    envStore.setEnvironments([...envStore.environments, env]);
  }
  return env;
}

export async function removeEnvironment(target: TargetId): Promise<void> {
  await call('host.environment_remove', { target });
  records.dropTarget(target);
  envStore.setEnvironments(envStore.environments.filter((e) => e.id !== target));
}

export async function connectEnvironment(target: TargetId, asked = false): Promise<string> {
  const res = await call('host.environment_connect', asked ? { target, asked } : { target });
  const attempt = res.attempt;
  envStore.beginConnect(target, attempt);
  return attempt;
}

export async function cancelEnvironment(target: TargetId, attempt: string): Promise<void> {
  await call('host.environment_cancel', { target, attempt });
  envStore.prompts.delete(target);
  const rollout = envStore.rollouts.get(target);
  if (rollout && rollout.attempt === attempt) {
    envStore.rollouts.delete(target);
  }
  redraw();
}

/** Sends a sign-in answer to the host once and consumes the prompt. The secret stays strictly in this single call. */
export async function answerEnvironmentPrompt(prompt: EnvironmentPrompt, answer: string | null): Promise<void> {
  if (!envStore.consumePrompt(prompt.target, prompt.prompt)) return;
  await call('host.environment_answer', {
    target: prompt.target,
    attempt: prompt.attempt,
    prompt: prompt.prompt,
    answer,
  });
}

export async function listRemoteFolders(
  target: TargetId,
  path?: string,
  cursor?: string,
): Promise<{ path: string; entries: RemoteFolderEntry[]; next?: string; warning?: string }> {
  const res = await call('host.environment_folders', {
    target,
    ...(path ? { path } : {}),
    ...(cursor ? { cursor } : {}),
  });
  return {
    path: res?.path ?? path ?? '/',
    entries: res?.entries ?? [],
    warning: res?.warning,
    ...(res?.next ? { next: res.next } : {}),
  };
}

/** Resolves the target owning a terminal/session tab ID (legacy records without target default to LOCAL_TARGET). */
export function tabTargetOf(id: string): TargetId {
  const remoteTab = envStore.tabTarget.get(id);
  if (remoteTab) return remoteTab;
  const term = records.terminals.get(id);
  if (term) return targetOf(term, records.activeTarget);
  for (const s of records.sessions.values()) {
    if (s.terminal_id === id || s.id === id) return targetOf(s, records.activeTarget);
  }
  return records.activeTarget;
}

export function isRemoteTab(id: string): boolean {
  const target = envStore.tabTarget.get(id);
  return !!target && envStore.remoteTabs.has(recordKey(target, id));
}
