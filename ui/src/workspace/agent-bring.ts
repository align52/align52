// Bring my setup (agent-setup notes §3): reads the plan from this computer's core, part by part, has the environment's
// core apply each part, and says what was brought in the mockup's words (design/agent-setup, viewBring, `ready`).
// No pane here: the pane that shows it calls `bringSetup` with the two cores it reaches.
import type { Brought, Plan } from '../../../core/proto/protocol.ts';
import type { Client } from '../client.ts';

/** A core that answers calls: `pageClient(LOCAL_TARGET)` for this computer, `pageClient(environment)` for the other. */
export type SetupCaller = Pick<Client, 'call'>;

/** What the pane shows once the setup is there. */
export type BringView = {
  /** "Claude Code is ready on build-box, set up as on this computer". */
  title: string;
  /** Behind "What was brought": a kind and how many, only for kinds there are, in the mockup's order. */
  rows: [kind: string, count: string][];
  /** The quiet line under the rows. */
  stayed: string;
  /** What was there already and is kept as the person has it, or `undefined` when nothing was. */
  kept?: string;
  /** "One MCP server needs its key on build-box.", or `undefined`. */
  key?: string;
  /** What Claude Code could not do there, each a sentence. */
  failed: string[];
  /** What was not brought, each a sentence that says why. */
  left: string[];
};

export const STAYED = 'Sign-ins and detected keys stayed on this computer; key detection is best effort.';
export const SHARED = 'Other people use this environment, so Align52 brings no setup to it.';

/**
 * Brings the Claude Code setup of this computer to `environment`: reads each part of the plan from `here` (this
 * computer's core) and has `there` (the environment's core) apply it. `shared` is the environment's switch on this
 * computer; when it is on, nothing is read or sent. `progress` is told after each part. A refusal or a lost
 * connection rejects with the core's sentence.
 */
export async function bringSetup(here: SetupCaller, there: SetupCaller, environment: string, shared: boolean,
  progress?: (done: number, parts: number) => void): Promise<BringView> {
  if (shared) throw new Error(SHARED);
  const all = emptyBrought();
  let parts = 1;
  for (let part = 0; part < parts; part++) {
    const page = await here.call('setup.plan', { part });
    // The count comes from the first part; a later part that says otherwise does not stretch the loop.
    if (part === 0) parts = Math.max(1, Math.min(page.parts, 1000));
    merge(all, await there.call('setup.bring', { plan: page.plan, shared }));
    progress?.(part + 1, parts);
  }
  return bringView(all, environment);
}

/** What the pane shows for what applying the plan brought. */
export function bringView(brought: Brought, environment: string): BringView {
  const n = brought.needs_key.length;
  return {
    title: `Claude Code is ready on ${environment}, set up as on this computer`,
    rows: rows(brought),
    stayed: STAYED,
    kept: brought.kept.length ? `Kept as you have it on ${environment}: ${brought.kept.join(', ')}.` : undefined,
    key: n === 0 ? undefined : n === 1 ? `One MCP server needs its key on ${environment}.`
      : `${n} MCP servers need their keys on ${environment}.`,
    failed: brought.failed,
    left: brought.left,
  };
}

function rows(brought: Brought): [string, string][] {
  const under = (folder: string) => brought.files.filter(path => path.startsWith(`${folder}/`));
  const skills = new Set(under('skills').map(path => path.split('/')[1]));
  const instructions = brought.files.filter(path => path === 'CLAUDE.md').length;
  const all: [string, number, string][] = [
    ['Instructions', instructions, `${instructions} file${instructions === 1 ? '' : 's'}`],
    ['Skills', skills.size, String(skills.size)],
    ['Subagents', under('agents').length, String(under('agents').length)],
    ['Commands', under('commands').length, String(under('commands').length)],
    ['Plugins', brought.plugins.length, String(brought.plugins.length)],
    ['MCP servers', brought.servers.length, String(brought.servers.length)],
  ];
  return all.filter(([, count]) => count > 0).map(([kind, , said]) => [kind, said]);
}

// ——— The offer at the foot of the pane (design/agent-setup, viewBring; NOTES §3 and "What Align52 keeps to" 6 to 10) ———

/** Where a session has just had Claude Code installed and started, as far as the offer needs it. */
export type BringPlace = {
  agent: string;
  /** The environment's last hop: only a WSL distribution or an SSH machine is offered a setup. */
  hop: string | undefined;
  sandbox: boolean;
  /** Both cores answer: this computer's, which reads the plan, and the environment's, which applies it. */
  live: boolean;
};

/** The words of the strip, as the mockup has them where it has them. */
export const bringWords = {
  offer: (env: string) => `Bring your Claude Code setup to ${env}`,
  runs: (env: string) => `Permissions, plugins and server commands will run on ${env}.`,
  copied: 'Sign-ins stay on this computer; key detection is best effort.',
  bring: 'Bring my setup',
  bringHint: (env: string) => `Copies these into Claude Code’s own folder on ${env}, where permissions, plugins and server commands will run. Sign-ins stay on this computer; key detection is best effort.`,
  close: 'Not now. Nothing is brought.',
  closeFailed: 'Close. Nothing more is brought.',
  bringing: (env: string) => `Bringing your setup to ${env}`,
  progress: (done: number, parts: number) => `${done} of ${parts} ${parts === 1 ? 'part' : 'parts'} brought`,
  failed: (env: string) => `Your setup was not brought to ${env}`,
  partly: (env: string) => `Part of your setup was not brought to ${env}`,
  again: 'Try again',
};

/** What the offer's line says the plan holds, in the inventory's own counts, or `null` when there is nothing to bring:
 *  then nothing is offered. Every kind the plan writes is named, so the key does no more than its line says. */
export function planHolds(parts: readonly Plan[]): string | null {
  const files = parts.flatMap(part => part.files.map(file => file.path));
  const steps = parts.flatMap(part => part.steps);
  const settings = new Set(parts.flatMap(part => Object.keys(part.settings)));
  const under = (folder: string) => files.filter(path => path.startsWith(`${folder}/`));
  const count = (n: number, one: string, many = `${one}s`) => n ? `${n} ${n === 1 ? one : many}` : '';
  const said = [
    files.includes('CLAUDE.md') ? 'instructions' : '',
    count(new Set(under('skills').map(path => path.split('/')[1])).size, 'skill'),
    count(under('agents').length, 'subagent'),
    count(under('commands').length, 'command'),
    count(steps.filter(step => step.kind === 'plugin').length, 'plugin'),
    count(steps.filter(step => step.kind === 'server').length, 'MCP server'),
    files.includes('keybindings.json') ? 'keybindings' : '',
    count(settings.size, 'setting'),
  ].filter(Boolean).join(', ');
  const left = leftLine(parts.flatMap(part => part.left));
  return said ? `${said.charAt(0).toUpperCase()}${said.slice(1)}.${left ? ` ${left}` : ''}` : null;
}

const KEY_LEFT = / holds a (private )?key, so it is not brought\.$/;
const LINK_LEFT = ' is a link that leads outside Claude Code’s folder, so it is not brought.';

/** What was left out of a bring (the core's sentences, each with its why), in one line: by name when there are one or
 *  two, by kind and count when more; nothing when nothing was left out. */
export function leftLine(left: readonly string[]): string | undefined {
  if (!left.length) return undefined;
  if (left.length <= 2) return left.join(' ');
  const keys = left.filter(line => KEY_LEFT.test(line)).length;
  const links = left.filter(line => line.endsWith(LINK_LEFT)).length;
  const rest = left.length - keys - links;
  const said = [
    keys ? `${keys} ${keys === 1 ? 'file that holds' : 'files that hold'} a key` : '',
    links ? `${links} ${links === 1 ? 'link that leads' : 'links that lead'} outside Claude Code’s folder` : '',
    rest ? `${rest} ${rest === 1 ? 'other thing' : 'other things'}` : '',
  ].filter(Boolean);
  return `Left out: ${said.join(', ')}.`;
}

/** Whether the strip offers to bring the setup: only Claude Code, the one agent whose setup Align52 brings, only on a
 *  WSL distribution or an SSH machine (never this computer, never a sandbox), only while both cores answer, and only
 *  when this computer has something to bring (`holds`, from `planHolds`). */
export function offersBring(place: BringPlace, holds: string | null): holds is string {
  return bringsTo(place) && !!holds;
}

/** The part of `offersBring` that needs no plan: asked first, so that a place that is never offered reads nothing. */
export function bringsTo(place: BringPlace): boolean {
  return place.agent === 'claude' && !place.sandbox && (place.hop === 'wsl' || place.hop === 'ssh') && place.live;
}

/** The strip's state: the offer until it is answered or closed; while bringing, the parts done of the parts; then what
 *  was brought, which leaves by itself; or what failed, with another try. */
export type BringStep =
  | { phase: 'offer'; holds: string }
  | { phase: 'bringing'; done: number; parts: number }
  | { phase: 'done'; view: BringView }
  | { phase: 'failed'; reason: string; partly?: boolean };

export type BringKey = 'bring' | 'close' | 'again';

/** What the strip says in each state and its keys: one next step per state, on one row. Only the done state only tells,
 *  so only it `leaves` by itself. */
export function bringStrip(step: BringStep, env: string): {
  title: string;
  lines: string[];
  rows?: [kind: string, count: string][];
  failed: boolean;
  leaves: boolean;
  keys: readonly BringKey[];
  /** What closing means, as the close key's hint. */
  closeHint?: string;
} {
  switch (step.phase) {
    case 'offer':
      return {
        title: bringWords.offer(env),
        lines: [step.holds, `${bringWords.runs(env)} ${bringWords.copied}`],
        failed: false,
        leaves: false,
        keys: ['bring', 'close'],
        closeHint: bringWords.close,
      };
    case 'bringing':
      return { title: bringWords.bringing(env), lines: [bringWords.progress(step.done, step.parts)], failed: false, leaves: false, keys: [] };
    case 'done': {
      const { view } = step;
      const lines = [view.stayed, view.kept, view.key, leftLine(view.left)].filter((line): line is string => !!line);
      return { title: view.title, lines, rows: view.rows, failed: false, leaves: true, keys: [] };
    }
    case 'failed':
      return { title: (step.partly ? bringWords.partly : bringWords.failed)(env), lines: [step.reason], failed: true, leaves: false, keys: ['again', 'close'], closeHint: bringWords.closeFailed };
  }
}

/** What a finished bring leads to: done, or failed when Claude Code could not do part of it there, with the first
 *  thing it could not do and how many more. */
export function bringEnded(view: BringView): BringStep {
  if (!view.failed.length) return { phase: 'done', view };
  const more = view.failed.length - 1;
  const first = view.failed[0]!;
  return { phase: 'failed', partly: true, reason: more ? `${first} ${more === 1 ? 'One more step' : `${more} more steps`} did not work either.` : first };
}

function emptyBrought(): Brought {
  return { files: [], plugins: [], servers: [], written: [], kept: [], needs_key: [], failed: [], left: [] };
}

function merge(into: Brought, more: Brought) {
  for (const key of Object.keys(into) as (keyof Brought)[]) {
    for (const item of more[key] ?? []) if (!into[key].includes(item)) into[key].push(item);
  }
}
