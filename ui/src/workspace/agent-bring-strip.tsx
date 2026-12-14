// The strip at the foot of a pane where Claude Code was just set up on an environment: the offer to bring the person's
// setup (Bring my setup, and a close key), the parts brought while it runs, what was brought, which leaves by itself,
// or what failed with another try. The words and the states are agent-bring.ts's (`bringStrip`); the look is the
// mockup's `.strip` (design/agent-setup, `viewBring`), as the sandbox ask's strip has it.
import { Key } from '../kit/key.tsx';
import { Failed, Loading } from '../signs/index.tsx';
import { I } from '../ui.tsx';
import { bringStrip, bringWords, type BringStep } from './agent-bring.ts';

const STRIP = { display: 'flex', alignItems: 'center', gap: 'var(--sp3)', flex: 'none', minHeight: '64px', padding: 'var(--sp3) var(--sp4)',
  borderTop: '1px solid var(--arrived)', background: 'var(--bg)' };
const WORDS = { minWidth: 0, marginRight: 'auto' };
const ONE = { display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
const SMALL = { display: 'block', font: 'var(--f-small)', color: 'var(--fg2)' };

export function BringStrip({ step, env, onBring, onClose }: {
  step: BringStep; env: string; onBring: () => void; onClose: () => void;
}) {
  const s = bringStrip(step, env);
  return (
    <div role={step.phase === 'bringing' || step.phase === 'done' ? 'status' : 'group'} aria-label={s.title} data-agent-bring={step.phase} style={STRIP}>
      <div style={WORDS}>
        {s.failed
          ? <Failed>{s.title}</Failed>
          : <b style={{ ...ONE, font: 'var(--f-label)' }} title={s.title}>{s.title}{step.phase === 'bringing' && <Loading local label={s.title} />}</b>}
        {s.rows && s.rows.length > 0 && (
          <span style={SMALL}>{s.rows.map(([kind, count], i) => <span key={kind}>{i ? ' · ' : ''}{kind} <b>{count}</b></span>)}</span>
        )}
        {s.lines.map((line) => <span key={line} style={SMALL}>{line}</span>)}
      </div>
      {s.keys.map((k) => k === 'bring'
        ? <Key key={k} rank="primary" title={bringWords.bringHint(env)} onClick={onBring}>{bringWords.bring}</Key>
        : k === 'again'
          ? <Key key={k} onClick={onBring}>{bringWords.again}</Key>
          : <Key key={k} rank="quiet" square title={s.closeHint} aria-label={s.closeHint} onClick={onClose}><I n="x" /></Key>)}
    </div>
  );
}
