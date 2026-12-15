// The ask Align52 holds at the foot of a session's pane when its agent asked for a sandbox (`align52 sandbox`): who
// asks for which project, what the sandbox would reach, Open the sandbox, and a close key, No sandbox. Nothing has
// started: only Open the sandbox starts it. A question waits, so it stays until it is answered, closed or the session
// ends (sandbox-ask.ts), never by time or at a keypress. It is drawn by the shared strip at the foot of a pane
// (strip.tsx), as the mockup's `.strip` (design/agent-setup, `viewSandbox`, `agent`).
import { Key } from '../kit/key.tsx';
import type { SandboxNetwork } from '../../../core/proto/protocol.ts';
import { askWords } from './sandbox-ask.ts';
import { FootStrip } from './strip.tsx';

/** The ask, by the names of its agent and project. Its second line wraps: what the sandbox reaches is never cut. */
export function SandboxAskStrip({ agent, project, network, onOpen, onClose }: {
  agent: string; project: string; network: SandboxNetwork; onOpen: () => void; onClose: () => void;
}) {
  const w = askWords(agent, project, network);
  return (
    <FootStrip tone="asks" title={w.title} sub={w.sub} wrap onClose={onClose} closeHint={w.close}
      keys={<Key rank="primary" title={w.openHint} onClick={onOpen}>{w.open}</Key>} />
  );
}