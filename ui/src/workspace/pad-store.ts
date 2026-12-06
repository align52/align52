// “The picture panel”: a tab can go away while a stroke is being written.
// Keep one write in flight per project and send later edits against its reply.
import type { ScratchPad } from './drawing-types.ts';
import { uuid7 } from '../client.ts';

export const blankPad = (caption = '', version = 0): ScratchPad => ({
  drawing: uuid7(),
  version,
  part: '',
  caption,
  shapes: [],
  names: [],
  colors: [],
  strokes: [],
  labels: [],
});
/** All three drawing surfaces discard the oldest inverse when their history is full. */
export function keepStep<T>(steps: T[], step: T) {
  steps.push(step);
  if (steps.length > 200) steps.shift();
}
type Recovery = { draft: ScratchPad; writing?: string };
export type PadSnapshot = Pick<ScratchPad, 'strokes' | 'labels' | 'shapes'>;
export class PadStore {
  private history = {drawing:'', past:[] as PadSnapshot[], future:[] as PadSnapshot[]};
  stepsFor(drawing: string) {
    if (drawing !== this.history.drawing) this.history = {drawing, past:[], future:[]};
    return this.history;
  }
}
