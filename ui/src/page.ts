// What every page has: its one connection to the core, the records it holds, one redraw, the
// element to focus next, and the words the records are shown in. Each page's bundle has its own.
import { type AgentHealth, PREF_DEFAULTS, type Question, type SpeechTerms, type Thought, type TurnResult } from '../../core/proto/protocol.ts';
import { tauriBridge } from './bridge.ts';
import { mac } from './system.ts';
import { CallError, Client, LOCAL_TARGET, Records, targetOf, type Name, type Where } from './client.ts';
import { TALK, answerUsual } from './keys.ts';

export let client = new Client(tauriBridge());
export function usePrimary(peer: Client) { client = peer; }
/** The initial connection owns layout and preferences. Moving focus never rebinds it. */
export const connectionTarget = () => client.bridge.route?.target ?? LOCAL_TARGET;
export const records = new Records(connectionTarget);
/** Whether the core has answered and this page holds its first records (each page's first `sub`). Until then the page
 *  claims nothing it does not know yet (where a task goes, what is set up, what runs), and a task started meanwhile
 *  waits for it (`coreIn`): the window can be up before the core is, which on a first start can take a while. */
export const core = { in: false };
let came = () => {}, failed: (e: unknown) => void = () => {};
export const coreIn = new Promise<void>((ok, no) => ((came = ok), (failed = no)));
// (Nobody may be waiting when the core fails: that is no error of the page's.)
coreIn.catch(() => {});
/** The page's first records are in (each page calls it once its `sub` has answered). */
export const recordsIn = () => {
  core.in = true;
  if (page.error && !page.errorFor) {
    page.error = '';
    page.errorFor = '';
  }
  came();
};
/** The page's records will not come (its `sub` failed): what waits for them is given back, never held for ever. */
export const recordsFailed = (e: unknown) => failed(e);
export const call: typeof client.call = (name, args) => client.call(name, args);
/** Whether the core in use answers `name` (client.ts `offers`): a control for what it cannot do is not shown. */
export const serves = (name: Name) => client.offers(name);
/** A preference as the core keeps it, or the protocol's default while none is stored. */
export const pref = <K extends keyof typeof PREF_DEFAULTS>(k: K) => (records.prefs.get(k)?.value ?? PREF_DEFAULTS[k]) as (typeof PREF_DEFAULTS)[K];
/** The key held to talk: the `talk_key` preference, else the system's usual one (keys.ts TALK). */
export const talkKey = () => pref('talk_key') ?? TALK;
/** Whether this copy takes keys from other apps, as the host said (host/src/keys.rs `TAKES`): a review build takes
 *  none, so names none. Until the host says, it does. */
export const globalKeys = { takes: true };
/** Asks the host once whether this copy takes keys from other apps; `told` runs when it does not. */
export const askGlobalKeys = (told: () => void) => void call('host.answer_key', {}).then((r) => r?.takes === false && ((globalKeys.takes = false), told()), () => {});
/** A key that answers a waiting question from any app: its preference, else this system's own (keys.ts); none in a
 *  copy that takes no keys from other apps. */
export const answerKey = () => (globalKeys.takes ? (pref('question_key') ?? answerUsual()) : null);

// “The workspace”. Set the Mac's hint before rendering either page and on
// each focused editor, including the hidden textarea that xterm creates.
if (mac) {
  document.documentElement.setAttribute('writingsuggestions', 'false');
  document.addEventListener('focus', event => {
    const field = event.target;
    if (field instanceof HTMLElement && field.matches('input,textarea,[contenteditable]'))
      field.setAttribute('writingsuggestions', 'false');
  }, true);
}

let redrawn = () => {};
// A tab selection leaves the window's other data intact. A full update
// always wins, even if Preact batches both in the same microtask.
export let windowRevision = 0;
export const redraw = () => { windowRevision++; redrawn(); };
export const redrawTabs = () => redrawn();
export const onRedraw = (f: () => void) => (redrawn = f);

export type FocusTarget = string | HTMLElement | ((scope: ParentNode) => HTMLElement | null | undefined);

export const page = {
  /** The element to focus after the next render, by selector, node, or lookup inside the active scope. */
  focus: '' as FocusTarget,
  /** The last call that failed, said once. */
  error: '',
  /** Optional project/view ID that owns `error`, so closing or leaving it clears the failure automatically. */
  errorFor: '',
};
export function clearError(scope?: string) {
  if (!page.error) return;
  if (scope && page.errorFor !== scope) return;
  page.error = '';
  page.errorFor = '';
  redraw();
}
export const fail = (e: unknown, scope = '') => {
  // A call the core in use does not answer (an earlier build's, after an update) is nothing to say.
  if (e instanceof CallError && e.code === 'unknown') return;
  page.error = e instanceof Error ? e.message : String(e);
  page.errorFor = scope;
  redraw();
};

const closeProjectHooks = new Set<(project: string) => () => void>();
/** Registers a cleanup hook invoked right before `project.close` runs (e.g. detaching a board's `pages.list` wait). */
export function onBeforeProjectClose(fn: (project: string) => () => void): () => void {
  closeProjectHooks.add(fn);
  return () => closeProjectHooks.delete(fn);
}
/** Invokes all registered pre-close hooks for `project` and returns a disposer called once `project.close` settles. */
export function beginClosingProject(project: string): () => void {
  const done = [...closeProjectHooks].map((fn) => fn(project));
  return () => { for (const f of done) f(); };
}

/** The host reports the front workspace window and its waiting prompt. */
export const where: Where = { front: false, place: null, question: null, window: '' };
/** Takes what the host said; the answer is whether anything changed. A host that says nothing (a page shown without
 *  the app, as the headless checks show it) changes nothing. */
export function heardWhere(w: Partial<Where> | null | undefined) {
  if (!w || typeof w !== 'object') return false;
  const before = JSON.stringify(where);
  Object.assign(where, { target: w.target ?? null, front: !!w.front, place: w.place ?? null, question: w.question ?? null, window: w.window ?? '' });
  return JSON.stringify(where) !== before;
}
/** The core's words, shown as they are, as a sentence: begun with a capital and ended with a stop. */
export const sentence = (s: string) => s.replace(/^./, (c) => c.toUpperCase()).replace(/([^.!?…])$/, '$1.');

/** A focus move made by script never shows the keyboard ring. A sheet of the window
 *  is over all else and holds the keyboard: what is named is inside it, and nothing
 *  behind it is given the keyboard by name while it is up. */
const visibleFocus = (node: HTMLElement) => node.getClientRects().length > 0 && getComputedStyle(node).visibility === 'visible';
export function focus(target: FocusTarget | null | undefined) {
  const sheet = typeof target === 'string' || typeof target === 'function' ? document.querySelector('.sheet[role=dialog]') : null;
  if (typeof target === 'function') {
    const el = target(sheet ?? document);
    el?.focus({ preventScroll: true, focusVisible: false });
    return sheet ? true : !!el;
  }
  if (sheet && typeof target === 'string') {
    const el = [...sheet.querySelectorAll<HTMLElement>(target)].find(visibleFocus);
    el?.focus({ preventScroll: true, focusVisible: false });
    return true;
  }
  const el = typeof target === 'string' ? document.querySelector<HTMLElement>(target) : target;
  el?.focus({ preventScroll: true, focusVisible: false });
  return !!el;
}
/** Focuses what `page.focus` names, once it has rendered. */
export function settleFocus() {
  if (page.focus && focus(page.focus)) page.focus = '';
  markHeld();
}

/** A key cap is shown only where pressing its key does something now (design/ui-directions/NOTES.md §13). An element
 *  whose own keys act while the keyboard is inside it is marked `data-keys`, and is `data-held` while the keyboard is
 *  in it; a cap inside one that is not held is not shown (parts.css). `data-keys="window"`: keys the window answers
 *  wherever its keyboard is (⌃⌥J, ⌘T). */
export function markHeld() {
  const at = document.activeElement;
  for (const el of document.querySelectorAll<HTMLElement>('[data-keys]'))
    el.toggleAttribute('data-held', el.dataset.keys === 'window' ? true : !!at && at !== document.body && el.contains(at));
}

/** When keys were pressed in this page, anywhere: `last` is the key being handled now, `prev` the one before it. A
 *  Return within `QUIET` ms of what it would answer appearing is held back (sheets.tsx Frame). */
export const keyTimes = { last: -Infinity, prev: -Infinity };
// A modifier pressed alone is not a key here: ⌘ before O is one press, ⌘O.
const MODIFIERS = new Set(['Shift', 'Meta', 'Control', 'Alt', 'AltGraph', 'CapsLock', 'Fn', 'OS']);
addEventListener('keydown', (e) => MODIFIERS.has(e.key) || ((keyTimes.prev = keyTimes.last), (keyTimes.last = performance.now())), true);
export const QUIET = 600;
/** Whether what changes now is the person's own doing: it is drawn while their key, click or typing is being handled
 *  (the browser's event of the moment, which a render in its handler's microtasks still sees), not by a timer or the
 *  core's answer. What Return would do that changes by itself counts again only `QUIET` ms later (NOTES §13). */
export const byPerson = () => /^(key|pointer|mouse|click|input|beforeinput|composition|paste|drop|touch)/.test(window.event?.type ?? '');
/** Keeps `data-held` as the keyboard moves, in this page and between its window and others. */
export function watchHeld() {
  const soon = () => queueMicrotask(markHeld);
  document.addEventListener('focusin', soon, true);
  document.addEventListener('focusout', soon, true);
  addEventListener('focus', soon);
  addEventListener('blur', soon);
}

/** The last agent started, or the first available agent on a new installation. */
export function agent(): AgentHealth | undefined {
  const prior = [...records.sessions.values()].sort((a,b) => b.id.localeCompare(a.id))[0]?.agent;
  return records.agents.get(prior ?? '') ?? [...records.agents.values()][0];
}

/** The name of an agent the person added, also of one they have removed since: their `own_agents` preference keeps
 *  it, so what such an agent ran still says who ran it. */
export const ownName = (id: string | null | undefined) => pref('own_agents').find((o) => o.id === id)?.name;
export const agentName = (id: string | null | undefined, target = connectionTarget()) =>
  (id?.trim().toLowerCase() === 'external' || id?.trim().toLowerCase() === 'unknown' ? 'Unknown agent' : id ? (records.forTarget(target).agents.get(id)?.name ?? ownName(id) ?? id) : 'Agent');
/** Whether a thought was run by an agent Align52 hears nothing of but its end (the plain tier: the ones
 *  the person added). Such a thought is not done, it has ended: nothing says whether the work was done, so no page
 *  calls it a result, and where its outcome would stand is the one sentence that says so (`endedSays`). */
export const unheard = (t: Pick<Thought, 'agent' | 'status'> & {target?: unknown}, target = targetOf(t, connectionTarget())) => {
  const a = records.forTarget(target).agents.get(t.agent ?? '');
  return t.status === 'done' && (a ? !a.events : !!ownName(t.agent));
};
export const endedSays = (t: Pick<Thought, 'agent'> & {target?: unknown}, target = targetOf(t, connectionTarget())) =>
  `${agentName(t.agent,target)} ended without reporting an outcome.`;
/** Whether an agent can be picked to run something: its program is here, and it runs on this system. */
export const runs = (a: AgentHealth | undefined) => !!a?.installed && a.supported && !a.command_fails;
/** What a project is called: its stored name, else the Scratch project's name. */
export const projectName = (id: string | null | undefined) =>
  (id && records.projects.get(id)?.name) || [...records.projects.values()].find((p) => p.kind === 'scratch')?.name || 'Scratch';
export const title = (t: Thought | undefined) => {
  const line = t?.text.trim().split('\n')[0] ?? '';
  return line.length > 90 ? line.slice(0, 89) + '…' : line;
};

/** The speech service's terms are available before the person connects it. */
export const terms = { speech: null as SpeechTerms | null };
export const loadTerms = () =>
  call('speech.terms', {}).then(t => { terms.speech = t; }).then(redraw, () => {});

/** Open questions, oldest first: their ids are time ordered. */
export const openQuestions = (target = connectionTarget()): Question[] =>
  [...records.forTarget(target).questions.values()].filter((q) => q.state === 'open').sort((a, b) => (a.id < b.id ? -1 : 1));

export const resultOf = (t: Thought): TurnResult | undefined =>
  [...records.results.values()].filter((r) => r.thought_id === t.id).sort((a, b) => b.rev - a.rev)[0];

/** The person's open projects by name, the built-in Scratch last. */
export const projects = () =>
  [...records.projects.values()]
    .filter((p) => p.open)
    .sort((a, b) => Number(a.kind === 'scratch') - Number(b.kind === 'scratch') || a.name.localeCompare(b.name));

/** What a session is called: its name, else the thought of its turn. */
export const sessionName = (id: string | null | undefined) => {
  const s = id ? records.sessions.get(id) : undefined;
  return s?.name || title(records.thoughts.get(s?.thought_id ?? '')) || 'its session';
};

const reasons: Record<string, string> = {
  turn_failed: 'The agent reported a failure',
  interrupted: 'The task was interrupted',
  exited: 'The agent exited before it finished',
  stopped: 'The task was stopped',
};
export const why = (t: Thought) => t.reason === 'launch' ? `${agentName(t.agent)} could not start the task` : reasons[t.reason ?? ''] ?? 'The task failed';

/** Consumes a one-use JSON request handed across workspace windows via localStorage. */
export async function takeWindowRequest<T>(key: string): Promise<T> {
  // The host can raise the other web view before WebKit delivers its storage change.
  const stored = localStorage.getItem(key) ?? await new Promise<string>((resolve, reject) => {
    const changed = (event: StorageEvent) => {
      if (event.key !== key || event.newValue === null) return;
      clearTimeout(timer);
      removeEventListener('storage', changed);
      resolve(event.newValue);
    };
    const timer = setTimeout(() => {
      removeEventListener('storage', changed);
      reject(new Error('The request could not be opened in the other window.'));
    }, 10000);
    addEventListener('storage', changed);
  });
  localStorage.removeItem(key);
  return JSON.parse(stored);
}
