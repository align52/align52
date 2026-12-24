import { inventoryChanges, connecting as connections, draftRoutes } from './session-updates.ts';
import { PlaceBox, PlaceKey, placeHeading, placeRows } from './place-key.tsx';
import { keyFace, useKeyInk } from '../kit/key.tsx';
import { createPortal } from 'preact/compat';
import { draftWordmark, prepareWordmark, prepareMarks } from '../wordmark.tsx';
import { fieldCellsImage } from '../kit/dither.ts';
import { prepareTide } from './tide-room.tsx';
import { idle } from '../frame.ts';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Project, AgentHealth } from '../../../core/proto/protocol.ts';
import { RolloutPane, SignInPane, StartStages } from './remote-pane.tsx';
import { prepareKeyFaces, prepareKeyInk, relabelKey } from '../kit/key-ink.ts';
import { commandFailure, shortFailure, useEnvironmentAgents } from './environment-agents.ts';
import { UpdateLine, updateInTerminal, useUpdates, useVersions } from './agent-update.tsx';
import { updateMark, updateSpeaks, updateWords } from './agent-updates.ts';
import { Field, Key as Press, Mark } from '../kit/index.ts';
import { motionAllowed } from '../motion/timing.ts';
import { plainGlyph, keyIcon, I, Key, madeAt } from '../ui.tsx';
import { shortcut, spell, tip } from '../keys.ts';
import { windowRevision, connectionTarget, redraw, takeWindowRequest } from '../page.ts';
import { LOCAL_TARGET, uuid7 } from '../client.ts';
import { cycleTab, usePicker, type PickerPlacement } from '../picker.ts';
import { memberOf } from './project-members.ts';
import { pageLive } from './target-pages.ts';
import { VACANT, selectedPane, paneOf, type Pane } from './layout.ts';
import { destinations, destination as lastDestination, machineStep, tabPlace, type TabPlace, type PlaceRef, type ProjectMachine } from './places.ts';
import { drafts, retarget, openingPlace, placeKey, sandboxLabel, sheetShortcut, startLabel, stripMenu } from './new-session-state.ts';
import { envStore, missingCommand, rolloutErrorMessage } from './environments.ts';
import { ANY_SANDBOX, SANDBOX_TARGET, canHaveSandbox, preferredSandboxImage, sandboxWay, type RuntimeSaid } from './sandbox.ts';
import { SANDBOX_KEY, SandboxDeck, SandboxOnItsWay } from './sandbox-start.tsx';
import { EnvironmentMark, keyEnvironmentMark } from './environment-mark.tsx';
import { MenuChip } from './form.tsx';
import { EffortControl } from './effort-control.tsx';
import { EffortSlider, ModelChip, modelChip, effortName, rememberStart, useSessionChoice } from './session-controls.tsx';
import './new-session.css';
import './new-tab.css';
import { launchPick, type SessionPick } from './session-choice.ts';
import { keepVacant, open, workProjectOf, LOOSE, agentName, closeTab, openEmptyTab, setLayout, scratchWorkspaceId, awaitAgentTab, call, fail, layout, workspacePlaces, machineName, placeInFocus, isScratchWorkspace, projectHistoryKey, records, startAgent, startRemoteSession, startSandboxSession, startSandboxSessionIn, runs, sendTo, show, shownElsewhere, ui } from './model.ts';
import { Failed } from '../signs/index.tsx';
import { Shimmer } from '../craft/index.tsx';
import { rememberImage, type OpenedSandbox } from './sandbox-live.ts';
import { DEVICE_PAGE, menuSignInRows, menuSignInWords as words, notSignedInForSandboxes, saidSandboxSignIn, type KeptSignIn } from './sandbox-signin.ts';
import {
  refusesSignIn, beginMenuSignIn, cancelMenuSignIn, hasResumed, menuSignIn, openSignInPage, pastes, retryMenuSignIn, showPaste, submitCode, takeResumed, type MenuSignIn,
} from './sandbox-signin-menu.ts';

// The detached and in-window sheets share this fallback switch.
export const sessionTabs = true;
type Tab = {id:string; project:string; pane:Pane; focused:boolean};
let front: {choose:(place:PlaceRef)=>boolean; step:(direction:1|-1)=>void} | undefined;
export function stepDraft(direction:1|-1) {
  if (!front) return false;
  front.step(direction);
  return true;
}

/** For the head switcher. False means this pane has no editable draft at that address. */
export function retargetDraft(place: PlaceRef) { return front?.choose(place) ?? false; }

const leaf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

// A detached plan has no terminals. Its owning workspace consumes the one-use
// request and starts the session the New session sheet asked for.
const requestPrefix = 'align52.newSession.';
type Request = {destination?: TabPlace; project?: string; agent: string; pick?: SessionPick; prompt?: string; target?: string; image?: string;
  /** A sandbox the agent was just signed in in from the menu: the session starts there. */
  sandbox?: OpenedSandbox;
  /** No session: the agent's update there, in a terminal, where the person can answer what it asks. */
  update?: boolean};
export const standaloneSession = new URLSearchParams(location.search).has('session-sheet');

async function startSelection({destination, project, agent, pick, prompt = '', target, image, sandbox, update}: Request) {
  if (update) return updateInTerminal(destination?.target ?? target ?? LOCAL_TARGET, agent, project && destination ? {project,place:destination} : undefined);
  const folder = project ? records.projects.get(project) : undefined;
  if (target === SANDBOX_TARGET && folder && sandbox) return startSandboxSessionIn(folder, agent, sandbox, pick, prompt, image);
  if (target === SANDBOX_TARGET && folder) return startSandboxSession(folder, agent, pick, prompt, image);
  // Like the tab strip, address the checkout's own core and keep its new tab in the
  // project that asked. A disconnected checkout must never fall back to another folder.
  if (destination && project) {
    if (folder && (shownElsewhere(project) || (destination.target === connectionTarget() && destination.project_id === project))) return startProjectSession(folder, agent, pick, prompt, destination);
    show(project);
    const id = uuid7();
    const cancel = awaitAgentTab(id, project, selectedPane(layout(project))?.id, undefined, destination);
    try {
      await workspacePlaces(project).startSession(destination, agent, prompt, pick, id);
      rememberStart(agent);
      return;
    } catch (error) {
      cancel();
      throw error;
    }
  }
  if (!destination && target && (target !== LOCAL_TARGET || target !== connectionTarget())) return startRemoteSession(folder, agent, target, pick, prompt);
  if (runs(records.agents.get(agent))) {
    if (folder) return startProjectSession(folder, agent, pick, prompt);
    if (project === LOOSE) {
      show(LOOSE);
      return startAgent(LOOSE, agent, undefined, pick, prompt);
    }
  }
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

async function startProjectSession(project: Project, agent: string, pick?: SessionPick, prompt = '', destination?: TabPlace) {
  if (project.kind === 'folder' && !project.open) await call('project.add', {id: project.id, folder: project.folder});
  if (shownElsewhere(project.id)) {
    const request = uuid7(), key = requestPrefix + request, at = 'new-session:' + request;
    localStorage.setItem(key, JSON.stringify({project:project.id, agent, pick, prompt, destination} satisfies Request));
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

/** The projects a session can start in, the one in view (or the last one) first, then by last use, with Scratch last. */
function projectsByUse(): Project[] {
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
  const scratch: Project = [...records.projects.values()].find(p => p.kind === 'scratch') ?? {
    id: LOOSE,
    rev: 0,
    name: 'Scratch',
    folder: '',
    kind: 'scratch',
    color: '',
    git: false,
    isolate: 'never',
    open: true,
    available: true,
  };
  return [...projects, scratch];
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

/** What was last said of the runtime sandboxes start on here, also before this window opened, and of the sign-ins agents
 *  keep for them: the next draft's first frame. Before a first answer a sandbox counts as possible, since its start asks
 *  the same runtime. */
const RUNTIME_SAID = 'align52.sandboxRuntime';
let runtime: RuntimeSaid | undefined, keptSaid: KeptSignIn[] | undefined;
try { runtime = JSON.parse(localStorage.getItem(RUNTIME_SAID) ?? 'null') ?? undefined; } catch { /* Asked again anyway. */ }
/** Two questions, one process each, and the second only of a runtime that answers. They are asked when a New tab or the
 *  sheet opens on a folder a sandbox can be made from, when another is chosen and when the window comes back. Drafts side
 *  by side share them, and no timer asks. */
let asking: Promise<void> | undefined;
function askRuntime() {
  return asking ??= (async () => {
    const said = await call('host.sandbox_runtime', {}).catch(() => undefined);
    runtime = said && {runtime:said.runtime, running:said.running};
    if (!said?.runtime || said.running === false) return;
    const answer = await call('host.sandbox_signins', {runtime:said.runtime}).catch(() => undefined);
    // It stopped in between: nothing is known of the sign-ins, and least of all that there are none.
    if (answer?.kept === null) runtime = {runtime:said.runtime, running:false};
    keptSaid = Array.isArray(answer?.kept) ? answer.kept : undefined;
  })().finally(() => {
    asking = undefined;
    try { if (runtime) localStorage.setItem(RUNTIME_SAID, JSON.stringify(runtime)); } catch { /* The next window asks. */ }
  });
}
const heard = () => ({runtime, kept:keptSaid});

// Scratch and a recent closed project have no live project member yet. All existing checkouts come from Places, a
// sandbox that runs among them. One that does not exist yet is no place: the deck starts it.
function menuPlaces(project: Project, machines:ProjectMachine[]): TabPlace[] {
  if (project.kind === 'scratch') return envStore.allEnvironments().filter(e => !e.sandbox)
    .map(e => ({target:e.id, project_id:project.id, checkout:''}));
  const rows = machines.flatMap(m => m.places.map(tabPlace));
  if (!project.open) rows.push(memberOf(connectionTarget(), project));
  return rows;
}

// The host returns the new service id before the project map and its /work
// subscription necessarily arrive. Never substitute another sandbox.
async function linkedSandbox(project:string, target:string, id?:string) {
  const end = Date.now() + 180_000;
  do {
    const place = workspacePlaces(project).read().machines.flatMap(m => m.places)
      .find(p => p.target === target && (!id || id === p.project_id) && p.live);
    if (place) return tabPlace(place);
    const rollout = envStore.rollouts.get(target);
    if (rollout?.phase === 'failed') throw Error(rollout.code || 'Sandbox unavailable');
    await new Promise(resolve => setTimeout(resolve,100));
  } while (Date.now() < end);
  throw Error('The sandbox did not connect.');
}

type Placement = (align?: 'start' | 'center' | 'end') => PickerPlacement;

function PlaceChip({project, places, place, choose, locked, placement}: {
  project:Project; places:TabPlace[]; place:TabPlace; choose:(place:TabPlace)=>void; locked:boolean; placement:Placement;
}) {
  const rows = placeRows(project.id,place,places);
  const current = rows.find(row=>row.selected);
  const options = rows.map(row => {
    const {value,target,name,title,doing,box,agents} = row;
    const label = [name,title,doing].filter(Boolean).join(', ');
    return {
      value, group:target, heading:placeHeading(row),
      label, ariaLabel:[label,...agents.map(a => a ? agentName(a,target) : 'Terminal')].join(', '),
      content:<span class="session-folder">{box ? <PlaceBox doing={doing}/> : <span title={title}>{title}</span>}
        <span>{row.selected && <I n="check"/>}</span>
        <span class="session-running">{agents.map(a => a ? <Mark key={a} maker={a}/> : <I n="term"/>)}</span>
      </span>,
    };
  });
  return <MenuChip name="Machine and folder" menuClass="session-folders" value={current?.value ?? ''} placement={placement()}
    locked={locked || (rows.length === 1 && !!current)}
    mark={<span class="machine">{current?.env && <EnvironmentMark env={current.env}/>}{current?.name ?? machineName(place.target)}</span>}
    face={current?.box ? <PlaceBox doing={current.doing}/> : undefined} label={current?.path ?? place.checkout} options={options} choose={key => {
      const row = rows.find(r=>r.value===key);
      if (row) choose(row.place);
    }}/>;
}

type Selection = ReturnType<typeof useSessionChoice>;

function EffortMenu({selection, anchor, close, placement, keyboard}: {
  keyboard: boolean;
  selection: Selection; anchor: HTMLButtonElement; close: (restore:boolean) => void; placement: PickerPlacement;
}) {
  const panel = usePicker(() => anchor, close, true, false, placement);
  useLayoutEffect(() => {
    const slider = panel.current!.querySelector<HTMLElement>('[role=slider]')!;
    if (!keyboard) slider.dataset.pointer = '';
    slider.focus({preventScroll:true, focusVisible:keyboard});
  }, []);
  return <div id="session-levels" ref={panel} data-picker popover="manual" class="surface-menu session-levels"
    role="group" aria-label="Effort" onPointerUp={e => {
      if (e.button === 0 && (e.target as Element).closest('[role=slider]')) close(true);
    }} onKeyDown={e => {
      if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); close(true); }
    }}>
    <EffortSlider selection={selection}/>
  </div>;
}

function EffortChip({selection, placement}: {selection: Selection; placement: PickerPlacement}) {
  const button = useRef<HTMLButtonElement>(null);
  const [expanded, expand] = useState(false);
  const keyboard = useRef(false);
  const close = (restore: boolean) => { expand(false); if (restore) button.current?.focus(); };
  return <>
    <Press ref={button} class="surface-chip session-effort" aria-label="Effort" aria-expanded={expanded}
      aria-controls={expanded ? 'session-levels' : undefined} onMouseDown={e => e.preventDefault()}
      onClick={e => { keyboard.current = e.detail === 0; expanded ? close(true) : expand(true); }}
      onKeyDown={e => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); keyboard.current = true; expand(true); }
      }}>
      <span class="choice-name">{selection.effort ? effortName(selection.effort) : 'Effort'}</span><I n="chev-down"/>
    </Press>
    {expanded && button.current && <EffortMenu keyboard={keyboard.current} selection={selection} anchor={button.current} placement={placement} close={close}/>}
  </>;
}

/** “New session”: the sheet of Send to agent's family. Nothing starts before its main key. With Environment “Sandbox”
 *  and an agent not signed in for sandboxes, its key signs the agent in here first (sandbox-signin-menu.ts): the
 *  prompt and the choices stay in view, locked, and the states take the keys' place. */
export function SessionComposer({close, tab}: {close: () => void; tab?: Tab}) {
  const draft = tab && drafts.get(tab.project, tab.id);
  const surface = useRef<HTMLElement>(null);
  const [head, mountHead] = useState<HTMLElement | null>(() =>
    tab?.focused ? document.querySelector<HTMLElement>('.draft-head') : null);
  useLayoutEffect(() => {
    mountHead(tab?.focused ? document.querySelector('.draft-head') : null);
  }, [tab?.focused]);
  const dialog = useRef<HTMLDialogElement>(null);
  // A start the agent refused in its sandbox opens the menu again with what was asked for.
  const [resumed] = useState(takeResumed);
  const projects = useMemo(projectsByUse, [windowRevision]);
  const [initial] = useState(() => draft ? {project:draft.project, place:draft.destination} : takeInitial());
  const [picked, pick] = useState(() => {
    const want = initial.project;
    if (resumed?.project.id) return resumed.project.id;
    if (want) return projects.find(p => p.id === want || (isScratchWorkspace(want) && p.kind === 'scratch'))?.id ?? projects[0]?.id ?? '';
    if (isScratchWorkspace(ui.view)) return projects.find(p => p.kind === 'scratch')?.id ?? projects[0]?.id ?? '';
    return projects[0]?.id ?? '';
  });
  const project = projects.find(p => p.id === picked) ?? projects[0], chosenProject = project;

  const [said, hear] = useState(heard);
  const [signing, showSignIn] = useState(menuSignIn.get);
  const signIn = signing?.draft === draft ? signing : undefined;
  useEffect(() => menuSignIn.listen(showSignIn), []);
  const [busy, setSending] = useState(false);
  const locked = !!signIn || !!draft?.sending || busy;
  const [pickedImages, setPickedImages] = useState<Record<string, string>>(() => resumed ? {[resumed.project.id]: resumed.image} : draft?.images ?? {});

  const chooseSandboxImage = (image: string) => {
    if (project) setPickedImages(prev => ({ ...prev, [project.id]: image }));
  };
  const routed = tab && tab.project === picked && !resumed ? layout(picked).places?.[tab.id] : undefined;
  const [focus, setFocus] = useState<TabPlace>(() => {
    const current = placeInFocus(picked, tab?.pane);
    return openingPlace(current, routed ? undefined : initial.place, resumed && memberOf(LOCAL_TARGET, resumed.project));
  });
  // Layout owns this tab's address, including a retarget arriving from
  // another window. Keep a draft aimed at a different project independent.
  useLayoutEffect(() => {
    if (!tab || tab.project !== picked || resumed || locked) return;
    const sync = (project: string) => {
      if (project !== picked || !layout(project).places?.[tab.id]) return;
      const next = placeInFocus(project, tab.pane);
      setFocus(was => placeKey(was) === placeKey(next) && was.checkout === next.checkout ? was : next);
    };
    if (routed && (routed.target !== focus.target || routed.project_id !== focus.project_id || routed.checkout !== focus.checkout)) sync(picked);
    return draftRoutes.listen(sync);
  }, [tab?.project, tab?.id, picked, locked, routed?.target, routed?.project_id, routed?.checkout]);
  const service = workspacePlaces(picked);
  // Address, target eligibility and menus must describe the same snapshot.
  const machines = destinations(service.read());
  const places = project ? menuPlaces(project, machines) : [];
  const destination = places.find(p => placeKey(p) === placeKey(focus));
  const route = destination && workspacePlaces(picked).route(destination);
  const target = focus.target;
  const [, refreshInventory] = useState(0);
  useLayoutEffect(() => {
    const changed = (id:string) => {
      if (id === target) refreshInventory(n => n+1);
    };
    const stop = inventoryChanges.listen(changed);
    const stopConnection = connections.listen(changed);
    return () => { stop(); stopConnection(); };
  },[target]);
  // What a new sandbox is made from: the chosen folder, or the one the chosen sandbox was made from.
  const inSandbox = envStore.environmentById(target);
  const boxMachine = machines.find(m => m.id === (route?.machine ?? target));
  const source = !route?.sandbox ? destination :
    boxMachine?.places.find(p => p.target === boxMachine.id && p.project_id === (inSandbox?.sandbox_source ?? inSandbox?.sandbox_project_id));
  const folder = source && (records.forTarget(source.target).projects.get(source.project_id) ?? project);
  const boxHere = source?.target === LOCAL_TARGET && connectionTarget() === LOCAL_TARGET;
  const [, update] = useState(0);
  // The one place asked whether a sandbox can start from it, or none.
  const asks = source && canHaveSandbox(folder) && (boxHere || boxMachine?.live) ? placeKey(source) : undefined;
  useEffect(() => {
    if (!asks || !source) return;
    let live = true;
    const ask = () => {
      if (!boxHere) return void service.checkSandbox(source.target).then(changed => { if (live && changed) update(n => n+1); });
      void askRuntime().then(() => {
        if (live) hear(was => JSON.stringify(was) === JSON.stringify(heard()) ? was : heard());
      });
    };
    ask();
    window.addEventListener('focus', ask);
    return () => { live = false; window.removeEventListener('focus', ask); };
  }, [picked, asks, boxHere]);
  const image = envStore.environmentById(target)?.sandbox_image;
  const sandboxImage = pickedImages[picked] || image || preferredSandboxImage(project);
  const choosePlace = (next: TabPlace) => {
    if (locked) return;
    setFocus(tabPlace(next));
    if (tab && picked === tab.project && workspacePlaces(picked).route(next)) {
      setLayout(picked, l => retarget(l, tab.id, next));
    }
    setError('');
  };
  useLayoutEffect(() => {
    if (!tab?.focused) return;
    const change = (ref:PlaceRef) => {
      const match = places.find(p => p.target === ref.target && p.project_id === ref.project_id);
      if (!match || locked) return false;
      choosePlace(match);
      return true;
    };
    const active = {choose:change,step:stepPlace};
    front = active;
    return () => { if (front === active) front = undefined; };
  });
  const stepPlace = (direction:1|-1) => {
    const from = route?.machine ?? target;
    const next = machineStep(machines,from,direction);
    const to = next && lastDestination(next);
    if (to) retargetDraft(to.place);
    else if (project?.kind === 'scratch' && places.length > 1) {
      const at = places.findIndex(p=>p.target===from);
      retargetDraft(places[(at+direction+places.length)%places.length]!);
    }
  };
  const chooseProject = (id: string) => {
    if (id === picked) return;
    pick(id);
    const next = projects.find(p => p.id === id)!;
    const place = memberOf(connectionTarget(), next);
    setFocus(place);
    if (tab && id === tab.project) setLayout(id,l => retarget(l,tab.id,place));
    setError('');
  };
  const strip = useRef<HTMLDivElement>(null);
  const placement: Placement = (align = 'start') => (anchor, width) =>
    stripMenu(strip.current!.getBoundingClientRect(), dialog.current!.getBoundingClientRect().top, anchor, width, align);
  // The lists of the composer's foot and of its deck lie over the content at their key, their words under the key's own:
  // below the composer, or right below the key where that is too little room. They never cover the key or the prompt, so a
  // list longer than the pane scrolls whole rows. Only where not even four rows fit does one stand above, or borrow the window.
  const under = (surfaceOf: '.composer' | '.sandbox-deck'): PickerPlacement => (anchor, width, panel) => {
    const pane = surface.current!.getBoundingClientRect(), box = surface.current!.querySelector(surfaceOf)!.getBoundingClientRect();
    const rows = panel.querySelectorAll('button:not([data-folded])');
    const [first, second] = rows as unknown as HTMLElement[];
    // A list may keep its rows apart. The last one has no gap after it.
    const row = second ? second.offsetTop - first!.offsetTop : first!.offsetHeight;
    // A line that stays in sight below the rows takes its height with it.
    const stays = panel.querySelector<HTMLElement>('[data-stays]')?.offsetHeight ?? 0;
    const edge = panel.offsetHeight - panel.clientHeight - (row - first!.offsetHeight) + stays;
    // Rows unfolded later scroll in the box the list opened with.
    const count = Number(panel.dataset.rows ??= String(rows.length)), want = edge + count * row, few = edge + Math.min(stays ? 3 : 4, count) * row;
    const gap = 4, bottom = anchor.top - gap;
    const left = Math.floor(Math.max(box.left, Math.min(anchor.left - 8, box.right - width)));
    panel.style.maxWidth = box.width + 'px';
    if (want <= pane.bottom - box.bottom - gap * 2) return {top:box.bottom + gap, bottom, left, maxHeight:want};
    let low = pane.bottom - anchor.bottom - gap * 2, above = bottom - gap - pane.top;
    if (Math.max(low, above) < few) [low, above] = [innerHeight - anchor.bottom - gap * 2, bottom - gap];
    const up = low < few && above > low, fit = Math.floor(((up ? above : low) - edge) / row);
    return {top:up ? undefined : anchor.bottom + gap, bottom, left, maxHeight:edge + Math.max(1, Math.min(count, fit)) * row};
  };
  const footMenu = under('.composer');
  // In the sheet it stands above its key: there the deck is the lowest thing there is.
  const deckMenu: PickerPlacement = tab ? under('.sandbox-deck') : (anchor, width) =>
    ({bottom:anchor.top - 4, left:Math.min(anchor.left, innerWidth - width - 8), maxHeight:anchor.top - dialog.current!.getBoundingClientRect().top - 12});
  const below: Placement = (align) => (anchor, width) => {
    const paper = surface.current?.querySelector('textarea')?.getBoundingClientRect().top ?? innerHeight;
    return {top:anchor.bottom + 4, bottom:0, left:align === 'end' ? anchor.right - width : anchor.left,
      maxHeight:Math.max(32,paper - anchor.bottom - 12)};
  };
  const onTarget = target === connectionTarget();
  const remote = target !== LOCAL_TARGET;
  const removed = remote && envStore.loaded && !envStore.loadError && !envStore.environmentById(target);
  const inventory = useEnvironmentAgents(remote && destination && !removed ? target : undefined);
  const offline = remote && (removed || !pageLive(target) || (!!route && !route.live));
  const rollout = remote && (!inventory.agents || offline) ? envStore.rollouts.get(target) : undefined;
  const challenge = remote ? envStore.prompts.get(target) : undefined;
  const available = remote ? inventory.agents ?? [...records.forTarget(target).agents.values()] : [...records.forTarget(LOCAL_TARGET).agents.values()];
  const agents = agentsByUse(available);
  const failures = tab ? available.filter(a => a.command_fails && (a.installed || missingCommand(a.command_fails))) : [];
  const [chosen, choose] = useState(() => resumed?.agent ?? draft?.agent ?? agents[0]?.id ?? '');
  const agent = agents.some(a => a.id === chosen) ? chosen : agents[0]?.id ?? '';
  // The native textarea owns editing and selection. Snapshot immediately for
  // a tab switch or a keyboard launch in the same event turn.
  const prompt = useRef(resumed?.prompt ?? draft?.prompt ?? '');
  const startKey = useRef<HTMLButtonElement>(null);
  const textToSend = () => prompt.current.trim() ? prompt.current : '';
  const sending = draft?.sending ?? busy;
  const [sheetError, report] = useState('');
  const error = draft?.error ?? sheetError;
  const setError = (reason:string) => {
    if (!draft) return report(reason);
    if ((draft.error ?? '') === reason) return;
    draft.error = reason;
    redraw();
  };
  const [code, setCode] = useState('');
  // A linked folder already has its own live inventory and preferences. Don't label
  // a remote launch with this computer's defaults or silently substitute a different model.
  const choices = !onTarget && destination ? available.find(a => a.id === agent)?.choices : undefined;
  const defaults = choices && records.forTarget(target).prefs.get('session_defaults');
  const saved = defaults?.id === 'session_defaults' ? defaults.value.find(row => row.agent === agent) : undefined;
  const selection = useSessionChoice(agent, undefined, onTarget, resumed?.pick ? {[resumed.agent]: resumed.pick} : draft?.picks,
    choices?.models.length ? {choices, saved} : tab && remote ? {choices:{models:[],read:0}} : undefined);
  useLayoutEffect(() => {
    if (!draft) return;
    draft.prompt = prompt.current;
    draft.project = picked;
    draft.destination = focus;
    draft.images = pickedImages;
    if (agent) {
      draft.agent = agent;
      draft.picks[agent] = selection.picked;
      if (!chosen) choose(agent);
    }
  }, [picked, focus, pickedImages, agent, selection.picked]);
  const lastPick = useRef(selection.picked);
  useEffect(() => {
    if (error && (lastPick.current.model !== selection.picked.model || lastPick.current.effort !== selection.picked.effort)) setError('');
    lastPick.current = selection.picked;
  }, [selection.picked.model, selection.picked.effort]);
  // A deliberate switch lights the new key and only the capabilities that changed.
  // Never replay it when candidate lists refresh or Full is turned back on.
  const options = useRef<HTMLDivElement>(null);
  const previous = useRef<typeof selection | null>(null);
  const pickAgent = (id: string) => {
    if (id === agent) return;
    previous.current = selection;
    if (error) setError('');
    choose(id);
  };
  useLayoutEffect(() => {
    const before = previous.current, row = options.current!;
    previous.current = null;
    if (tab || !before || !motionAllowed()) return;
    row.dataset.changed = before.effort !== selection.effort || before.levels.join() !== selection.levels.join() ? 'effort' : 'agent';
    const mark = row.querySelector('.surface-chip .kit-mark')?.getAnimations()[0];
    let active = true;
    const clear = () => { if (active) delete row.dataset.changed; active = false; };
    if (mark) void mark.finished.then(clear, clear);
    else clear();
    return clear;
  }, [agent]);
  const checkout = destination && records.forTarget(target).projects.get(destination.project_id);
  // The chosen agent against the person's other machines. One whose update left it unable to start is still spoken of.
  const versioned = available.find(a => a.id === chosen && a.update?.run) ?? available.find(a => a.id === agent);
  useVersions(versioned?.id, target, !!versioned && !offline && (!tab || tab.focused));
  const views = useUpdates(target, available);
  const version = versioned && views[available.indexOf(versioned)];
  const agentMark = (a: AgentHealth) => { const seen = views[available.indexOf(a)]!; return updateMark(seen.state, seen.newer); };
  // While its program is replaced nothing starts it, unless what runs is known to keep its own.
  const replacing = version?.state === 'running' && versioned!.id === agent && !versioned!.update?.keeps_sessions;
  const missing = !destination || (project?.kind === 'folder' && pageLive(target) &&
    (!checkout || !checkout.available || (!checkout.open && !onTarget)));
  const ready = !!agent && !!project && !missing && !inventory.error && !challenge && !rollout && !offline;
  // In a sandbox that runs the agent has said whether it is signed in there: its key signs it in here first.
  const signedOut = (id: string) => !!route?.sandbox &&
    refusesSignIn(id, agents.find(a => a.id === id), envStore.environmentById(target)?.sandbox_network);
  const notSignedIn = signedOut(agent);
  const name = agents.find(a => a.id === agent)?.name ?? agentName(agent);
  const action = notSignedIn ? words.key(name) : startLabel(prompt.current);
  // The composer's other outcome: the same session in a sandbox made for it.
  const way = sandboxWay({folder:project?.kind === 'scratch' ? project : folder, agent:agent ? {id:agent,name} : undefined, here:boxHere, machine:boxMachine?.name ?? '', runtime:boxHere ? said.runtime : boxMachine?.runtime});
  const boxSignsIn = way.can && boxHere && folder?.sandbox_network !== 'none' && notSignedInForSandboxes(agent, said.kept, said.runtime?.runtime, saidSandboxSignIn(agent));
  // Plain Start in a sandbox that runs: its mark stands on the key where the shortcut stood, so that nothing beside it
  // moves, and a reader hears which one it is.
  const inBox = route?.sandbox ? ['In the running sandbox', machines.flatMap(m => m.places).find(p => placeKey(p) === placeKey(focus))?.sessions[0]?.name].filter(Boolean).join(', ') : undefined;
  const boxAction = boxSignsIn ? words.key(name) : sandboxLabel(prompt.current);
  const boxKey = useRef<HTMLButtonElement>(null);
  // A press on the dim key, or its shortcut, brings the fact in the way into sight until the person goes on.
  const [told, tell] = useState(false);
  useLayoutEffect(() => tell(false), [way.why]);
  const write = (value:string) => {
    prompt.current = value;
    if (draft) draft.prompt = value;
    if (tab?.id === VACANT && value && !layout(tab.project).places?.[VACANT]) {
      keepVacant(tab.project, focus);
    }
    if (told) tell(false);
    if (boxKey.current && !boxSignsIn) boxKey.current.setAttribute('aria-label', sandboxLabel(value));
    const key = startKey.current;
    if (!key || notSignedIn) return;
    const label = startLabel(value);
    if (label === key.getAttribute('aria-label')) return;
    // Only the transition across blank changes the key. The tab's key keeps its one word while the person types.
    if (tab) key.setAttribute('aria-label',label);
    // Keep the sheet key's text node, focus, accessible name and optical margins together.
    else relabelKey(key,label);
  };
  const refused = (reason:unknown) => {
    if (draft) { draft.sending = false; draft.making = undefined; }
    setError(reason instanceof Error ? reason.message : String(reason));
  };
  // A local Scratch project has no Places membership. All linked checkouts,
  // including /work, go through the owning project's ordinary launch path.
  const launch = async (place:TabPlace | undefined, pick?:SessionPick) => {
    if (!tab || !draft || !paneOf(layout(tab.project),tab.id)) return;
    draft.sending = true;
    // In a sandbox made for it the deck goes on to say what happens, until the session takes the tab.
    if (draft.making) draft.making = 'session';
    const id = uuid7();
    const sameProject = picked === tab.project;
    const placed = sameProject ? undefined : () => {
      if (paneOf(layout(tab.project),tab.id)) close();
      show(picked);
    };
    const cancel = awaitAgentTab(id, picked, sameProject ? tab.pane.id : selectedPane(layout(picked))?.id,
      placed, place, refused, sameProject ? tab.id : null);
    const text = textToSend();
    try {
      if (place) await workspacePlaces(picked).startSession(place, agent, text, pick, id);
      else await call('thought.capture',{id,project_id:picked,agent,...pick,source:text ? 'sheet' : 'typed',text,strokes:[]});
      rememberStart(agent);
    } catch (reason) { cancel(); refused(reason); }
  };
  const started = async (s: MenuSignIn) => {
    if (draft && tab && !shownElsewhere(picked)) {
      draft.making = 'session';
      try {
        if (s.existingTarget && s.destination) return await launch(s.destination, s.pick);
        if (!s.sandbox) throw Error('Sandbox unavailable');
        const target = s.sandbox.env.id;
        const project_id = await workProjectOf(target);
        await rememberImage(records.projects.get(picked) ?? s.project, s.image);
        const place = await linkedSandbox(picked,target,project_id);
        await launch(place, s.pick);
      } catch (reason) { refused(reason); }
      return;
    }
    if (s.existingTarget && s.destination) {
      await startFromSheet({project:s.project.id,agent:s.agent,target:s.existingTarget,destination:s.destination,pick:s.pick,prompt:s.prompt});
      close();
      return;
    }
    const request: Request = { project: s.project.id, agent: s.agent, target: SANDBOX_TARGET, image: s.image, pick: s.pick, prompt: s.prompt, sandbox: s.sandbox };
    if (standaloneSession) await startFromSheet(request);
    else await startSelection(request);
    close();
  };
  const signInFirst = (existing?:TabPlace, pick = selection.picked, project = chosenProject) => {
    if (!project || sending) return;
    setError('');
    if (menuSignIn.get()) return refused('A sign-in is already in progress.');
    beginMenuSignIn({ draft, existingTarget:existing?.target, destination:existing, project, agent, image: sandboxImage, pick, prompt: textToSend() }, started);
  };
  // A sandbox on another machine: made there, connected, and the session asked for starts in it.
  const [sheetMaking, setMaking] = useState<'sandbox'>();
  const makeSandbox = (machine:string, source:TabPlace, pick:SessionPick, request:Request) => {
    if (!project) return;
    if (draft) { draft.sending = true; draft.making = 'sandbox'; redraw(); }
    else { setSending(true); setMaking('sandbox'); }
    setError('');
    void service.createSandbox(machine, {kind:'sandbox',image:sandboxImage,source,agent}).then(async ({sandbox}) => {
      if (tab && !paneOf(layout(tab.project),tab.id)) return;
      const place = await linkedSandbox(picked,sandbox);
      if (!tab && !dialog.current?.open) return;
      choosePlace(place);
      const health = records.forTarget(sandbox).agents.get(agent);
      if (refusesSignIn(agent,health,project.sandbox_network)) {
        if (draft) { draft.sending = false; draft.making = undefined; }
        else { setSending(false); setMaking(undefined); }
        return signInFirst(place,pick);
      }
      if (tab && !shownElsewhere(picked)) return launch(place,pick);
      await startFromSheet({...request,target:sandbox,destination:place});
      close();
    }).catch(reason=>{ setSending(false); setMaking(undefined); refused(reason); });
  };
  const picks = () => {
    const resolved = onTarget ? {pick:selection.args} : launchPick(choices, saved, selection.picked);
    if ('missing' in resolved) {
      setError(`${name} has not offered the selected ${resolved.missing} on ${machineName(target)}.`);
      return;
    }
    return resolved.pick;
  };
  const send = (request:Request) => {
    if (!standaloneSession) { close(); return void startFromSheet(request).catch(fail); }
    setSending(true);
    void startFromSheet(request).then(close, reason => { setSending(false); setError(reason instanceof Error ? reason.message : String(reason)); });
  };
  /** Start in new sandbox. It never falls back to the folder itself: where no sandbox can start, it says why. */
  const startInSandbox = (byKeys = false) => {
    if (sending || draft?.sending || signIn) return;
    if (!way.can && way.why) {
      tell(true);
      if (byKeys) boxKey.current?.closest('.sandbox-deck')?.querySelector<HTMLElement>('[data-remedy]')?.focus({preventScroll:true,focusVisible:true});
      return;
    }
    if (!ready || !way.can || !source || !folder) return;
    const pick = picks();
    if (!pick) return;
    const request = {project:folder.id, agent, pick, prompt:textToSend()};
    if (!boxHere) return makeSandbox(source.target, source, pick, {...request,project:project?.id});
    // The sheet hands a start over to the workspace, which shows its steps there. A sign-in it does itself.
    const go = () => draft || boxSignsIn ? signInFirst(undefined, pick, folder) : send({...request,target:SANDBOX_TARGET,image:sandboxImage});
    // A project closed since is opened first: the sandbox is found again through it.
    if (folder.open) return go();
    void call('project.add', {id:folder.id,folder:folder.folder}).then(go, refused);
  };
  const getDocker = () => void call('host.open', {target:'https://docs.docker.com/get-started/get-docker/'}).catch(refused);
  const start = () => {
    if (!ready || sending || replacing || draft?.sending) return;
    if (!draft && notSignedIn) return signInFirst(route?.sandbox ? destination : undefined);
    const pick = picks();
    if (!pick) return;
    const request = {
      project: project?.id,
      destination: route && destination,
      agent,
      target,
      pick,
      prompt: textToSend(),
    };
    if (draft && tab) {
      draft.sending = true;
      setError('');
      if (project?.kind === 'scratch' && onTarget && project.id !== LOOSE && !shownElsewhere(picked)) {
        void launch(undefined,pick);
      } else if (route && destination && !shownElsewhere(picked)) {
        if (notSignedIn) {
          draft.sending = false;
          return signInFirst(destination,pick);
        } else void launch(destination,pick);
      } else {
        void startSelection(request).then(() => {
          if (paneOf(layout(tab.project), tab.id)) close();
        }, refused);
      }
    } else send(request);
  };
  const submit = () => {
    submitCode(code);
    setCode('');
  };
  // The main key of each state, also on ⌘↩.
  const primary = () => {
    if (!signIn) return start();
    if (signIn.phase === 'asks') return void openSignInPage();
    if (signIn.phase === 'failed') return retryMenuSignIn();
    if (signIn.phase === 'paste') return submit();
  };
  useLayoutEffect(() => {
    if (resumed) beginMenuSignIn({...resumed,draft}, started, resumed.sandbox);
    // A menu that closes ends a sign-in that has not finished; one that has goes on into its session.
    return () => {
      const current = menuSignIn.get();
      if (current && current.draft === draft && current.phase !== 'signed-in' &&
          (!tab || !paneOf(layout(tab.project), tab.id))) cancelMenuSignIn();
    };
  }, []);
  // The code's field takes the caret as it shows. A key that leaves with its state leaves the keyboard in the menu, on
  // the prompt, so that esc and ⌘↩ still reach it.
  useLayoutEffect(() => {
    if (tab && !tab.focused) return;
    const el = (surface.current ?? dialog.current)!;
    if (signIn?.phase === 'paste') el.querySelector<HTMLInputElement>('.session-signin-code input')?.focus();
    else {
      setCode('');
      // Let the selected session row finish changing its mark before
      // native focus computes the new pane's layout.
      queueMicrotask(() => {
        if (el.isConnected && (!el.contains(document.activeElement) || document.activeElement === el))
          el.querySelector('textarea')?.focus({ preventScroll: true });
      });
    }
  }, [signIn?.phase, tab?.focused]);
  useLayoutEffect(() => {
    if (tab) { if (tab.focused && pending) queueMicrotask(promptReady); return; }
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
  // Escape ends a sign-in and leaves the menu as it was before its key; it puts away the reason that was asked for, and
  // gives the keyboard back to the prompt; otherwise it closes the menu.
  const escape = () => {
    if (signIn) return cancelMenuSignIn();
    if (!told) return close();
    tell(false);
    (surface.current ?? dialog.current)!.querySelector('textarea')!.focus({preventScroll:true});
  };
  const state = signIn && agentSignInState(signIn);
  const message = signIn ? signInDetail(signIn, code, setCode) : error ? <p role="alert" class="session-error">{error}</p> : null;
  const environmentName = machines.find(m => m.id === (route?.machine ?? target))?.name ?? machineName(target);
  const failed = rollout?.phase === 'failed';
  const reconnecting = !failed && envStore.isTargetReconnecting(target);
  const connecting = rollout && !failed && rollout.phase !== 'ready';
  const fallback = reconnecting && machines.find(m => m.live && m.places.some(p => p.live && !p.sandbox));
  const alternative = fallback && fallback.places.find(p => p.live && !p.sandbox);
  const unavailable = removed ? 'Removed from Environments' : challenge ? 'Sign-in needed' :
    reconnecting ? 'Reconnecting' : connecting ? 'Connecting' : missing ? 'Folder unavailable' :
    failed || offline ? 'Offline' : inventory.error ? 'Agent list unavailable' : undefined;
  const retry = !challenge && !removed && !reconnecting && !missing && (failed || inventory.error || offline && !rollout);
  const reason = removed ? `${environmentName} was removed from Environments.` :
    reconnecting ? `Reconnecting to ${environmentName}…` : missing ? `The folder on ${environmentName} is unavailable.` : inventory.error ||
    (failed ? rolloutErrorMessage(environmentName, rollout.code) : offline && !rollout ? `${environmentName} could not be reached.` : '');
  // The sheet has room for its existing rollout, including its retry and
  // sign-in instructions. The tab keeps the last targets and one action.
  const quiet = !!reason && !challenge && (!!tab || !rollout);
  const status = challenge ? <SignInPane prompt={challenge}/> :
    quiet ? <p key={reason} class="session-message">{reason}</p> :
    rollout ? <RolloutPane rollout={rollout} onRetry={inventory.retry} onChooseEnvironment={() => setFocus(places[0]!)}/> :
    !agents.length && !failures.length && <p class="session-message">{!remote ? 'No agent command found on this machine' :
      !inventory.agents ? `Checking agents on ${environmentName}…` :
      inventory.agents.find(a => !a.installed && a.command_fails)?.command_fails || `No available agents on ${environmentName}.`}</p>;
  const projectChip = useMemo(() => project && <MenuChip name="Project" menuClass="session-projects" value={project.id} label={project.name} choose={chooseProject} locked={locked} placement={tab ? below() : placement()}
            options={projects.map(p => ({value:p.id, label:p.name, content:<span class="session-entry"><span>{p.name}</span>{p.kind === 'folder' && leaf(p.folder) !== p.name && <small>{leaf(p.folder)}</small>}</span>}))}/>, [projects,picked,locked,project,tab?.id]);
  const draftKeys = (e:KeyboardEvent) => {
    const from = e.target as Element, inMenu = !!from.closest('[data-picker]');
    // Words typed after choosing at the foot belong to the prompt.
    if (!inMenu && e.key.length === 1 && e.key !== ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && (from.closest('.composer-foot') || !signIn && from.closest('.sandbox-deck')))
      return surface.current!.querySelector('textarea')!.focus({preventScroll:true});
    const action = sheetShortcut(e, inMenu);
    if (!action) return;
    // The address is portalled above the tabs. Include only this draft's
    // controls, in reading order, even when WebKit skips buttons by default.
    if (action === 'tab') {
      const body = surface.current!;
      return cycleTab(e, head && tab?.focused ? [head, body] : body);
    }
    e.preventDefault();
    e.stopPropagation();
    if (action === 'primary') e.shiftKey && !signIn ? startInSandbox(true) : primary();
    else if (!sending && signIn?.phase !== 'signed-in') escape();
  };
  // Keep the address independent of tuning. Its keyboard actions always
  // use the current selection.
  // The update's command in a terminal there, where the person can answer it.
  const answerUpdate = () => {
    const place = route && destination;
    if (tab) return updateInTerminal(target, versioned!.id, place ? {project:picked, place, into:picked === tab.project ? tab.pane.id : undefined} : undefined);
    send({update:true, agent:versioned!.id, project:project?.id, target, destination:place});
  };
  const latest = useRef({draftKeys,write,pickAgent,startInSandbox,answerUpdate});
  latest.current = {draftKeys,write,pickAgent,startInSandbox,answerUpdate};
  const placed = !!project && (places.length > 1 || !!unavailable || !!route?.sandbox);
  const address = useMemo(() => head && tab?.focused && createPortal(<div class="draft-address" onKeyDown={e => latest.current.draftKeys(e)}>
        {projectChip}
        {placed && <PlaceKey project={picked} place={destination ?? focus} draft={{
            places, machines, locked, state:unavailable, name:environmentName, choose:retargetDraft, step:stepPlace,
          }}/>}
      </div>,head),
    [head,tab?.focused,windowRevision,picked,focus,locked,unavailable,environmentName,
      places.map(placeKey).join()]);
  const mark = useMemo(draftWordmark, []);
  const field = useMemo(() => <Field hint="Prompt" lines paper="smooth" value={prompt.current}
    onInput={value => latest.current.write(value)} readOnly={locked}/>, [locked]);
  // While the machine or its agents are waited for, the foot shows the last choice and offers none.
  const held = locked || !!status;
  // A choice made with the pointer leaves the caret in the prompt, ready for the next word.
  const caret = () => (surface.current ?? dialog.current)?.querySelector('textarea');
  const [unfolded, unfold] = useState('');
  const model = useMemo(() => tab && (selection.choices?.models.length ?? 0) > 1 &&
    modelChip({selection, locked:held, placement:footMenu, rest:caret}, unfolded === agent, more => unfold(more ? agent : '')),
    [agent,unfolded,selection.choices,selection.model,selection.effort,selection.picked.model,selection.picked.effort,held,windowRevision]);
  const grain = useMemo(() => { const cells = fieldCellsImage(216, true);
    return <i class="composer-grain" aria-hidden="true" style={{maskImage:cells, WebkitMaskImage:cells}}/>; }, []);
  useKeyInk(startKey, !!tab && !signIn, '--commit-font');
  const making = draft ? draft.making : sheetMaking;
  const storey = useMemo(() => project && !signIn && !making &&
    <SandboxDeck way={way} signIn={boxSignsIn ? words.key(name) : undefined} label={boxAction} ref={boxKey} told={told} hush={() => tell(false)}
      start={byKeys => latest.current.startInSandbox(byKeys)} getDocker={getDocker} project={boxHere && folder ? {...project,sandbox_network:folder.sandbox_network} : project}
      image={sandboxImage} own={sandboxImage !== preferredSandboxImage(project)} choose={chooseSandboxImage} held={!ready || held || sending} placement={deckMenu} caret={caret}/>,
    [project,folder?.sandbox_network,signIn,making,ready,way.can,way.why,way.remedy,boxSignsIn,name,sandboxImage,held,sending,told]);
  const deck = signIn || making ? <SandboxOnItsWay phase={signIn?.phase ?? 'preparing'} detail={signIn && message}>
    {signIn ? <SignInFoot s={signIn} primary={primary} escape={escape} known={!signIn.terminal && !boxSignsIn && !notSignedIn}/> :
      making === 'session' ? startProgress(agent, name, prompt.current) : boxProgress()}
  </SandboxOnItsWay> : storey;
  // Mounted only while it says something, and drawn again only when that changes.
  const spoken = !locked && !status && version && updateSpeaks(version, versioned!.version) ? JSON.stringify(version) : undefined;
  const versionLine = useMemo(() => spoken && <UpdateLine target={target} agent={versioned!} view={version!} caret={caret}
    terminal={() => latest.current.answerUpdate()}/>, [spoken, target, versioned?.id, inSandbox?.name]);
  const sheetMark = (a: AgentHealth) => {
    const mark = agentMark(a);
    return mark && <small data-older={mark === updateWords.older || undefined}>{mark}</small>;
  };
  // The makers' order stays the same whatever was started last. What cannot start here stands last, with its reason.
  const ranked = (rows: AgentHealth[]) => {
    const order = ['claude','codex','opencode'];
    const rank = (id:string) => order.includes(id) ? order.indexOf(id) : order.length;
    return [...rows].sort((a,b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
  };
  const listed = tab ? [...ranked(agents), ...ranked(failures)].map(a => {
    const failure = failures.includes(a) ? commandFailure(a, environmentName) : undefined;
    const mark = agentMark(a);
    return {id:a.id, name:a.name, failure, older:!failure && !signedOut(a.id) && mark === updateWords.older || undefined,
      state:failure ? shortFailure(failure) : signedOut(a.id) ? words.notSignedIn : mark};
  }) : [];
  const offered = useMemo(() => listed, [JSON.stringify(listed)]);
  // While a machine still reports its agents, the one last chosen keeps its place.
  const shown = offered.find(a => a.id === agent) ?? offered[0] ?? (remote && chosen ? {id:chosen, name:agentName(chosen)} : undefined);
  const agentKey = useMemo(() => tab && shown && <MenuChip name="Agent" menuClass="draft-agents" value={agent} label={shown.name}
      face={!agent && 'state' in shown && shown.state ? <>{shown.name}<small>{shown.state}</small></> : undefined}
      hint={!agent && 'failure' in shown ? shown.failure : undefined}
      mark={plainGlyph(shown.id,16)} locked={held || offered.length < 2} placement={footMenu} rest={caret}
      disabled={id => !!offered.find(a => a.id === id)?.failure} choose={id => latest.current.pickAgent(id)}
      options={offered.map(a => ({value:a.id, label:a.name, hint:a.failure && a.failure !== a.state ? a.failure : null,
        ariaLabel:a.state && a.name + ', ' + a.state,
        content:<span class="draft-agent" data-off={!!a.failure || undefined}>{plainGlyph(a.id,18)}<span>{a.name}</span>{a.state && <small data-older={a.older}>{a.state}</small>}</span>}))}/>,
    [agent,shown?.id,shown?.name,offered,held]);
  if (tab) {
    return <section class="new-composer" aria-label="New session" role="tabpanel" ref={surface}
      data-signin={signIn?.phase} data-locked={locked || undefined} onKeyDown={draftKeys}>
      {address}
      <div class="draft-body">
        {mark}
        <div class="composer">
          {grain}
          {field}
          {/* The bare foot and a level taken with the pointer leave the caret in the prompt too. */}
          <footer class="composer-foot" onMouseDown={e => {
            if ((e.target as Element).closest('button,[data-picker]')) return;
            e.preventDefault();
            caret()!.focus({preventScroll:true});
          }}>
            <div class="draft-tuning" data-agent={shown?.id} data-only={offered.length === 1 || undefined}>{agentKey}{!!agent && model}</div>
            <div class="draft-go">
              <div class="effort-place">{!!agent && selection.levels.length > 1 && <EffortControl selection={selection} locked={held} placement={footMenu} caret={caret}/>}</div>
              <span class="start-slot">{ready && !signIn && <button {...keyFace('','primary')} disabled={sending || replacing} ref={startKey} aria-label={action} aria-description={inBox} aria-keyshortcuts={shortcut('⌘↩')} onClick={start}>
                <span>{notSignedIn ? 'Sign in' : 'Start'}</span>{!notSignedIn && <kbd data-in-box={!!inBox || undefined}>{spell('⌘↩')}{inBox && keyEnvironmentMark(ANY_SANDBOX)}</kbd>}</button>}</span>
            </div>
          </footer>
        </div>
        {deck}
        {/* Whatever arrives late is said under the composer, where nothing has to give way to it. */}
        {versionLine}
        {status && <div class="session-status" role="status">{status}
          {removed && <Press onClick={() => open({kind:'settings',at:'environments'})}>Open Environments</Press>}
          {alternative && fallback && <Press onClick={() => choosePlace(alternative)}>{'Use ' + fallback.name}</Press>}
          {retry && <Press onClick={inventory.retry}>{offline ? 'Connect to ' + environmentName : 'Read agents on ' + environmentName + ' again'}</Press>}
        </div>}
        {error && !signIn && <div class="session-detail">{message}</div>}
      </div>
    </section>;
  }
  return <dialog ref={dialog} id="session-sheet" class="kit-compose session-sheet" aria-label="New session" data-signin={signIn?.phase}
    onCancel={e => { e.preventDefault(); if (!signIn || signIn.phase !== 'signed-in') escape(); }}
    onKeyDown={e => {
      e.stopPropagation();
      const action = sheetShortcut(e, !!(e.target as Element).closest('[data-picker]'));
      if (!action) return;
      if (action === 'tab') return cycleTab(e, e.currentTarget);
      e.preventDefault();
      if (action === 'primary') e.shiftKey && !signIn ? startInSandbox(true) : primary();
      else if (signIn?.phase !== 'signed-in') escape();
    }}>
    <Field hint="Prompt" lines paper="smooth" value={prompt.current} onInput={write} readOnly={locked}/>
    <div class="session-strip" ref={strip}>
      <div class="session-where">
        {project && <>
          {projectChip}
          <PlaceChip project={project} places={places} place={focus} choose={choosePlace} locked={locked} placement={placement}/>
        </>}
      </div>
      <div class="session-options" ref={options}>
        {status ? <div class="session-status">{status}</div> :
          <div class="kit-destination">
            <MenuChip name="Agent" value={agent} label={name} mark={<Mark key={agent} maker={agent}/>} choose={pickAgent} locked={locked} placement={placement()}
              options={agents.map(a => ({value:a.id, label:a.name, content:<span class="session-entry"><Mark maker={a.id}/><span>{a.name}</span>{sheetMark(a)}</span>}))}/>
            <ModelChip selection={selection} locked={locked} placement={placement()}/>
            {!locked && !!selection.levels.length && <EffortChip selection={selection} placement={placement('center')}/>}
            {state && <span class="session-signin-state" data-tone={state.tone}>{state.tone === 'done' && <I n="check"/>}{state.text}</span>}
          </div>}
      </div>
      {error && !signIn && <div class="session-detail">{message}</div>}
      {!signIn && <footer>
        <Press rank="quiet" cap="esc" onClick={close}>Close</Press>
        {ready && <Press rank="primary" disabled={sending || replacing} cap={inBox && !notSignedIn ? undefined : spell('⌘↩')} trailing={inBox && !notSignedIn && keyEnvironmentMark(ANY_SANDBOX)} ref={startKey} aria-label={action} aria-description={inBox} onClick={start}><span>{action}</span></Press>}
      </footer>}
      {versionLine}
    </div>
    {deck}
  </dialog>;
}

/** Details occupy the line between the locked choices and the sign-in keys. */
function signInDetail(s: MenuSignIn, code: string, setCode: (code: string) => void) {
  switch (s.phase) {
    case 'preparing':
      return s.sandbox ? null : <StartStages image={s.image} network={s.project.sandbox_network === 'none' ? 'none' : s.networkImage}/>;
    case 'waiting':
    case 'asks':
      if (s.phase === 'waiting' && !s.device) return null;
      return <div class={s.device ? 'session-device' : undefined}><div class="session-signin-rows" aria-label="What signing in allows">
        {menuSignInRows(!!s.sandbox?.alone).map(([what, means]) => <p key={what}><span>{what}</span>{means}</p>)}
      </div>
      {s.device && <div class="session-device-prompt"><span>{DEVICE_PAGE}</span><code aria-label="One-time code">{s.device}</code></div>}
      </div>;
    case 'failed':
      return <Failed class="session-signin-line">{s.reason || words.noAnswer}</Failed>;
    case 'paste':
      return <label class="session-signin-code"><span>{words.code}</span>
        <Field face="code" hint={words.code} placeholder="Code" value={code} onInput={setCode}/>
      </label>;
    default: return null;
  }
}

/** What the agent's row of the sheet says at its right while the agent signs in. */
function agentSignInState(s: MenuSignIn): {text: string; tone?: 'done'} {
  if (s.phase === 'signed-in') return { text: words.signedIn, tone: 'done' };
  return { text: s.phase === 'failed' || s.phase === 'paste' ? words.notSignedIn : words.signingIn };
}

/** What is under way, or waited for. Work that goes on shimmers, as it does in the sidebar. */
const progress = (mark: ComponentChildren, text: string, tiny?: string, works = false) =>
  <span class="session-signin-progress" role="status">{mark}<span>{works ? <Shimmer>{text}</Shimmer> : text}</span>{tiny && <code>{tiny}</code>}</span>;
const boxProgress = () => progress(<EnvironmentMark env={ANY_SANDBOX}/>, words.ready, undefined, true);
const startProgress = (agent: string, name: string, prompt: string) => progress(<Mark maker={agent}/>, words.starting(name, !!prompt.trim()), undefined, true);

/** The foot of the menu while the agent signs in: Cancel sign-in at the left in every state but the last, and the
 *  state's key or what is under way at the right. */
function SignInFoot({s, primary, escape, known}: {s: MenuSignIn; primary: () => void; escape: () => void; known?: boolean}) {
  // Until the agent asks to sign in, there is only a start to call off.
  const stop = known ? words.cancelStart : words.cancel;
  const cancel = <Press rank="quiet" cap="esc" aria-label={stop} onClick={escape}>{stop}</Press>;
  const host = s.host ?? '';
  switch (s.phase) {
    case 'preparing': return <>{cancel}{boxProgress()}</>;
    case 'asks': { const key = s.device ? words.copyOpen(host) : words.open(host);
      return <>{cancel}<Press rank="primary" cap={spell('⌘↩')} aria-label={key} onClick={primary}>{key}</Press></>; }
    case 'opened': return <>{cancel}{progress(<I n="external"/>, words.opened, host)}</>;
    case 'waiting': return <>{cancel}{s.device ? progress(<I n="check"/>, words.copied) : progress(null, words.waiting, host)}</>;
    case 'checking': return <>{cancel}{progress(null, 'Checking ' + s.name + ' sign-in', undefined, true)}</>;
    case 'sending': return <>{cancel}{progress(null, words.sending(s.name), undefined, true)}</>;
    case 'signed-in': return startProgress(s.agent, s.name, s.prompt);
    case 'failed': return <>{cancel}{pastes(s) && <Press rank={s.draft ? "quiet" : "ordinary"} onClick={showPaste}>{words.paste}</Press>}
      <Press rank="primary" cap={spell('⌘↩')} aria-label={words.again} onClick={primary}>{words.again}</Press></>;
    case 'paste': return <>{cancel}<Press rank="quiet" onClick={retryMenuSignIn}>{words.again}</Press>
      <Press rank="primary" cap={spell('⌘↩')} aria-label={words.submit} onClick={primary}>{words.submit}</Press></>;
  }
}

let requested = false;
let retained = false;
let pending: ((field: HTMLTextAreaElement) => void) | undefined;
let initialProject: string | undefined;
let initialPlace: TabPlace | undefined;
function takeInitial() {
  const value = {project:initialProject, place:initialPlace};
  initialPlace = undefined;
  initialProject = undefined;
  return value;
}
function promptReady() {
  const field = document.querySelector<HTMLTextAreaElement>('#session-sheet textarea, .pane.focus .new-composer textarea');
  if (!field || field.readOnly) return false;
  field.focus();
  requested = false;
  const ready = pending;
  pending = undefined;
  ready?.(field);
  return true;
}
export function openSessionPrompt(ready?: (field: HTMLTextAreaElement) => void, project?: string) {
  retained = false;
  pending = ready;
  if (sessionTabs && !standaloneSession) {
    if (ready && promptReady()) return;
    const current = records.projects.get(ui.view);
    if (!current?.open && !isScratchWorkspace(ui.view)) {
      const next = projectsByUse().find(p => p.open && !shownElsewhere(p.id));
      show(next?.id ?? scratchWorkspaceId());
    }
    const place = placeInFocus();
    const id = openEmptyTab(place);
    if (id && project) {
      const next = records.projects.get(isScratchWorkspace(project) ? scratchWorkspaceId() : project);
      if (next) Object.assign(drafts.get(ui.view,id),{project:next.id,destination:memberOf(connectionTarget(),next)});
    }
    return;
  }
  requested = true;
  initialProject = project;
  if (project || !promptReady()) window.dispatchEvent(new Event('align52-new-session'));
}
/** Entry point for a machine or folder's contextual New session key. */
export function openNewSession(place: TabPlace, into?:string, agent?:string) {
  if (sessionTabs) { openEmptyTab(place, into, agent); return; }
  openSessionSheet(place);
}
/** Fixture entry for the retained sheet and its keyboard checks. */
export function openSessionSheet(place?: TabPlace) {
  retained = true;
  initialPlace = place;
  initialProject = ui.view;
  window.dispatchEvent(new Event('align52-new-session'));
}
export function openScratchSession() {
  openSessionPrompt(undefined, LOOSE);
}
export function NewSession({keyVisible = true}: {keyVisible?: boolean}) {
  const [open, setOpen] = useState(standaloneSession);
  // A start the agent refused in its sandbox opens the menu anew, with what was asked for (sandbox-signin-menu.ts).
  const [opened, reopen] = useState(0);
  useLayoutEffect(() => {
    const show = () => {
      if (sessionTabs && hasResumed() && !retained) return openSessionPrompt();
      setOpen(true);
      if (hasResumed() || initialProject !== undefined) reopen(n => n + 1);
    };
    window.addEventListener('align52-new-session', show);
    if (requested) show();
    return () => window.removeEventListener('align52-new-session', show);
  }, []);
  useEffect(() => {
    if (standaloneSession) return;
    const cancel = idle(prepareWordmark);
    const stop = idle(prepareTide);
    const marks = idle(prepareMarks);
    const ink = idle(() => {
      prepareKeyFaces();
      prepareKeyInk('--commit-font',[startLabel(''),startLabel('x'),'Sign in']);
      prepareKeyInk('--cap-font',[spell('⌘↩'),spell(SANDBOX_KEY)]);
      prepareKeyInk('--key-font',[sandboxLabel('')]);
    });
    return () => { cancel(); stop(); marks(); ink(); };
  }, []);
  useLayoutEffect(() => { if (ui.sheet && !standaloneSession) setOpen(false); }, [ui.sheet]);
  const newKey = useRef<HTMLButtonElement>(null);
  useKeyInk(newKey, true, '--key-font');
  return <>{keyVisible && <button ref={newKey} {...keyFace('newt')} aria-label="New session" aria-haspopup={sessionTabs ? undefined : 'dialog'} aria-expanded={sessionTabs ? undefined : open}
    aria-controls={open ? 'session-sheet' : undefined} aria-keyshortcuts={shortcut('⌘N')} title={tip('New session', '⌘N')}
    onMouseDown={e => e.preventDefault()} onClick={() => {
      if (open) document.querySelector<HTMLTextAreaElement>('#session-sheet textarea')?.focus();
      else openSessionPrompt();
    }}>{keyIcon('plus')}<span class="new-session-label">New session</span><Key k="⌘N"/></button>}
    {open && <SessionComposer key={opened} close={() => standaloneSession ? void call('host.window', {do:'close'}).catch(fail) : setOpen(false)}/>}</>;
}
