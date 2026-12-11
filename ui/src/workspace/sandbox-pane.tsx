import { Key as ActionKey } from '../kit/key.tsx';
// Sandbox session bar (network cue + End sandbox) and diff-first Keep / Discard pane (Package R6).
import { useEffect, useState } from 'preact/hooks';
import { type Review, parse } from '../changes.tsx';
import { Failed, Loading } from '../signs/index.tsx';
import { Diffstat } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import { envStore } from './environments.ts';
import {
  type SandboxSummary,
  sandboxDiffTab,
  sandboxNetworkLabel,
  sandboxStore,
} from './sandbox.ts';
import { endSandbox, readSandboxDiff, settleSandbox } from './sandbox-live.ts';

/** Single flat hairline bar shown only at an active sandbox session: states image, network choice and End action. */
export function SandboxBar({
  target,
  onEnded,
}: {
  target: string;
  onEnded: (projectId: string, diffTabId: string) => void;
}) {
  const env = envStore.environmentById(target);
  const summary = sandboxStore.byId(target);
  const [ending, setEnding] = useState(false);
  const [error, setError] = useState('');

  if (!env?.sandbox || summary?.state === 'awaiting_settle') return null;

  const image = summary?.image ?? env.sandbox_image ?? '';
  const network = summary?.network ?? env.sandbox_network ?? 'providers';
  const networkText = summary?.network_label ?? sandboxNetworkLabel(network);

  const finish = async () => {
    if (ending) return;
    setEnding(true);
    setError('');
    try {
      await endSandbox(target, onEnded);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setEnding(false);
    }
  };

  return (
    <div class="sb-bar" data-sandbox-bar={target} data-network={network}>
      <EnvironmentMark env={env} />
      <span class="sb-bar-name">Sandbox</span>
      {image && <span class="sb-bar-image mono" title={image}>{image}</span>}
      <span class="sb-bar-net" data-sandbox-network>{networkText}</span>
      {error && <Failed as="span" class="sb-bar-err">{error}</Failed>}
      <ActionKey
        type="button"
        class="btn sb-bar-end"
        disabled={ending}
        onClick={() => void finish()}
      >
        {ending ? 'Ending sandbox…' : 'End sandbox'}
      </ActionKey>
    </div>
  );
}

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
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [settled, setSettled] = useState<string>('');
  const [settleError, setSettleError] = useState('');
  const [conflicts, setConflicts] = useState<string[]>([]);

  useEffect(() => {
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
  }, [id, attempt]);

  const active = summary ?? sandboxStore.byId(id);
  const discardBytes = active?.low_disk_discard_bytes;
  const belowFloor = discardBytes != null;
  const destination = active?.destination ?? null;
  const name = active?.name ?? 'Sandbox';
  const networkText = active ? (active.network_label || sandboxNetworkLabel(active.network)) : '';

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
      setConfirmDiscard(false);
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
        {error && (
          <Failed class="said">
            Align52 could not read the sandbox changes. {error}{' '}
            <ActionKey type="button" class="btn" onClick={() => retry((n) => n + 1)}>Read diff again</ActionKey>
          </Failed>
        )}
        {!diff && !error && <Loading label="Reading sandbox changes" />}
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

      {confirmDiscard && !settled ? (
        <div class="env-removal sb-discard-confirm" role="region" aria-label={`Discard changes from ${name}`}>
          <div class="env-removal-main">
            <span class="env-removal-note">
              Discard removes the sandbox worktree and branch {active?.branch ?? ''}.
            </span>
            <span class="env-removal-acts">
              <ActionKey type="button" class="btn" disabled={!!busy} onClick={() => setConfirmDiscard(false)}>
                Keep diff open
              </ActionKey>
              <ActionKey type="button" rank={belowFloor ? "primary" : "ordinary"}
                class={belowFloor ? "key" : "btn danger"} disabled={!!busy} onClick={() => void runSettle(false)}>
                {busy === 'discard' ? 'Discarding…' : `Discard ${name} changes`}
              </ActionKey>
            </span>
          </div>
        </div>
      ) : (
        <footer class="plan-actions sb-diff-actions">
          {settled ? (
            <ActionKey rank="quiet" type="button" class="btn" onClick={onClose}>Close diff</ActionKey>
          ) : (
            <>
              <ActionKey rank={belowFloor ? "quiet" : "primary"}
                type="button"
                class="key"
                disabled={!!busy || !destination || !diff || !!oversized}
                title={!destination ? 'HEAD was detached when this sandbox started.' : undefined}
                onClick={() => void runSettle(true)}
              >
                {busy === 'keep' ? 'Keeping…' : destination ? `Keep in ${destination}` : 'Keep unavailable'}
              </ActionKey>
              <ActionKey rank={belowFloor ? "primary" : "ordinary"}
                type="button"
                class={belowFloor ? "key" : "btn danger"}
                disabled={!!busy}
                onClick={() => setConfirmDiscard(true)}
              >
                Discard sandbox changes
              </ActionKey>
            </>
          )}
        </footer>
      )}
    </section>
  );
}

/** Quiet strip when a project has unsettled sandbox diffs (e.g. after app restart or container exit). */
export function PendingSandboxStrip({
  project,
  openTabs,
  onOpenDiff,
}: {
  project: string;
  openTabs: readonly string[];
  onOpenDiff: (tabId: string) => void;
}) {
  const waiting = sandboxStore
    .awaitingSettle(project)
    .filter((s) => !openTabs.includes(sandboxDiffTab(s.id)));
  if (!waiting.length) return null;
  return (
    <div class="sb-pending-list" data-sandbox-pending>
      {waiting.map((s) => (
        <div key={s.id} class="sb-pending-item">
          <div class="sb-pending-row">
            <EnvironmentMark env={{ hops: [{ kind: 'docker', container: s.name, runtime: s.runtime }] }} />
            <span class="sb-pending-name">{s.name}</span>
            {!s.stop_reason && <Diffstat w={{ files: s.files, insertions: s.insertions, deletions: s.deletions }} />}
            <ActionKey type="button" class="btn" onClick={() => onOpenDiff(sandboxDiffTab(s.id))}>
              Review sandbox diff
            </ActionKey>
          </div>
          {s.stop_reason && <div class="sb-pending-row"><Failed as="span">{s.stop_reason}</Failed></div>}
        </div>
      ))}
    </div>
  );
}
