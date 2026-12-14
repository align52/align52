// The line Align52 says once at the foot of a session's pane when its agent opened a sandbox (`align52 sandbox`):
// "{Agent} opened a sandbox for {project}", what it reaches, and Show it. It only tells, so it leaves by itself after
// about six seconds, or at once when the person types. The look is the mockup's `.strip` (design/agent-setup,
// `viewSandbox`, `agent`). One file on purpose: the shared strip for such lines replaces it.
import { Key } from '../kit/key.tsx';
import { I } from '../ui.tsx';
import { redraw } from '../page.ts';

export type Told = { terminal: string; title: string; words: string; show: () => void };

const LEAVES = 6000;
let told: (Told & { timer: number }) | undefined;

function leave() {
  if (!told) return;
  clearTimeout(told.timer);
  told = undefined;
  removeEventListener('keydown', typed, true);
  redraw();
}

/** A key pressed anywhere but on the line itself is the person typing: the line goes. */
function typed(e: KeyboardEvent) {
  if (!(e.target instanceof Element && e.target.closest('[data-sandbox-told]'))) leave();
}

/** Says it at the foot of the pane that holds `terminal`. A newer line takes the place of the one before. */
export function tell(line: Told) {
  leave();
  told = { ...line, timer: window.setTimeout(leave, LEAVES) };
  addEventListener('keydown', typed, true);
  redraw();
}

const STRIP = { display: 'flex', alignItems: 'center', gap: 'var(--sp3)', flex: 'none', minHeight: '64px', padding: '0 var(--sp4)',
  borderTop: '1px solid var(--arrived)', background: 'var(--bg)' };
const WORDS = { minWidth: 0, marginRight: 'auto' };
const ONE = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** The line, in the pane whose tabs hold its terminal. */
export function SandboxTold({ tabs }: { tabs: readonly string[] }) {
  const line = told && tabs.includes(told.terminal) ? told : undefined;
  if (!line) return null;
  return (
    <div role="status" data-sandbox-told style={STRIP}>
      <span style={{ color: 'var(--arrived)', display: 'flex' }}><I n="check" /></span>
      <div style={WORDS}>
        <b style={{ ...ONE, font: 'var(--f-label)' }} title={line.title}>{line.title}</b>
        <span style={{ ...ONE, font: 'var(--f-small)', color: 'var(--fg2)' }}>{line.words}</span>
      </div>
      <Key onClick={() => { const go = line.show; leave(); go(); }}>Show it</Key>
    </div>
  );
}
