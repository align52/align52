// A limit's meter (meter.css): the one piece Statistics' Limits panel, the sidebar's foot and the update notice draw,
// so they stay in step. The share used on this device clean, the share used elsewhere dithered, over a dotted track;
// the edge blinks only where Statistics asks for it. It starts no motion of its own.
import './meter.css';

/** An agent's own colour (meter.css --data-*), the colour of its bars wherever they stand. */
export const ink = (agent: string) => `var(--data-${agent}, var(--fg))`;

/** A meter for a share used, 0 to 100: `here` on this device, `elsewhere` beside it where the service tells them apart,
 *  and the edge while a session of the agent `running`. Its colour is the `--c` it stands in. */
export function LimitMeter({ here, elsewhere, running, class: cls }: { here: number; elsewhere?: number; running?: boolean; class?: string }) {
  return (
    <span class={'st-mt' + (cls ? ' ' + cls : '')}>
      <i class="this" key={'t' + here} style={{ width: Math.min(100, here) + '%' }} />
      {elsewhere !== undefined && elsewhere > 0 && <i class="else" key={'e' + here + ':' + elsewhere} style={{ left: Math.min(100, here) + '%', width: Math.min(100 - here, elsewhere) + '%' }} />}
      {running && <i class="edge" style={{ left: Math.min(99, here) + '%' }} />}
    </span>
  );
}
