import { Key as ActionKey } from '../kit/key.tsx';
import { RolloutPane, SignInPane } from './remote-pane.tsx';
import { CommandField } from './agents.tsx';
import { useEnvironmentAgents } from './environment-agents.ts';
import { call, fail, selectEnvironment } from './model.ts';
import { agentName } from '../page.ts';
// Settings › Environments: saved environments, discovery ahead of manual SSH entry, and removal confirmation.
import { useEffect, useRef, useState } from 'preact/hooks';
import {
  LOCAL_TARGET,
  type DiscoveredEnvironment,
  type Environment,
  type EnvironmentRemoval,
  type EnvironmentSession,
  type TargetId,
} from '../client.ts';
import { Key } from '../kit/index.ts';
import { RowSurface } from '../kit/rows.tsx';
import { Failed, Loading, Refused } from '../signs/index.tsx';
import { Glyph, I } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import {
  discoveredAddress,
  discoveredSourceLabel,
  envStore,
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
      result => { if (active) setSessions(result.sessions); },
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
  const removal = done.removal;
  const projects = removal && projectsLeft(removal);
  return <div class="env-life env-removed" role="status" data-env-removed>
    {!removal && removalUnknownLines(done.name).map(line => <p key={line} title={line}>{line}</p>)}
    {removal && removedLines(done.name, removal, done.why).map(line => <p key={line} title={line}>{line}</p>)}
    {projects?.line && <p title={projects.line}>{projects.line}</p>}
    {projects?.rows.map(row => <p class="mono" key={row} title={row}>{row}</p>)}
    {removal && removal.remove.length > 0 && <details class="env-removed-list">
      <summary>What was removed</summary>
      {removal.remove.map(path => <p class="mono" key={path} title={path}>{path}</p>)}
    </details>}
    <span class="env-removal-acts"><ActionKey type="button" class="btn" onClick={close}>Close</ActionKey></span>
  </div>;
}

function EnvironmentAgents({env, close}: {env: Environment; close: () => void}) {
  const inventory = useEnvironmentAgents(env.id);
  const [commands, setCommands] = useState<Record<string, string>>();
  const [error, setError] = useState('');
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
  const agents = inventory.agents.filter(a => a.installed);
  const failure = inventory.agents.find(a => !a.installed && a.command_fails)?.command_fails;
  if (!agents.length && failure) return <Failed>{failure}</Failed>;
  if (!agents.length) return <p>No agents found on {env.name}.</p>;
  return <div class="env-agents">{agents.map(a => <div class="env-agent" key={a.id}>
    <span class="agent-name"><Glyph agent={a.id}/><b>{a.name}</b></span>
    <CommandField a={a} saved={commands[a.id] ?? ''} save={async command => {
      const result = await call('host.environment_command_set', {target:env.id, agent:a.id, command});
      setCommands(result.commands);
      return result.commands[a.id] ?? '';
    }}/>
    {a.command_fails && <span class="ag-note" title={a.command_fails}><Failed>{a.command_fails}</Failed></span>}
  </div>)}</div>;
}

export function EnvironmentsPane() {
  const [opened, setOpened] = useState<string>();
  const [adding, setAdding] = useState<boolean | null>(null);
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
  const [removingId, setRemovingId] = useState<TargetId | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  const [removed, setRemoved] = useState<Removed>();
  const sshInput = useRef<HTMLInputElement>(null);

  const reloadList = () => {
    setLoadFailed(false);
    void loadEnvironments()
      .then(saved => setAdding(current => current ?? saved.length === 0))
      .catch(() => setLoadFailed(true));
  };

  useEffect(() => {
    reloadList();
  }, []);

  useEffect(() => {
    if (!adding) return;
    let current = true;
    setDiscovering(true);
    setDiscoverError('');
    void discoverEnvironments()
      .then(items => { if (current) setDiscovered(items); })
      .catch((e: unknown) => { if (current) setDiscoverError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (current) setDiscovering(false); });
    return () => { current = false; };
  }, [adding, discoveryAttempt]);

  const toggleAdd = () => {
    const next = !adding;
    setAdding(next);
    setAddError('');
    setManualError('');
    if (!next) setManualOpen(false);
  };

  const all = envStore.allEnvironments();
  const savedSigs = new Set(envStore.environments.map((e) => hopsSignature(e.hops)));
  const visibleFound = discovered.filter((d) => !savedSigs.has(hopsSignature(d.hops)));

  const pickDiscovered = async (item: DiscoveredEnvironment) => {
    const sig = hopsSignature(item.hops);
    if (addingSig) return;
    setAddingSig(sig);
    setAddError('');
    try {
      await addEnvironment(item.name, item.hops);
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
      await addEnvironment(name, [{ kind: 'ssh', host: checked.host }]);
      setSshText('');
      setManualOpen(false);
    } catch (e) {
      setManualError(e instanceof Error ? e.message : String(e));
    } finally {
      setManualBusy(false);
    }
  };

  const startRemove = (id: TargetId) => {
    setRemovingId(id);
    setRemoveError('');
  };

  const cancelRemove = () => {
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

  const removingEnv = removingId ? envStore.environmentById(removingId) : undefined;

  return (
    <div class="env-pane" data-env-pane>
      {loadFailed && (
        <FailedRow keys={<ActionKey type="button" class="btn" onClick={reloadList}>Read environments again</ActionKey>}>
          Align52 could not read environments.
        </FailedRow>
      )}
      <div class="env-row env-head" aria-hidden="true">
        <span />
        <span>Environment</span>
        <span class="env-col-kind">Kind</span>
        <span class="env-col-addr">Address</span>
        <span class="env-col-state">State</span>
      </div>
      <div class="env-list kit-tone-rows" role="list" aria-label="Environments">
        {all.map((env) => {
          const addr = environmentAddress(env, envStore.environments);
          const kind = environmentKind(env);
          const state = environmentStateLabel(env);
          const local = env.id === LOCAL_TARGET;
          const isRemoving = removingEnv?.id === env.id;
          return (
            <div key={env.id} class="env-item" role="listitem" data-env-id={env.id}>
              {!isRemoving ? (
                <RowSurface class="env-row">
                  {!local && !env.sandbox ? <ActionKey type="button" rank="quiet" square class="ib" aria-label={`Agents on ${env.name}`} aria-expanded={opened === env.id}
                    onClick={() => setOpened(opened === env.id ? undefined : env.id)}><I n="chev"/></ActionKey> : <EnvironmentMark env={env} />}
                  {env.id === envStore.activeTarget ? <span class="env-name" title={env.name}>{env.name}</span> :
                    <button class="env-name" title={`Connect this window to ${env.name}`} onClick={() => void selectEnvironment(env.id, true).catch(fail)}>{env.name}</button>}
                  <span class="env-kind env-col-kind">{kind}</span>
                  <span class="env-addr env-col-addr mono" title={addr}>{addr}</span>
                  <span class="env-state env-col-state">{state}</span>
                  {!local && (
                    <ActionKey rank="quiet" square
                      type="button"
                      class="ib env-rm"
                      aria-label={env.sandbox ? `End ${env.name}` : `Remove ${env.name}`}
                      title={env.sandbox ? `End ${env.name}` : `Remove ${env.name}`}
                      onClick={(e) => { taking(e); startRemove(env.id); }}
                    >
                      <I n="x" />
                    </ActionKey>
                  )}
                </RowSurface>
              ) : (
                <div class="env-removal" role="region" aria-label={`Removing ${env.name}`} data-removing-env={env.id}>
                  <div class="env-removal-main">
                    <span class="env-removal-id">
                      <EnvironmentMark env={env} />
                      <span class="env-name">{env.name}</span>
                      <span class="env-addr mono" title={addr}>{addr}</span>
                    </span>
                    <span class="env-removal-tail">
                      <span class="env-removal-note">
                        {env.sandbox
                          ? `Ending ${env.name} stops its container. Unkept changes wait in its diff.`
                          : `Remote files and sessions stay on ${env.name}.`}
                      </span>
                      <span class="env-removal-acts">
                        <ActionKey type="button" class="btn" disabled={removeBusy} onClick={cancelRemove}>
                          {env.sandbox ? 'Keep running' : 'Keep connection'}
                        </ActionKey>
                        <ActionKey rank="primary" type="button" class="key" disabled={removeBusy} onClick={() => void confirmRemove(env)}>
                          {env.sandbox ? `End ${env.name}` : `Remove ${env.name} connection`}
                        </ActionKey>
                      </span>
                    </span>
                  </div>
                  {removeError && <Failed class="env-removal-err">{removeError}</Failed>}
                </div>
              )}
              {opened === env.id && !isRemoving && <EnvironmentLife env={env} onRemoved={done => { setOpened(undefined); setRemoved(done); }}/>}
              {opened === env.id && !isRemoving && <EnvironmentAgents key={hopsSignature(env.hops)} env={env} close={() => setOpened(undefined)}/>}
            </div>
          );
        })}
      </div>
      {removed && <RemovedFrom done={removed} close={() => setRemoved(undefined)}/>}

      <div class="env-add-group">
        <Key icon={<I n="plus" />} aria-expanded={!!adding} onClick={toggleAdd}>Add environment</Key>
      </div>

      {adding && (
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
                if (next) requestAnimationFrame(() => sshInput.current?.focus());
              }}
            >
              <span>Enter SSH address</span>
              <I n="chev" />
            </button>
            {manualOpen && (
              <div class="env-manual-body">
                <div class="env-manual-inline">
                  <input
                    ref={sshInput}
                    type="text"
                    class="env-ssh-input"
                    aria-label="SSH address"
                    placeholder="user@host"
                    spellcheck={false}
                    autocomplete="off"
                    value={sshText}
                    data-refused={!!manualError || undefined}
                    onInput={(e) => { setSshText(e.currentTarget.value); if (manualError) setManualError(''); }}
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
            )}
          </div>
        </div>
      )}
    </div>
  );
}
