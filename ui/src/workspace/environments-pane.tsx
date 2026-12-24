import { SettingsFold } from './settings-fold.tsx';
import { Key as ActionKey } from '../kit/key.tsx';
import { RolloutPane, SignInPane } from './remote-pane.tsx';
import { CommandField } from './agents.tsx';
import { commandFailure, useEnvironmentAgents } from './environment-agents.ts';
import { UpdateColumns, useVersions } from './agent-update.tsx';
import { call, dismiss } from './model.ts';
import { agentName, records } from '../page.ts';
import { groupOf, membership, projectGroups } from './project-members.ts';
// Settings › Environments: saved environments, discovery ahead of manual SSH entry, and removal confirmation.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  LOCAL_TARGET,
  type DiscoveredEnvironment,
  type Environment,
  type EnvironmentRemoval,
  type EnvironmentSession,
  type TargetId,
} from '../client.ts';
import { Field, Key } from '../kit/index.ts';
import { RowSurface } from '../kit/rows.tsx';
import { Failed, Loading, Refused } from '../signs/index.tsx';
import { Glyph, I } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import {
  discoveredAddress,
  discoveredSourceLabel,
  envStore,
  missingCommand,
  environmentAddress,
  environmentCoreHint,
  environmentCoreLine,
  environmentKind,
  environmentSessionsLine,
  environmentStateLabel,
  environmentStopLine,
  notInSidebar,
  sidebarListed,
  hopsSignature,
  projectsLeft,
  removalQuestionLines,
  removalUnknownLines,
  removedLines,
  removingLine,
  nameFromSshDestination,
  validateSshDestination,
} from './environments.ts';
import {
  addEnvironment,
  discoverEnvironments,
  loadEnvironments,
  removeEnvironment,
} from './environments-live.ts';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import { FailedRow, taking } from './form.tsx';
import { CONTAINER_KEEPS, keepsInside } from './container-note.ts';

/** What runs on an environment: the build of its core, its live sessions and a stop for one that hangs. Asked of
 *  this computer's host every few seconds while the row is open; an environment that is not connected says so
 *  instead of offering a stop that cannot reach it. */
function EnvironmentLife({env, onRemoved}: {env: Environment; onRemoved: (done: Removed) => void}) {
  const [sessions, setSessions] = useState<EnvironmentSession[]>();
  const [stopping, setStopping] = useState('');
  const [error, setError] = useState('');
  const [asking, setAsking] = useState<EnvironmentRemoval>();
  const [removing, setRemoving] = useState(false);
  const words = (e: unknown) => e instanceof Error ? e.message : String(e);
  // The question is read from the environment first; nothing is removed while it is open.
  const ask = async () => {
    if (removing) return;
    setRemoving(true);
    setError('');
    try {
      setAsking(await call('host.environment_removal', {target:env.id}));
    } catch (e) {
      setError(`Align52 could not read what it has on ${env.name}. ${words(e)}`);
    } finally {
      setRemoving(false);
    }
  };
  // While the environment removes, that is said and nothing is offered: the answer, or that none came, follows.
  const [applying, setApplying] = useState(false);
  const remove = async () => {
    if (removing || !asking?.terminal_set) return;
    setRemoving(true);
    setApplying(true);
    setError('');
    try {
      const done = await call('host.environment_remove_align52', {target:env.id, terminal_set:asking.terminal_set});
      if (done.unknown) onRemoved({name:env.name, why:null, unknown:true});
      else onRemoved({name:env.name, removal:done.removal, why:done.forgotten ? null : done.why});
    } catch (e) {
      setAsking(undefined);
      setError(`Align52 could not remove itself from ${env.name}. ${words(e)}`);
    } finally {
      setRemoving(false);
      setApplying(false);
    }
  };
  const online = env.state === 'online';
  useEffect(() => {
    setSessions(undefined);
    if (!online) return;
    let active = true;
    const read = () => void call('host.environment_sessions', {target:env.id}).then(
      result => { if (active && Array.isArray(result?.sessions)) setSessions(result.sessions); },
      () => { if (active) setSessions(undefined); });
    read();
    const timer = setInterval(read, 4000);
    return () => { active = false; clearInterval(timer); };
  }, [env.id, online]);
  const stop = async (s: EnvironmentSession) => {
    if (stopping) return;
    setStopping(s.terminal);
    setError('');
    try {
      await call('host.environment_session_stop', {target:env.id, terminal:s.terminal});
      setSessions(list => list?.filter(x => x.terminal !== s.terminal));
    } catch (e) {
      setError(`Align52 could not stop the session on ${env.name}. ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setStopping('');
    }
  };
  // One plain line: the build and how many sessions run there. The sidebar is where a session is seen and stopped;
  // only a session it cannot show is listed here, with its stop (environments.ts `notInSidebar`).
  const said = online
    ? [environmentCoreLine(env), environmentSessionsLine(env, sessions?.length)].filter(Boolean).join(' ')
    : environmentSessionsLine(env, undefined);
  const unlisted = online && sessions ? notInSidebar(env.id, sessions, sidebarListed) : [];
  return <div class="env-life" data-env-life={env.id}>
    {said && <p class="env-life-core" title={online ? environmentCoreHint(env) : undefined}>{said}</p>}
    {unlisted.length > 0 && <p class="env-life-line">{environmentStopLine(env)}</p>}
    {unlisted.length > 0 && <div class="env-sessions" role="list" aria-label={`Sessions on ${env.name} that are not in the sidebar`}>
      {unlisted.map(s => <div class="env-session" role="listitem" key={s.terminal}>
        <span class="env-session-name" title={s.name || agentName(s.agent)}><Glyph agent={s.agent}/><b>{s.name || agentName(s.agent)}</b></span>
        <span class="env-session-state">{s.state === 'working' ? 'Working' : s.state === 'starting' ? 'Starting' : 'Idle'}</span>
        <ActionKey type="button" class="btn" disabled={!!stopping || applying} onClick={() => void stop(s)}>Stop session</ActionKey>
      </div>)}
    </div>}
    {online && !asking && <div class="env-life-acts">
      <ActionKey type="button" class="btn" disabled={removing} onClick={() => void ask()}>{`Remove Align52 from ${env.name}…`}</ActionKey>
    </div>}
    {asking && <div class="env-life-ask" role="region" aria-label={`Removing Align52 from ${env.name}`}>
      {removalQuestionLines(env.name, asking).map(line => <p key={line} title={line}>{line}</p>)}
      {applying ? <p class="env-removing" role="status" title={removingLine(env.name)}>{removingLine(env.name)}</p> : <span class="env-removal-acts">
        <ActionKey type="button" class="btn" disabled={removing} onClick={() => setAsking(undefined)}>{`Keep Align52 on ${env.name}`}</ActionKey>
        <ActionKey rank="primary" type="button" class="key" disabled={removing} onClick={() => void remove()}>{`Remove Align52 from ${env.name}`}</ActionKey>
      </span>}
    </div>}
    {error && <Failed>{error}</Failed>}
  </div>;
}

/** Align52 removed from an environment that has left the list: what went, and what stays there; or, when the
 *  environment did not answer, that this is not known. */
type Removed = { name: string; removal?: EnvironmentRemoval; why: string | null; unknown?: boolean };
function RemovedFrom({done, close}: {done: Removed; close: () => void}) {
  const [listed, list] = useState(false);
  const removal = done.removal;
  const projects = removal && projectsLeft(removal);
  return <div class="env-life env-removed" role="status" data-env-removed>
    {!removal && removalUnknownLines(done.name).map(line => <p key={line} title={line}>{line}</p>)}
    {removal && removedLines(done.name, removal, done.why).map(line => <p key={line} title={line}>{line}</p>)}
    {projects?.line && <p title={projects.line}>{projects.line}</p>}
    {projects?.rows.map(row => <p class="mono" key={row} title={row}>{row}</p>)}
    {removal && removal.remove.length > 0 && <>
      <button type="button" class="env-removed-toggle" aria-expanded={listed} onClick={() => list(!listed)}><I n="chev"/>What was removed</button>
      <SettingsFold open={listed}><div class="env-removed-list">
      {removal.remove.map(path => <p class="mono" key={path} title={path}>{path}</p>)}
      </div></SettingsFold>
    </>}
    <span class="env-removal-acts"><ActionKey type="button" class="btn" onClick={close}>Close</ActionKey></span>
  </div>;
}

function EnvironmentAgents({env, close}: {env: Environment; close: () => void}) {
  const inventory = useEnvironmentAgents(env.id);
  const [commands, setCommands] = useState<Record<string, string>>();
  const [error, setError] = useState('');
  useVersions(undefined, env.id);
  useEffect(() => {
    let active = true;
    void call('host.environment_commands', {target:env.id}).then(
      result => { if (active) setCommands(result.commands); },
      () => { if (active) setError('Align52 could not read the environment’s start commands.'); });
    return () => { active = false; };
  }, [env.id]);
  if (error || inventory.error) return <Failed>{error || inventory.error}</Failed>;
  const challenge = envStore.prompts.get(env.id);
  if (challenge) return <SignInPane prompt={challenge}/>;
  const rollout = envStore.rollouts.get(env.id);
  if (rollout && !inventory.agents) return <RolloutPane rollout={rollout} onRetry={inventory.retry} onChooseEnvironment={close}/>;
  if (!inventory.agents || !commands) return <Loading label={`Checking agents on ${env.name}`}/>;
  const agents = inventory.agents.filter(a => a.installed || missingCommand(a.command_fails));
  const failure = inventory.agents.find(a => !a.installed && a.command_fails)?.command_fails;
  if (!agents.length && failure) return <Failed>{failure}</Failed>;
  if (!agents.length) return <p>No agents found on {env.name}.</p>;
  return <div class="env-agents">{agents.map(a => <div class="env-agent" data-agent={a.id} key={a.id}>
    <span class="agent-name"><Glyph agent={a.id}/><b>{a.name}</b></span>
    <UpdateColumns target={env.id} agent={a} leave={dismiss}/>
    <CommandField a={a} saved={commands[a.id] ?? ''} save={async command => {
      const result = await call('host.environment_command_set', {target:env.id, agent:a.id, command});
      setCommands(result.commands);
      return result.commands[a.id] ?? '';
    }}/>
    {a.command_fails && <Failed class="ag-note">{commandFailure(a)}</Failed>}
  </div>)}</div>;
}

/** This computer's own agents. How each is started stands in Settings › Agents. */
function OwnAgents({agents}: {agents: AgentHealth[]}) {
  useVersions(undefined, LOCAL_TARGET);
  return <div class="env-agents">{agents.map(a => <div class="env-agent" data-agent={a.id} key={a.id}>
    <span class="agent-name"><Glyph agent={a.id}/><b>{a.name}</b></span>
    <UpdateColumns target={LOCAL_TARGET} agent={a} leave={dismiss}/>
  </div>)}</div>;
}

export function EnvironmentsPane() {
  const [opened, setOpened] = useState<string>();
  const [adding, setAdding] = useState<boolean | null>(null);
  const [removingId, setRemovingId] = useState<TargetId | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [removed, setRemoved] = useState<Removed>();
  const reloadList = () => {
    setLoadFailed(false);
    void loadEnvironments()
      .then(saved => setAdding(current => current ?? saved.length === 0))
      .catch(() => setLoadFailed(true));
  };

  useEffect(() => {
    reloadList();
  }, []);

  const toggleAdd = () => setAdding(!adding);

  // A sandbox is a place on its parent machine. Count a project only once
  // there, even when it has several folders or the service is reconnecting.
  const all = envStore.allEnvironments().filter(env => !env.sandbox);
  const projects = new Map<TargetId, string[]>();
  for (const group of projectGroups()) {
    const first = group[0]!;
    const link = groupOf(first);
    const name = link ? records.getRecord('projects', link.owner, link.owner_project_id)?.name ?? first.name : first.name;
    const machines = new Set((link?.members ?? group).map(member => {
      const env = envStore.environmentById(member.target);
      return env?.sandbox ? env.sandbox_machine ?? LOCAL_TARGET : member.target;
    }));
    for (const target of machines) {
      const names = projects.get(target) ?? [];
      names.push(name);
      projects.set(target, names);
    }
  }
  const removeRow = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  // The pressed key is dim while its board moves and then leaves: the row's first key takes the keyboard.
  useLayoutEffect(() => {
    if (!moved.current || removeBusy) return;
    moved.current = false;
    removeRow.current?.querySelector('button')?.focus();
  }, [removeBusy]);
  const returning = useRef<TargetId | null>(null);
  useLayoutEffect(() => {
    if (removingId) removeRow.current?.querySelector('button')?.focus();
    else if (returning.current) {
      document.querySelector<HTMLButtonElement>('[data-env-id="' + CSS.escape(returning.current) + '"] .env-rm')?.focus();
      returning.current = null;
    }
  }, [removingId]);

  const startRemove = (id: TargetId) => {
    setRemovingId(id);
    setRemoveError('');
  };

  const cancelRemove = () => {
    returning.current = removingId;
    setRemovingId(null);
    setRemoveError('');
  };

  const confirmRemove = async (env: Environment) => {
    if (removeBusy) return;
    setRemoveBusy(true);
    setRemoveError('');
    try {
      await removeEnvironment(env.id);
      setRemovingId(null);
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : String(e));
    } finally {
      setRemoveBusy(false);
    }
  };

  const moveBoard = async (project: string, owner: TargetId) => {
    if (removeBusy) return;
    setRemoveBusy(true);
    setRemoveError('');
    try {
      await call('host.environment_board_transfer', { project, owner });
    } catch (e) {
      setRemoveError(e instanceof Error ? e.message : String(e));
    } finally {
      moved.current = true;
      setRemoveBusy(false);
    }
  };

  const removingEnv = removingId ? envStore.environmentById(removingId) : undefined;

  return (
    <div class="env-pane" data-env-pane>
      {loadFailed && (
        <FailedRow keys={<ActionKey type="button" class="btn" onClick={reloadList}>Read environments again</ActionKey>}>
          Align52 could not read environments.
        </FailedRow>
      )}
      <div class="env-list kit-tone-rows" role="list" aria-label="Environments">
        <div class="env-head" aria-hidden="true">
          <span>Connected</span><span>Kind</span><span>Installed agents</span><span>Projects</span>
        </div>
        {all.map((env) => {
          const addr = environmentAddress(env, envStore.environments);
          const kind = environmentKind(env);
          const state = envStore.isTargetReconnecting(env.id) ? 'Reconnecting' : environmentStateLabel(env);
          const local = env.id === LOCAL_TARGET;
          const isRemoving = removingEnv?.id === env.id;
          const inventory = [...records.forTarget(env.id).agents.values()];
          const agents = inventory.filter(a => a.installed && !missingCommand(a.command_fails));
          const names = projects.get(env.id)?.join(', ');
          const expanded = opened === env.id;
          const boards = isRemoving ? membership.projects.filter(p => p.owner === env.id).map(p => {
            const held = p.members.find(m => m.target === env.id)!;
            const others = all.filter(e => e.id !== env.id && p.members.some(m => m.target === e.id));
            return { project: p.project, name: records.getRecord('projects', held.target, held.project_id)?.name ?? held.checkout.split(/[\\/]/).pop()!,
              to: others.find(e => e.id === LOCAL_TARGET) ?? others[0] };
          }) : [];
          const ownsBoard = boards.length > 0;
          const hasSandbox = envStore.environments.some(e => e.sandbox && e.sandbox_machine === env.id);
          return (
            <div key={env.id} class="env-item" role="listitem" data-env-id={env.id}>
              {!isRemoving ? (
                <RowSurface class="env-row" title={addr === env.name ? undefined : addr}>
                  <span class="env-place">
                    <EnvironmentMark env={env} />
                    <span class="env-name">{env.name}</span>
                    {state !== 'Connected' && <span class="env-state">{state}</span>}
                  </span>
                  <span class="env-kind">{kind}</span>
                  <span class="env-installed">
                    {agents.map(agent => <span key={agent.id} title={agent.name} role="img" aria-label={agent.name}>
                      <Glyph agent={agent.id} size={16}/>
                    </span>)}
                  </span>
                  <span class="env-projects">{names}</span>
                  <span hidden id={'env-info-' + env.id}>{[addr, state, names, ...agents.map(a => a.name)].filter(Boolean).join(', ')}</span>
                  {(!local || agents.length > 0) && <button type="button" class="env-details" aria-describedby={"env-info-" + env.id} aria-label={'Agents on ' + env.name}
                    aria-expanded={expanded} onClick={() => setOpened(expanded ? undefined : env.id)} />}
                  {!local && <ActionKey rank="quiet" square type="button" class="ib env-rm"
                    aria-label={'Remove ' + env.name} title={'Remove ' + env.name}
                    onClick={e => { taking(e); startRemove(env.id); }}>
                    <I n="x" />
                  </ActionKey>}
                </RowSurface>
              ) : (
                <div ref={removeRow} class="env-removal" role="region" aria-label={`Removing ${env.name}`} data-removing-env={env.id}>
                  <div class="env-removal-main">
                    <span class="env-removal-id">
                      <EnvironmentMark env={env} />
                      <span class="env-name">{env.name}</span>
                      {addr !== env.name && <span class="env-addr mono" title={addr}>{addr}</span>}
                    </span>
                    <span class="env-removal-tail">
                      <span class="env-removal-note">
                        {`Remote files and sessions stay on ${env.name}.`}
                      </span>
                      <span class="env-removal-acts">
                        <ActionKey type="button" class="btn" disabled={removeBusy} onClick={cancelRemove}>
                          Keep connection
                        </ActionKey>
                        {!ownsBoard && !hasSandbox && <ActionKey rank="primary" type="button" class="key" disabled={removeBusy} onClick={() => void confirmRemove(env)}>
                          {`Remove ${env.name} connection`}
                        </ActionKey>}
                      </span>
                    </span>
                  </div>
                  {ownsBoard ? boards.map(({ project, name, to }) => <div key={project} class="env-removal-main">
                    <span class="env-removal-note">{to ? `The ${name} board is kept on ${env.name}.` : `The ${name} board is kept on ${env.name} alone. Add another machine to ${name} first.`}</span>
                    {to && <ActionKey type="button" class="btn" disabled={removeBusy} onClick={() => void moveBoard(project, to.id)}>
                      {`Move the ${name} board to ${to.name}`}
                    </ActionKey>}
                  </div>) :
                    hasSandbox ? <span class="env-removal-note">End the sandboxes on {env.name} before removing its connection.</span> :
                    names && <span class="env-removal-note">{names} will keep {env.name} as removed until its connection is added again.</span>}
                  {removeError && <Failed class="env-removal-err">{removeError}</Failed>}
                </div>
              )}
              {local && inventory.filter(a => missingCommand(a.command_fails)).map(a =>
                <div key={a.id} class="env-agent env-missing">
                  <span class="agent-name"><Glyph agent={a.id}/><b>{a.name}</b></span>
                  <span>Not installed</span>
                </div>)}
              <SettingsFold open={expanded && !isRemoving}>
                {local ? <OwnAgents agents={agents}/> : <>
                  {addr !== env.name && <div class="env-address mono">{addr}</div>}
                  <EnvironmentLife env={env} onRemoved={done => { setOpened(undefined); setRemoved(done); }}/>
                  <EnvironmentAgents key={hopsSignature(env.hops)} env={env} close={() => setOpened(undefined)}/>
                </>}
              </SettingsFold>
            </div>
          );
        })}
      </div>
      {removed && <RemovedFrom done={removed} close={() => setRemoved(undefined)}/>}

      <div class="env-add-group">
        <Key rank="primary" icon={<I n="plus" />} aria-expanded={!!adding} onClick={toggleAdd}>Add environment</Key>
      </div>

      <SettingsFold open={!!adding}>
        <AddEnvironment/>
      </SettingsFold>
    </div>
  );
}


// The same discovery results and SSH entry serve Settings and a project's empty pool.
export function AddEnvironment({added}: {added?:(env:Environment)=>void}) {
  const [discovered, setDiscovered] = useState<DiscoveredEnvironment[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryAttempt, retryDiscovery] = useState(0);
  const [discoverError, setDiscoverError] = useState('');
  const [addingSig, setAddingSig] = useState('');
  const [addError, setAddError] = useState('');
  const [manualOpen, setManualOpen] = useState(false);
  const [sshText, setSshText] = useState('');
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState('');
  const sshInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let current = true;
    setDiscovering(true);
    setDiscoverError('');
    void discoverEnvironments()
      .then(items => { if (current) setDiscovered(items); })
      .catch((e: unknown) => { if (current) setDiscoverError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (current) setDiscovering(false); });
    return () => { current = false; };
  }, [discoveryAttempt]);

  const savedSigs = new Set(envStore.environments.map((e) => hopsSignature(e.hops)));
  const visibleFound = discovered.filter((d) => !savedSigs.has(hopsSignature(d.hops)));

  const pickDiscovered = async (item: DiscoveredEnvironment) => {
    const sig = hopsSignature(item.hops);
    if (addingSig) return;
    setAddingSig(sig);
    setAddError('');
    try {
      const saved = await addEnvironment(item.name, item.hops);
      added?.(saved);
      setDiscovered((prev) => prev.filter((x) => hopsSignature(x.hops) !== sig));
    } catch (e) {
      setAddError(e instanceof Error ? e.message : String(e));
    } finally {
      setAddingSig('');
    }
  };

  const submitManual = async () => {
    if (manualBusy) return;
    const checked = validateSshDestination(sshText);
    if ('error' in checked) {
      setManualError(checked.error);
      sshInput.current?.focus();
      return;
    }
    setManualBusy(true);
    setManualError('');
    try {
      const name = nameFromSshDestination(checked.host);
      const saved = await addEnvironment(name, [{ kind: 'ssh', host: checked.host }]);
      added?.(saved);
      setSshText('');
      setManualOpen(false);
    } catch (e) {
      setManualError(e instanceof Error ? e.message : String(e));
    } finally {
      setManualBusy(false);
    }
  };

  return (
    <div class="env-discover" data-env-discover>
      {discovering && <div class="env-discover-loading"><Loading local label="Looking for environments" /></div>}
      {discoverError && (
        <FailedRow keys={<ActionKey type="button" class="btn" onClick={() => retryDiscovery(n => n + 1)}>Look for environments again</ActionKey>}>
          Align52 could not look for environments. {discoverError}
        </FailedRow>
      )}
      {addError && <FailedRow>{addError}</FailedRow>}
      {visibleFound.length > 0 && (
        <div class="env-found-list kit-tone-rows" role="list" aria-label="Discovered environments">
          {visibleFound.map((item) => {
            const sig = hopsSignature(item.hops);
            const source = discoveredSourceLabel(item);
            const addr = discoveredAddress(item, envStore.environments);
            return (
              <RowSurface
                key={sig}
                as="button"
                type="button"
                class="env-found"
                disabled={addingSig === sig}
                aria-label={`Add ${item.name}, ${source}, ${addr}`}
                title={keepsInside(item) ? `Add ${item.name}. ${CONTAINER_KEEPS}` : undefined}
                onClick={() => void pickDiscovered(item)}
              >
                <EnvironmentMark env={item} />
                <span class="env-name" title={item.name}>{item.name}</span>
                <span class="env-source" title={source}>{source}</span>
                <span class="env-addr mono" title={addr}>{addr}</span>
                <I n="chev" />
              </RowSurface>
            );
          })}
        </div>
      )}
      {visibleFound.some(keepsInside) && <p class="env-found-note" data-container-keeps>{CONTAINER_KEEPS}</p>}

      <div class="env-manual" data-env-manual>
        <button
          type="button"
          class="env-manual-toggle"
          aria-expanded={manualOpen}
          onClick={(e) => {
            taking(e);
            const next = !manualOpen;
            setManualOpen(next);
            setManualError('');
            if (next) requestAnimationFrame(() => sshInput.current?.focus({preventScroll:true}));
          }}
        >
          <span>Enter SSH address</span>
          <I n="chev" />
        </button>
        <SettingsFold open={manualOpen}>
          <div class="env-manual-body">
            <div class="env-manual-inline">
              <Field
                inputRef={sshInput}
                size="tall"
                face="code"
                class="env-ssh-field"
                inputClass="env-ssh-input"
                hint="SSH address"
                placeholder="user@host"
                value={sshText}
                refused={!!manualError}
                onInput={(v) => { setSshText(v); if (manualError) setManualError(''); }}
                onKeyDown={(e) => {
                  if (e.isComposing) return;
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    void submitManual();
                  }
                }}
              />
              <ActionKey type="button" class="btn" disabled={manualBusy} onClick={() => void submitManual()}>
                Add SSH host
              </ActionKey>
            </div>
            {manualError && <Refused class="env-manual-err">{manualError}</Refused>}
          </div>
        </SettingsFold>
      </div>
    </div>
  );
}
