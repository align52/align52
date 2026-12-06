// Samples from easy to nasty, written the way an agent would write them.
import type { Model, ModelEdge, ModelLane, ModelNode } from './model.ts';
export const SAMPLES: Record<string, string> = {
  'core-lifetime': `states "How long the Core runs."
  Not running -> Running : a window opens
  Running -> Waiting 60 s : nothing runs
  Waiting 60 s -> Running : something starts
  Waiting 60 s -> Not running : 60 s pass`,

  'core-architecture': `architecture "What talks to the Core."
  subject Core
  Workspace window -> Core : local
  Menu bar icon -> Core : local
  Core -> Agents' terminals : runs
  Core -> Plan files : reads, writes
  Core -> Device records : keeps`,

  'speech-flow': `flow "What happens when the person speaks."
  Hold key -> Listening -> Transcribing
  Transcribing -> Words go into the field : heard
  Transcribing -> Heard words stay : failed`,

  'package-states': `states "A work package from draft to done."
  Drafted -> Ready : the plan settles
  Ready -> Claimed : an agent takes it
  Claimed -> Building : work starts
  Building -> Waiting : asks the person
  Waiting -> Building : answered
  Building -> Checking : hands in
  Checking -> Building : a check fails
  Checking -> Done : every check holds
  Claimed -> Ready : given back
  Done -> Drafted : reopened
  Ready -> Dropped : left out
  Dropped -> Drafted : brought back`,

  'pairing-both-ways': `states "Pairing a device."
  Unpaired -> Paired : the person confirms the six-digit code on both screens
  Paired -> Unpaired : the device is removed in Settings or is not seen for 30 days`,

  'hub-seven': `architecture "What the Core starts and keeps."
  subject Core
  Core -> Claude Code : starts
  Core -> Codex : starts
  Core -> Plan files : writes
  Core -> Device records : keeps
  Core -> Speech : feeds
  Core -> Release feed : reads
  Core -> Menu bar icon : updates`,

  'flow-twelve': `flow "From a sketch to a checked result."
  Sketch
  Name the parts
  Draw states
  Agree the look
  Write packages
  Hand out
  Build
  Ask the person
  Check
  Join the work
  Review build
  Release`,

  'long-names': `architecture "Where a spoken sentence goes."
  subject The speech recogniser that runs on the person's own Mac
  The microphone of the person's Mac or the headset they plugged in -> The speech recogniser that runs on the person's own Mac : streams sound
  The speech recogniser that runs on the person's own Mac -> The text field of the agent's terminal that has the focus : types the words
  The speech recogniser that runs on the person's own Mac -> align52-speech-recogniser-model-cache-directory : loads its model from`,

  'single-node': `states "The Site has one state."
  Published`,

  'disconnected-pairs': `architecture "Two things that never talk."
  Site -> Release feed : reads
  Speech -> Microphone : listens to`,

  'two-groups': `architecture "What runs where."
  group "On the person's Mac": Workspace window, Menu bar icon, Core, Plan files
  group "In each agent's terminal": Claude Code, Codex, Project command
  Workspace window -> Core : asks
  Menu bar icon -> Core : asks
  Core -> Plan files : writes
  Claude Code -> Project command : runs
  Codex -> Project command : runs
  Project command -> Core : sends changes
  Core -> Claude Code : starts`,

  'loop-and-twins': `states "A terminal's attention."
  Quiet -> Working : output arrives
  Working -> Working : more output
  Working -> Waiting : asks a question
  Working -> Waiting : stops with a prompt
  Waiting -> Working : the person answers
  Waiting -> Quiet : the terminal closes`,

  'dense-five': `architecture "Everything talks to everything."
  Board -> Record : writes
  Board -> Challenges : opens
  Board -> Build : starts
  Record -> Challenges : feeds
  Record -> Build : informs
  Challenges -> Build : blocks
  Build -> Record : logs
  Challenges -> Board : shows
  Build -> Board : shows`,
};

const sample = (name: string): string => SAMPLES[name] ?? '';

/** Before and after pairs for stability: one node or one edge added. */
export const PAIRS: Record<string, [string, string]> = {
  'lifetime+state': [sample('core-lifetime'), sample('core-lifetime') + `\n  Running -> Updating : a new version arrives\n  Updating -> Running : restarted`],
  'architecture+component': [sample('core-architecture'), sample('core-architecture') + `\n  Speech -> Core : sends words`],
  'packages+edge': [sample('package-states'), sample('package-states') + `\n  Waiting -> Dropped : the person says no`],
};

/** “Two drawings”: who does what, written as its steps in order: [who takes it, the step, its sentence, together with
 *  the step before]; handovers' words by the two steps' names. Built the way the service gives it: lanes in the order
 *  each actor first takes a step, a line from each step to each step of the next column. */
export function lanesModel(title: string, steps: [string, string, string?, boolean?][], words: [string, string, string][] = []): Model {
  const actors: string[] = [];
  const kind = (who: string): ModelLane['actor'] => (who === 'You' ? 'person' : who === 'Align52' ? 'app' : AGENTS[who] ? 'agent' : 'service');
  let column = -1;
  const nodes: ModelNode[] = steps.map(([who, name, note, together], idx) => {
    if (!actors.includes(who)) actors.push(who);
    column = together && idx > 0 ? column : column + 1;
    return { id: 'step/' + idx, idx, name, lane: actors.indexOf(who), column, ...(note ? { note } : {}) };
  });
  const id = (name: string) => nodes.find((n) => n.name === name)!.id;
  const edges: ModelEdge[] = [];
  for (const a of nodes) for (const b of nodes) if (b.column === a.column! + 1) edges.push({ id: 'e' + edges.length, idx: edges.length, from: a.id, to: b.id, words: '', dashed: false });
  for (const [from, to, w] of words) edges.push({ id: 'e' + edges.length, idx: edges.length, from: id(from), to: id(to), words: w, dashed: false });
  const lanes = actors.map((name): ModelLane => ({ name, actor: kind(name), ...(AGENTS[name] ? { agent: AGENTS[name] } : {}) }));
  return { kind: 'lanes', title, nodes, edges, groups: [], lanes };
}
const AGENTS: Record<string, string> = { 'Claude Code': 'claude', Codex: 'codex', Antigravity: 'agy', OpenCode: 'opencode', Pi: 'pi' };

/** “Two drawings”: how a choice was made: its question and its options in order, [words, what it would mean, the
 *  ground of the one taken]. */
export function choiceModel(question: string, options: [string, string?, string?][], taken: 'rule' | 'assumption' = 'rule'): Model {
  const nodes: ModelNode[] = [{ id: 'choice', idx: 0, name: question, question: true }];
  options.forEach(([name, caption, ground], i) => nodes.push({ id: 'choice/' + i, idx: i + 1, name, ...(caption ? { caption } : {}), ...(ground ? { ground, taken } : {}) }));
  const edges = nodes.slice(1).map((n, i): ModelEdge => ({ id: 'e' + i, idx: i, from: 'choice', to: n.id, words: '', dashed: false }));
  return { kind: 'choice', title: question, nodes, edges, groups: [] };
}

export const LANES: Record<string, Model> = {
  'how-a-part-gets-built': lanesModel('How a part gets built', [
    ['You', 'States the aim', 'in the terminal'], ['Claude Code', 'Puts the plan', 'on the board'], ['Codex', 'Raises points', 'on the part'],
    ['You', 'Answers', 'in the terminal'], ['Codex', 'Builds it', 'a package'], ['Align52', 'Shows changes', 'on the part'],
  ], [['Raises points', 'Answers', '4 points']]),
  'together-and-words': lanesModel('A release', [
    ['You', 'Asks for a release'], ['Codex', 'Runs the checks'], ['Claude Code', 'Writes the notes', undefined, true],
    ['GitHub Actions on a self-hosted runner', 'Builds the installers', 'for both systems'], ['You', 'Reads the notes'], ['Align52', 'Publishes', undefined, true],
  ], [['Runs the checks', 'Builds the installers', 'all green'], ['Writes the notes', 'Builds the installers', 'notes ready'], ['Builds the installers', 'Reads the notes', 'two installers']]),
  'one-lane': lanesModel('Alone', [['Codex', 'Reads'], ['Codex', 'Writes'], ['Codex', 'Checks']], [['Reads', 'Writes', 'a plan']]),
  'wide': lanesModel('Fourteen steps', Array.from({ length: 14 }, (_, i): [string, string, string] => [['You', 'Claude Code', 'Codex', 'Align52'][i % 4]!, 'Step number ' + (i + 1) + ' of the long way', 'one sentence each'])),
};

export const CHOICES: Record<string, Model> = {
  'when-the-core-exits': choiceModel('When does the Core exit?', [
    ['When the last window closes', 'An agent\'s terminal would end with its window.'],
    ['At once, when nothing runs', 'A window opened a moment later starts it again.'],
    ['60 seconds after nothing is left running', undefined, 'Proven by core/src/serve.rs:20'],
    ['Never, it starts at login', 'A service would run while nothing needs it.'],
  ]),
  'said-long': choiceModel('Where does a worker build its package, so that the person can still use the main checkout while it runs?', [
    ['In its own worktree beside the main checkout, deleted when the package is joined', 'Each worktree keeps a build folder of several gigabytes until it is deleted.', 'You said “workers get their own folder and clean it after each round, the disk fills otherwise”'],
    ['In the main checkout', 'The person could not use the checkout while a worker builds.'],
  ]),
  'assumed': choiceModel('Which font do the drawings use?', [['The app\'s own face', undefined, 'An assumption: it binds no one'], ['A monospace face'], ['The system face']], 'assumption'),
};

/** The person dragged two nodes; the rest lays out around them (move from the laid-out place, by name). */
export const PINNED: Record<string, { text: string; pins: Record<string, [number, number]> }> = {
  'core-architecture': { text: sample('core-architecture'), pins: { 'Device records': [-70, 0], 'Menu bar icon': [0, 90] } },
  'package-states': { text: sample('package-states'), pins: { Dropped: [0, -80], Done: [60, 60] } },
};
