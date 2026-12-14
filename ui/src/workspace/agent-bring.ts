// Bring my setup (agent-setup notes §3): reads the plan from this computer's core, part by part, has the environment's
// core apply each part, and says what was brought in the mockup's words (design/agent-setup, viewBring, `ready`).
// No pane here: the pane that shows it calls `bringSetup` with the two cores it reaches.
import type { Brought } from '../../../core/proto/protocol.ts';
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

export const STAYED = 'Keys and sign-ins stayed on this computer.';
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

function emptyBrought(): Brought {
  return { files: [], plugins: [], servers: [], written: [], kept: [], needs_key: [], failed: [], left: [] };
}

function merge(into: Brought, more: Brought) {
  for (const key of Object.keys(into) as (keyof Brought)[]) {
    for (const item of more[key] ?? []) if (!into[key].includes(item)) into[key].push(item);
  }
}
