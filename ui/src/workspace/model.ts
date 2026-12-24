// The workspace page: what it holds while it runs, and what the person does in it. Every record
// is the core's. Each workspace's arrangement is its project's `layouts` record: kept here as a
// copy that changes at once and is written back a moment later, never as the page's own data.
import { launchPick, sessionChoice, type SessionPick } from './session-choice.ts';
import { discardChanges } from '../changes.tsx';
import { past } from './past.ts';
import type { AgentCommand, AgentHealth, Project, Runs, Session, StartTerminal, Thought } from '../../../core/proto/protocol.ts';
import { CallError, LOCAL_TARGET, type Scoped, type TargetId, recordKey, targetOf, uuid7 } from '../client.ts';
import { groupOf, membership, projectOwner, workspaceOrderItem } from './project-members.ts';
import { projectOrder } from './project-order.ts';
import { forgetPage, pageClient, pageLive, laptopSettingsReady, onTargetReady } from './target-pages.ts';
import { envStore, type MissingAgentView } from './environments.ts';
import { offersSetup, setupReason, setupStopped, setupWords, type SetupView } from './agent-setup.ts';
import { bringEnded, bringSetup, bringsTo, offersBring, planHolds, type BringPlace, type BringStep } from './agent-bring.ts';
import { isSignInTerminal, offersSignIn, SIGN_IN_LIMIT_MS, SIGNED_IN_MS, signInArgv, signInWords, type SignInRun } from './agent-signin.ts';
import { cancelEnvironment, connectEnvironment, isRemoteTab, tabTargetOf, terminalId, terminalTabId } from './environments-live.ts';
import { SANDBOX_TARGET, isSandboxDiffTab, preferredSandboxImage, sandboxFirstLine, sandboxIdFromDiffTab, sandboxStore } from './sandbox.ts';
import { endSandbox, enterSandbox, pendingSandboxLaunches, rememberImage, setSandboxLifecycleHooks, startSandboxRequest, stopFetch, stopPreparing, syncSandboxTitle, type OpenedSandbox, type PendingSandboxLaunch } from './sandbox-live.ts';
import { menuSignIn, cancelMenuSignIn, refusesSignIn, signInInMenu, signingInSandbox } from './sandbox-signin-menu.ts';
import { type Ask, SandboxAsks, withNetwork } from './sandbox-ask.ts';
import { draftRoutes } from './session-updates.ts';
import { redrawTabs, connectionTarget, agentName, beginClosingProject, call, clearError, endedSays, fail, focus, openQuestions, page, pref, records, redraw, runs, sentence, serves, unheard, why } from '../page.ts';
import { madeAt, type State } from '../ui.tsx';
import { snap } from './appearance.ts';
import * as L from './layout.ts';
import { drafts, closeDraft, retarget } from './new-session-state.ts';
import { memberName, destination, destinations, machineStep, type ProjectMachine, type Place, panePlace, Places, tabPlace, type TabPlace, type PlaceRef } from './places.ts';
import { LayoutStore } from './layout-sync.ts';
import { currentLook, engine, engines } from './terminal.ts';
import { runOrDeferNoticeExpiry } from './tab-notices.ts';

export * from '../page.ts';

/** The workspace of terminals that belong to no project (agent sign-in). Never stored. */
export const LOOSE = 'loose';

export type Sheet =
  | { kind: 'move'; project: string; id: string }
  | { kind: 'settings'; at?: import('./settings.tsx').Section }
  | { kind: 'remote-folder'; target: string; onPick?: (path: string) => void }
  | { kind: 'speech' }
  | { kind: 'settle'; thought: string }
  | { kind: 'session'; id: string; target?: TargetId }
  | { kind: 'restart' };

/** The workspace this window is for, when it is a workspace's own window (`?project=`, host/src/workspace.rs): it shows
 *  that workspace on its own. */
const QUERY = new URLSearchParams(location.search);
const ONLY = QUERY.get('project');
/** The tab window this page is (`?project=&window=`): it shows the tabs its project's layout keeps for it
 *  (layout.ts `windows`), and the project's main window keeps the rest. */
const WINDOW = ONLY && L.WINDOW_ID.test(QUERY.get('window') ?? '') ? QUERY.get('window')! : null;
export const tabWindow = !!WINDOW;
/** The host's name for this window. */
export const projectWindowLabel = (project: string, target = projectOwner(project).target) =>
  target === LOCAL_TARGET ? 'ws-' + project : 'ws-rt-' + target + '--' + project;
export const windowLabel = ONLY ? `${projectWindowLabel(ONLY, QUERY.get('environment') ?? LOCAL_TARGET)}${WINDOW ? '_' + WINDOW : ''}` : 'workspace';
/** The host's name of a tab window, and the project and window id it names. */
export const windowKey = (project: string, window: string) => `${project}_${window}`;
const keyParts = (key: string) => {
  const at = key.indexOf('_');
  return at > 0 ? { project: key.slice(0, at), window: key.slice(at + 1) } : undefined;
};
const lastTerminal = new Map<string, string>();

export const ui = {
  /** 'empty', 'statistics', a project id, or LOOSE. */
  view: ONLY ?? 'empty',
  only: ONLY,
  /** The workspaces that are out, each in a window of its own: this page lets them go, and a click on their rows brings
   *  their windows forward. */
  out: new Set<string>(),
  /** The tab windows the host keeps (their keys, `windowKey`), shown or on their way; `null` until the host said. */
  away: null as Set<string> | null,
  sidebar: !ONLY,
  /** The sidebar is sliding in or out: it is shown until it has. */
  slide: '' as '' | 'in' | 'out',
  /** The region that answers focus entering it, for the second it does (main.tsx greet). */
  greet: '' as '' | 'side' | 'main',
  sheet: null as Sheet | null,
  find: '',
  /** Terminals this page asked the core to start, until their stream opens. */
  starting: new Map<string, StartTerminal>(),
  /** What to type into a new shell once it is live: the agent the person chose. */
  typing: new Map<string, string>(),
  /** Terminals being stopped, which must not get a tab back while they end. */
  stopping: new Set<string>(),
  /** Terminals the core would not show here, each with its reason: one is open in as many places as it allows. */
  full: new Map<string, string>(),
  openErrors: new Map<string, string>(),
  /** What the core would not show beside a terminal, by that terminal: its sentence, and what was asked for. */
  refused: new Map<string, { said: string; target: string; cwd: string }>(),
  /** Workspaces whose sessions are folded away in the sidebar. */
  folded: new Set<string>(),
  /** The first snapshot arrived: until then nothing is reconciled. */
  ready: false,
  /** The window is the key window: only then does what a pane shows count as seen. */
  active: false,
  /** The window is narrower than the sidebar and a workspace need; the sidebar then comes over the content (`peek`). */
  narrow: false,
  peek: false,
};

/** What had the keyboard when a sheet came down: it has it again when the sheet is put away, unless what put it
 *  away sends the keyboard somewhere else. */
let opener: Element | null = null;
export const sheetOpener = () => opener;
let lastSettings: import('./settings.tsx').Section = 'general';
type PaneCommand = { kind: 'find'; id: string } | { kind: 'open-workspace' };
export const open = (d: Sheet | PaneCommand | { kind:'review'; thought:string }) => {
  if (d.kind === 'open-workspace') return void pickFolder();
  if (d.kind === 'find') {
    if (!records.forTarget(recordTargetOf(d.id)).terminals.has(terminalId(d.id))) return;
    // A find opened fresh takes the keys at once (terminal-find.tsx); asked for again, it selects its text to replace,
    // and never selects what was typed in the frame after it opened.
    const again = ui.find === d.id;
    ui.find = d.id;
    redraw();
    if (again) requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.terminal-find input')?.select());
    return;
  }
  if (d.kind === 'review') {
    const thought = records.thoughts.get(d.thought) ?? past.thoughts.find(t => t.id === d.thought);
    const owner = thought?.project_id ?? records.sessions.get(thought?.session_id ?? '')?.project_id;
    const project = owner && records.projects.get(owner)?.open ? owner : LOOSE;
    if (ui.out.has(project) || tabWindow) {
      const at='result:'+d.thought;
      return void (ui.out.has(project) ? call('host.window',{do:'front',project,at}) : call('host.show',{surface:'workspace',at})).catch(fail);
    }
    if (ui.sheet) dismiss();
    setLayout(project, (l) => L.open(l, 'result:' + d.thought));
    return show(project);
  }
  if (!ui.sheet) {
    const trigger = window.event?.target;
    opener = trigger instanceof Element && window.event?.type === 'click' ? trigger.closest('button,[role=button]') ?? document.activeElement : document.activeElement;
  }
  // An explicit destination (e.g. update notes) always wins over a remembered tab.
  ui.sheet = d.kind === 'settings' && !d.at ? { ...d, at:lastSettings } : d;
  redraw();
};
export const dismiss = () => {
  if (ui.sheet?.kind === 'settings') lastSettings = ui.sheet.at ?? 'general';
  if (ui.sheet && opener instanceof HTMLElement && opener !== document.body && opener.isConnected) page.focus = opener;
  else if (ui.sheet) page.focus = ui.view === 'empty' ? '.empty-window .key' : '.pane.focus .tab[aria-selected=true]';
  opener = null;
  ui.sheet = null;
  redraw();
};

// ——— Layouts, written through to the core ———

// Single-pane tab changes leave the project tree, sheets and other
// projects alone. Only the two session rows can gain or lose selection.
const selectionListeners = new Set<(tab: string | null | undefined) => void>();
export function watchSelection(update: (tab: string | null | undefined) => void) {
  selectionListeners.add(update);
  return () => { selectionListeners.delete(update); };
}
function tabChange(project: string, before: L.Layout | undefined, after: L.Layout) {
  if (WINDOW || ui.view !== project || ui.sheet || !ui.ready || !before ||
      !before.tree || !after.tree || !L.isPane(before.tree) || !L.isPane(after.tree) ||
      before.tree.id !== after.tree.id || before.boardHidden !== after.boardHidden) return false;
  const from = before.tree, to = after.tree;
  // A rebased layout may select a draft and ALSO change a terminal's
  // address, text size, window or background membership. Only the new
  // draft's own address can travel with a scoped insertion/retarget.
  const otherwiseSame = (except?: string) => {
    const rest = ({tree, places, ...other}: L.Layout) => {
      const routes = {...places};
      if (except) delete routes[except];
      return JSON.stringify([other, routes]);
    };
    return rest(before) === rest(after);
  };
  if (from.active && from.active === to.active && L.isEmptyTab(from.active) &&
      before.places?.[from.active] !== after.places?.[from.active] &&
      JSON.stringify(from.tabs) === JSON.stringify(to.tabs) && otherwiseSame(from.active)) {
    draftRoutes.publish(project);
    return true;
  }
  const simple = (id: string | null | undefined) => id && (L.isEmptyTab(id) ||
    records.terminals.has(id) && !envStore.isSandboxTarget(recordTargetOf(id)));
  if (!simple(from.active) || !simple(to.active) || from.active === to.active ||
      !(L.isEmptyTab(from.active!) || L.isEmptyTab(to.active!))) return false;
  const sameTabs = from.tabs.length === to.tabs.length;
  const tabs = sameTabs ? to.tabs : to.tabs.filter(t => t !== to.active);
  if ((!sameTabs && !L.isEmptyTab(to.active!)) || from.tabs.length !== tabs.length ||
      from.tabs.some((t,i) => t !== tabs[i]) || !otherwiseSame(sameTabs ? undefined : to.active!)) return false;
  for (const update of selectionListeners) update(to.active);
  return true;
}

const createLayoutStore = () => new LayoutStore({
  canWrite: () => pageLive(connectionTarget()),
  put: (id, tree, if_rev) => call('put', { c: 'layouts', id, if_rev, patch: { tree } }),
  isConflict: (err) => err instanceof CallError && err.code === 'conflict',
  isLocal: (project) => project === LOOSE,
  seed: (project) => records.layouts.get(project),
  onChange: (project, next, previous) => {
    letGo(project);
    pairing(project);
    if (shownTab?.project === project && L.paneOf(layout(project), shownTab.tab)) selectTab(project, shownTab.tab);
    if (!tabChange(project, previous, next)) redraw();
    else if (L.selectedPane(previous!)?.active !== L.selectedPane(next)?.active) redrawTabs();
  },
  onSettled: () => { if (WINDOW) redraw(); },
  onError: fail,
});

let layoutStore = createLayoutStore();
let offlineEdits: ReturnType<LayoutStore['pendingEdits']> | undefined;
export function resetConnectionState() {
  for (const engine of engines.values()) engine.dispose();
  engines.clear();
  lastTerminal.clear();
  pendingTabs.clear();
  shownTab = undefined;
  ui.starting.clear();
  ui.typing.clear();
  ui.stopping.clear();
  ui.full.clear();
  ui.openErrors.clear();
  for (const id of countdowns.keys()) cancelEnding(id);
  agentTabs.clear();
  offlineEdits = layoutStore.pendingEdits();
  layoutStore = createLayoutStore();
}

/** The project's whole arrangement: its main window's, with its tab windows' in it. */
function rootLayout(project: string): L.Layout {
  return layoutStore.get(project);
}
const views = new WeakMap<L.Layout, L.Layout>();
/** The arrangement this window shows of a project: the main window's, or a tab window's own (layout.ts `windowView`). */
const pendingTabs = new Map<string, Set<string>>();
function showPendingTab(project: string, id: string) {
  let tabs = pendingTabs.get(project);
  if (!tabs) pendingTabs.set(project, (tabs = new Set()));
  tabs.add(id);
  setLayout(project, (l) => L.open(l, id));
  redraw();
}
export function layout(project: string): L.Layout {
  const root = rootLayout(project);
  let view = root;
  if (WINDOW) {
    view = views.get(root) ?? L.windowView(root, WINDOW);
    views.set(root, view);
  }
  // Rollout and sign-in belong to this window. A core layout echo or a
  // resize can replace its saved layout while the person is answering.
  const pending = pendingTabs.get(project);
  if (!pending?.size) return view;
  for (const id of [...pending]) {
    if (envStore.remoteTabById(id)) {
      if (!L.paneOf(view, id)) view = L.open(view, id);
    } else {
      pending.delete(id);
    }
  }
  if (!pending.size) pendingTabs.delete(project);
  return view;
}
/** Which window shows a tab of a project: this one (`here`), the main window (`main`), a tab window by its id, or none. */
export function placeOf(project: string, tab: string): 'here' | 'main' | string | undefined {
  const root = rootLayout(project);
  if (L.paneOf(layout(project), tab)) return 'here';
  const window = L.windowOf(root, tab);
  if (window !== undefined) return window;
  return WINDOW && L.paneOf(root, tab) ? 'main' : undefined;
}

/** A workspace's previews, each with its terminal: they have their places in its layout as its terminals do. */
const previewsOf = (project: string): L.Beside[] =>
  [...records.previews.values()].filter((p) => projectOf(p.terminal_id) === project).map((p) => ({ id: p.id, of: p.terminal_id, tab: ui.narrow }));

const hasProjectTab = (project: string) => serves('pages.list') && records.projects.get(project)?.kind === 'folder';

const isTerminalTab = (id: string) =>
  id !== L.PROJECT && !L.isEmptyTab(id) && !id.startsWith('result:') && !isSandboxDiffTab(id) && !L.isPageTab(id) && !records.previews.has(id);

/** Cached board-page titles per project so tab labels, drag ghosts, and Move sheets stay readable. */
const pageMeta = new Map<string, { title: string; maker: string; state: import('../../../core/proto/protocol.ts').PageState }>();
const pageMetaKey = (project: string, address: string) => project + '\n' + address;
export function rememberProjectPages(project: string, pages: readonly import('../../../core/proto/protocol.ts').BoardPage[]) {
  const prefix = project + '\n';
  for (const key of pageMeta.keys()) if (key.startsWith(prefix)) pageMeta.delete(key);
  for (const page of pages) {
    const base = page.area ? `${page.area}/${page.name}` : page.name;
    const entry = { title: page.title, maker: page.maker.agent, state: page.state };
    pageMeta.set(pageMetaKey(project, base), entry);
    for (const piece of page.pieces) {
      pageMeta.set(pageMetaKey(project, `${base}/${piece.name}`), { ...entry, state: piece.state });
    }
  }
}
export const knownPageMeta = (project: string, address: string) => pageMeta.get(pageMetaKey(project, address));

/** Pending board area framing request when the person clicks an area segment in a page tab's breadcrumb. */
const pendingAreaFrames = new Map<string, string>();
export function consumePendingAreaFrame(project: string): string | undefined {
  const area = pendingAreaFrames.get(project);
  if (area !== undefined) pendingAreaFrames.delete(project);
  return area;
}
const focusTabSoon = (project: string, tab: string) =>
  requestAnimationFrame(() => {
    if (L.selectedPane(layout(project))?.active !== tab) return;
    if (tab === L.PROJECT && document.activeElement?.closest('.pb-port')) return;
    focus(`.tab[data-id="${CSS.escape(tab)}"]`);
  });

export function focusBoardArea(project: string, area: string) {
  // The board in another window is brought forward there.
  const at = placeOf(project, L.PROJECT);
  if (at !== undefined && at !== 'here') return void frontTab(project, L.PROJECT);
  pendingAreaFrames.set(project, area);
  if (at === 'here' || !WINDOW) {
    setLayout(project, L.showBoard);
    focusTabSoon(project, L.PROJECT);
  }
  window.dispatchEvent(new CustomEvent('align52-board-frame', { detail: { project, area } }));
}

export function openPageTab(project: string, address: string) {
  const tab = L.pageTab(address);
  const at = placeOf(project, tab);
  if (at !== undefined && at !== 'here') return void frontTab(project, tab);
  setLayout(project, (l) => L.openPage(l, address));
  focusTabSoon(project, tab);
}

/** The previews to keep beside their terminals in arrangement `l` of this window: all but those whose tab is here while
 *  their terminal stands in another window, which stay where they are. */
function previewsHere(project: string, l: L.Layout, root = rootLayout(project)): L.Beside[] {
  const here = new Set(L.tabs(l));
  const elsewhere = new Set(WINDOW ? [...L.tabs(root), ...L.awayTabs(root)].filter((t) => !here.has(t)) : L.awayTabs(l));
  return previewsOf(project).filter((p) => !(here.has(p.id) && elsewhere.has(p.of)));
}

export type LayoutEdit = L.Layout | ((l: L.Layout, root: L.Layout) => L.Layout);

export function setLayout(project: string, edit: LayoutEdit, store = true, widening?: boolean) {
  const fn = typeof edit === 'function' ? edit : () => edit;
  commit(project, (root) => {
    const before = WINDOW ? L.windowView(root, WINDOW) : root;
    let next = fn(before, root);
    next = L.beside(next, previewsHere(project, next, root), undefined, widening);
    if (!WINDOW) {
      next = L.settle(L.arrangeBoard(next, hasProjectTab(project)));
      const previous = L.selectedPane(before)?.active;
      // An explicit New elsewhere in the strip must not take the last session's place.
      if (previous && isTerminalTab(previous) && !L.paneOf(next, previous) && L.paneOf(next, L.PROJECT) &&
        L.isEmptyTab(L.selectedPane(next)?.active ?? '') && L.tabs(next).every(id => id === L.PROJECT || L.isEmptyTab(id))) {
        next = L.open(next, L.PROJECT);
      }
    }
    if (next === before) return root;
    const merged = WINDOW ? L.intoWindow(root, WINDOW, next) : next;
    if (WINDOW) views.set(merged, next);
    return merged;
  }, store);
  drafts.keep(project, layout(project));
  const active = L.selectedPane(layout(project))?.active;
  if (active && isTerminalTab(active)) lastTerminal.set(project, active);
}

/** A project's whole arrangement as this window changed it: shown at once, and written to the core
 *  with `if_rev` so a competing window's change triggers a rebase instead of being overwritten. */
function commit(project: string, op: (root: L.Layout) => L.Layout, store = true) {
  layoutStore.edit(project, op, store);
}

/** Terminals of a project that another window shows now: this window closes their streams and lets their screens go. */
function letGo(project: string) {
  const root = rootLayout(project), here = new Set(L.tabs(layout(project)));
  const elsewhere = WINDOW ? [...L.tabs(root), ...L.awayTabs(root)] : L.awayTabs(root);
  for (const id of elsewhere) {
    const e = engines.get(id);
    if (here.has(id) || !e) continue;
    e.dispose();
    engines.delete(id);
    ui.full.delete(id);
  }
}
/** Writes what a drag left once it ends. */
export const store = (project: string) => layoutStore.commitDraft(project);

/** The real local project a sandbox target belongs to, if known. */
export function sandboxProjectId(target: TargetId): string | undefined {
  return sandboxStore.byId(target)?.project_id ?? envStore.sandboxProjectFor(target);
}

/** A stream and its session always use the same service as their tab. */
export const recordTargetOf = (id: string) => tabTargetOf(id);

/** The project a terminal belongs to, LOOSE for none. */
export function projectOf(id: string): string {
  const remote = envStore.remoteTabById(id);
  if (remote) return remote.project;
  if (isSandboxDiffTab(id)) {
    const sbProject = sandboxStore.byId(sandboxIdFromDiffTab(id))?.project_id;
    if (sbProject) return sbProject;
  }
  for (const [owner, l] of layoutStore.entries()) if (l.places?.[id]) return owner;
  const tTarget = tabTargetOf(id);
  if (tTarget !== connectionTarget()) {
    const sbProject = sandboxProjectId(tTarget);
    if (sbProject) return sbProject;
  }
  const t = records.terminals.get(terminalId(id));
  if (t) return t.project_id ?? LOOSE;
  // A secondary launch carries the destination core's project id, not the
  // id of the workspace that owns its tab.
  for (const [p, l] of layoutStore.entries()) {
    if (L.tabs(l).includes(id) || l.background.includes(id) || L.awayTabs(l).includes(id)) return p;
  }
  return ui.starting.get(id)?.project ?? LOOSE;
}

const agentTabs = new Map<string,{project: string; pane?: string; placed?: () => void; target: TargetId; replace: string | null; place?: TabPlace; refused?: (reason:string) => void}>();
/** `placed` runs once the session's tab has its place in the pane. */
export function awaitAgentTab(request: string, project: string, pane?: string, placed?: () => void, place?: TabPlace, refused?: (reason:string) => void, draft?: string | null) {
  const l = layout(project);
  const active = (L.panes(l).find(p => p.id === pane) ?? L.selectedPane(l))?.active;
  agentTabs.set(request, {project,pane,placed,place,refused,target:place?.target ?? targetOf(records.projects.get(project)),
    replace:draft === undefined ? (active && L.isEmptyTab(active) ? active : null) : draft});
  return () => agentTabs.delete(request);
}

/** The open workspaces, in the person's saved order; Scratch only while something runs in it. */
export function workspaces() {
  const openProjects = [...records.projects.values()].filter(
    (p) => p.open && (p.kind === 'folder' || [...records.terminals.values()].some((t) => t.project_id === p.id && t.state === 'running')),
  );
  const folders = projectOrder
    .arrange(openProjects.filter((p) => p.kind === 'folder').map((p) => ({ ...workspaceOrderItem(targetOf(p), p), project: p })), ui.ready)
    .map((entry) => entry.project);
  const scratches = openProjects.filter((p) => p.kind === 'scratch').sort((a, b) => a.name.localeCompare(b.name));
  return [...folders, ...scratches];
}

projectOrder.subscribe(() => redraw());

/** Whether `id` is the built-in Scratch workspace or the loose sentinel. */
export function isScratchWorkspace(id: string | null | undefined): boolean {
  return id === LOOSE || (!!id && records.projects.get(id)?.kind === 'scratch');
}

/** The canonical workspace id for Scratch on the active target (its project record id, else LOOSE). */
export function scratchWorkspaceId(): string {
  return [...records.projects.values()].find((p) => p.kind === 'scratch')?.id ?? LOOSE;
}

/** All local project keys whose sessions land in Scratch. */
export function scratchSources(): string[] {
  const scratch = [...records.projects.values()].find((p) => p.kind === 'scratch');
  return scratch ? [scratch.id, LOOSE] : [LOOSE];
}

/** Whether local Scratch currently holds any session tab, background session, starting or running terminal. */
export function hasScratchSessions(): boolean {
  const ids = scratchSources();
  for (const pid of ids) {
    const l = layout(pid);
    const tabs = L.tabs(l).filter(
      (t) => t !== L.PROJECT && !t.startsWith('result:') && !t.startsWith('sandbox-diff:') && !L.isPageTab(t) && !records.previews.has(t),
    );
    if (tabs.length > 0 || l.background.length > 0) return true;
  }
  const set = new Set(ids);
  for (const t of records.terminals.values()) {
    if (set.has(t.project_id ?? LOOSE) && t.state === 'running' && !ui.stopping.has(t.id)) return true;
  }
  for (const s of ui.starting.values()) {
    if (set.has(s.project ?? LOOSE)) return true;
  }
  for (const target of agentTabs.values()) {
    if (set.has(target.project)) return true;
  }
  return false;
}

/** All running sandboxes belonging to `project` on this computer (excluding menu sign-in sandboxes). */
export function runningSandboxesOf(project: string): { id: string; name: string }[] {
  if (projectOwner(project).target !== LOCAL_TARGET || isScratchWorkspace(project)) return [];
  const out: { id: string; name: string }[] = [];
  const seen = new Set<string>();
  for (const sb of sandboxStore.forProject(project)) {
    if (sb.state !== 'running' || signingInSandbox(sb.id)) continue;
    seen.add(sb.id);
    out.push({ id: sb.id, name: sb.title || sb.name });
  }
  for (const env of envStore.environments) {
    if (!env.sandbox || env.sandbox_project_id !== project || seen.has(env.id)) continue;
    const rec = sandboxStore.byId(env.id);
    if (rec && rec.state !== 'running') continue;
    if (signingInSandbox(env.id)) continue;
    seen.add(env.id);
    out.push({ id: env.id, name: env.name });
  }
  return out;
}

const running = (project: string) =>
  [...records.terminals.values()].filter((t) => (t.project_id ?? LOOSE) === project && t.state === 'running' && !ui.stopping.has(t.id));

/** Running terminals belonging to a folder project (or to Scratch across both its project id and LOOSE). */
export function runningInWorkspace(project: string) {
  if (!isScratchWorkspace(project)) return running(project);
  const set = new Set(scratchSources());
  return [...records.terminals.values()].filter((t) => set.has(t.project_id ?? LOOSE) && t.state === 'running' && !ui.stopping.has(t.id));
}


/** Brings every open workspace's layout in step with the core's terminals (layout.reconcile),
 *  and follows a layout another device wrote. */
export function reconcile(widening?: boolean) {
  if (!ui.ready) return;
  for (const [id, {request}] of countdowns) {
    if (request.project !== LOOSE && !isScratchWorkspace(request.project) && !records.projects.get(request.project)?.open) cancelEnding(id);
  }
  layoutStore.sync(records.layouts, records.rev);
  if (offlineEdits) {
    const pending = offlineEdits;
    offlineEdits = undefined;
    for (const [id, ops] of pending) {
      if (records.projects.get(id)?.open) layoutStore.edit(id, root => ops.reduce((tree, op) => op(tree), root));
    }
  }
  bringBack();
  // A checkout's first snapshot may arrive after the saved layout. Until it
  // does, keep the tab on its own machine and never attach it to the primary.
  const routed = new Map<string, string>();
  for (const [owner, l] of layoutStore.entries()) {
    for (const [id, place] of Object.entries(l.places ?? {})) {
      if (L.isEmptyTab(id)) continue;
      routed.set(id, owner);
      envStore.tabTarget.set(id, place.target);
    }
  }
  const knownFor = (project: string, root: L.Layout) => {
    const known = new Set([...records.terminals.values()].filter((t) => (routed.get(t.id) ?? t.project_id ?? LOOSE) === project).map((t) => t.id));
    for (const id of ui.starting.keys()) known.add(id);
    for (const tab of envStore.remoteTabs.values()) if (tab.project === project) known.add(tab.id);
    for (const missing of envStore.missingAgents.values()) if (missing.project === project) known.add(missing.id);
    // Keep live and reconnecting sandbox terminals belonging to this project in its layout.
    const projectSandboxes = new Set<string>();
    for (const sb of sandboxStore.forProject(project)) if (sb.state === 'running') projectSandboxes.add(sb.id);
    for (const env of envStore.environments) if (env.sandbox && env.sandbox_project_id === project) projectSandboxes.add(env.id);
    for (const sbId of projectSandboxes) {
      for (const term of records.forTarget(sbId).terminals.values()) known.add(term.id);
      if (!pageLive(sbId)) {
        for (const [tabId, target] of envStore.tabTarget) if (target === sbId) known.add(tabId);
      }
    }
    for (const p of previewsOf(project)) known.add(p.id);
    if (hasProjectTab(project)) known.add(L.PROJECT);
    for (const tab of [...L.tabs(root), ...L.awayTabs(root)]) {
      if (tab.startsWith('result:') && (records.thoughts.has(tab.slice(7)) || past.thoughts.some(t => t.id === tab.slice(7)))) known.add(tab);
      if (isSandboxDiffTab(tab) || L.isEmptyTab(tab)) known.add(tab);
      const target = envStore.tabTarget.get(tab);
      if (target && target !== targetOf(records.projects.get(project)) && (records.forTarget(target).terminals.has(terminalId(tab)) || !pageLive(target))) known.add(tab);
      if (L.isPageTab(tab) && hasProjectTab(project)) known.add(tab);
    }
    return known;
  };
  // A page keeps the arrangement of the workspaces it shows, and never of one that is out in another window.
  const scratchRec = [...records.projects.values()].find((p) => p.kind === 'scratch');
  const activeProjects = new Set([...workspaces().map((p) => p.id), LOOSE]);
  if (scratchRec) activeProjects.add(scratchRec.id);
  for (const project of [...activeProjects].filter((p) => (ui.only ? p === ui.only : !ui.out.has(p)))) {
    const currentKnown = knownFor(project, rootLayout(project));
    const placements: { terminal: string; pane?: string; replace: string | null; place?: TabPlace }[] = [];
    // Keep an explicitly started session in the requested pane even if its
    // terminal arrives in an earlier snapshot than its session record.
    for (const [id, target] of agentTabs) {
      if (target.project !== project) continue;
      const slice = records.forTarget(target.target);
      const thought = slice.thoughts.get(id);
      const terminal = slice.sessions.get(thought?.session_id ?? '')?.terminal_id;
      if (terminal && target.place && slice.terminals.has(terminal)) {
        routed.set(terminal, project);
        envStore.tabTarget.set(terminal, target.target);
        currentKnown.add(terminal);
      }
      if (terminal && currentKnown.has(terminal)) {
        placements.push({ terminal, pane: target.pane, replace: target.replace, place: target.place });
        agentTabs.delete(id);
        focusTerminal(terminal);
        // After this pass has given the tab its place: what follows may close the tab it stands beside.
        if (target.placed) setTimeout(target.placed, 0);
      } else if (thought?.phase === 'failed') {
        agentTabs.delete(id);
        if (target.refused) target.refused(why(thought));
        else fail(why(thought));
      }
    }
    setLayout(project, (l, root) => {
      const known = knownFor(project, root);
      let next = l;
      for (const { terminal, pane, replace, place } of placements) {
        known.add(terminal);
        const from = L.paneOf(next, terminal);
        const into = (replace && L.paneOf(next,replace)?.id) || pane;
        if (from && into && from.id !== into) next = L.move(next, terminal, into);
        next = L.launchTab(next, terminal, into, replace, place);
      }
      // A tab window places no terminal of its own accord: the main window places those that have no place.
      const incoming = WINDOW ? [] : running(project).filter(t => !routed.has(t.id)).map(t => t.id);
      return L.reconcile(next, incoming, known);
    }, true, widening);
  }
  for (const [id, e] of engines) {
    const target = recordTargetOf(id);
    if (records.forTarget(target).terminals.has(terminalId(id)) || ui.starting.has(id)) continue;
    e.dispose();
    engines.delete(id);
    ui.full.delete(id);
    ui.openErrors.delete(id);
  }
  followSetups();
  followSignIns();
}

// ——— What a terminal is doing ———

/** What a terminal's mark says: its session's state, in the mark's terms and in words. */
export type Cue = { s: State; words: string; activity?: string };

/** The session in a terminal: its newest. */
export function sessionOf(terminal: string, target = recordTargetOf(terminal)): Session | undefined {
  let found: Session | undefined;
  terminal = terminalId(terminal);
  for (const s of records.forTarget(target).sessions.values()) if (s.terminal_id === terminal && (!found || s.id > found.id)) found = s;
  return found;
}
export const thoughtOf = (s: Session | undefined, target = s ? targetOf(s as Scoped<Session>, connectionTarget()) : connectionTarget()): Thought | undefined =>
  (s?.thought_id ? records.forTarget(target).thoughts.get(s.thought_id) : undefined);
export const questionOf = (s: Session | undefined, target = s ? targetOf(s as Scoped<Session>, connectionTarget()) : connectionTarget()) =>
  s?.terminal_id && records.forTarget(target).terminals.get(s.terminal_id)?.state === 'running'
    ? openQuestions(target).find(q => q.session_id === s.id) : undefined;

/** The state a tab, a sidebar row and the rail show for a terminal. */
export function cue(id: string, target = recordTargetOf(id)): Cue {
  const t = records.forTarget(target).terminals.get(terminalId(id));
  const s = sessionOf(id, target);
  const q = questionOf(s, target);
  const here = target === recordTargetOf(id);
  if (s?.activity.at(-1) === 'Prompt waiting') return { s: 'asks', words: 'Prompt waiting', activity: q?.prompt };
  if (q) return { s: 'asks', words: q.source === 'permission' ? 'Asks permission' : 'Asks a question', activity: q.prompt };
  const th = thoughtOf(s, target);
  if (th?.workdir?.conflict_files?.length) return { s: 'failed', words: 'Merge conflict', activity: th.workdir.conflict_files.join(', ') };
  if (th && !th.read && th.status === 'failed') return { s: 'failed', words: 'Failed', activity: why(th) };
  if (th && unheard(th,target)) return { s: 'ended', words: 'Ended', activity: endedSays(th,target) };
  if (th?.status === 'done') return { s: 'ready', words: th.workdir?.changes === 'kept' ? 'Changes kept' : 'Result ready' };
  if (here && ui.openErrors.has(id)) return { s: 'failed', words: 'Terminal unavailable' };
  if (here && ui.full.has(id)) return { s: 'failed', words: 'Pane limit' };
  if (here && ui.starting.has(id) || (!t && !ui.stopping.has(id))) return { s: 'working', words: 'Opening' };
  if (!t || t.state !== 'running' || here && ui.stopping.has(id)) {
    const words = here && ui.stopping.has(id) ? 'Stopping' : t?.state === 'lost' ? 'Not running' : t?.exit === null ? 'Stopped' : t?.exit === 0 ? 'Exited' : `Exited (${t?.exit})`;
    return { s: 'ended', words };
  }
  const activity = s?.activity.at(-1);
  if (s?.state === 'working' || s?.state === 'starting') return { s: 'working', words: s.state === 'starting' ? 'Starting' : 'Working', activity };
  if (s?.state === 'idle') return { s: 'ended', words: 'Waiting for a prompt' };
  // A shell whose agent has ended, typed there or the one a run's terminal goes on as, is a shell again.
  if (t.kind === 'shell' && (!s || s.state === 'ended')) return { s: 'shell', words: 'Shell' };
  return { s: 'working', words: 'Running', activity };
}

/** A tab's name: its session's thought or name, else the terminal's title. */
export function label(id: string, targetId?: TargetId): string {
  if (id.startsWith('result:')) return 'Result';
  if (isSandboxDiffTab(id)) {
    const sb = sandboxStore.byId(sandboxIdFromDiffTab(id));
    return sb ? `${sb.title || sb.name} diff` : 'Sandbox diff';
  }
  if (L.isPageTab(id)) {
    const address = L.pageTabAddress(id);
    return knownPageMeta(projectOf(id), address)?.title ?? address;
  }
  if (id === L.PROJECT) return 'Project';
  if (L.isEmptyTab(id)) return 'New';
  const preview = records.previews.get(id);
  if (preview) return preview.title;
  const tabTarget = tabTargetOf(id);
  if (tabTarget !== LOCAL_TARGET && envStore.missingAgentFor(tabTarget, id)) return 'Start session';
  const remoteTab = envStore.remoteTabById(id);
  if (remoteTab) return remoteTab.title;
  const resolved = targetId ?? recordTargetOf(id);
  const slice = records.forTarget(resolved);
  const s = sessionOf(id, resolved);
  const name = s && (s.name || thoughtOf(s, resolved)?.text.trim().split('\n', 1)[0] || slice.agents.get(s.agent)?.name || agentName(s.agent));
  return name || slice.terminals.get(terminalId(id))?.title || ui.starting.get(id)?.title || 'Terminal';
}

export const textSize = (id: string) => layout(projectOf(id)).sizes[id] ?? currentLook().fontSize;

// ——— What the person does ———

/** The pane the toolbar and the keyboard act on in the workspace shown, and what it shows: its terminal, or the
 *  preview in front in it. */
export function current() {
  const project = ui.view;
  if (project === 'empty' || project === 'statistics') return undefined;
  const pane = L.selectedPane(layout(project)), at = pane?.active ?? undefined;
  const preview = at !== undefined && records.previews.has(at);
  if (at?.startsWith('result:') || (at && (isSandboxDiffTab(at) || L.isPageTab(at) || L.isEmptyTab(at)))) return {project, pane:pane?.id, surface:at};
  return { project, pane: pane?.id, projectTab: at === L.PROJECT, id: preview || at === L.PROJECT ? undefined : at, preview: preview ? at : undefined };
}

export function projectHistoryKey(key: string) {
  return connectionTarget() === LOCAL_TARGET ? key : key + '/' + connectionTarget();
}

export function show(view: string, inThisWindow = false) {
  if (ui.only && view !== ui.only) return;
  if (ui.ready && !['empty','statistics',LOOSE].includes(view) && !records.projects.get(view)?.open && records.projects.get(view)?.kind !== 'scratch') return;
  if (!inThisWindow && ui.out.has(view)) return void call('host.window', { do: 'front', project: view }).catch(fail);
  ui.peek = false;
  if (view === 'empty') page.focus = '.empty-window .key';
  if (records.projects.get(view)?.kind === 'folder') {
    localStorage.setItem(projectHistoryKey('align52.lastProject'), view);
    localStorage.setItem(projectHistoryKey('align52.visited.' + view), String(Date.now()));
  }
  ui.view = view;
  if (ui.ready && page.error && (!page.errorFor || page.errorFor !== view)) clearError();
  if (view !== 'empty' && view !== 'statistics') {
    const pane = L.selectedPane(layout(view));
    if (pane?.active) focusTerminal(pane.active);
  }
  redraw();
}

/** A project name takes the person back to their terminal. Explicit Project actions
 * alone move focus to the plan (“The workspace”). */
function terminalTab(project: string) {
  const l = layout(project);
  const active = L.selectedPane(l)?.active;
  const candidates = [active, active && records.previews.get(active)?.terminal_id, lastTerminal.get(project), ...L.tabs(l)];
  return candidates.find((id): id is string => !!id && isTerminalTab(id) && !!L.paneOf(l, id));
}
export function showTerminals(project: string, inThisWindow = false) {
  if (!inThisWindow && ui.out.has(project)) return void call('host.window', { do: 'front', project, at: project }).catch(fail);
  const id = running(project).length || project === LOOSE ? terminalTab(project) : L.paneOf(layout(project), L.PROJECT) ? L.PROJECT : undefined;
  if (id) {
    setLayout(project, (l) => L.open(l, id));
    const pane = L.paneOf(layout(project), id);
    // “The workspace”: restore the caret when this pane is drawn, including
    // when its WebKit window is coming back before its next animation frame.
    if (pane && id !== L.PROJECT) page.focus = `.pane[data-pane="${CSS.escape(pane.id)}"] .term:not([hidden]) .xterm-helper-textarea`;
  }
  show(project, inThisWindow);
}
function boardAction(project: string, action: 'show' | 'hide', previous?: string) {
  if (!hasProjectTab(project)) return;
  const plan = placeOf(project, L.PROJECT);
  if (plan !== undefined && plan !== 'here') return void frontTab(project, L.PROJECT);
  if (WINDOW && !plan) return void home(project, 'board:' + project).catch(fail);
  if (WINDOW && action === 'hide') {
    // Restore a detached board to the main window's layout before hiding it.
    commit(project, root => L.hideBoard(L.putBack(root, L.PROJECT)));
    return;
  }
  setLayout(project, l => L.toggleBoard(l, previous, action));
  const next = L.selectedPane(layout(project))?.active;
  if (next === L.PROJECT) focusTabSoon(project, next);
  else if (next) focusTerminal(next);
}

export function switchProject(project: string) {
  boardAction(project, L.boardShortcut(layout(project)), terminalTab(project));
}
export const hideBoard = (project: string) => boardAction(project, 'hide');
export const restoreBoard = (project: string) => boardAction(project, 'show');

export function showProject(project: string) {
  if (!rootLayout(project).boardHidden) return showTerminals(project);
  if (ui.out.has(project)) return void home(project, 'board:' + project).catch(fail);
  show(project);
  restoreBoard(project);
}

// ——— “Same page”: Project beside a terminal ———

/** What Open beside paired: a terminal, the pane it stands in, and the pane at its right that Project took. Made only
 *  by Open beside, never guessed from where panes stand; kept for as long as this window runs. */
type Pairing = { terminal: string; home: string; plan: string };
const pairings = new Map<string, Pairing>();
/** The pairing of a project while it holds: it ends when either pane closes or Project moves, out of its pane or out
 *  into a window of its own. */
function pairing(project: string): Pairing | undefined {
  const p = pairings.get(project);
  if (!p) return;
  const l = layout(project);
  if (L.paneOf(l, L.PROJECT)?.id === p.plan && L.paneOf(l, p.terminal)?.id === p.home) return p;
  pairings.delete(project);
}
/** A terminal's agent session while it runs; a shell and an agent that ended have none. */
const agentIn = (terminal: string) => {
  const s = sessionOf(terminal);
  return s && s.state !== 'ended' ? s : undefined;
};
/** The terminal the Project pane is paired with and its agent session, while both panes are open. */
export function besideOf(project: string): { terminal: string; session: string } | undefined {
  const p = pairing(project), s = p && agentIn(p.terminal);
  return p && s ? { terminal: p.terminal, session: s.id } : undefined;
}

/** “Open beside” (`open-beside`): the project's one Project tab moves into a pane at the right of the terminal, taking
 *  60 % of its width, and is paired with it while both stand there; if it already stands paired with this terminal,
 *  that pane shows. Project opens at what the terminal's agent put there (`besideAt`). With the plan in its own window,
 *  that window comes forward and shows it. The keyboard stays where the person was. Nothing waits for it. */
export function openBeside(project: string, from?: string) {
  if (!hasProjectTab(project)) return;
  const l = layout(project), held = pairing(project);
  const terminal = from ?? held?.terminal ?? terminalTab(project);
  // The board in another window comes forward there, and the keyboard stays.
  const plan = placeOf(project, L.PROJECT);
  if (plan !== undefined && plan !== 'here') return void frontTab(project, L.PROJECT, false);
  if (!terminal || !L.paneOf(l, terminal)) return;
  const inProject = current()?.projectTab;
  if (held?.terminal === terminal) setLayout(project, (cur) => ({ ...L.select(cur, held.plan, L.PROJECT), selected: inProject ? held.plan : held.home }));
  else {
    setLayout(project, (cur) => {
      const next = L.besideTerminal({ ...cur, boardHidden: false }, terminal);
      const planPane = L.paneOf(next, L.PROJECT);
      return inProject && planPane ? { ...next, selected: planPane.id } : next;
    });
    const now = layout(project), home = L.paneOf(now, terminal), plan = L.paneOf(now, L.PROJECT);
    if (agentIn(terminal) && home && plan) pairings.set(project, { terminal, home: home.id, plan: plan.id });
  }
  if (!inProject) focusTerminal(terminal);
}

/** Keyboard to a terminal once it is on screen. */
export function focusTerminal(id: string) {
  requestAnimationFrame(() => {
    const e = engines.get(id);
    // “Before ending a running session”. A tab activation can reach this frame
    // after the person has already moved to Find, Stop, Close or their retry key.
    if (ui.sheet || document.activeElement?.closest('[data-ending], .terminal-find, .new-composer')) return;
    if (current()?.id === id && e?.element.isConnected) focus(e.term.textarea);
    else if (L.selectedPane(layout(ui.view))?.active === id) focus('.pane.focus .tab[aria-selected=true]');
  });
}

// Reuse the workspace's live membership and target subscriptions. Metadata
// probes (Git, Docker, the board outbox) belong to the machine views.
let visiblePlaces: { key: string; places: Places } | undefined;
function observePlaces(owner: PlaceRef) {
  return new Places(owner, {
    records, membership, environments: envStore, peer: pageClient, live: pageLive, call, storage: localStorage,
  });
}

// The Machines surface stays mounted while a machine or its Add flow is open.
export const managingProjects = new Set<string>();

/** Background sidebar groups borrow a snapshot without replacing the visible observer. */
export function sidebarMachines(owner: PlaceRef) {
  const visible = visiblePlaces?.key === recordKey(owner.target, owner.project_id);
  const places = visible ? visiblePlaces!.places : observePlaces(owner);
  try { return destinations(places.read()); }
  finally { if (!visible) places.close(); }
}

export function workspacePlaces(project = ui.view) {
  const owner = projectOwner(project);
  const key = recordKey(owner.target, owner.project_id);
  if (visiblePlaces?.key !== key) {
    visiblePlaces?.places.close();
    visiblePlaces = { key, places: observePlaces(owner) };
  }
  return visiblePlaces.places;
}

export function placeInFocus(project = ui.view, pane = L.selectedPane(layout(project))): TabPlace {
  const owner = projectOwner(project);
  const home = { ...owner, checkout: records.getRecord('projects', owner.target, owner.project_id)?.folder ?? '' };
  const draft = pane?.active && L.isEmptyTab(pane.active) ? rootLayout(project).places?.[pane.active] : undefined;
  const ref = draft ?? panePlace(pane, home, tab => {
    const id = records.previews.get(tab)?.terminal_id ?? tab;
    if (!isTerminalTab(id)) return;
    const saved = rootLayout(project).places?.[id];
    if (saved) return saved;
    const target = tabTargetOf(id, targetOf(records.projects.get(project)));
    const slice = records.forTarget(target);
    const term = slice.terminals.get(terminalId(id));
    const project_id = term?.project_id ?? sessionOf(id, target)?.project_id ?? ui.starting.get(id)?.project ?? project;
    return { target, project_id, checkout: slice.projects.get(project_id)?.folder ?? term?.cwd ?? '' };
  });
  const place = workspacePlaces(project).route(ref);
  return place ? tabPlace(place) : ref;
}

// The first edit keeps an otherwise disposable vacant tab. Its destination
// is already visible. Persist only that address, without publishing another
// window render. A conflict or a later remote layout still notifies normally.
export function keepVacant(project: string, place: TabPlace) {
  if (WINDOW) return setLayout(project, l => retarget(l, L.VACANT, place));
  layoutStore.edit(project, root => root.places?.[L.VACANT] || !L.paneOf(root, L.VACANT)
    ? root : retarget(root, L.VACANT, place), true, false);
}

export function rememberFocus(project: string, ref: PlaceRef, id: string) {
  const places = workspacePlaces(project);
  const place = places.find(ref);
  const run = place?.sessions.find(r => r.terminal?.id === terminalId(id) || r.session?.terminal_id === terminalId(id));
  if (run) places.used(ref, run);
}

/** Reuse a running terminal in its own pane, or give the chosen checkout a New tab. */
export function visitPlace(project: string, choice: Place | ProjectMachine, id?: string) {
  const to = destination(choice);
  if (!to || !records.projects.get(project)?.open) return;
  const place = workspacePlaces(project).find(to.place);
  if (!place) return;
  const terminal = id ?? destination(place)?.terminal;
  if (!terminal) {
    if (ui.view !== project || ui.peek) show(project);
    if (ui.view === project) openEmptyTab(place);
    return;
  }
  if (!records.forTarget(place.target).terminals.has(terminal)) return;
  const tab = terminalTabId(place.target, terminal);
  const window = placeOf(project, tab);
  if (ui.out.has(project) || window && window !== 'here') return frontTab(project, tab);
  envStore.tabTarget.set(tab, place.target);
  setLayout(project, l => L.launchTab(l, tab, undefined, null, tabPlace(place)));
  show(project);
}

export function stepMachine(project: string, delta: 1 | -1) {
  const places = workspacePlaces(project);
  const from = places.route(placeInFocus(project));
  const next = from && machineStep(destinations(places.read()), from.machine, delta);
  if (next) visitPlace(project, next);
}

/** Every opening has its own identity, even twice at the same address. */
export function openEmptyTab(ref: PlaceRef, into?: string, agent?: string) {
  const project = ui.view;
  const place = isScratchWorkspace(project) ? {...ref, checkout:''} : workspacePlaces(project).route(ref);
  if (!place) return;
  const id = 'new:' + uuid7();
  const draft = drafts.get(project, id);
  draft.previous = L.selectedPane(layout(project))?.active;
  draft.opener = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  draft.agent = agent;
  setLayout(project, l => retarget(L.open(l, id, into), id, place));
  return id;
}

// Only the parent machine has a user-facing name. Keep the legacy local
// sandbox tag for its existing End sandbox control.
export function machineTarget(target: TargetId) {
  const parent = envStore.environmentById(target)?.sandbox_machine;
  return parent && parent !== LOCAL_TARGET ? parent : target;
}

export function machineName(target: TargetId) {
  target = machineTarget(target);
  if (target === LOCAL_TARGET) return 'This computer';
  if (target === SANDBOX_TARGET || envStore.isSandboxTarget(target)) return 'Sandbox';
  const env = envStore.environmentById(target);
  if (env) return env.name;
  const member = membership.projects.flatMap(g => g.members).find(m => m.target === target);
  return member ? memberName(member) : target.slice(-6);
}

export function quickStarts(project: string, place: PlaceRef) {
  // Sidebar rows already carry the live snapshot of their own project.
  const live = 'live' in place ? place.live : isScratchWorkspace(project) ? pageLive(place.target) : workspacePlaces(project).route(place)?.live;
  if (!live) return [];
  const agents = records.forTarget(place.target).agents;
  return ['', ...(project === LOOSE ? [] : [...agents.values()].filter(runs).map(a => a.id))];
}

export function quickStart(project: string, into?: string, agent = '', destination?: TabPlace) {
  const pane = L.panes(layout(project)).find(p => p.id === into) ?? L.selectedPane(layout(project));
  const place = destination ? tabPlace(destination) : placeInFocus(project, pane);
  if (!quickStarts(project, place).includes(agent)) return;
  const preserveDraft = !!pane?.active && L.isEmptyTab(pane.active) && !!drafts.get(project,pane.active).prompt;
  if (isScratchWorkspace(project)) return agent ? startAgent(project, agent, into) : newTerminal(project, { into, preserveDraft });
  if (destination && (ui.view !== project || ui.peek)) show(project);
  if (!agent) return newTerminal(project, { into, destination: place, preserveDraft });
  const health = records.forTarget(place.target).agents.get(agent);
  const options = sessionChoice(health?.choices, pref('session_defaults').find(row => row.agent === agent)).args;
  localStorage.setItem('align52.lastSessionAgent', agent);
  localStorage.setItem('align52.lastSessionTime', String(Date.now()));
  const id = uuid7();
  const cancel = awaitAgentTab(id, project, pane?.id, undefined, place);
  return workspacePlaces(project).startSession(place, agent, '', options, id)
    .catch(error => { cancel(); fail(error); });
}

// Only an outstanding launch needs to place a secondary core's incoming tab.
export function followLaunches(target: TargetId) {
  if ([...agentTabs.values()].some(entry => entry.target === target)) return reconcile();
  if (!pageLive(target)) return;
  for (const [, l] of layoutStore.entries()) {
    if (Object.entries(l.places ?? {}).some(([id, p]) => !L.isEmptyTab(id) && p.target === target && !ui.starting.has(id) && !records.forTarget(target).terminals.has(terminalId(id)))) {
      return reconcile();
    }
  }
}

/** A new terminal in a workspace: a login shell, or `argv`; in pane `into`, or in a new pane
 *  beside it along `axis`. With `type`, that command is typed into the shell once it is live, so
 *  an agent started this way runs under the shell's observer like one the person typed. */
export function newTerminal(project: string, opts: { into?: string; destination?: TabPlace; target?: TargetId; preserveDraft?:boolean; axis?: 'x' | 'y'; argv?: string[]; title?: string; type?: string; agent?: string } = {}) {
  const id = uuid7();
  const place = opts.destination, target = place?.target ?? opts.target;
  if (target) envStore.tabTarget.set(id, target);
  ui.starting.set(id, { project: project === LOOSE ? null : place?.project_id ?? project, argv: opts.argv ?? [], ...(opts.title ? { title: opts.title } : {}), ...(opts.agent ? { agent: opts.agent } : {}) });
  if (opts.type) ui.typing.set(id, opts.type);
  setLayout(project, (l) => {
    const into = opts.into ?? L.selectedPane(l)?.id;
    if (!opts.axis || !into) return L.launchTab(l, id, into, opts.preserveDraft ? null : undefined, place);
    const split = L.split(l, into, opts.axis, id);
    if (place) (split.places ??= {})[id] = tabPlace(place);
    return split;
  });
  ui.view = project;
  focusTerminal(id);
  redraw();
  return id;
}

const attaching = new Map<string, ReturnType<typeof engine>>();
/** Opens a tab's stream: a terminal this page starts is started by the same call. One the core will not show in one
 *  more place (`conflict`) says so in its pane, in the core's words, and is not asked for again until the person does. */
export async function attach(id: string, again = false) {
  const target = recordTargetOf(id);
  if (!pageLive(target)) return;
  const e = engine(id);
  if (e.attached || attaching.get(id) === e || ((ui.full.has(id) || ui.openErrors.has(id)) && !again)) return;
  attaching.set(id, e);
  const start = ui.starting.get(id);
  try {
    const project = start && projectOf(id);
    const ref = project && rootLayout(project).places?.[id];
    await e.attach(start, ref ? { places: workspacePlaces(project), ref } : undefined);
    if (engines.get(id) !== e) return;
    ui.openErrors.delete(id);
    ui.full.delete(id);
    ui.starting.delete(id);
    const attachedTarget = tabTargetOf(id);
    if (attachedTarget !== LOCAL_TARGET && envStore.rollouts.get(attachedTarget)?.phase === 'ready') {
      envStore.clearRollout(attachedTarget);
    }
    const typed = ui.typing.get(id);
    if (typed) {
      ui.typing.delete(id);
      e.type(typed + '\r');
    }
  } catch (err) {
    if (engines.get(id) !== e) return;
    if (!start && err instanceof CallError && err.code === 'conflict') ui.full.set(id, sentence(err.message));
    else ui.openErrors.set(id, err instanceof Error ? err.message : String(err));
  } finally {
    if (attaching.get(id) === e) attaching.delete(id);
  }
  redraw();
}

/** A sandbox owns its terminals, including those in the background or another
 *  window. Exited history and the menu's private sign-in are not sessions. */
export function lastSandboxTerminal(id: string): boolean {
  const target = tabTargetOf(id);
  if (!envStore.isSandboxTarget(target) || isRemoteTab(id) || sandboxStore.byId(target)?.state !== 'running') return false;
  const other = (tid: string) => tid !== id && !ui.stopping.has(tid);
  for (const t of records.forTarget(target).terminals.values()) {
    if (other(t.id) && t.state === 'running' && !isSignInTerminal(t)) return false;
  }
  for (const [tid, owner] of envStore.tabTarget) {
    if (owner !== target || !other(tid)) continue;
    const t = records.terminals.get(tid);
    if (ui.starting.has(tid) || (t?.state === 'running' && !isSignInTerminal(t))) return false;
  }
  return true;
}

/** Closing a tab: a terminal closes as `closeTerminal` says. A preview is closed for good: its record goes, and the
 *  keyboard is its terminal's again. */
export function closeTab(project: string, id: string) {
  if (L.isEmptyTab(id)) {
    const signIn = menuSignIn.get();
    if (signIn?.draft === drafts.get(project,id) && signIn.phase !== 'signed-in') cancelMenuSignIn();
    if (id === L.VACANT) {
      setLayout(project, l => L.showBoard(L.close(l,id)));
      return focusTabSoon(project,L.PROJECT);
    }
    const {previous, opener} = drafts.get(project, id);
    const active = L.selectedPane(layout(project))?.active === id;
    setLayout(project, l => closeDraft(l, id, previous));
    const next = L.selectedPane(layout(project))?.active;
    if (active && opener && opener !== document.body && !opener.closest('.xterm') &&
        (opener.isConnected || opener.matches('.newt'))) {
      const label = opener.getAttribute('aria-label');
      const key = label && (opener.closest('.bar') || opener.matches('.newt')) ? '.bar button[aria-label="' + CSS.escape(label) + '"]' : undefined;
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && ui.view === project) focus(key ?? opener);
      });
    }
    else if (active && next && !L.isEmptyTab(next)) focusTerminal(next);
    if (ui.view === project && isScratchWorkspace(project) && !next && !hasScratchSessions()) show('empty');
    return;
  }
  if (L.isPageTab(id)) {
    let focusedProject = false;
    setLayout(project, (l) => {
      const wasActive = L.paneOf(l, id)?.active === id;
      const next = L.close(l, id);
      if (wasActive && L.paneOf(next, L.PROJECT)) {
        focusedProject = true;
        return L.open(next, L.PROJECT);
      }
      return next;
    });
    if (focusedProject) {
      focusTabSoon(project, L.PROJECT);
      return;
    }
    const active = L.selectedPane(layout(project))?.active;
    if (active) focusTerminal(active);
    return;
  }
  if (id.startsWith('result:') || isSandboxDiffTab(id)) {
    setLayout(project, (l) => L.close(l, id));
    const next = L.selectedPane(layout(project))?.active;
    if (next) focusTerminal(next);
    return;
  }
  // Closing a detached Project returns it to its main window.
  if (id === L.PROJECT) return WINDOW ? putBack(project, id) : switchProject(project);
  if (isRemoteTab(id)) {
    const target = tabTargetOf(id);
    const rollout = envStore.rollouts.get(target);
    pendingTabs.get(project)?.delete(id);
    const wasOpening = envStore.opening.has(id);
    if (wasOpening) {
      void stopFetch(id).catch(() => {});
      envStore.opening.delete(id);
    }
    const wasPreparing = envStore.preparing.has(target);
    if (wasPreparing) {
      void stopPreparing(target).catch(() => {});
    }
    pendingSandboxLaunches.delete(target);
    envStore.clearRemoteTab(target, id);
    const stillConnecting = [...envStore.remoteTabs.values()].some((t) => t.target === target && t.connecting);
    if (!stillConnecting && rollout && rollout.phase !== 'ready' && rollout.phase !== 'failed') {
      void cancelEnvironment(target, rollout.attempt).catch(() => {});
    }
    if (!wasPreparing && target !== SANDBOX_TARGET && envStore.isSandboxTarget(target) && !records.forTarget(target).terminals.size) {
      void endSandbox(target, openSandboxDiff).catch(fail);
    }
    setLayout(project, (l) => L.close(l, id));
    const next = L.selectedPane(layout(project))?.active;
    if (next) focusTerminal(next);
    return;
  }
  const shows = records.previews.get(id);
  if (ui.stopping.has(id)) return;
  if (!shows && lastSandboxTerminal(id)) {
    void endSandbox(tabTargetOf(id), openSandboxDiff).catch(fail);
    return;
  }
  const target = tabTargetOf(id);
  if (!shows && envStore.isSandboxTarget(target) && records.forTarget(target).terminals.get(terminalId(id))?.state === 'running') {
    // Count pending closes immediately so two quick crosses still end the copy.
    ui.stopping.add(id);
    void stop(project, id, true).catch(error => {
      ui.stopping.delete(id);
      fail(error);
    });
    return;
  }
  if (!shows) return void closeTerminal(project, id);
  void call('delete', { c: 'previews', id }).catch(fail);
  records.previews.delete(id);
  setLayout(project, (l) => L.close(l, id));
  focusTerminal(shows.terminal_id);
}

const ENDED: Runs = { state: 'ended', what: [], session: null };

/** What runs in a terminal, as the core says when asked: never guessed here. One the page is stopping, or whose row
 *  says it is not running, has ended; one the core cannot answer for runs something it cannot name. */
export async function runsIn(id: string): Promise<Runs> {
  const target = recordTargetOf(id);
  const t = records.forTarget(target).terminals.get(terminalId(id));
  if (!t || t.state !== 'running' || ui.stopping.has(id)) return ENDED;
  const conn = pageClient(target);
  if (!conn) return { state: 'unknown', what: [], session: null };
  try {
    return await conn.call('terminal.runs', { id: terminalId(id) });
  } catch (e) {
    return e instanceof CallError && e.code === 'gone' ? ENDED : { state: 'unknown', what: [], session: null };
  }
}

export type EndRequest =
  | { kind: 'close-tab'; project: string; id: string; runs: Runs }
  | { kind: 'stop'; project: string; id: string; runs?: Runs }
  | { kind: 'close-workspace'; project: string; scratch?: boolean; busy: { id: string; runs: Runs }[]; total?: number; terminals?: string[]; sandboxes?: { id: string; name: string }[] }
  | { kind: 'discard'; project: string; id: string; thought: Thought; runs: Runs };
export interface Countdown {
  request: EndRequest;
  phase: 'countdown' | 'sending' | 'failed';
  reason?: string;
  deadline: number;
  timer: number;
  returnTo: HTMLElement | null;
}
export const countdowns = new Map<string, Countdown>();
const checking = new Set<string>();

export function cancelEnding(key: string, restoreFocus = false) {
  const pending = countdowns.get(key);
  if (!pending) return;
  clearTimeout(pending.timer);
  countdowns.delete(key);
  redraw();
  if (restoreFocus) {
    const active = current()?.id;
    if (pending.request.kind !== 'close-workspace' && active && active !== key) focusTerminal(active);
    else if (pending.returnTo?.isConnected) focus(pending.returnTo);
    else if (pending.request.kind !== 'close-workspace') focusTerminal(key);
  }
}

/** Package 31. The deadline and every retry belong to the original session or project. */
export async function finishEnding(request: EndRequest) {
  const project = request.project;
  const id = request.kind === 'close-workspace' ? project : request.id;
  const previous = countdowns.get(id);
  if (previous?.phase === 'sending') return;
  const returnTo = previous?.returnTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  clearTimeout(previous?.timer);
  countdowns.set(id, { request, phase: 'sending', timer: 0, deadline: 0, returnTo });
  redraw();
  try {
    if (request.kind === 'close-workspace') {
      if (request.scratch) {
        await finishCloseScratch();
        const scratchSet = new Set(scratchSources());
        for (const [key, other] of countdowns) {
          if (key !== id && scratchSet.has(other.request.project)) cancelEnding(key);
        }
      } else {
        await finishClose(project, (request.total ?? 0) > 0 || request.busy.length > 0, request.sandboxes ?? []);
        for (const [key, other] of countdowns) {
          if (key !== id && other.request.project === project) cancelEnding(key);
        }
      }
    } else if (request.kind === 'discard') {
      const thought = records.thoughts.get(request.thought.id) ?? request.thought;
      const stopsCopy = resultTerminal(thought)?.id === id;
      if (stopsCopy) await stop(project, id, false);
      await discardChanges(thought, stopsCopy);
    } else {
      await stop(project, id, request.kind === 'close-tab');
    }
    const actedHere = document.activeElement?.closest<HTMLElement>('[data-ending]')?.dataset.ending === id;
    cancelEnding(id);
    if (actedHere && request.kind === 'stop') {
      const active = current()?.id;
      if (active) focusTerminal(active);
      else if (returnTo?.isConnected) focus(returnTo);
    }
  } catch (error) {
    countdowns.set(id, { request, phase: 'failed', reason: error instanceof Error ? error.message : String(error), timer: 0, deadline: 0, returnTo });
    redraw();
  }
}

function beforeEnding(key: string, request: EndRequest) {
  const deadline = Date.now() + 10_000;
  const timer = window.setTimeout(() => finishEnding(request), 10_000);
  const returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  countdowns.set(key, { request, phase: 'countdown', deadline, timer, returnTo });
  redraw();
}

// “Packages, send-off and results”. Reversing an integrated change acts on the
// project. Only the session still using this task’s working copy can be stopped.
function resultTerminal(t: Thought) {
  if (!t.workdir || t.workdir.changes === 'kept' || t.workdir.changes === 'discarded') return;
  const session = records.sessions.get(t.session_id ?? '');
  const terminal = records.terminals.get(session?.terminal_id ?? '');
  if (terminal?.state === 'running' && session?.state !== 'ended' && session?.thought_id === t.id &&
      sessionOf(terminal.id)?.id === session.id) return terminal;
}

/** “Ending running work”. Discard shares the terminal's Undo deadline when it would stop a process. */
export async function discardResult(t: Thought) {
  const terminal = resultTerminal(t);
  if (!terminal) return discardChanges(t);
  const runs = await runsIn(terminal.id);
  const pending = countdowns.get(terminal.id);
  if (pending?.phase === 'sending' || pending?.request.kind === 'discard') return;
  if (pending) cancelEnding(terminal.id);
  const request: EndRequest = {kind:'discard', id:terminal.id, project:projectOf(terminal.id), thought:t, runs};
  if (runs.state === 'idle' || runs.state === 'ended') return finishEnding(request);
  beforeEnding(terminal.id, request);
}

/** All close keys consult the same process facts, including the cross on a sidebar row. */
export async function closeTerminal(project: string, id: string, kind: 'stop' | 'close-tab' = 'close-tab') {
  const pending = countdowns.get(id);
  if (pending?.phase === 'sending') return;
  if (pending?.request.kind === kind) return finishEnding(pending.request);
  if (pending) cancelEnding(id);
  if (checking.has(id)) return;
  checking.add(id);
  const runs = await runsIn(id).finally(() => checking.delete(id));
  if (runs.state === 'idle') return finishEnding({ kind, project, id, runs });
  if (runs.state === 'ended') return kind === 'close-tab' && closed(project, id);
  beforeEnding(id, { kind, project, id, runs });
}

/** A terminal out of its workspace: its tab, or its row in the background, and its surface. The keyboard goes to the
 *  tab now in front. */
function closed(project: string, id: string) {
  const wasActive = project === ui.view && L.selectedPane(layout(project))?.active === id;
  // An installer whose tab the person closed is let go: its end brings no offer back (followSetups).
  envStore.setups.delete(id);
  ui.starting.delete(id);
  ui.typing.delete(id);
  ui.openErrors.delete(id);
  ui.full.delete(id);
  setLayout(project, (l) => L.close(l, id));
  engines.get(id)?.dispose();
  engines.delete(id);
  const next = L.selectedPane(layout(project))?.active;
  if (next && wasActive) focusTerminal(next);
  else if (isScratchWorkspace(project) && isScratchWorkspace(ui.view) && !hasScratchSessions()) {
    show(workspaces().find((p) => p.kind === 'folder' && !ui.out.has(p.id))?.id ?? 'empty');
  }
}

export function keepInBackground(project: string, id: string) {
  if (countdowns.get(id)?.phase === 'sending') return;
  cancelEnding(id);
  setLayout(project, (l) => L.background(l, id));
  engines.get(id)?.detach();
}

/** Ends a terminal's process; its record and history stay. A run's own stop names its thought. */
async function stop(project: string, id: string, close: boolean) {
  const target = recordTargetOf(id);
  const conn = pageClient(target);
  if (!conn) throw new Error('The environment is offline.');
  const s = sessionOf(id, target);
  const th = thoughtOf(s, target);
  if (th && (s?.state === 'working' || s?.state === 'starting') && !s.adopted) {
    await conn.call('thought.stop', { id: th.id });
  } else {
    await conn.call('terminal.stop', { id: terminalId(id) });
  }
  // Keep the core's last running record from putting a successfully closed tab back.
  if (close) {
    ui.stopping.add(id);
    closed(project, id);
    setTimeout(() => { ui.stopping.delete(id); redraw(); }, 3000);
  }
}

/** A background session back in a tab, with its history; nothing is started. */
export function restore(project: string, id: string) {
  setLayout(project, (l) => L.open(l, id));
  show(project);
  focusTerminal(id);
}

/** Shows the terminal named by a session link: its tab is selected or opened. */
export function focusSession(at: string, via = at) {
  const target = recordTargetOf(at);
  const slice = records.forTarget(target);
  const s = slice.sessions.get(at);
  const id = s?.terminal_id ?? at;
  const termTarget = recordTargetOf(id);
  if (!records.forTarget(termTarget).terminals.has(terminalId(id))) return false;
  if (envStore.isSandboxTarget(termTarget)) envStore.bindSandboxTab(id, termTarget, sandboxProjectId(termTarget));
  const project = projectOf(id);
  // A workspace that is out shows it in its own window, which is brought forward at it.
  if (ui.out.has(project)) return (void call('host.window', { do: 'front', project, at: via }).catch(fail), true);
  if (ui.only && project !== ui.only) return false;
  // A terminal in another of the project's windows is shown there.
  const place = placeOf(project, id);
  if (place !== undefined && place !== 'here') {
    const window = place === 'main' ? undefined : place;
    void (window ? call('host.window', { do: 'front', project, window, at: via }) : home(project, via)).catch(fail);
    return true;
  }
  setLayout(project, (l) => L.open(l, id));
  show(project);
  focusTerminal(id);
  return true;
}

/** Whether an ended session can be resumed: its project is open, it is not on a local server,
 *  it holds a resume handle, and its agent is installed, supported, and supports resume. */
export function canResumeSession(s: Session | undefined, target = targetOf(s as Scoped<Session>)): boolean {
  if (!s || s.state !== 'ended' || !s.resume?.trim()) return false;
  const project = records.forTarget(target).projects.get(s.project_id);
  if (project && !project.open) return false;
  const health = records.forTarget(target).agents.get(s.agent) ?? records.forTarget(target).agents.get(s.agent.trim().toLowerCase());
  return Boolean(health?.resume) && runs(health);
}

/** Whether a session's first action is to resume it rather than to show its terminal: it can be resumed and no
 *  running terminal shows it (a shell its agent ended in shows that shell). */
export function offersResume(s: Session | undefined, target = targetOf(s as Scoped<Session>)): boolean {
  if (!s || !canResumeSession(s, target)) return false;
  const t = s.terminal_id ? records.forTarget(target).terminals.get(s.terminal_id) : undefined;
  return !(t?.state === 'running' && (target !== connectionTarget() || !ui.stopping.has(t.id)) && sessionOf(t.id, target)?.id === s.id);
}

const resumingSessions = new Set<string>();
/** Reopens an ended resumable session in its project (in its previous pane if still open,
 *  else as a new tab) with no prompt, adopted back into the same session record. */
export async function resumeSession(sessionId: string): Promise<boolean> {
  const s = records.sessions.get(sessionId);
  if (!s || !canResumeSession(s) || resumingSessions.has(sessionId)) return false;
  resumingSessions.add(sessionId);
  const oldTab = s.terminal_id ?? undefined;
  try {
    const terminalId = await call('session.resume', { id: sessionId });
    engines.get(terminalId)?.detach();
    ui.openErrors.delete(terminalId);
    ui.full.delete(terminalId);
    ui.stopping.delete(terminalId);
    const project = records.terminals.has(terminalId)
      ? projectOf(terminalId)
      : (records.projects.has(s.project_id) ? s.project_id : LOOSE);
    if (ui.out.has(project)) {
      void call('host.window', { do: 'front', project, at: `terminal:${terminalId}` }).catch(fail);
      return true;
    }
    if (ui.only && project !== ui.only) {
      void sendTo(project, oldTab ?? terminalId, `terminal:${terminalId}`).catch(fail);
      return true;
    }
    const targetPlace = placeOf(project, terminalId) ?? (oldTab ? placeOf(project, oldTab) : undefined);
    if (targetPlace !== undefined && targetPlace !== 'here') {
      const window = targetPlace === 'main' ? undefined : targetPlace;
      void (window ? call('host.window', { do: 'front', project, window, at: `terminal:${terminalId}` }) : home(project, `terminal:${terminalId}`)).catch(fail);
      return true;
    }
    const pane = (oldTab ? L.paneOf(layout(project), oldTab)?.id : undefined) ?? L.paneOf(layout(project), terminalId)?.id;
    setLayout(project, (l) => L.open(l, terminalId, pane));
    show(project);
    focusTerminal(terminalId);
    return true;
  } catch (error) {
    fail(error);
    return false;
  } finally {
    resumingSessions.delete(sessionId);
  }
}

/** A session's details, from the session or its terminal. A terminal with no session, a plain shell, has none. */
export function details(at: string | undefined) {
  const target = recordTargetOf(at ?? '');
  const s = records.forTarget(target).sessions.get(at ?? '') ?? sessionOf(at ?? '', target);
  if (s) open({ kind: 'session', id: s.id, target });
  return !!s;
}

/** A project has one ending decision covering all its processes, including sidebar sessions and running sandboxes.
 *  For Scratch, the same flow ends its terminals with Undo while keeping Scratch available in New session. */
export async function closeWorkspace(project: string) {
  const scratch = isScratchWorkspace(project);
  const key = scratch ? scratchWorkspaceId() : project;
  const pending = countdowns.get(key);
  if (pending) return finishEnding(pending.request);
  if (checking.has(key)) return;
  checking.add(key);
  const all = await Promise.all(runningInWorkspace(key).map(async (t) => ({ id: t.id, runs: await runsIn(t.id) })))
    .finally(() => checking.delete(key));
  const busy = all.filter((t) => t.runs.state === 'running' || t.runs.state === 'unknown');
  const idle = all.filter((t) => t.runs.state === 'idle');
  const sandboxes = scratch ? [] : runningSandboxesOf(project);
  const total = busy.length + idle.length;
  const terminals = [...busy, ...idle].map((t) => t.id);
  if (busy.length || sandboxes.length) {
    return beforeEnding(key, { kind: 'close-workspace', project: key, ...(scratch ? { scratch: true } : {}), busy, total, terminals, sandboxes });
  }
  await finishEnding({ kind: 'close-workspace', project: key, ...(scratch ? { scratch: true } : {}), busy: idle, total: idle.length, terminals, sandboxes: [] });
}

async function finishClose(project: string, stopAll: boolean, sandboxes: readonly { id: string; name: string }[] = []) {
  // End every running sandbox first via host.sandbox_end: usage is exported before container teardown, clean
  // worktrees are tidied, and any unreviewed sandbox changes stay on disk as awaiting_settle for later review.
  const liveSandboxes = new Map<string, string>();
  for (const sb of sandboxes) liveSandboxes.set(sb.id, sb.name);
  for (const sb of runningSandboxesOf(project)) liveSandboxes.set(sb.id, sb.name);
  for (const sbId of liveSandboxes.keys()) {
    await endSandbox(sbId);
  }
  // Stop any sandbox starts still downloading or preparing under this project.
  for (const tab of [...envStore.remoteTabs.values()]) {
    if (tab.project !== project) continue;
    if (tab.target === SANDBOX_TARGET || envStore.isSandboxTarget(tab.target)) {
      closeTab(project, tab.id);
    }
  }
  const releaseBoard = beginClosingProject(project);
  clearError(project);
  try {
    await call('project.close', { id: project, stop: stopAll || running(project).length > 0 });
  } finally {
    releaseBoard();
  }
  for (const id of [...L.tabs(layout(project)), ...layout(project).background]) {
    ui.starting.delete(id);
    ui.openErrors.delete(id);
    ui.full.delete(id);
    ui.typing.delete(id);
    engines.get(id)?.dispose();
    engines.delete(id);
  }
  if (ui.view === project) show(workspaces().find((p) => p.kind === 'folder' && p.id !== project && !ui.out.has(p.id))?.id ?? 'empty');
}

async function finishCloseScratch() {
  const ids = scratchSources();
  const live = runningInWorkspace(scratchWorkspaceId());
  for (const term of live) {
    await stop(term.project_id ?? LOOSE, term.id, true);
  }
  for (const pid of ids) {
    const l = layout(pid);
    for (const id of [...L.tabs(l), ...l.background]) {
      closed(pid, id);
    }
  }
  if (isScratchWorkspace(ui.view)) {
    show(workspaces().find((p) => p.kind === 'folder' && !ui.out.has(p.id))?.id ?? 'empty');
  }
}

/** Projects the core still knows that are not currently open, most recently used first (at most `limit`). */
export function recentClosedProjects(limit = 5): Project[] {
  const closed = [...records.projects.values()].filter((p) => p.kind === 'folder' && !p.open && p.available);
  if (!closed.length) return [];
  const used = new Map<string, number>();
  for (const p of closed) {
    let at = 0;
    try { at = Number(localStorage.getItem(projectHistoryKey('align52.visited.' + p.id))) || 0; } catch { /* ignore */ }
    used.set(p.id, at);
  }
  for (const card of records.cards.values()) {
    if (card.project_id && card.used && used.has(card.project_id)) {
      used.set(card.project_id, Math.max(card.used, used.get(card.project_id) ?? 0));
    }
  }
  for (const session of records.sessions.values()) {
    if (used.has(session.project_id)) {
      used.set(session.project_id, Math.max(madeAt(session.id), used.get(session.project_id) ?? 0));
    }
  }
  return closed
    .sort((a, b) => (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0) || b.id.localeCompare(a.id) || a.name.localeCompare(b.name))
    .slice(0, limit);
}

/** Reopens a closed project the core still knows, restoring its saved place in the sidebar order without stale errors. */
export async function reopenWorkspace(p: Pick<Project, 'id' | 'folder'>) {
  try {
    clearError(p.id);
    const id = await call('project.add', { id: p.id, folder: p.folder });
    dismiss();
    showTerminals(id);
    return true;
  } catch (e) {
    fail(e, p.id);
    return false;
  }
}

/** “The workspace”: an empty folder opens on its plan. Only New terminal starts a shell. */
export async function openWorkspace(folder: string, create = false) {
  try {
    const id = await call('project.add', { id: uuid7(), folder, create });
    dismiss();
    showTerminals(id);
    if (!serves('pages.list') && !running(id).length) await newTerminal(id);
    return true;
  } catch (e) {
    fail(e);
    return false;
  }
}

export async function pickFolder(target: TargetId = LOCAL_TARGET) {
  if (ui.sheet) dismiss();
  if (target !== LOCAL_TARGET) {
    open({ kind: 'remote-folder', target });
    return false;
  }
  const folder = await call('host.pick', { folder: true }).catch(fail);
  return folder ? openWorkspace(folder,false) : false;
}

export function laptopCommands(): AgentCommand[] {
  return (records.forTarget(LOCAL_TARGET).prefs.get('agent_commands')?.value ?? []) as AgentCommand[];
}

export function startAgent(project: string, agent: string, into?: string, pick?: SessionPick, prompt = '', placed?: () => void) {
  localStorage.setItem('align52.lastSessionAgent', agent);
  localStorage.setItem('align52.lastSessionTime', String(Date.now()));
  const health = records.agents.get(agent);
  const managed = connectionTarget() !== LOCAL_TARGET || health?.shell_observer === false || health?.own || laptopCommands().some(c => c.agent === agent);
  const options = pick ?? sessionChoice(health?.choices, pref('session_defaults').find(row => row.agent === agent)).args;
  if (!prompt && !Object.keys(options).length && (!managed || project === LOOSE)) {
    const terminal = newTerminal(project, { into, title: agentName(agent), type: !managed ? agent : health?.program || agent, agent });
    placed?.();
    return terminal;
  }
  // The core attaches the adapter when the shell cannot observe this command.
  show(project);
  const id = uuid7();
  const cancel = awaitAgentTab(id, project, into ?? L.selectedPane(layout(project))?.id, placed);
  return call('thought.capture', {
    id, source: prompt ? 'sheet' : 'typed', text: prompt, strokes: [], project_id: project, agent, ...options,
  }).catch(error => { cancel(); fail(error); });
}

// A primary-target switch reloads the document. Carry only the user's launch
// choice across that reload. The destination core supplies the project and
// agent inventory. Nothing may launch on the departing page.
const launchKey = 'align52.environment.launch';
type Launch = { scratch?: boolean; target: TargetId; id: string; agent: string; source: TargetId; project: string; prompt?: string; pick?: SessionPick };
/** Starts the agent of `launch` in `project` on the environment in front, with what the person picked where they
 *  asked for the session, as far as the agent there offers it, or as chosen where it lists no models yet
 *  (session-choice.ts `launchPick`). */
async function startLaunched(project: string, launch: Launch, agent: AgentHealth | undefined, into?: string, placed?: () => void) {
  envStore.clearRollout(launch.target);
  let pick = launch.pick;
  if (launch.source !== launch.target && pick) {
    const saved = pref('session_defaults').find(row => row.agent === launch.agent);
    const got = launchPick(agent?.choices, saved, pick);
    const place = envStore.environmentById(launch.target)?.name ?? 'the selected environment';
    if ('missing' in got && got.missing === 'model') {
      throw Error(`${agentName(launch.agent)} has not offered the selected model on ${place}. Choose a model in New session.`);
    }
    if ('missing' in got) {
      throw Error(`${agentName(launch.agent)} has not offered the selected effort on ${place}. Choose an effort in New session.`);
    }
    pick = got.pick;
  }
  await startAgent(project, launch.agent, into, pick, launch.prompt, placed);
}
export function resumeEnvironmentLaunch() {
  const saved = sessionStorage.getItem(launchKey);
  if (!saved) return;
  const launch = JSON.parse(saved) as Launch;
  if (launch.target !== connectionTarget() || !ui.ready) return;
  sessionStorage.removeItem(launchKey);
  const start = async (project: string) => {
    show(project);
    if (envStore.environmentById(launch.target)?.sandbox) await laptopSettingsReady();
    let agent = records.agents.get(launch.agent);
    if (!agent?.checked) {
      const inventory = await call('agents.detect', { agents: [launch.agent], unchecked: true });
      agent = inventory.agents.find(item => item.id === launch.agent) ?? records.agents.get(launch.agent);
    }
    if (runs(agent)) {
      await startLaunched(project, launch, agent);
    } else if (launch.target === LOCAL_TARGET) {
      fail(new Error('The selected agent is unavailable on this computer.'));
    } else {
      // Where the offer to set the agent up is decided: this computer says whether it has an installer for it there
      // (host.environment_agent_setup), and the environment only whether the agent's program was found.
      const setup = await setupOfferFor(launch.target, launch.agent, agent);
      const asked = { source: launch.source, pick: launch.pick, prompt: launch.prompt };
      envStore.registerRemoteTab({ ...launch, project, connecting: false, title: 'Start session' });
      envStore.setMissingAgent({ target: launch.target, id: launch.id, agent: launch.agent, project, ...(setup ? { setup, launch: asked } : {}) });
      showPendingTab(project, launch.id);
    }
  };
  // Project ids belong to one core. Resolve Scratch again after switching targets,
  // before trying any checkout or the folder that was last in view.
  if (launch.scratch) {
    const scratch = scratchWorkspaceId();
    if (scratch === LOOSE) return fail(new Error('Scratch is unavailable on this environment.'));
    return void start(scratch).catch(fail);
  }
  const membership = groupOf({ target: launch.source, project_id: launch.project, checkout: '' });
  const member = membership?.members.find(m => m.target === launch.target);
  const existing = member ? records.projects.get(member.project_id) : launch.source === launch.target && records.projects.get(launch.project);
  const isSandbox = !!envStore.environmentById(launch.target)?.sandbox;
  const sandboxFolder = isSandbox ? [...records.projects.values()].find(p => p.open && p.folder === '/work') : undefined;
  const folder = sandboxFolder || existing || records.projects.get(ui.view);
  if (folder?.open && folder.kind === 'folder') return void start(folder.id).catch(fail);
  if (isSandbox) {
    void call('project.add', { id: uuid7(), folder: '/work' }).then(start).catch(fail);
    return;
  }
  if (launch.target === LOCAL_TARGET) {
    void call('host.pick', { folder: true }).then(async path => {
      if (path) await start(await call('project.add', { id: uuid7(), folder: path }));
    }).catch(fail);
  } else open({ kind: 'remote-folder', target: launch.target, onPick: path => {
    void call('project.add', { id: uuid7(), folder: path }).then(start).catch(fail);
  } });
}

export async function startSandboxSession(project: Project, agent: string, pick?: SessionPick, prompt?: string, image?: string) {
  let shown: string | undefined;
  const reveal = (tabId: string) => {
    if (shown === tabId) return;
    shown = tabId;
    show(project.id);
    showPendingTab(project.id, tabId);
  };
  try {
    const { tabId, stopped } = await startSandboxRequest(project, agent, pick, prompt, reveal, image);
    // The person stopped the download of its way out or its agent's fill: nothing of the sandbox is left, and its tab
    // goes with it.
    if (stopped) closeTab(project.id, tabId);
    else reveal(tabId);
  } catch (e) {
    // The tab showed the start's stages from the start: a start that failed takes it away, and its sentence is said.
    if (shown) closeTab(project.id, shown);
    throw e;
  }
}

/** The session a sign-in in the New session menu was for, in the sandbox it signed in (sandbox-signin-menu.ts): the
 *  window goes there, where the agent starts with the prompt. */
export async function startSandboxSessionIn(project: Project, agent: string, opened: OpenedSandbox, pick?: SessionPick, prompt?: string, image?: string) {
  await rememberImage(project, opened.sandbox.image?.trim() || image || preferredSandboxImage(project));
  const tabId = uuid7();
  // As every sandbox session starts (`enterSandbox`): under the real project, the window staying on this computer.
  await enterSandbox(project, agent, { ...opened, preparing: null }, pick, prompt, undefined, tabId, true);
  show(project.id);
  showPendingTab(project.id, tabId);
}

/** The sandbox requests (`align52 sandbox`) this window asks the person about, each at the foot of its session's pane
 *  until it is answered, closed or the session ends (sandbox-ask.ts). */
export const sandboxAsks = new SandboxAsks();
/** Takes up the sandbox requests on this computer's sessions that this window is the one to ask about, and lets go of
 *  those whose session ended. Starts nothing: only the person's Open the sandbox does. */
export function answerSandboxAsks() {
  if (!ui.ready) return;
  sandboxAsks.hear(records.forTarget(LOCAL_TARGET).sessions.values(), {
    local: connectionTarget() === LOCAL_TARGET,
    project: (id) => records.forTarget(LOCAL_TARGET).projects.get(id),
    placeOf,
    keeps: (project) => !WINDOW && (ui.only ? ui.only === project : !ui.out.has(project)),
  });
}
/** The person agreed: starts the sandbox the way the New session sheet does, with the network asked for this one
 *  sandbox, and takes the window there, where the asking agent starts. */
export function openSandboxAsk(ask: Ask) {
  sandboxAsks.open(ask, ({ project: id, agent, network }) => {
    const project = records.forTarget(LOCAL_TARGET).projects.get(id);
    if (!project) {
      fail(new Error('This project is no longer in Align52, so no sandbox was opened.'));
      return;
    }
    void startSandboxSession(withNetwork(project, network), agent).catch(fail);
  });
  redraw();
}
/** The person closed the request: nothing was started, and nothing is. */
export function closeSandboxAsk(ask: Ask) {
  if (sandboxAsks.close(ask)) redraw();
}

export function openSandboxDiff(project: string, tabId: string, into?: string) {
  const target = records.projects.get(project)?.open ? project : LOOSE;
  if (ui.sheet) dismiss();
  setLayout(target, (l) => L.open(l, tabId, into));
  show(target);
}

/** Pending agent launches inside background-connected sandboxes, keyed by thought ID on the sandbox core. */
const sandboxAgentTabs = new Map<string, { target: TargetId; project: string; placeholderTab: string }>();

export async function workProjectOf(target: TargetId): Promise<string> {
  const slice = records.forTarget(target);
  const existing = [...slice.projects.values()].find((p) => p.open && p.folder === '/work');
  if (existing) return existing.id;
  const conn = pageClient(target);
  if (!conn) throw new Error('The sandbox is offline.');
  return conn.call('project.add', { id: uuid7(), folder: '/work' });
}

/** The tabs whose session `finishSandboxLaunch` is starting: no other ready signal takes them for a placeholder. */
const launching = new Set<string>();

async function finishSandboxLaunch(target: TargetId) {
  const launch = pendingSandboxLaunches.get(target);
  if (!launch) return;
  pendingSandboxLaunches.delete(target);
  launching.add(launch.tabId);
  try {
    await startLaunch(target, launch);
  } finally {
    launching.delete(launch.tabId);
  }
}

async function startLaunch(target: TargetId, launch: PendingSandboxLaunch) {
  if (!envStore.remoteTabById(launch.tabId)) return;
  const conn = pageClient(target);
  if (!conn) return;
  const slice = records.forTarget(target);
  try {
    const workProject = await workProjectOf(target);
    if (!envStore.remoteTabById(launch.tabId)) return;
    if (!launch.agent) {
      envStore.clearRollout(target);
      openRemoteShell(target, launch.tabId, launch.project);
      return;
    }
    let agent = slice.agents.get(launch.agent);
    if (!agent?.checked) {
      const inventory = await conn.call('agents.detect', { agents: [launch.agent], unchecked: true });
      agent = inventory.agents.find((item) => item.id === launch.agent) ?? slice.agents.get(launch.agent);
    }
    if (!envStore.remoteTabById(launch.tabId)) return;
    // The agent says there that it is not signed in, where its start would be refused: its tab goes, and the New
    // session menu signs it in in this same sandbox, with the prompt and the choices (sandbox-signin-menu.ts).
    const project = records.forTarget(LOCAL_TARGET).projects.get(launch.project);
    if (launch.opened && project && !launch.signedIn && refusesSignIn(launch.agent, agent, envStore.environmentById(target)?.sandbox_network)) {
      envStore.clearRollout(target);
      envStore.clearRemoteTab(target, launch.tabId);
      pendingTabs.get(launch.project)?.delete(launch.tabId);
      setLayout(launch.project, (l) => L.close(l, launch.tabId));
      signInInMenu({ project, agent: launch.agent, image: launch.opened.sandbox.image, pick: launch.pick, prompt: launch.prompt ?? '' }, launch.opened);
      return;
    }
    if (runs(agent)) {
      envStore.clearRollout(target);
      let pick = launch.pick;
      if (pick) {
        const saved = pref('session_defaults').find((row) => row.agent === launch.agent);
        const got = launchPick(agent?.choices, saved, pick);
        const place = envStore.environmentById(target)?.name ?? 'the sandbox';
        if ('missing' in got && got.missing === 'model') {
          throw Error(`${agentName(launch.agent)} has not offered the selected model on ${place}. Choose a model in New session.`);
        }
        if ('missing' in got) {
          throw Error(`${agentName(launch.agent)} has not offered the selected effort on ${place}. Choose an effort in New session.`);
        }
        pick = got.pick;
      } else {
        pick = sessionChoice(agent?.choices, pref('session_defaults').find((row) => row.agent === launch.agent)).args;
      }
      localStorage.setItem('align52.lastSessionAgent', launch.agent);
      localStorage.setItem('align52.lastSessionTime', String(Date.now()));
      const thoughtId = uuid7();
      sandboxAgentTabs.set(thoughtId, { target, project: launch.project, placeholderTab: launch.tabId });
      await conn.call('thought.capture', {
        id: thoughtId,
        source: launch.prompt ? 'sheet' : 'typed',
        text: launch.prompt ?? '',
        strokes: [],
        project_id: workProject,
        agent: launch.agent,
        ...pick,
      });
      reconcileSandbox(target);
    } else {
      envStore.clearRollout(target);
      envStore.registerRemoteTab({ target, id: launch.tabId, project: launch.project, agent: launch.agent, connecting: false, title: 'Start session' });
      envStore.setMissingAgent({ target, id: launch.tabId, project: launch.project, agent: launch.agent });
      showPendingTab(launch.project, launch.tabId);
    }
  } catch (e) {
    envStore.clearRemoteTab(target, launch.tabId);
    pendingTabs.get(launch.project)?.delete(launch.tabId);
    setLayout(launch.project, (l) => L.close(l, launch.tabId));
    fail(e);
  }
}

/** Keeps a background-connected sandbox's terminals, placeholder swaps and session title in sync with its real project. */
export function reconcileSandbox(target: TargetId) {
  if (!ui.ready) return;
  const project = sandboxProjectId(target);
  const slice = records.forTarget(target);
  for (const term of slice.terminals.values()) {
    // An agent's sign-in run by the New session menu belongs to no tab (sandbox-signin-menu.ts).
    if (!isSignInTerminal(term)) envStore.bindSandboxTab(term.id, target, project);
  }
  for (const [thoughtId, entry] of [...sandboxAgentTabs]) {
    if (entry.target !== target) continue;
    const thought = slice.thoughts.get(thoughtId);
    const termId = slice.sessions.get(thought?.session_id ?? '')?.terminal_id;
    if (termId && slice.terminals.has(termId)) {
      sandboxAgentTabs.delete(thoughtId);
      envStore.bindSandboxTab(termId, target, entry.project);
      envStore.clearRollout(target);
      const paneId = L.paneOf(layout(entry.project), entry.placeholderTab)?.id;
      const wasActive = ui.view === entry.project && L.selectedPane(layout(entry.project))?.active === entry.placeholderTab;
      envStore.clearRemoteTab(target, entry.placeholderTab);
      pendingTabs.get(entry.project)?.delete(entry.placeholderTab);
      setLayout(entry.project, (l) => L.close(L.open(l, termId, paneId), entry.placeholderTab));
      if (wasActive || ui.view === entry.project) focusTerminal(termId);
    } else if (thought?.phase === 'failed') {
      sandboxAgentTabs.delete(thoughtId);
      envStore.clearRemoteTab(target, entry.placeholderTab);
      pendingTabs.get(entry.project)?.delete(entry.placeholderTab);
      setLayout(entry.project, (l) => L.close(l, entry.placeholderTab));
      fail(why(thought));
    }
  }
  // Persist the sandbox's session title so it survives ending and app restarts.
  let latestTitle: { id: string; text: string } | undefined;
  for (const s of slice.sessions.values()) {
    const th = s.thought_id ? slice.thoughts.get(s.thought_id) : undefined;
    const title = sandboxFirstLine(s.name) ?? sandboxFirstLine(th?.text);
    if (title && (!latestTitle || s.id > latestTitle.id)) latestTitle = { id: s.id, text: title };
  }
  if (latestTitle) syncSandboxTitle(target, latestTitle.text);
  // Dispose xterm engines for terminals that no longer exist on this sandbox.
  for (const [id, e] of engines) {
    if (tabTargetOf(id) !== target) continue;
    if (slice.terminals.has(terminalId(id)) || ui.starting.has(id)) continue;
    e.dispose();
    engines.delete(id);
    ui.full.delete(id);
    ui.openErrors.delete(id);
  }
}

/** Opens or focuses a running sandbox's session in its real local project. */
export function openSandboxSession(project: string, sandboxId: string, terminalId?: string) {
  // While the New session menu signs the sandbox's agent in, nothing of it opens (sandbox-signin-menu.ts).
  if (signingInSandbox(sandboxId)) return;
  const realProject = records.projects.get(project)?.open ? project : LOOSE;
  const slice = records.forTarget(sandboxId);
  if (terminalId && (slice.terminals.has(terminalId) || records.terminals.has(terminalId))) {
    envStore.bindSandboxTab(terminalId, sandboxId, realProject);
    const place = placeOf(realProject, terminalId);
    if (place !== undefined && place !== 'here') return void frontTab(realProject, terminalId);
    setLayout(realProject, (l) => L.open(l, terminalId));
    show(realProject);
    focusTerminal(terminalId);
    return;
  }
  const existingRemote = [...envStore.remoteTabs.values()].find((t) => t.target === sandboxId);
  if (existingRemote) {
    showPendingTab(realProject, existingRemote.id);
    show(realProject);
    return;
  }
  const liveTerm = [...slice.terminals.values()].find((t) => t.state === 'running' && !ui.stopping.has(t.id) && !isSignInTerminal(t));
  if (liveTerm) {
    envStore.bindSandboxTab(liveTerm.id, sandboxId, realProject);
    setLayout(realProject, (l) => L.open(l, liveTerm.id));
    show(realProject);
    focusTerminal(liveTerm.id);
    return;
  }
  if (pageLive(sandboxId)) {
    void workProjectOf(sandboxId).then((workProject) => {
      const id = uuid7();
      envStore.bindSandboxTab(id, sandboxId, realProject);
      ui.starting.set(id, { project: workProject, argv: [], title: 'Terminal' });
      setLayout(realProject, (l) => L.open(l, id));
      show(realProject);
      focusTerminal(id);
      redraw();
    }).catch(fail);
    return;
  }
  // Still connecting in background (e.g. right after restart): show a connecting tab under the real project.
  const sb = sandboxStore.byId(sandboxId);
  const tabId = uuid7();
  envStore.registerRemoteTab({
    target: sandboxId,
    id: tabId,
    project: realProject,
    agent: sb?.agent ?? undefined,
    title: sb?.title || (sb?.agent ? agentName(sb.agent) : 'Sandbox'),
    connecting: true,
  });
  showPendingTab(realProject, tabId);
  show(realProject);
  const env = envStore.environmentById(sandboxId);
  if (env && env.state === 'offline') void connectEnvironment(sandboxId, { background: true }).catch(fail);
}

/** Cleans up all live tabs, xterm engines and secondary state for a sandbox that ended, optionally opening its diff tab
 *  in the same pane where the sandbox terminal stood. */
export function cleanupSandboxTabs(sandboxId: string, openDiff?: { project: string; tabId: string }) {
  const project = openDiff?.project ?? sandboxProjectId(sandboxId);
  for (const [thoughtId, entry] of [...sandboxAgentTabs]) {
    if (entry.target === sandboxId) sandboxAgentTabs.delete(thoughtId);
  }
  const tabsToClose = new Set<string>(envStore.unbindSandboxTabs(sandboxId));
  for (const term of records.forTarget(sandboxId).terminals.values()) tabsToClose.add(term.id);
  let targetPane: string | undefined;
  if (project) {
    const currentLayout = layout(project);
    for (const id of tabsToClose) {
      pendingTabs.get(project)?.delete(id);
      targetPane ??= L.paneOf(currentLayout, id)?.id;
      ui.starting.delete(id);
      ui.typing.delete(id);
      ui.openErrors.delete(id);
      ui.full.delete(id);
      engines.get(id)?.dispose();
      engines.delete(id);
    }
    if (tabsToClose.size) {
      setLayout(project, (l) => {
        let next = l;
        for (const id of tabsToClose) next = L.close(next, id);
        return next;
      });
    }
  }
  forgetPage(sandboxId);
  if (openDiff) {
    openSandboxDiff(openDiff.project, openDiff.tabId, targetPane);
  }
}

function handleSandboxReady(target: TargetId) {
  if (!envStore.isSandboxTarget(target) && !sandboxStore.byId(target)) return;
  if (pendingSandboxLaunches.has(target)) {
    void finishSandboxLaunch(target);
    return;
  }
  reconcileSandbox(target);
  // If a connecting placeholder tab was opened (e.g. clicking a reconnecting sandbox row on restart), swap it to the live terminal.
  const placeholder = [...envStore.remoteTabs.values()].find((t) => t.target === target && t.connecting && !launching.has(t.id));
  if (placeholder) {
    const slice = records.forTarget(target);
    const listed = [...slice.terminals.values()].filter((t) => !isSignInTerminal(t));
    const live = listed.find((t) => t.state === 'running') ?? listed[0];
    const paneId = L.paneOf(layout(placeholder.project), placeholder.id)?.id;
    envStore.clearRemoteTab(target, placeholder.id);
    pendingTabs.get(placeholder.project)?.delete(placeholder.id);
    if (live) {
      envStore.bindSandboxTab(live.id, target, placeholder.project);
      setLayout(placeholder.project, (l) => L.close(L.open(l, live.id, paneId), placeholder.id));
      if (ui.view === placeholder.project) focusTerminal(live.id);
    } else {
      setLayout(placeholder.project, (l) => L.close(l, placeholder.id));
    }
  }
}

onTargetReady((target) => {
  if (target === connectionTarget()) layoutStore.resume();
  // A new connection has a different scrollback ring. Never replay an old offset into it.
  for (const [tab, engine] of engines) {
    if (recordTargetOf(tab) !== target) continue;
    engine.dispose();
    engines.delete(tab);
  }
  if (envStore.isSandboxTarget(target) || sandboxStore.byId(target)) {
    handleSandboxReady(target);
  }
});
setSandboxLifecycleHooks({
  onReady: handleSandboxReady,
  onStopped: cleanupSandboxTabs,
});

export async function startRemoteSession(project: Project | undefined, agent: string, target: TargetId, pick?: SessionPick, prompt?: string) {
  const env = envStore.environmentById(target);
  if (!env) return;
  const origin = project?.id ?? LOOSE;
  const launch: Launch = { target, id: uuid7(), agent, source: connectionTarget(), project: origin, scratch: !project || project.kind === 'scratch', pick, prompt };
  sessionStorage.setItem(launchKey, JSON.stringify(launch));
  envStore.selectedNewSessionTarget = target;
  if (target === connectionTarget() && !env.offline) return resumeEnvironmentLaunch();
  show(origin);
  envStore.registerRemoteTab({ ...launch, project: origin, title: 'Terminal', connecting: true });
  showPendingTab(origin, launch.id);
  await connectEnvironment(target);
}

// A primary selection reloads this webview. Carry just the offline sidebar through that
// navigation, including its last status. Live connections always supply their own snapshot.
type SidebarHandoff = ReturnType<typeof offlineSidebar>;
function offlineSidebar() {
  return records.targets().filter(target => target !== LOCAL_TARGET && !pageLive(target)).map(target => {
    const slice = records.forTarget(target);
    const sets: import('../../../core/proto/protocol.ts').Set[] = [
      { c: 'projects', put: [...slice.projects.values()], del: [] },
      { c: 'layouts', put: [...slice.layouts.values()].map(l => ({ ...l, tree: L.normalize(l.tree) })), del: [] },
      { c: 'terminals', put: [...slice.terminals.values()].map(t => ({ ...t, argv: [], cwd: '', offset: 0 })), del: [] },
      { c: 'sessions', put: [...slice.sessions.values()].map(s => ({ ...s, name: s.terminal_id ? label(s.terminal_id, target) : s.name,
        resume: null, activity: [], error: null, thought_id: null, cwd: '' })), del: [] },
    ];
    const cues = [...slice.terminals.keys()].map(id => {
      const key = recordKey(target, id);
      const { s, words } = envStore.lastSeen.get(key) ?? cue(id, target);
      return { key, s, words };
    });
    return { target, generation: slice.generation, rev: slice.rev, sets, cues };
  });
}
// Chromium snapshots history for a reload before pagehide. Save the rows while the outgoing entry is still current.
addEventListener('beforeunload', () => {
  const sidebar = offlineSidebar();
  if (sidebar.length) history.replaceState({ ...history.state, offlineSidebar: sidebar }, '');
});
export function restoreOfflineSidebar() {
  const state = history.state;
  const sidebar: SidebarHandoff | undefined = state?.offlineSidebar;
  if (!sidebar) return;
  const { offlineSidebar: _, ...rest } = state;
  history.replaceState(rest, '');
  for (const { target, generation, rev, sets, cues } of sidebar) {
    if (target === connectionTarget() || !envStore.environmentById(target) || pageLive(target)) continue;
    for (const { key, s, words } of cues) envStore.lastSeen.set(key, { s, words });
    records.applyFor(target, generation, { snap: true, rev, sets }, sets);
  }
}
type RowAction = 'open' | 'project' | 'details' | 'close' | 'stop' | 'background' | 'resume' | 'question';
type RowDestination = { target: string; generation: number; project: string; id: string; action: RowAction };
const rowKey = 'align52.environment.row';
function performRow(d: RowDestination) {
  if (d.target !== connectionTarget() || records.forTarget(d.target).generation !== d.generation) return;
  if (d.action === 'project') return showProject(d.project);
  if (d.action === 'question') return window.dispatchEvent(new CustomEvent('align52-question', { detail: d.id }));
  if (projectOf(d.id) !== d.project) return;
  switch (d.action) {
    case 'open':
      if (!records.terminals.has(terminalId(d.id))) return;
      if (!envStore.hasRemoteEnvironments()) return focusSession(d.id);
      setLayout(d.project, l => L.open(l, d.id));
      show(d.project, true);
      return focusTerminal(d.id);
    case 'details': return details(d.id);
    case 'close': return closeTab(d.project, d.id);
    case 'stop': return closeTerminal(d.project, d.id, 'stop');
    case 'background': return keepInBackground(d.project, d.id);
    case 'resume': {
      const session = sessionOf(d.id);
      if (session) void resumeSession(session.id);
    }
  }
}
export function rowAction(target: string, project: string, id: string, action: RowAction) {
  if (!pageLive(target)) return;
  const destination = { target, generation: records.forTarget(target).generation, project, id, action };
  const ref = { target, project_id: project, checkout: '' };
  const group = groupOf(ref);
  const home = group?.members.find(m => m.target === connectionTarget() && m.project_id === ui.view)
    ?? group?.members.find(m => m.target === connectionTarget());
  if (home && action === 'stop') {
    const tab = terminalTabId(target, id);
    envStore.tabTarget.set(tab, target);
    return closeTerminal(home.project_id, tab, 'stop');
  }
  if (home && (action === 'open' || action === 'question')) {
    const slice = records.forTarget(target);
    const session = action === 'question' && slice.questions.get(id)?.session_id;
    const terminal = session ? slice.sessions.get(session)?.terminal_id : id;
    const place = workspacePlaces(home.project_id).find(ref);
    if (place && terminal) return visitPlace(home.project_id, place, terminal);
  }
  if (target === connectionTarget()) return performRow(destination);
  sessionStorage.setItem(rowKey, JSON.stringify(destination));
  void call('host.environment_connect', { target }).catch(error => {
    sessionStorage.removeItem(rowKey);
    fail(error);
  });
}
export function restoreRow() {
  const item = sessionStorage.getItem(rowKey);
  if (item) {
    sessionStorage.removeItem(rowKey);
    performRow(JSON.parse(item));
  }
}

export async function retryRemoteTab(target: TargetId, tabId: string) {
  const tab = envStore.remoteTabs.get(recordKey(target, tabId));
  if (!tab) return;
  envStore.registerRemoteTab({ ...tab, connecting: true });
  await connectEnvironment(target);
}

/** Replaces a container-without-agent notice with a plain shell terminal in that environment. */
export function openRemoteShell(target: TargetId, tabId: string, projectId: string) {
  envStore.clearMissingAgent(target, tabId);
  envStore.remoteTabs.delete(recordKey(target, tabId));
  pendingTabs.get(projectId)?.delete(tabId);
  if (envStore.isSandboxTarget(target)) {
    envStore.bindSandboxTab(tabId, target, projectId);
    const work = [...records.forTarget(target).projects.values()].find((p) => p.open && p.folder === '/work')?.id ?? null;
    ui.starting.set(tabId, { project: work, argv: [], title: 'Terminal' });
  } else {
    envStore.tabTarget.set(tabId, target);
    ui.starting.set(tabId, { project: projectId === LOOSE ? null : projectId, argv: [], title: 'Terminal' });
  }
  setLayout(projectId, (l) => L.open(l, tabId));
  focusTerminal(tabId);
  redraw();
}

// ——— Setting an agent up on an environment (design/agent-setup, “Bring my agents”, first half) ———

/** What this computer offers to run to set `agent` up on `target`: nothing where it has no installer for it there, or
 *  where the agent's program is there. Asked of the host on this computer, never of the environment. */
async function setupOfferFor(target: TargetId, agent: string, found: AgentHealth | undefined) {
  if (target === LOCAL_TARGET || !found || found.installed) return undefined;
  const offer = await call('host.environment_agent_setup', { target, agent }).then((r) => r.setup, () => null);
  return offersSetup(found, offer) ? offer : undefined;
}

/** “Set up”: the notice's tab becomes the terminal the maker's installer runs in, on the environment, as the person. */
export function setUpAgent(info: MissingAgentView) {
  if (!info.setup) return;
  envStore.clearMissingAgent(info.target, info.id);
  envStore.remoteTabs.delete(recordKey(info.target, info.id));
  envStore.tabTarget.set(info.id, info.target);
  runInstaller({ target: info.target, id: info.id, project: info.project, offer: info.setup, phase: 'installing', launch: info.launch ?? {} });
}

function runInstaller(setup: SetupView, into?: string) {
  envStore.setups.set(setup.id, setup);
  ui.starting.set(setup.id, { project: setup.project === LOOSE ? null : setup.project, argv: setup.offer.argv, title: setupWords.tab(setup.offer.name) });
  setLayout(setup.project, (l) => L.open(l, setup.id, into));
  focusTerminal(setup.id);
  redraw();
}

/** “Try again”: the installer once more, in a terminal of its own beside the one that failed, which then leaves. */
export function setUpAgain(id: string) {
  const setup = envStore.setups.get(id);
  if (!setup || setup.phase !== 'failed') return;
  const pane = L.paneOf(layout(setup.project), id)?.id;
  envStore.setups.delete(id);
  const again = uuid7();
  envStore.tabTarget.set(again, setup.target);
  runInstaller({ target: setup.target, id: again, project: setup.project, offer: setup.offer, phase: 'installing', launch: setup.launch }, pane);
  closed(setup.project, id);
}

/** “Stop”: ends the installer as any running terminal is ended, with its ten seconds to undo. The offer returns once
 *  it has ended (`followSetups`). */
export function stopSetup(id: string) {
  const setup = envStore.setups.get(id);
  if (setup?.phase === 'installing') void closeTerminal(setup.project, id, 'stop');
}

/** The installer's last lines, as its terminal shows them. */
function lastLines(id: string, most = 40): string[] {
  const buffer = engines.get(id)?.term.buffer.active;
  if (!buffer) return [];
  const lines: string[] = [];
  for (let y = Math.max(0, buffer.length - most); y < buffer.length; y++) lines.push(buffer.getLine(y)?.translateToString(true) ?? '');
  return lines.filter((line) => line.trim());
}

const settling = new Set<string>();
/** Follows the installers' terminals: one that has ended is read once, a moment later, when its last lines are drawn. */
function followSetups() {
  for (const setup of envStore.setups.values()) {
    if (setup.target !== connectionTarget() || setup.phase !== 'installing' || settling.has(setup.id)) continue;
    const t = records.terminals.get(setup.id);
    if (!t || t.state === 'running') continue;
    const { state, exit } = t;
    settling.add(setup.id);
    setTimeout(() => void setupEnded(setup, state, exit).catch(fail).finally(() => settling.delete(setup.id)), 250);
  }
}

/** What an installer's end leads to. Stopped by the person: the offer again. Ended well: the agent is looked for
 *  again, and when it is there it starts in this pane with what the session was asked with, and the installer's tab
 *  leaves. Anything else: the failure, with its reason, under the installer's last lines.
 *
 *  The second half of “Bring my agents”: once the agent has started, the foot of its pane may offer to bring the
 *  person's setup (`offerBring`), which waits for the person's key. Where it says it is not signed in there, the
 *  foot offers that first (`signInAt`). */
async function setupEnded(setup: SetupView, state: 'exited' | 'lost', exit: number | null) {
  const { id, project, offer } = setup;
  if (!envStore.setups.has(id)) return;
  const env = envStore.environmentById(setup.target)?.name ?? 'the environment';
  const lines = lastLines(id);
  const pane = L.paneOf(layout(project), id)?.id;
  if (setupStopped({ state, exit })) {
    envStore.setups.delete(id);
    const notice = uuid7();
    envStore.registerRemoteTab({ target: setup.target, id: notice, project, agent: offer.agent, connecting: false, title: 'Start session' });
    envStore.setMissingAgent({ target: setup.target, id: notice, project, agent: offer.agent, setup: offer, launch: setup.launch });
    showPendingTab(project, notice);
    closed(project, id);
    return;
  }
  let found: AgentHealth | undefined;
  if (state === 'exited' && exit === 0) {
    envStore.setups.set(id, { ...setup, phase: 'checking' });
    redraw();
    // Only looks: the agent's program where its installer puts it, then its own version and account commands.
    found = await call('agents.detect', { agents: [offer.agent], unchecked: false }).then((r) => r.agents.find((a) => a.id === offer.agent), () => undefined);
    if (!envStore.setups.has(id)) return;
  }
  const reason = setupReason(offer, env, { state, exit, lines, found });
  if (reason) {
    envStore.setups.set(id, { ...setup, phase: 'failed', reason });
    redraw();
    return;
  }
  envStore.setups.delete(id);
  redraw();
  const launch: Launch = { target: setup.target, id: uuid7(), agent: offer.agent, source: setup.launch.source ?? setup.target, project,
    pick: setup.launch.pick as SessionPick | undefined, prompt: setup.launch.prompt };
  await startLaunched(project, launch, found, pane, () => closed(project, id));
  // The agent has started where it was just installed: the foot of its pane may offer to bring the person's setup.
  if (pane) await offerBring(setup.target, project, pane, offer.agent).catch(() => undefined);
}

// ——— Bringing the person's setup there (design/agent-setup, “Bring my setup”; agent-bring.ts) ———

/** A strip that offers or brings the setup, at the foot of the pane where its agent was just set up. */
export interface Bring { target: TargetId; project: string; step: BringStep; parts: number }
/** The strips, by the pane they stand in. Nothing in them has been written to the environment before Bring my setup. */
export const brings = new Map<string, Bring>();

/** Reads the whole plan from this computer's core, part by part; it only reads. */
async function readPlan(here: NonNullable<ReturnType<typeof pageClient>>) {
  const first = await here.call('setup.plan', { part: 0 });
  const parts = [first.plan];
  const count = Math.max(1, Math.min(first.parts, 1000));
  for (let part = 1; part < count; part++) parts.push((await here.call('setup.plan', { part })).plan);
  return parts;
}

function bringPlace(target: TargetId, agent: string): BringPlace {
  const env = envStore.environmentById(target);
  const live = target !== LOCAL_TARGET && !!pageClient(LOCAL_TARGET) && !!pageClient(target) && pageLive(LOCAL_TARGET) && pageLive(target);
  return { agent, hop: env?.hops.at(-1)?.kind, sandbox: !!env?.sandbox, live };
}

/** Offers to bring this computer's Claude Code setup at the foot of `pane`, when agent-bring.ts says so and this
 *  computer has something to bring. Reading the plan only reads; nothing goes to the environment here. */
async function offerBring(target: TargetId, project: string, pane: string, agent: string) {
  if (!bringsTo(bringPlace(target, agent))) return;
  const here = pageClient(LOCAL_TARGET);
  if (!here) return;
  const plan = await readPlan(here);
  const holds = planHolds(plan);
  if (!offersBring(bringPlace(target, agent), holds)) return;
  brings.set(pane, { target, project, step: { phase: 'offer', holds }, parts: plan.length });
  redraw();
}

/** “Bring my setup”, and “Try again” after a failure: this computer's plan, applied by the environment's core, with
 *  the parts done shown as they are done. What was brought then leaves by itself; a failure stays with another try.
 *  `shared` is false: the switch for an environment other people use is not built yet. */
export async function bringMySetup(pane: string) {
  const bring = brings.get(pane);
  if (!bring || (bring.step.phase !== 'offer' && bring.step.phase !== 'failed')) return;
  const env = envStore.environmentById(bring.target)?.name ?? 'the environment';
  const at = (step: BringStep) => {
    const now = brings.get(pane);
    if (now?.target !== bring.target) return false;
    brings.set(pane, { ...now, step });
    redraw();
    return true;
  };
  const here = pageClient(LOCAL_TARGET), there = pageClient(bring.target);
  if (!here || !there || !bringPlace(bring.target, 'claude').live) {
    at({ phase: 'failed', reason: `Align52 cannot reach ${env} and this computer at the moment, so nothing was brought.` });
    return;
  }
  at({ phase: 'bringing', done: 0, parts: bring.parts });
  try {
    const view = await bringSetup(here, there, env, false, (done, parts) => void at({ phase: 'bringing', done, parts }));
    const step = bringEnded(view);
    if (at(step) && step.phase === 'done') {
      setTimeout(() => runOrDeferNoticeExpiry(() => { if (brings.get(pane)?.step === step) { brings.delete(pane); redraw(); } }), 6000);
    }
  } catch (error) {
    at({ phase: 'failed', reason: error instanceof Error ? error.message : String(error) });
  }
}

/** The close key: the strip goes, and nothing (more) is brought. */
export function closeBring(pane: string) {
  if (brings.get(pane)?.step.phase === 'bringing') return;
  brings.delete(pane);
  redraw();
}

// ——— Signing an agent in on an environment (design/agent-setup/NOTES.md §1; agent-signin.ts) ———

/** The sign-ins started from the offer, by `target/agent`. Each holds only where its terminal is: no secret. */
export const signIns = new Map<string, SignInRun>();
/** The offers the person closed, by `target/agent`, until the window is opened again. */
const signInsClosed = new Set<string>();
const signInKey = (target: TargetId, agent: string) => `${target}/${agent}`;

/** What the foot of a pane shows of signing in, for the tab `id` in front on `target`: the sign-in started for its agent
 *  (also under the sign-in's own tab), or the offer when the environment's core says the session's agent is not signed
 *  in. The offer leaves by itself as soon as that core says it is signed in. */
export function signInAt(id: string, target: TargetId, agent: string | undefined) {
  if (target === LOCAL_TARGET) return undefined;
  const run = [...signIns.values()].find((r) => r.target === target && (r.terminal === id || r.agent === agent));
  const env = envStore.environmentById(target);
  const name = agentName(run?.agent ?? agent ?? '');
  const where = env?.name ?? 'the environment';
  if (run) return { key: signInKey(target, run.agent), run, agent: run.agent, name, env: where };
  if (!agent || signInsClosed.has(signInKey(target, agent))) return undefined;
  const found = records.forTarget(target).agents.get(agent);
  if (!offersSignIn(agent, found, { hop: env?.hops.at(-1)?.kind, sandbox: !!env?.sandbox })) return undefined;
  return { key: signInKey(target, agent), run: undefined, agent, name, env: where };
}

/** “Sign in on {environment}”: the agent's own sign-in command in a new tab of `pane`, on the environment, as the
 *  person. Its page opens by itself, since its terminal is the session in front (host targets/pages.rs). */
export function signInOnEnvironment(target: TargetId, agent: string, project: string, pane: string) {
  const argv = signInArgv(agent);
  const key = signInKey(target, agent);
  if (!argv || signIns.get(key)?.phase === 'signing') return;
  const id = uuid7();
  envStore.tabTarget.set(id, target);
  ui.starting.set(id, { project: project === LOOSE ? null : project, argv, title: signInWords.tab(agentName(agent)) });
  setLayout(project, (l) => L.open(l, id, pane));
  focusTerminal(id);
  signIns.set(key, { target, agent, project, terminal: id, phase: 'signing', started: Date.now() });
  signInsClosed.delete(key);
  redraw();
  // Claude Code waits for the browser without end: Align52 ends its command after ten minutes.
  setTimeout(() => {
    const run = signIns.get(key);
    if (run?.terminal !== id || run.phase !== 'signing') return;
    signIns.set(key, { ...run, phase: 'timed-out' });
    redraw();
    void closeTerminal(run.project, id, 'stop');
  }, SIGN_IN_LIMIT_MS);
}

/** “Stop”: ends the sign-in command as any running terminal is ended; nothing is kept, and the offer returns. */
export function stopSignIn(key: string) {
  const run = signIns.get(key);
  if (run?.phase === 'signing') void closeTerminal(run.project, run.terminal, 'stop');
}

/** A page the sign-in's terminal asked for opened, and the host carries no answer back for it (its `paste`): the
 *  strip no longer says the page answers the agent, it asks for the code the page shows. */
export function signInPastes(target: string, terminal: string) {
  for (const [key, run] of signIns) {
    if (run.target !== target || run.terminal !== terminal || run.phase !== 'signing' || run.pastes) continue;
    signIns.set(key, { ...run, pastes: true });
    redraw();
  }
}

/** The close key: the offer, or a sign-in that did not finish, goes from the pane until the window opens again. */
export function closeSignIn(key: string) {
  if (signIns.get(key)?.phase === 'signing') return;
  signIns.delete(key);
  signInsClosed.add(key);
  redraw();
}

const signInSettling = new Set<string>();
/** The sign-in terminals whose end was looked at: each is looked at once. */
const signInLooked = new Set<string>();
/** Follows the sign-in commands: one that has ended is followed by one look at whether the agent is signed in there
 *  now. Signed in: its tab leaves, and a line says so and leaves by itself. Not: the offer again, with why. */
function followSignIns() {
  for (const [key, run] of signIns) {
    if (run.target !== connectionTarget() || (run.phase !== 'signing' && run.phase !== 'timed-out') || signInSettling.has(key)) continue;
    if (signInLooked.has(run.terminal)) continue;
    const t = records.terminals.get(run.terminal);
    if (!t || t.state === 'running') continue;
    signInSettling.add(key);
    signInLooked.add(run.terminal);
    // Only looks: the agent's own status command on the environment (“What Align52 keeps to” 3).
    void call('agents.detect', { agents: [run.agent], unchecked: false })
      .then((r) => r.agents.find((a) => a.id === run.agent), () => undefined)
      .then((found) => {
        if (signIns.get(key)?.terminal !== run.terminal) return;
        if (found?.signed_in === true) {
          const done: SignInRun = { ...run, phase: 'signed-in' };
          signIns.set(key, done);
          closed(run.project, run.terminal);
          setTimeout(() => runOrDeferNoticeExpiry(() => { if (signIns.get(key) === done) { signIns.delete(key); redraw(); } }), SIGNED_IN_MS);
        } else if (run.phase === 'signing') {
          // Stopped by the person, or ended by itself without a sign-in: the offer again, with what happened.
          const stopped = t.exit === null || t.exit === 129 || t.exit === 130 || t.exit === 143;
          if (stopped) signIns.delete(key);
          else signIns.set(key, { ...run, phase: 'ended' });
        }
        redraw();
      })
      .finally(() => signInSettling.delete(key));
  }
}

export function textSizeBy(id: string, change: 1 | -1 | 0) {
  const project = projectOf(id);
  // A step is to the next size whose cells differ: sizes between whole pixels of cell width look the same.
  const family = currentLook().fontFamily, at = textSize(id);
  let next = at + change;
  while (change && snap(family, next) === snap(family, at) && next > 6 && next < 40) next += change;
  setLayout(project, (l) => L.textSize(l, id, change === 0 ? null : next));
  engines.get(id)?.setSize(textSize(id));
}

export async function copy(id: string) {
  const text = engines.get(id)?.term.getSelection();
  if (text) await call('host.clipboard', { text }).catch(fail);
}

export async function paste(id: string) {
  const text = await call('host.clipboard', {}).catch(fail);
  if (!text) return;
  engines.get(id)?.paste(text);
  focusTerminal(id);
}

export function readSoon(t: Thought | undefined) {
  if (!t || t.read || !ui.active || (t.status !== 'done' && t.status !== 'failed')) return;
  const target = targetOf(t as Scoped<Thought>, connectionTarget());
  const timer = window.setTimeout(() => {
    if (records.forTarget(target).thoughts.get(t.id)?.read === false) {
      void pageClient(target)?.call('thought.read', { id: t.id }).catch(() => {});
    }
  }, 1200);
  return () => window.clearTimeout(timer);
}


/** A workspace goes out into a window of its own, which stands where the content area is, so that its terminals keep
 *  their size (host/src/workspace.rs `pop`). */
export async function popOut(project: string) {
  if (ui.only || project === LOOSE) return;
  const side = document.querySelector('.side')?.getBoundingClientRect().width ?? 0;
  void call('host.window', { do: 'pop', project, w: Math.round(innerWidth - side), h: Math.round(innerHeight) }).catch(fail);
}

// ——— Tab windows ———

let windowCount = 0;
const newWindowId = () => `w${Date.now().toString(36)}${(++windowCount).toString(36)}`;

/** The project's main window comes forward, at `at` (main.tsx `arrive`): the main window, or the project's own window
 *  when it is out. */
const home = (project: string, at: string) =>
  outOnItsOwn(project) ? call('host.window', { do: 'front', project, at }) : call('host.show', { surface: 'workspace', at });
/** Whether a project is out in a window of its own: for a tab window, its own project. */
let projectOut = false;
const outOnItsOwn = (project: string) => (WINDOW && project === ONLY ? projectOut : ui.out.has(project));
/** The host's name for the window that is a project's main window. */
export function homeLabel(project: string) {
  if (!WINDOW && ui.only === project) return windowLabel;
  return outOnItsOwn(project) ? projectWindowLabel(project) : 'workspace';
}

/** Sends `at` (main.tsx `arrive`) to the window that shows tab `tab` of a project, or, for none, to its main window. */
export function sendTo(project: string, tab: string | undefined, at: string) {
  const place = tab === undefined ? undefined : placeOf(project, tab);
  if (place !== undefined && place !== 'here' && place !== 'main') return call('host.window', { do: 'front', project, window: place, at });
  return home(project, at);
}
/** Whether what is asked for a tab of a project (or, with none, of its main window) is for another window than this. */
export function shownElsewhere(project: string, tab?: string) {
  if (ui.out.has(project) || (ui.only && ui.only !== project)) return true;
  const place = tab === undefined ? undefined : placeOf(project, tab);
  return place === undefined ? !!WINDOW : place !== 'here';
}

/** The window that shows a tab comes forward with that tab in front; `focus` false leaves the keyboard where it is. */
export function frontTab(project: string, tab: string, focus?: false) {
  const at = placeOf(project, tab), to = `tab:${project}:${tab}`;
  if (at === 'here') return selectTab(project, tab);
  const done = at === 'main' ? home(project, to)
    : at !== undefined ? call('host.window', { do: 'front', project, window: at, at: to, ...(focus === false ? { focus } : {}) })
    : undefined;
  void done?.catch(fail);
}

/** A tab this window shows, in front in its pane, with the keyboard. A tab another window has not given up yet is shown
 *  once its arrangement arrives. */
let shownTab: { project: string; tab: string } | undefined;
export function selectTab(project: string, tab: string) {
  shownTab = undefined;
  const l = layout(project);
  if (!L.paneOf(l, tab)) return void (shownTab = { project, tab }, show(project));
  setLayout(project, (cur) => L.open(cur, tab));
  show(project);
  if (isTerminalTab(tab)) focusTerminal(tab);
  else focusTabSoon(project, tab);
}
/** `tab:<project>:<tab>` (main.tsx `arrive`). */
export function arriveTab(at: string) {
  const split = at.indexOf(':');
  if (split > 0) selectTab(at.slice(0, split), at.slice(split + 1));
}

/** The size a tab's new window takes: its pane's, with the window's title bar above, so that a terminal keeps its size. */
function paneSize(project: string, tab: string) {
  const pane = L.paneOf(layout(project), tab);
  const rect = pane && document.querySelector(`.pane[data-pane="${CSS.escape(pane.id)}"]`)?.getBoundingClientRect();
  const bar = document.querySelector('.main > .bar')?.getBoundingClientRect().height ?? 0;
  return { w: Math.round(rect?.width || innerWidth), h: Math.round((rect?.height || innerHeight - bar) + bar) };
}

/** “Move <tab> to new window”: the tab leaves this window for a tab window of its own, at `at` on the screen (a drop
 *  point, in points) or a little aside from this window; the main window keeps its place for it. Nothing in it stops:
 *  a terminal goes on in the new window. A tab alone in a tab window stays. */
export function moveToWindow(project: string, tab: string, at?: { x: number; y: number }) {
  const view = layout(project);
  if (project === LOOSE || !L.paneOf(view, tab) || (WINDOW && L.tabs(view).length === 1)) return;
  const window = newWindowId(), key = windowKey(project, window);
  const { w, h } = paneSize(project, tab);
  const wasActive = L.selectedPane(view)?.active === tab;
  ui.away?.add(key);
  commit(project, (root) => L.takeOut(root, tab, window));
  const next = L.selectedPane(layout(project))?.active;
  if (wasActive && next) isTerminalTab(next) ? focusTerminal(next) : focusTabSoon(project, next);
  const where = at ? { x: Math.round(at.x), y: Math.round(at.y) } : {};
  void call('host.window', { do: 'pop', project, window, w, h, ...where }).catch((e) => {
    // No window: the tab is back where it was.
    ui.away?.delete(key);
    commit(project, (root) => L.putBackWindow(root, window));
    fail(e);
  });
}

/** A tab into another of the project's tab windows, into its selected pane; its place in the main window stays. */
export function moveToOpenWindow(project: string, tab: string, window: string) {
  if (!L.paneOf(layout(project), tab) || window === WINDOW) return;
  commit(project, (root) => L.takeOut(root, tab, window));
  frontTab(project, tab);
}

/** A tab back from its tab window to its place in the main window, which shows it (`show`). A tab window left with no
 *  tab closes (main.tsx). */
export function putBack(project: string, tab: string, front = true) {
  if (L.windowOf(rootLayout(project), tab) === undefined) return;
  commit(project, (root) => L.putBack(root, tab));
  if (front) frontTab(project, tab);
}

/** Whether this tab window has nothing left to show, once its last change is written: it then closes. */
export const windowSpent = () => !!WINDOW && ui.ready && !!ONLY && !L.tabs(layout(ONLY)).length && !layoutStore.busy(ONLY);

/** The projects whose main window this page is: the main window's, but those out in windows of their own; a project's
 *  own window's. A tab window is none's. */
const owned = () => WINDOW ? [] : layoutStore.keys().filter((p) => (ui.only ? p === ui.only : !ui.out.has(p)));

/** Tab windows the host has no window for (closed, or not made again at this start): their tabs go back to their places.
 *  Once, when the host has said which it keeps and the records are in; after that, as the host says each one closed. */
let broughtBack = false;
function bringBack(gone?: string) {
  if (!ui.ready || !ui.away) return;
  const all = !broughtBack;
  broughtBack = true;
  for (const project of owned()) {
    const root = rootLayout(project);
    const spent = Object.keys(root.windows).filter((w) => (all && !ui.away!.has(windowKey(project, w))) || windowKey(project, w) === gone);
    if (!spent.length) continue;
    commit(project, (cur) => spent.reduce((acc, w) => L.putBackWindow(acc, w), cur));
  }
}

/** The host says which workspaces are out, and which came back (`back`). A workspace that went out is let go: its
 *  terminals close their streams and keep their screens, and the page shows another view if it was in this one. One that
 *  came back is shown again, and its terminals resume where they were. Tab windows (`windowKey`) are listed with
 *  them: one that closed (`back`) gives its tabs back to their places. */
export function applyOut(keys: string[], back?: string | null) {
  const before = ui.out;
  ui.away = new Set(keys.filter((k) => keyParts(k)));
  const out = keys.filter((k) => !keyParts(k));
  ui.out = new Set(out.filter((p) => p !== ui.only));
  projectOut = !!ONLY && out.includes(ONLY);
  if (WINDOW) return redraw();
  if (back && keyParts(back)) {
    bringBack(back);
    back = null;
  }
  reconcile();
  if (ui.only) return redraw();
  for (const project of out) {
    if (before.has(project)) continue;
    for (const id of [...L.tabs(layout(project)), ...layout(project).background]) engines.get(id)?.detach();
    if (ui.view === project) show(workspaces().find((p) => !ui.out.has(p.id))?.id ?? 'empty');
  }
  if (back && before.has(back) && !ui.out.has(back)) show(back);
  redraw();
}
