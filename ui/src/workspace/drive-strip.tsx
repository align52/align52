// The Windows-drive notice on a new project's tab (drive-notice.ts): it only tells, with one key in its detail that
// copies a command, and leaves by itself after about six seconds or when the person types.
import type { PlaceRef } from './places.ts';
import { records, redraw } from '../page.ts';
import { envStore } from './environments.ts';
import { DriveTold, driveNotice, driveStrips } from './drive-notice.ts';

const told = new DriveTold(typeof localStorage === 'undefined' ? undefined : localStorage);
driveStrips.onchange = () => redraw();
let wired = false;

export const driveKeyOf = (place: PlaceRef) => `${place.target}/${place.project_id}`;

/** Says the notice on `project`'s tab if the project is new, on a WSL environment and on a Windows drive. Whether the
 *  environment is WSL is this computer's own record of it. */
export function considerDrive(place: PlaceRef) {
  const p = records.getRecord('projects', place.target, place.project_id);
  const env = envStore.environmentById(place.target);
  if (!p || !env) return;
  const wsl = env.hops[env.hops.length - 1]?.kind === 'wsl';
  if (!told.due(place.target, p, wsl)) return;
  const notice = driveNotice(p.name, p.folder, env.name);
  if (!notice) return;
  if (!wired) {
    wired = true;
    // The person typed: the notice, which only tells, leaves (terminal.ts).
    addEventListener('align52-typed', () => driveStrips.dropWhere(() => true));
  }
  driveStrips.tell(driveKeyOf(place), notice);
}

/** The Windows-drive notice currently due for `project`, if one shows. */
export function driveNoticeAt(place: PlaceRef) {
  const key = driveKeyOf(place);
  const shown = driveStrips.shown(key);
  return shown ? { key, notice: shown.value } : undefined;
}
