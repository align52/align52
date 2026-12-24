// The state of a page, carried by form: truth is a solid square, a draft the same square as a weave, and the idea bin
// the square come apart. The sign is the raster of dither.ts in small, so the sign and the surface say the same thing.
// The tone follows the form (bright, quiet, faint) and never stands alone.

export type PageState = 'draft' | 'truth' | 'bin';
export const STATE_WORDS: Record<PageState, string> = { draft: 'Draft', truth: 'Truth', bin: 'Idea bin' };

/** The sign's sixteen cells, four by four: which stand in each state. */
export const SIGN_CELLS: Record<PageState, readonly string[]> = {
  truth: ['XXXX', 'XXXX', 'XXXX', 'XXXX'],
  draft: ['X.X.', '.X.X', 'X.X.', '.X.X'],
  bin: ['XX..', 'X.X.', '...X', '.X..'],
};
const UNIT = 3;
const signPath = (state: PageState) => {
  if (state === 'truth') return `M0 0h${UNIT * 4}v${UNIT * 4}h${-UNIT * 4}z`;
  return SIGN_CELLS[state].map((row, y) => [...row].map((c, x) => (c === 'X' ? `M${x * UNIT} ${y * UNIT}h${UNIT}v${UNIT}h${-UNIT}z` : '')).join('')).join('');
};

/** The sign alone, or with its word beside it (`word`). Alone, it carries the word as its name. */
export function StateSign({ state, word = false, label }: { state: PageState; word?: boolean; label?: string }) {
  const text = label ?? STATE_WORDS[state];
  return (
    <span class="kit-state" data-state={state} role={word ? undefined : 'img'} aria-label={word ? undefined : text} title={word ? undefined : text}>
      <svg viewBox="0 0 12 12" aria-hidden="true" shape-rendering="crispEdges">{state === 'truth' ? <rect x=".5" y=".5" width="11" height="11" rx="2" shape-rendering="geometricPrecision"/> : <path d={signPath(state)} />}</svg>
      {word && <span>{text}</span>}
    </span>
  );
}

/** The quiet sign for “the files this page describes have changed”: not equal, in the colour the plan already uses
 *  for a picture whose source differs. */
export function ChangedSign({ count }: { count?: number } = {}) {
  return (
    <span class="kit-changed" role="img" aria-label="Described files have changed" title="Described files have changed">
      <svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 4.25h8M2 7.75h8M8.25 1.75l-4.5 8.5" /></svg>
      {count || undefined}
    </span>
  );
}
