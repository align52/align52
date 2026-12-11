import { useEffect, useState } from 'preact/hooks';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import { call } from '../page.ts';
import { envStore } from './environments.ts';
import { pageClient, pageLive } from './target-pages.ts';

/** Read the selected machine before offering a session on it. */
export function useEnvironmentAgents(target?: string) {
  const peer = target && pageLive(target) ? pageClient(target) : undefined;
  const [inventory, set] = useState<{ target?: string; agents?: AgentHealth[]; error?: string }>({});
  const [attempt, retry] = useState(0);
  useEffect(() => {
    if (!target) return;
    let active = true;
    const read = peer ? peer.call('agents.detect', {unchecked: true}).then(({agents}) => {
      if (active) set({target, agents});
    }) : call('host.environment_connect', {target, background:true}).then(({attempt}) => {
      if (active && !pageLive(target)) envStore.beginConnect(target, attempt);
    });
    void read.catch(() => { if (active) set({target, error:'Align52 could not check the agents on this environment.'}); });
    return () => { active = false; };
  }, [target, peer, attempt]);
  return {...(inventory.target === target ? inventory : {}), retry: () => retry(n => n + 1)};
}
