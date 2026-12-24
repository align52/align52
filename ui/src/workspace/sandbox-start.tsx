// The composer's other outcome. Under its foot lies the sandbox: the same prompt, agent, model and effort, started in a
// new sandbox made from the chosen folder. Its key stands under Start in every state and never leaves, so a person sees
// that there are sandboxes before there can be one. At rest it stands alone. What the sandbox is made from, or the one
// fact in its way, is in sight as soon as a hand or the keyboard is on the deck, in room that is always kept for it.
// While the sandbox is made and the agent signs in, the deck says how far it is. The New tab and the sheet share it.
import type { ComponentChildren, RefObject } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { Project } from '../../../core/proto/protocol.ts';
import { keyFace, useKeyInk } from '../kit/key.tsx';
import { appKey, shortcut, spell } from '../keys.ts';
import type { PickerPlacement } from '../picker.ts';
import { keyEnvironmentMark } from './environment-mark.tsx';
import { SandboxImageMenu } from './sandbox-image-menu.tsx';
import { ANY_SANDBOX, type SandboxWay } from './sandbox.ts';
import { threshold } from '../kit/dither.ts';
import './sandbox-start.css';

export const SANDBOX_KEY = appKey('start-in-sandbox');
/** The sand at the bottom of the box: dunes in grains of 2 px, half a cell of the window's raster, high where no words
 *  stand. */
const RUN = 312, DEEP = 9;
const dunes = (() => {
  let d = '';
  for (let x = 0; x < RUN; x++) {
    const t = x / RUN * 2 * Math.PI, crest = 3.1 + 2.3 * Math.sin(t - 1.35) + .8 * Math.sin(3 * t + .4) + .5 * Math.sin(8 * t);
    for (let y = 0; y < DEEP; y++) {
      const depth = crest - (DEEP - 1 - y), density = depth < 0 ? .3 * Math.exp(depth) : (.2 + .5 * Math.exp(-depth / 2.2)) * Math.min(1, crest / 3);
      if (density > threshold(x, y, .1)) d += `M${x} ${y}h1v1h-1z`;
    }
  }
  return d;
})();
const sand = () => <i class="sandbox-sand" aria-hidden="true"><svg viewBox={`0 0 ${RUN} ${DEEP}`} shape-rendering="crispEdges"><path d={dunes}/></svg></i>;

export function SandboxDeck({ own, way, signIn, label, start, ref, project, image, choose, held, placement, getDocker, told, hush, caret }: {
  way: SandboxWay;
  /** The agent signs in for sandboxes first: what the key then says. */
  signIn?: string;
  /** What the key does, in full, for a reader that does not see it. */
  label: string;
  /** `byKeys`: pressed without a pointer. */
  start: (byKeys: boolean) => void; ref: RefObject<HTMLButtonElement | null>;
  project: Project; image: string; choose: (image: string) => void; placement: PickerPlacement;
  /** Nothing starts now, here or there, and something else says why. */
  held: boolean;
  /** The image is not the project's usual one: it stays in sight. */
  own: boolean;
  /** The fact in the way was asked for by its key: it stays in sight until `hush`. */
  told: boolean; hush: () => void;
  getDocker: () => void;
  caret: () => HTMLElement | null | undefined;
}) {
  const remedy = useRef<HTMLButtonElement>(null);
  useKeyInk(ref, true, '--key-font');
  useKeyInk(remedy, !!way.remedy, '--key-font');
  const [reason] = useState(() => 'sandbox-why-' + crypto.randomUUID());
  // Dim, it can still be reached: the keyboard finds the fact in the way where a hand does.
  const tells = !way.can && !!way.why && !held;
  return <div class="sandbox-storey"><div class="sandbox-deck" data-off={!way.can || held || undefined} data-own={own && way.can || undefined} data-told={told || undefined}
    onFocusOut={e => { if (told && !e.currentTarget.contains(e.relatedTarget as Node | null)) hush(); }}
    onMouseDown={e => {
      // The bare deck belongs to the composer: a press on it leaves the caret in the prompt.
      if ((e.target as Element).closest('button,[data-picker]')) return;
      e.preventDefault();
      caret()?.focus({ preventScroll: true });
    }}>
    {sand()}
    <div class="sandbox-about">
      {way.can ? <SandboxImageMenu project={project} value={image} choose={choose} locked={held} placement={placement} rest={caret}/> :
        way.why && <><span class="sandbox-why" id={reason}>{way.why}</span>
          {way.remedy && <button {...keyFace()} data-remedy ref={remedy} onClick={getDocker}><span>Get Docker</span></button>}</>}
    </div>
    <button {...keyFace('sandbox-start')} ref={ref} disabled={!tells && (held || !way.can)} aria-disabled={tells || undefined} data-tells={tells || undefined}
      aria-label={label} aria-describedby={way.why ? reason : undefined}
      aria-keyshortcuts={shortcut(SANDBOX_KEY)} onMouseDown={e => e.preventDefault()} onClick={e => start(e.detail === 0)}>
      {keyEnvironmentMark(ANY_SANDBOX)}<span>{signIn ?? 'Start in new sandbox'}</span>{!signIn && <kbd>{spell(SANDBOX_KEY)}</kbd>}
    </button>
    <span class="sr" role="status">{told && way.why}</span>
  </div></div>;
}

/** The deck while a sandbox is made, its agent signs in and the session starts: what happens on one line, where the key
 *  was pressed, and what belongs to it. */
export const SandboxOnItsWay = ({ phase, detail, children }: { phase: string; detail?: ComponentChildren; children: ComponentChildren }) =>
  <div class="sandbox-storey"><div class="sandbox-deck" data-busy={phase}>
    {sand()}
    {detail && <div class="session-detail">{detail}</div>}
    <div class="draft-answer">{children}</div>
  </div></div>;
