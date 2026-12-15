// A key through Align52 (core/src/sandbox/key_route.rs, key_keep.rs): the person gives an Anthropic API key once, on
// this computer; Claude Code in a sandbox this computer starts reaches Anthropic through Align52's companion, which
// puts the key on each request, and the sandbox never holds it. The window only ever writes the key and is told
// whether one is kept: no call returns it. No DOM here: sandbox-key.tsx draws the row and the strip from these words.
import { Strips } from './strips.ts';
import { signInBusyLine, signInKeptLine } from './sandbox-signin.ts';

/** The one provider whose key goes through Align52 for now. */
export const PROVIDER = 'anthropic';

/** What the key's field is called; the row under `In sandboxes` says it shorter. */
export const NAME = 'Anthropic API key for sandboxes';
export const ROW = 'Anthropic API key';

/** The line beside the row's key: who can spend the key, on what, at whose cost, and what pressing does. Every program
 *  in a sandbox that gets it can (the project's code, its dependencies, tests, a shell), not only its agent, and the
 *  route has no limit on the amount; none can read it. `kept`: one is. */
export function keyHint(kept: boolean): string {
  return kept
    ? 'Every program in a sandbox here can use it for model calls, billed to you without a limit. Removing it takes it from new sandboxes, not running ones.'
    : 'Every program in a sandbox here can then use it for model calls, billed to you without a limit; none can read it.';
}

/** Said before a sandbox starts, where the person says yes to it, when it would get the kept key. */
export const USES_KEY = 'Uses your Anthropic API key through Align52';

/** Whether a sandbox started now would get the kept key, as the host decides it (host/src/sandbox.rs): a key is kept,
 *  its agent is Claude Code and it has a network. The window cannot know the runtime before the start: on Podman the
 *  host gives no key, so there these words say more than happens, never less. */
export function usesKey(agent: string | undefined, network: string | null | undefined, kept: boolean): boolean {
  return kept && agent === 'claude' && (network === 'providers' || network === 'full');
}

/** What a start sends of the kept key: that the person was told before it (`shown`: the New session sheet or the
 *  sandbox's ask showed `USES_KEY`). The host reads and hands the key only with this mark (host/src/sandbox.rs
 *  `may_use_key`); a start sent before this window heard that a key is kept, or while this computer's core was away,
 *  showed no line, carries no mark, and its sandbox gets no key and no line at its foot. */
export function keyMark(shown: boolean): { use_key?: true } {
  return shown ? { use_key: true } : {};
}

/** What this window last heard from this computer's own core: whether a key for sandboxes is kept. */
let heard: boolean | undefined;
export const keyKept = () => heard === true;
export function heardKept(kept: boolean) { heard = kept; }

/** The core a key's call goes to: this computer's own (`local`), by its name, never the one the window shows; none
 *  while it is not reached, and then nothing is sent. `client` and `live` are target-pages.ts's. */
export function keyCore<C>(client: (target: string) => C | undefined, live: (target: string) => boolean, local: string): C | undefined {
  return live(local) ? client(local) : undefined;
}

/** The key that keeps what was typed. */
export const KEEP = 'Keep for sandboxes';
/** The key that removes the kept key. */
export const REMOVE = 'Remove key';

/** The line at the foot of a sandbox's pane whose agent uses the key: it only tells, and leaves by itself. */
export type KeyThrough = { title: string; sub: string };

export function keyThrough(provider: string): KeyThrough | undefined {
  if (provider !== PROVIDER) return undefined;
  return {
    title: 'Uses your Anthropic API key',
    sub: 'Every program in this sandbox can use it for model calls, billed to you without a limit; none can read it.',
  };
}

/** The sandboxes whose agent uses a kept key, by their environment, until their pane first shows: then the line is
 *  told there (`considerKeyThrough`), once. */
const due = new Map<string, string>();

/** The lines shown, one per sandbox, keyed by its environment. */
export const keyStrips = new Strips<KeyThrough>();

/** The host started a sandbox whose agent uses `provider`'s key through Align52 (`host.sandbox_start` `key_through`). */
export function noteKeyThrough(target: string, provider: string | null | undefined) {
  if (provider) due.set(target, provider);
}

/** The sandboxes whose start made the place their agent keeps its own sign-in in (sandbox-signin.ts), by their
 *  environment, until their pane first shows. */
const signInDue = new Map<string, string>();

/** The host made, at this sandbox's start, the place `name` keeps its own sign-in in (`host.sandbox_start`
 *  `signin_kept`). The host never says so beside `key_through`: an agent given the key uses the key. */
export function noteSignInKept(target: string, name: string | null | undefined) {
  if (name) signInDue.set(target, name);
}

/** The sandboxes that started without their agent's kept sign-in, by environment: the agent's name and why. */
const signInBusyDue = new Map<string, { name: string; why: string }>();

/** This sandbox's start did without the place `name` keeps its sign-in in, so `name` signs in for this sandbox alone
 *  (`host.sandbox_start` `signin_busy` and `signin_busy_why`; never beside `key_through`). */
export function noteSignInBusy(target: string, name: string | null | undefined, why?: string | null) {
  if (name) signInBusyDue.set(target, { name, why: why ?? 'open' });
}

/** The sandbox's pane shows its terminal: the line is told there once, and leaves by itself after about six seconds or
 *  when the person types. The key's line goes before the sign-in's: the two are never told for one sandbox. */
export function considerKeyThrough(target: string) {
  const provider = due.get(target), name = signInDue.get(target), busy = signInBusyDue.get(target);
  due.delete(target);
  signInDue.delete(target);
  signInBusyDue.delete(target);
  const line = provider !== undefined ? keyThrough(provider)
    : name !== undefined ? signInKeptLine(name)
    : busy !== undefined ? signInBusyLine(busy.name, busy.why) : undefined;
  if (line) keyStrips.tell(target, line);
}

/** The line due at the foot of `target`'s pane, as one of the pane's foot lines (strips.ts `footLine`). */
export function keyFootLine(target: string): { key: string; waits: boolean } | undefined {
  return keyStrips.shown(target) && { key: `key:${target}`, waits: false };
}
