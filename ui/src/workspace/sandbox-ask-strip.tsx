// The ask Align52 holds at the foot of a session's pane when its agent asked for a sandbox (`align52 sandbox`): who
// asks for which project, what the sandbox would reach, Open the sandbox, and a close key, No sandbox. Nothing has
// started: only Open the sandbox starts it. A question waits, so it stays until it is answered, closed or the session
// ends (sandbox-ask.ts), never by time or at a keypress. The look is the mockup's `.strip` (design/agent-setup,
// `viewSandbox`, `agent`). One file on purpose: the shared strip for such lines replaces it.
import { Key } from '../kit/key.tsx';
import { I } from '../ui.tsx';
import type { SandboxNetwork } from '../../../core/proto/protocol.ts';
import { askWords } from './sandbox-ask.ts';

const STRIP = { display: 'flex', alignItems: 'center', gap: 'var(--sp3)', flex: 'none', minHeight: '64px', padding: 'var(--sp3) var(--sp4)',
  borderTop: '1px solid var(--arrived)', background: 'var(--bg)' };
const WORDS = { minWidth: 0, marginRight: 'auto' };
const ONE = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

/** The ask, by the names of its agent and project. Its second line wraps: what the sandbox reaches is never cut. */
export function SandboxAskStrip({ agent, project, network, onOpen, onClose }: {
  agent: string; project: string; network: SandboxNetwork; onOpen: () => void; onClose: () => void;
}) {
  const w = askWords(agent, project, network);
  return (
    <div role="group" aria-label={w.title} data-sandbox-ask style={STRIP}>
      <div style={WORDS}>
        <b style={{ ...ONE, font: 'var(--f-label)' }} title={w.title}>{w.title}</b>
        <span style={{ display: 'block', font: 'var(--f-small)', color: 'var(--fg2)' }}>{w.sub}</span>
      </div>
      <Key rank="primary" title={w.openHint} onClick={onOpen}>{w.open}</Key>
      <Key rank="quiet" square title={w.close} aria-label={w.close} onClick={onClose}><I n="x" /></Key>
    </div>
  );
}
