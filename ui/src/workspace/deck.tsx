import { Key as ActionKey } from '../kit/key.tsx';
import { PreviewWorkspace, ServerRows } from './dev-preview.tsx';
import { Failed, Loading } from '../signs/index.tsx';
import { dragWords } from './board-drag.ts';
import { LOCAL_TARGET } from '../client.ts';
import { envStore } from './environments.ts';
import { isRemoteTab, tabTargetOf } from './environments-live.ts';
import { MissingAgentPane, OpeningPane, RolloutPane, SetupStrip, SignInPane } from './remote-pane.tsx';
import { isSandboxDiffTab, sandboxIdFromDiffTab } from './sandbox.ts';
import { PendingSandboxStrip, SandboxBar, SandboxDiffPane } from './sandbox-pane.tsx';
import { SandboxAskStrip } from './sandbox-ask-strip.tsx';
import { PageStripAt, pageFootLine } from './page-strips.tsx';
import { footLine, holdsOffers, paneFoot } from './strips.ts';
import { BringStrip } from './agent-bring-strip.tsx';
import { DriveStripAt, considerDrive, driveFootLine } from './drive-strip.tsx';
import { KeyThroughStripAt } from './sandbox-key.tsx';
import { considerKeyThrough, keyFootLine } from './sandbox-key.ts';
import { SignInStrip } from './agent-signin-strip.tsx';
import { signInStage, signInWaits } from './agent-signin.ts';
// A workspace on screen: panes placed from the layout tree, each a tab bar over its terminal, with the question or
// the result its session has in a strip under the terminal; dividers that resize and balance; tabs that drag onto a
// terminal to share its space, or onto tabs to join them. Nothing else: no per-pane toolbar, no status strip, no
// outline. Its menus are the system's (menu.ts), and the window's menu and keys carry the rest.
import type { Question, Thought } from '../../../core/proto/protocol.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { hasResultChanges, settling, Status, Told } from '../changes.tsx';
import { Ask } from '../question.tsx';
import { plain } from './markdown.ts';
import { Answer, BrandMark, Glyph, I, Key, Seat, ago, madeAt, when } from '../ui.tsx';
import { tip } from '../keys.ts';
import { shownPath } from '../system.ts';
import * as L from './layout.ts';
import { type Item, popup } from './menu.ts';
import {
  LOOSE, projectWindowLabel, agentName, attach, call, closeTerminal, closeTab, projectName, copy, cue, details, fail, focusBoardArea, focusTerminal, keepInBackground, knownPageMeta, label, layout, newTerminal, offersResume, openPageTab, open, openRemoteShell, openSandboxDiff, paste, questionOf,
  endedSays, readSoon, records, redraw, rememberProjectPages, resultOf, resumeSession, retryRemoteTab, runs, sessionOf, setLayout, show, store, startAgent, textSize, textSizeBy, thoughtOf, ui, unheard,
  homeLabel, moveToOpenWindow, moveToWindow, putBack, tabWindow, setUpAgent, setUpAgain, stopSetup,
  sandboxAsks, openSandboxAsk, closeSandboxAsk, brings, bringMySetup, closeBring,
  signInAt, signInOnEnvironment, stopSignIn, closeSignIn,
} from './model.ts';
import { COMMANDS } from '../keys.ts';
import { EndingRows } from './countdown.tsx';
import { TerminalFind } from './terminal-find.tsx';
import { ResultPane } from './sheets.tsx';
import { Mark, StateSign } from '../kit/index.ts';
import { PageTabView } from '../pages/pane.tsx';
import { subscribeBoard, offersPageBoard } from '../pages/board/wire.ts';
import { findBoardPage, toKitState } from '../pages/board/model.ts';
import { createWorkspacePromptBridge } from '../pages/person/index.ts';
import type { BoardPage } from '../../../core/proto/protocol.ts';
import { ProjectPage } from './project.tsx';
import { Preview, focusPreview, openedBy, previewMenu } from './preview.tsx';
import { engine, engines, flushFits, queueFit } from './terminal.ts';

export function agentStarts(project: string, into?: string): Item[] {
  return [...records.agents.values()].filter(runs).flatMap(agent => {
    const name = agentName(agent.id);
    const choices: Item[] = [{text: `New ${name} session`, do: () => void startAgent(project, agent.id, into)}];
    return choices;
  });
}
const starts = (project: string, into?: string): Item[] => [
  { text: 'New terminal', key: '⌘T', do: () => newTerminal(project, { into }) },
  ...(project === LOOSE ? [] : agentStarts(project,into)),
];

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
  const t = records.terminals.get(id), shows = records.previews.get(id);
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
      ...(area ? [{ text: `Show ${area} on board`, do: () => focusBoardArea(project, area) }] : [{ text: 'Show on board', do: () => setLayout(project, (cur) => L.open(cur, L.PROJECT)) }]),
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
  if (id === L.PROJECT) return move;
  if (shows) return previewMenu(project, shows, several, () => open({ kind: 'move', project, id }), windowItems(project, id));
  const s = sessionOf(id);
  // A terminal whose process has gone offers only the tab's own entries: nothing is left to find in, paste into or size.
  const running = t?.state === 'running';
  const live = running && !ui.stopping.has(id);
  const resumable = offersResume(s);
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
    { text: 'Close tab', key: '⌘W', do: () => closeTab(project, id) },
  ];
}

export function Deck({ project }: { project: string }) {
  const l = layout(project);
  const area = useRef<HTMLDivElement>(null);
  // Measured before a pane is drawn: a terminal is opened at the size its pane has, and a pane with no size yet
  // would be measured as no room at all (terminal.ts FLOOR).
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useLayoutEffect(() => {
    const take = (w: number, h: number) => setSize((s) => (s && s.w === w && s.h === h ? s : { w, h }));
    // “The workspace”. WebKit can suspend animation frames in a covered native
    // window. Measure the deck on window resize as well as changes inside it.
    const measure = () => take(area.current!.clientWidth, area.current!.clientHeight);
    measure();
    // “Ending running work”. A countdown can move above the deck when a split
    // narrows and change the very height we observed. Finish this layout pass
    // before applying the new geometry. Timers also run in a covered window.
    let pending = 0;
    const observer = new ResizeObserver(() => {
      clearTimeout(pending);
      pending = window.setTimeout(measure, 0);
    });
    observer.observe(area.current!);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); clearTimeout(pending); window.removeEventListener('resize', measure); };
  }, []);
  const g = L.geometry(l, size?.w ?? 0, size?.h ?? 0);
  const all = size ? L.panes(l) : [];
  const hasPageTabs = L.tabs(l).some(L.isPageTab);
  const [boardPages, setBoardPages] = useState<BoardPage[]>();
  const watchPages = !!size && offersPageBoard() && hasPageTabs;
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
    }, onError: fail});
  }, [project, watchPages]);
  return (
    <>
      <EndingRows sizes={g.panes} />
      <PreviewWorkspace project={project}><div class="deck" ref={area}>
        {!l.tree && (
          <div class="deck-empty">
            <span data-keys="window"><Answer k="⌘T" label="New terminal" onClick={() => newTerminal(project)} /></span>
          </div>
        )}
        {all.map((pane, i) => <Pane key={pane.id} project={project} pane={pane} boardPages={boardPages} index={i} sizes={g.panes} focused={pane.id === l.selected || all.length === 1} />)}
        {g.dividers.map((d) => <Divider key={d.id} project={project} d={d} />)}
      </div></PreviewWorkspace>
    </>
  );
}

function Pane({ project, pane, index, sizes, focused, boardPages }: { boardPages?: BoardPage[]; project: string; pane: L.Pane; index: number; sizes: ReadonlyMap<string,L.Rect>; focused: boolean }) {
  const rect = sizes.get(pane.id);
  const surface = useRef<HTMLDivElement>(null);
  const id = pane.active;
  // A tab is a terminal or a preview (preview.tsx): a preview is drawn in the terminals' place while it is in front.
  const shows = id ? records.previews.get(id) : undefined;
  const s = id ? sessionOf(id) : undefined;
  // An agent's request for a sandbox waits at the foot of its terminal's pane while that terminal is in front.
  const sandboxAsk = id ? sandboxAsks.at(id) : undefined;
  // The tabs' terminals live in this surface: moved here, never rebuilt; only the active one shows.
  useLayoutEffect(() => {
    // A terminal that left this pane (to the background, or closed) leaves its surface too.
    for (const el of [...surface.current!.children]) {
      const owner = [...engines].find(([, e]) => e.element === el)?.[0];
      if (owner && !pane.tabs.includes(owner)) el.remove();
    }
    for (const tab of pane.tabs) {
      if (tab === L.PROJECT || tab.startsWith('result:') || isSandboxDiffTab(tab) || L.isPageTab(tab) || records.previews.has(tab) || isRemoteTab(tab)) continue;
      const size = textSize(tab);
      const e = engine(tab, size);
      if (e.element.parentElement !== surface.current) surface.current!.append(e.element);
      e.element.hidden = tab !== pane.active;
      if (e.size !== size) e.setSize(size);
      if (e.exited && records.terminals.get(tab)?.state === 'running') e.detach();
      if (!e.attached) void attach(tab);
      if (tab === pane.active) queueFit(e);
    }
  });
  // The tab in front is in view, however many tabs the pane has.
  useLayoutEffect(() => {
    const strip = surface.current?.parentElement?.querySelector<HTMLElement>('.tabs');
    const tab = strip?.querySelector<HTMLElement>('.tabw.on');
    if (!strip || !tab || !rect) return;
    // Scroll only the tab strip. scrollIntoView also moves a clipped ancestor in WebKit.
    const left = tab.offsetLeft;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (left + tab.offsetWidth > strip.scrollLeft + strip.clientWidth)
      strip.scrollLeft = left + tab.offsetWidth - strip.clientWidth;
  }, [id, rect?.w, pane.tabs.length]);
  const select = (event?: Event) => {
    // Package 31. Acting on a countdown or tab cross keeps the person's selected pane.
    if (event?.target instanceof Element && event.target.closest('[data-ending], .tabw>.x')) return;
    const l = layout(project);
    if (l.selected !== pane.id) setLayout(project, (cur) => L.select(cur, pane.id));
  };
  // A result shown in the selected pane of the window in use is read.
  const th = thoughtOf(s);
  const viewed = id?.startsWith('result:') ? records.thoughts.get(id.slice(7)) : th;
  useEffect(() => focused && !ui.sheet ? readSoon(viewed) : undefined, [focused, viewed?.id, viewed?.read, viewed?.status, ui.active, ui.sheet]);
  const style = rect ? { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' } : undefined;
  const q = questionOf(s);
  const full = id ? ui.full.get(id) : undefined, refused = id ? ui.refused.get(id) : undefined;
  const setup = id ? envStore.setups.get(id) : undefined;
  const isSpecialTab = !!shows || id === L.PROJECT || !!id?.startsWith('result:') || (!!id && (isSandboxDiffTab(id) || L.isPageTab(id)));
  const activeTarget = id && !isSpecialTab ? tabTargetOf(id) : LOCAL_TARGET;
  const remoteTab = id && !isSpecialTab ? envStore.remoteTabById(id) : undefined;
  const activePrompt = activeTarget !== LOCAL_TARGET ? envStore.prompts.get(activeTarget) : undefined;
  const activeMissing = id && activeTarget !== LOCAL_TARGET ? envStore.missingAgentFor(activeTarget, id) : undefined;
  const activeRollout = activeTarget !== LOCAL_TARGET ? envStore.rollouts.get(activeTarget) : undefined;
  const showPrompt = !!activePrompt && (remoteTab?.connecting || focused);
  const showMissing = !showPrompt && !!activeMissing;
  const showRollout = !showPrompt && !showMissing && !!activeRollout
    && (activeRollout.showSteps || activeRollout.phase === 'failed')
    && (!!remoteTab?.connecting || activeRollout.phase !== 'ready' || !engines.get(id ?? '')?.attached);
  // A sandbox being started has no environment yet: its tab shows the start's stages from `envStore.opening`.
  const showOpening = !!id && !!remoteTab && envStore.opening.has(id);
  const showWarmConnecting = !showOpening && !showPrompt && !showMissing && !showRollout && !!remoteTab?.connecting;
  const hasRemotePane = showOpening || showPrompt || showMissing || showRollout || showWarmConnecting;
  // The offer to bring the person's setup stands at the foot of the pane its agent was set up in, under that agent's
  // environment's tabs.
  const bringHere = brings.get(pane.id);
  // Offers and notices wait while the pane shows no terminal or that its environment connects (strips.ts).
  const held = holdsOffers({ special: isSpecialTab, remote: hasRemotePane });
  const bring = bringHere && !held && activeTarget === bringHere.target ? bringHere : undefined;
  // The foot shows one of these lines, never two stacked (strips.ts `footLine`): an ask or an offer that waits wins over
  // a line that only tells, and of two that wait the one due first shows until it is answered or closed.
  const pageLine = id ? pageFootLine(id) : undefined;
  // A new project on a Windows drive of a WSL environment is told so in its selected pane (drive-notice.ts).
  const folder = records.projects.get(project)?.folder;
  useEffect(() => { if (focused && !held) considerDrive(project); }, [focused, held, project, folder]);
  const driveLine = focused && !held ? driveFootLine(project) : undefined;
  // The offer to sign the session's agent in where it runs, or the sign-in it started (agent-signin.ts).
  const signIn = id && !held && !setup ? signInAt(id, activeTarget, s?.agent) : undefined;
  // A sandbox whose agent uses the key kept for sandboxes says so once its terminal shows (sandbox-key.ts).
  const sandboxHere = !held && activeTarget !== LOCAL_TARGET && !!envStore.environmentById(activeTarget)?.sandbox;
  useEffect(() => { if (focused && sandboxHere) considerKeyThrough(activeTarget); }, [focused, sandboxHere, activeTarget]);
  const keyLine = sandboxHere ? keyFootLine(activeTarget) : undefined;
  const foot = footLine<'sandbox' | 'bring' | 'page' | 'drive' | 'signin' | 'key'>([
    sandboxAsk && { key: `sandbox:${sandboxAsk.id}`, waits: true, value: 'sandbox' },
    // While its command runs it gives way to the line of the page it opened, which says where that page opened. Each
    // stage has a key of its own, so a line that comes back after a failure counts as new.
    signIn && { key: `signin:${signIn.key}:${signInStage(signIn.run)}`, waits: signInWaits(signIn.run), value: 'signin',
      behind: signIn.run?.phase === 'signing' && signIn.run.terminal === id && pageLine ? pageLine.key : undefined },
    bring && { key: `bring:${pane.id}:${bring.target}:${bring.step.phase}`, waits: bring.step.phase !== 'done', value: 'bring' },
    pageLine && { ...pageLine, value: 'page' },
    driveLine && { ...driveLine, value: 'drive' },
    keyLine && { ...keyLine, value: 'key' },
  ], paneFoot(pane.id));
  const activeSandbox = !isSpecialTab && !hasRemotePane && activeTarget !== LOCAL_TARGET && envStore.environmentById(activeTarget)?.sandbox
    ? activeTarget
    : null;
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
      <div class="tabs" role="tablist" aria-label={`Pane ${index + 1}`}>
        {pane.tabs.map((tab) => <Tab key={tab} project={project} pane={pane} id={tab} boardPages={boardPages} />)}
        <ActionKey rank="quiet" square type="button" class="tab-add ib" title={tip('New terminal', '⌘T')} aria-label="New terminal"
          onClick={() => newTerminal(project, { into: pane.id })} onContextMenu={(e) => popup(e, starts(project, pane.id))}>
          <I n="plus" />
        </ActionKey>
      </div>
      <EndingRows pane={pane.id} sizes={sizes} />
      <PendingSandboxStrip project={project} openTabs={pane.tabs} onOpenDiff={(tab) => openSandboxDiff(project, tab)} />
      {activeSandbox && <SandboxBar target={activeSandbox} onEnded={(p, tab) => openSandboxDiff(p, tab)} />}
      <div class="surface" ref={surface} role="tabpanel" hidden={isSpecialTab || hasRemotePane} />
      {showPrompt && activePrompt && <SignInPane prompt={activePrompt} />}
      {showMissing && activeMissing && (
        <MissingAgentPane
          key={activeMissing.id}
          info={activeMissing}
          onOpenShell={() => openRemoteShell(activeMissing.target, activeMissing.id, activeMissing.project)}
          onChooseEnvironment={openEnvChooser}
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
      {showWarmConnecting && <div class="rt-pane rt-connecting"><Loading label="Connecting" /></div>}
      {id && <ServerRows terminal={id}/>}
      {id && ui.find === id && <TerminalFind key={id} id={id} />}
      {id?.startsWith('result:') && <ResultPane key={id} id={id.slice(7)}/>}
      {id && isSandboxDiffTab(id) && <SandboxDiffPane key={id} id={sandboxIdFromDiffTab(id)} onClose={() => closeTab(project, id)} />}
      {id === L.PROJECT && <ProjectPage project={project} visible={!!rect} />}
      {id && L.isPageTab(id) && (
        <PageTabView
          key={id}
          project={project}
          projectName={projectName(project)}
          address={L.pageTabAddress(id)}
          page={boardPages ? findBoardPage(boardPages, L.pageTabAddress(id)) : undefined}
          focused={focused && !!rect}
          onOpenPage={(address) => openPageTab(project, address)}
          onArea={(area) => focusBoardArea(project, area)}
          onClose={() => closeTab(project, id)}
        />
      )}
      {shows && <Preview key={shows.id} p={shows} project={project} select={select} />}
      {id && ui.openErrors.has(id) ? <div class="strip" data-open-error={id}>
        <Failed>Align52 could not open a terminal in {projectName(project)}.</Failed>
        <p class="said">{ui.openErrors.get(id)}</p>
        <ActionKey type="button" class="btn" onClick={() => void attach(id, true)}>Open terminal again</ActionKey>
      </div> : setup ? (
        // An agent's installer runs in this terminal (Bring my agents): its state and its way on, under its lines.
        <SetupStrip setup={setup} onStop={() => stopSetup(setup.id)} onAgain={() => setUpAgain(setup.id)}
          onShell={() => newTerminal(project, { into: pane.id })} />
      ) : refused && id ? (
        // What the core would not show beside this terminal: said here, in its words, with the way it can be opened.
        <div class="strip" role="status" data-refused={id}>
          <p class="meta"><b>Align52 could not preview {refused.target}.</b></p>
          <p class="said">{refused.said}</p>
          <div class="qa">
            <ActionKey type="button" class="btn" onClick={() => (ui.refused.delete(id), redraw(), void call('host.open', { target: refused.target, cwd: refused.cwd }).catch(fail))}>Open {refused.target}</ActionKey>
            <ActionKey type="button" class="btn" onClick={() => (ui.refused.delete(id), redraw())}>Dismiss</ActionKey>
          </div>
        </div>
      ) : full && id ? (
        // One more view than the core allows of a terminal: said where it would have opened.
        <div class="strip" role="status" data-full={id}>
          <p class="meta"><b>{label(id)} is already open in the maximum number of panes.</b></p>
          <p class="qp">Close a view of {label(id)} in another pane, then try again.</p>
          <div class="qa"><ActionKey type="button" class="btn" onClick={() => void attach(id, true)}>Try again</ActionKey></div>
        </div>
      ) : q ? <QuestionStrip q={q} terminal={id} /> : hasResultChanges(th) && <ResultStrip t={th} />}
      {foot === 'sandbox' && sandboxAsk && <SandboxAskStrip agent={agentName(sandboxAsk.agent)} agentId={sandboxAsk.agent} project={projectName(sandboxAsk.project)} network={sandboxAsk.network}
        onOpen={(useKey) => openSandboxAsk(sandboxAsk, useKey)} onClose={() => closeSandboxAsk(sandboxAsk)} />}
      {foot === 'page' && id && <PageStripAt terminal={id} />}
      {foot === 'drive' && <DriveStripAt project={project} />}
      {foot === 'key' && <KeyThroughStripAt target={activeTarget} />}
      {foot === 'signin' && signIn && <SignInStrip run={signIn.run} name={signIn.name} env={signIn.env}
        onSignIn={() => signInOnEnvironment(activeTarget, signIn.agent, project, pane.id)} onStop={() => stopSignIn(signIn.key)}
        onClose={() => closeSignIn(signIn.key)} />}
      {foot === 'bring' && bring && <BringStrip step={bring.step} env={envStore.environmentById(bring.target)?.name ?? 'the environment'}
        onBring={() => void bringMySetup(pane.id)} onClose={() => closeBring(pane.id)} />}
    </section>
  );
}

/** A question under its terminal: who asks and when, the question in full, the answers. Its keys act while the strip
 *  has the keyboard; Escape gives it back to the terminal. */
function QuestionStrip({ q, terminal }: { q: Question; terminal?: string | null }) {
  const s = q.session_id ? records.sessions.get(q.session_id) : undefined;
  const who = agentName(s?.agent);
  return (
    <div class="strip attn" onKeyDown={(e) => e.key === 'Escape' && terminal && (e.preventDefault(), focusTerminal(terminal))}>
      <p class="meta"><b>{q.reply_via === 'terminal' ? `${who} asks in its terminal` : q.source === 'permission' ? `${who} asks permission` : `${who} asks`}</b>
        <time>{ago(madeAt(q.id))}</time>
        {(ui.narrow ? !ui.peek : !ui.sidebar) && s?.activity.at(-1) === 'Prompt waiting' && <span>Prompt waiting</span>}</p>
      <Ask q={q} who={who} terminal={terminal ? () => focusTerminal(terminal) : undefined} />
    </div>
  );
}

/** “Packages, send-off and results”. Keep the outcome with the terminal that made it. */
export function ResultStrip({ t }: { t: Thought & { workdir: NonNullable<Thought['workdir']> } }) {
  const r = resultOf(t);
  const s = settling.get(t.id);
  const busy = s?.step === 'settling';
  const canDiscard = t.workdir.changes !== 'discarded';
  const discard = () => open({ kind: 'settle', thought: t.id });
  const review = () => open({ kind: 'review', thought: t.id });
  return (
    <div class="strip" data-result={t.id} tabIndex={-1} data-keys onKeyDown={(e) => {
      if ((e.target as HTMLElement).matches('input') || e.metaKey || e.ctrlKey || e.altKey || busy) return;
      const k = e.key.toLowerCase();
      if (k === 'd' && canDiscard) discard();
      else if (k === 'r') review();
      else return;
      e.preventDefault();
    }}>
      <p class="meta"><b>Result</b><time>{when(t.updated)}</time><span class="end"><Status t={t} /></span></p>
      {unheard(t) ? <p class="qp">{endedSays(t)}</p> : r?.summary && <p class="qp" draggable onDragStart={event => dragWords(event, r.summary, t.agent)}>{plain(r.summary)}</p>}
      <Told t={t} />
      {!busy && (
        <div class="qa">
          {canDiscard && <Answer k="D" label="Discard" onClick={discard} />}
          <Answer k="R" label="Review changes" onClick={review} />
        </div>
      )}
    </div>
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

function Tab({ project, pane, id, boardPages }: { project: string; pane: L.Pane; id: string; boardPages?: BoardPage[] }) {
  const active = pane.active === id;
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
  const terminal = !shows && !projectTab && !result && !sandboxDiff && !pageTab;
  const remoteTab = terminal && isRemoteTab(id);
  const tabTarget = terminal ? tabTargetOf(id) : LOCAL_TARGET;
  const tabEnv = tabTarget !== LOCAL_TARGET ? envStore.environmentById(tabTarget) : undefined;
  const tabEnvTag = tabEnv ? (tabEnv.sandbox ? 'Sandbox' : tabEnv.name) : '';
  const c = result ? {s:'ready' as const,words:'Result'} : sandboxDiff ? { s: 'ready' as const, words: 'Sandbox diff' } : pageTab ? { s: 'shell' as const, words: '' } : projectTab ? { s: 'shell' as const, words: tip('Switch between Project and terminal', '⌘U') } : shows ? { s: 'shell' as const, words: [shows.kind === 'web' ? shows.target : shownPath(shows.target), openedBy(shows)].filter(Boolean).join('\n') } : remoteTab ? { s: 'shell' as const, words: tabEnvTag || 'Connecting' } : cue(id);
  // “Craft”: an agent's tab names the agent and the part it works in or last wrote to, never a cut sentence; where no
  // Agent tabs use the first words of the session name.
  const agent = !projectTab && !result && !sandboxDiff && !shows && !pageTab && !remoteTab && c.s !== 'shell' ? sessionOf(id) : undefined;
  const name = pageTab ? (boardPage?.title ?? cachedPage?.title ?? pageAddr) : (shows?.title ?? label(id));
  const words = agent && !active ? firstWords(name) : name;
  return (
    <div class={`tabw${active ? ' on' : ''}${result || sandboxDiff ? ' result-tab' : ''}${pageTab ? ' page-tab' : ''}${projectTab ? ' project-tab' : c.s === 'shell' && !shows && !pageTab ? ' shl' : ''}`} data-surface={terminal ? 'terminal' : 'page'}>
      <button type="button" role="tab" class="tab" aria-label={projectTab ? name : undefined} data-id={id} aria-selected={active} tabIndex={active ? 0 : -1}
        title={pageTab ? undefined : [name, c.words].filter(Boolean).join('\n')} aria-description="Drag onto a terminal to share its space, onto tabs to join them. Right-click for its commands"
        onPointerDown={(e) => grab(e, project, pane.id, id)}
        onClick={e => {
          if (dragged) return;
          // “The workspace”. The tab owns the next key until its terminal takes focus.
          e.currentTarget.focus({preventScroll:true});
          setLayout(project, (cur) => L.select(cur, pane.id, id));
          if (shows) focusPreview(id);
          else if (!pageTab && !remoteTab && !sandboxDiff) focusTerminal(id);
        }}
        onContextMenu={(e) => popup(e, tabMenu(project, id))}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) return void popup(e, tabMenu(project, id));
          const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const next = pane.tabs[(pane.tabs.indexOf(id) + step + pane.tabs.length) % pane.tabs.length]!;
          setLayout(project, (cur) => L.select(cur, pane.id, next));
          requestAnimationFrame(() => document.querySelector<HTMLElement>(`.tab[data-id="${CSS.escape(next)}"]`)?.focus());
        }}>
        {result || sandboxDiff ? <i class="st" aria-hidden="true"><I n="ret" /></i>
          : projectTab ? <i class="st project-tab-icon" aria-hidden="true"><BrandMark size={14} class="projectTab-mark" /></i>
          : pageTab ? <i class="st" aria-hidden="true">{pageMaker && pageMaker !== 'you' ? <Mark maker={pageMaker} size={14} /> : <I n="pad" />}</i>
          : shows ? <i class="st by" data-by={shows.by} role="img" aria-label={openedBy(shows) || 'Preview'}>{shows.by !== 'agent' ? <I n="view" /> : sessionOf(shows.terminal_id) ? <Glyph agent={sessionOf(shows.terminal_id)!.agent} size={14} /> : <I n="term" />}</i>
          : <Seat agent={remoteTab ? undefined : sessionOf(id)?.agent} started={remoteTab ? undefined : (records.terminals.get(id)?.agent ?? ui.starting.get(id)?.agent)} s={c.s} label={c.words} />}<span class="lbl">{words}</span>{tabEnvTag && <span class="env-tag">{tabEnvTag}</span>}{pageTab && pageState && pageState !== 'truth' && <StateSign state={toKitState(pageState)} />}{projectTab && pane.tabs.length > 1 && <Key k="⌘U" />}
      </button>
      {projectTab && tabWindow ? <button type="button" class="x" data-window-key title="Move Project back to main window" aria-label="Move Project back to main window" onMouseDown={(e) => e.preventDefault()} onClick={() => putBack(project, id)}><I n="ret" /></button>
        : projectTab ? <button type="button" class="x" data-window-key title="Move Project to new window" aria-label="Move Project to new window" onMouseDown={(e) => e.preventDefault()} onClick={() => moveToWindow(project, id)}><I n="window" /></button>
        : <button type="button" class="x" title={tip('Close tab', '⌘W')} aria-label={`Close ${name}`} onClick={() => closeTab(project, id)}><I n="x" /></button>}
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
    const strip = el.querySelector<HTMLElement>('.tabs')!;
    const bar = strip.getBoundingClientRect();
    if (y <= bar.bottom) {
      if (x < bar.left + 24) strip.scrollLeft -= 12;
      else if (x > bar.right - 24) strip.scrollLeft += 12;
      const wraps = [...strip.querySelectorAll('.tabw')];
      const next = wraps.find((w) => {
        const b = w.getBoundingClientRect();
        return x < b.left + b.width / 2;
      });
      const end = wraps.at(-1)?.getBoundingClientRect().right ?? bar.left;
      const left = Math.max(bar.left, Math.min(bar.right, next?.getBoundingClientRect().left ?? end));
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

/** A divider: drag to resize, double-click to balance, arrows and Home and End from the keyboard. */
function Divider({ project, d }: { project: string; d: ReturnType<typeof L.geometry>['dividers'][number] }) {
  const set = (ratio: number, keep: boolean) => setLayout(project, (cur) => L.resize(cur, d.id, ratio), keep);
  const style = { left: d.rect.x + 'px', top: d.rect.y + 'px', width: d.rect.w + 'px', height: d.rect.h + 'px' };
  return (
    <div class="divider" data-axis={d.axis} role="separator" tabIndex={0} style={style}
      aria-orientation={d.axis === 'x' ? 'vertical' : 'horizontal'} aria-label={d.axis === 'x' ? 'Pane width balance' : 'Pane height balance'}
      aria-valuemin={10} aria-valuemax={90} aria-valuenow={d.ratio}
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
        const move = (m: PointerEvent) => set(L.ratioAt(d, { x: m.clientX - origin.left, y: m.clientY - origin.top }), false);
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
          el.classList.remove('held');
          delete document.body.dataset.resize;
          store(project);
          flushFits();
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }} />
  );
}
