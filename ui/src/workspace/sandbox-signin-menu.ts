// Signing an agent in for sandboxes inside the New session menu (sandbox-proper, section 03 "Sign in without losing
// the session"): the menu keeps the prompt and the choices in view, and walks these states in place of its keys, until
// the session that was asked for starts in the same sandbox.
//
// Nothing here reads a sign-in or carries one. The agent's own sign-in command (agent-signin.ts `signInArgv`) runs in a
// terminal of the sandbox's core, with no project, through this window's link to that core; the window stays where it
// is. Codex prints a device code for the person to enter on OpenAI's page. Antigravity prints a link and waits for a code.
// Claude Code uses the host's browser return or, if needed, a code the person types into the sign-in
// terminal's input and nowhere else. Whether the agent is signed in is what its own status command says in the sandbox
// (`agents.detect`), which Align52 also notes for the next menu (sandbox-signin.ts `noteSandboxSignIn`).
//
// What each state is driven by:
//   preparing  the key, or Try again: the sandbox starts and connects, and the sign-in command starts in it;
//   asks       `environment_page` asks for the agent's sign-in page from that terminal (`takesPage`);
//   opened     `host.environment_page_open` opened it (`openSignInPage`);
//   waiting    the window has the focus again while the browser has not answered;
//   sending    a pasted code went to the waiting sign-in (`submitCode`);
//   signed-in  the sign-in command ended and the agent says it is signed in: the session starts;
//   failed     `environment_page` `unreached`, a page that cannot be the sign-in's, ten minutes without an answer,
//              or the command ended and the agent still says it is not signed in.
import { listen } from '@tauri-apps/api/event';
import type { AgentHealth, Mark, Project } from '../../../core/proto/protocol.ts';
import { LOCAL_TARGET, uuid7, type Stream } from '../client.ts';
import { agentName, call, redraw } from '../page.ts';
import { SIGN_IN_LIMIT_MS, signInArgv, signInWords } from './agent-signin.ts';
import { connectEnvironment } from './environments-live.ts';
import { envStore } from './environments.ts';
import { openSandbox, type OpenedSandbox } from './sandbox-live.ts';
import { fetchBeforeStart, sandboxFirstLine, sandboxStore, type NetworkImage } from './sandbox.ts';
import {
  DEVICE_PAGE, deviceCode, deviceFailure, googleSignInPage, askedLine, keepsSignIn, menuSignInWords as words, notCarriedLine, noteSandboxSignIn, takesCode, unreachedLine,
} from './sandbox-signin.ts';
import type { SessionPick } from './session-choice.ts';
import type { PageSaid } from './strips.ts';
import { pageClient, pageLive } from './target-pages.ts';

export type MenuSignInPhase = 'preparing' | 'asks' | 'opened' | 'waiting' | 'sending' | 'checking' | 'signed-in' | 'failed' | 'paste';

/** What the person asked for in the menu: kept as it was while the agent signs in. */
export interface SignInAsk {
  /** An already linked sandbox remains in the project when sign-in is cancelled. */
  existingTarget?: string;
  destination?: import('./places.ts').TabPlace;
  draft?: import('./new-session-state.ts').Draft;
  project: Project;
  agent: string;
  image: string;
  pick?: SessionPick;
  prompt: string;
}

export interface MenuSignIn extends SignInAsk {
  phase: MenuSignInPhase;
  networkImage?: NetworkImage;
  name: string;
  /** The sandbox made for this sign-in, or the one a refused start made. */
  sandbox?: OpenedSandbox;
  /** The sign-in command's terminal in it. */
  terminal?: string;
  /** The page that waits for the menu's key, and its host. */
  ask?: string;
  host?: string;
  /** For `failed`: the one line that says why. */
  reason?: string;
  /** The sign-in command still runs, so a code typed into it reaches it. */
  waits?: boolean;
  /** That waiting sign-in printed its code page, and the host found it the agent's own (`code_page_of`). */
  codes?: boolean;
  /** Present only while Codex waits. Never sent to the host, storage or terminal input. */
  device?: string;
}

/** How long the sandbox may take to connect: the host ends a rollout after three minutes. */
const CONNECT_MS = 240_000;

let current: MenuSignIn | undefined;
/** Each start, Try again and Cancel makes the one before stop where it is. */
let run = 0;
let stream: Stream | undefined;
let limit: ReturnType<typeof setTimeout> | undefined;
/** The download of the sandbox's way out, while it runs. */
let fetching: string | undefined;
let started: ((s: MenuSignIn) => Promise<void>) | undefined;
/** What the sign-in command printed, decoded and kept short, only to find its code page; never shown or kept. */
let printed = '';
let decoder = new TextDecoder();
/** The code page of the sign-in that waits, once the host found it the agent's own, and the addresses already asked. */
let codePage: string | undefined;
const asked = new Set<string>();
/** “Paste code” started a new sign-in: its code page opens as soon as it is printed. */
let pasting = false;
const listeners = new Set<(s: MenuSignIn | undefined) => void>();

function set(next: MenuSignIn | undefined) {
  current = next;
  for (const listen of listeners) listen(current);
  redraw();
}
const update = (mine: number, patch: Partial<MenuSignIn>) => {
  if (mine === run && current) set({ ...current, ...patch });
};
const said = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!.replace(/\.$/, '');

/** The sign-in the menu shows, if one is under way; checks may listen to its states. */
export const menuSignIn = {
  get: () => current,
  listen(fn: (s: MenuSignIn | undefined) => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
};

/** The menu's key: a sandbox for the project with the chosen image, then the agent's own sign-in in it; or, with
 *  `sandbox`, the sandbox of a start the agent refused. `start` starts the session asked for once the agent says it is
 *  signed in there. */
export function beginMenuSignIn(ask: SignInAsk, start: (s: MenuSignIn) => Promise<void>, sandbox?: OpenedSandbox) {
  if (current) return;
  hearPages();
  const mine = ++run;
  started = start;
  set({ ...ask, phase: 'preparing', name: agentName(ask.agent, LOCAL_TARGET), sandbox });
  // A refused start's sandbox serves this sign-in now: the host ends it too if this window leaves before its session.
  if (sandbox) void call('host.sandbox_signin_own', { sandbox: sandbox.sandbox.id, made: !!sandbox.made }).catch(() => {});
  void prepare(mine).catch((e) => fail(mine, said(e)));
}

const signInTarget = (s: MenuSignIn) => s.existingTarget ?? s.sandbox!.env.id;

async function prepare(mine: number) {
  const alive = () => mine === run;
  if (!current!.sandbox && !current!.existingTarget) {
    const asked = current!;
    const { project, agent, image } = asked;
    const ticket = (fetching = uuid7());
    const ask = (name: string, args: Record<string, unknown>) => call(name as 'host.sandbox_fetch', args as never);
    const fetched = await fetchBeforeStart(ask, project.sandbox_network ?? 'providers', ticket, {
      shown: image => update(mine, { networkImage: { image, done: false } }),
      progress: progress => {
        const previous = current?.networkImage;
        if (previous && !previous.done && progress && progress.done > (previous.progress?.done ?? 0)) {
          update(mine, { networkImage: { ...previous, progress } });
        }
      },
      stopped: () => mine !== run,
    }).finally(() => { if (fetching === ticket) fetching = undefined; });
    if (fetched === 'stopped' || mine !== run) return;
    const reading = current?.networkImage;
    update(mine, { networkImage: reading ? { ...reading, done: true } : null });
    const opened = await openSandbox(project, agent, image, sandboxFirstLine(asked.prompt), true);
    // Cancelled while it started: what it made goes again.
    if (mine !== run) return void leave({ ...asked, sandbox: opened });
    update(mine, { sandbox: opened });
    if (opened.preparing) {
      const filled = await call('host.sandbox_prepare', { sandbox: opened.sandbox.id });
      if (filled?.stopped || mine !== run) return;
    }
  }
  const signedIn = await agentSignedIn(signInTarget(current!), current!.agent, alive);
  if (mine !== run) return;
  if (current!.sandbox && !current!.sandbox.alone && signedIn !== null) noteSandboxSignIn(current!.agent, signedIn);
  if (signedIn || (current!.draft && (signedIn === null || !keepsSignIn(current!.agent) || current!.project.sandbox_network === 'none'))) return signedInNow(mine);
  await openTerminal(mine);
}

/** This window's link to the sandbox's core, connected in the background: the window stays where it is. */
async function sandboxLink(target: string, alive: () => boolean) {
  if (!pageLive(target)) {
    await connectEnvironment(target, { background: true });
    const end = Date.now() + CONNECT_MS;
    while (!pageLive(target) && alive()) {
      const rollout = envStore.rollouts.get(target);
      if (rollout?.phase === 'failed') throw new Error(rollout.code ? `The sandbox did not connect: ${rollout.code}` : 'The sandbox did not connect');
      if (Date.now() > end) throw new Error('The sandbox did not connect');
      await new Promise((ok) => setTimeout(ok, 100));
    }
  }
  const client = pageClient(target);
  if (!client) throw new Error('The sandbox did not connect');
  return client;
}

/** Whether `agent` says it is signed in in the sandbox `target`, by its own status command there; null when it cannot
 *  say. Connects the window's link first, in the background. */
export async function agentSignedIn(target: string, agent: string, alive: () => boolean = () => true): Promise<boolean | null> {
  const client = await sandboxLink(target, alive);
  const found = (await client.call('agents.detect', { agents: [agent], unchecked: false })).agents.find((a) => a.id === agent);
  return signedInSaid(found);
}
const signedInSaid = (found: AgentHealth | undefined) => (found && !found.stale && found.signed_in !== null ? found.signed_in : null);

/** Whether a sandbox session's start would be refused because the agent says in the sandbox that it is not signed in
 *  (as core agents.rs `usable` refuses it), where the menu can sign it in: an agent that keeps its sign-in for sandboxes,
 *  in a sandbox with a network. */
export function refusesSignIn(agent: string, found: AgentHealth | undefined, network: string | undefined) {
  return keepsSignIn(agent) && network !== 'none' && found?.signed_in === false && !found.stale;
}

/** The agent's own sign-in command, in a terminal of the sandbox's core with no project. */
async function openTerminal(mine: number) {
  const s = current!;
  const target = signInTarget(s);
  const client = await sandboxLink(target, () => mine === run);
  const argv = signInArgv(s.agent, true);
  if (!argv) throw new Error(`${s.name} has no sign-in command`);
  const id = uuid7();
  if (mine !== run) return;
  update(mine, { phase: 'preparing', terminal: id, ask: undefined, host: undefined, reason: undefined, waits: true, codes: false });
  printed = '';
  decoder = new TextDecoder();
  codePage = undefined;
  asked.clear();
  const opened = await client.open('terminal.open', {
    id, cols: 100, rows: 30, credit: 1 << 16, start: { argv, title: signInWords.tab(s.name) },
  }, {
    // What it shows is not shown here: the menu says its states.
    ondata(this: Stream, bytes: Uint8Array) { this.consumed(bytes.length); heard(mine, id, target, bytes); },
    onmark(this: Stream, mark: Mark) { if ('exit' in mark) ended(mine, id); },
    onclose() { ended(mine, id); },
  });
  if (mine !== run || current?.terminal !== id) return void stopTerminal(target, id, opened);
  if (!current.waits) return;
  stream = opened;
  clearTimeout(limit);
  limit = setTimeout(() => {
    if (mine !== run || current?.terminal !== id || current.phase === 'signed-in') return;
    fail(mine, s.agent === 'codex' ? deviceFailure('timed out', !!current.device) : words.noAnswer);
    stopTerminal(target, id, stream);
  }, s.agent === 'codex' ? 15 * 60_000 : SIGN_IN_LIMIT_MS);
}

function stopTerminal(target: string, id: string, open?: Stream) {
  open?.close();
  void pageClient(target)?.call('terminal.stop', { id }).catch(() => {});
}

/** The addresses the sign-in printed are asked of the host until one is the agent's own code page (`code_page_of`): the
 *  address "If the browser didn't open, visit:" names, whose page shows the code to paste. */
function heard(mine: number, id: string, target: string, bytes: Uint8Array) {
  if (mine !== run || current?.terminal !== id || !current.waits) return;
  if (current.agent === 'agy' && (current.phase !== 'preparing' || asked.size)) return;
  printed = (printed + decoder.decode(bytes, { stream: true })).slice(-16384);
  if (current.agent === 'codex') {
    if (current.phase === 'preparing') {
      const device = deviceCode(printed);
      if (device) {
        printed = '';
        update(mine, { phase: 'asks', device, host: 'auth.openai.com' });
      }
    }
    return;
  }
  if (current.agent === 'agy') {
    const address = googleSignInPage(printed);
    if (!address) return;
    printed = '';
    asked.add(address);
    void call('host.environment_signin_code', { target, address, open: false }).then(() => {
      if (mine !== run || current?.terminal !== id || !current.waits || current.phase !== 'preparing') return;
      codePage = address;
      update(mine, { phase: 'asks', host: 'accounts.google.com', codes: true });
    }, () => {
      if (mine !== run || current?.terminal !== id || !current.waits) return;
      fail(mine, 'Antigravity’s sign-in link could not be verified');
      stopTerminal(target, id, stream);
    });
    return;
  }
  if (codePage) return;
  for (const address of printed.match(/https:\/\/[^\s\x07\x1b"'<>]+/g) ?? []) {
    if (asked.has(address) || asked.size >= 8) continue;
    asked.add(address);
    void call('host.environment_signin_code', { target, address, open: false }).then(() => {
      if (mine !== run || current?.terminal !== id || codePage) return;
      codePage = address;
      update(mine, { codes: true });
      if (pasting) void openCodePage(mine);
    }, () => {});
  }
}

/** The code page of the sign-in that waits opens in the browser on this computer, and the menu asks for its code. */
async function openCodePage(mine: number) {
  const s = current;
  if ((!s?.sandbox && !s?.existingTarget) || !codePage) return;
  pasting = false;
  try {
    const res = await call('host.environment_signin_code', { target: signInTarget(s), address: codePage, open: true });
    if (current !== s || !s.waits) return;
    update(mine, { phase: 'paste', reason: undefined, ask: undefined, host: res?.host ?? undefined });
  } catch (e) {
    if (current === s && s.waits) fail(mine, said(e));
  }
}

/** The sign-in command ended: the agent is asked once whether it is signed in now. */
function ended(mine: number, id: string) {
  if (mine !== run || current?.terminal !== id || !current.waits) return;
  clearTimeout(limit);
  stream = undefined;
  codePage = undefined;
  asked.clear();
  const why = current.agent === 'codex' ? deviceFailure(printed, !!current.device) : undefined;
  printed = '';
  update(mine, { waits: false, codes: false, device: undefined,
    phase: current.agent !== 'claude' && current.phase !== 'failed' ? 'checking' : current.phase });
  const { sandbox, agent, name } = current;
  void agentSignedIn(signInTarget(current), agent, () => mine === run).catch(() => null).then((signedIn) => {
    if (mine !== run || !current) return;
    if (sandbox && !sandbox.alone && signedIn !== null) noteSandboxSignIn(agent, signedIn);
    if (signedIn) return signedInNow(mine);
    // A failure that said why keeps its line.
    fail(mine, current.phase === 'failed' && current.reason ? current.reason : why ?? words.didNot(name));
  });
}

function fail(mine: number, reason: string) {
  if (mine !== run || !current) return;
  pasting = false;
  set({ ...current, phase: 'failed', reason, ask: undefined, device: undefined });
}

/** The agent says it is signed in: the session asked for starts in the same sandbox, with the prompt. */
function signedInNow(mine: number) {
  clearTimeout(limit);
  update(mine, { phase: 'signed-in', reason: undefined, ask: undefined });
  const s = current!;
  if (s.sandbox) void call('host.sandbox_signin_done', { sandbox: s.sandbox.sandbox.id }).catch(() => {});
  void started?.(s).then(() => {
    // The window has gone to the sandbox, or the menu's own window has handed the session over: the menu closes.
    if (mine === run && current === s) { started = undefined; set(undefined); }
  }, (e) => fail(mine, said(e)));
}

/** Whether the New session menu of this window is signing an agent in in the sandbox `id`, its session not started
 *  yet: that sandbox shows as getting ready, and nothing in it can be opened meanwhile. */
export const signingInSandbox = (id: string) => !!current && current.phase !== 'signed-in' && current.sandbox?.sandbox.id === id;

/** Whether a page the host speaks of is the sign-in's own terminal's: the menu's, which no pane shows. */
export function ownsPage(page: Pick<PageSaid, 'target' | 'terminal'>): boolean {
  const s = current;
  return !!s?.terminal && page.target === signInTarget(s) && page.terminal === s.terminal;
}

let hearing = false;
function hearPages() {
  if (hearing) return;
  hearing = true;
  void listen<PageSaid>('environment_page', ({ payload }) => void takesPage(payload));
}

/** What the host says about the sign-in's page. */
export function takesPage(page: PageSaid): boolean {
  const s = current;
  if (!s || !ownsPage(page)) return false;
  const mine = run;
  // Only Claude Code asks the sandbox's opener for a browser callback.
  if (s.agent === 'codex' || s.agent === 'agy') return true;
  if (page.kind === 'unreached') fail(mine, unreachedLine(page.unreached));
  else if (page.kind === 'opened' && page.paste) fail(mine, notCarriedLine(page.paste));
  else if (page.kind === 'asks' || page.kind === 'held') {
    const why = askedLine(page, s.name);
    if (why) fail(mine, why);
    // A sign-in started for its code page asks for its first page too: the menu waits for the code page instead.
    else if (s.phase === 'preparing' && !pasting) update(mine, { phase: 'asks', ask: page.ask, host: page.host ?? undefined });
  }
  return true;
}

/** “Open {host} in browser”: the page that waits opens in the browser on this computer, and its answer is carried into
 *  the sandbox. */
let opening = false;
export async function openSignInPage() {
  const s = current;
  if (s?.phase !== 'asks' || opening || !s.waits) return;
  if (s.agent === 'agy') {
    opening = true;
    try { await openCodePage(run); } finally { opening = false; }
    return;
  }
  if (s.device && (s.sandbox || s.existingTarget)) {
    const mine = run;
    opening = true;
    try {
      // The code goes to the clipboard first, for the page that asks for it. A clipboard that refuses holds nothing up:
      // the code stays shown in the menu.
      await call('host.clipboard', { text: s.device }).catch(() => null);
      await call('host.environment_signin_code', { target: signInTarget(s), address: DEVICE_PAGE, open: true });
      if (current === s) update(mine, { phase: 'waiting' });
    } catch (e) {
      if (current === s) fail(mine, said(e));
    } finally {
      opening = false;
    }
    return;
  }
  if (!s.ask) return;
  const mine = run;
  opening = true;
  try {
    const res = await call('host.environment_page_open', { ask: s.ask }).finally(() => (opening = false));
    if (mine !== run || current?.ask !== s.ask) return;
    if (res?.paste) return fail(mine, notCarriedLine(res.paste));
    update(mine, { phase: 'opened', ask: undefined, host: res?.host ?? s.host });
  } catch (e) {
    fail(mine, said(e));
  }
}

/** The person came back from the browser while it has not answered. */
function back() {
  if (current?.phase === 'opened') update(run, { phase: 'waiting' });
}
if (typeof addEventListener !== 'undefined') addEventListener('focus', back);

/** Claude Code offers a code as a fallback after a failed browser return.
 *  Antigravity asks for a code directly after opening the page. */
export const pastes = (s: MenuSignIn | undefined) =>
  !!s && s.phase === 'failed' && s.agent === 'claude' && (s.waits && !!stream ? !!s.codes && !!codePage : !!(s.sandbox || s.existingTarget));

/** “Paste code”: the code page of the sign-in that waits opens in the browser, and the field for its code shows. A
 *  sign-in that has ended is started anew first, and its code page opens once it is printed. */
export function showPaste() {
  const s = current;
  if (!pastes(s)) return;
  if (s!.waits && stream) return void openCodePage(run);
  retryMenuSignIn();
  pasting = true;
}

/** “Submit code”: what was typed goes to the agent's own waiting sign-in in the sandbox, as typed input, and nowhere
 *  else. */
export function submitCode(code: string) {
  const s = current;
  if (s?.phase !== 'paste' || !takesCode(s.agent) || !stream || !code.trim()) return;
  stream.write(new TextEncoder().encode(code.trim() + '\r'));
  update(run, { phase: 'sending', reason: undefined });
}

/** “Try again”: the sign-in command anew in the same sandbox. */
export function retryMenuSignIn() {
  const s = current;
  if (s?.phase !== 'failed' && s?.phase !== 'paste') return;
  const mine = ++run;
  clearTimeout(limit);
  if (s.terminal) stopTerminal(signInTarget(s), s.terminal, stream);
  stream = undefined;
  set({ ...s, phase: 'preparing', networkImage: undefined, reason: undefined, ask: undefined, host: undefined, waits: false });
  // Without a sandbox (its start failed) it starts anew; with one, only the sign-in does.
  void (s.sandbox || s.existingTarget ? openTerminal(mine) : prepare(mine)).catch((e) => fail(mine, said(e)));
}

/** “Cancel sign-in”: the sign-in and the sandbox made for it end, and the menu is as it was before its key. Nothing is
 *  left: no container, no kept sign-in this start made, no session, no record of the sandbox. */
export function cancelMenuSignIn() {
  const s = current;
  if (!s || s.phase === 'signed-in') return;
  run++;
  clearTimeout(limit);
  if (s.terminal) stopTerminal(signInTarget(s), s.terminal, stream);
  stream = undefined;
  started = undefined;
  asked.clear();
  if (fetching) void call('host.sandbox_fetch_stop', { ticket: fetching }).catch(() => {});
  pasting = false;
  codePage = undefined;
  printed = '';
  set(undefined);
  void leave(s);
}

/** Ends what a sign-in made, as the host ends one a window left behind: its sandbox, whose copy a sign-in never changes
 *  (anything there anyway goes with it), and the agent's kept place when this sandbox's start made it. */
async function leave(s: MenuSignIn) {
  const id = s.sandbox?.sandbox.id;
  if (!id) return;
  await call('host.sandbox_signin_leave', { sandbox: id }).catch(() => {});
  sandboxStore.remove(id);
}

/** A start the agent refused in its sandbox: the New session menu opens again with what was asked for, and signs the
 *  agent in there. */
let resumed: (SignInAsk & { sandbox: OpenedSandbox }) | undefined;
export function signInInMenu(ask: SignInAsk, sandbox: OpenedSandbox) {
  resumed = { ...ask, sandbox };
  window.dispatchEvent(new Event('align52-new-session'));
}
export const hasResumed = () => !!resumed;
/** The menu takes it once as it opens. */
export function takeResumed() {
  const r = resumed;
  resumed = undefined;
  return r;
}
