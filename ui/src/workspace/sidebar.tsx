import { Key as ActionKey, keyFace } from '../kit/key.tsx';
import { Failed } from '../signs/index.tsx';
import { waitingTerminals } from '../terminal-notices.ts';
// The sidebar lists open projects and the sessions in each one. A row focuses its
// terminal, or resumes an ended resumable session. Its menus are the system's.
import { agentStarts, QuickStart } from './deck.tsx';
import * as L from './layout.ts';
import { MachineState } from './place-key.tsx';
import { inventoryChanges } from './session-updates.ts';
import { keyIcon } from '../ui.tsx';
import { command, keepTyping } from './main.tsx';
import { type Item, popup } from './menu.ts';
import {
  LOOSE, watchSelection, managingProjects, sidebarMachines, visitPlace, core, page, clearError, fail, lastSandboxTerminal, closeTab, closeTerminal, closeWorkspace, countdowns, cue, details, focusSession, hasScratchSessions, keepInBackground, label, layout, newTerminal, offersResume, open, openSandboxDiff, openSandboxSession, popOut, pref, questionOf,
  recentClosedProjects, recordTargetOf, records, redraw, reopenWorkspace, rowAction, runningInWorkspace, runningSandboxesOf, scratchWorkspaceId, selectTab, sessionOf, show, showProject, thoughtOf, ui, workspaces,
} from './model.ts';
import { openScratchSession } from './new-session.tsx';
import { sizeMenu } from '../picker.ts';
import { destination, folderWord, machineLevels, type Place, type ProjectMachine } from './places.ts';
import { type Checkout, groupOf, membership, groupOrderKey, memberKey, projectGroups } from './project-members.ts';
import { dropSlot, projectOrder } from './project-order.ts';
import { closeCountWords } from './countdown.tsx';
import { pageLive } from './target-pages.ts';
import { LOCAL_TARGET, type Runtime, recordKey } from '../client.ts';
import { EnvironmentMark } from './environment-mark.tsx';
import { type SessionEnvPresentation, envStore, sidebarListed } from './environments.ts';
import { isRemoteTab, tabTargetOf, terminalId, terminalTabId } from './environments-live.ts';
import { SANDBOX_TARGET, type SandboxRowState, sandboxDiffTab, sandboxDisplayTitle, sandboxStateHint, sandboxStateWords, sandboxStore } from './sandbox.ts';
import { endSandbox } from './sandbox-live.ts';
import { signingInSandbox } from './sandbox-signin-menu.ts';
import { isSignInTerminal } from './agent-signin.ts';
import { pageWaits, reopenPage } from './page-strips.tsx';
import type { SidebarNote } from './tab-notices.ts';
import { sandboxStopNote, sidebarAttention } from './tab-notices.tsx';
import { BrandMark, Glyph, I, Key, Ring, Seat, madeAt, when } from '../ui.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { Clock, Shimmer, fontOf, roomBeside, wholeWords } from '../craft/index.tsx';
import { spell, tip } from '../keys.ts';
import { mac, shownPath } from '../system.ts';
import { MenuButton } from './chrome.tsx';
import { connectionTarget, serves } from '../page.ts';
import type { AgentLimits } from '../../../core/proto/protocol.ts';
import { type FootFit, type FootLimit, type FootRing, foldLines, footFit, footRings, ringWords, signedIn } from './sidebar-foot.ts';
import { ink, LimitMeter } from './meter.tsx';
import { StatisticsIcon, useUsageView } from './statistics.tsx';
import { useFarLimits } from './far-limits.ts';
import { makerName } from './statistics-usage.ts';
import { notice, UpdateNotice } from './update.tsx';
import { keyWidth, readWidth, sideMax, sideMin, sideWidth, textScale, widthKey } from './side-width.ts';
import { holdFits } from './terminal.ts';

const ORDER = { asks: 0, working: 1, ready: 2, failed: 3, ended: 4, shell: 5 } as Record<string, number>;

/** “Craft”: an agent's task in at most two lines of its row, broken between words; longer, its second line ends after
 *  its last whole word that fits, and the whole task shows in its column while the pointer or the keyboard is on the
 *  row (craft/cut.ts). Measured on the next frame after the row's width changes. */
function Task({ text, lines = 2 }: { text: string; lines?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, show] = useState(text);
  useLayoutEffect(() => {
    const el = ref.current, row = el?.parentElement;
    if (!el || !row) return;
    let frame = 0;
    const fit = () => show(wholeWords(text, Math.max(0, el.getBoundingClientRect().width - 1), fontOf(getComputedStyle(el)), lines));
    fit();
    const room = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); });
    room.observe(el);
    return () => { room.disconnect(); cancelAnimationFrame(frame); };
  }, [text, lines, pref('text_size')]);
  return <span ref={ref} class="task" data-name data-full={text} aria-label={shown === text ? undefined : text}>{shown}</span>;
}

/** The words of a row's facts line, on that one line before its time: whole, or cut after their last whole word that
 *  fits, then “…”, and shown whole while the pointer or the keyboard is on them (craft/cut.ts). Measured again on the
 *  next frame when the line or the time beside the words changes its width. */
function FactWords({ words, kind }: { words: string; kind?: 'waits' | 'work' | 'failed' }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, show] = useState(words);
  useLayoutEffect(() => {
    const el = ref.current, line = el?.parentElement;
    if (!el || !line) return;
    let frame = 0;
    const fit = () => show(wholeWords(words, roomBeside(el, line, line.getBoundingClientRect().width), fontOf(getComputedStyle(el)), 1));
    fit();
    const room = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); });
    room.observe(line);
    for (const c of line.children) if (c !== el) room.observe(c);
    return () => { room.disconnect(); cancelAnimationFrame(frame); };
  }, [words, pref('text_size')]);
  return <span ref={ref} class="told-words" data-tint={kind === 'waits' ? 'waits' : kind === 'failed' ? 'failed' : undefined} data-reveal data-name data-full={words}
    aria-label={shown === words ? undefined : words}>{kind === 'work' ? <Shimmer>{shown}</Shimmer> : shown}</span>;
}

/** What a session's row says under its task, on one line: while it works, where it writes (“Writes in Rehearsal timer”)
 *  shimmering; while it waits on the person, that, in amber and still; otherwise its state in words. */
function Told({ target, id, envPres, attn }: { target: string; id: string; envPres: SessionEnvPresentation; attn?: SidebarNote }) {
  if (envPres.offline) {
    return (
      <p class="craft-facts told-facts env-offline-facts">
        <span>Offline</span>
        {envPres.lastSeenLabel && <span class="env-last-seen">{envPres.lastSeenLabel}</span>}
      </p>
    );
  }
  if (envPres.stateLabel) {
    return <p class="craft-facts told-facts"><FactWords words={envPres.stateLabel} /></p>;
  }
  const c = cue(id, target);
  if (c.s === 'asks') return <p class="craft-facts told-facts"><FactWords kind="waits" words={c.words} /></p>;
  if (attn) {
    const kind = attn.tone === 'asks' ? 'waits' : attn.tone === 'failed' ? 'failed' : 'work';
    return <p class="craft-facts told-facts"><FactWords kind={kind} words={attn.words} /></p>;
  }
  if (c.s === 'failed') return <p class="craft-facts told-facts"><FactWords kind="failed" words={c.words} /></p>;
  if (c.s === 'working') {
    return <p class="craft-facts told-facts"><FactWords kind="work" words={c.words} /></p>;
  }
  return <p class="craft-facts told-facts"><FactWords words={c.words} /></p>;
}

/** The time or running duration at the right of a two-line session row, vertically centred across both lines. */
function ToldTime({ id, target }: { id: string; target: string }) {
  const c = cue(id, target), s = sessionOf(id, target), t = thoughtOf(s, target), q = questionOf(s, target);
  if (c.s === 'asks') return q ? <span class="told-time">{when(madeAt(q.id))}</span> : null;
  if (c.s === 'working') return t ? <span class="told-time"><Clock since={t.created} form="words" /></span> : null;
  return t ? <span class="told-time">{when(t.updated)}</span> : null;
}

const COMPACT_STATE: Record<string, string> = { asks: 'Asks', working: 'Working', ready: 'Ready', failed: 'Failed', ended: 'Ended' };

/** The short state word in the fixed trailing column of a one-line compact session row. */
function CompactState({ id, target, envPres, attn }: { id: string; target: string; envPres: SessionEnvPresentation; attn?: SidebarNote }) {
  if (envPres.offline) return <span class="compact-state" data-tint="quiet">Offline</span>;
  if (envPres.reconnecting) return <span class="compact-state">Reconnecting</span>;
  if (envPres.missingAgent) return <span class="compact-state" data-tint="quiet">No agent</span>;
  const c = cue(id, target);
  if (c.s !== 'asks' && attn) {
    const tint = attn.tone === 'asks' ? 'waits' : attn.tone === 'failed' ? 'failed' : undefined;
    return <span class="compact-state" data-tint={tint}>{attn.tone === 'working' ? <Shimmer>{attn.compact}</Shimmer> : attn.compact}</span>;
  }
  const word = c.words === 'Prompt waiting' ? c.words : COMPACT_STATE[c.s] ?? c.words;
  const tint = c.s === 'asks' ? 'waits' : c.s === 'failed' ? 'failed' : c.s === 'ended' ? 'quiet' : undefined;
  return <span class="compact-state" data-tint={tint}>{c.s === 'working' ? <Shimmer>{word}</Shimmer> : word}</span>;
}

function Session(props: {
  project: string; id: string; bg: boolean; source: string; place?: Place; word?: string; flat?: boolean;
}) {
  const { project, id, bg, source, place, word, flat } = props;
  const here = source === connectionTarget();
  const target = place?.target ?? (here ? tabTargetOf(id) : source);
  const c = cue(id, source);
  const slice = records.forTarget(source);
  envStore.recordLiveCue(target, id, c);
  const status = envStore.sessionPresentation(target, id, c);
  // A grouped row already has its machine and connection state above it.
  const envPres = place && !status.missingAgent ? { ...status, tag: '', offline: false, reconnecting: false, stateLabel: undefined } : status;
  const remoteTab = here && isRemoteTab(id);
  const s = sessionOf(id, source);
  const t = thoughtOf(s, source);
  const term = slice.terminals.get(id);
  const shell = c.s === 'shell' && !envPres.missingAgent && !envPres.offline && !envPres.reconnecting;
  const name = label(id, source);
  const tab = place ? terminalTabId(target, id) : id;
  const [, refresh] = useState(0);
  useLayoutEffect(() => {
    if (project !== ui.view || recordTargetOf(tab) !== target) return;
    let active = L.selectedPane(layout(project))?.active === tab;
    return watchSelection(id => {
      if (active === (tab === id)) return;
      active = !active;
      refresh(n => n+1);
    });
  });
  const selected = ui.view === project && L.selectedPane(layout(project))?.active === tab && recordTargetOf(tab) === target;
  // An agent's row follows Settings › Appearance › Session rows (two lines by default, or one compact line); a shell is one line.
  const hasRemoteState = envPres.offline || envPres.reconnecting || envPres.missingAgent;
  const agentRow = (!shell && !!s) || hasRemoteState;
  const compact = agentRow && pref('session_rows') === 'one_line';
  const told = agentRow && !compact;
  const time = shell || agentRow ? '' : when(t?.updated ?? Date.now());
  // ⌘W closes the terminal in front, which is this row's when it is selected.
  const shut = selected ? tip('Close tab', '⌘W') : 'Close tab';
  const hasTerm = !!term;
  const available = place ? place.live : !envPres.offline && !envPres.reconnecting && (remoteTab || pageLive(source));
  const live = available && term?.state === 'running' && (!here || !ui.stopping.has(id));
  const resumable = available && offersResume(s, source);
  const knownAgent = s && slice.agents.has(s.agent);
  useLayoutEffect(() => {
    if (!s || (s.state !== 'ended' && knownAgent)) return;
    return inventoryChanges.listen(changed => {
      if (changed !== source) return;
      if (name !== label(id,source) || c.s !== cue(id,source).s ||
          (s.state === 'ended' && resumable !== (available && offersResume(s,source)))) refresh(n => n+1);
    });
  },[s,id,source,available,resumable,name,c.s,knownAgent]);
  const act = (action: Parameters<typeof rowAction>[3]) => () => {
    if (!place) return rowAction(source, project, id, action);
    if (action === 'open') return visitPlace(project, place, id);
    if (action === 'details' && s) return open({kind:'session', id:s.id, target});
    if (action === 'resume') return rowAction(source, place.project_id, id, action);
    envStore.tabTarget.set(tab, target);
    if (action === 'background') return keepInBackground(project, tab);
    if (action === 'stop') return closeTerminal(project, tab, 'stop');
    if (action === 'close') return closeTab(project, tab);
  };
  const primary = place && !available ? undefined : place && hasTerm && !resumable ? act('open') : remoteTab || envPres.missingAgent ? () => selectTab(project, id) :
    resumable ? act('resume') : hasTerm && available ? (here && !envStore.hasRemoteEnvironments() ? () => focusSession(id) : act('open')) : undefined;
  const menu: Item[] = [
    ...(resumable ? [{ text: 'Resume session', do: act('resume') }] :
      hasTerm ? [{ text: 'Open terminal', do: act('open') }] : []),
    ...(s ? [{ text: 'Session details', do: act('details') }] : []),
    ...(live && !bg ? [{ text: 'Move to sidebar', do: act('background') }] : []),
    ...(live ? [{ text: 'Stop session', do: act('stop') }] : []),
    '-' as const, { text: 'Close tab', ...(selected ? { key: '⌘W' } : {}), do: act('close') },
  ];
  // A waiting Align52 message (page, sandbox ask, sign-in, install, failure) shows its state in two or three words.
  const paneId = here || place ? L.paneOf(layout(project), tab)?.id : undefined;
  const attn = !hasRemoteState && !remoteTab ? sidebarAttention(target, id, s?.agent, paneId) : undefined;
  const pageAsks = pageWaits(target, id);
  const choose = pageAsks ? () => (reopenPage(target, id), primary?.()) : primary;
  const seatState = envPres.missingAgent || remoteTab
    ? 'shell' as const
    : envPres.offline && envPres.lastSeenState
      ? envPres.lastSeenState
      : c.s === 'asks'
        ? 'asks' as const
        : attn?.tone === 'asks'
          ? 'asks' as const
          : attn?.tone === 'failed'
            ? 'failed' as const
            : attn?.tone === 'working'
              ? 'working' as const
              : c.s;
  const agent = envPres.missingAgent || remoteTab ? undefined : s?.agent;
  const started = envPres.missingAgent || remoteTab ? undefined : term?.agent ?? (here ? ui.starting.get(id)?.agent : undefined);
  const selectedAgent = selected && seatState !== 'shell' && (agent || started);
  const seatLabel = envPres.offline
    ? [envPres.stateLabel, envPres.lastSeenLabel].filter(Boolean).join(', ')
    : envPres.stateLabel ?? `${attn && c.s !== 'asks' ? attn.words : c.words}${bg ? ', in background' : ''}`;
  // A local selection update keeps the same props. The label and cue
  // follow the parent or a record update, independently of selection.
  const text = useMemo(() => told ? (
    <span class="lbl">
      {envPres.tag
        ? <span class="s-head"><span class="task" title={name}>{name}</span><span class="env-tag">{envPres.tag}</span></span>
        : <Task text={name} lines={place ? 1 : 2} />}
      <Told target={source} id={id} envPres={envPres} attn={attn} />
    </span>
  ) : <span class="lbl" title={name}>{name}</span>, [props,name,c.s]);
  // The cross stands in the row's trailing place, over its time or compact state, on hover and focus: a sibling of
  // the row's button, so neither holds the other, and the row's words and mark stay where they are.
  return (
    <><div class="srow" data-id={id} data-target={target !== LOCAL_TARGET ? target : undefined}>
      <button type="button" class={`row s${selected ? ' sel' : ''}${bg ? ' bg' : ''}${shell ? ' shl' : ''}${told ? ' told' : ''}${compact ? ' compact' : ''}${envPres.offline ? ' offline' : ''}`}
        data-s={seatState} data-offline={status.offline || undefined} data-remote-state={hasRemoteState || undefined} data-id={id} disabled={!choose} onClick={choose}
        data-reveal={told ? 'down' : undefined}
        onContextMenu={(e) => available && popup(e, menu)} onKeyDown={(e) => {
          if (available && s && e.key.toLowerCase() === 'i' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); act('details')(); }
        }}>
        {selectedAgent ? <i class="st selected-agent" data-s={seatState} role="img" aria-label={seatLabel} title={seatLabel}>
          <Ring agent={selectedAgent} size={20} s={seatState === 'working' || seatState === 'asks' ? seatState : ''}
            tone={seatState === 'asks' ? 'asks' : seatState === 'failed' ? 'fail' : undefined} />
        </i> : !agent && !started && (seatState === 'failed' || seatState === 'asks')
          ? <i class="st" data-s={seatState} role="img" aria-label={seatLabel} title={seatLabel}><I n="term" /></i>
          : <Seat agent={agent} started={started} s={seatState} bg={bg} size={told ? 26 : 16} label={seatLabel} />}
        {text}
        {!told && envPres.tag && <span class="env-tag">{envPres.tag}</span>}
        {!told && !compact && attn && (
          <span class="row-attn" data-tint={attn.tone === 'asks' ? 'waits' : attn.tone === 'failed' ? 'failed' : undefined}>
            {attn.tone === 'working' ? <Shimmer>{attn.words}</Shimmer> : attn.words}
          </span>
        )}
        {bg && <span class="bgi" title="Running in background"><I n="bg" /></span>}
        {told && !place && !hasRemoteState && !envPres.tag && <ToldTime target={source} id={id} />}
        {compact && <CompactState target={source} id={id} envPres={envPres} attn={attn} />}
        {time && <span class="meta">{time}</span>}
        {!flat && word && <span class="folder-word" title={place?.checkout}>{word}</span>}
        {!flat && place?.sandbox && <span class="folder-word" aria-label="Sandbox" title="Sandbox">
          <EnvironmentMark env={envStore.environmentById(target)!} size={16}/>
        </span>}
      </button>
      {available && <button {...keyFace('x','quiet','square')} title={shut} aria-label={`Close ${name}`} onClick={remoteTab ? () => closeTab(project, id) : act('close')}>{keyIcon('x')}</button>}
    </div></>
  );
}

interface SandboxRowEntry {
  key: string;
  rowId: string;
  project: string;
  sandboxId?: string;
  termId?: string;
  tabId?: string;
  state: SandboxRowState;
  name: string;
  agent?: string;
  runtime: Runtime;
  selected: boolean;
  bg: boolean;
  closable: boolean;
  created: number;
  order: number;
  stopReason?: string | null;
  lowDiskDiscardBytes?: number | null;
  /** The New session menu signs the sandbox's agent in: the row only says it is getting ready, and opens nothing. */
  inert?: boolean;
}

function SandboxSessionRow({ entry }: { entry: SandboxRowEntry }) {
  const { project, rowId, sandboxId, termId, tabId, state, name, agent, runtime, selected, bg, closable, inert, stopReason, lowDiskDiscardBytes } = entry;
  const recTarget = termId ? recordTargetOf(termId) : sandboxId;
  const s = termId && recTarget ? sessionOf(termId, recTarget) : undefined;
  const term = termId && recTarget ? records.forTarget(recTarget).terminals.get(termId) : undefined;
  const liveCue = termId && recTarget ? cue(termId, recTarget) : undefined;
  const compact = pref('session_rows') === 'one_line';
  const stopNote = state === 'awaiting_review' ? sandboxStopNote(stopReason, lowDiskDiscardBytes) : undefined;
  const paneId = termId ? L.paneOf(layout(project), termId)?.id : undefined;
  const attn = stopNote ?? (sandboxId && termId && state === 'running' ? sidebarAttention(sandboxId, termId, agent, paneId) : undefined);
  const stateWords = attn?.compact ?? sandboxStateWords(state);
  const network = tabId && envStore.opening.get(tabId)?.fetch;
  const stateHint = stopReason || (stopNote && 'The sandbox stopped because disk space is low') || attn?.words || (network && !network.done
    ? 'Getting sandbox networks ready' : sandboxStateHint(state));
  const stateTint = attn?.tone === 'asks' ? 'waits' : attn?.tone === 'failed' ? 'failed' : undefined;
  const pageAsks = !!(sandboxId && termId && pageWaits(sandboxId, termId));
  const seatState = state === 'getting_ready'
    ? 'working' as const
    : stopNote
      ? 'failed' as const
      : state === 'awaiting_review'
        ? 'ready' as const
        : liveCue?.s === 'asks'
          ? 'asks' as const
          : attn?.tone === 'asks'
            ? 'asks' as const
            : attn?.tone === 'failed'
              ? 'failed' as const
              : attn?.tone === 'working'
                ? 'working' as const
                : liveCue && liveCue.s !== 'shell'
                  ? liveCue.s
                  : agent ? 'ready' as const : 'shell' as const;
  const selectedAgent = selected && seatState !== 'shell' ? agent : undefined;
  const seatLabel = state === 'awaiting_review'
    ? `Sandbox, Ended, ${stateWords}`
    : `Sandbox, ${stateWords}${bg ? ', in background' : ''}`;
  const ends = !!termId && lastSandboxTerminal(termId);
  const closeName = ends ? 'End sandbox' : 'Close tab';
  const shut = selected ? tip(closeName, '⌘W') : closeName;
  const liveTerm = !!termId && term?.state === 'running' && !ui.stopping.has(termId);
  const onClick = () => {
    if (inert) return;
    if (sandboxId && termId && pageAsks) reopenPage(sandboxId, termId);
    if (state === 'awaiting_review' && sandboxId) {
      openSandboxDiff(project, sandboxDiffTab(sandboxId));
    } else if (termId && sandboxId) {
      openSandboxSession(project, sandboxId, termId);
    } else if (tabId) {
      selectTab(project, tabId);
    } else if (sandboxId) {
      openSandboxSession(project, sandboxId);
    }
  };
  const onClose = () => {
    if (termId) closeTab(project, termId);
    else if (tabId) closeTab(project, tabId);
  };
  const menu: Item[] = inert ? [] : state === 'awaiting_review' && sandboxId
    ? [{ text: 'Review sandbox diff', do: () => openSandboxDiff(project, sandboxDiffTab(sandboxId)) }]
    : [
      ...(termId && sandboxId ? [{ text: 'Open terminal', do: () => openSandboxSession(project, sandboxId, termId) }] : []),
      ...(s && termId ? [{ text: 'Session details', do: () => void details(termId) }] : []),
      ...(liveTerm && termId && !bg ? [{ text: 'Move to sidebar', do: () => keepInBackground(project, termId) }] : []),
      ...(liveTerm && termId ? [{ text: 'Stop session', do: () => void closeTerminal(project, termId, 'stop') }] : []),
      ...(sandboxId ? [{ text: 'End sandbox', do: () => void endSandbox(sandboxId, (p, diff) => openSandboxDiff(p, diff)).catch(fail) }] : []),
      ...(closable && !ends ? ['-' as const, { text: 'Close tab', ...(selected ? { key: '⌘W' } : {}), do: onClose }] : []),
    ];
  const dockerEnv = { hops: [{ kind: 'docker' as const, container: '', runtime }] };
  return (
    <div class="srow sb-srow" data-id={rowId} data-target={sandboxId} data-sandbox={sandboxId ?? SANDBOX_TARGET} data-sandbox-state={state}>
      <button type="button"
        class={`row s${selected ? ' sel' : ''}${bg ? ' bg' : ''}${compact ? ' compact' : ' told'} sb-row`}
        data-s={seatState} data-id={rowId} title={stateHint} onClick={onClick}
        onContextMenu={(e) => menu.length && popup(e, menu)}
        onKeyDown={(e) => {
          if (s && termId && e.key.toLowerCase() === 'i' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); void details(termId); }
        }}>
        {selectedAgent ? (
          <i class="st selected-agent" data-s={seatState} role="img" aria-label={seatLabel} title={seatLabel}>
            <Ring agent={selectedAgent} size={20} s={seatState === 'working' || seatState === 'asks' ? seatState : ''}
              tone={seatState === 'asks' ? 'asks' : seatState === 'failed' ? 'fail' : undefined} />
          </i>
        ) : !agent && (seatState === 'failed' || seatState === 'asks') ? (
          <i class="st" data-s={seatState} role="img" aria-label={seatLabel} title={seatLabel}><I n="term" /></i>
        ) : (
          <Seat agent={agent} started={agent} s={seatState} bg={bg} size={compact ? 16 : 26} label={seatLabel} />
        )}
        {compact ? (
          <>
            <span class="lbl" title={name}>{name}</span>
            <span class="sb-kind"><EnvironmentMark env={dockerEnv} size={14} /><span>Sandbox</span></span>
            <span class="compact-state" title={stateHint} data-tint={stateTint}>{attn?.tone === 'working' ? <Shimmer>{stateWords}</Shimmer> : stateWords}</span>
          </>
        ) : (
          <span class="lbl">
            <span class="sb-head">
              <span class="task" title={name}>{name}</span>
              {state === 'awaiting_review' && <span class="sb-ended">Ended</span>}
            </span>
            <p class="craft-facts told-facts sb-facts">
              <span class="sb-kind"><EnvironmentMark env={dockerEnv} size={14} /><span>Sandbox</span></span>
              <span class="sb-state" title={stateHint} data-tint={stateTint}>{attn?.tone === 'working' ? <Shimmer>{stateWords}</Shimmer> : stateWords}</span>
            </p>
          </span>
        )}
        {bg && <span class="bgi" title="Running in background"><I n="bg" /></span>}
      </button>
      {closable && <ActionKey square rank="quiet" type="button" class="x" title={shut} aria-label={ends ? `End sandbox ${name}` : `Close ${name}`} onClick={onClose}><I n="x" /></ActionKey>}
    </div>
  );
}

// Keep the outgoing content only as long as its CSS transition. A reversal reuses
// the same element. Still or Reduce Motion cancels the transition immediately.
function usePresence(open: boolean) {
  const box = useRef<HTMLDivElement>(null);
  const [present, keep] = useState(open);
  useLayoutEffect(() => {
    if (open) { keep(true); return; }
    const transition = box.current?.getAnimations()[0];
    if (!transition) { keep(false); return; }
    let current = true;
    const release = () => { if (current) keep(false); };
    transition.finished.then(release, release);
    return () => { current = false; };
  }, [open]);
  return { box, mounted: open || present };
}

// Order can change with a cue, even if the set of rows stays the same.
// A normal parent render replaces all row props (preferences, focus,
// environment, notices). An isolated update reuses the other row vnodes.
type SidebarRow = {t:string; project:string; source:string; bg:boolean};
const updateSession = new Map<string, () => void>();
export function refreshSessions(ids: string[]) {
  if (!ids.every(id => updateSession.has(id))) return false;
  for (const id of ids) updateSession.get(id)!();
  return true;
}

function OrderedSessions({rows, order, insert}: {
  rows: SidebarRow[]; order: (row:SidebarRow) => number; insert:boolean;
}) {
  const [, render] = useState(0);
  const items = useMemo(() => rows.map(row => {
    const {source,project,t,bg} = row;
    const draw = () => <div class="session-fold" key={recordKey(source,t)} data-insert={insert || undefined}>
      <Session source={source} project={project} id={t} bg={bg} />
    </div>;
    return {row, draw, node:draw()};
  }),[rows,insert]);
  useLayoutEffect(() => {
    const local = items.filter(item => item.row.source === LOCAL_TARGET);
    for (const item of local) updateSession.set(item.row.t, () => {
      item.node = item.draw();
      render(n => n+1);
    });
    return () => { for (const item of local) updateSession.delete(item.row.t); };
  },[items]);
  return [...items].sort((a,b) => order(a.row) - order(b.row) || Number(a.row.bg) - Number(b.row.bg))
    .map(item => item.node);
}

function SessionRows({ folded, children }: { folded: boolean; children: ComponentChildren }) {
  const { box, mounted } = usePresence(!folded);
  return <div ref={box} class="session-fold" inert={folded}>
    <div>{mounted && children}</div>
  </div>;
}

/** Current-project marker (C2): a 12×12 crisp pixel-cell cluster placed before the current project's name. */
function CellMark() {
  return (
    <svg class="cellmark" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" fill="currentColor">
      <path d="M0 0h3v3H0zM3 3h3v3H3zM6 3h3v3H6zM9 6h3v3H9zM3 9h3v3H3z" />
      <path d="M0 6h3v3H0zM6 9h3v3H6zM6 0h3v3H6z" opacity=".52" />
    </svg>
  );
}

// ——— Dragging a project row (sibling of deck.tsx tab drag and board.css .pb-slot) ———
const DRAG_THRESHOLD = 6;
const EDGE_SCROLL_BAND = 28;
const EDGE_SCROLL_MAX = 8;

interface ProjectDrag {
  key: string;
  name: string;
  sessions: number;
  origin: number;
  slot: number;
  inside: boolean;
  visibleKeys: string[];
}

let activeProjectDrag: ProjectDrag | null = null;
let projectDragged = false;

function beginProjectDrag(
  e: PointerEvent,
  info: { key: string; name: string; sessions: number; visibleKeys: readonly string[] },
) {
  if (e.button !== 0 || !e.isPrimary || info.visibleKeys.length < 2) return;
  const origin = info.visibleKeys.indexOf(info.key);
  if (origin < 0) return;
  const start = { x: e.clientX, y: e.clientY };
  let ghost: HTMLElement | null = null;
  let scrollFrame = 0;
  let lastX = e.clientX;
  let lastY = e.clientY;
  projectDragged = false;

  const placeGhost = (x: number, y: number) => {
    if (!ghost) return;
    ghost.style.left = Math.max(8, Math.min(innerWidth - ghost.offsetWidth - 8, x + 14)) + 'px';
    ghost.style.top = Math.max(8, Math.min(innerHeight - ghost.offsetHeight - 8, y + 14)) + 'px';
  };

  const updateSlot = (x: number, y: number) => {
    if (!activeProjectDrag) return;
    const side = document.querySelector<HTMLElement>('.side');
    const sr = side?.getBoundingClientRect();
    const inside = !!sr && x >= sr.left && x <= sr.right && y >= sr.top && y <= sr.bottom;
    let slot = activeProjectDrag.origin;
    if (inside) {
      const rows = [...document.querySelectorAll<HTMLElement>('.tree > section.ws[data-order-key]')].map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, height: r.height };
      });
      slot = dropSlot(y, rows);
    }
    if (activeProjectDrag.slot !== slot || activeProjectDrag.inside !== inside) {
      activeProjectDrag = { ...activeProjectDrag, slot, inside };
      redraw();
    }
  };

  const stopEdgeScroll = () => {
    if (scrollFrame) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
    }
  };

  const tickEdgeScroll = () => {
    scrollFrame = 0;
    if (!activeProjectDrag?.inside) return;
    const tree = document.querySelector<HTMLElement>('.tree');
    if (!tree || tree.scrollHeight <= tree.clientHeight) return;
    const tr = tree.getBoundingClientRect();
    let delta = 0;
    if (lastY < tr.top + EDGE_SCROLL_BAND) {
      delta = -Math.max(2, Math.round(((tr.top + EDGE_SCROLL_BAND - lastY) / EDGE_SCROLL_BAND) * EDGE_SCROLL_MAX));
    } else if (lastY > tr.bottom - EDGE_SCROLL_BAND) {
      delta = Math.max(2, Math.round(((lastY - (tr.bottom - EDGE_SCROLL_BAND)) / EDGE_SCROLL_BAND) * EDGE_SCROLL_MAX));
    }
    if (!delta) return;
    const before = tree.scrollTop;
    tree.scrollTop += delta;
    if (tree.scrollTop !== before) {
      updateSlot(lastX, lastY);
      scrollFrame = requestAnimationFrame(tickEdgeScroll);
    }
  };

  const finish = (commit: boolean) => {
    stopEdgeScroll();
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onCancel);
    window.removeEventListener('keydown', onKey, true);
    ghost?.remove();
    ghost = null;
    document.body.classList.remove('dragging');
    const state = activeProjectDrag;
    activeProjectDrag = null;
    if (commit && state && state.inside && state.slot !== state.origin) {
      projectOrder.move(state.visibleKeys, state.key, state.slot);
    }
    if (state) redraw();
    setTimeout(() => { projectDragged = false; });
  };

  const onMove = (m: PointerEvent) => {
    lastX = m.clientX;
    lastY = m.clientY;
    if (!activeProjectDrag) {
      if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_THRESHOLD) return;
      projectDragged = true;
      activeProjectDrag = {
        key: info.key,
        name: info.name,
        sessions: info.sessions,
        origin,
        slot: origin,
        inside: true,
        visibleKeys: [...info.visibleKeys],
      };
      ghost = document.createElement('div');
      ghost.className = 'drag-ghost project-ghost';
      const title = document.createElement('b');
      title.textContent = info.name;
      ghost.append(title);
      if (info.sessions > 0) {
        const count = document.createElement('span');
        count.textContent = `${info.sessions} ${info.sessions === 1 ? 'session' : 'sessions'}`;
        ghost.append(count);
      }
      document.body.append(ghost);
      document.body.classList.add('dragging');
      placeGhost(m.clientX, m.clientY);
      redraw();
      return;
    }
    placeGhost(m.clientX, m.clientY);
    updateSlot(m.clientX, m.clientY);
    if (!scrollFrame) scrollFrame = requestAnimationFrame(tickEdgeScroll);
  };

  const onUp = (u: PointerEvent) => {
    lastX = u.clientX;
    lastY = u.clientY;
    if (activeProjectDrag) updateSlot(u.clientX, u.clientY);
    finish(true);
  };

  const onCancel = () => finish(false);

  const onKey = (k: KeyboardEvent) => {
    if (k.key !== 'Escape' || !activeProjectDrag) return;
    k.preventDefault();
    k.stopPropagation();
    finish(false);
  };

  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
}

function MachineRows({machine, project, flat, managing, rows, children}: {
  machine: ProjectMachine; project: string; flat: boolean; managing: boolean; rows: SidebarRow[]; children?: ComponentChildren;
}) {
  const to = destination(machine)!;
  const key = recordKey(project, machine.id);
  const folded = ui.folded.has(key);
  const seen = new Set<string>();
  const entries = machine.places.flatMap(place => {
    const word = folderWord(machine, place);
    const ids = place.sessions.map(s => s.terminal?.id ?? s.session?.terminal_id);
    for (const row of rows) {
      if (row.source !== place.target) continue;
      const id = terminalId(row.t);
      if (row.source === connectionTarget() && tabTargetOf(row.t, row.source) !== row.source) continue;
      const terminal = records.forTarget(place.target).terminals.get(id);
      // A linked local checkout shares the owner's layout, not its folder.
      if ((terminal?.project_id ?? ui.starting.get(row.t)?.project ?? row.project) !== place.project_id) continue;
      if (!terminal && !ui.starting.has(row.t) && !isRemoteTab(row.t)) continue;
      if (!ids.includes(id)) ids.push(id);
    }
    return ids.map(id => {
      if (!id || seen.has(recordKey(place.target, id))) return null;
      seen.add(recordKey(place.target, id));
      sidebarListed.add(recordKey(place.target, id));
      return <Session key={recordKey(place.target, id)} source={place.target} project={project}
        id={id} place={place} word={word} flat={managing} bg={layout(project).background.includes(terminalTabId(place.target,id))}/>;
    });
  });
  if (flat) return <>{entries}{children}</>;
  return <div class="machine-branch" data-machine={machine.id}>
    <div class="machine-line" data-removed={machine.removed || undefined}>
      <button type="button" class="machine-name" onClick={() => visitPlace(project, machine)}>
        <EnvironmentMark env={machine.environment}/>{machine.name}
        {machine.removed && <small>{machine.kind}</small>}
        {!machine.live && <MachineState machine={machine}/>}
      </button>
      {to.place.live && !ui.out.has(project) && <QuickStart project={project} destination={to.place}/>}
      {(seen.size > 0 || children) && <button type="button" class="fold" aria-expanded={!folded}
        aria-label={`${folded ? 'Show' : 'Hide'} the sessions on ${machine.name}`}
        onClick={() => { if (folded) ui.folded.delete(key); else ui.folded.add(key); redraw(); }}>
        <I n="chev"/>
      </button>}
    </div>
    <SessionRows folded={folded}>{entries}{children}</SessionRows>
  </div>;
}

function Workspace({ id, name, folder, loose = false, scratch = false, dock = false, members, orderKey, visibleKeys }: {
  id: string;
  name: string;
  folder?: string;
  loose?: boolean;
  scratch?: boolean;
  dock?: boolean;
  members?: Checkout[];
  orderKey?: string;
  visibleKeys?: readonly string[];
}) {
  const first = members?.[0];
  const foldKey = first && first.target !== LOCAL_TARGET ? memberKey(first) : id;
  const folded = ui.folded.has(foldKey);
  const wasOpen = useRef(false);
  useLayoutEffect(() => { wasOpen.current = !folded; }, [folded]);
  const sources = members?.map(m => ({ project: m.project_id, source: m.target })) ??
    (loose ? [id, LOOSE] : [id]).map(project => ({project, source: connectionTarget()}));
  if (first && loose) sources.push({ project: LOOSE, source: first.target });
  const localProject = !scratch && !loose
    ? (members?.find(m => m.target === LOCAL_TARGET)?.project_id ?? (connectionTarget() === LOCAL_TARGET ? id : undefined))
    : undefined;
  const linked = first && groupOf(first);
  const owner = linked && members?.find(m => m.target === linked.owner && m.project_id === linked.owner_project_id);
  const anchor = owner?.target === connectionTarget() ? owner : members?.find(m => m.target === connectionTarget());
  const machines = owner && anchor ? sidebarMachines(owner) : [];
  const managing = !!anchor && !!owner && ui.view === anchor.project_id &&
    L.selectedPane(layout(ui.view))?.active === L.PROJECT && managingProjects.has(ui.view);
  const flat = !machineLevels(machines, managing);
  const grouped = machines.length > 1 || (machines[0]?.places.filter(p => !p.sandbox).length ?? 0) > 1;
  const waiting = new Map<string,string>();
  if (folded) {
    for (const {project, source} of sources) {
      if (!pageLive(source)) continue;
      const slice = records.forTarget(source);
      for (const [tid, question] of waitingTerminals(source)) {
        const term = slice.terminals.get(tid);
        const target = source === connectionTarget() ? tabTargetOf(tid) : source;
        if ((term?.project_id ?? LOOSE) !== project || envStore.isTargetOffline(target) || envStore.isTargetReconnecting(target)) continue;
        const agent = slice.sessions.get(question.session_id ?? '')?.agent ?? term?.agent;
        waiting.set(recordKey(source,tid), agent ?? 'external');
      }
      for (const term of slice.terminals.values()) {
        const target = source === connectionTarget() ? tabTargetOf(term.id) : source;
        if ((term.project_id ?? LOOSE) !== project || envStore.isTargetOffline(target) || envStore.isTargetReconnecting(target)) continue;
        const agent = sessionOf(term.id, source)?.agent ?? term.agent;
        if (sidebarAttention(target, term.id, agent)?.tone === 'asks') {
          waiting.set(recordKey(source, term.id), agent ?? 'external');
        }
      }
    }
    if (localProject) {
      for (const sb of sandboxStore.forProject(localProject)) {
        if (sb.state !== 'running' || !pageLive(sb.id)) continue;
        const slice = records.forTarget(sb.id);
        for (const [tid, question] of waitingTerminals(sb.id)) {
          const term = slice.terminals.get(tid);
          const agent = slice.sessions.get(question.session_id ?? '')?.agent ?? term?.agent ?? sb.agent;
          waiting.set(recordKey(sb.id, tid), agent ?? 'external');
        }
        for (const term of slice.terminals.values()) {
          const agent = sessionOf(term.id, sb.id)?.agent ?? term.agent ?? sb.agent ?? undefined;
          if (sidebarAttention(sb.id, term.id, agent)?.tone === 'asks') {
            waiting.set(recordKey(sb.id, term.id), agent ?? 'external');
          }
        }
      }
    }
  }
  const allRows = sources.flatMap(({project, source}) => {
    const slice = records.forTarget(source), here = source === connectionTarget();
    const l = here ? layout(project) : L.normalize(slice.layouts.get(project)?.tree);
    const tabs = L.tabs(l).filter(t => !L.isEmptyTab(t) && t !== L.PROJECT && !t.startsWith('result:') && !t.startsWith('sandbox-diff:') && !L.isPageTab(t) && !slice.previews.has(t));
    if (!here) for (const t of slice.terminals.values()) {
      if ((t.project_id ?? LOOSE) === project && t.state === 'running' && !tabs.includes(t.id) && !l.background.includes(t.id)) tabs.push(t.id);
    }
    return [...tabs.map(t => ({t, project, source, bg: false})), ...l.background.map(t => ({t, project, source, bg: true}))];
  });
  const isSandboxRowTab = (r: typeof allRows[number]) => {
    const target = r.source === connectionTarget() ? tabTargetOf(r.t) : r.source;
    return target === SANDBOX_TARGET || envStore.isSandboxTarget(target);
  };
  const rows = allRows.filter(r => !isSandboxRowTab(r));
  const order = (r: typeof rows[number]) => {
    const target = r.source === connectionTarget() ? tabTargetOf(r.t) : r.source;
    if (envStore.isTargetOffline(target)) return 1.5;
    if (envStore.isTargetReconnecting(target)) return 1.6;
    if (envStore.missingAgents.has(recordKey(target, r.t))) return 1.7;
    if (sidebarAttention(target, r.t, sessionOf(r.t, r.source)?.agent)?.tone === 'asks') return 0;
    return ORDER[cue(r.t, r.source).s] ?? 9;
  };
  // What the sidebar lists, for Settings › Environments, which lists only what is not here (environments.ts).
  for (const r of rows) sidebarListed.add(recordKey(r.source === connectionTarget() ? tabTargetOf(r.t) : r.source, r.t));

  // Collect every sandbox row belonging to this local project: opening (before sandbox exists), running, and awaiting review.
  const sandboxRows: SandboxRowEntry[] = [];
  if (localProject) {
    const activeTab = ui.view === localProject ? L.selectedPane(layout(localProject))?.active : undefined;
    const projectLayout = layout(localProject);
    const layoutTabs = new Set(L.tabs(projectLayout));
    const layoutBg = new Set(projectLayout.background);
    // 1. Opening tabs before host.sandbox_start has created the sandbox record.
    for (const tab of envStore.remoteTabs.values()) {
      if (tab.project !== localProject || tab.target !== SANDBOX_TARGET) continue;
      sandboxRows.push({
        key: `sb-open:${tab.id}`,
        rowId: tab.id,
        project: localProject,
        tabId: tab.id,
        state: 'getting_ready',
        name: tab.title,
        agent: tab.agent,
        runtime: 'docker',
        selected: activeTab === tab.id,
        bg: false,
        closable: true,
        created: Number.MAX_SAFE_INTEGER,
        order: 3,
      });
    }
    // 2. Created sandboxes (running and awaiting_settle) from sandboxStore + any sandbox environment not yet in sandboxStore.
    const seenSandboxes = new Set<string>();
    const projectSandboxes = [...sandboxStore.forProject(localProject)];
    for (const env of envStore.environments) {
      if (env.sandbox && (!env.sandbox_machine || env.sandbox_machine === LOCAL_TARGET) && env.sandbox_project_id === localProject && !projectSandboxes.some(s => s.id === env.id)) {
        projectSandboxes.push({
          id: env.id,
          name: env.name,
          project_id: localProject,
          project_name: name,
          image: env.sandbox_image ?? '',
          runtime: env.hops.at(-1)?.kind === 'docker' ? (env.hops.at(-1) as { runtime: Runtime }).runtime : 'docker',
          network: env.sandbox_network ?? 'providers',
          network_label: '',
          container: env.hops.at(-1)?.kind === 'docker' ? (env.hops.at(-1) as { container: string }).container : '',
          state: 'running',
          branch: '',
          left_out: false,
          files: 0,
          insertions: 0,
          deletions: 0,
          created: 0,
        });
      }
    }
    for (const sb of projectSandboxes) {
      if (seenSandboxes.has(sb.id)) continue;
      seenSandboxes.add(sb.id);
      if (sb.state === 'awaiting_settle') {
        const diffTab = sandboxDiffTab(sb.id);
        sandboxRows.push({
          key: `sb-review:${sb.id}`,
          rowId: diffTab,
          project: localProject,
          sandboxId: sb.id,
          tabId: diffTab,
          state: 'awaiting_review',
          name: sandboxDisplayTitle(sb, undefined, sb.agent ? agentName(sb.agent) : undefined),
          agent: sb.agent ?? undefined,
          runtime: sb.runtime,
          selected: activeTab === diffTab,
          bg: false,
          closable: false,
          created: sb.created,
          order: 2,
          stopReason: sb.stop_reason,
          lowDiskDiscardBytes: sb.low_disk_discard_bytes,
        });
        continue;
      }
      // Running sandbox: gather live terminals from its secondary slice plus any single-slice tabs bound to sb.id.
      const slice = records.forTarget(sb.id);
      const termIds: string[] = [];
      // An agent's sign-in run by the New session menu is listed nowhere (sandbox-signin-menu.ts).
      let signIns = 0;
      for (const term of slice.terminals.values()) {
        if (isSignInTerminal(term)) signIns++;
        else if (!ui.stopping.has(term.id) && (term.state === 'running' || layoutTabs.has(term.id) || layoutBg.has(term.id))) termIds.push(term.id);
      }
      for (const r of allRows) {
        if (tabTargetOf(r.t) === sb.id && !isRemoteTab(r.t) && !termIds.includes(r.t)) {
          termIds.push(r.t);
        }
      }
      const remoteTab = [...envStore.remoteTabs.values()].find(t => t.target === sb.id);
      // While the menu signs its agent in, a sandbox is getting ready, and that is all it shows: in the window whose menu
      // does it, and in any other while the sign-in is all that ran there.
      if (!remoteTab && (signingInSandbox(sb.id) || (signIns > 0 && termIds.length === 0))) {
        sandboxRows.push({
          key: `sb-signin:${sb.id}`,
          rowId: sb.id,
          project: localProject,
          sandboxId: sb.id,
          state: 'getting_ready',
          name: sandboxDisplayTitle(sb, undefined, sb.agent ? agentName(sb.agent) : undefined),
          agent: sb.agent ?? undefined,
          runtime: sb.runtime,
          selected: false,
          bg: false,
          closable: false,
          created: sb.created,
          order: 3,
          inert: true,
        });
        continue;
      }
      const rollout = envStore.rollouts.get(sb.id);
      const preparing = envStore.preparing.has(sb.id)
        || !!remoteTab?.connecting
        || (!!rollout && rollout.phase !== 'ready' && rollout.phase !== 'failed');
      if (termIds.length > 0 && !preparing) {
        for (const tid of termIds) {
          sidebarListed.add(recordKey(sb.id, tid));
          const recTarget = recordTargetOf(tid);
          const s = sessionOf(tid, recTarget);
          const term = records.forTarget(recTarget).terminals.get(tid);
          const c = cue(tid, recTarget);
          const rawLabel = label(tid, recTarget);
          const liveTitle = rawLabel !== 'Terminal' ? rawLabel : undefined;
          const agent = s?.agent ?? term?.agent ?? sb.agent ?? undefined;
          sandboxRows.push({
            key: `sb-term:${sb.id}:${tid}`,
            rowId: tid,
            project: localProject,
            sandboxId: sb.id,
            termId: tid,
            state: 'running',
            name: sandboxDisplayTitle(sb, liveTitle, agent ? agentName(agent) : undefined),
            agent,
            runtime: sb.runtime,
            selected: activeTab === tid,
            bg: layoutBg.has(tid) && !layoutTabs.has(tid),
            closable: layoutTabs.has(tid) || layoutBg.has(tid),
            created: sb.created,
            order: c.s === 'asks' || sidebarAttention(sb.id, tid, agent)?.tone === 'asks' ? 0 : 1,
          });
        }
      } else {
        const missing = remoteTab ? envStore.missingAgentFor(sb.id, remoteTab.id) : undefined;
        const env = envStore.environmentById(sb.id);
        const stillStarting = preparing || (!missing && !pageLive(sb.id) && env?.state !== 'online');
        const agent = remoteTab?.agent ?? sb.agent ?? undefined;
        sandboxRows.push({
          key: `sb-wait:${sb.id}`,
          rowId: remoteTab?.id ?? sb.id,
          project: localProject,
          sandboxId: sb.id,
          tabId: remoteTab?.id,
          state: stillStarting ? 'getting_ready' : 'running',
          name: remoteTab && remoteTab.title !== 'Start session'
            ? remoteTab.title
            : sandboxDisplayTitle(sb, undefined, agent ? agentName(agent) : undefined),
          agent,
          runtime: sb.runtime,
          selected: !!remoteTab && activeTab === remoteTab.id,
          bg: false,
          closable: !!remoteTab,
          created: sb.created,
          order: stillStarting ? 3 : 1,
        });
      }
    }
    sandboxRows.sort((a, b) => a.order - b.order || a.created - b.created);
  }
  const selected = sources.some(m => m.source === connectionTarget() && m.project === ui.view);
  const member = anchor ?? members?.find(m => pageLive(m.target)) ?? first;
  const here = !member || member.target === connectionTarget();
  const activeId = member?.project_id ?? id;
  const out = here && ui.out.has(activeId);
  const sessions = sandboxRows.filter(entry => !grouped || !entry.termId || !machines.some(m =>
    m.places.some(p => p.sandbox && p.target === entry.sandboxId && p.sessions.some(s => s.terminal?.id === entry.termId))
  )).map(entry => <div class="session-fold" key={entry.key} data-insert={!machines.length && wasOpen.current || undefined}>
    <SandboxSessionRow entry={entry} />
  </div>);
  const sessionCount = machines.length ? machines.reduce((n, m) => n + m.places.reduce((total, p) => total + p.sessions.length, 0), 0) : rows.length + sandboxRows.length;
  const hasSessions = sessionCount > 0 || sessions.length > 0 || machines.length > 1;
  const canPop = here && !out && (!member || pageLive(member.target)) && !scratch && id !== LOOSE;
  const canClose = here && (!member || pageLive(member.target));
  const canReorder = !scratch && !dock && !!orderKey && !!visibleKeys && visibleKeys.length > 1;
  const endingKey = scratch ? scratchWorkspaceId() : activeId;
  const ending = countdowns.get(endingKey);
  const closingReq = ending?.request.kind === 'close-workspace' ? ending.request : undefined;
  const closing = !!closingReq;
  const [closeHint, setCloseHint] = useState(false);
  const closeBtn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (closing) setCloseHint(false);
  }, [closing]);
  const liveTerms = canClose ? runningInWorkspace(endingKey).length : 0;
  const liveSandboxes = canClose && !scratch ? runningSandboxesOf(activeId).length : 0;
  const liveWords = closeCountWords(liveTerms, liveSandboxes);
  const closeLabel = scratch
    ? (liveWords ? `End ${liveWords}` : 'Close Scratch')
    : (liveWords ? `Close and end ${liveWords}` : 'Close project');
  const endingWords = closingReq
    ? closeCountWords(Math.max(closingReq.total ?? 0, closingReq.busy.length), closingReq.sandboxes?.length ?? 0)
    : '';
  const menu: Item[] = !here ? [{ text: 'Open project', do: () => rowAction(member!.target, activeId, '', 'project') }] : out ? [
    { text: 'Show window', do: () => show(activeId) },
    '-' as const, { text: 'Close project', do: () => closeWorkspace(activeId) },
  ] : scratch ? [
    { text: 'New terminal', do: () => newTerminal(activeId) },
    '-' as const, { text: closeLabel, do: () => closeWorkspace(activeId) },
  ] : [
    { text: 'New terminal', do: () => newTerminal(activeId) },
    ...(id === LOOSE ? [] : agentStarts(activeId)),
    ...(id === LOOSE ? [] : [{ text: 'Open project in new window', ...(selected ? { key: '⇧⌘N' } : {}), do: () => popOut(activeId) }, '-' as const, { text: 'Close project', do: () => closeWorkspace(activeId) }]),
  ];
  return (
    <section class={`ws${scratch ? ' scratch' : ''}${dock ? ' dock' : ''}`} data-workspace={id} data-order-key={orderKey} data-environment={first?.target}>
      <div class={`row w${selected ? ' on' : ''}${out ? ' out' : ''}`} data-closing={closing || undefined} data-draggable={canReorder || undefined}
        onContextMenu={(e) => (!member || pageLive(member.target)) && popup(e, menu)}>
        <button type="button" class="name" title={folder} aria-current={selected ? 'page' : undefined} disabled={!!member && !pageLive(member.target)}
          onPointerDown={(e) => canReorder && beginProjectDrag(e, { key: orderKey!, name, sessions: sessionCount, visibleKeys: visibleKeys! })}
          onClick={() => {
            if (projectDragged) return;
            here ? showProject(activeId) : rowAction(member!.target, activeId, '', 'project');
          }}
          onKeyDown={(e) => {
            if (!canReorder || !e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
            const delta = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
            if (!delta) return;
            e.preventDefault();
            if (projectOrder.step(visibleKeys!, orderKey!, delta)) {
              const targetKey = orderKey!;
              requestAnimationFrame(() => {
                const btn = document.querySelector<HTMLElement>(`.tree > section.ws[data-order-key="${CSS.escape(targetKey)}"] > .row.w > .name`);
                btn?.focus({ preventScroll: true });
                btn?.closest('.ws')?.scrollIntoView({ block: 'nearest' });
              });
            }
          }}>
          {selected && <CellMark />}
          <span class="lbl">{name}</span>
          {out && <span class="mark"><I n="window" /></span>}
        </button>
        {waiting.size > 0 && <span class="project-wait" role="img" aria-label={waiting.size === 1 ? 'A terminal waits' : waiting.size + ' terminals wait'}>
          <Ring agent={waiting.values().next().value!} s="asks" tone="asks" size={20}/>{waiting.size > 1 && waiting.size}
        </span>}
        {(closing || canPop || canClose) && <span class="actions-here">
          {closing ? <span class="ends">{endingWords ? `Ends ${endingWords}` : 'Closing…'}</span> : <>
            {canPop && <ActionKey key="pop" square rank="quiet" type="button" class="pop" title="Open project in new window" aria-label="Open project in new window" onClick={() => popOut(activeId)}><I n="window" /></ActionKey>}
            {canClose && <>
              <ActionKey ref={closeBtn} key="close" square rank="quiet" type="button" class="close-project"
                aria-label={closeLabel}
                onPointerEnter={() => setCloseHint(true)}
                onPointerLeave={() => setCloseHint(false)}
                onPointerDown={() => setCloseHint(false)}
                onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setCloseHint(true); }}
                onBlur={() => setCloseHint(false)}
                onClick={() => closeWorkspace(activeId)}>
                <I n="x" />
              </ActionKey>
              <RowHint open={!closing && closeHint} anchor={() => closeBtn.current}>{closeLabel}</RowHint>
            </>}
          </>}
        </span>}
        {hasSessions && <button type="button" class="fold" aria-expanded={!folded} aria-label={`${folded ? 'Show' : 'Hide'} the sessions of ${name}`}
          onClick={() => (folded ? ui.folded.delete(foldKey) : ui.folded.add(foldKey), redraw())}>
          <I n="chev" />
        </button>}
      </div>
      <SessionRows folded={folded}>
        {grouped ? machines.map(machine =>
          <MachineRows key={machine.id} machine={machine} project={activeId} flat={flat} managing={managing} rows={rows}>
            {machine.id === LOCAL_TARGET && sessions.length ? sessions : null}
          </MachineRows>) : <>
          {rows.length > 0 && <OrderedSessions rows={rows} order={order} insert={wasOpen.current} />}
          {sessions}
        </>}
      </SessionRows>
    </section>
  );
}

/** An agent as Statistics names it; one the person added, by the name they gave it. */
const agentName = (agent: string) => {
  const maker = makerName(agent);
  return maker !== agent ? maker : records.agents.get(agent)?.name ?? agent;
};
// The last readings, so a foot shown again draws its rings at once while the next read is under way.
let lastLimits: AgentLimits[] | undefined;

/** The foot's one row as its parts measure (sidebar-foot.ts footFit): the width inside its padding less Settings and
 *  the gap before it. */
function measureFoot(foot: HTMLElement, rings: number): FootFit {
  const style = getComputedStyle(foot), gap = parseFloat(style.columnGap) || 0;
  const keys = foot.querySelector<HTMLElement>(':scope>.foot-keys');
  return footFit(rings, foot.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (keys ? keys.offsetWidth + gap : 0));
}

/** One row of a card, a row of Statistics' Limits panel (statistics.css .st-l3row, its cells .st-ell and .st-num, the
 *  meter of meter.tsx): the window's name, its meter, the share used, the reset; each in its own column. The week is
 *  the row the ring shows: its words stand in a heavier weight, the row keeps the same form. */
function CardRow({ l, name, week, agent }: { l: FootLimit; name?: ComponentChildren; week?: boolean; agent?: string }) {
  return <div class={'st-l3row fc-row' + (week ? ' fc-week' : '')} style={agent ? { '--c': ink(agent) } : undefined}>
    <span class="st-ell">{name ?? l.label}</span>
    <LimitMeter here={l.here ?? l.used} elsewhere={l.elsewhere}/>
    <span class="st-num">{l.percent}</span>
    <span class="st-num">{l.resets ?? ''}</span>
  </div>;
}

/** A small hover/focus hint for a row's icon key, using the foot-hint material in the top layer so the scrollable
 *  project list never clips it and the key itself never changes size or shifts its neighbours. */
function RowHint({ open, anchor, align = 'right', class: cls, children }: {
  open: boolean;
  anchor: () => HTMLElement | null;
  align?: 'left' | 'right';
  class?: string;
  children: ComponentChildren;
}) {
  const { box, mounted } = usePresence(open);
  useLayoutEffect(() => {
    const el = box.current;
    if (!open || !el) return;
    const at = anchor();
    if (!at) return;
    try { if (!el.matches(':popover-open')) el.showPopover(); } catch { /* An engine without popovers keeps it in place. */ }
    const a = at.getBoundingClientRect(), gap = parseFloat(getComputedStyle(el).getPropertyValue('--sp1')) || 4;
    const w = el.offsetWidth, h = el.offsetHeight;
    const x = align === 'left' ? a.left : a.right - w;
    el.style.left = Math.round(Math.max(gap, Math.min(x, innerWidth - w - gap))) + 'px';
    const above = a.top - gap - h;
    el.style.top = Math.round(above >= gap ? above : Math.min(innerHeight - h - gap, a.bottom + gap)) + 'px';
  });
  return mounted && <span ref={box} data-open={open || undefined} popover="manual" class={cls ? 'foot-hint row-hint ' + cls : 'foot-hint row-hint'} aria-hidden="true">{children}</span>;
}

/** A card over the workspace while the pointer or the keyboard is on its key: in the top layer (a manual popover, as
 *  the app's menus), so neither the sidebar's edge nor a pane, a terminal or a sheet drawn after it covers it. It stands
 *  above the foot at the foot's left inset, never over the ring it tells of, and inside the window at every width. Its
 *  width is the same for every agent, so it does not jump along the rings. It stays in place through both directions of the fade. */
function FootCard({ open, anchor, class: cls, style, children }: { open: boolean; anchor: () => HTMLElement | null; class: string; style?: Record<string, string>; children: ComponentChildren }) {
  const { box, mounted } = usePresence(open);
  useLayoutEffect(() => {
    const el = box.current;
    if (!open || !el) return;
    const at = anchor();
    if (!at) return;
    try { if (!el.matches(':popover-open')) el.showPopover(); } catch { /* An engine without popovers keeps it in place. */ }
    const a = at.getBoundingClientRect(), gap = parseFloat(getComputedStyle(el).getPropertyValue('--sp2')) || 8;
    el.style.left = Math.round(Math.max(gap, Math.min(a.left, innerWidth - el.offsetWidth - gap))) + 'px';
    el.style.top = Math.round(Math.max(gap, a.top - gap - el.offsetHeight)) + 'px';
  });
  return mounted && <div ref={box} data-open={open || undefined} popover="manual" class={'foot-card ' + cls} aria-hidden="true" style={style}>{children}</div>;
}

/** A ring's card, a small piece of Statistics' Limits panel: the maker's mark and the agent's name; one row for the week,
 *  then one for each other limit the service knows a figure for; and where the key leads. The rows stand in a group of
 *  their own, so an agent with more than one account can later give each account its group under a quiet line. */
function RingCard({ open, r, anchor }: { open: boolean; r: FootRing; anchor: () => HTMLElement | null }) {
  return <FootCard open={open} anchor={anchor} class="fc-lim" style={{ '--c': ink(r.agent) }}>
    <span class="fc-who"><Glyph agent={r.agent} size={16}/><b>{r.name}</b></span>
    {r.accounts ? r.accounts.map((a, i) => <div class="st-l3 fc-rows" key={a.key}>
      {/* Only with more than one account: a quiet line with the account's name, and "signed in" on the one this
          machine's agent is signed in to now. The account the ring shows comes first, its week heavier. */}
      <div class="fc-group"><span class="fc-acct">{a.name}</span>{(a.current || a.on.length > 0) && <span class="fc-in">{signedIn(a.current, a.on)}</span>}</div>
      {a.week && <CardRow l={a.week} week={i === 0}/>}
      {a.others.map(o => <CardRow l={o} key={o.label}/>)}
    </div>) : <div class="st-l3 fc-rows">
      <CardRow l={r.week} week/>
      {r.others.map(o => <CardRow l={o} key={o.label}/>)}
    </div>}
    <span class="fc-go">Opens Statistics</span>
  </FootCard>;
}

/** The "+N" key's card: one row per folded agent, its mark and name, its week's meter, share and reset. */
function MoreCard({ open, folded, anchor }: { open: boolean; folded: FootRing[]; anchor: () => HTMLElement | null }) {
  return <FootCard open={open} anchor={anchor} class="fc-lim fc-more">
    <div class="st-l3 fc-rows">
      {folded.map(r => <CardRow l={r.week} agent={r.agent} key={r.agent} name={<span class="fc-who"><Glyph agent={r.agent} size={14}/><span>{r.name}</span></span>}/>)}
    </div>
    <span class="fc-go">Opens Statistics</span>
  </FootCard>;
}

/** The sidebar's foot: one ring per agent with a weekly reading, filled to the share of its week used, and each the
 *  way into Statistics; Settings. A bar-chart key opens Statistics while no agent has a reading. The session rows above
 *  say which session waits: the foot does not repeat it. A new version's notice stands above the foot, never in its
 *  place. */
export function SidebarFoot() {
  const live = ui.ready && core.in;
  const reading = useUsageView(undefined, undefined, undefined, live);
  if (reading.view) lastLimits = reading.view.limits;
  const at = Date.now(), zone = -new Date(at).getTimezoneOffset(), limits = reading.view?.limits ?? lastLimits;
  // Every other online machine's limits join this core's (far-limits.ts): this machine's show at once, the others when
  // they answer.
  const far = useFarLimits(live && serves('usage.read'), records.glance?.usage ?? 0);
  const rings = live && serves('usage.read') ? footRings(limits && [...limits, ...far], at, zone, agentName) : [];
  // Before the first answer the foot cannot tell whether an agent has a reading: it draws no bar-chart key that would
  // leave again under the pointer a moment later.
  const statKey = live && serves('usage.read') && !rings.length && (limits !== undefined || reading.error !== undefined);
  // The rings are marked together while Statistics is the page in front, the way a selected row is.
  const shown = ui.view === 'statistics' ? 'page' as const : undefined;
  // One row at every width and count: measured before the first paint, and again when the foot's or its keys' width
  // changes.
  const foot = useRef<HTMLElement>(null);
  const [fit, setFit] = useState<FootFit | null>(null);
  const parts = rings.map(r => r.agent).join(' ');
  useLayoutEffect(() => {
    // With no rings there is nothing to fit. In particular, avoid a
    // synchronous layout on the first frame before usage has arrived.
    if (!rings.length) { setFit(null); return; }
    const el = foot.current;
    if (!el) return;
    const measure = () => setFit(was => {
      const next = measureFoot(el, rings.length);
      return was && was.close === next.close && was.shown === next.shown ? was : next;
    });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    for (const part of el.querySelectorAll(':scope>.foot-keys')) watch.observe(part);
    return () => watch.disconnect();
  }, [parts]);
  const size = fit?.close ? 20 : 22, drawn = fit ? rings.slice(0, fit.shown) : rings, folded = rings.slice(drawn.length);
  // A key's card is there while the pointer is on the key, or the keyboard's focus (not a click's) is in it.
  const [card, setCard] = useState<string | null>(null);
  const cardOn = (id: string) => ({
    onPointerEnter: () => setCard(id),
    onPointerLeave: () => setCard(was => was === id ? null : was),
    onFocusIn: (e: FocusEvent) => { if ((e.target as HTMLElement).matches(':focus-visible')) setCard(id); },
    onFocusOut: () => setCard(was => was === id ? null : was),
  });
  const limitsAt = () => foot.current?.querySelector<HTMLElement>(':scope>.foot-limits') ?? null;
  return <>
    {!page.error && core.in && notice() && <UpdateNotice/>}
    <footer class="side-foot" ref={foot} data-close={fit?.close || undefined}>
      {page.error ? <span class="foot-error-wrap">
        <span class="foot-error" tabIndex={0} aria-label={page.error} {...cardOn('foot-error')}>
          <Failed as="span">{page.error}</Failed>
        </span>
        <RowHint open={card === 'foot-error'} align="left" class="foot-error-hint"
          anchor={() => foot.current?.querySelector<HTMLElement>('.foot-error') ?? null}>{page.error}</RowHint>
        {ui.ready && <ActionKey square rank="quiet" type="button" class="foot-error-dismiss" aria-label="Dismiss error" onClick={() => clearError()}><I n="x" /></ActionKey>}
      </span> :
        !core.in ? <span role="status">Starting…</span> : <>
          {rings.length > 0 && <div class="foot-limits">{drawn.map(r =>
            <span class="foot-key" data-agent={r.agent} data-used={Math.round(r.used)} key={r.agent} {...cardOn(r.agent)}>
              <ActionKey square rank="quiet" aria-label={ringWords(r)} aria-current={shown} onClick={() => show('statistics')}>
                <Ring agent={r.agent} s="" size={size} used={r.used}/>
              </ActionKey>
              <RingCard open={card === r.agent} r={r} anchor={limitsAt}/>
            </span>)}
            {folded.length > 0 && <span class="foot-key foot-more" {...cardOn('+')}>
              <ActionKey rank="quiet" aria-label={foldLines(folded).join('; ') + '. Opens Statistics.'} aria-current={shown} onClick={() => show('statistics')}>{'+' + folded.length}</ActionKey>
              <MoreCard open={card === '+'} folded={folded} anchor={limitsAt}/>
            </span>}
          </div>}
        </>}
      <span class="foot-keys">
        {statKey && <span class="foot-key">
          <ActionKey square rank="quiet" aria-label="Statistics" aria-current={shown} onClick={() => show('statistics')}><StatisticsIcon/></ActionKey>
          <span class="foot-hint" aria-hidden="true">Statistics</span>
        </span>}
        <span class="foot-key foot-settings">
          <ActionKey square rank="quiet" disabled={!ui.ready} aria-label="Settings" title={'Settings ' + spell('⌘,')} onClick={() => command('settings')}><I n="sliders"/></ActionKey>
          <span class="foot-hint" aria-hidden="true">Settings<Key k="⌘,"/></span>
        </span>
      </span>
    </footer>
  </>;
}

// The sidebar's width (side-width.ts): the one the person dragged its edge to, kept for this window (the main window, or a
// project's own window), drawn between the smallest and the largest this window's width allows. It is set before the
// first paint and again as the window's width changes, so a narrower window pulls the sidebar in and a wider one gives
// the chosen width back. The window's grid, the sidebar that stands over a narrow window and its slide all read it. The
// smallest width grows with the large text size, and the sidebar with it when it stood at the smallest.
const keptAt = widthKey(ui.only);
let chosen = (() => { try { return readWidth(localStorage.getItem(keptAt)); } catch { return undefined; } })();
const scale = () => textScale(pref('text_size'));
const drawnWidth = () => sideWidth(chosen, innerWidth, scale());
const drawWidth = () => document.documentElement.style.setProperty('--side-w', drawnWidth() + 'px');
const keepWidth = () => {
  try { chosen === undefined ? localStorage.removeItem(keptAt) : localStorage.setItem(keptAt, String(chosen)); } catch { /* A page that may not keep anything keeps the width until it closes. */ }
};
drawWidth();
addEventListener('resize', drawWidth);

/** The edge between the sidebar and the workspace: dragged, the sidebar follows the pointer, which it keeps over a
 *  terminal or a page; the terminals keep their size until the edge is let go, then take the new one once. A double
 *  click gives back the default width. From the keyboard: the arrows a step, Home the smallest, End the largest. Hiding
 *  the sidebar is the sidebar key's, not the edge's: the edge stops at the smallest width. */
function SideEdge() {
  const set = (width: number | undefined) => { chosen = width; drawWidth(); keepWidth(); redraw(); };
  // A text size chosen since (Settings, in this window or another) moves the smallest width.
  useLayoutEffect(drawWidth);
  return <div class="side-edge" role="separator" tabIndex={0} aria-orientation="vertical" aria-controls="sidebar" aria-label="Sidebar width"
    aria-valuemin={sideMin(scale())} aria-valuemax={sideMax(innerWidth, scale())} aria-valuenow={drawnWidth()}
    title="Drag to change the sidebar's width; double-click for its usual width"
    onDblClick={() => set(undefined)}
    onKeyDown={(e) => {
      const width = keyWidth(e.key, drawnWidth(), innerWidth, scale());
      if (width === undefined) return;
      e.preventDefault();
      set(width);
    }}
    onPointerDown={(e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const el = e.currentTarget as HTMLElement, start = e.clientX, from = drawnWidth();
      el.setPointerCapture(e.pointerId);
      el.classList.add('held');
      document.body.dataset.resize = 'x';
      holdFits(true);
      const move = (m: PointerEvent) => {
        chosen = sideWidth(from + m.clientX - start, innerWidth, scale());
        drawWidth();
        el.setAttribute('aria-valuenow', String(chosen));
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        el.classList.remove('held');
        delete document.body.dataset.resize;
        holdFits(false);
        keepWidth();
        redraw();
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    }} />;
}

/** Menu opened by the sidebar head's "+" key: folder picker (⌘O), up to five recently closed projects the core still
 *  knows (reopened in their saved order), and starting a Scratch session in the New session sheet. */
function AddProjectMenu({ anchor, close }: { anchor: () => HTMLButtonElement | null; close: (restore: boolean) => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const recents = recentClosedProjects(5);
  useLayoutEffect(() => {
    const menu = panel.current;
    const trigger = anchor();
    if (!menu || !trigger) return;
    try { if (!menu.matches(':popover-open')) menu.showPopover(); } catch { /* ignore */ }
    const place = () => {
      const a = trigger.getBoundingClientRect();
      const { width, height } = sizeMenu(menu);
      menu.style.left = Math.round(Math.max(4, Math.min(a.left, innerWidth - width - 4))) + 'px';
      menu.style.top = Math.round(Math.max(4, Math.min(a.bottom + 4, innerHeight - height - 4))) + 'px';
    };
    place();
    menu.querySelector<HTMLButtonElement>('[role=menuitem]:enabled')?.focus({ preventScroll: true });
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!menu.contains(target) && !trigger.contains(target)) close(false);
    };
    const dismiss = () => close(true);
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
      try { if (menu.matches(':popover-open')) menu.hidePopover(); } catch { /* ignore */ }
    };
  }, []);
  const onKeyDown = (e: KeyboardEvent) => {
    const rows = [...(panel.current?.querySelectorAll<HTMLButtonElement>('[role=menuitem]:enabled') ?? [])];
    if (!rows.length) return;
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    const target = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1
      : e.key === 'ArrowDown' ? (index + 1) % rows.length
      : e.key === 'ArrowUp' ? (index + rows.length - 1) % rows.length : -1;
    if (target >= 0) rows[target]?.focus({ preventScroll: true });
    else if (e.key === 'Escape' || e.key === 'Tab') close(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div id="sidebar-add-menu" ref={panel} popover="manual" data-picker role="menu" aria-label="Add project" class="surface-menu side-add-menu" onKeyDown={onKeyDown}>
      <button type="button" role="menuitem" class="add-item" onClick={() => { close(false); open({ kind: 'open-workspace' }); }}>
        <span>Open a folder…</span><Key k="⌘O" />
      </button>
      {recents.length > 0 && <>
        <hr role="separator" />
        {recents.map((p) => (
          <button key={p.id} type="button" role="menuitem" class="add-recent" data-recent-project={p.id} title={p.folder}
            onClick={() => { close(false); void reopenWorkspace(p); }}>
            <span class="add-recent-name">{p.name}</span>
            <span class="add-recent-path">{shownPath(p.folder)}</span>
          </button>
        ))}
      </>}
      <hr role="separator" />
      <button type="button" role="menuitem" class="add-item" onClick={() => { close(false); openScratchSession(); }}>
        <span>Scratch session</span>
      </button>
    </div>
  );
}

export function Sidebar() {
  sidebarListed.clear();
  const [addOpen, setAddOpen] = useState(false);
  const addBtn = useRef<HTMLButtonElement>(null);
  const closeAddMenu = (restore: boolean) => {
    setAddOpen(false);
    if (restore) {
      addBtn.current?.focus({ preventScroll: true });
      requestAnimationFrame(() => addBtn.current?.focus({ preventScroll: true }));
    }
  };
  useEffect(() => { if (ui.sheet) setAddOpen(false); }, [ui.sheet]);
  const scratch = [...records.projects.values()].find((p) => p.kind === 'scratch');
  const scratchId = scratch?.id ?? LOOSE;
  const showScratch = hasScratchSessions() || countdowns.has(scratchId);
  const sidebarAction = ui.slide === 'out' ? 'Show sidebar' : 'Hide sidebar';
  const projectEntries = envStore.hasRemoteEnvironments() || membership.projects.length
    ? projectGroups().map((members) => {
      const first = members[0]!;
      return { key: groupOrderKey(members), id: first.project_id, name: first.name, folder: first.checkout, members };
    })
    : workspaces().filter((p) => p.kind === 'folder').map((p) => ({
      key: p.id, id: p.id, name: p.name, folder: p.folder, members: undefined as Checkout[] | undefined,
    }));
  const visibleKeys = projectEntries.map((entry) => entry.key);
  const drag = activeProjectDrag && visibleKeys.includes(activeProjectDrag.key) ? activeProjectDrag : null;
  const remaining = drag ? projectEntries.filter((entry) => entry.key !== drag.key) : projectEntries;
  const gapAt = drag ? Math.max(0, Math.min(remaining.length, drag.inside ? drag.slot : drag.origin)) : -1;
  const gapLands = !!drag && drag.inside && drag.slot !== drag.origin;
  const projectNodes: ComponentChildren[] = [];
  remaining.forEach((entry, index) => {
    if (index === gapAt) {
      projectNodes.push(<div key="__project-gap__" class={gapLands ? 'ws gaprow lands' : 'ws gaprow'} data-project-gap><span class="gapbox" /></div>);
    }
    projectNodes.push(
      <Workspace key={entry.key} id={entry.id} name={entry.name} folder={entry.folder} members={entry.members}
        orderKey={entry.key} visibleKeys={visibleKeys} />,
    );
  });
  if (drag && gapAt === remaining.length) {
    projectNodes.push(<div key="__project-gap__" class={gapLands ? 'ws gaprow lands' : 'ws gaprow'} data-project-gap><span class="gapbox" /></div>);
  }
  return (
    <aside class="side" id="sidebar" aria-label="Sidebar">
      <div class="side-top" data-tauri-drag-region>
        {!mac && <MenuButton run={command} />}
        <span class="side-brand" aria-hidden="true"><BrandMark size={16} /></span>
        <ActionKey ref={addBtn} rank="quiet" square type="button" class="ib side-add" title={tip('New project', '⌘O')} aria-label="New project"
          aria-haspopup="menu" aria-expanded={addOpen} aria-controls={addOpen ? 'sidebar-add-menu' : undefined}
          onClick={() => (addOpen ? closeAddMenu(true) : setAddOpen(true))}><I n="plus" /></ActionKey>
        {addOpen && <AddProjectMenu anchor={() => addBtn.current} close={closeAddMenu} />}
        <ActionKey rank="quiet" square type="button" class="ib" title={tip(sidebarAction, '⌃⌘S')} aria-label={sidebarAction} onMouseDown={keepTyping} onClick={() => command('sidebar')}><I n="sidebar" /></ActionKey>
      </div>
      <nav class="tree" aria-label="Projects">
        {projectNodes}
        {records.allRecords('projects').filter(({target,row}) => target !== connectionTarget() && !envStore.isSandboxTarget(target) && row.kind === 'scratch' &&
          [...records.forTarget(target).terminals.values()].some(t => t.project_id === row.id || t.project_id == null)).map(({target,row}) =>
          <Workspace key={recordKey(target,row.id)} id={row.id} name={row.name} loose scratch
            members={[{target, project_id:row.id, checkout:row.folder, name:row.name}]} />)}
      </nav>
      {showScratch && <Workspace key="scratch-dock" id={scratchId} name={scratch?.name ?? 'Scratch'} loose={!!scratch} scratch dock />}
      <SidebarFoot />
      <SideEdge />
    </aside>
  );
}