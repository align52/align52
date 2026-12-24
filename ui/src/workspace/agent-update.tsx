// Updating an agent on its machine, from the composer and from Settings › Environments. The service on that machine runs
// the maker's own command and says in the agent's row what becomes of it, so every window shows the same, also one that
// comes back after the connection was lost. What can be told of it is worked out in agent-updates.ts.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET, type TargetId } from '../client.ts';
import { Shimmer } from '../craft/index.tsx';
import { Key } from '../kit/key.tsx';
import { envStore } from './environments.ts';
import { LOOSE, newTerminal, records, redraw, ui } from './model.ts';
import type { TabPlace } from './places.ts';
import { inventoryChanges } from './session-updates.ts';
import { pageClient, pageLive } from './target-pages.ts';
import { updateCommand, updateView, updateWords as words, type Carrier, type UpdateView } from './agent-updates.ts';
import './agent-update.css';

const keyOf = (target: TargetId, agent: string) => target + '/' + agent;
/** The keys pressed whose machine has not answered yet, and why a machine refused one. */
const pressed = new Set<string>();
const refusals = new Map<string, string>();
/** The updates handed to a terminal: their agents are asked for their version when the person comes back. */
const inTerminal = new Set<string>();

const machineLabel = (target: TargetId) => target === LOCAL_TARGET ? 'This computer' : envStore.environmentById(target)?.name ?? 'this machine';
const liveMachines = () => envStore.allEnvironments().filter(env => pageLive(env.id));
/** The machines asked to look at their agents. A sandbox is not: its agents are read as it starts, and no program there is
 *  ever replaced. */
const askedMachines = () => liveMachines().filter(env => !env.sandbox);

/** What is known of `agent` on `target` against the person's other connected machines. */
export function agentUpdate(target: TargetId, agent: AgentHealth): UpdateView {
  const others: Carrier[] = liveMachines().filter(env => env.id !== target).flatMap(env => {
    const row = records.forTarget(env.id).agents.get(agent.id);
    return row?.installed ? [{ name: machineLabel(env.id), version: row.version, sandbox: env.sandbox || undefined }] : [];
  });
  const sessions = [...records.forTarget(target).sessions.values()].filter(s => s.agent === agent.id && s.state !== 'ended').length;
  const key = keyOf(target, agent.id);
  return updateView({ agent, machine: machineLabel(target), others, sessions, pressed: pressed.has(key), refused: refusals.get(key) });
}

/** An open composer hears it by itself. Settings are drawn with the window. */
const say = (target: TargetId) => { inventoryChanges.publish(target); if (ui.sheet) redraw(); };

/** What is to be said of each of `agents` on `target`. The surface hears of that machine's own agents by itself; of the
 *  others only what changes something here draws it again. */
export function useUpdates(target: TargetId, agents: readonly AgentHealth[]): UpdateView[] {
  const views = agents.map(agent => agentUpdate(target, agent));
  const [, draw] = useState(0);
  const changed = useRef<() => boolean>(() => false);
  changed.current = () => JSON.stringify(agents.map(agent => agentUpdate(target, agent))) !== JSON.stringify(views);
  useEffect(() => inventoryChanges.listen(id => { if (id !== target && changed.current()) draw(n => n + 1); }), [target]);
  return views;
}

/** The key: the machine's own service runs the command. Its answer says only that it runs. */
export function startUpdate(target: TargetId, agent: string) {
  const key = keyOf(target, agent), service = pageLive(target) ? pageClient(target) : undefined;
  if (pressed.has(key)) return;
  refusals.delete(key);
  pressed.add(key);
  const refused = (e: unknown) => refusals.set(key, e instanceof Error ? e.message : String(e));
  void (service ? service.call('agents.update', { agent }) : Promise.reject(new Error('The machine is not connected.')))
    .catch(refused).then(() => { pressed.delete(key); say(target); });
  say(target);
}

/** The same command in a terminal on that machine, where what it asks can be answered: in the folder at hand, with the New
 *  tab left as it is beside it, or in Scratch. */
export function updateInTerminal(target: TargetId, agent: string, at?: { project: string; place: TabPlace; into?: string }) {
  const command = updateCommand(agent);
  if (!command) return;
  inTerminal.add(keyOf(target, agent));
  newTerminal(at?.project ?? LOOSE, { destination: at?.place, target, into: at?.into, title: command, type: command, preserveDraft: true });
}

/** Has the connected machines `but` one look at `agent`, or at each one they have: a machine asks an agent only the first
 *  time, and again once its program is another file, so this may be done whenever the person looks. One whose update was
 *  handed to a terminal is asked in any case. */
function lookAt(agent: string | undefined, but?: TargetId) {
  for (const { id } of askedMachines()) {
    const service = pageClient(id);
    if (id !== but) void service?.call('agents.detect', { ...(agent ? { agents: [agent] } : {}), unchecked: true }).catch(() => undefined);
    const handed = [...inTerminal].filter(key => key.startsWith(id + '/')).map(key => key.slice(id.length + 1));
    if (!service || !handed.length) continue;
    void service.call('agents.detect', { agents: handed, unchecked: false }).then(({ agents }) => {
      for (const agent of agents) {
        // Another version, or nothing of it left to say: the terminal did its work.
        if (!agent.update?.run) { inTerminal.delete(keyOf(id, agent.id)); refusals.delete(keyOf(id, agent.id)); }
      }
      say(id);
    }, () => undefined);
  }
}

/** Keeps the versions that are compared fresh while the person looks at `agent`, or at every one: as they come, when
 *  another machine connects, and when the window comes back. Nothing asks by itself. `read` is the machine whose agents
 *  the surface reads anyway as it turns to it (useEnvironmentAgents). */
export function useVersions(agent: string | undefined, read: TargetId, active = true) {
  const machines = askedMachines().map(env => env.id).join();
  const turned = useRef<TargetId | undefined>(undefined);
  useEffect(() => {
    if (!active) return;
    lookAt(agent, read !== LOCAL_TARGET && turned.current !== read ? read : undefined);
    turned.current = read;
    const look = () => lookAt(agent);
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [agent, read, active, machines]);
}

const keepCaret = (e: MouseEvent) => e.preventDefault();

/** Under the composer, once there is something to say (updateSpeaks): the chosen agent is older on the chosen machine, is
 *  being updated there, or its update did not come about. */
export function UpdateLine({ target, agent, view, terminal, caret }: {
  target: TargetId; agent: AgentHealth; view: UpdateView; terminal: () => void;
  caret: () => HTMLElement | null | undefined;
}) {
  const machine = machineLabel(target);
  const [why] = useState(() => 'update-why-' + crypto.randomUUID());
  // Dim it can still be reached, to be told why.
  const hold = { 'aria-disabled': !!view.held || undefined, 'aria-describedby': view.held ? why : undefined };
  const press = (byKeys: boolean) => {
    if (view.held) return;
    startUpdate(target, agent.id);
    // The key leaves with its state: the keyboard goes on in the prompt.
    if (byKeys) caret()?.focus({ preventScroll: true });
  };
  if (view.state === 'running') return <div class="agent-update" data-state="running" role="status">
    <span class="agent-update-line"><Shimmer>{view.line!}</Shimmer></span><code>{view.command}</code>
  </div>;
  if (view.state === 'older') return <div class="agent-update" data-state="older">
    <span class="agent-update-mark" role="status">{words.older}</span>
    <span class="agent-update-why" id={why}>{view.fact}</span>
    {view.command && <Key {...hold} aria-describedby={why} onMouseDown={keepCaret} onClick={e => press(e.detail === 0)}>{words.key(agent.name, machine)}</Key>}
  </div>;
  return <div class="agent-update" data-state={view.state}>
    <p class="agent-update-line" role="alert" title={view.line}>{view.line}</p>
    {/* Once more, and in a terminal. A question asked here once would be asked again, so it leaves only the terminal. */}
    <span class="agent-update-keys">
      {view.held && <span class="agent-update-why" id={why}>{view.held}</span>}
      {view.state !== 'asks' && <Key rank="quiet" {...hold} onMouseDown={keepCaret} onClick={e => press(e.detail === 0)}>{words.again}</Key>}
      <Key {...hold} onMouseDown={keepCaret} onClick={() => view.held || terminal()}>{words.terminal(view.command!)}</Key>
    </span>
  </div>;
}

/** An agent of a machine in Settings › Environments: its version there, how that stands to the other machines, and the
 *  key that updates it, which is there whether or not a newer version is known. */
export function UpdateColumns({ target, agent, leave }: { target: TargetId; agent: AgentHealth; leave: () => void }) {
  const [why] = useState(() => 'update-why-' + crypto.randomUUID());
  const view = agentUpdate(target, agent), machine = machineLabel(target);
  // Asked with no newer version known, the maker's command found none either: that is an answer, not a failure.
  const none = view.state === 'unchanged' && !view.newer;
  const ended = view.state === 'asks' || view.state === 'failed' || view.state === 'unchanged' && !none;
  const state = view.state === 'running' ? <Shimmer>{words.updating}</Shimmer> :
    view.state === 'failed' ? words.notUpdated : view.state === 'asks' ? words.needsAnswer : none ? words.none :
    view.newer && words.olderThan(view.newer);
  const reason = view.held ?? view.fact, hold = { 'aria-disabled': !!view.held || undefined, 'aria-describedby': reason ? why : undefined };
  return <>
    <code class="env-agent-version" title={agent.version ?? undefined}>{agent.version}</code>
    <span class="env-agent-state" data-state={view.state} data-held={!!view.held || undefined}>
      <span role="status" title={none ? view.line : undefined}>{state}</span>
      {reason && <span class="env-agent-why" id={why}>{reason}</span>}
    </span>
    <span class="env-agent-key">{view.command && view.state !== 'running' && <Key {...hold} aria-label={words.key(agent.name, machine)}
      onClick={() => view.held || startUpdate(target, agent.id)}>{words.rowKey(agent.name)}</Key>}</span>
    {ended && <div class="env-agent-end">
      <p role="alert" data-state={view.state} title={view.line}>{view.state !== 'unchanged' && view.why || view.line}</p>
      <Key {...hold} onClick={() => { if (view.held) return; leave(); updateInTerminal(target, agent.id); }}>{words.terminal(view.command!)}</Key>
    </div>}
  </>;
}
