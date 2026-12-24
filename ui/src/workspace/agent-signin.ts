// Signing an agent in on an environment (design/agent-setup/NOTES.md §1, "What to build" 4; "What Align52 keeps to" 3
// to 6): when the foot of a session's pane offers it, the agent's own sign-in command that runs there, and what the
// strip says in each state. Pure, so Node tests can read it.
//
// Align52 holds no secret here. The agent's own command runs in a terminal on the environment, as the person; its page
// opens in the browser on this computer through the environment's opener (core/src/roles/opener.rs, host
// targets/pages.rs), and the browser's answer goes back to the port that page names (host targets/answer.rs). What the
// agent keeps afterwards it writes itself, in its own place on the environment. The command is this computer's: nothing
// here comes from the environment but whether the agent is there and says it is signed in, which only looks.

/** What an environment's core says of an agent, as far as the offer needs it (`AgentHealth`). */
export type SignInFound = {
  supported: boolean;
  installed: boolean;
  command_fails?: string | null;
  checks?: boolean;
  signed_in: boolean | null;
} | undefined;

/** Where a session runs, as far as the offer needs it. */
export type SignInPlace = {
  /** The environment's last hop: only a WSL distribution or an SSH machine is offered a sign-in, as only they are
   *  offered a set-up (host targets/setup.rs). A person's own container loses it when it is built again. */
  hop: string | undefined;
  /** A sandbox is never offered one: it is thrown away, and its sign-in is "Sign in once for sandboxes" (§7). */
  sandbox: boolean;
};

/** Sign-in commands offered in a remote session pane. The sandbox menu also supports
 *  Antigravity's headless login and handles its printed link and code separately. */
const COMMANDS: Readonly<Record<string, string>> = {
  claude: 'claude auth login',
  codex: 'codex login',
  opencode: 'opencode auth login',
};

/** The places the installers put the agents (core/src/agents/install.rs), which a PATH may not name until the next
 *  sign-in to the machine. Looked in after the PATH's own folders. */
const PLACES = '$HOME/.local/bin:$HOME/.opencode/bin';

/** How long Align52 lets a sign-in command wait for the browser: Claude Code itself waits without end. */
export const SIGN_IN_LIMIT_MS = 10 * 60 * 1000;

/** How long the line that says the agent is signed in stays. */
export const SIGNED_IN_MS = 6000;

/** The agent's sign-in command, as shown at the top of its terminal. None for an agent without one. */
export const signInCommand = (agent: string): string | undefined => (Object.hasOwn(COMMANDS, agent) ? COMMANDS[agent] : undefined);

/** The program and arguments of the terminal that signs `agent` in on the environment: a shell that shows the command
 *  and then becomes it. It carries no secret and no address: the agent makes both itself. */
export function signInArgv(agent: string, sandbox = false): string[] | undefined {
  // Only the table's own names: an agent a far end calls `constructor` or `__proto__` has no command.
  const command = sandbox && agent === 'codex' ? 'codex login --device-auth'
    : sandbox && agent === 'agy' ? 'agy login --no-browser' : signInCommand(agent);
  if (!command) return undefined;
  return ['sh', '-c', `cd "$HOME" || exit 1; printf '$ %s\\n' '${command}'; PATH="$PATH:${PLACES}"; export PATH; exec ${command}`];
}

/** Whether a terminal is an agent's own sign-in command as Align52 starts it, in no project: in a sandbox only the New
 *  session menu starts one (sandbox-signin-menu.ts), and it is listed nowhere, so that no one opens it by accident. */
export function isSignInTerminal(t: { argv: readonly string[]; project_id: string | null }): boolean {
  if (t.project_id != null) return false;
  const matches = (argv: string[]) => argv.length === t.argv.length && argv.every((a, i) => a === t.argv[i]);
  return matches(signInArgv('agy', true)!) || matches(signInArgv('codex', true)!) || Object.keys(COMMANDS).some(agent => matches(signInArgv(agent)!));
}

/** Whether a session of `agent` there is offered its sign-in: the agent is there and runs, its own status command said
 *  it is not signed in (an answer of none, or no such command, offers nothing), and the place is a machine of the
 *  person's that is not a sandbox. */
export function offersSignIn(agent: string, found: SignInFound, place: SignInPlace): boolean {
  if (!Object.hasOwn(COMMANDS, agent) || place.sandbox || (place.hop !== 'wsl' && place.hop !== 'ssh')) return false;
  return !!found && found.supported && found.installed && !found.command_fails && found.checks !== false && found.signed_in === false;
}

/** A sign-in that was started from the offer, by environment and agent. */
export interface SignInRun {
  target: string;
  agent: string;
  project: string;
  /** The terminal its command runs in, on the environment. */
  terminal: string;
  /** `signing` while the command runs; `signed-in` once the agent says so (it leaves by itself); `timed-out` when
   *  Align52 ended a command that waited ten minutes; `ended` when it ended and the agent is still not signed in. */
  phase: 'signing' | 'signed-in' | 'timed-out' | 'ended';
  started: number;
  /** Its page opened and its answer is not carried back (the host's `paste`: the port is in use here, the environment
   *  cannot take it, or four other pages there wait for theirs): the strip asks for the code instead. */
  pastes?: boolean;
}

/** The words of the offer and its states (design/agent-setup: `viewStep` "Not signed in", `viewSignIn`). Every line
 *  beside a key says where the sign-in will be kept and who can use it there: short enough not to wrap in a narrow
 *  pane, with the whole sentence in the key's hint (decided 2026-12-14: the machine's administrators are named). */
export const signInWords = {
  offer: (agent: string, env: string) => `${agent} is not signed in on ${env}`,
  kept: (env: string) => `The sign-in is then kept on ${env}, where every program that runs as you, and that machine’s administrators, can use it.`,
  offerMeans: (env: string) => `Then kept on ${env}, for programs that run as you and its administrators.`,
  key: (env: string) => `Sign in on ${env}`,
  keyHint: (agent: string, env: string) =>
    `Runs ${agent}’s own sign-in command in a new tab on ${env}, and opens its page in your browser here. ${signInWords.kept(env)}`,
  tab: (agent: string) => `Sign in to ${agent}`,
  signing: (agent: string, env: string) => `Signing in to ${agent} on ${env}`,
  signingMeans: (env: string) => `Finish in your browser. Its last page answers the agent on ${env}, and this leaves by itself.`,
  /** While it runs and its page's answer is not carried back: only the code the page shows is left. */
  signingPastes: 'Finish in your browser, then paste the code its last page shows into the sign-in tab.',
  stop: 'Stop',
  stopHint: (agent: string) => `Ends ${agent}’s sign-in command. Nothing is kept.`,
  signedIn: (agent: string, env: string) => `${agent} is signed in on ${env}`,
  signedInMeans: (env: string) => `Kept on ${env}, for programs that run as you and its administrators.`,
  timedOutMeans: (agent: string) => `The browser did not answer in ten minutes. ${agent} would have waited without end, so Align52 ended its sign-in command.`,
  endedMeans: (agent: string) => `Its sign-in command ended, and ${agent} still says it is not signed in. Its last lines are in its tab.`,
  again: (env: string) => `Sign in again on ${env}`,
  closeHint: (agent: string, env: string) => `Close. ${agent} stays not signed in on ${env}.`,
};

/** A key of the strip. */
export type SignInKey = 'sign-in' | 'stop' | 'again';

/** Whether the strip waits at the foot of its pane (strips.ts `footLine`): the offer and a sign-in that did not finish
 *  wait for a key, and a running sign-in waits too, since the person started it and it is not finished (it gives way
 *  only to the line of the page it opened: the pane's `behind`). What says it is signed in only tells. */
export const signInWaits = (run: Pick<SignInRun, 'phase'> | undefined) => run?.phase !== 'signed-in';

/** The stage of the strip, for its key at the foot of the pane: each sign-in's every state is a stage of its own, so a
 *  line that comes back after a failure counts as new there. */
export const signInStage = (run: Pick<SignInRun, 'terminal' | 'phase'> | undefined) => run ? `${run.terminal}:${run.phase}` : 'offer';

/** What the strip says for a session of `agent` (named `name`) on `env`: the offer when no sign-in was started, else
 *  the state of the one that was. `waits` while it asks or runs; a line that only tells leaves by itself. */
export function signInStrip(run: Pick<SignInRun, 'phase' | 'pastes'> | undefined, name: string, env: string): {
  tone: 'asks' | 'done' | undefined;
  title: string;
  sub: string;
  keys: readonly SignInKey[];
  waits: boolean;
  closes: boolean;
} {
  if (!run) return { tone: 'asks', title: signInWords.offer(name, env), sub: signInWords.offerMeans(env), keys: ['sign-in'], waits: true, closes: true };
  if (run.phase === 'signing') {
    const sub = run.pastes ? signInWords.signingPastes : signInWords.signingMeans(env);
    return { tone: undefined, title: signInWords.signing(name, env), sub, keys: ['stop'], waits: true, closes: false };
  }
  if (run.phase === 'signed-in') return { tone: 'done', title: signInWords.signedIn(name, env), sub: signInWords.signedInMeans(env), keys: [], waits: false, closes: false };
  const sub = run.phase === 'timed-out' ? signInWords.timedOutMeans(name) : signInWords.endedMeans(name);
  return { tone: 'asks', title: signInWords.offer(name, env), sub, keys: ['again'], waits: true, closes: true };
}
