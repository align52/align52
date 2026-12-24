// The limits of every other machine that is online now, for the foot's rings, their cards and Statistics' Limits
// panel, so an account read on another machine (an environment, or this computer while the window is on one) can stand
// beside this machine's (accounts.ts byAgent). Token figures stay the one core's: nothing else is asked here.
import { useEffect, useMemo, useState } from 'preact/hooks';
import type { ProjectId, UsageView } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET } from '../client.ts';
import { connectionTarget, records } from '../page.ts';
import { boundFarLimits, selectFarMachines, type Placed } from './accounts.ts';
import { envStore } from './environments.ts';
import { sandboxStore } from './sandbox.ts';
import { pageClient, pageLive } from './target-pages.ts';

/** How long a far machine has to answer before it is left out of this reading. */
const PATIENCE = 2000;

/** The other non-sandbox machines the window has a live link to, by target and by the name the app gives them. */
function farMachines(): { target: string; name: string }[] {
  return selectFarMachines(
    envStore.environments,
    connectionTarget(),
    LOCAL_TARGET,
    (t) => !envStore.sandboxTargets.has(t) && pageLive(t) && !!pageClient(t),
  );
}

/** The entries of every other online machine, each tagged with the machine's name. They are asked with
 *  `refresh: false`, which makes the far core build its view from what it already holds and never starts its agents'
 *  usage commands or a pass over their folders; and only when the foot asks its own core (`notice`, the service's
 *  word that the figures changed) or a machine comes or goes. A machine that does not answer within two seconds, that
 *  answers with an error, or whose core is older and names no account (byAgent then leaves its figures out) is left out
 *  without a word; nothing waits for it. A machine gone offline takes its entries with it at once. */
export function useFarLimits(enabled: boolean, notice: number): Placed[] {
  const machines = enabled ? farMachines() : [];
  const key = machines.map((m) => m.target + '=' + m.name).join('\n');
  const [got, set] = useState<ReadonlyMap<string, Placed[]>>(new Map());
  useEffect(() => {
    if (!enabled) return;
    let here = true;
    const zone = -new Date().getTimezoneOffset();
    const drop = (target: string) => set((m) => { if (!m.has(target)) return m; const n = new Map(m); n.delete(target); return n; });
    for (const { target, name } of machines) {
      const c = pageClient(target);
      if (!c) continue;
      let late: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('slow')), PATIENCE); });
      Promise.race([c.call('usage.read', { day: null, zone, refresh: false, project: null, from: null, to: null }), slow]).then(
        (view) => { if (here) set((m) => new Map(m).set(target, boundFarLimits(view.limits, name))); },
        () => { if (here) drop(target); },
      ).finally(() => clearTimeout(late));
    }
    return () => { here = false; };
  }, [key, notice, enabled]);
  return machines.flatMap((m) => got.get(m.target) ?? []);
}

/** The environments that are known and offline now (not those still connecting): Statistics says they are not
 *  counted. */
function offlineMachines(): { target: string; name: string }[] {
  return envStore.environments.filter((e) => !e.sandbox && e.id !== connectionTarget() && (e.offline || envStore.isTargetOffline(e.id)))
    .map((e) => ({ target: e.id, name: e.name }));
}

/** Whether the window shows: a hidden window asks no far machine, and asks again when it shows. */
function useShown() {
  const [shown, set] = useState(() => typeof document === 'undefined' || !document.hidden);
  useEffect(() => {
    const seen = () => set(!document.hidden);
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, []);
  return shown;
}

export type FarAnswer = { target: string; name: string; view?: UsageView; why?: 'silent' | 'older'; question: string };

/** Statistics' question, the same period in the same zone, put to every other online machine: the dashboard joins
 *  their figures with this core's (statistics-join.ts); the range calendar asks it once more for each of its two
 *  months. Asked with `refresh: false`, as the limits are, so nothing is
 *  started there; again only when this core says its figures changed, the period changes, a machine comes or goes, or
 *  the window shows again. Each machine has two seconds; Statistics keeps the previous reading until all replies or timeouts arrive. A machine that did not answer, or answers without
 *  the dashboard's figures (an older core), is named as not counted. */
export function useFarViews(enabled: boolean, notice: number, ask: { from: string; to: string; day: string | null; projects?: Record<string, ProjectId> }) {
  const shown = useShown();
  // With `projects`, only the machines that hold the project are asked, each for its own project: the question that
  // machine's own window asks for its project page.
  const machines = enabled ? farMachines().filter((m) => !ask.projects || Object.hasOwn(ask.projects, m.target)) : [];
  const key = machines.map((m) => m.target + '=' + m.name).join('\n');
  // A refresh is another reading too. Do not mix the previous sample with a fresh local answer.
  const question = JSON.stringify([ask, notice]);
  const [got, set] = useState<ReadonlyMap<string, FarAnswer>>(new Map());
  useEffect(() => {
    if (!enabled || !shown) return;
    let here = true;
    const deadlines: ReturnType<typeof setTimeout>[] = [];
    const zone = -new Date().getTimezoneOffset();
    for (const { target, name } of machines) {
      const c = pageClient(target);
      if (!c) continue;
      if (!c.offers('usage.read')) { set((m) => new Map(m).set(target, { target, name, why: 'older', question })); continue; }
      let late: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('slow')), PATIENCE); deadlines.push(late); });
      Promise.race([c.call('usage.read', { day: ask.day, zone, refresh: false, project: ask.projects?.[target] ?? null, from: ask.from, to: ask.to }), slow]).then(
        (view) => { if (here) set((m) => new Map(m).set(target, view.read != null && !view.instrument ? { target, name, why: 'older', question } : { target, name, view, question })); },
        () => { if (here) set((m) => new Map(m).set(target, { target, name, why: 'silent', question })); },
      ).finally(() => clearTimeout(late));
    }
    return () => { here = false; deadlines.forEach(clearTimeout); };
  }, [key, notice, enabled, shown, question]);
  // Only answers to this question: another period's figures never stand beside this one's.
  const answers = useMemo(() => machines.map((m) => got.get(m.target)).filter((a): a is FarAnswer => !!a && a.question === question),
    [got, key, question]);
  // `asked`: the machines this question is put to, so a view can tell an answer still coming from a machine not asked.
  return { answers, asked: machines.map((m) => m.target), offline: enabled ? offlineMachines() : [] };
}

export type SandboxUsageAnswer = { target: string; project: ProjectId; view: UsageView };

/** Live sandbox cores' usage for the same period, each paired with the real local project the sandbox was started from.
 *  Asked only for token/session usage (never limits, and never added to the Machines picker or uncounted line). */
export function useSandboxViews(enabled: boolean, notice: number, ask: { from: string; to: string; day: string | null }) {
  const shown = useShown();
  const sandboxes = enabled && connectionTarget() === LOCAL_TARGET
    ? envStore.environments
      .filter((e) => e.sandbox && pageLive(e.id) && pageClient(e.id)?.offers('usage.read'))
      .map((e) => ({ target: e.id, project: e.sandbox_project_id ?? sandboxStore.byId(e.id)?.project_id ?? envStore.sandboxProjectFor(e.id) }))
      .filter((s): s is { target: string; project: ProjectId } => !!s.project)
    : [];
  const key = sandboxes.map((s) => s.target + '=' + s.project).join('\n');
  const question = JSON.stringify([ask, notice]);
  const [got, set] = useState<ReadonlyMap<string, { question: string; answer?: SandboxUsageAnswer }>>(new Map());
  useEffect(() => {
    if (!enabled || !shown || !sandboxes.length) return;
    let here = true;
    const deadlines: ReturnType<typeof setTimeout>[] = [];
    const zone = -new Date().getTimezoneOffset();
    for (const { target, project } of sandboxes) {
      const c = pageClient(target);
      if (!c || !c.offers('usage.read')) continue;
      let late: ReturnType<typeof setTimeout> | undefined;
      const slow = new Promise<never>((_, no) => { late = setTimeout(() => no(new Error('slow')), PATIENCE); deadlines.push(late); });
      const done = (answer?: SandboxUsageAnswer) => {
        if (here) set((m) => new Map(m).set(target, { question, answer }));
      };
      Promise.race([c.call('usage.read', { day: ask.day, zone, refresh: false, project: null, from: ask.from, to: ask.to }), slow]).then(
        (view) => done(view.read != null && !view.instrument ? undefined : { target, project, view }),
        () => done(),
      ).finally(() => clearTimeout(late));
    }
    return () => { here = false; deadlines.forEach(clearTimeout); };
  }, [key, notice, enabled, shown, question]);
  return useMemo(() => {
    const replies = sandboxes.map((s) => got.get(s.target)).filter((r) => r?.question === question);
    return { ready: replies.length === sandboxes.length, answers: replies.flatMap((r) => r?.answer ?? []) };
  }, [got, key, question]);
}
