import { Key as ActionKey } from '../kit/key.tsx';
// Sandbox diff-first Keep / Discard pane (Package R6).
import { useEffect, useMemo, useState } from 'preact/hooks';
import { type Review, parse } from '../changes.tsx';
import { LOCAL_TARGET } from '../client.ts';
import {
  PersonGive,
  SUPPORTED_AGENTS,
  createWorkspacePromptBridge,
  formatSandboxReviewPrompt,
} from '../pages/person/index.ts';
import { Failed, Loading } from '../signs/index.tsx';
import { Diffstat } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import { environmentStateLabel, envStore } from './environments.ts';
import { records, runs, ui } from './model.ts';
import {
  type SandboxSummary,
  localSandboxReviewSessions,
  sandboxNetworkLabel,
  sandboxStore,
} from './sandbox.ts';
import { RefusedHosts } from './refused-hosts.tsx';
import { readSandboxDiff, settleSandbox } from './sandbox-live.ts';

/** Diff review shown after a sandbox container ends: nothing reaches the person's branch without Keep. */
export function SandboxDiffPane({
  id,
  onClose,
}: {
  id: string;
  onClose: () => void;
}) {
  const [summary, setSummary] = useState<SandboxSummary | undefined>(() => sandboxStore.byId(id));
  const [diff, setDiff] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [oversized, setOversized] = useState<string | null>(null);
  const [notices, setNotices] = useState<[string, string][]>([]);
  const [attempt, retry] = useState(0);
  const [busy, setBusy] = useState<'keep' | 'discard' | null>(null);
  const [sending, setSending] = useState(false);
  const [settled, setSettled] = useState<string>('');
  const [settleError, setSettleError] = useState('');
  const [conflicts, setConflicts] = useState<string[]>([]);

  const active = summary ?? sandboxStore.byId(id);
  const machine = active?.sandbox_machine;
  const parent = machine && envStore.environmentById(machine);
  const unavailable = !!machine && (!parent || parent.state !== 'online' || envStore.isTargetReconnecting(machine));

  useEffect(() => {
    if (unavailable || settled) return;
    let here = true;
    setError('');
    setDiff(null);
    void readSandboxDiff(id).then(
      (res) => {
        if (!here) return;
        setSummary(res.sandbox);
        setOversized(res.oversized ?? null);
        setNotices(res.notices ?? []);
        setConflicts(res.sandbox.conflict_files ?? []);
        const parsed = parse(res.diff);
        setDiff({
          files: res.files,
          more: 0,
          cut: res.cut,
          ...parsed,
        });
      },
      (e: unknown) => {
        if (here) setError(e instanceof Error ? e.message : String(e));
      },
    );
    return () => {
      here = false;
    };
  }, [id, attempt, unavailable, settled]);

  const discardBytes = active?.low_disk_discard_bytes;
  const belowFloor = discardBytes != null;
  const destination = active?.destination ?? null;
  const sandboxName = active?.name || 'Sandbox';
  const name = active?.title || sandboxName;
  const actionName = machine ? 'sandbox' : sandboxName;
  const discard = `${busy === 'discard' ? 'Discarding' : 'Discard'} ${actionName}`;
  const keep = `${busy === 'keep' ? 'Keeping' : 'Keep'} ${actionName}`;
  const into = destination && destination.length <= 20 ? ' in ' + destination : '';
  const networkText = active ? (active.network_label || sandboxNetworkLabel(active.network)) : '';
  const projectId = active?.project_id ?? '';
  const local = records.forTarget(LOCAL_TARGET);
  const projectTitle = (projectId && local.projects.get(projectId)?.name) || active?.project_name || '';
  const bridge = useMemo(() => (projectId ? createWorkspacePromptBridge(projectId) : null), [projectId]);
  const reviewSessions = projectId && local.projects.has(projectId)
    ? localSandboxReviewSessions(
        projectId,
        local.sessions.values(),
        local.terminals,
        local.thoughts,
        ui.stopping,
        envStore.tabTarget,
      )
    : [];
  const reviewAgents = projectId && local.projects.has(projectId)
    ? SUPPORTED_AGENTS.filter((a) => runs(local.agents.get(a.id))).map((a) => a.id)
    : [];

  const runSettle = async (keep: boolean) => {
    if (busy) return;
    setBusy(keep ? 'keep' : 'discard');
    setSettleError('');
    setConflicts([]);
    try {
      const res = await settleSandbox(id, keep);
      if (res.outcome === 'kept' || res.outcome === 'copy_remains') {
        setSettled(destination ? `Kept in ${destination}` : 'Kept');
      } else {
        setSettled('Discarded');
      }
      setSending(false);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setSettleError(msg);
      const updated = sandboxStore.byId(id);
      if (updated?.conflict_files?.length) setConflicts(updated.conflict_files);
    } finally {
      setBusy(null);
    }
  };

  const go = (path: string) => document.getElementById(`sb-diff-${path}`)?.scrollIntoView({ block: 'start' });

  return (
    <section class="result-pane sb-diff-pane" data-sandbox-diff={id} role="tabpanel" aria-label={`Sandbox diff for ${name}`}>
      <header class="sb-diff-head">
        <div class="sb-diff-title-row">
          {parent && <span class="sb-machine"><EnvironmentMark env={parent} />{parent.name}
            {unavailable && <span role="status">{envStore.isTargetReconnecting(parent.id) ? 'Reconnecting' : environmentStateLabel(parent)}</span>}
          </span>}
          <EnvironmentMark env={{ hops: [{ kind: 'docker', container: name, runtime: active?.runtime ?? 'docker' }] }} />
          <h1 title={name}>{name}</h1>
          {active?.image && <span class="sb-diff-meta mono" title={active.image}>{active.image}</span>}
          {networkText && <span class="sb-diff-net">{networkText}</span>}
          {active && !oversized && (!active.stop_reason || diff) && (
            <Diffstat
              w={{
                files: active.files,
                insertions: active.insertions,
                deletions: active.deletions,
              }}
            />
          )}
        </div>
      </header>

      <div class="review">
        <RefusedHosts hosts={active?.refused_hosts} />
        {active?.removed_files?.map(file => <div key={file.path} class="sb-removed-row">
          <span>Removed to free space</span><code title={file.path}>{file.path}</code><span>{file.bytes.toLocaleString()} B</span>
        </div>)}
        {belowFloor && !settled && <div class="sb-removed-row" role="status">
          <strong>Below the disk floor after recovery</strong><span>Discard frees about {discardBytes.toLocaleString()} B</span>
        </div>}
        {active?.stop_reason && !belowFloor && !settled && <Failed>{active.stop_reason}</Failed>}
        {settled && <span class="said" data-sandbox-settled>{settled}</span>}
        {active?.left_out && !settled && (
          <p class="said">Uncommitted changes in {active.project_name} stayed outside the sandbox.</p>
        )}
        {conflicts.length > 0 && (
          <Failed class="told">
            Merge conflict in {conflicts.map((f, i) => <span key={f}>{i ? ', ' : ''}<code>{f}</code></span>)}.
            {active?.branch ? ` Branch ${active.branch} still holds the sandbox changes.` : ''}
          </Failed>
        )}
        {settleError && <Failed class="told">{settleError}</Failed>}
        {error && !unavailable && (
          <Failed class="said">
            Align52 could not read the sandbox changes. {error}{' '}
            <ActionKey type="button" class="btn" onClick={() => retry((n) => n + 1)}>Read diff again</ActionKey>
          </Failed>
        )}
        {!unavailable && !diff && !error && <Loading label="Reading sandbox changes" />}
        {diff && (
          <>
            {oversized && <div class="sb-size-row" role="status">
              <strong>Changes exceed 2 GiB</strong>
              <span>Largest file</span><bdi dir="ltr" title={oversized}>{oversized}</bdi>
            </div>}
            {notices.length > 0 && <div class="files sb-review-notices" aria-label="Sandbox review notices">
              {notices.map(([path, label]) => <button type="button" class="file" key={path + label}
                title={path} onClick={() => go(path)}><span>{label}</span><span class="path"><bdi dir="ltr">{path}</bdi></span></button>)}
            </div>}
            {diff.files.length > 0 && (
              <div class="files">
                {diff.files.map((f) => (
                  <button type="button" key={f.path} class="file" title={f.path} onClick={() => go(f.path)}>
                    <span class="ch">{f.change === 'added' ? 'A' : f.change === 'deleted' ? 'D' : f.change === 'type' ? 'T' : 'M'}</span>
                    <span class="path"><bdi dir="ltr">{f.path}</bdi></span>
                    <span class="diff">
                      {f.insertions === null ? 'binary' : <><i class="p">+{f.insertions}</i> <i class="m">−{f.deletions}</i></>}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <div class="code">
              {diff.parsed.map((f) => (
                <section key={f.path} id={`sb-diff-${f.path}`}>
                  <h4>{f.path}{f.change !== 'modified' && <span> {f.change}</span>}</h4>
                  {f.binary ? (
                    <p class="said">A binary file: no lines to show.</p>
                  ) : (
                    <table>
                      {f.lines.map((l, i) =>
                        l.k === '@' ? (
                          <tr key={i} class="h"><td colSpan={3}>{l.t || '⋯'}</td></tr>
                        ) : (
                          <tr key={i} class={l.k === '+' ? 'add' : l.k === '-' ? 'del' : ''}>
                            <td class="n">{l.k === '+' ? '' : l.a}</td>
                            <td class="n">{l.k === '-' ? '' : l.b}</td>
                            <td class="t"><span class="sign">{l.k === ' ' ? ' ' : l.k === '+' ? '+' : '−'}</span>{l.t}</td>
                          </tr>
                        ),
                      )}
                    </table>
                  )}
                </section>
              ))}
              {!diff.cut && diff.total > diff.shown ? (
                <p class="said cut">Showing {diff.shown.toLocaleString()} of {diff.total.toLocaleString()} changed lines on <code>{active?.branch}</code>.</p>
              ) : diff.cut ? (
                <p class="said cut">The preview shows the beginning of the diff on <code>{active?.branch}</code>.</p>
              ) : null}
            </div>
          </>
        )}
      </div>

      <footer class="plan-actions sb-diff-actions">
        {settled ? (
          <ActionKey rank="quiet" onClick={onClose}>Close {sandboxName} diff</ActionKey>
        ) : active && !unavailable && (diff || (!machine && error)) && (
          <>
            <ActionKey rank="quiet" tone="gone" disabled={!!busy} onClick={() => void runSettle(false)}>
              <span class="sb-action-full">{discard + ' changes'}</span><span class="sb-action-short">{discard}</span>
            </ActionKey>
            {!machine && diff && !oversized && projectId && bridge && (reviewSessions.length > 0 || reviewAgents.length > 0) && (
              <ActionKey rank="ordinary" class="sb-diff-send" disabled={!!busy} onClick={() => setSending(true)}>
                {`Send ${sandboxName} diff to agent`}
              </ActionKey>
            )}
            {diff && destination && !oversized && (
              <ActionKey rank="primary" disabled={!!busy} title={`Keep ${sandboxName} changes in ${destination}`}
                onClick={() => void runSettle(true)}>
                <span class="sb-action-full">{keep + ' changes' + into}</span><span class="sb-action-short">{keep + into}</span>
              </ActionKey>
            )}
          </>
        )}
      </footer>
      {sending && !settled && active && bridge && (
        <PersonGive
          project={projectId}
          name={sandboxName}
          title={`${sandboxName} diff`}
          mark={<EnvironmentMark env={{ hops: [{ kind: 'docker', container: sandboxName, runtime: active.runtime }] }} />}
          aside={projectTitle}
          hint="Ask a question about the diff"
          destinationAside="This computer"
          localOnly
          formatPrompt={(sbName, question) => formatSandboxReviewPrompt(sbName, projectTitle, question)}
          sentLabel="Review request sent."
          sessions={reviewSessions}
          agents={reviewAgents}
          bridge={bridge}
          close={() => setSending(false)}
        />
      )}
    </section>
  );
}
