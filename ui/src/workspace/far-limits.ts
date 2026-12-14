// The limits of every other machine that is online now, for the foot's rings, their cards and Statistics' Limits
// panel, so an account read on another machine (an environment, or this computer while the window is on one) can stand
// beside this machine's (accounts.ts byAgent). Token figures stay the one core's: nothing else is asked here.
import { useEffect, useState } from 'preact/hooks';
import { LOCAL_TARGET } from '../client.ts';
import { records } from '../page.ts';
import type { Placed } from './accounts.ts';
import { envStore } from './environments.ts';
import { pageClient, pageLive } from './target-pages.ts';

/** How long a far machine has to answer before it is left out of this reading. */
const PATIENCE = 2000;

/** The other machines the window has a live link to, by target and by the name the app gives them. */
function farMachines(): { target: string; name: string }[] {
  const ids = new Set([LOCAL_TARGET, ...envStore.environments.map((e) => e.id)]);
  ids.delete(records.activeTarget);
  return [...ids].filter((t) => pageLive(t) && pageClient(t)).map((target) => ({
    target,
    name: target === LOCAL_TARGET ? 'this computer' : envStore.environments.find((e) => e.id === target)?.name ?? target,
  }));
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
        (view) => { if (here) set((m) => new Map(m).set(target, view.limits.map((l): Placed => ({ ...l, from: name })))); },
        () => { if (here) drop(target); },
      ).finally(() => clearTimeout(late));
    }
    return () => { here = false; };
  }, [key, notice, enabled]);
  return machines.flatMap((m) => got.get(m.target) ?? []);
}
