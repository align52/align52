// Older agents, and their update where they run: which machine carries a newer version, the maker's own command, and
// what the New tab and Settings › Environments say in each state. Pure, so Node tests can read it; the parts that call a
// machine are in agent-update.tsx.
//
// "Older" is a comparison of the same agent on the person's own connected machines. No maker is asked. The update itself
// runs on the machine, by the service there (core/src/agents/update.rs): it is given the agent's name alone.
import type { AgentHealth, UpdateRun } from '../../../core/proto/protocol.ts';

/** The makers' own update commands, as core/src/agents/update.rs runs them (agent-updates.test.ts holds the two
 *  together). What a terminal is given to run comes from here, never from the machine it runs on. */
const COMMANDS: Readonly<Record<string, string>> = {
  claude: 'claude update',
  codex: 'codex update',
  agy: 'agy update',
  opencode: 'opencode upgrade',
};
/** None for an agent without one, and for a name that is no agent of the table. */
export const updateCommand = (agent: string): string | undefined => Object.hasOwn(COMMANDS, agent) ? COMMANDS[agent] : undefined;

type Version = { numbers: string[]; before: string[] };
function read(text: string): Version | undefined {
  const found = /(?:^|\s)v?([0-9]+(?:\.[0-9]+)+)(?:-([0-9A-Za-z.-]+))?(?:\+\S*)?(?=\s|$)/.exec(text);
  if (!found) return undefined;
  return { numbers: found[1]!.split('.').map(bare), before: (found[2] ?? '').split('.').filter(Boolean) };
}
const bare = (digits: string) => digits.replace(/^0+/, '');
const sign = (a: number | string, b: number | string) => a < b ? -1 : a > b ? 1 : 0;
/** Two numbers written with no zero in front, however long. */
const byNumber = (a: string, b: string) => sign(a.length, b.length) || sign(a, b);
function byWord(a: string, b: string) {
  const [an, bn] = [/^\d+$/.test(a), /^\d+$/.test(b)];
  return an && bn ? byNumber(bare(a), bare(b)) : an ? -1 : bn ? 1 : sign(a, b);
}

/** How version `a` stands to `b`: -1 older, 0 the same, 1 newer; none where either cannot be read, which says nothing of
 *  the two. */
export function compareVersions(a: string, b: string): -1 | 0 | 1 | undefined {
  const x = read(a), y = read(b);
  if (!x || !y) return undefined;
  for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i++) {
    const order = byNumber(x.numbers[i] ?? '', y.numbers[i] ?? '');
    if (order) return order;
  }
  // One before a release is older than the release.
  if (!x.before.length || !y.before.length) return sign(y.before.length ? 1 : 0, x.before.length ? 1 : 0);
  for (let i = 0; i < Math.min(x.before.length, y.before.length); i++) {
    const order = byWord(x.before[i]!, y.before[i]!);
    if (order) return order;
  }
  return sign(x.before.length, y.before.length);
}

/** A machine that carries the agent, as a sentence names it. */
export interface Carrier { name: string; version: string | null; sandbox?: boolean }

/** The one of `others` that carries the newest version, where that is newer than `version`; of two alike the first. */
export function newerOn(version: string | null | undefined, others: readonly Carrier[]): (Carrier & { version: string }) | undefined {
  if (!version) return undefined;
  let newest: (Carrier & { version: string }) | undefined;
  for (const other of others) {
    if (other.version && compareVersions(newest?.version ?? version, other.version) === -1) newest = { ...other, version: other.version };
  }
  return newest;
}

const on = (c: Carrier) => c.sandbox ? 'in a sandbox' : 'on ' + c.name;
/** The line a command left, as the end of a sentence. */
const because = (why: string | null | undefined) => why ? ': ' + why : '';

export const updateWords = {
  older: 'Older version',
  updating: 'Updating',
  key: (agent: string, machine: string) => `Update ${agent} on ${machine}`,
  rowKey: (agent: string) => `Update ${agent}`,
  olderThan: (c: Carrier) => `Older than ${on(c)}`,
  /** Both versions, for the hand that rests on the warning. */
  versions: (machine: string, version: string, c: Carrier) => `${version}, ${on(c)} ${c.version}`,
  running: (agent: string, machine: string) => `Updating ${agent} on ${machine}`,
  keeps: (version: string, sessions: number) => sessions === 1 ? `The running session keeps ${version}` : `${sessions} running sessions keep ${version}`,
  held: (agent: string, sessions: number) => sessions === 1 ? `End the running ${agent} session first` : `End the ${sessions} running ${agent} sessions first`,
  failed: (agent: string, machine: string, why?: string | null) => `${agent} was not updated on ${machine}${because(why)}`,
  asks: (command: string, why?: string | null) => `${command} needs an answer${because(why)}`,
  unchanged: (agent: string, machine: string, version: string | null, why?: string | null) => `${agent} is still ${version ?? 'the same version'} on ${machine}${because(why)}`,
  notUpdated: 'Not updated',
  needsAnswer: 'Needs an answer',
  none: 'No newer version',
  again: 'Try the update again',
  terminal: (command: string) => `Run ${command} in a terminal`,
};

/** What is known of an agent on one machine, as far as its update needs it. */
export interface UpdateFound {
  agent: Pick<AgentHealth, 'id' | 'name' | 'version' | 'update'>;
  machine: string;
  others: readonly Carrier[];
  /** Its sessions that run there. */
  sessions: number;
  /** The key was pressed and the machine has not said yet that the command runs. */
  pressed?: boolean;
  /** Why the machine did not take the press. */
  refused?: string;
}

export interface UpdateView {
  /** `older` offers the key; the last three are what became of an update. */
  state: 'current' | 'older' | 'running' | 'asks' | 'failed' | 'unchanged';
  /** The machine that carries a newer version. */
  newer?: Carrier & { version: string };
  /** The maker's command, where Align52 can run it there. */
  command?: string;
  /** Why the key cannot be pressed now. */
  held?: string;
  /** What stands beside the key for a hand or the keyboard on it. */
  fact?: string;
  /** What is said while it runs and of how it ended. */
  line?: string;
  /** Why it did not come about, by itself: in a list the row names the agent and the machine already. */
  why?: string;
}

export function updateView({ agent, machine, others, sessions, pressed, refused }: UpdateFound): UpdateView {
  const { name, version } = agent;
  const newer = newerOn(version, others);
  const command = agent.update ? updateCommand(agent.id) : undefined;
  const base = { newer, command };
  if (!command) return { ...base, state: newer ? 'older' : 'current', fact: newer && updateWords.versions(machine, version!, newer) };
  const run: UpdateRun | undefined = agent.update!.run;
  if (pressed || run?.state === 'running') return { ...base, state: 'running', line: updateWords.running(name, machine) };
  const held = sessions && !agent.update!.keeps_sessions ? updateWords.held(name, sessions) : undefined;
  const fact = held ?? (sessions && version ? updateWords.keeps(version, sessions) : newer && updateWords.versions(machine, version!, newer));
  const rest = { ...base, held, fact, why: refused ?? run?.why ?? undefined };
  if (refused) return { ...rest, state: 'failed', line: updateWords.failed(name, machine, refused) };
  if (run?.state === 'asks') return { ...rest, state: 'asks', line: updateWords.asks(command, run.why) };
  if (run?.state === 'failed') return { ...rest, state: 'failed', line: updateWords.failed(name, machine, run.why) };
  if (run?.state === 'unchanged') return { ...rest, state: 'unchanged', line: updateWords.unchanged(name, machine, version, run.why) };
  return { ...rest, state: newer ? 'older' : 'current' };
}

/** Whether the composer has anything to say of it. An update asked for in Settings of an agent that is not older says how it
 *  ended there. */
export const updateSpeaks = (view: UpdateView, version: string | null | undefined) =>
  view.state === 'running' || !!view.newer || !version && view.state !== 'current';

/** What the agent carries in a list of agents. */
export const updateMark = (state: UpdateView['state'], newer: unknown) =>
  state === 'running' ? updateWords.updating : newer ? updateWords.older : undefined;
