// The sign-in an agent keeps for sandboxes (core/src/sandbox/signin.rs): the agent signs in by itself in a sandbox, with
// its maker's own flow, and keeps its sign-in file, and nothing else, in a place Align52 provides and never reads. All Align52 knows is that the place
// exists; what it holds is the agent's. No DOM here: sandbox-signin.tsx draws the rows and agents' lines from these words.
import { Strips, type PageSaid, type PastePort } from './strips.ts';

/** A place on this computer where an agent keeps its own sign-in for sandboxes (`host.sandbox_signins`). */
export interface KeptSignIn { agent: string; name: string; runtime: string }

/** Whose sign-in an agent of `agent` makes: the maker its sign-in stays signed in with when the place goes. */
const MAKER: Record<string, string> = { claude: 'Anthropic', codex: 'OpenAI', agy: 'Google' };

/** The row's name, the fact beside it, and its key. */
export const signInRow = (name: string) => `${name} sign-in`;
export const SIGNIN_KEPT = 'Kept for every sandbox';
export const SIGNIN_REMOVE = 'Remove from sandboxes';

/** What signing out of the agent inside a sandbox does to the kept sign-in: Claude Code's removes it, Codex's removes
 *  only that sandbox's link to it (core/src/sandbox/signin.rs). */
const SIGN_OUT: Record<string, string> = {
  claude: 'Signing out of Claude Code in a sandbox removes it for every sandbox.',
  codex: `Signing out of Codex in a sandbox does not remove it; ${SIGNIN_REMOVE} does.`,
};

/** The row's hint: what pressing does, what it does not, and what happens to sandboxes open now. */
export function signInHint(k: KeptSignIn): string {
  const maker = MAKER[k.agent] ?? 'its maker';
  const signOut = SIGN_OUT[k.agent] ? ` ${SIGN_OUT[k.agent]}` : '';
  return `Every program in a sandbox here can read it and replace it: the next sandbox’s ${k.name} works on whatever sign-in is there.${signOut} Removing it makes the next sandbox ask ${k.name} to sign in again; open sandboxes must end first. It does not end the sign-in at ${maker}.`;
}

/** The places, one row each, in the order of the list; each agent once, whatever runtimes hold it. */
export function signInRows(kept: KeptSignIn[]): KeptSignIn[] {
  return kept.filter((k, i) => kept.findIndex((o) => o.agent === k.agent) === i);
}

/** The line once at the foot of a sandbox whose start did without its agent's kept sign-in: the agent asks to sign in,
 *  and that sign-in ends with this sandbox. `open`: another container had the place open (a sandbox of another project,
 *  or one Align52 cannot tell the project of), or the runtime could not say; two projects never share the place at once
 *  (core/src/sandbox/signin.rs). `unready`: it could not be given to this sandbox's user. */
export function signInBusyLine(name: string, why = 'open'): SignInLine {
  const sub = why === 'unready'
    ? 'Align52 could not prepare the kept sign-in. If this happens again, remove it in Settings › Agents.'
    : 'Another container has the kept sign-in open, or Align52 could not check that none has.';
  return { title: `${name} signs in for this sandbox only`, sub, why };
}

/** A line on a sandbox's tab: it only tells, and leaves by itself. */
export type SignInLine = { title: string; sub: string; why?: string };

// A sandbox whose start made the place its agent keeps its sign-in in says nothing of it in its pane: the New session
// menu signs the agent in before the session starts and says there where the sign-in is kept (`menuSignInRows`).

/** The sandboxes that started without their agent's kept sign-in, by environment: the agent's name and why. */
const busyDue = new Map<string, { name: string; why: string }>();

/** The lines shown, one per sandbox, keyed by its environment. */
export const signInStrips = new Strips<SignInLine>();

/** This sandbox's start did without the place `name` keeps its sign-in in, so `name` signs in for this sandbox alone
 *  (`host.sandbox_start` `signin_busy` and `signin_busy_why`). */
export function noteSignInBusy(target: string, name: string | null | undefined, why?: string | null) {
  if (name) busyDue.set(target, { name, why: why ?? 'open' });
}

/** The sandbox's pane shows its terminal: the line is told there once, and leaves by itself after about six seconds or
 *  when the person types. */
export function considerSignIn(target: string) {
  const busy = busyDue.get(target);
  busyDue.delete(target);
  const line = busy !== undefined ? signInBusyLine(busy.name, busy.why) : undefined;
  if (line) signInStrips.tell(target, line);
}

/** The line due at the foot of `target`'s pane, as one of the pane's foot lines (strips.ts `footLine`). */
export function signInFootLine(target: string): { key: string; waits: boolean } | undefined {
  return signInStrips.shown(target) && { key: `signin-kept:${target}`, waits: false };
}

// ——— Signing an agent in for sandboxes inside the New session menu (sandbox-proper, section 03) ———
// The words and decisions of sandbox-signin-menu.ts, which drives it, and of the menu that draws it (new-session.tsx).

/** The agents whose own program keeps its sign-in, and only that, in the place Align52 gives it for every sandbox
 *  (core/src/sandbox/signin.rs `Agent::ALL`). Only these are signed in from the menu: no other agent's sign-in would
 *  outlive its sandbox. */
export const KEEPS_SIGNIN: readonly string[] = ['claude', 'codex', 'agy'];
export const keepsSignIn = (agent: string) => KEEPS_SIGNIN.includes(agent);

/** Claude Code and Antigravity accept a code typed into the terminal. Codex prints one for the browser. */
const TAKES_CODE: readonly string[] = ['claude', 'agy'];
export const takesCode = (agent: string) => TAKES_CODE.includes(agent);

/** agy prints its consent URL on a line of its own. Wait for the line ending before
 *  submitting it to the host's strict client, redirect, scope and PKCE checks. */
export function googleSignInPage(output: string): string | undefined {
  return output.match(/(?:^|\n)[ \t]*(https:\/\/accounts\.google\.com\/o\/oauth2\/auth\?[^\s]+)[ \t]*\r?\n/)?.[1];
}

/** Codex 0.179.0 prints this exact URL and a coloured code on separate lines.
 *  Wait for the newline, even if a terminal packet ends in the middle of the code. */
export const DEVICE_PAGE = 'https://auth.openai.com/codex/device';
export function deviceCode(output: string): string | undefined {
  const text = output.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  const lines = text.split('\n').slice(0, -1).map(line => line.trim());
  const page = lines.indexOf(DEVICE_PAGE);
  const prompt = lines.findIndex((line, i) => i > page && line.startsWith('2. Enter this one-time code'));
  const code = lines[prompt + 1];
  return page >= 0 && prompt > page && code && /^[A-Z0-9]{4}-[A-Z0-9]{4,5}$/.test(code) ? code : undefined;
}

/** Never repeat raw terminal output, which can include a code or another secret. */
export function deviceFailure(output: string, issued: boolean): string {
  if (/expired|timed? out/i.test(output)) return issued ? 'The Codex sign-in code expired' : 'OpenAI did not send a sign-in code in time';
  if (/denied|declined|refused|forbidden|403/i.test(output)) return 'OpenAI refused device sign-in for Codex';
  if (/certificate|tls error/i.test(output)) return 'Codex could not verify OpenAI’s certificate';
  if (/sending request|network|connection|dns/i.test(output)) return 'Codex could not reach OpenAI from this sandbox';
  if (/unexpected argument|unrecognized option/i.test(output)) return 'This version of Codex lacks device sign-in';
  return issued ? 'Codex stopped waiting before approval arrived' : 'Codex stopped before it could show a sign-in code';
}

/** Align52's own record of what an agent last said in a sandbox about its kept sign-in, by the agent's own status
 *  command there (`agents.detect`): the sign-in itself is never read. */
const SAID = 'align52.sandboxSignIn.';
type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storage = (): Store | undefined => (typeof localStorage === 'undefined' ? undefined : localStorage);

/** `agent` said in a sandbox that had its kept place that it is (or is not) signed in; or a start made that place,
 *  which then holds nothing yet. */
export function noteSandboxSignIn(agent: string, signedIn: boolean, store = storage()) {
  if (keepsSignIn(agent)) store?.setItem(SAID + agent, signedIn ? 'in' : 'out');
}

/** What `agent` last said, or nothing when no sandbox has asked it yet. */
export function saidSandboxSignIn(agent: string, store = storage()): boolean | undefined {
  const said = store?.getItem(SAID + agent);
  return said === 'in' ? true : said === 'out' ? false : undefined;
}

/** Whether the New session menu knows that `agent` is not signed in for sandboxes, without reading any sign-in: there
 *  is no kept place for it on the runtime sandboxes start on (only that a place exists is ever asked), or the place is
 *  there and the agent last said in a sandbox that it is not signed in. Where nothing is known the start key stays, and
 *  a start the agent refuses brings the sign-in into the menu then. */
export function notSignedInForSandboxes(agent: string, kept: readonly KeptSignIn[] | undefined, runtime: string | null | undefined,
  said: boolean | undefined): boolean {
  if (!keepsSignIn(agent) || !kept || !runtime) return false;
  if (!kept.some((k) => k.agent === agent && k.runtime === runtime)) return true;
  return said === false;
}

/** The menu's words for the sign-in, in the order its states come. */
export const menuSignInWords = {
  notSignedIn: 'Not signed in',
  signingIn: 'Signing in',
  signedIn: 'Signed in',
  key: (name: string) => `Sign in to ${name} for sandboxes`,
  ready: 'Getting sandbox ready',
  open: (host: string) => `Open ${host} in browser`,
  copyOpen: (host: string) => `Copy code and open ${host}`,
  copied: 'Code copied, waiting for approval',
  opened: 'Browser opened',
  waiting: 'Waiting for approval',
  sending: (name: string) => `Sending code to ${name}`,
  starting: (name: string, prompt: boolean) => (prompt ? `Starting ${name} and sending prompt` : `Starting ${name}`),
  cancel: 'Cancel sign-in',
  cancelStart: 'Cancel start',
  again: 'Try again',
  paste: 'Paste code',
  code: 'Browser code',
  submit: 'Submit code',
  noAnswer: 'No answer from the browser',
  didNot: (name: string) => `${name} did not sign in`,
};

/** What the person allows before the browser opens, each a fact of its own: the page was asked for by a program in the
 *  sandbox that Align52 cannot tell from the agent (strips.ts, a sandbox's sign-in page); the agent keeps the sign-in
 *  in one place for every later sandbox (signin.rs); every program in a sandbox can read and replace it there
 *  (`signInHint`). `alone`: the start did without the kept place, so the sign-in ends with this one sandbox. */
export function menuSignInRows(alone: boolean): readonly (readonly [string, string])[] {
  return [
    ['Request', 'Unverified program in the sandbox'],
    ['Sign-in', alone ? 'Kept for this sandbox only' : SIGNIN_KEPT],
    ['Read or edit', alone ? 'Any program in this sandbox' : 'Any program in those sandboxes'],
  ];
}

/** Why an answer taken from the browser did not reach the agent's sign-in (host answer.rs `Unreached`), in one line. */
export function unreachedLine(why: PageSaid['unreached']): string {
  switch (why) {
    case 'other': return 'Another user’s program held the answer’s port';
    case 'unknown': return 'Align52 could not tell who held the answer’s port';
    case 'lost': return 'The connection to the sandbox ended';
    default: return 'No program in the sandbox took the answer';
  }
}

/** Why the page opened and its answer is not carried into the sandbox (host pages.rs `paste`), in one line. */
export function notCarriedLine(paste: PastePort): string {
  if (paste.many) return 'Four other sign-ins wait for their answers';
  if (paste.elsewhere) return `Port ${paste.port} here waits for another sign-in`;
  if (paste.closing) return `An earlier sign-in still holds port ${paste.port}`;
  if (paste.taken) return `Another program here holds port ${paste.port}`;
  if (paste.sandbox) return 'Its answer does not reach the sandbox';
  return `The sandbox cannot take port ${paste.port}`;
}

/** Why a page the sign-in asked for cannot be its sign-in's, in one line; none when the menu's key can open it. */
export function askedLine(said: PageSaid, name: string): string | undefined {
  if (said.kind === 'held') return said.failed ? 'This computer could not open the sign-in page' : 'The sign-in page was not opened';
  if (said.kind !== 'asks') return undefined;
  if (said.offline) return 'No network in this sandbox for the sign-in';
  if (said.why === 'port') return `Port ${said.port} here waits for another sign-in`;
  if (!said.signin || !said.ask) return `${name} asked for a page that is not its sign-in`;
  return undefined;
}
