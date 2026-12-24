// Tab-anchored keys and on-demand details for Align52's workspace messages (Option C, "no lines"):
// nothing sits above, under or over a terminal. Each tab carries at most one key at a time (its most urgent
// notice, or its standing Sandbox key), and one press opens the full message, warnings and actions in the popup kit.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { DevPreview } from '../../../core/proto/protocol.ts';
import { hasResultChanges, settling, Status, Told } from '../changes.tsx';
import { LOCAL_TARGET } from '../client.ts';
import { Key as ActionKey } from '../kit/key.tsx';
import { Name } from '../kit/name.tsx';
import { usePicker } from '../picker.ts';
import { Failed, Loading } from '../signs/index.tsx';
import { Diffstat, I, when } from '../ui.tsx';
import { bringStrip, bringWords } from './agent-bring.ts';
import { setupStrip, setupWords } from './agent-setup.ts';
import { signInStrip, signInWords } from './agent-signin.ts';
import { dragWords } from './board-drag.ts';
import { driveNoticeAt } from './drive-strip.tsx';
import { driveStrips } from './drive-notice.ts';
import { EnvironmentMark } from './environment-mark.tsx';
import { isRemoteTab, tabTargetOf } from './environments-live.ts';
import { envStore } from './environments.ts';
import * as L from './layout.ts';
import { plain } from './markdown.ts';
import {
  agentName,
  attach,
  bringMySetup,
  brings,
  call,
  closeBring,
  closeSandboxAsk,
  closeSignIn,
  countdowns,
  endedSays,
  fail,
  label,
  layout,
  newTerminal,
  open,
  openSandboxAsk,
  openSandboxDiff,
  projectName,
  recordTargetOf,
  records,
  redraw,
  resultOf,
  sandboxAsks,
  sessionOf,
  setUpAgain,
  signInAt,
  signInOnEnvironment,
  stopSetup,
  stopSignIn,
  thoughtOf,
  ui,
  placeInFocus,
  unheard,
} from './model.ts';
import { openWaitingPage, pageNoticeAt, pageStrips, stopEnvironmentPages, waitingPage } from './page-strips.tsx';
import { isFramedPreview, stop as setPreviewStopped, stoppedExternalUrl } from './preview.tsx';
import { askWords } from './sandbox-ask.ts';
import { RefusedHosts } from './refused-hosts.tsx';
import { endSandbox, refreshRefusedHosts, sandboxEndState } from './sandbox-live.ts';
import { signInStrips } from './sandbox-signin.ts';
import { keptSignInNoticeAt } from './sandbox-signin.tsx';
import { isSandboxDiffTab, sandboxDiffTab, sandboxDisplayTitle, sandboxNetworkLabel, sandboxStore } from './sandbox.ts';
import { holdsOffers } from './strips.ts';
import {
  bringNoticeMeta,
  NOTICE_PRIORITY,
  pageKindOf,
  pageNoticeMeta,
  resultNoticeMeta,
  sandboxStopWords,
  setNoticePopoverOpen,
  setupNoticeMeta,
  signInNoticeMeta,
  sortNotices,
  type NoticeTone,
  type SidebarNote,
} from './tab-notices.ts';

export interface TabNotice {
  id: string;
  kind: string;
  priority: number;
  label: string;
  tone: NoticeTone;
  attention: boolean;
  overflowAttn: boolean;
  /** Optional pause for timed notices while their detail popover is open. */
  hold?: () => () => void;
  /** Fetch changing facts before the picker measures the menu. */
  beforeOpen?: () => Promise<void>;
  render: (close: () => void) => ComponentChildren;
}

function copyText(text: string) {
  void call('host.clipboard', { text })
    .catch(() => navigator.clipboard?.writeText(text))
    .catch(fail);
}

export interface CollectNoticeOptions {
  project: string;
  pane: L.Pane;
  id: string;
  active: boolean;
  focused: boolean;
  sidebarVisible: boolean;
  devServers?: DevPreview['servers'];
  onOpenPreview?: (address: string) => void;
}

/** Collects every Align52 notice belonging to tab `id`, sorted with the most urgent first. */
export function collectTabNotices(opts: CollectNoticeOptions): TabNotice[] {
  const { project, pane, id, active, focused, sidebarVisible, devServers, onOpenPreview } = opts;
  const items: TabNotice[] = [];
  const shows = records.previews.get(id);
  const isSpecialTab =
    !!shows || id === L.PROJECT || id.startsWith('result:') || isSandboxDiffTab(id) || L.isPageTab(id);

  // #60 External preview link on a framed preview tab.
  if (shows) {
    const ext = stoppedExternalUrl();
    if (ext && isFramedPreview(id)) {
      items.push({
        id: `preview-link:${id}:${ext}`,
        kind: 'preview-link',
        priority: NOTICE_PRIORITY.previewLink,
        label: 'Review link',
        tone: 'asks',
        attention: false,
        overflowAttn: true,
        render: (close) => (
          <div data-preview-link={ext}>
            <p class="tn-sub">The preview requested an external address, {ext}.</p>
            <div class="tn-actions">
              <ActionKey
                type="button"
                onClick={() => {
                  close();
                  void call('host.open', { target: ext }).catch(fail);
                  setPreviewStopped('');
                }}
              >
                Open in browser
              </ActionKey>
              <ActionKey
                rank="quiet"
                type="button"
                onClick={() => {
                  close();
                  setPreviewStopped('');
                }}
              >
                Dismiss
              </ActionKey>
            </div>
          </div>
        ),
      });
    }
  }

  // #16, #17, #18, #19 Project-level unsettled / low-disk sandboxes on the focused pane's active tab.
  if (focused && active && !isSandboxDiffTab(id)) {
    const allOpen = L.tabs(layout(project));
    const waiting = sandboxStore
      .awaitingSettle(project)
      .filter(
        (s) =>
          !allOpen.includes(sandboxDiffTab(s.id)) &&
          (!sidebarVisible || !!s.stop_reason || s.low_disk_discard_bytes != null),
      );
    if (waiting.length) {
      const hasStop = waiting.some((s) => !!s.stop_reason || s.low_disk_discard_bytes != null);
      items.push({
        id: `pending-sandbox:${waiting.map((s) => s.id).join(',')}`,
        kind: hasStop ? 'sandbox-stopped' : 'pending-sandbox',
        priority: hasStop ? NOTICE_PRIORITY.pendingSandboxFailed : NOTICE_PRIORITY.pendingSandbox,
        label: hasStop ? 'Sandbox stopped' : 'Review sandbox',
        tone: hasStop ? 'failed' : 'quiet',
        attention: false,
        overflowAttn: hasStop,
        render: (close) => (
          <div class="tn-pending-list" data-sandbox-pending>
            {waiting.map((s) => (
              <div key={s.id} class="tn-pending-item">
                <div class="tn-head">
                  <EnvironmentMark env={{ hops: [{ kind: 'docker', container: s.name, runtime: s.runtime }] }} />
                  <b>{sandboxDisplayTitle(s)}</b>
                  {!s.stop_reason && <Diffstat w={{ files: s.files, insertions: s.insertions, deletions: s.deletions }} />}
                </div>
                {s.stop_reason && <Failed>{s.stop_reason}</Failed>}
                {!s.stop_reason && s.low_disk_discard_bytes != null && (
                  <Failed>
                    Below the disk floor after recovery. Discard frees about {s.low_disk_discard_bytes.toLocaleString()} B.
                  </Failed>
                )}
                <div class="tn-actions">
                  <ActionKey
                    type="button"
                    onClick={() => {
                      close();
                      openSandboxDiff(project, sandboxDiffTab(s.id));
                    }}
                  >
                    Review sandbox diff
                  </ActionKey>
                </div>
              </div>
            ))}
          </div>
        ),
      });
    }
  }

  if (isSpecialTab) return sortNotices(items);

  const tabTarget = tabTargetOf(id);
  const recTarget = recordTargetOf(id);
  const remoteTab = envStore.remoteTabById(id);
  const activePrompt = tabTarget !== LOCAL_TARGET ? envStore.prompts.get(tabTarget) : undefined;
  const activeMissing = tabTarget !== LOCAL_TARGET ? envStore.missingAgentFor(tabTarget, id) : undefined;
  const activeRollout = tabTarget !== LOCAL_TARGET ? envStore.rollouts.get(tabTarget) : undefined;
  const showPrompt = !!activePrompt && (remoteTab?.connecting || (focused && active));
  const showMissing = !showPrompt && !!activeMissing;
  const showRollout =
    !showPrompt &&
    !showMissing &&
    !!activeRollout &&
    (activeRollout.showSteps || activeRollout.phase === 'failed') &&
    (!!remoteTab?.connecting || activeRollout.phase !== 'ready');
  const showOpening = !!remoteTab && envStore.opening.has(id);
  const showWarmConnecting = !showOpening && !showPrompt && !showMissing && !showRollout && !!remoteTab?.connecting;
  const hasRemotePane = showOpening || showPrompt || showMissing || showRollout || showWarmConnecting;
  const held = holdsOffers({ special: false, remote: hasRemotePane });
  const s = sessionOf(id, recTarget);
  const th = thoughtOf(s, recTarget);
  const setup = envStore.setups.get(id);

  // #56 Terminal unavailable
  if (ui.openErrors.has(id)) {
    const err = ui.openErrors.get(id)!;
    items.push({
      id: `open-error:${id}`,
      kind: 'open-error',
      priority: NOTICE_PRIORITY.openError,
      label: 'Open failed',
      tone: 'failed',
      attention: false,
      overflowAttn: true,
      render: (close) => (
        <div data-open-error={id}>
          <Failed>Align52 could not open a terminal in {projectName(project)}.</Failed>
          <p class="tn-sub">{err}</p>
          <div class="tn-actions">
            <ActionKey
              type="button"
              onClick={() => {
                close();
                void attach(id, true);
              }}
            >
              Open terminal again
            </ActionKey>
          </div>
        </div>
      ),
    });
  }

  // #57 Pane limit
  if (ui.full.has(id)) {
    const name = label(id);
    items.push({
      id: `full:${id}`,
      kind: 'full',
      priority: NOTICE_PRIORITY.full,
      label: 'Pane limit',
      tone: 'failed',
      attention: false,
      overflowAttn: true,
      render: (close) => (
        <div data-full={id}>
          <b class="tn-title">{name} is already open in the maximum number of panes.</b>
          <p class="tn-sub">Close a view of {name} in another pane, then try again.</p>
          <div class="tn-actions">
            <ActionKey
              type="button"
              onClick={() => {
                close();
                void attach(id, true);
              }}
            >
              Try again
            </ActionKey>
          </div>
        </div>
      ),
    });
  }

  // #47, #48, #49 Installing / Checking / Install failed
  if (setup) {
    const env = envStore.environmentById(setup.target)?.name ?? 'the environment';
    const says = setupStrip(setup, env);
    const meta = setupNoticeMeta(setup.phase);
    items.push({
      id: `setup:${setup.id}:${setup.phase}`,
      kind: `setup-${setup.phase}`,
      priority: meta.priority,
      label: meta.label,
      tone: meta.tone,
      attention: meta.attention,
      overflowAttn: meta.overflowAttn,
      render: (close) => (
        <div data-agent-setup={setup.id} data-phase={setup.phase}>
          {says.failed ? (
            <Failed>{says.title}</Failed>
          ) : (
            <div class="tn-head">
              <b>{says.title}</b>
              <Loading local label={says.title} />
            </div>
          )}
          {says.means && <p class="tn-sub">{says.means}</p>}
          {says.keys.length > 0 && (
            <div class="tn-actions">
              {says.keys.map((k) =>
                k === 'stop' ? (
                  <ActionKey
                    key={k}
                    rank="quiet"
                    tone="gone"
                    type="button"
                    onClick={() => {
                      close();
                      stopSetup(setup.id);
                    }}
                  >
                    {setupWords.stop}
                  </ActionKey>
                ) : k === 'again' ? (
                  <ActionKey
                    key={k}
                    type="button"
                    onClick={() => {
                      close();
                      setUpAgain(setup.id);
                    }}
                  >
                    {setupWords.again}
                  </ActionKey>
                ) : (
                  <ActionKey
                    key={k}
                    rank="quiet"
                    type="button"
                    onClick={() => {
                      close();
                      newTerminal(project, { into: pane.id });
                    }}
                  >
                    {setupWords.shell(env)}
                  </ActionKey>
                ),
              )}
            </div>
          )}
        </div>
      ),
    });
  }

  // #58 Preview refused
  const refused = ui.refused.get(id);
  if (refused) {
    items.push({
      id: `refused:${id}:${refused.target}`,
      kind: 'refused',
      priority: NOTICE_PRIORITY.refused,
      label: 'Preview failed',
      tone: 'failed',
      attention: false,
      overflowAttn: true,
      render: (close) => (
        <div data-refused={id}>
          <b class="tn-title">Align52 could not preview {refused.target}.</b>
          <p class="tn-sub">{refused.said}</p>
          <div class="tn-actions">
            <ActionKey
              type="button"
              onClick={() => {
                close();
                ui.refused.delete(id);
                redraw();
                void call('host.open', { target: refused.target, cwd: refused.cwd }).catch(fail);
              }}
            >
              Open {refused.target}
            </ActionKey>
            <ActionKey
              rank="quiet"
              type="button"
              onClick={() => {
                close();
                ui.refused.delete(id);
                redraw();
              }}
            >
              Dismiss
            </ActionKey>
          </div>
        </div>
      ),
    });
  }

  // #01–#07 Result ready / kept / discarding / discarded / no outcome / conflict / discard failed
  if (hasResultChanges(th)) {
    const r = resultOf(th);
    const set = settling.get(th.id);
    const busy = set?.step === 'settling';
    const canDiscard = th.workdir.changes !== 'discarded';
    const meta = resultNoticeMeta({
      conflict: !!th.workdir.conflict_files?.length,
      discardFailed: set?.step === 'said',
      discarding: busy,
      unheard: unheard(th),
      changes: th.workdir.changes,
    });
    items.push({
      id: `result:${th.id}`,
      kind: 'result',
      priority: meta.priority,
      label: meta.label,
      tone: meta.tone,
      attention: meta.attention,
      overflowAttn: meta.overflowAttn,
      render: (close) => (
        <div data-result={th.id}>
          <div class="tn-meta">
            <b>Result</b>
            <time>{when(th.updated)}</time>
            <span class="end">
              <Status t={th} />
            </span>
          </div>
          {unheard(th) ? (
            <p class="tn-summary">{endedSays(th)}</p>
          ) : (
            r?.summary && (
              <p class="tn-summary" draggable onDragStart={(event) => dragWords(event, r.summary, th.agent)}>
                {plain(r.summary)}
              </p>
            )
          )}
          <Told t={th} />
          {!busy && (
            <div class="tn-actions">
              {canDiscard && (
                <ActionKey
                  rank="quiet"
                  type="button"
                  onClick={() => {
                    close();
                    open({ kind: 'settle', thought: th.id });
                  }}
                >
                  Discard
                </ActionKey>
              )}
              <ActionKey
                type="button"
                onClick={() => {
                  close();
                  open({ kind: 'review', thought: th.id });
                }}
              >
                Review changes
              </ActionKey>
            </div>
          )}
        </div>
      ),
    });
  }

  // #20, #21, #22 Sandbox requested
  const sandboxAsk = sandboxAsks.at(id);
  if (sandboxAsk) {
    const w = askWords(agentName(sandboxAsk.agent), projectName(sandboxAsk.project), sandboxAsk.network);
    items.push({
      id: `sandbox-ask:${sandboxAsk.id}`,
      kind: 'sandbox-ask',
      priority: NOTICE_PRIORITY.sandboxAsk,
      label: 'Review sandbox',
      tone: 'asks',
      attention: true,
      overflowAttn: true,
      render: (close) => (
        <div data-sandbox-ask={sandboxAsk.id}>
          <b class="tn-title">{w.title}</b>
          <p class="tn-sub">{w.sub}</p>
          <div class="tn-actions">
            <ActionKey
              rank="primary"
              type="button"
              title={w.openHint}
              onClick={() => {
                close();
                openSandboxAsk(sandboxAsk);
              }}
            >
              {w.open}
            </ActionKey>
            <ActionKey
              rank="quiet"
              type="button"
              title={w.close}
              onClick={() => {
                close();
                closeSandboxAsk(sandboxAsk);
              }}
            >
              {w.close}
            </ActionKey>
          </div>
        </div>
      ),
    });
  }

  // #37–#42 Agent sign-in on remote environment
  const signIn = !held && !setup ? signInAt(id, tabTarget, s?.agent) : undefined;
  const signingHere = signIn?.run?.phase === 'signing' && signIn.run.terminal === id;

  // #23–#36 Browser page requests and notices
  const page = pageNoticeAt(id, tabTarget);
  if (page) {
    const ps = page.value;
    const pKind = pageKindOf(ps, page.asks);
    const meta = pageNoticeMeta(ps, page.asks, signingHere);
    const openTitle =
      ps.keyHint ??
      `Opens ${ps.host} in the browser on this computer.${ps.said?.withheld ? ' Its answer does not reach the sandbox.' : ''}`;
    const closeHint = page.asks
      ? 'Close without opening the page. The session’s row brings this back.'
      : 'Close. The page stays open in your browser.';
    items.push({
      id: `page:${page.key}:${ps.ask ?? ps.title}`,
      kind: `page-${pKind}`,
      priority: meta.priority,
      label: meta.label,
      tone: meta.tone,
      attention: meta.attention,
      overflowAttn: meta.overflowAttn,
      hold: () => {
        pageStrips.hold(page.key, true);
        return () => pageStrips.hold(page.key, false);
      },
      render: (close) => (
        <div data-page-notice={pKind}>
          <b class="tn-title">{ps.title}</b>
          <p class="tn-sub">{ps.sub}</p>
          {ps.keyHint && <p class="tn-note">{ps.keyHint}</p>}
          {(ps.ask || ps.address || ps.stop || page.asks || ps.keep) && (
            <div class="tn-actions">
              {ps.ask && (
                <ActionKey
                  type="button"
                  title={openTitle}
                  onClick={() => {
                    void openWaitingPage(page.key, ps).then((keptOpen) => {
                      if (!keptOpen) close();
                    });
                  }}
                >
                  {ps.key ?? 'Open in my browser'}
                </ActionKey>
              )}
              {ps.address && (
                <ActionKey
                  type="button"
                  title="Copies the address, so you can open it yourself."
                  onClick={() => copyText(ps.address!)}
                >
                  Copy address
                </ActionKey>
              )}
              {ps.stop && (
                <ActionKey
                  rank="quiet"
                  type="button"
                  title={`Pages from ${ps.stop.environment} then wait in their session until you open them. Settings › Agents turns this back on.`}
                  onClick={() => stopEnvironmentPages(page.key, ps.stop!.target, ps.stop!.environment)}
                >
                  Stop opening pages from {ps.stop.environment}
                </ActionKey>
              )}
              {(page.asks || ps.keep) && (
                <ActionKey
                  rank="quiet"
                  type="button"
                  title={closeHint}
                  aria-label={closeHint}
                  onClick={() => {
                    close();
                    pageStrips.close(page.key);
                  }}
                >
                  Close
                </ActionKey>
              )}
            </div>
          )}
        </div>
      ),
    });
  }

  if (signIn) {
    const info = signInStrip(signIn.run, signIn.name, signIn.env);
    const meta = signInNoticeMeta(signIn.run);
    const failed = signIn.run?.phase === 'timed-out' || signIn.run?.phase === 'ended';
    items.push({
      id: `signin:${signIn.key}:${signIn.run?.phase ?? 'offer'}`,
      kind: `signin-${signIn.run?.phase ?? 'offer'}`,
      priority: meta.priority,
      label: meta.label,
      tone: meta.tone,
      attention: meta.attention,
      overflowAttn: meta.overflowAttn,
      render: (close) => (
        <div data-agent-signin={signIn.run?.phase ?? 'offer'}>
          {failed ? <Failed>{info.title}</Failed> : <b class="tn-title">{info.title}</b>}
          <p class="tn-sub">{info.sub}</p>
          {failed && <p class="tn-note">{signInWords.kept(signIn.env)}</p>}
          {(info.keys.length > 0 || info.closes) && (
            <div class="tn-actions">
              {info.keys.map((k) =>
                k === 'stop' ? (
                  <ActionKey
                    key={k}
                    rank="quiet"
                    tone="gone"
                    type="button"
                    title={signInWords.stopHint(signIn.name)}
                    onClick={() => {
                      close();
                      stopSignIn(signIn.key);
                    }}
                  >
                    {signInWords.stop}
                  </ActionKey>
                ) : (
                  <ActionKey
                    key={k}
                    rank="primary"
                    type="button"
                    title={signInWords.keyHint(signIn.name, signIn.env)}
                    onClick={() => {
                      close();
                      signInOnEnvironment(tabTarget, signIn.agent, project, pane.id);
                    }}
                  >
                    {k === 'again' ? signInWords.again(signIn.env) : signInWords.key(signIn.env)}
                  </ActionKey>
                ),
              )}
              {info.closes && (
                <ActionKey
                  rank="quiet"
                  type="button"
                  title={signInWords.closeHint(signIn.name, signIn.env)}
                  aria-label={signInWords.closeHint(signIn.name, signIn.env)}
                  onClick={() => {
                    close();
                    closeSignIn(signIn.key);
                  }}
                >
                  Close
                </ActionKey>
              )}
            </div>
          )}
        </div>
      ),
    });
  }

  // #50–#55 Bring setup
  const bringHere = brings.get(pane.id);
  const bring = bringHere && active && !held && tabTarget === bringHere.target ? bringHere : undefined;
  if (bring) {
    const env = envStore.environmentById(bring.target)?.name ?? 'the environment';
    const bs = bringStrip(bring.step, env);
    const meta = bringNoticeMeta(bring.step);
    items.push({
      id: `bring:${pane.id}:${bring.target}:${bring.step.phase}`,
      kind: `bring-${bring.step.phase}`,
      priority: meta.priority,
      label: meta.label,
      tone: meta.tone,
      attention: meta.attention,
      overflowAttn: meta.overflowAttn,
      render: (close) => (
        <div data-agent-bring={bring.step.phase}>
          {bs.failed ? (
            <Failed>{bs.title}</Failed>
          ) : (
            <div class="tn-head">
              <b>{bs.title}</b>
              {bring.step.phase === 'bringing' && <Loading local label={bs.title} />}
            </div>
          )}
          {bs.rows && bs.rows.length > 0 && (
            <p class="tn-facts">
              {bs.rows.map(([kind, count]) => (
                <span key={kind}>
                  {kind} <b>{count}</b>
                </span>
              ))}
            </p>
          )}
          {bs.lines.map((line) => (
            <p key={line} class="tn-sub">
              {line}
            </p>
          ))}
          {bs.keys.length > 0 && (
            <div class="tn-actions">
              {bs.keys.map((k) =>
                k === 'bring' ? (
                  <ActionKey
                    key={k}
                    rank="primary"
                    type="button"
                    title={bringWords.bringHint(env)}
                    onClick={() => void bringMySetup(pane.id)}
                  >
                    {bringWords.bring}
                  </ActionKey>
                ) : k === 'again' ? (
                  <ActionKey key={k} type="button" onClick={() => void bringMySetup(pane.id)}>
                    {bringWords.again}
                  </ActionKey>
                ) : (
                  <ActionKey
                    key={k}
                    rank="quiet"
                    type="button"
                    title={bs.closeHint}
                    aria-label={bs.closeHint}
                    onClick={() => {
                      close();
                      closeBring(pane.id);
                    }}
                  >
                    {bring.step.phase === 'offer' ? 'Not now' : 'Close'}
                  </ActionKey>
                ),
              )}
            </div>
          )}
        </div>
      ),
    });
  }

  // #43, #44 Sandbox temporary / unready sign-in
  const sandboxHere = !held && tabTarget !== LOCAL_TARGET && !!envStore.environmentById(tabTarget)?.sandbox;
  const kept = sandboxHere ? keptSignInNoticeAt(tabTarget) : undefined;
  if (kept) {
    const unready = kept.line.why === 'unready';
    items.push({
      id: `kept-signin:${kept.key}`,
      kind: unready ? 'signin-unready' : 'signin-temp',
      priority: NOTICE_PRIORITY.keptSignIn,
      label: unready ? 'Sign-in unready' : 'Temporary sign-in',
      tone: unready ? 'asks' : 'done',
      attention: false,
      overflowAttn: false,
      hold: () => {
        signInStrips.hold(kept.key, true);
        return () => signInStrips.hold(kept.key, false);
      },
      render: () => (
        <div data-sandbox-signin-notice={kept.line.why ?? 'open'}>
          <b class="tn-title">{kept.line.title}</b>
          <p class="tn-sub">{kept.line.sub}</p>
        </div>
      ),
    });
  }

  // #45, #46 Windows drive notice on the focused pane's active tab
  const drive = focused && active && !held ? driveNoticeAt(placeInFocus(project, pane)) : undefined;
  if (drive) {
    const d = drive.notice;
    items.push({
      id: `drive:${drive.key}`,
      kind: 'drive',
      priority: NOTICE_PRIORITY.drive,
      label: 'Windows drive',
      tone: 'done',
      attention: false,
      overflowAttn: false,
      hold: () => {
        driveStrips.hold(drive.key, true);
        return () => driveStrips.hold(drive.key, false);
      },
      render: () => (
        <div data-drive-notice>
          <b class="tn-title">{d.title}</b>
          <p class="tn-sub">{d.sub}</p>
          {d.command && (
            <div class="tn-actions">
              <ActionKey type="button" title={d.hint} onClick={() => copyText(d.command!)}>
                Copy command
              </ActionKey>
            </div>
          )}
        </div>
      ),
    });
  }

  // #59 Dev server running in this terminal
  const servers = devServers?.filter((srv) => srv.terminal === id);
  if (servers?.length && onOpenPreview) {
    items.push({
      id: `dev-server:${id}:${servers.map((srv) => srv.address).join(',')}`,
      kind: 'dev-server',
      priority: NOTICE_PRIORITY.devServer,
      label: 'Dev server',
      tone: 'quiet',
      attention: false,
      overflowAttn: false,
      render: (close) => (
        <div class="tn-servers" data-dev-servers={id}>
          {servers.map((srv) => (
            <div key={srv.address} class="tn-server-item">
              <div class="tn-head">
                <b>Dev server</b>
                <Name
                  name={srv.address}
                  copyLabel="Copy server address"
                  onCopy={(text) => call('host.clipboard', { text }).then(() => {})}
                />
              </div>
              <div class="tn-actions">
                <ActionKey
                  type="button"
                  icon={<I n="view" />}
                  onClick={() => {
                    close();
                    onOpenPreview(srv.address);
                  }}
                >
                  Open preview
                </ActionKey>
              </div>
            </div>
          ))}
        </div>
      ),
    });
  }

  // #14, #15 Standing Sandbox key on every active sandbox tab
  const env = !hasRemotePane && tabTarget !== LOCAL_TARGET ? envStore.environmentById(tabTarget) : undefined;
  const sbSummary = env?.sandbox ? sandboxStore.byId(tabTarget) : undefined;
  if (env?.sandbox && sbSummary?.state !== 'awaiting_settle') {
    const endState = sandboxEndState.get(tabTarget);
    const ending = !!endState?.ending;
    const endError = endState?.error ?? '';
    const image = sbSummary?.image ?? env.sandbox_image ?? '';
    const network = sbSummary?.network ?? env.sandbox_network ?? 'providers';
    const networkText = sbSummary?.network_label || sandboxNetworkLabel(network);
    items.push({
      id: `sandbox:${tabTarget}`,
      beforeOpen: network === 'none' ? undefined : () => refreshRefusedHosts(tabTarget),
      kind: endError ? 'sandbox-end-failed' : ending ? 'sandbox-ending' : 'sandbox',
      priority: endError
        ? NOTICE_PRIORITY.sandboxEndFailed
        : ending
          ? NOTICE_PRIORITY.sandboxEnding
          : NOTICE_PRIORITY.sandboxActive,
      label: endError ? 'End failed' : ending ? 'Ending sandbox…' : 'Sandbox',
      tone: endError ? 'failed' : ending ? 'info' : 'tag',
      attention: false,
      overflowAttn: !!endError,
      render: () => (
        <div data-sandbox-detail={tabTarget} data-network={network}>
          <div class="tn-head">
            <EnvironmentMark env={env} />
            <b>Sandbox</b>
          </div>
          <dl class="tn-kv">
            {image && (
              <div>
                <dt>Image</dt>
                <dd class="mono" title={image}>
                  {image}
                </dd>
              </div>
            )}
            <div>
              <dt>Network</dt>
              <dd data-sandbox-network>{networkText}</dd>
            </div>
          </dl>
          <RefusedAtOpen sandbox={tabTarget} />
          {endError && <Failed>{endError}</Failed>}
          <div class="tn-actions">
            <ActionKey
              type="button"
              disabled={ending}
              onClick={() => void endSandbox(tabTarget, openSandboxDiff)}
            >
              {ending ? 'Ending sandbox…' : 'End sandbox'}
            </ActionKey>
          </div>
        </div>
      ),
    });
  }

  return sortNotices(items);
}

/** Whether a tab's active notices require the pane attention ring. */
export function noticesNeedAttention(notices: readonly TabNotice[]): boolean {
  return notices.some((n) => n.attention);
}

/** Whether an off-screen tab with these notices should tint the tab strip's overflow cue. */
export function noticesNeedOverflowCue(notices: readonly TabNotice[]): boolean {
  return notices.some((n) => n.overflowAttn);
}

/** Two- or three-word sidebar state for a session when a waiting, failing or in-progress Align52 message applies. */
export function sidebarAttention(
  target: string,
  id: string,
  agent?: string,
  paneId?: string,
): SidebarNote | undefined {
  // 1. Terminal open error / pane limit (keeps plain shell rows informed in the sidebar too)
  if (ui.openErrors.has(id)) {
    return { words: 'Open failed', compact: 'Failed', tone: 'failed' };
  }
  if (ui.full.has(id)) {
    return { words: 'Pane limit', compact: 'Failed', tone: 'failed' };
  }
  // 2. Sandbox requested
  if (sandboxAsks.at(id)) {
    return { words: 'Asks sandbox', compact: 'Sandbox', tone: 'asks' };
  }
  // 2. Page waiting (even if dismissed to the sidebar row) or active page notice that needs action
  const page = pageNoticeAt(id, target);
  if (page) {
    const note = pageNoticeMeta(page.value, page.asks).sidebar;
    if (note) return note;
  } else {
    const waiting = waitingPage(target, id);
    if (waiting) return pageNoticeMeta(waiting, true).sidebar;
  }
  // 3. Agent setup running or failed
  const setup = envStore.setups.get(id);
  if (setup) return setupNoticeMeta(setup.phase).sidebar;
  // 4. Sign-in offer / signing / paste / failure
  const signIn = !isRemoteTab(id) ? signInAt(id, target, agent) : undefined;
  if (signIn) {
    const note = signInNoticeMeta(signIn.run).sidebar;
    if (note) return note;
  }
  // 5. Bring setup copying / failed
  if (paneId) {
    const bring = brings.get(paneId);
    if (bring && bring.target === target) {
      const note = bringNoticeMeta(bring.step).sidebar;
      if (note) return note;
    }
  }
  // 6. Result discarding / discard failed
  const recTarget = recordTargetOf(id);
  const th = thoughtOf(sessionOf(id, recTarget), recTarget);
  if (th?.workdir) {
    const set = settling.get(th.id);
    if (set?.step === 'settling') return { words: 'Discarding…', compact: 'Discard', tone: 'working' };
    if (set?.step === 'said') return { words: 'Discard failed', compact: 'Failed', tone: 'failed' };
  }
  // 7. Ending sandbox or failed end
  const sbEnd = sandboxEndState.get(target);
  if (sbEnd?.ending) return { words: 'Ending sandbox…', compact: 'Ending', tone: 'working' };
  if (sbEnd?.error) return { words: sbEnd.error, compact: 'Failed', tone: 'failed' };
  // 8. Ending countdown sending / failed
  const pending = countdowns.get(id);
  if (pending && pending.phase !== 'countdown') {
    const verb =
      pending.request.kind === 'discard' ? 'Discard' : pending.request.kind === 'stop' ? 'Stop' : 'Close';
    if (pending.phase === 'sending') {
      const ing = verb === 'Close' ? 'Closing…' : verb === 'Stop' ? 'Stopping…' : 'Discarding…';
      return { words: ing, compact: 'Ending', tone: 'working' };
    }
    return { words: `${verb} failed`, compact: 'Failed', tone: 'failed' };
  }
  return undefined;
}

/** Two- or three-word failure state for a stopped sandbox row in the sidebar. */
export function sandboxStopNote(stopReason?: string | null, lowDiskDiscardBytes?: number | null): SidebarNote | undefined {
  if (!stopReason && lowDiskDiscardBytes == null) return undefined;
  return { words: sandboxStopWords(stopReason), compact: 'Halted', tone: 'failed' };
}

/** Keep End sandbox in place if more refusals arrive while the menu is open. */
function RefusedAtOpen({ sandbox }: { sandbox: string }) {
  const [hosts] = useState(() => sandboxStore.byId(sandbox)?.refused_hosts);
  return <RefusedHosts hosts={hosts} />;
}

function TabNoticePopover({
  anchorRef,
  tabId,
  notices,
  onClose,
}: {
  anchorRef: { current: HTMLButtonElement | null };
  tabId: string;
  notices: readonly TabNotice[];
  onClose: (restore: boolean) => void;
}) {
  const panel = usePicker(() => anchorRef.current, onClose, false, false);

  // Hold timed notices open while the person reads the detail popover.
  const holdKey = notices.map((n) => n.id).join('\n');
  useEffect(() => {
    setNoticePopoverOpen(tabId, true);
    const releases = notices.map((n) => n.hold?.()).filter((fn): fn is () => void => !!fn);
    return () => {
      for (const release of releases) release();
      setNoticePopoverOpen(tabId, false);
    };
  }, [tabId, holdKey]);

  // Focus the first action key when opened from the keyboard so Tab/Enter work immediately,
  // without painting a stray focus ring when opened by a pointer click.
  useLayoutEffect(() => {
    const menu = panel.current;
    if (!menu) return;
    const first = menu.querySelector<HTMLElement>('button:enabled');
    if (first && anchorRef.current?.matches(':focus-visible')) {
      first.focus({ preventScroll: true });
    }
  }, []);

  if (!notices.length) return null;
  const labelText = notices[0]!.label;

  return (
    <div
      ref={panel}
      popover="manual"
      data-picker
      role="region"
      aria-label={labelText}
      class="surface-menu tab-notice-menu"
      data-notice-tab={tabId}
    >
      {notices.map((notice) => (
        <div key={notice.id} class="tab-notice-item" data-notice-kind={notice.kind}>
          {notice.render(() => onClose(false))}
        </div>
      ))}
    </div>
  );
}

/** Docked overlay inside a `.tabw` carrying the tab's lead mark, title, and single pressable notice key. */
export function TabNoticeDock({
  tabId,
  lead,
  machine,
  title,
  notices,
  asks,
}: {
  tabId: string;
  lead: ComponentChildren;
  machine?: ComponentChildren;
  title: string;
  notices: readonly TabNotice[];
  asks?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const keyRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open && !notices.length) setOpen(false);
  }, [open, notices.length]);

  if (!notices.length) return null;
  const top = notices[0]!;

  const close = (restore: boolean) => {
    setOpen(false);
    if (restore) keyRef.current?.focus({ preventScroll: true });
  };

  return (
    <div class="tab-dock" data-tab-dock={tabId} data-tone={top.tone} data-wide-key={top.label.length >= 14 ? 'true' : undefined}>
      <div class="tab-dock-in">
        {lead}
        <span class="lbl">{title}</span>
        {top.kind !== 'sandbox' && machine}
        {asks && <span class="tab-state">Asks</span>}
        <button
          ref={keyRef}
          type="button"
          class="tab-key"
          data-tab-key={top.kind}
          data-tone={top.tone}
          aria-haspopup="true"
          aria-expanded={open}
          title={notices.length > 1 ? `${top.label} (+${notices.length - 1} more)` : top.label}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={async (e) => {
            e.stopPropagation();
            const prepare = !open && notices.find(n => n.beforeOpen)?.beforeOpen;
            if (prepare) {
              // Keep the last known facts if the runtime is unavailable. A slow
              // reply must not reopen a menu after the person has moved on.
              const key = e.currentTarget;
              const pending = new AbortController();
              const cancel = () => pending.abort();
              document.addEventListener('pointerdown', cancel, { signal: pending.signal, capture: true });
              document.addEventListener('keydown', cancel, { signal: pending.signal, capture: true });
              await prepare().catch(() => {});
              if (pending.signal.aborted) return;
              cancel();
              if (!key.isConnected) return;
            }
            setOpen(!open);
          }}
        >
          {top.kind === 'sandbox' && machine ? machine : top.label}
        </button>
      </div>
      {open && <TabNoticePopover anchorRef={keyRef} tabId={tabId} notices={notices} onClose={close} />}
    </div>
  );
}
