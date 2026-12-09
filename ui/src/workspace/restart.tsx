// The restart window behind the sidebar notice's key (update.tsx): what stops, the agents that come back resumed in
// their panes, the shells that reopen in their folders, and the key that restarts. The core remembers its live
// terminals and reopens them under the same ids when it starts again (core.retire with `relaunch`); after an installed
// update the host then starts the new Align52 in this one's place (host.restart).
import { useEffect, useState } from 'preact/hooks';
import type { CoreStatus, Runs } from '../../../core/proto/protocol.ts';
import { Failed } from '../signs/index.tsx';
import { BrandMark, Glyph, I, elapsed } from '../ui.tsx';
import { call, dismiss, records } from './model.ts';
import { Frame } from './sheets.tsx';
import { type RestartStop, classifyRestart, plainShellIds, restartLabel } from './update-plan.ts';
import { heard, notice } from './update.tsx';

const message = (reason: unknown) => (reason instanceof Error ? reason.message : String(reason));

function Stop({ s }: { s: RestartStop }) {
  return (
    <div class="rs-row">
      <span class="rs-lead">{s.agent ? <Glyph agent={s.agent} size={16} /> : <I n="term" />}{s.code ? <code>{s.command}</code> : <span>{s.command}</span>}</span>
      <span class="rs-where">{s.where}</span>
      <span class="rs-fig">{s.since ? elapsed(s.since) : ''}</span>
    </div>
  );
}

export function RestartSheet() {
  const n = notice();
  const version = n && (n.mode === 'restart' || n.mode === 'failed' || n.mode === 'installing') ? n.version : null;
  // After an installed update the app itself restarts; a newer core alone takes over without it.
  const host = !!n && ((n.mode === 'restart' && n.source === 'host') || (n.mode === 'failed' && n.operation === 'restart'));
  const [status, setStatus] = useState<CoreStatus | null>(null);
  const [runs, setRuns] = useState<ReadonlyMap<string, Runs>>(new Map());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const shells = plainShellIds(records.terminals.values(), records.sessions.values());
  const running = [...records.terminals.values()].filter(t => t.state === 'running').map(t => t.id).sort().join(' ');
  // What the core would end, read again whenever the running terminals change, so the restart ends what is shown.
  useEffect(() => {
    let alive = true;
    call('core.status', {}).then(s => { if (alive) setStatus(s); }, e => { if (alive) setError(message(e)); });
    void Promise.all(shells.map(id => call('terminal.runs', { id }).then(r => [id, r] as const, () => null)))
      .then(all => { if (alive) setRuns(new Map(all.filter(x => x !== null))); });
    return () => { alive = false; };
  }, [running]);
  const plan = classifyRestart({
    terminals: records.terminals.values(), sessions: records.sessions.values(), agents: records.agents,
    projects: records.projects, thoughts: records.thoughts, runs,
  });
  const restart = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      // The terminals shown are the ones the core may end: a set that changed since is refused, and read again.
      const shown = status ?? await call('core.status', {}).catch(() => null);
      await call('core.retire', { when: 'now', relaunch: true, ...(shown?.terminal_set ? { expected_terminal_set: shown.terminal_set } : {}) });
    } catch (e) {
      setError(message(e));
      setBusy(false);
      void call('core.status', {}).then(setStatus, () => {});
      return;
    }
    if (host && version) {
      try {
        await call('host.restart', {});
      } catch (e) {
        heard({ state: 'restart_failed', operation: 'restart', version, kind: 'Could not start', why: 'The update was installed, but Align52 could not restart.', details: message(e) });
      }
    }
    dismiss();
  };
  const title = <span class="rs-title"><BrandMark size={16} /><span>Align52</span>{version && <>{' '}<span class="v">{version}</span></>}</span>;
  return (
    <Frame title={title} acts={[{ k: 'esc', label: 'Not now', do: dismiss }, { k: '↩', label: restartLabel(version), kind: 'primary', do: () => void restart() }]}>
      <div class="restart-plan">
        {plan.stopping.length > 0 && <section class="rs-grp" aria-label="Commands that stop">
          <h3 class="rs-gl"><span>Commands that stop</span><span>{plan.stopping.length}</span></h3>
          {plan.stopping.map(s => <Stop key={s.id + s.command} s={s} />)}
        </section>}
        {plan.resuming.length > 0 && <section class="rs-grp" aria-label="Agents that resume in their panes">
          <h3 class="rs-gl"><span>Agents that resume in their panes</span><span>{plan.resuming.length}</span></h3>
          {plan.resuming.map(a => <div class="rs-row" key={a.id}>
            <span class="rs-lead"><Glyph agent={a.agent} size={16} /><span>{a.name}</span></span><span class="rs-where">{a.where}</span><span />
          </div>)}
        </section>}
        {plan.shells.length > 0 && <section class="rs-grp" aria-label="Shells that reopen in their folder">
          <h3 class="rs-gl"><span>Shells that reopen in their folder</span><span>{plan.shells.length}</span></h3>
          {plan.shells.map(s => <div class="rs-row" key={s.id}>
            <span class="rs-lead"><I n="term" /><span>{s.name}</span></span><span class="rs-where path" title={s.rawFolder}>{s.folder}</span><span />
          </div>)}
        </section>}
        {error && <Failed class="rs-error">Align52 did not restart. {error}</Failed>}
      </div>
    </Frame>
  );
}
