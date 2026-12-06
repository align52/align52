import { useState } from 'preact/hooks';
import type { ScratchPad } from '../workspace/drawing-types.ts';
import { PadStore } from '../workspace/pad-store.ts';
import { ScratchCanvas } from '../workspace/scratch-canvas.tsx';
import '../workspace/picture.css';
import { resolvePalette, swatchesOf } from '../pages/person/sketch.ts';

/** The same pad, tools and gesture history used for drawing in the workspace. */
export function DrawingSurface({project, pad, update, locked = false, firstStroke}: {
  firstStroke?: PointerEvent;
  project: string; pad: ScratchPad; update: (patch: Partial<ScratchPad>) => void; locked?: boolean;
}) {
  const [history] = useState(() => new PadStore());
  const [ink, setInk] = useState(0);
  const palette = resolvePalette(pad.colors);
  const addColour = (hex: string) => {
    const index = palette.indexOf(hex);
    if (index < 0) update({ colors: [...pad.colors, hex] });
    setInk(index < 0 ? palette.length : index);
  };
  return <div class="kit-drawing"><ScratchCanvas pad={pad} firstStroke={firstStroke} store={history} palette={palette} swatches={swatchesOf(palette)}
    color={ink} setColor={setInk} addColour={addColour} locked={locked} update={update} /></div>;
}
