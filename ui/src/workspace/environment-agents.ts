import { useEffect, useRef, useState } from 'preact/hooks';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import { records } from '../page.ts';
import { connectEnvironment } from './environments-live.ts';
import { envStore, missingCommand } from './environments.ts';
import { pageClient, pageLive } from './target-pages.ts';

// Each service knows itself as “this computer”. Use the pool's display
// name here, leaving the command and its diagnostic untouched.
export function commandFailure(agent: AgentHealth, machine?: string) {
  const why = agent.command_fails?.split(/\r?\n/).map(line=>line.trim()).find(Boolean);
  if (missingCommand(why)) return 'Not installed';
  const prefix = 'For ' + agent.name + ' on this computer, ';
  if (!why?.startsWith(prefix)) return why;
  // A Settings row already names both the environment and the agent.
  return (machine ? 'For ' + agent.name + ' on ' + machine + ', ' : '') + why.slice(prefix.length);
}

export function shortFailure(why: string) {
  if (why === 'Not installed') return why;
  const outcome = why.split(' (')[0]!;
  const status = outcome.match(/exited with status (\d+)/);
  if (status) return 'Exit status ' + status[1];
  if (outcome.includes('did not answer')) return 'Timed out';
  if (outcome.includes('denied permission')) return 'Permission denied';
  if (outcome.includes('no recognizable version')) return 'No version';
  return 'Cannot start';
}

/** Read the selected machine before offering a session on it. */
export function useEnvironmentAgents(target?: string) {
  const peer = target && pageLive(target) ? pageClient(target) : undefined;
  const [inventory, set] = useState<{ target?: string; agents?: AgentHealth[]; error?: string }>({});
  const [attempt, retry] = useState(0);
  const requested = useRef<string | undefined>(undefined);
  const env = target ? envStore.environmentById(target) : undefined;
  const lost = !!target && envStore.lost.has(target);
  // Join what was already running at selection time. By the time the
  // passive effect runs, it may have failed or finished. Starting another
  // request then would erase the answer before the person could read it.
  const pending = target ? envStore.pendingConnections.get(target) : undefined;
  const joining = !!target && !env?.sandbox && envStore.connecting(target);
  useEffect(() => {
    if (!target || !env) return;
    const asked = requested.current === target;
    requested.current = undefined;
    if (!asked && (lost || !peer && joining && !pending)) return;
    let active = true;
    if (!peer) set(prev => prev.target === target && prev.error ? {target, agents:prev.agents} : prev);
    const read = peer ? peer.call('agents.detect', {unchecked: !asked}).then(({agents}) => {
      if (active) set(prev => prev.target === target && !prev.error &&
        JSON.stringify(prev.agents) === JSON.stringify(agents) ? prev : {target, agents});
    }) : pending ?? connectEnvironment(target, {background:true, asked});
    void read.catch(e => {
      if (!active) return;
      const why = String(e?.message ?? e).trim();
      const reason = peer ? `The agent list on ${env.name} could not be read.` : `${env.name} could not be reached.`;
      const error = why ? reason + ' ' + why : reason;
      set(prev => prev.target === target && prev.error === error ? prev :
        {target, agents:prev.target === target ? prev.agents : undefined, error});
    });
    return () => { active = false; };
  }, [target, !!env, lost, peer, attempt]);
  const current = inventory.target === target ? inventory : undefined;
  // A subscription can publish newer model choices or a failed check after
  // detect has replied. Only compare revisions from this service.
  const live = target && peer ? records.forTarget(target).agents : undefined;
  const agents = current?.agents?.map(agent => {
    const next = live?.get(agent.id);
    return next && next.rev > agent.rev ? next : agent;
  });
  return {agents, error:current?.error, retry: () => { requested.current = target; retry(n => n + 1); }};
}
