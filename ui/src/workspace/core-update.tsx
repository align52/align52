import { Key as ActionKey } from '../kit/key.tsx';
// Core design §3. The window while the running core speaks another version of the protocol than this Align52: what
// runs, and the person's choice to wait for its sessions to end or to restart it now. A compatible core that waits to
// take over is the sidebar's update notice instead (update.tsx).
import { useEffect, useState } from 'preact/hooks';
import { VERSION, type CoreStatus } from '../../../core/proto/protocol.ts';
import { call, records } from '../page.ts';
import { Failed } from '../signs/index.tsx';
import { plural } from '../ui.tsx';

export function CoreUpdate() {
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const [readError, reportRead] = useState('');
  const [actionError, reportAction] = useState('');
  const [accepted, acceptedRetirement] = useState<'' | 'now' | 'idle'>('');
  const [busy, setBusy] = useState(false);
  const [attempt, retry] = useState(0);
  const live = [...records.terminals.values()].filter(t => t.state === 'running').length;
  useEffect(() => {
    let alive = true;
    let timer: number;
    let reading = false;
    const read = async () => {
      if (reading || document.hidden) return;
      reading = true;
      try {
        const current = await call('core.status', {});
        if (alive) { setStatus(current); reportRead(''); }
      } catch (e) {
        if (alive) reportRead(e instanceof Error ? e.message : String(e));
      } finally {
        reading = false;
        if (alive && !document.hidden) timer = window.setTimeout(read, 5000);
      }
    };
    const visible = () => { clearTimeout(timer); void read(); };
    visible();
    document.addEventListener('visibilitychange', visible);
    return () => { alive = false; clearTimeout(timer); document.removeEventListener('visibilitychange', visible); };
  }, [live, attempt]);
  async function retire(when: 'idle' | 'now') {
    if (busy) return;
    setBusy(true);
    reportAction('');
    try {
      const current = await call('core.status', {});
      setStatus(current);
      if (current.v[0] > VERSION) return;
      if (when === 'now' && (current.terminals !== status?.terminals || current.terminal_set !== status?.terminal_set)) return;
      await call('core.retire', { when, ...(when === 'now' && status?.terminal_set ? {expected_terminal_set:status.terminal_set} : {}) });
      acceptedRetirement(when);
    } catch (e) {
      reportAction(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  }
  const newer = !!status && status.v[0] > VERSION;
  const reason = newer ? 'The running core needs a newer version of Align52' : 'Align52 finishes updating when running work ends';
  const headline = accepted === 'now' ? 'Restarting the core…' : accepted === 'idle' ? 'Waiting for sessions to end' : reason;
  const restart = status?.terminals ? `Restart now (ends ${plural(status.terminals, 'session', 'sessions')})` : 'Restart now';
  return <section class="core-update" aria-label="Core update">
    <h1>Core update</h1>
    <div class="core-state" aria-live="polite">
      {accepted && <span aria-hidden="true">{reason}</span>}
      <strong>{headline}</strong>
    </div>
    {status && <><span>Running core {status.build}</span><span>{plural(status.terminals, 'live session', 'live sessions')}</span>
      {!newer && <div class="core-actions">
        <ActionKey class="btn" disabled={busy || !!accepted} onClick={() => void retire('idle')}>Wait for sessions to end</ActionKey>
        <ActionKey aria-label={restart} title={restart} class={status.terminals ? 'btn danger' : 'btn'} disabled={busy || accepted === 'now'} onClick={() => void retire('now')}>Restart now{status.terminals > 0 && <span class="core-impact"> (ends {plural(status.terminals, 'session', 'sessions')})</span>}</ActionKey></div>}</>}
    {readError && <Failed>Align52 could not read the running core. {readError} <ActionKey class="btn" onClick={() => retry(n => n + 1)}>Read core status again</ActionKey></Failed>}
    {actionError && <Failed>Align52 could not change when the core restarts. {actionError}</Failed>}
  </section>;
}
