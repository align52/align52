import { Key as ActionKey } from '../kit/key.tsx';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { Project } from '../../../core/proto/protocol.ts';
import type { AgentHealth } from '../../../core/proto/protocol.ts';
import { RolloutPane, SignInPane } from './remote-pane.tsx';
import { useEnvironmentAgents } from './environment-agents.ts';
import { Field, Key as Press, Mark } from '../kit/index.ts';
import { I, Key, madeAt } from '../ui.tsx';
import { shortcut, spell, tip } from '../keys.ts';
import { takeWindowRequest } from '../page.ts';
import { LOCAL_TARGET, uuid7 } from '../client.ts';
import { LOCAL_ENVIRONMENT, envStore } from './environments.ts';
import { SANDBOX_TARGET, hasSandboxImage, sandboxChoiceForProject, sandboxNetworkLabel } from './sandbox.ts';
import { USES_KEY, usesKey } from './sandbox-key.ts';
import { useKeyKept } from './sandbox-key.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import { MenuChip } from './form.tsx';
import { EffortSlider, ModelChip, useSessionChoice } from './session-controls.tsx';
import type { SessionPick } from './session-choice.ts';
import { agentName, call, fail, projectHistoryKey, records, startAgent, startRemoteSession, startSandboxSession, runs, sendTo, show, shownElsewhere, ui } from './model.ts';

const leaf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

// A detached plan has no terminals. Its owning workspace consumes the one-use
// request and starts the session the New session sheet asked for.
const requestPrefix = 'align52.newSession.';
/** `useKey`: the sheet showed that this sandbox uses the kept key (sandbox-key.ts `keyMark`); only then may it. */
type Request = {project?: string; agent: string; pick?: SessionPick; prompt?: string; target?: string; useKey?: boolean};
export const standaloneSession = new URLSearchParams(location.search).has('session-sheet');

function startSelection({project, agent, pick, prompt = '', target, useKey = false}: Request) {
  const folder = project ? records.projects.get(project) : undefined;
  if (target === SANDBOX_TARGET && folder) return startSandboxSession(folder, agent, pick, prompt, useKey === true);
  if (target && (target !== LOCAL_TARGET || target !== records.activeTarget)) return startRemoteSession(folder, agent, target, pick, prompt);
  if (folder && runs(records.agents.get(agent))) return startProjectSession(folder, agent, pick, prompt);
}

async function startFromSheet(request: Request) {
  if (!standaloneSession) return startSelection(request);
  // The prompt lives only in the two windows. The host routes an opaque ticket,
  // including when it must first reconnect the main workspace to the local core.
  const ticket = uuid7(), channel = new BroadcastChannel(requestPrefix + ticket);
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(() => reject(new Error('The workspace did not receive the new session.')), 15000);
      channel.onmessage = ({data}) => {
        if (data === 'ready') channel.postMessage(request);
        if (data === 'received') { clearTimeout(timeout); resolve(); }
      };
      void call('host.show', {surface:'workspace', at:'sheet-start:' + ticket}).catch(error => {
        clearTimeout(timeout); reject(error);
      });
    });
  } finally { channel.close(); }
}

export function receiveSheet(ticket: string) {
  const channel = new BroadcastChannel(requestPrefix + ticket);
  const timeout = window.setTimeout(() => channel.close(), 15000);
  channel.onmessage = ({data}: MessageEvent<Request>) => {
    clearTimeout(timeout);
    channel.postMessage('received');
    channel.close();
    void Promise.resolve(startSelection(data)).catch(fail);
  };
  channel.postMessage('ready');
}

export async function receiveSession(request: string) {
  await startSelection(await takeWindowRequest<Request>(requestPrefix + request));
}

async function startProjectSession(project: Project, agent: string, pick?: SessionPick, prompt = '') {
  if (!project.open) await call('project.add', {id: project.id, folder: project.folder});
  if (shownElsewhere(project.id)) {
    const request = uuid7(), key = requestPrefix + request, at = 'new-session:' + request;
    localStorage.setItem(key, JSON.stringify({project:project.id, agent, pick, prompt} satisfies Request));
    try {
      await sendTo(project.id, undefined, at);
    } catch (error) {
      localStorage.removeItem(key);
      throw error;
    }
    return;
  }
  show(project.id);
  await startAgent(project.id, agent, undefined, pick, prompt);
}

/** The projects a session can start in, the one in view (or the last one) first, then by last use. */
function projectsByUse() {
  const projects = [...records.projects.values()].filter(p => p.kind === 'folder' && p.available);
  const used = new Map(projects.map(p => [p.id, Number(localStorage.getItem(projectHistoryKey('align52.visited.' + p.id)))]));
  for (const card of records.cards.values()) {
    if (card.project_id && card.used) used.set(card.project_id, Math.max(card.used, used.get(card.project_id) ?? 0));
  }
  for (const session of records.sessions.values()) {
    used.set(session.project_id, Math.max(madeAt(session.id), used.get(session.project_id) ?? 0));
  }
  const front = projects.some(p => p.id === ui.view) ? ui.view : localStorage.getItem(projectHistoryKey('align52.lastProject'));
  projects.sort((a,b) => Number(b.id === front) - Number(a.id === front) || (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0) || a.name.localeCompare(b.name));
  return projects;
}

/** The agents that can start here, the one started last first. */
function agentsByUse(inventory: AgentHealth[]) {
  const lastStarted = new Map<string, number>();
  for (const s of records.sessions.values()) lastStarted.set(s.agent, Math.max(lastStarted.get(s.agent) ?? 0, madeAt(s.id)));
  const lastAgent = localStorage.getItem('align52.lastSessionAgent');
  if (lastAgent) lastStarted.set(lastAgent, Math.max(lastStarted.get(lastAgent) ?? 0, Number(localStorage.getItem('align52.lastSessionTime'))));
  return inventory.filter(runs).sort((a,b) =>
    (lastStarted.get(b.id) ?? 0) - (lastStarted.get(a.id) ?? 0) || agentName(a.id).localeCompare(agentName(b.id)));
}

/** “New session”: the sheet of Send to agent's family. Nothing starts before its main key. */
function SessionSheet({close}: {close: () => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const projects = projectsByUse();
  const [picked, pick] = useState(() => projects[0]?.id ?? '');
  const project = projects.find(p => p.id === picked) ?? projects[0];
  const saved = envStore.environments.filter(e => !e.sandbox);
  const hasSandbox = records.activeTarget === LOCAL_TARGET && hasSandboxImage(project);
  const environments = [LOCAL_ENVIRONMENT, ...(hasSandbox ? [sandboxChoiceForProject(project!)] : []), ...saved];
  const [pickedEnv, pickEnv] = useState(envStore.selectedNewSessionTarget);
  const target = environments.find(e => e.id === pickedEnv)?.id ?? records.activeTarget;
  const pickedEnvironment = environments.find(e => e.id === target);
  const onTarget = target === records.activeTarget;
  const remote = target !== LOCAL_TARGET && target !== SANDBOX_TARGET;
  const inventory = useEnvironmentAgents(remote ? target : undefined);
  const rollout = remote && !inventory.agents ? envStore.rollouts.get(target) : undefined;
  const challenge = remote ? envStore.prompts.get(target) : undefined;
  const agents = agentsByUse(remote ? inventory.agents ?? [] : [...records.forTarget(target === SANDBOX_TARGET ? LOCAL_TARGET : target).agents.values()]);
  const [chosen, choose] = useState(() => agents[0]?.id ?? '');
  const agent = agents.some(a => a.id === chosen) ? chosen : agents[0]?.id ?? '';
  const [prompt, write] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const selection = useSessionChoice(agent, undefined, onTarget);
  // A sandbox that would get the person's kept key says so here, before the start (sandbox-key.ts `usesKey`).
  const network = target === SANDBOX_TARGET ? pickedEnvironment?.sandbox_network : undefined;
  const keyed = usesKey(agent, network, useKeyKept(usesKey(agent, network, true)));
  const ready = !!agent && (!!project || !onTarget);
  const action = !ready ? 'Start' : prompt.trim() ? `Start ${agentName(agent)} and send` : `Start ${agentName(agent)}`;
  const start = () => {
    if (!ready || sending) return;
    // The key is used only when the line above said so: `keyed` is what this sheet shows now.
    const request = {project:project?.id, agent, target, pick:onTarget ? selection.args : selection.picked, prompt:prompt.trim() ? prompt : '', useKey:keyed};
    if (standaloneSession) {
      setSending(true);
      void startFromSheet(request).then(close, reason => { setSending(false); setError(reason instanceof Error ? reason.message : String(reason)); });
    }
    else { close(); void startFromSheet(request).catch(fail); }
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    promptReady();
    const fit = standaloneSession ? new ResizeObserver(() => {
      void call('host.window', {do:'fit-session', height:Math.ceil(el.getBoundingClientRect().height)}).catch(fail);
    }) : undefined;
    fit?.observe(el);
    return () => {
      fit?.disconnect();
      const hadFocus = el.contains(document.activeElement);
      el.close();
      if (hadFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} id="session-sheet" class="kit-compose session-sheet" aria-label="New session"
    onCancel={e => { e.preventDefault(); close(); }}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing) { e.preventDefault(); close(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); start(); }
    }}>
    {!agents.length && environments.length === 1 ? <p class="session-message">No agent command found on this machine</p> :
      !project && environments.length === 1 ? <p class="session-message">No project available</p> : null}
      {project && <header><span class="session-project"><MenuChip name="Project" menuClass="session-projects" value={project.id} choose={pick}
        options={projects.map(p => ({value:p.id, label:p.name, content:<span class="session-entry"><span>{p.name}</span>{leaf(p.folder) !== p.name && <small>{leaf(p.folder)}</small>}</span>}))}/></span></header>}
      {environments.length > 1 && <div class="session-environment"><MenuChip name="Environment" value={target}
        label={pickedEnvironment?.sandbox ? undefined : pickedEnvironment?.name} mark={pickedEnvironment && !pickedEnvironment.sandbox && <EnvironmentMark env={pickedEnvironment}/>}
        choose={id => { pickEnv(id); envStore.selectedNewSessionTarget = id; }}
        options={environments.map(e => ({value:e.id,label:e.name,content:<span class="session-entry"><EnvironmentMark env={e}/>{e.name}
          {e.sandbox && e.sandbox_network && <small>{sandboxNetworkLabel(e.sandbox_network)}</small>}</span>}))}/></div>}
      {challenge ? <SignInPane prompt={challenge}/> : rollout ? <RolloutPane rollout={rollout} onRetry={inventory.retry}
        onChooseEnvironment={() => pickEnv(LOCAL_TARGET)}/> : keyed ? <p class="session-message">{USES_KEY}</p> :
        remote && !inventory.agents && !inventory.error && <p class="session-message">Checking agents on {envStore.environmentById(target)?.name}…</p>}
      {remote && inventory.agents && !agents.length && <p class="session-message">{inventory.agents.find(a => !a.installed && a.command_fails)?.command_fails || `No available agents on ${envStore.environmentById(target)?.name}.`}</p>}
      <div class="kit-raster"/>
      <Field hint="Prompt" lines value={prompt} onInput={write}/>
      <div class="kit-raster"/>
      {!!agents.length && <div class="kit-destination">
        <MenuChip name="Agent" value={agent} label={agentName(agent)} mark={<Mark maker={agent}/>} choose={choose}
          options={agents.map(a => ({value:a.id, label:agentName(a.id), content:<span class="session-entry"><Mark maker={a.id}/><span>{agentName(a.id)}</span></span>}))}/>
        <ModelChip selection={selection}/>
      </div>}
      {!!agent && <EffortSlider key={agent} selection={selection}/>}
    {(error || inventory.error) && <p role="alert">{error || inventory.error}</p>}
    <footer><Press rank="quiet" cap="esc" onClick={close}>Close</Press>
      {ready && <Press rank="primary" disabled={sending} cap={spell('⌘↩')} aria-label={action} onClick={start}>{action}</Press>}</footer>
  </dialog>;
}

let requested = false;
let pending: ((field: HTMLTextAreaElement) => void) | undefined;
function promptReady() {
  const field = document.querySelector<HTMLTextAreaElement>('#session-sheet textarea');
  if (!field) return false;
  field.focus();
  requested = false;
  const ready = pending;
  pending = undefined;
  ready?.(field);
  return true;
}
export function openSessionPrompt(ready?: (field: HTMLTextAreaElement) => void) {
  requested = true;
  pending = ready;
  if (!promptReady()) window.dispatchEvent(new Event('align52-new-session'));
}
export function NewSession({keyVisible = true}: {keyVisible?: boolean}) {
  const [open, setOpen] = useState(standaloneSession);
  useLayoutEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener('align52-new-session', show);
    if (requested) show();
    return () => window.removeEventListener('align52-new-session', show);
  }, []);
  useLayoutEffect(() => { if (ui.sheet && !standaloneSession) setOpen(false); }, [ui.sheet]);
  return <>{keyVisible && <ActionKey type="button" class="newt" aria-label="New session" aria-haspopup="dialog" aria-expanded={open}
    aria-controls={open ? 'session-sheet' : undefined} aria-keyshortcuts={shortcut('⌘N')} title={tip('New session', '⌘N')}
    onMouseDown={e => e.preventDefault()} onClick={() => {
      if (open) document.querySelector<HTMLTextAreaElement>('#session-sheet textarea')?.focus();
      else setOpen(true);
    }}><I n="plus"/><span class="new-session-label">New session</span><Key k="⌘N"/></ActionKey>}
    {open && <SessionSheet close={() => standaloneSession ? void call('host.window', {do:'close'}).catch(fail) : setOpen(false)}/>}</>;
}
