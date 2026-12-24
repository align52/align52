// The sidebar's width (sidebar.tsx SideEdge): what the person dragged it to, kept per window, and the width it is drawn at,
// which the window's own width may pull in. Pure: no page state, so node's test runner reads it as it is.

/** The width the sidebar has until the person drags its edge, and again after a double click on the edge (tokens.css
 *  --side-w). */
export const SIDE_DEFAULT = 224;
/** The smallest: the foot still shows its rings, closer, or the first of them and "+N", and Settings in its one row
 *  (sidebar-foot.ts footFit), and a session's two-line row keeps about twelve letters a line beside its mark and time. */
export const SIDE_MIN = 180;
/** The largest, at any window width: past it the sidebar only adds empty room to its rows. */
export const SIDE_MAX = 480;
/** The share of the window the sidebar may take at most, so the workspace keeps three fifths of it at every width the
 *  window allows (host/src/workspace.rs: 640 px and up; below 800 px the sidebar stands over the workspace instead). */
export const SIDE_SHARE = 0.4;
/** One press of an arrow key on the edge. */
export const SIDE_STEP = 16;

/** How much larger the app's words stand at Settings › Appearance › Text size (tokens.css --ts). */
export const textScale = (size: string | undefined) => size === 'large' ? 1.15 : size === 'small' ? 0.92 : 1;

/** The smallest width at a text size: larger words need a wider row to stay readable; smaller ones keep the same
 *  smallest, as the foot's keys do not shrink with them. */
export const sideMin = (scale = 1) => Math.round(SIDE_MIN * Math.max(1, scale));

/** The largest width the sidebar may have in a window this wide: never below the smallest. */
export const sideMax = (windowWidth: number, scale = 1) => Math.max(sideMin(scale), Math.min(SIDE_MAX, Math.floor(windowWidth * SIDE_SHARE)));

/** The width the sidebar is drawn at: the one the person chose (or the default) between the smallest and the largest this
 *  window allows. A window made narrower pulls the sidebar in; made wider again, it goes back to the chosen width, which
 *  stays as it was kept. */
export const sideWidth = (chosen: number | undefined, windowWidth: number, scale = 1) =>
  Math.round(Math.min(sideMax(windowWidth, scale), Math.max(sideMin(scale), chosen !== undefined && Number.isFinite(chosen) ? chosen : SIDE_DEFAULT)));

/** A kept width as it was written, or undefined where nothing usable was kept. */
export function readWidth(raw: string | null | undefined): number | undefined {
  if (raw === null || raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

/** Where a window keeps its sidebar's width: one place for the main window and one for each project's own window, as the
 *  host keeps each of their frames (host/src/workspace.rs remember). */
export const widthKey = (only: string | null | undefined) => only ? 'align52.sideWidth.' + only : 'align52.sideWidth';

/** The width a key on the focused edge asks for: an arrow a step narrower or wider, Home the smallest, End the largest;
 *  undefined for any other key. */
export function keyWidth(key: string, now: number, windowWidth: number, scale = 1): number | undefined {
  const min = sideMin(scale), max = sideMax(windowWidth, scale);
  if (key === 'ArrowLeft') return Math.max(min, now - SIDE_STEP);
  if (key === 'ArrowRight') return Math.min(max, now + SIDE_STEP);
  if (key === 'Home') return min;
  if (key === 'End') return max;
  return undefined;
}
