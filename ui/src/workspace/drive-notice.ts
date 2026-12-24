// A new project on a WSL environment whose folder is on a Windows drive (design/agent-setup/NOTES.md, "Where a design
// like this breaks", point 3, and item 5 of its list). An agent works slowly on files under /mnt/<letter>, so the
// project's pane says so once, with the Linux folder that is faster and a key that copies the command to copy the
// folder there. It never stops the work the person chose: nothing moves unless they run the command themselves.
//
// It is said for every way a project comes about (the folder picker, a folder typed into it, `align52 open` in a
// terminal there, a session started on the environment), because it is taken from the project as the window sees it,
// not from the way it was opened. It is said once for each new project, leaves by itself like any line that only tells
// (strips.ts), and is not said again for that project. A project counts as new while its id, a UUID v7 minted when
// the project was made, is less than `NEW_MS` old: opening an older project's folder again says nothing.
import { Strips } from './strips.ts';

/** How long after it was made a project still counts as new. */
export const NEW_MS = 10 * 60_000;

/** The Windows drive a folder of a WSL distribution is on, as the capital letter: `/mnt/<small letter>` and below,
 *  after `.` and `..` are taken out. Any other folder has none (host/src/targets/discovery.rs `windows_drive`). */
export function windowsDrive(path: string): string | undefined {
  return driveParts(path)?.drive;
}

function driveParts(path: string): { drive: string; leaf?: string } | undefined {
  if (!path.startsWith('/')) return undefined;
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  // WSL mounts each drive under its small letter; `/mnt/C` is a folder of the distribution's own.
  if (parts[0] !== 'mnt' || !/^[a-z]$/.test(parts[1] ?? '')) return undefined;
  return { drive: parts[1]!.toUpperCase(), leaf: parts.length > 2 ? parts[parts.length - 1] : undefined };
}

/** The time a UUID v7 was minted, in milliseconds; none for anything else. */
export function mintedAt(id: string): number | undefined {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return undefined;
  return parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
}

const quoted = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** The notice as the pane's foot draws it. */
export type DriveNotice = {
  title: string;
  sub: string;
  /** What Copy command copies: the folder copied to the Linux folder named, for the person to run. None for the top of
   *  a drive, which is no project to copy whole. */
  command?: string;
  /** What the key says it copies, beside it. */
  hint?: string;
};

/** The words for the project `name` in `folder` on `environment`; none when the folder is not on a Windows drive. */
export function driveNotice(name: string, folder: string, environment: string): DriveNotice | undefined {
  const parts = driveParts(folder);
  if (!parts) return undefined;
  const title = `${name} is on the Windows drive ${parts.drive}:, where an agent works slowly`;
  if (!parts.leaf) return { title, sub: `A folder in the Linux files of ${environment}, under ~, is faster.` };
  const command = `cp -a -- ${quoted(folder.replace(/\/+$/, ''))} ~/${quoted(parts.leaf)}`;
  return {
    title,
    sub: `A Linux folder such as ~/${parts.leaf} is faster. Copy command gives the command that copies it there.`,
    command,
    hint: `Copies “${command}” for you to run in a terminal on ${environment}. Nothing moves until you run it, and the folder on ${parts.drive}: stays as it is.`,
  };
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;
const KEY = 'align52.driveTold';
/** How many projects told about are kept; older ones are forgotten, and are long past new by then. */
const KEEP = 200;

/** The projects already told about, kept on this computer, so that a project is told about once across windows and
 *  restarts. */
export class DriveTold {
  private readonly store: Store | undefined;
  private readonly now: () => number;
  constructor(store: Store | undefined, now: () => number = Date.now) {
    this.store = store;
    this.now = now;
  }

  private told(): string[] {
    try {
      const list = JSON.parse(this.store?.getItem(KEY) ?? '[]') as unknown;
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Whether the project is due its notice now; if it is, it is marked told, so that it is due only once. `wsl` is
   *  this computer's own knowledge of the environment (its saved hops), never what the environment says. */
  due(target: string, project: { id: string; folder: string; kind: string }, wsl: boolean): boolean {
    if (!wsl || project.kind !== 'folder' || !windowsDrive(project.folder)) return false;
    const made = mintedAt(project.id);
    if (made === undefined || Math.abs(this.now() - made) > NEW_MS) return false;
    const key = `${target}/${project.id}`;
    const told = this.told();
    if (told.includes(key)) return false;
    try {
      this.store?.setItem(KEY, JSON.stringify([...told, key].slice(-KEEP)));
    } catch {
      // A store that cannot keep it says it again in another window at worst.
    }
    return true;
  }
}

/** The notices shown, one for each project in front, keyed `target/project`. */
export const driveStrips = new Strips<DriveNotice>();
