import { inventoryChanges, draftRoutes } from './session-updates.ts';
import { windowRevision } from '../page.ts';
import { Key as ActionKey, keyFace } from '../kit/key.tsx';
import { useDevPreview } from './dev-preview.tsx';
import { Loading } from '../signs/index.tsx';
import { LOCAL_TARGET, targetOf } from '../client.ts';
import { SessionComposer, openNewSession, sessionTabs } from './new-session.tsx';
import { Wordmark } from '../wordmark.tsx';
import { motionAllowed } from '../motion/timing.ts';
import { TideRoom } from './tide-room.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import { type TabPlace, emptyPlace, pageGenerations, unreadPages } from './places.ts';
import { projectOwner } from './project-members.ts';
import { hideBoard, machineName, machineTarget, placeInFocus, quickStart, quickStarts, restoreBoard, watchSelection } from './model.ts';
import { envStore } from './environments.ts';
import { isRemoteTab, tabTargetOf, terminalId } from './environments-live.ts';
import { MissingAgentPane, OpeningPane, RolloutPane, SignInPane } from './remote-pane.tsx';
import { SANDBOX_TARGET, isSandboxDiffTab, sandboxIdFromDiffTab, sandboxStore } from './sandbox.ts';
import { endSandbox } from './sandbox-live.ts';
import { SandboxDiffPane } from './sandbox-pane.tsx';
import { holdsOffers } from './strips.ts';
import { considerDrive } from './drive-strip.tsx';
import { considerSignIn } from './sandbox-signin.ts';
import {
  TabNoticeDock,
  collectTabNotices,
  noticesNeedAttention,
  noticesNeedOverflowCue,
  type TabNotice,
} from './tab-notices.tsx';
// A workspace on screen: panes placed from the layout tree, each a tab bar over its terminal, with an attention ring
// on the pane's edge while its agent or a waiting Align52 message needs the person, and every Align52 message carried
// as a key on its tab with details on demand; dividers that resize and balance; tabs that drag onto a terminal to share
// its space, or onto tabs to join them. Nothing sits above, under or over a terminal.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Answer, BrandMark, Glyph, I, keyIcon, Key, Seat } from '../ui.tsx';
import { tip } from '../keys.ts';
import { shownPath } from '../system.ts';
import * as L from './layout.ts';
import { type Item, popup } from './menu.ts';
import {
  LOOSE, projectWindowLabel, agentName, attach, call, closeTerminal, closeTab, lastSandboxTerminal, projectName, copy, countdowns, cue, details, fail, focusBoardArea, focusTerminal, keepInBackground, knownPageMeta, label, layout, newTerminal, offersResume, openPageTab, open, openRemoteShell, openSandboxDiff, paste,
  readSoon, recordTargetOf, records, rememberProjectPages, resumeSession, retryRemoteTab, runs, sessionOf, setLayout, show, store, startAgent, textSize, textSizeBy, thoughtOf, ui,
  homeLabel, moveToOpenWindow, moveToWindow, putBack, tabWindow, setUpAgent,
} from './model.ts';
import { COMMANDS } from '../keys.ts';
import { receipt } from './terminal-motion.ts';
import './terminal-motion.css';
import { TabEnding, hasTabEnding } from './countdown.tsx';
import { nextFrame } from '../frame.ts';
import { TerminalFind } from './terminal-find.tsx';
import { ResultPane } from './sheets.tsx';
import { Mark, StateSign } from '../kit/index.ts';
import { PageTabView } from '../pages/pane.tsx';
import { subscribeBoard, offersPageBoard, savedRun } from '../pages/board/wire.ts';
import { findBoardPage, toKitState } from '../pages/board/model.ts';
import { createWorkspacePromptBridge } from '../pages/person/index.ts';
import type { BoardPage } from '../../../core/proto/protocol.ts';
import { ProjectPage } from './project.tsx';
import { Preview, focusPreview, openedBy, previewMenu } from './preview.tsx';
import { engine, engines, flushFits, followFits, queueFit } from './terminal.ts';

export function agentStarts(project: string, into?: string): Item[] {
  return [...records.agents.values()].filter(runs).flatMap(agent => {
    const name = agentName(agent.id);
    const choices: Item[] = [{text: `New ${name} session`, do: () => void startAgent(project, agent.id, into)}];
    return choices;
  });
}
export function Machine({ target, small = false }: { target: string; small?: boolean }) {
  const env = envStore.environmentById(machineTarget(target)) ?? { id: target, hops: [] };
  return <span class={small ? 'env-tag machine' : 'machine'}>
    <EnvironmentMark env={env} size={small ? 14 : 16} /><span class="machine-name">{machineName(target)}</span>
  </span>;
}

/** Track the last board the person actually saw, even when no page tab is open. */
export function BoardKey({ project }: { project: string }) {
  const l = layout(project);
  const hidden = !!l.boardHidden;
  const front = L.selectedPane(l)?.active === L.PROJECT && ui.active && !ui.sheet;
  const watch = offersPageBoard() && !!records.projects.get(project)?.open && (hidden || front);
  const owner = projectOwner(project);
  const key = 'align52.boardSeen.' + owner.project_id + (owner.target === LOCAL_TARGET ? '' : '/' + owner.target);
  const [count, setCount] = useState(0);
  const lastSeen = useRef<Record<string, string> | null>(null);
  useLayoutEffect(() => {
    if (!watch) return;
    try {
      const saved = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (saved && typeof saved === 'object') lastSeen.current = saved;
    } catch { /* The in-memory record still works without storage. */ }
    return subscribeBoard(project, { onSnapshot: index => {
      const current = pageGenerations(index.pages);
      if (front || !lastSeen.current) {
        lastSeen.current = current;
        try { localStorage.setItem(key, JSON.stringify(current)); } catch { /* Keep this window's record. */ }
      }
      setCount(unreadPages(lastSeen.current, current));
    } });
  }, [project, key, watch, front]);
  if (!hidden) return null;
  return <ActionKey rank="quiet" class="board-key" title={tip('Show the board tab', '⌘U')}
    aria-label={count ? `Show Board, ${count} new or updated ${count === 1 ? 'page' : 'pages'}` : 'Show Board'}
    onClick={() => restoreBoard(project)}>
    <BrandMark size={16}/>Board{count > 0 && <><b>{count}</b><AttentionRing /></>}
  </ActionKey>;
}

export function QuickStart({ project, pane, destination }: { project: string; pane?: L.Pane; destination?: TabPlace }) {
  // A memoised strip key outlives the pane snapshot it was mounted with.
  // Read its current tab when the draft moves, even if the pane id stayed put.
  const currentPlace = () => destination ?? placeInFocus(project,
    pane && L.panes(layout(project)).find(p => p.id === pane.id));
  const place = currentPlace();
  const choices = quickStarts(project, place);
  const [, refresh] = useState(0);
  useLayoutEffect(() => {
    // The full list is read when the context menu opens. Only the
    // presence of the key and its hint are visible on the strip.
    const stop = inventoryChanges.listen(id => {
      if (id === place.target && Math.min(choices.length,2) !== Math.min(quickStarts(project,place).length,2)) refresh(n => n+1);
    });
    if (destination) return stop;
    const sync = () => {
      const next = currentPlace();
      if (next.target !== place.target || next.project_id !== place.project_id || next.checkout !== place.checkout)
        refresh(n => n+1);
    };
    const move = draftRoutes.listen(id => { if (id === project) sync(); });
    const select = watchSelection(sync);
    return () => { stop(); move(); select(); };
  },[project,pane,destination,place.target,place.project_id,place.checkout,choices.length]);
  const hint = useRef<HTMLDivElement>(null);
  const label = 'New terminal on ' + machineName(place.target);
  const hide = () => hint.current?.hidePopover();
  const reveal = (e: Event) => {
    const el = hint.current;
    if (!el || document.documentElement.classList.contains('system-menu-open')) return;
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    el.showPopover();
    const width = el.offsetWidth, height = el.offsetHeight;
    el.style.left = Math.max(4, Math.min(destination ? rect.right - width : rect.left - 80, innerWidth - width - 4)) + 'px';
    el.style.top = Math.min(rect.bottom + (destination ? 12 : 16), innerHeight - height - 4) + 'px';
  };
  const menu = (e: Event) => {
    hide();
    popup(e, quickStarts(project, place).map(agent => ({
      text: agent ? `New ${agentName(agent, place.target)} session` : 'New terminal',
      key: agent || destination ? undefined : '⌘T',
      mark: agent || 'terminal',
      do: () => agent && !destination && sessionTabs ? openNewSession(place, pane?.id, agent) : void quickStart(project, pane?.id, agent, destination),
    })), e.currentTarget as Element, 'quick-start');
  };
  if (!choices.length) return null;
  return <>
    <button {...keyFace(destination ? "machine-add ib" : "tab-add ib","quiet","square")} aria-label={label} aria-haspopup="menu"
      aria-description={destination ? (choices.length > 1 ? 'Right click for agents' : undefined) : choices.length > 1 ? tip('Right click for agents', '⌘T') : '⌘T'}
      onPointerEnter={reveal} onPointerLeave={hide} onBlur={hide}
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) reveal(e); }}
      onClick={() => { hide(); void quickStart(project, pane?.id, '', destination); }} onContextMenu={menu}
      onKeyDown={e => { if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) menu(e); }}>
      {keyIcon('plus')}
    </button>
    <div popover="manual" ref={hint} role="tooltip" class="quick-hint">
      <b>{label}</b>{!destination && <Key k="⌘T"/>}{choices.length > 1 && <span>Right click for agents</span>}
    </div>
  </>;
}

function EmptyPane({ project, pane, focused }: { project: string; pane: L.Pane; focused: boolean }) {
  const place = placeInFocus(project, pane);
  const choices = quickStarts(project, place);
  const targets = [machineTarget(place.target), place.target];
  const unavailable = targets.some(t => envStore.isTargetReconnecting(t)) ? 'Reconnecting'
    : targets.some(t => envStore.isTargetOffline(t)) ? 'Offline' : 'Folder unavailable';
  return <TideRoom active={focused && ui.active} motion={motionAllowed()}>
    <section class="empty-window empty-pane" role="tabpanel">
      <Wordmark />
      <div class="launch-keys">
        {!choices.length && <span class="launch-state" role="status">
          <I n="term" />{unavailable}
        </span>}
        {choices.map(agent => <ActionKey key={agent} centered class="launch" onClick={() => void quickStart(project, pane.id, agent)}>
          {agent ? <Glyph agent={agent} size={20} /> : <I n="term" />}
          {agent ? agentName(agent, place.target) : 'New terminal'}
          {!agent && <Key k="⌘T" />}
        </ActionKey>)}
      </div>
    </section>
  </TideRoom>;
}

/** A tab's name in a menu entry: its first words. */
const named = (id: string) => firstWords(label(id), 28);

/** The way a tab leaves its window, and, in a tab window, the way back: “Move <tab> to new window”, with its key for the
 *  tab in front; “Move <tab> back to main window”. A tab alone in its tab window only goes back. */
function windowItems(project: string, id: string): Item[] {
  const l = layout(project), front = L.selectedPane(l)?.active === id;
  const out: Item[] = tabWindow && L.tabs(l).length === 1 ? [] : [{ text: `Move ${named(id)} to new window`, ...(front ? { key: COMMANDS['pop-tab'] } : {}), do: () => moveToWindow(project, id) }];
  if (tabWindow) out.push({ text: `Move ${named(id)} back to main window`, do: () => putBack(project, id) });
  return project === LOOSE ? [] : out;
}

/** What a tab offers on a right-click: the pane's commands, from the menu and the keys as well. */
function tabMenu(project: string, id: string): Item[] {
  const target = tabTargetOf(id);
  const recTarget = recordTargetOf(id);
  const t = records.forTarget(recTarget).terminals.get(terminalId(id)), shows = records.previews.get(id);
  const several = L.panes(layout(project)).length > 1;
  const move: Item[] = [...(several ? [{ text:'Move tab to…', do:()=>open({kind:'move',project,id}) }] : []), ...windowItems(project, id)];
  if (id.startsWith('result:')) return [...move, {text:'Close result tab',key:'⌘W',do:()=>closeTab(project,id)}];
  if (isSandboxDiffTab(id)) return [...move, {text:'Close diff tab',key:'⌘W',do:()=>closeTab(project,id)}];
  if (L.isPageTab(id)) {
    const address = L.pageTabAddress(id);
    const l = layout(project);
    const home = L.paneOf(l, id);
    const canSplitTab = Boolean(home && home.tabs.length > 1);
    const area = address.includes('/') ? address.slice(0, address.indexOf('/')) : undefined;
    return [
      { text: 'Copy page name', do: () => void createWorkspacePromptBridge(project).writeClipboard(address).catch(fail) },
      ...(area ? [{ text: `Show ${area} on board`, do: () => focusBoardArea(project, area) }] : [{ text: 'Show on board', do: () => restoreBoard(project) }]),
      ...(canSplitTab ? [
        '-' as const,
        { text: 'Split right', key: '⌘D', do: () => setLayout(project, (cur) => { const p = L.paneOf(cur, id); return p ? L.split(cur, p.id, 'x', id) : cur; }) },
        { text: 'Split down', key: '⇧⌘D', do: () => setLayout(project, (cur) => { const p = L.paneOf(cur, id); return p ? L.split(cur, p.id, 'y', id) : cur; }) },
      ] : []),
      ...(move.length ? ['-' as const, ...move] : []),
      '-',
      { text: 'Close tab', key: '⌘W', do: () => closeTab(project, id) },
    ];
  }
  if (id === L.PROJECT) return [{ text: 'Hide the board tab', key: '⌘U', do: () => hideBoard(project) }];
  if (L.isEmptyTab(id)) return [{ text: 'Close tab', key: '⌘W', do: () => closeTab(project, id) }];
  if (shows) return previewMenu(project, shows, several, () => open({ kind: 'move', project, id }), windowItems(project, id));
  const s = sessionOf(id, recTarget);
  // A terminal whose process has gone offers only the tab's own entries: nothing is left to find in, paste into or size.
  const running = t?.state === 'running';
  const live = running && !ui.stopping.has(id);
  const resumable = offersResume(s, recTarget);
  const liveSandbox = envStore.isSandboxTarget(target) && sandboxStore.byId(target)?.state === 'running';
  return [
    ...(resumable ? [{ text: 'Resume session', do: () => void resumeSession(s!.id) }] : []),
    ...(s ? [{ text: 'Session details', key: '⌘I', do: () => void details(id) }, '-' as const] : []),
    ...(running ? [
      { text: 'Find in terminal', key: '⌘F', do: () => open({ kind: 'find', id }) },
      { text: 'Copy', key: '⌘C', do: () => void copy(id), off: !engines.get(id)?.term.hasSelection() },
      { text: 'Paste', key: '⌘V', do: () => void paste(id) },
      '-' as const,
      { text: 'Increase terminal text size', key: '⌘=', do: () => textSizeBy(id, 1) },
      { text: 'Decrease terminal text size', key: '⌘-', do: () => textSizeBy(id, -1) },
      { text: 'Reset terminal text size', key: '⌘0', do: () => textSizeBy(id, 0) },
      { text: 'Release mouse capture', do: () => engines.get(id)?.release() },
      '-' as const,
    ] : []),
    ...move,
    ...(live ? [
      { text: 'Move to sidebar', do: () => keepInBackground(project, id) },
      { text: 'Stop session', do: () => closeTerminal(project, id, 'stop') },
    ] : []),
    ...(liveSandbox ? [{ text: 'End sandbox', do: () => void endSandbox(target, (p, diffTab) => openSandboxDiff(p, diffTab)).catch(fail) }] : []),
    ...(!liveSandbox || !lastSandboxTerminal(id) ? [{ text: 'Close tab', key: '⌘W', do: () => closeTab(project, id) }] : []),
  ];
}

export function Deck({ project, side }: { project: string; side: boolean }) {
  const [, refresh] = useState(0);
  useLayoutEffect(() => watchSelection(() => refresh(n => n+1)), []);
  const l = layout(project);
  const area = useRef<HTMLDivElement>(null);
  // Measured before a pane is drawn: a terminal is opened at the size its pane has, and a pane with no size yet
  // would be measured as no room at all (terminal.ts FLOOR).
  // A single draft fills its parent. There are no split coordinates or
  // terminal cell counts to update as the window changes width.
  const fluid = !!l.tree && L.isPane(l.tree) && L.isEmptyTab(l.tree.active ?? '');
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    if (fluid && size) return;
    const take = (w: number, h: number) => setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
    // “The workspace”. WebKit can suspend animation frames in a covered native
    // window. Measure the deck on window resize as well as changes inside it.
    const measure = () => take(area.current!.clientWidth, area.current!.clientHeight);
    // A changed sidebar column replaces the resize listener during resize.
    // Read the new grid here, also when leaving a fluid draft whose last
    // measured size may belong to a different window width.
    measure();
    if (fluid) return;
    // setSize writes pane dimensions, including the observed xterm viewports.
    // Never do that in the deck observer's delivery, even via a Preact redraw.
    const remeasure = nextFrame(measure);
    const observer = new ResizeObserver(remeasure);
    observer.observe(area.current!);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); remeasure.cancel(); window.removeEventListener('resize', measure); };
  }, [side, fluid, document.documentElement.dataset.text]);
  const g = L.geometry(l, size?.w ?? 0, size?.h ?? 0);
  const all = size ? L.panes(l) : [];
  const hasPageTabs = L.tabs(l).some(L.isPageTab);
  const [boardPages, setBoardPages] = useState<BoardPage[]>();
  const projectOpen = !!records.projects.get(project)?.open;
  const watchPages = !!size && offersPageBoard() && hasPageTabs && projectOpen;
  useEffect(() => {
    if (!watchPages) return;
    return subscribeBoard(project, {onSnapshot: index => {
      rememberProjectPages(project, index.pages);
      setBoardPages(index.pages);
      const currentLayout = layout(project);
      const missing = L.tabs(currentLayout).filter(t => L.isPageTab(t) && !findBoardPage(index.pages, L.pageTabAddress(t)));
      if (missing.length) {
        setLayout(project, (cur) => missing.reduce((acc, t) => L.close(acc, t), cur));
      }
    }});
  }, [project, watchPages]);
  return (
    <div class="deck" ref={area}>
      {!l.tree && (
        <div class="deck-empty">
          <span data-keys="window"><Answer k="⌘T" label="New terminal" onClick={() => newTerminal(project)} /></span>
        </div>
      )}
      {all.map((pane, i) => <Pane key={pane.id} project={project} pane={pane} boardPages={boardPages} index={i} sizes={g.panes} focused={pane.id === l.selected || all.length === 1} />)}
      {g.dividers.map((d) => <Divider key={d.id} project={project} d={d} />)}
    </div>
  );
}

// Scroll only the tab list. scrollIntoView also moves clipped ancestors in WebKit.
function revealTab(tab: Element) {
  const strip = tab.parentElement!;
  const view = strip.getBoundingClientRect(), box = tab.getBoundingClientRect();
  if (box.left < view.left) strip.scrollLeft += box.left - view.left;
  else if (box.right > view.right) strip.scrollLeft += box.right - view.right;
}

function Pane({ project, pane, index, sizes, focused, boardPages }: { boardPages?: BoardPage[]; project: string; pane: L.Pane; index: number; sizes: ReadonlyMap<string,L.Rect>; focused: boolean }) {
  const rect = sizes.get(pane.id);
  const tabs = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const devPreview = useDevPreview();
  const refreshRun = useMemo(() => savedRun(project), [project]);
  const id = pane.active;
  // A detached iframe loses its browsing context. Keep only the Project
  // tab that has actually been shown, for the lifetime of this deck.
  const visited = useRef(false);
  if (!pane.tabs.includes(L.PROJECT)) visited.current = false;
  else if (id === L.PROJECT && rect) visited.current = true;
  // A tab is a terminal or a preview (preview.tsx): a preview is drawn in the terminals' place while it is in front.
  const shows = id ? records.previews.get(id) : undefined;
  const recTarget = id ? recordTargetOf(id) : projectOwner(project).target;
  const s = id ? sessionOf(id, recTarget) : undefined;
  // The tabs' terminals live in this surface: moved here, never rebuilt; only the active one shows.
  useLayoutEffect(() => {
    // A terminal that left this pane (to the background, or closed) leaves its surface too.
    for (const el of [...surface.current!.children]) {
      const owner = [...engines].find(([, e]) => e.element === el)?.[0];
      if (owner && !pane.tabs.includes(owner)) el.remove();
    }
    for (const tab of pane.tabs) {
      if (tab === L.PROJECT || L.isEmptyTab(tab) || tab.startsWith('result:') || isSandboxDiffTab(tab) || L.isPageTab(tab) || records.previews.has(tab) || isRemoteTab(tab)) continue;
      const size = textSize(tab);
      const e = engine(tab, size);
      if (e.element.parentElement !== surface.current) surface.current!.append(e.element);
      e.element.hidden = tab !== pane.active;
      if (e.size !== size) e.setSize(size);
      if (e.exited && records.forTarget(recordTargetOf(tab)).terminals.get(terminalId(tab))?.state === 'running') e.detach();
      if (!e.attached) void attach(tab);
      if (tab === pane.active) queueFit(e);
    }
  });
  // Reveal on selection and reorder. A newly arrived title or Asks can also
  // move the active tab. The observer only scrolls, never sizes the pane.
  useLayoutEffect(() => {
    const strip = tabs.current!, tab = strip.querySelector('.tabw.on');
    if (!tab) return;
    const reveal = () => revealTab(tab);
    // A close, a pointer selection and a layout from another window can
    // all move the active tab without focusing the strip. Reveal after the
    // pending row and focus updates, before paint or another command.
    queueMicrotask(() => { if (tab.isConnected && tab.classList.contains('on')) reveal(); });
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    for (const item of strip.children) observer.observe(item);
    return () => observer.disconnect();
  }, [id, pane.tabs.join('\n')]);
  const select = (event?: Event) => {
    // Package 31. Acting on a countdown, tab notice key, or tab cross keeps the person's selected pane.
    if (event?.target instanceof Element && event.target.closest('[data-ending], .tabw>.x, .tab-key, .tab-notice-menu')) return;
    const l = layout(project);
    if (l.selected !== pane.id) setLayout(project, (cur) => L.select(cur, pane.id));
  };
  // A result shown in the selected pane of the window in use is read.
  const th = thoughtOf(s, recTarget);
  const viewed = id?.startsWith('result:') ? records.thoughts.get(id.slice(7)) : th;
  useEffect(() => focused && !ui.sheet ? readSoon(viewed) : undefined, [focused, viewed?.id, viewed?.read, viewed?.status, ui.active, ui.sheet]);
  const empty = !!id && L.isEmptyTab(id);
  const style = rect && sizes.size === 1 && L.isPane(layout(project).tree!) ? { left:0, top:0, width:'100%', height:'100%' }
    : rect ? { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' } : undefined;
  const isSpecialTab = empty || !!shows || id === L.PROJECT || !!id?.startsWith('result:') || (!!id && (isSandboxDiffTab(id) || L.isPageTab(id)));
  const paneTarget = id && !isSpecialTab ? tabTargetOf(id) : LOCAL_TARGET;
  const remoteTab = id && !isSpecialTab ? envStore.remoteTabById(id) : undefined;
  const activePrompt = paneTarget !== LOCAL_TARGET ? envStore.prompts.get(paneTarget) : undefined;
  const activeMissing = id && paneTarget !== LOCAL_TARGET ? envStore.missingAgentFor(paneTarget, id) : undefined;
  const activeRollout = paneTarget !== LOCAL_TARGET ? envStore.rollouts.get(paneTarget) : undefined;
  const showPrompt = !!activePrompt && (remoteTab?.connecting || focused);
  const showMissing = !showPrompt && !!activeMissing;
  const showRollout = !showPrompt && !showMissing && !!activeRollout
    && (activeRollout.showSteps || activeRollout.phase === 'failed')
    && (!!remoteTab?.connecting || activeRollout.phase !== 'ready' || !engines.get(id ?? '')?.attached);
  // A sandbox being started has no environment yet: its tab shows the start's stages from `envStore.opening`.
  const showOpening = !!id && !!remoteTab && envStore.opening.has(id);
  const showWarmConnecting = !showOpening && !showPrompt && !showMissing && !showRollout && !!remoteTab?.connecting;
  const reconnecting = !isSpecialTab && !showPrompt && !showMissing && !showRollout && !showOpening &&
    [paneTarget, machineTarget(paneTarget)].some(target => envStore.isTargetReconnecting(target));
  const hasRemotePane = showOpening || showPrompt || showMissing || showRollout || showWarmConnecting || reconnecting;
  // Offers and notices wait while the pane shows no terminal or that its environment connects (strips.ts).
  const held = holdsOffers({ special: isSpecialTab, remote: hasRemotePane });
  // A new project on a Windows drive of a WSL environment is told so on its active tab (drive-notice.ts).
  const address = placeInFocus(project, pane);
  useEffect(() => { if (focused && !held) considerDrive(address); }, [focused, held, address.target, address.project_id, address.checkout]);
  // A sandbox whose start made or did without its agent's kept sign-in says so once its terminal shows (sandbox-signin.ts).
  const sandboxHere = !held && paneTarget !== LOCAL_TARGET && !!envStore.environmentById(paneTarget)?.sandbox;
  useEffect(() => { if (focused && sandboxHere) considerSignIn(paneTarget); }, [focused, sandboxHere, paneTarget]);

  const sidebarVisible = ui.sidebar && !ui.narrow && !ui.only;
  const noticesByTab = new Map<string, TabNotice[]>();
  for (const tab of pane.tabs) {
    noticesByTab.set(
      tab,
      L.isEmptyTab(tab) ? [] : collectTabNotices({
        project,
        pane,
        id: tab,
        active: pane.active === tab,
        focused,
        sidebarVisible,
        devServers: devPreview.info?.servers,
        onOpenPreview: devPreview.open,
      }),
    );
  }
  const activeNotices = id ? noticesByTab.get(id) ?? [] : [];
  const asking = (!isSpecialTab && !hasRemotePane
    && !envStore.isTargetOffline(paneTarget) && !envStore.isTargetReconnecting(paneTarget)
    && !!id && cue(id, recTarget).s === 'asks')
    || noticesNeedAttention(activeNotices);

  // When the tab strip scrolls and an off-screen tab holds a waiting message, tint the overflow cue on that side.
  const [attnMore, setAttnMore] = useState('');
  const attnSig = pane.tabs
    .map((tab) => {
      const list = noticesByTab.get(tab) ?? [];
      const term = !L.isEmptyTab(tab) && !records.previews.has(tab) && tab !== L.PROJECT && !tab.startsWith('result:') && !isSandboxDiffTab(tab) && !L.isPageTab(tab);
      const asks = term && !isRemoteTab(tab) && cue(tab, recordTargetOf(tab)).s === 'asks';
      return asks || noticesNeedOverflowCue(list) || (term && hasTabEnding(tab)) ? '1' : '0';
    })
    .join('');
  useLayoutEffect(() => {
    const strip = tabs.current;
    if (!strip) return;
    const measure = () => {
      if (strip.scrollWidth <= strip.clientWidth + 1) {
        setAttnMore((was) => (was ? '' : was));
        return;
      }
      const view = strip.getBoundingClientRect();
      const canLeft = strip.scrollLeft > 1;
      const canRight = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
      let left = false;
      let right = false;
      for (const el of strip.querySelectorAll<HTMLElement>('.tabw[data-tab-attn]')) {
        const box = el.getBoundingClientRect();
        if (canLeft && box.left < view.left - 4) left = true;
        if (canRight && box.right > view.right + 4) right = true;
      }
      const next = [left ? 'left' : '', right ? 'right' : ''].filter(Boolean).join(' ');
      setAttnMore((was) => (was === next ? was : next));
    };
    // A notice can change without resizing a single title.
    queueMicrotask(() => { if (tabs.current === strip) measure(); });
    strip.addEventListener('scroll', measure, { passive: true });
    const observer = new ResizeObserver(measure);
    observer.observe(strip);
    for (const item of strip.children) observer.observe(item);
    return () => {
      strip.removeEventListener('scroll', measure);
      observer.disconnect();
    };
  }, [pane.tabs.join('\n'), attnSig, id]);

  // A tab owns its live keyboard order (looked up on arrow presses).
  // Keep the other titles and marks when just the selection changes.
  const titles = useMemo(() => new Map<string,{active:boolean; node:preact.VNode}>(),
    [windowRevision, project, pane.id, boardPages, devPreview.info, focused]);
  const quickStartKey = useMemo(() => <QuickStart project={project} pane={pane} />,
    [windowRevision,project,pane.id]);
  const openEnvChooser = () => {
    const btn = document.querySelector<HTMLButtonElement>('.bar .newt:enabled');
    if (btn) btn.click();
    else open({ kind: 'settings', at: 'environments' });
  };
  return (
    <section class={`pane${focused ? ' focus' : ''}`} hidden={!rect} style={style} data-pane={pane.id} aria-label={`Pane ${index + 1}`}
      onPointerDownCapture={(e) => {
        if ((e.target as Element).closest('[data-window-key]') && document.activeElement?.closest('.xterm')) return;
        select(e);
      }} onFocusIn={select}>
      <div class="tabs" data-attn-more={attnMore || undefined}>
        <div class="tab-strip" ref={tabs} role="tablist" aria-label={`Pane ${index + 1}`}>
          {pane.tabs.map(tab => {
            const active = tab === id;
            const cached = titles.get(tab);
            const notices = noticesByTab.get(tab) ?? [];
            // A title carrying a dock must also update when its last
            // notice goes away, including a change of active tab.
            const plain = !notices.length && !hasTabEnding(tab);
            if (plain && cached?.active === active) return cached.node;
            const node = <Tab key={tab} project={project} pane={pane} id={tab} boardPages={boardPages} notices={notices} />;
            if (plain) titles.set(tab,{active,node});
            else titles.delete(tab);
            return node;
          })}
        </div>
        {(!empty || sessionTabs) && quickStartKey}
        <span class="tab-fill" aria-hidden="true" />
      </div>
      <div class="surface" ref={surface} role="tabpanel" hidden={isSpecialTab || hasRemotePane} />
      {empty && (sessionTabs ? <TideRoom kind="draft" active={focused && ui.active} motion={motionAllowed()}>
        <SessionComposer key={id} tab={{id, project, pane, focused}} close={() => closeTab(project, id)}/>
      </TideRoom> : <EmptyPane project={project} pane={pane} focused={focused} />)}
      {asking && <AttentionRing />}
      {showPrompt && activePrompt && <SignInPane prompt={activePrompt} />}
      {showMissing && activeMissing && (
        <MissingAgentPane
          key={activeMissing.id}
          info={activeMissing}
          onOpenShell={() => openRemoteShell(activeMissing.target, activeMissing.id, activeMissing.project)}
          onSetUp={() => setUpAgent(activeMissing)}
        />
      )}
      {showRollout && activeRollout && id && (
        <RolloutPane
          rollout={activeRollout}
          onRetry={() => void retryRemoteTab(activeRollout.target, id).catch(fail)}
          onChooseEnvironment={openEnvChooser}
        />
      )}
      {showOpening && id && <OpeningPane tab={id} />}
      {reconnecting && <div class="rt-pane rt-connecting rt-reconnecting" role="status">
        <Loading label="Reconnecting" />Reconnecting
      </div>}
      {!reconnecting && showWarmConnecting && <div class="rt-pane rt-connecting"><Loading label="Connecting" /></div>}
      {id && ui.find === id && <TerminalFind key={id} id={id} />}
      {id?.startsWith('result:') && <ResultPane key={id} id={id.slice(7)}/>}
      {id && isSandboxDiffTab(id) && <SandboxDiffPane key={id} id={sandboxIdFromDiffTab(id)} onClose={() => closeTab(project, id)} />}
      {visited.current && <div style={{display:'contents'}} hidden={id !== L.PROJECT || !rect} data-board-tab>
        <ProjectPage project={project} />
      </div>}
      {id && L.isPageTab(id) && (
        <PageTabView
          key={id}
          project={project}
          projectName={projectName(project)}
          address={L.pageTabAddress(id)}
          page={boardPages ? findBoardPage(boardPages, L.pageTabAddress(id)) : undefined}
          onRefreshRun={refreshRun}
          focused={focused && !!rect}
          onOpenPage={(address) => openPageTab(project, address)}
          onArea={(area) => focusBoardArea(project, area)}
          onClose={() => closeTab(project, id)}
        />
      )}
      {shows && <Preview key={shows.id} p={shows} project={project} select={select} />}
    </section>
  );
}

const ATTN_CORNER = 'M1 1h2v2h-2ZM3 1h2v2h-2ZM5 1h2v2h-2ZM7 1h2v2h-2ZM9 1h2v2h-2ZM11 1h2v2h-2ZM13 1h2v2h-2ZM15 1h2v2h-2ZM17 1h2v2h-2ZM19 1h2v2h-2ZM23 1h2v2h-2ZM25 1h2v2h-2ZM29 1h2v2h-2ZM33 1h2v2h-2ZM39 1h2v2h-2ZM45 1h2v2h-2ZM1 3h2v2h-2ZM5 3h2v2h-2ZM9 3h2v2h-2ZM13 3h2v2h-2ZM17 3h2v2h-2ZM21 3h2v2h-2ZM27 3h2v2h-2ZM33 3h2v2h-2ZM1 5h2v2h-2ZM3 5h2v2h-2ZM7 5h2v2h-2ZM11 5h2v2h-2ZM17 5h2v2h-2ZM1 7h2v2h-2ZM5 7h2v2h-2ZM13 7h2v2h-2ZM1 9h2v2h-2ZM3 9h2v2h-2ZM7 9h2v2h-2ZM1 11h2v2h-2ZM5 11h2v2h-2ZM1 13h2v2h-2ZM3 13h2v2h-2ZM1 15h2v2h-2ZM7 15h2v2h-2ZM3 17h2v2h-2ZM1 19h2v2h-2ZM3 21h2v2h-2ZM1 23h2v2h-2ZM3 25h2v2h-2ZM1 27h2v2h-2ZM1 31h2v2h-2Z';

/** Still attention hairline and pixel corners painted on the waiting pane's own edge. */
function AttentionRing() {
  return (
    <span class="pane-attn" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <svg key={i} class="pane-attn-c" width="48" height="34" viewBox="0 0 48 34">
          <path fill="currentColor" shape-rendering="crispEdges" d={ATTN_CORNER} />
        </svg>
      ))}
    </span>
  );
}

/** A task's first words, whole: as many as fit about `room` letters, then “…”. */
function firstWords(text: string, room = 26) {
  const words = text.trim().split(/\s+/);
  let kept = words[0] ?? '';
  for (const w of words.slice(1)) {
    if ((kept + ' ' + w).length > room) return kept.replace(/[,;:.]+$/, '') + '…';
    kept += ' ' + w;
  }
  return kept;
}

// Only a committed edge drop gets a receipt. A pane already exists at its
// final dimensions by the time its tab mounts.
let splitReceipt: { pane: string; tab: string } | undefined;

function Tab({ project, pane, id, boardPages, notices }: { project: string; pane: L.Pane; id: string; boardPages?: BoardPage[]; notices: readonly TabNotice[] }) {
  const active = pane.active === id;
  const wrap = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!active || splitReceipt?.pane !== pane.id || splitReceipt.tab !== id) return;
    splitReceipt = undefined;
    const title = wrap.current!.querySelector('.lbl')!;
    return receipt(title, 'split-echo', title.textContent ?? '');
  }, [pane.id, id, active]);
  // A preview's tab says what it shows, and by its mark who opened it: the agent's own mark when the agent did.
  const shows = records.previews.get(id);
  const projectTab = id === L.PROJECT;
  const pageTab = L.isPageTab(id);
  const pageAddr = pageTab ? L.pageTabAddress(id) : '';
  const boardPage = pageTab && boardPages ? findBoardPage(boardPages, pageAddr) : undefined;
  const cachedPage = pageTab ? knownPageMeta(project, pageAddr) : undefined;
  const pageMaker = boardPage?.maker.agent ?? cachedPage?.maker;
  const pageState = boardPage?.state ?? cachedPage?.state;
  const result = id.startsWith('result:');
  const sandboxDiff = isSandboxDiffTab(id);
  const empty = L.isEmptyTab(id);
  const terminal = !empty && !shows && !projectTab && !result && !sandboxDiff && !pageTab;
  const remoteTab = terminal && isRemoteTab(id);
  const remoteTabRow = remoteTab ? envStore.remoteTabById(id) : undefined;
  const tabTarget = terminal ? tabTargetOf(id, targetOf(records.projects.get(project))) : emptyPlace(id)?.target ?? LOCAL_TARGET;
  const isSandboxTab = tabTarget === SANDBOX_TARGET || envStore.isSandboxTarget(tabTarget);
  const ends = isSandboxTab && terminal && lastSandboxTerminal(id);
  const machine = !(empty && sessionTabs) && tabTarget !== LOCAL_TARGET ? <Machine target={tabTarget} small /> : null;
  const recTarget = terminal ? recordTargetOf(id) : tabTarget;
  const c = empty ? { s: 'shell' as const, words: 'New' } : result ? {s:'ready' as const,words:'Result'} : sandboxDiff ? { s: 'ready' as const, words: 'Sandbox diff' } : pageTab ? { s: 'shell' as const, words: '' } : projectTab ? { s: 'shell' as const, words: tip(active && layout(project).selected === pane.id ? 'Hide the board tab' : 'Show the board tab', '⌘U') } : shows ? { s: 'shell' as const, words: [shows.kind === 'web' ? shows.target : shownPath(shows.target), openedBy(shows)].filter(Boolean).join('\n') } : remoteTab ? { s: 'shell' as const, words: isSandboxTab ? 'Getting ready' : machineName(tabTarget) } : cue(id, recTarget);
  // Agent tabs use the first words of the session name.
  const agent = !projectTab && !result && !sandboxDiff && !shows && !pageTab && !remoteTab && c.s !== 'shell' ? sessionOf(id, recTarget) : undefined;
  const name = pageTab ? (boardPage?.title ?? cachedPage?.title ?? pageAddr) : (shows?.title ?? label(id));
  // A session can precede its first inventory. Until then its fallback
  // name and the meaning of a completed turn can still change.
  const [, refresh] = useState(0);
  useLayoutEffect(() => {
    const row = terminal && sessionOf(id,recTarget);
    if (!row || records.forTarget(recTarget).agents.has(row.agent)) return;
    return inventoryChanges.listen(target => {
      if (target === recTarget && (name !== label(id) || c.s !== cue(id,recTarget).s)) refresh(n => n+1);
    });
  },[terminal,recTarget,id,name,c.s,windowRevision]);
  const short = agent ? firstWords(name) : name;
  const title = short === name ? <span class="lbl">{name}</span> :
    <span class="lbl" data-title={active ? short : name}><span>{active ? name : short}</span></span>;
  const hasEnding = terminal && hasTabEnding(id);
  const topNotice = notices[0];
  const noticeFailed = topNotice?.tone === 'failed';
  const tabAttn = (!remoteTab && c.s === 'asks') || noticesNeedOverflowCue(notices) || hasEnding;
  const menu = (e: Event) => popup(e, tabMenu(project, id), projectTab ? e.currentTarget as Element : undefined, projectTab ? 'hide-board' : undefined);
  const seatAgent = remoteTab ? remoteTabRow?.agent : sessionOf(id, recTarget)?.agent;
  const seatStarted = remoteTab ? remoteTabRow?.agent : (records.forTarget(recTarget).terminals.get(terminalId(id))?.agent ?? ui.starting.get(id)?.agent);
  const seatState = !remoteTab && noticeFailed ? 'failed' as const : !remoteTab && topNotice?.attention ? 'asks' as const : c.s;
  const lead = useMemo(() => empty ? <i class="st" aria-hidden="true" /> : result || sandboxDiff ? <i class="st" aria-hidden="true"><I n="ret" /></i>
    : projectTab ? <i class="st project-tab-icon" aria-hidden="true"><BrandMark size={14} class="projectTab-mark" /></i>
    : pageTab ? <i class="st" aria-hidden="true">{pageMaker && pageMaker !== 'you' ? <Mark maker={pageMaker} size={14} /> : <I n="pad" />}</i>
    : shows ? <i class="st by" data-by={shows.by} role="img" aria-label={openedBy(shows) || 'Preview'}>{shows.by !== 'agent' ? <I n="view" /> : sessionOf(shows.terminal_id) ? <Glyph agent={sessionOf(shows.terminal_id)!.agent} size={14} /> : <I n="term" />}</i>
    : !seatAgent && !seatStarted && (seatState === 'failed' || seatState === 'asks')
      ? <i class="st" data-s={seatState} role="img" aria-label={topNotice?.label ?? c.words} title={topNotice?.label ?? c.words}><I n="term" /></i>
      : <Seat agent={seatAgent} started={seatStarted} s={seatState} label={topNotice?.label ?? c.words} />,
    [windowRevision,seatState,seatAgent,seatStarted,topNotice?.label,c.words,pageMaker,shows]);
  const ending = useMemo(() => terminal && <TabEnding id={id} />, [windowRevision,terminal,id]);
  const cross = useMemo(() => <I n="x" />, []);
  return (
    <div
      ref={wrap}
      class={`tabw${active ? ' on' : ''}${result || sandboxDiff ? ' result-tab' : ''}${pageTab ? ' page-tab' : ''}${projectTab ? ' project-tab' : empty ? ' new-tab' : c.s === 'shell' && !shows && !pageTab ? ' shl' : ''}`}
      data-surface={terminal ? 'terminal' : shows ? 'preview' : 'page'}
      data-machine={machine ? tabTarget : undefined}
      data-sandbox-tab={terminal && isSandboxTab || undefined}
      data-tab-attn={tabAttn ? 'true' : undefined}
      data-tab-failed={noticeFailed ? 'true' : undefined}
    >
      <button type="button" role="tab" class="tab" aria-label={projectTab || hasEnding || notices.length > 0 ? name : undefined} data-id={id} aria-selected={active} tabIndex={active ? 0 : -1}
        title={pageTab ? undefined : [name, topNotice?.label ?? c.words].filter(Boolean).join('\n')} aria-description="Drag onto a terminal to share its space, onto tabs to join them. Right-click for its commands"
        onPointerDown={(e) => grab(e, project, pane.id, id)}
        onClick={e => {
          if (dragged) return;
          // “The workspace”. The tab owns the next key until its terminal takes focus.
          if (active || projectTab || pageTab || result || sandboxDiff || remoteTab || shows) e.currentTarget.focus({preventScroll:true});
          else if (document.activeElement instanceof HTMLElement && document.activeElement.closest('.new-composer')) document.activeElement.blur();
          if (active) revealTab(wrap.current!);
          setLayout(project, (cur) => L.select(cur, pane.id, id));
          if (shows) focusPreview(id);
          // A delayed terminal focus would take the key back from a board tile.
          else if (!empty && !projectTab && !pageTab && !remoteTab && !sandboxDiff) focusTerminal(id);
        }}
        onContextMenu={menu}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) return menu(e);
          const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const order = L.paneOf(layout(project),id)?.tabs ?? pane.tabs;
          const next = order[(order.indexOf(id) + step + order.length) % order.length]!;
          setLayout(project, (cur) => L.select(cur, pane.id, next));
          requestAnimationFrame(() => wrap.current?.parentElement?.querySelector<HTMLElement>(`.tab[data-id="${CSS.escape(next)}"]`)?.focus({preventScroll:true}));
        }}>
        {lead}{title}{machine}{terminal && !remoteTab && c.s === 'asks' && <span class="tab-state">Asks</span>}{pageTab && pageState && pageState !== 'truth' && <StateSign state={toKitState(pageState)} />}{projectTab && <span style={{ visibility: pane.tabs.length > 1 ? 'visible' : 'hidden' }}><Key k="⌘U" /></span>}
      </button>
      {!hasEnding && notices.length > 0 && (
        <TabNoticeDock
          tabId={id}
          lead={lead}
          machine={machine}
          title={active ? name : short}
          notices={notices}
          asks={terminal && !remoteTab && c.s === 'asks'}
        />
      )}
      {ending}
      {projectTab && tabWindow ? <button type="button" class="x" data-window-key title="Move Project back to main window" aria-label="Move Project back to main window" onMouseDown={(e) => e.preventDefault()} onClick={() => putBack(project, id)}><I n="ret" /></button>
        : projectTab ? <button type="button" class="x" data-window-key title="Move Project to new window" aria-label="Move Project to new window" onMouseDown={(e) => e.preventDefault()} onClick={() => moveToWindow(project, id)}><I n="window" /></button>
        : <button type="button" class="x" title={tip(ends ? 'End sandbox' : 'Close tab', '⌘W')} aria-label={ends ? `End sandbox ${name}` : `Close ${name}`} onClick={() => closeTab(project, id)}>{cross}</button>}
    </div>
  );
}

// ——— Dragging a tab ———

let dragged = false;
const DROP_BAND = 0.28;
type DropZone = L.Edge | 'center' | 'tab';
type Target = { pane: string; zone: DropZone; before?: string; edge?: L.Edge; box: { left: number; top: number; width: number; height: number } };

function dropZone(content: { left: number; top: number; width: number; height: number }, x: number, y: number): L.Edge | 'center' {
  const dl = (x - content.left) / content.width;
  const dr = (content.left + content.width - x) / content.width;
  const dt = (y - content.top) / content.height;
  const db = (content.top + content.height - y) / content.height;
  const best = Math.min(dl, dr, dt, db);
  if (best >= DROP_BAND) return 'center';
  if (best === dt) return 'top';
  if (best === db) return 'bottom';
  return best === dl ? 'left' : 'right';
}

function dropTarget(project: string, from: string, x: number, y: number): Target | null {
  for (const el of document.querySelectorAll<HTMLElement>('.pane')) {
    if (el.hidden) continue;
    const r = el.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
    const pane = el.dataset.pane!;
    const strip = el.querySelector<HTMLElement>('.tab-strip')!;
    const bar = strip.getBoundingClientRect();
    if (y <= bar.bottom) {
      if (x < bar.left + 24) strip.scrollLeft -= 12;
      else if (x > bar.right - 24 && strip.scrollWidth > strip.clientWidth + 1) strip.scrollLeft += 12;
      const wraps = [...strip.querySelectorAll('.tabw')];
      const next = wraps.find((w) => {
        const b = w.getBoundingClientRect();
        return x < b.left + b.width / 2;
      });
      const end = wraps.at(-1)?.getBoundingClientRect().right ?? bar.left;
      const left = Math.max(bar.left + 1, Math.min(bar.right - 1, next?.getBoundingClientRect().left ?? end));
      return { pane, zone: 'tab', before: next?.querySelector<HTMLElement>('.tab')?.dataset.id, box: { left: left - 1, top: bar.top, width: 2, height: bar.height } };
    }
    // Five content zones: the four edges (28 % band, nearest edge wins in corners) split the pane in that direction;
    // the middle joins the pane as a tab. A tab cannot split its own pane when it is alone, nor re-join its own pane.
    const own = pane === from;
    if (own && L.panes(layout(project)).find((p) => p.id === pane)?.tabs.length === 1) return null;
    const content = { left: r.left, top: bar.bottom, width: r.width, height: r.bottom - bar.bottom };
    if (content.width <= 0 || content.height <= 0) return null;
    const zone = dropZone(content, x, y);
    if (zone === 'center') return own ? null : { pane, zone, box: content };
    const box = { ...content };
    if (zone === 'left' || zone === 'right') (box.width /= 2, zone === 'right' && (box.left += box.width));
    else (box.height /= 2, zone === 'bottom' && (box.top += box.height));
    return { pane, zone, edge: zone, box };
  }
  return null;
}

/** Whether a pointer is outside this window: a tab let go there leaves it. */
const outside = (m: PointerEvent) => m.clientX < 0 || m.clientY < 0 || m.clientX >= innerWidth || m.clientY >= innerHeight;

/** A tab let go outside its window, at `x`, `y` on the screen: over the project's main window, it goes back to its place
 *  there; over another of the project's tab windows, into that window; anywhere else, into a new window whose tab stands
 *  where the pointer let go (`grip`: where the pointer held the tab, from its top left, with the title bar above). A tab
 *  alone in its tab window, let go over nothing, stays. */
async function dropOutside(project: string, id: string, x: number, y: number, grip: { x: number; y: number }) {
  if (project === LOOSE) return;
  const under = (await call('host.window', { do: 'under', x, y }).catch(() => null))?.[0];
  const prefix = projectWindowLabel(project) + '_';
  if (under && under === homeLabel(project)) return tabWindow ? putBack(project, id) : undefined;
  if (under?.startsWith(prefix)) return moveToOpenWindow(project, id, under.slice(prefix.length));
  moveToWindow(project, id, { x: x - grip.x, y: y - grip.y });
}

function grab(e: PointerEvent, project: string, from: string, id: string) {
  if (e.button !== 0 || !e.isPrimary) return;
  const tab = e.currentTarget as HTMLElement;
  const start = { x: e.clientX, y: e.clientY };
  // Where the pointer holds the tab, from the tab's top left with the title bar above it: a new window has that tab
  // first in its tab bar, under its title bar, and is put so that the tab is under the pointer.
  const held = (tab.closest('.tabw') ?? tab).getBoundingClientRect();
  const bar = document.querySelector('.main > .bar')?.getBoundingClientRect().height ?? 0;
  const grip = { x: e.clientX - held.left, y: e.clientY - held.top + bar };
  let ghost: HTMLElement | null = null;
  let marker: HTMLElement | null = null;
  let target: Target | null = null;
  dragged = false;
  try {
    tab.setPointerCapture(e.pointerId);
  } catch {
    // A pointer the system does not know (a check's synthetic one) is followed without capture.
  }
  const move = (m: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < 6) return;
      dragged = true;
      ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.textContent = label(id);
      marker = document.createElement('div');
      marker.className = 'drop';
      document.body.append(marker, ghost);
      document.body.classList.add('dragging');
    }
    // Past the window's edge the ghost waits at the edge, and nothing in this window is marked: let go, the tab leaves.
    ghost.style.left = Math.max(8, Math.min(innerWidth - ghost.offsetWidth - 8, m.clientX + 14)) + 'px';
    ghost.style.top = Math.max(8, Math.min(innerHeight - ghost.offsetHeight - 8, m.clientY + 14)) + 'px';
    target = outside(m) ? null : dropTarget(project, from, m.clientX, m.clientY);
    marker!.hidden = !target;
    if (target) {
      for (const [k, v] of Object.entries(target.box)) marker!.style.setProperty(k, v + 'px');
      marker!.dataset.zone = target.zone;
      marker!.classList.toggle('at-tab', target.zone === 'tab');
    }
  };
  const end = (u: PointerEvent) => {
    tab.removeEventListener('pointermove', move);
    tab.removeEventListener('pointerup', end);
    tab.removeEventListener('pointercancel', end);
    ghost?.remove();
    marker?.remove();
    document.body.classList.remove('dragging');
    if (ghost && u.type === 'pointerup' && outside(u)) void dropOutside(project, id, u.screenX, u.screenY, grip).catch(fail);
    else if (ghost && target && u.type === 'pointerup') {
      const drop = target;
      setLayout(project, (cur) => L.move(cur, id, drop.pane, { before: drop.before, edge: drop.edge }));
      if (drop.edge) {
        const pane = L.paneOf(layout(project), id);
        if (pane && pane.id !== from) splitReceipt = { pane: pane.id, tab: id };
      }
      if (L.isPageTab(id) || id === L.PROJECT) {
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`.tab[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
      } else {
        focusTerminal(id);
      }
    }
    setTimeout(() => (dragged = false));
  };
  tab.addEventListener('pointermove', move);
  tab.addEventListener('pointerup', end);
  tab.addEventListener('pointercancel', end);
}

/** A divider: drag to resize, double-click to balance, arrows and Home and End from the keyboard. Held, it stands under
 *  the pointer whatever the core sends meanwhile (a draft over the committed layout, layout-sync.ts) and its terminals
 *  follow it; let go, where it stands is written. */
function Divider({ project, d }: { project: string; d: ReturnType<typeof L.geometry>['dividers'][number] }) {
  const set = (ratio: number, keep: boolean) => setLayout(project, (cur) => L.resize(cur, d.id, ratio), keep);
  // A drag still held when the divider goes ends as if let go, so its draft is written and the terminals take its size.
  const held = useRef<(() => void) | null>(null);
  useEffect(() => () => held.current?.(), []);
  const style = { left: d.rect.x + 'px', top: d.rect.y + 'px', width: d.rect.w + 'px', height: d.rect.h + 'px' };
  return (
    <div class="divider" data-axis={d.axis} role="separator" tabIndex={0} style={style}
      aria-orientation={d.axis === 'x' ? 'vertical' : 'horizontal'} aria-label={d.axis === 'x' ? 'Pane width balance' : 'Pane height balance'}
      aria-valuemin={10} aria-valuemax={90} aria-valuenow={Math.round(d.ratio)}
      onDblClick={() => (set(50, true), flushFits())}
      onKeyDown={(e) => {
        const back = d.axis === 'x' ? 'ArrowLeft' : 'ArrowUp';
        const forward = d.axis === 'x' ? 'ArrowRight' : 'ArrowDown';
        if (![back, forward, 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        set(e.key === 'Home' ? 10 : e.key === 'End' ? 90 : d.ratio + (e.key === back ? -2 : 2), true);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget as HTMLElement;
        const origin = el.parentElement!.getBoundingClientRect();
        el.setPointerCapture(e.pointerId);
        el.classList.add('held');
        document.body.dataset.resize = d.axis;
        followFits(true);
        const move = (m: PointerEvent) => set(L.ratioAt(d, { x: m.clientX - origin.left, y: m.clientY - origin.top }), false);
        const up = () => {
          held.current = null;
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          el.removeEventListener('lostpointercapture', up);
          el.classList.remove('held');
          delete document.body.dataset.resize;
          store(project);
          followFits(false);
        };
        held.current = up;
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
        el.addEventListener('lostpointercapture', up);
      }} />
  );
}
