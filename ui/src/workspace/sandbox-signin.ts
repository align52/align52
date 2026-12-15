// The sign-in an agent keeps for sandboxes (core/src/sandbox/signin.rs): the agent signs in by itself in a sandbox, with
// its maker's own flow, and keeps its sign-in file, and nothing else, in a place Align52 provides and never reads. All Align52 knows is that the place
// exists; what it holds is the agent's. No DOM here: sandbox-key.tsx draws the rows and agents' lines from these words.

/** A place on this computer where an agent keeps its own sign-in for sandboxes (`host.sandbox_signins`). */
export interface KeptSignIn { agent: string; name: string; runtime: string }

/** Whose sign-in an agent of `agent` makes: the maker its sign-in stays signed in with when the place goes. */
const MAKER: Record<string, string> = { claude: 'Anthropic', codex: 'OpenAI' };

/** The row's name, the fact beside it, and its key. */
export const signInRow = (name: string) => `${name} sign-in`;
export const SIGNIN_KEPT = 'Kept for every sandbox';
export const SIGNIN_REMOVE = 'Remove from sandboxes';

/** The row's hint: what pressing does, what it does not, and what happens to sandboxes open now. */
export function signInHint(k: KeptSignIn): string {
  const maker = MAKER[k.agent] ?? 'its maker';
  return `Every program in a sandbox here can read it and replace it: the next sandbox’s ${k.name} works on whatever sign-in is there. Removing it makes the next sandbox ask ${k.name} to sign in again; open sandboxes must end first. It does not end the sign-in at ${maker}.`;
}

/** The places, one row each, in the order of the list; each agent once, whatever runtimes hold it. */
export function signInRows(kept: KeptSignIn[]): KeptSignIn[] {
  return kept.filter((k, i) => kept.findIndex((o) => o.agent === k.agent) === i);
}

/** The line once at the foot of a sandbox whose start made its agent's place: it only tells, and leaves by itself. */
export function signInKeptLine(name: string): { title: string; sub: string } {
  return { title: `${name} keeps its sign-in for your sandboxes`, sub: 'Sign in here once. Settings › Agents removes it.' };
}

/** The line once at the foot of a sandbox that started while one of another project had its agent's kept sign-in open:
 *  the agent asks to sign in, and that sign-in ends with this sandbox. Two projects never share the place at once
 *  (core/src/sandbox/signin.rs). */
export function signInBusyLine(name: string): { title: string; sub: string } {
  return { title: `${name} signs in for this sandbox only`, sub: 'A sandbox of another project has the kept sign-in open.' };
}