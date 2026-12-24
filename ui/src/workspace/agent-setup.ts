// Setting an agent up on an environment where it is missing (design/agent-setup, "Bring my agents", first half):
// when it is offered, what the pane says in each state, and why an install failed. Pure, so Node tests can read it.
// The command is this computer's (`host.environment_agent_setup`); nothing here comes from the environment but
// whether the agent's program was found there, which only looks.
//
// Seams for the second half, which is not built here: signing the agent in, bringing the person's setup, and
// differences. They follow `ready` in `setupEnded`, and their words extend `setupWords.does` and `setupWords.runs`.
import type { AgentSetupOffer, TargetId } from '../client.ts';

/** What an environment's core says of an agent, as far as an offer needs it. */
export type Found = { installed: boolean; supported: boolean; command_fails?: string | null } | undefined;

/** A set-up in a session's pane, keyed by the tab of the terminal its installer runs in. */
export interface SetupView {
  target: TargetId;
  /** The installer's terminal, and its tab. */
  id: string;
  project: string;
  offer: AgentSetupOffer;
  /** `installing` while the installer runs, `checking` while the agent is looked for again, `failed` with `reason`. */
  phase: 'installing' | 'checking' | 'failed';
  reason?: string;
  /** What the session was started with, kept for when the agent is there. */
  launch: SetupLaunch;
}

/** The session a set-up belongs to: where it was asked for, and what it starts with. */
export interface SetupLaunch { source?: TargetId; pick?: unknown; prompt?: string }

/** Whether a session whose agent is `found` on an environment is offered its set-up: this computer has an installer
 *  for it there (`offer`), and the agent's program is simply not there. An agent the environment does not run at
 *  all, or one the person starts with a command of their own that fails, is not helped by an install. */
export function offersSetup(found: Found, offer: AgentSetupOffer | null | undefined): offer is AgentSetupOffer {
  return !!offer && !!found && found.supported && !found.installed && !found.command_fails;
}

/** The words of the set-up's states, as the mockup has them (`viewBring`). The mockup's installing and failed
 *  states draw the terminal at the left; here it is above its strip, and the sentences say so. */
export const setupWords = {
  missing: (agent: string, env: string) => `${agent} is not on ${env} yet`,
  does: 'Setting it up installs it.',
  setUp: 'Set up',
  show: 'Show what will run',
  runs: 'The maker’s own installer. Runs as you. No administrator rights.',
  terminal: 'Do it in a terminal instead',
  terminalTitle: (env: string) => `Opens a shell on ${env}. Nothing is run for you.`,
  tab: (agent: string) => `Set up ${agent}`,
  installing: (agent: string, env: string) => `Installing ${agent} on ${env}`,
  installingMeans: 'The maker’s own installer, running as you. Its lines are above.',
  checking: (agent: string, env: string) => `Looking for ${agent} on ${env}`,
  stop: 'Stop',
  failed: (agent: string, env: string) => `${agent} was not installed on ${env}`,
  /** A reason that names the installer is said as it is; any other is what stopped it. */
  failedMeans: (reason: string) =>
    `${reason.startsWith('the installer') ? sentence(reason) : `The installer stopped: ${reason}.`} Its last lines are above. Align52 changed nothing else there.`,
  again: 'Try again',
  shell: (env: string) => `Open a shell on ${env}`,
};

const sentence = (clause: string) => clause.charAt(0).toUpperCase() + clause.slice(1) + '.';

/** A key of the strip under an installer's terminal. */
export type SetupKey = 'stop' | 'again' | 'shell';

/** What the strip under an installer's terminal says in each phase, and its keys: Stop while the installer runs,
 *  none while the agent is looked for again, and after a failure another try or a shell on the environment. */
export function setupStrip(setup: Pick<SetupView, 'phase' | 'reason' | 'offer'>, env: string): {
  title: string;
  means: string | null;
  failed: boolean;
  keys: readonly SetupKey[];
} {
  const name = setup.offer.name;
  if (setup.phase === 'installing') return { title: setupWords.installing(name, env), means: setupWords.installingMeans, failed: false, keys: ['stop'] };
  if (setup.phase === 'checking') return { title: setupWords.checking(name, env), means: null, failed: false, keys: [] };
  const reason = setup.reason ?? 'the installer ended before Align52 could read why';
  return { title: setupWords.failed(name, env), means: setupWords.failedMeans(reason), failed: true, keys: ['again', 'shell'] };
}

/** How an installer's terminal ended, as far as the reason needs it. */
export interface SetupEnd {
  /** `lost` when the terminal went with its environment's connection. */
  state: 'exited' | 'lost';
  /** Its exit code; null when a signal ended it. */
  exit: number | null;
  /** The installer's last lines, as the terminal shows them. */
  lines: readonly string[];
  /** What the agent's row says after an installer that ended well; left out while it did not. */
  found?: Found;
}

/** Whether the person ended the installer: with Stop, which hangs its terminal up, or with Ctrl+C in it. That is no
 *  failure, and the offer returns. The installer's shell answers a signal with 128 plus its number. */
export function setupStopped(end: Pick<SetupEnd, 'state' | 'exit'>): boolean {
  return end.state === 'exited' && (end.exit === null || end.exit === 129 || end.exit === 130 || end.exit === 143);
}

/** Why an install failed, as a clause that begins with “the”: what the installer's last lines say where Align52
 *  knows the words, else how it ended. None when it ended well and the agent is there. An installer that asked for
 *  administrator rights has failed whatever else it says: the stand-in for `sudo` told it so (`refusal`). */
export function setupReason(offer: Pick<AgentSetupOffer, 'name' | 'refusal'>, env: string, end: SetupEnd): string | null {
  const said = end.lines.join('\n');
  const ok = end.state === 'exited' && end.exit === 0 && !!end.found?.installed && end.found.supported && !end.found.command_fails;
  if (ok) return null;
  if (said.includes(offer.refusal)) return 'the installer asked for administrator rights, and Align52 runs it without them';
  if (end.state === 'lost') return `the connection to ${env} ended before the installer finished`;
  if (/no space left on device/i.test(said)) return `the disk on ${env} is full`;
  if (/\bcurl: (command )?not found|\bcurl: No such file/i.test(said)) return `the installer needs curl, which ${env} does not have`;
  if (/\bbash: (command )?not found|\bbash: No such file/i.test(said)) return `the installer needs bash, which ${env} does not have`;
  if (/could not resolve host|failed to connect|network is unreachable|connection timed out/i.test(said)) {
    return `the installer’s address could not be reached from ${env}`;
  }
  if (end.exit !== 0) return `the installer ended with ${end.exit === null ? 'a signal' : `exit code ${end.exit}`}`;
  if (!end.found?.installed) return `the installer ended without an error, but ${offer.name} is still not on ${env}`;
  return `the installer ended without an error, but ${offer.name} cannot start on ${env}`;
}

/** The one sentence a failed install says: the agent, the environment and the reason. */
export function failureSentence(agent: string, env: string, reason: string): string {
  return `${setupWords.failed(agent, env)}: ${reason}.`;
}
