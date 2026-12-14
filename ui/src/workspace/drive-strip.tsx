// The Windows-drive notice at the foot of a new project's pane (drive-notice.ts): it only tells, with one key that
// copies a command, and leaves by itself after about six seconds or when the person types.
import { Key as ActionKey } from '../kit/key.tsx';
import { fail, records, redraw } from '../page.ts';
import { envStore } from './environments.ts';
import { DriveTold, driveNotice, driveStrips } from './drive-notice.ts';
import { FootStrip } from './strip.tsx';

const told = new DriveTold(typeof localStorage === 'undefined' ? undefined : localStorage);
driveStrips.onchange = () => redraw();
let wired = false;

const keyOf = (project: string) => `${records.activeTarget}/${project}`;

/** Says the notice in `project`'s pane if the project is new, on a WSL environment and on a Windows drive. Whether the
 *  environment is WSL is this computer's own record of it. */
export function considerDrive(project: string) {
  const p = records.projects.get(project);
  const env = envStore.environmentById(records.activeTarget);
  if (!p || !env) return;
  const wsl = env.hops[env.hops.length - 1]?.kind === 'wsl';
  if (!told.due(records.activeTarget, p, wsl)) return;
  const notice = driveNotice(p.name, p.folder, env.name);
  if (!notice) return;
  if (!wired) {
    wired = true;
    // The person typed: the notice, which only tells, leaves (terminal.ts).
    addEventListener('align52-typed', () => driveStrips.dropWhere(() => true));
  }
  driveStrips.tell(keyOf(project), notice);
}

/** The notice due at the foot of `project`'s selected pane, as one of the pane's foot lines (strips.ts `footLine`). */
export function driveFootLine(project: string): { key: string; waits: boolean } | undefined {
  const shown = driveStrips.shown(keyOf(project));
  return shown && { key: `drive:${keyOf(project)}`, waits: false };
}

export function DriveStripAt({ project }: { project: string }) {
  const shown = driveStrips.shown(keyOf(project));
  if (!shown) return null;
  const s = shown.value;
  const keys = s.command && (
    <ActionKey type="button" title={s.hint} onClick={() => void navigator.clipboard.writeText(s.command!).catch(fail)}>Copy command</ActionKey>
  );
  return <FootStrip tone="done" title={s.title} sub={s.sub} keys={keys} />;
}
