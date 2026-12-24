import { inventoryChanges, connecting } from './session-updates.ts';
import { connectionTarget, windowRevision } from '../page.ts';
import { Key as ActionKey } from '../kit/key.tsx';
import { fitKeyInk } from '../kit/key-ink.ts';
import { nextFrame } from '../frame.ts';
import { PreviewWorkspace } from './dev-preview.tsx';
import { historySurface } from './board-keys.tsx';
// The workspace window: the sidebar, the title bar, a workspace's panes, the rail at its foot, and
// the sheet that hangs from the title bar. Instrument (design/ui-directions/NOTES.md §6).
import { effectsOf, power, timing } from '../motion/timing.ts';
import { zoomFocusedBoard } from './board-view.ts';
import { Failed, Loading } from '../signs/index.tsx';
import '../tokens.css';
import '../parts.css';
import '@xterm/xterm/css/xterm.css';
import './fonts.css';
import './window.css';
import './environments.css';
import './sandbox.css';
import '../way.css';
import './consent.css';
import '../scroll.ts';
import { listen } from '@tauri-apps/api/event';
import { collections, primaryReady, pageLive } from './target-pages.ts';
import { stepMachine, quickStart, placeInFocus, rememberFocus, workspacePlaces, openEmptyTab, restoreBoard, followLaunches, openWorkspace, pickFolder, projectHistoryKey, resetConnectionState, restoreOfflineSidebar, restoreRow, rowAction } from './model.ts';
import { waitingTerminals } from '../terminal-notices.ts';
import { render } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { type HostUpdate, uuid7, LOCAL_TARGET } from '../client.ts';
import { audio, follow as followSpeech, live, talk } from '../speech/record.ts';
import { Wordmark } from '../wordmark.tsx';
import { TideRoom } from './tide-room.tsx';
import { I, Key, Ring } from '../ui.tsx';
import { COMMANDS, commands, hit, keyName, recorder, tip, watchLayout } from '../keys.ts';
import { mac, titled } from '../system.ts';
import { Caps, MenuButton, heard as captionSaid, openMenu } from './chrome.tsx';
import { refreshStillGrounds } from '../pages/document.ts';
import { windowTheme } from './theme.ts';
import { apply, fontsReady, look } from './appearance.ts';
import { CoreUpdate } from './core-update.tsx';
import { EndingRows, endingAt } from './countdown.tsx';
import { PlaceKey } from './place-key.tsx';
import { BoardKey, Deck } from './deck.tsx';
import { follow, refresh, reload, stop, swap } from './preview.tsx';
import { Statistics } from './statistics.tsx';
import { Welcome, firstStart, welcome } from './welcome.tsx';
const effects = () => effectsOf(pref('motion_ambient'));
import * as L from './layout.ts';
import { burst, echo } from './measure.ts';
import { choose, shown as menu } from './menu.ts';
import {
  LOOSE, cue, agentName, answerKey, answerSandboxAsks, applyOut, askGlobalKeys, brings, call, canResumeSession, clearError, client, cancelEnding, closeTerminal, countdowns, finishEnding, closeTab, copy, current, details, dismiss, fail, focus, focusSession, hasScratchSessions, heardWhere, isScratchWorkspace, layout, loadTerms, newTerminal, onRedraw,
  focusTerminal, besideOf, open, openBeside, openSandboxDiff, openSandboxSession, serves, page, paste, tabWindow, popOut, moveToWindow, arriveTab, windowSpent, switchProject, pref, windowLabel, records, recordsFailed, recordsIn, redraw, reconcile, reconcileSandbox, resumeSession, sandboxAsks, sessionOf, setLayout, settleFocus, show, showTerminals, signIns, startAgent, startRemoteSession, startSandboxSession, resumeEnvironmentLaunch, watchHeld, textSize, textSizeBy, ui, where, workspaces,
} from './model.ts';
import { settling } from '../changes.tsx';
import { driveStrips } from './drive-notice.ts';
import { envStore } from './environments.ts';
import { loadEnvironments, setCueSnapshotter, tabTargetOf, terminalId, wireEnvironmentEvents } from './environments-live.ts';
import { pageStrips, tellFront, wirePageStrips } from './page-strips.tsx';
import { isSandboxDiffTab, sandboxDiffTab, sandboxStore } from './sandbox.ts';
import { connectRunningSandboxes, consumePendingSandboxDiff, loadSandboxes, sandboxEndState, wireSandboxEvents } from './sandbox-live.ts';
import { signInStrips } from './sandbox-signin.ts';
import { menuSignIn } from './sandbox-signin-menu.ts';
import type { Where } from '../client.ts';
import { SECTIONS } from './settings.tsx';
import { askUpdate, heard as updateSaid } from './update.tsx';
import { NewSession, sessionTabs, stepDraft, retargetDraft, openSessionSheet, openNewSession, openSessionPrompt, receiveSession, receiveSheet, standaloneSession } from './new-session.tsx';
import { bindTalkKeys, talkDown, talkUp } from './talk.ts';
import { Listening } from './listening.tsx';
import { Sheets } from './sheets.tsx';
import { Sidebar, SidebarFoot, refreshSessions } from './sidebar.tsx';
import { engines, setLook } from './terminal.ts';

/** Below this width the sidebar hides, and its toggle and the window's buttons move into the title bar. */
const narrowWindow = () => innerWidth < 800;

/** The menu's and the keyboard's commands, by the ids the host's menu sends. */
export function command(id: string) {
  if (!ui.ready) return;
  const c = current();
  const pane = c?.pane;
  // Folder selection and Settings belong to the main window.
  if (ui.only && (id === 'open-workspace' || id === 'settings')) return void call('host.window', { do: 'menu', id }).catch(fail);
  if (tabWindow && id === 'pop-out') return;
  switch (id) {
    case 'undo':
    case 'redo': {
      const target = document.activeElement;
      if (!target || target.closest('.xterm,[inert],[hidden]') || !target.getClientRects().length) return;
      if (ui.sheet && !target.closest('.sheet')) return;
      if (target.matches('textarea:not(:read-only),input:not(:read-only)') || target instanceof HTMLElement && target.isContentEditable) {
        document.execCommand(id);
        return;
      }
      const surface = historySurface(target);
      surface?.dispatchEvent(new KeyboardEvent('keydown', {
        key: id === 'redo' ? 'Z' : 'z', code: 'KeyZ', metaKey: mac, ctrlKey: !mac, shiftKey: id === 'redo',
        bubbles: true, cancelable: true,
      }));
      return;
    }
    case 'new-task': {
      if (ui.sheet) { dismiss(); page.focus = ''; }
      openSessionPrompt();
      return;
    }
    case 'new-terminal':
      return c ? void quickStart(c.project, pane) : open({ kind: 'open-workspace' });
    case 'open-workspace':
      return open({ kind: 'open-workspace' });
    case 'pop-out':
      return c && popOut(c.project);
    // The tab in front goes out into a window of its own.
    case 'pop-tab': {
      const tab = c && (c.surface ?? c.preview ?? c.id ?? (c.projectTab ? L.PROJECT : undefined));
      return c && tab && moveToWindow(c.project, tab);
    }
    // Settings opens where it was last, and stays as it is when it is open already.
    case 'settings':
      return ui.sheet?.kind !== 'settings' && open({ kind: 'settings' });
    // The Windows menu's line under View: the way to Statistics while the sidebar, and its foot, is hidden.
    case 'statistics':
      return show('statistics');
    // ⌘W closes what is in front: a sheet, when one is.
    case 'close-tab': {
      if (ui.sheet) return dismiss();
      const target = document.activeElement;
      const ending = target?.closest('[data-ending], .side') && endingAt(target);
      if (ending) return finishEnding(countdowns.get(ending)!.request);
      return c && (c.surface ?? c.preview ?? c.id) && closeTab(c.project, (c.surface ?? c.preview ?? c.id)!);
    }
    // A preview: read anew; and the keyboard between a terminal and the preview beside it.
    case 'reload-preview':
      return reload();
    case 'next-machine':
    case 'previous-machine':
      return c && !ui.sheet && !stepDraft(id === 'next-machine' ? 1 : -1) && stepMachine(c.project, id === 'next-machine' ? 1 : -1);
    case 'project-tab':
      return c && switchProject(c.project);
    // “Same page”: Project beside the terminal in front, at what its agent put there.
    case 'open-beside':
      return c && openBeside(c.project, c.id ?? (c.preview ? records.previews.get(c.preview)?.terminal_id : undefined));
    case 'preview':
      return swap();
    case 'find':
      return c?.id && open({ kind: 'find', id: c.id });
    case 'copy':
      return c?.id && void copy(c.id);
    case 'paste':
      return c?.id && void paste(c.id);
    case 'split-right':
    case 'split-down': {
      if (!c) return;
      const axis = id === 'split-right' ? 'x' : 'y';
      const l = layout(c.project);
      const activePane = L.panes(l).find((p) => p.id === pane);
      const draft = sessionTabs && c.surface && L.isEmptyTab(c.surface);
      if (c.surface && (draft || L.isPageTab(c.surface)) && activePane && activePane.tabs.length > 1) {
        const surface = c.surface;
        const targetPane = activePane.id;
        setLayout(c.project, (cur) => L.split(cur, targetPane, axis, surface));
        if (!draft) requestAnimationFrame(() => focus(`.tab[data-id="${CSS.escape(c.surface!)}"]`));
        return;
      }
      const destination = isScratchWorkspace(c.project) ? undefined : placeInFocus(c.project, activePane);
      if (destination && !workspacePlaces(c.project).route(destination)?.live) return;
      return void newTerminal(c.project, { into: pane, axis, destination });
    }
    case 'bigger':
    case 'smaller':
    case 'reset':
      // In a project pane with its board in front, the same keys zoom the board (board-view.ts).
      if (zoomFocusedBoard(id === 'bigger' ? 1 : id === 'smaller' ? -1 : 0)) return;
      return c?.id && textSizeBy(c.id, id === 'bigger' ? 1 : id === 'smaller' ? -1 : 0);
    case 'sidebar':
      return !ui.only && toggleSidebar();
    case 'focus':
      return c && setLayout(c.project, L.toggleFocus);
    case 'session':
      return void details(c?.id);
  }
}

/** Only the contents of the reserved sidebar column animate. */
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
// “The workspace”. The visible sidebar key inherits the keyboard when its twin leaves.
const sidebarKeys = '.lead button[aria-label$="sidebar"],.side-top button[aria-label$="sidebar"]';
let sidebarKeyFocus: boolean | undefined;
function rememberSidebarKey() {
  if (document.activeElement?.matches(sidebarKeys)) sidebarKeyFocus = document.activeElement.matches(':focus-visible');
}
// A pointer on the disclosure leaves the next key with the terminal. Keyboard
// activation still moves focus between the two corresponding buttons.
export function keepTyping(e: MouseEvent) {
  if (e.button !== 0 || ui.sheet || ui.find) return;
  const id = current()?.id, engine = id && engines.get(id);
  if (!engine || !engine.element.getClientRects().length) return;
  e.preventDefault();
  engine.term.focus();
}

function toggleSidebar() {
  rememberSidebarKey();
  if (ui.narrow) return void ((ui.peek = !ui.peek), redraw());
  if (ui.slide) { ui.slide = ui.slide === 'in' ? 'out' : 'in'; redraw(); return; }
  if (reduced.matches || effects() !== 'full' || document.hidden) return void ((ui.sidebar = !ui.sidebar), redraw());
  ui.slide = ui.sidebar ? 'out' : 'in';
  ui.sidebar = true;
  redraw();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && ui.slide) slid();
});
reduced.addEventListener('change', () => {
  if (reduced.matches && ui.slide) slid();
  else redraw(); // Re-evaluate effects() even if the host and preferences haven't changed.
});
function slid() {
  if (!ui.slide) return;
  rememberSidebarKey();
  ui.sidebar = ui.slide === 'in';
  ui.slide = '';
  redraw();
}

/** “Frames”. Focus returning to the main page stirs its light once. The sidebar stays still. */
type Region = 'side' | 'main';
const greeted: Record<Region, number> = { side: 0, main: 0 };
let region: Region | '' = '';
function greet(r: Region) {
  const now = performance.now();
  if (r === 'side' || ui.greet || now - greeted[r] < 1200 || effects() !== 'full') return;
  greeted[r] = now;
  ui.greet = r;
  const win = document.querySelector<HTMLElement>('.win');
  if (win) win.dataset.greet = r;
  setTimeout(() => {
    ui.greet = '';
    if (win) delete win.dataset.greet;
  }, 1100);
}
function enter(e: Event) {
  const at = e.target instanceof Element ? e.target : null;
  const r: Region | '' = at?.closest('.side') ? 'side' : at?.closest('.main') ? 'main' : '';
  if (r && region && r !== region) greet(r);
  region = r || region;
}
document.addEventListener('pointerdown', enter, true);
document.addEventListener('focusin', enter, true);

/** The commands' keys are written as the Mac has them, and each system has its own key for each (keys.ts). They are
 *  handled here, before xterm.js or the web view can treat them as input or zoom. On the Mac the application menu shows the
 *  same, and a key the page handles never reaches it twice; on Windows the window's menu button shows them. While a
 *  sheet is open, the sheet has the keys. */
const KEYS = COMMANDS;
document.addEventListener('keydown', (e) => {
  if (!ui.ready || e.isComposing || ui.sheet) return;
  const target = e.target instanceof Element ? e.target : null;
  // WKWebView can deliver Shift-Command-Z directly, even with Redo in the Edit menu.
  if (mac && hit('⇧⌘Z', e) && target?.closest('input, textarea, [contenteditable=true]') &&
      !target.closest('.xterm') && document.execCommand('redo')) {
    e.preventDefault();
    return;
  }
  if (hit('⌘Z', e) || hit('⇧⌘Z', e)) {
    const surface = historySurface(target);
    if (surface && target && !surface.contains(target)) {
      e.preventDefault();
      e.stopPropagation();
      command(e.shiftKey ? 'redo' : 'undo');
    }
    return;
  }
  const ending = endingAt(target);
  const stopKey = hit('⌘⌫', e) && !target?.closest('input, textarea:not(.xterm-helper-textarea), [contenteditable=true]');
  const atRow = target?.closest('[data-ending], .side');
  if (ending && (e.key === 'Escape' || (stopKey && (atRow || ending === current()?.id)) || (hit('⌘W', e) && atRow))) {
    e.preventDefault();
    e.stopImmediatePropagation();
    if (!e.repeat) {
      if (e.key === 'Escape') {
        if (countdowns.get(ending)?.phase !== 'sending') cancelEnding(ending, !!target?.closest('[data-ending]'));
      }
      else finishEnding(countdowns.get(ending)!.request);
    }
    return;
  }
  if (stopKey && (target?.closest('.pane') || target === document.body)) {
    const active = current();
    if (active?.id) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) void closeTerminal(active.project, active.id, 'stop');
      return;
    }
  }
  // The Mac's menu has the keys held with Control (⌃⌘S).
  if (mac && e.ctrlKey) return;
  const inTerminal = !!(e.target as HTMLElement).closest?.('.xterm');
  const id = current()?.id, term = inTerminal && id ? engines.get(id)?.term : undefined;
  // ⌘↓ returns a terminal scrolled back to its end.
  if (term && hit('⌘↓', e)) return (e.preventDefault(), void term.scrollToBottom());
  // ⌘C copies a terminal's selection; elsewhere the Edit menu copies as usual. On Windows Control-C copies it too
  // while there is one, and is the program's otherwise; and paste, which the Mac's Edit menu does, is done here.
  if (term && (hit('⌘C', e) || (!mac && hit('⌃C', e)))) {
    if (!term.hasSelection()) return void (!mac && e.shiftKey && e.preventDefault());
    e.preventDefault();
    if (!mac) e.stopPropagation();
    return void copy(id!).then(() => mac || term.clearSelection());
  }
  if (term && !mac && (hit('⌘V', e) || hit('⌃V', e))) return (e.preventDefault(), e.stopPropagation(), void paste(id!));
  // The key that types + is Shift with = on some keyboards and a key of its own on others.
  const name = Object.keys(KEYS).find((n) => hit(KEYS[n]!, e)) ?? (commands(e) && e.key === '+' ? 'bigger' : undefined);
  if (!name) return;
  // In a text field, only the commands that are not editing keys.
  if ((e.target as HTMLElement).closest?.('input, textarea:not(.xterm-helper-textarea)') && ['bigger', 'smaller', 'reset'].includes(name)) return;
  e.preventDefault();
  e.stopPropagation();
  if (name === 'close-tab' && e.repeat) return;
  command(name);
}, true);

// Windows: Alt pressed and let go alone, or F10, opens the menu, as a menu bar's keys do. Alt held with any other key
// is that key's.
if (!mac) {
  let alone = false;
  document.addEventListener('keydown', (e) => {
    alone = e.key === 'Alt' && !e.repeat && !e.ctrlKey && !e.shiftKey && !e.metaKey;
    if (e.key === 'F10' && !e.altKey && !e.ctrlKey && !e.shiftKey && !e.metaKey && !recorder.on) (e.preventDefault(), e.stopPropagation(), openMenu(command));
  }, true);
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Alt' && alone && !recorder.on) (e.preventDefault(), openMenu(command));
    alone = false;
  }, true);
  addEventListener('blur', () => (alone = false));
  document.addEventListener('pointerdown', () => (alone = false), true);
}
document.documentElement.classList.toggle('windows', !mac);
document.documentElement.classList.toggle('standalone-session', standaloneSession);
document.documentElement.classList.toggle('titled', titled);

/** The terminals take the look the core's preferences describe. */
function loadLook() {
  const theme = windowTheme();
  if (document.documentElement.dataset.theme !== theme) {
    document.documentElement.dataset.theme = theme;
    refreshStillGrounds();
  }
  const l = look();
  apply(l);
  setLook(l, textSize);
}

function useWindowLook() {
  useLayoutEffect(loadLook, [windowTheme(), pref('terminal_font'), pref('terminal_size'), pref('terminal_line_height'), pref('terminal_bold_bright'), pref('terminal_contrast')]);
}

function Bar({ project, side }: { project: string | null; side: boolean }) {
  const p = project ? records.projects.get(project) : undefined;
  const place = project ? placeInFocus(project) : undefined;
  const tab = project && L.selectedPane(layout(project))?.active;
  // A launch may be focused before either the terminal or its session arrives.
  const terminal = tab && place && records.getRecord('terminals', place.target, terminalId(tab));
  const session = tab && place && sessionOf(tab, place.target);
  useLayoutEffect(() => {
    if (ui.active && project && tab && place && (terminal || session)) rememberFocus(project, place, tab);
  }, [ui.active, project, tab, place?.target, place?.project_id, !!terminal, session && session.id]);
  const panes = project ? L.panes(layout(project)).length : 0;
  const focused = !!project && panes > 1 && layout(project).focus;
  const fresh = !!project && L.isEmptyTab(L.selectedPane(layout(project))?.active ?? '');
  const composing = sessionTabs && fresh;
  const focusLabel = focused ? 'Show all panes' : 'Focus pane';
  const endings = useMemo(() => <EndingRows />, [windowRevision]);
  const board = useMemo(() => project && <BoardKey key={project} project={project} />, [windowRevision,project]);
  const right = useMemo(() => <ActionKey rank="quiet" square type="button" class="ib" title={tip('Split right', '⌘D')} aria-label="Split right" onClick={() => command('split-right')}><I n="splitr" /></ActionKey>, []);
  const down = useMemo(() => <ActionKey rank="quiet" square type="button" class="ib" title={tip('Split down', '⇧⌘D')} aria-label="Split down" onClick={() => command('split-down')}><I n="splitd" /></ActionKey>, []);

  return (
    <header data-composing={composing || undefined} class={`bar${project || ui.view === 'statistics' ? '' : ' bare'}`} data-tauri-drag-region>
      {/* Room for the window's buttons, and the way back to the sidebar: there while it is away. */}
      {!side && <span class="lead">{!mac && <MenuButton run={command} />}{!ui.only && !ui.peek && <ActionKey rank="quiet" square type="button" class="ib" title={tip(ui.peek ? 'Hide sidebar' : 'Show sidebar', '⌃⌘S')} aria-label={ui.peek ? 'Hide sidebar' : 'Show sidebar'} onMouseDown={keepTyping} onClick={() => command('sidebar')}><I n="sidebar" /></ActionKey>}</span>}
      {endings}
      {composing ? <div class="draft-head"/> : project ? (
        <span class="crumb project-label">
          <b title={p?.name}>{p?.name ?? 'Scratch'}</b>
          {place && <PlaceKey project={project} place={place} />}
        </span>
      ) : <span class="crumb" data-tauri-drag-region>{ui.view === 'statistics' && <b>Statistics</b>}</span>}
      {!composing && ui.active && (where.place === 'line' ? <AsksLine project={project} /> : <StartupQuestion project={project} />)}

      <span class="bar-r">
          {board}
          {project && (!fresh || composing) && !tabWindow && right}
          {project && (!fresh || composing) && !tabWindow && down}
          {panes > 1 && <ActionKey rank="quiet" type="button" class={focused ? 'btn pane-focus on' : 'ib pane-focus'} aria-pressed={focused}
            aria-label={focusLabel} title={focusLabel} onClick={()=>command('focus')}>
            <I n="bg"/>{focused && <><span class="focus-label">{focusLabel}</span><span class="focus-count" aria-hidden="true">1/{panes}</span></>}</ActionKey>}
          <NewSession keyVisible={!tabWindow && !composing} />
      </span>
      {titled && <Caps />}
    </header>
  );
}

// Give up complete folders, then the machine name, before shortening the
// question. The key sizes itself to the last whole word that fits.
function QuestionWords({prompt, count, shortcut}: {prompt:string; count:number; shortcut:string | null | undefined}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const label = ref.current!;
    const key = label.closest('button')!;
    const bar = key.closest('.bar')!;
    const words = prompt.trim().split(/\s+/);
    const fits = (text: string) => {
      label.textContent = text;
      return label.scrollWidth <= label.clientWidth;
    };
    const fit = () => {
      delete key.dataset.compact;
      // Reserve the ink and gaps for at least an ellipsis. Below that, keep
      // a labelled key with the agent's mark and the waiting count.
      for (const step of ['path', 'mark', 'actions', 'project', 'short']) {
        if (fits('…')) break;
        key.dataset.compact = step;
      }
      if (key.dataset.compact === 'short') label.textContent = 'Asks';
      else if (!fits(prompt)) {
        const prefix = (n: number) => words.slice(0, n).join(' ') + '…';
        let lo = 0, hi = words.length - 1;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (fits(prefix(mid))) lo = mid;
          else hi = mid - 1;
        }
        label.textContent = prefix(lo);
      }
      fitKeyInk(key);
    };
    fit();
    // The window's narrow handler has folded the sidebar. Fit now, before
    // paint. Deferring from the observer alone would show a clipped question
    // for a frame. Keep observer writes deferred for other layout changes.
    window.addEventListener('resize', fit);
    const resize = nextFrame(fit);
    const observer = new ResizeObserver(resize);
    observer.observe(bar);
    for (const part of bar.querySelectorAll('.bar-r,.project-label>b,.machine-name')) observer.observe(part);
    return () => {
      window.removeEventListener('resize', fit);
      observer.disconnect();
      resize.cancel();
    };
  },[prompt,count,shortcut,pref('text_size')]);
  return <span class="what" ref={ref} title={prompt} />;
}
function StartupQuestion({ project }: { project: string | null }) {
  if (!project) return null;
  const {target, project_id} = placeInFocus(project);
  if (!pageLive(target)) return null;
  const slice = records.forTarget(target);
  const session = [...slice.sessions.values()].find(s =>
    s.project_id === project_id && s.terminal_id && s.activity.at(-1) === 'Prompt waiting');
  if (!session?.terminal_id) return null;
  const terminal = session.terminal_id;
  const question = [...slice.questions.values()].find(q => q.session_id === session.id && q.state === 'open');
  const prompt = question?.prompt || 'Review the startup screen in the terminal';
  return <ActionKey type="button" class="asks-line" aria-label={`${agentName(session.agent)} asks ${prompt}`} title={prompt} onClick={() => focusTerminal(terminal)}>
    <Ring agent={session.agent} s="asks" tone="asks" size={20} />
    <b>{agentName(session.agent, target)} asks</b>
    <QuestionWords prompt={prompt} count={0} shortcut={null} />
  </ActionKey>;
}
function AsksLine({ project }: { project: string | null }) {
  const target = where.target ?? LOCAL_TARGET;
  const slice = records.forTarget(target);
  const q = where.question && pageLive(target) ? slice.questions.get(where.question) : undefined;
  if (!q || q.state !== 'open') return <StartupQuestion project={project} />;
  const s = q.session_id ? slice.sessions.get(q.session_id) : undefined;
  const t = q.thought_id ? slice.thoughts.get(q.thought_id) : undefined;
  const prompts = waitingTerminals(target);
  if (!s?.terminal_id || !prompts.has(s.terminal_id)) return <StartupQuestion project={project} />;
  const who = `${agentName(s.agent ?? t?.agent,target)} asks`;
  const more = records.targets().filter(pageLive).reduce((count, id) => count + [...waitingTerminals(id).keys()].filter(term => {
    const source = id === connectionTarget() ? tabTargetOf(term) : id;
    return !envStore.isTargetOffline(source) && !envStore.isTargetReconnecting(source);
  }).length, 0) - 1;
  // The key the person recorded for it, named as their keyboard prints it; none where this copy takes no keys from
  // other apps (a review build), where it would do nothing.
  const answer = answerKey(), key = answer && keyName(answer);
  const does = 'Go to the waiting terminal';
  return (
    <ActionKey type="button" class="asks-line" aria-label={`${who} ${q.prompt}`} title={key ? tip(does, key) : does} onClick={() => rowAction(target, s.project_id, q.id, 'question')}>
      <Ring agent={s.agent ?? t?.agent ?? 'external'} s="asks" tone="asks" size={20} />
      <b>{who}</b>
      <QuestionWords prompt={q.prompt} count={more} shortcut={key} />
      {more > 0 && <span class="more">{'+' + more}</span>}
      {key && <Key k={key} />}
    </ActionKey>
  );
}

function dropFolder(path?: string) {
  if (path) void openWorkspace(path);
  else void pickFolder();
}

function EmptyWindow() {
  return <section class="empty-window" aria-labelledby="empty-heading">
    <h1 class="sr" id="empty-heading">{[...records.projects.values()].some(p => p.open && p.kind === 'folder') ? 'No project in this window' : 'No project open'}</h1>
    <Wordmark />
    <ActionKey rank="primary" class="key" onClick={() => open({kind:'open-workspace'})}><I n="ret"/>Open a folder…</ActionKey>
  </section>;
}

let leaving = false;
// Both window roots publish the effective preference before their first paint.
// Pass the same value to imperative tracks, including during a preference change.
function useWindowEffects() {
  const level = effects();
  useLayoutEffect(() => { document.documentElement.dataset.effects = level; }, [level]);
  return level;
}

function StandaloneSheet() {
  useWindowEffects();
  useWindowLook();
  const [, tick] = useState(0);
  onRedraw(() => tick(n => n + 1));
  if (page.error) return <main class="starting-room"><Failed>{page.error}</Failed><ActionKey class="btn" onClick={() => location.reload()}>Try again</ActionKey></main>;
  if (!ui.ready) return null;
  return <><NewSession keyVisible={false}/><Listening/></>;
}

function App() {
  const level = useWindowEffects();
  // Child layout effects run before the parent's. Install the selected
  // scale before any key, path or row can cache the old face at this size.
  const text = pref('text_size');
  if (document.documentElement.dataset.text !== text) document.documentElement.dataset.text = text;
  useLayoutEffect(() => { void flushPendingGives().catch(fail); });
  const visible = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!ui.slide) { visible.current = null; return; }
    const side = document.querySelector<HTMLElement>('.win>.side');
    if (!side || ui.narrow || effects() !== 'full' || document.hidden) { slid(); return; }
    const to = ui.slide === 'in' ? 1 : 0;
    const from = visible.current ?? 1 - to;
    const clock = timing('--t-settle-short');
    const fade = side.animate({ opacity: [from, to] }, {
      ...clock, duration: clock.duration * Math.abs(to - from), fill: 'both',
    });
    let current = true;
    fade.finished.then(() => { if (current) slid(); }, () => {});
    return () => {
      current = false;
      // Preserve the actual eased value across a reversal, including a paused clock.
      visible.current = from + (to - from) * (fade.effect?.getComputedTiming().progress ?? 0);
      fade.cancel();
    };
  }, [ui.slide, ui.narrow]);
  const [, tick] = useState(0);
  onRedraw(() => tick((n) => n + 1));
  const viewed = records.projects.get(ui.view);
  const project = ui.view === LOOSE || viewed?.open || viewed?.kind === 'scratch' ? ui.view : null;
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('narrow', ui.narrow);
    if (ui.slide && level !== 'full') slid();
    settleFocus();
    if (sidebarKeyFocus !== undefined) {
      document.querySelector<HTMLButtonElement>(sidebarKeys)?.focus({preventScroll:true,focusVisible:sidebarKeyFocus});
      sidebarKeyFocus = undefined;
    }
    tellShows(project);
    tellFront();
  });
  // A workspace's own window is named for its workspace, and goes when the workspace is closed.
  const name = ui.only ? records.projects.get(ui.only)?.name : undefined;
  useLayoutEffect(() => void (name && call('host.window', { do: 'title', text: name }).catch(() => {})), [name]);
  // A tab window with no tab left goes too.
  useLayoutEffect(() => void (ui.only && ui.ready && (!project || windowSpent()) && !leaving && ((leaving = true), call('host.window', { do: 'close' }).catch(() => {}))));
  // The terminals follow their preferences at once and as they change, from this window or another.
  useWindowLook();
  // A tab can come forward at the new width before the resize event.
  // Lay out the sidebar, head and deck together at that width.
  const narrow = narrowWindow();
  const side = ui.sidebar && !narrow;
  const deck = useMemo(() => project &&
    <PreviewWorkspace key={connectionTarget() + '/' + project + '/' + records.forTarget().generation} project={project}>
      <Deck project={project} side={side}/>
    </PreviewWorkspace>, [windowRevision,project,level,side]);
  const sidebar = useMemo(() => <Sidebar />, [windowRevision, level]);
  const sheets = useMemo(() => <Sheets motion={level === 'full'} />, [windowRevision, level]);
  const listening = useMemo(() => <Listening/>, [windowRevision]);
  if (client.incompatible) return <main class="main waiting-core"><CoreUpdate /></main>;
  // “The workspace”. The folder invitation and commands depend on the first set of records.
  if (!ui.ready) return <div class={ui.narrow ? 'win solo' : 'win'}>
    {!ui.narrow && <aside class="side"><SidebarFoot/></aside>}
    <main class="main"><header class="bar" data-tauri-drag-region>
      <span class="bar-r"><ActionKey class="newt" disabled><I n="plus"/><span class="new-session-label">New session</span><Key k="⌘N"/></ActionKey></span>{titled && <Caps />}
    </header><div class="starting-room">{page.error
      ? <>{ui.narrow && <Failed>{page.error}</Failed>}<ActionKey class="btn" onClick={() => location.reload()}>Try again</ActionKey></>
      : <Loading label="Starting…" />}</div></main>
  </div>;
  const peek = narrow && ui.peek;
  return (
    <div class={`win${side ? '' : ' solo'}${ui.sheet ? ' dimmed' : ''}${peek ? ' peek' : ''}`} data-slide={ui.slide || undefined}>
      {(side || peek) && sidebar}
      <main class="main" data-bare={!project && ui.view !== 'statistics' || undefined}>
        <Bar project={project} side={side} />
        {project ? deck : ui.view === 'statistics' ? <Statistics /> :
          <TideRoom kind={welcome.on ? 'welcome' : undefined} onFolder={!welcome.on && !ui.sheet && connectionTarget() === LOCAL_TARGET ? dropFolder : undefined}
            active={!document.documentElement.classList.contains('inactive')} motion={level === 'full'}>
            {welcome.on ? <Welcome /> : <EmptyWindow />}
          </TideRoom>}
      </main>
      {sheets}
      {listening}
    </div>
  );
}

// Records replaces rows rather than mutating them. Only take the narrow
// path for a state change in an existing, background folder. A different
// collection, layout, target or terminal must still go through App.
function sessionSnapshot() {
  const slice = records.forTarget();
  const other: unknown[] = [];
  for (const [name,value] of Object.entries(slice)) {
    if (name === 'rev' || name === 'sessions') continue;
    if (value instanceof Map) {
      other.push(value.size);
      for (const row of value.values()) other.push(row);
    } else other.push(value);
  }
  return {slice, other, sessions:new Map(slice.sessions)};
}
let previous: ReturnType<typeof sessionSnapshot> | undefined;
function changedBackgroundSessions() {
  const before = previous;
  if (!ui.ready || connectionTarget() !== LOCAL_TARGET || ui.sheet || !ui.sidebar || ui.narrow ||
      ui.only || !records.projects.get(ui.view)?.open || where.question || countdowns.size ||
      envStore.hasRemoteEnvironments()) {
    previous = undefined;
    return;
  }
  const after = previous = sessionSnapshot();
  if (!before || before.slice !== after.slice || before.other.length !== after.other.length ||
      before.other.some((value,i) => value !== after.other[i]) || before.sessions.size !== after.sessions.size) return;
  const changed: string[] = [];
  for (const [id,row] of after.sessions) {
    const old = before.sessions.get(id);
    if (old === row) continue;
    if (!old || !row.terminal_id || row.project_id === ui.view || row.project_id !== old.project_id ||
        row.terminal_id !== old.terminal_id || row.agent !== old.agent ||
        records.projects.get(row.project_id)?.kind !== 'folder' ||
        records.terminals.get(row.terminal_id)?.project_id !== row.project_id) return;
    changed.push(row.terminal_id);
  }
  return changed.length ? changed : undefined;
}

// Transactions for a single collection have no layout, speech or
// navigation side effects. Keep full reconciliation for mixed frames.
function sessionControlsVisible() {
  if (!ui.ready || ui.sheet || standaloneSession || where.question || !records.projects.get(ui.view)?.open) return false;
  return L.panes(layout(ui.view)).every(p => p.active && (L.isEmptyTab(p.active) || records.terminals.has(p.active)));
}

records.onchange = (target, collection) => {
  if (target === connectionTarget() && collection === 'layouts' && ui.ready && !standaloneSession) {
    // Let LayoutStore rebase or acknowledge the write. It publishes only
    // if the visible tree changed, including a competing window's edit.
    reconcile();
    return;
  }
  if (target && collection === 'agents' && sessionControlsVisible()) {
    inventoryChanges.publish(target);
    return;
  }
  const changed = changedBackgroundSessions();
  if (target && target !== connectionTarget()) {
    if (envStore.isSandboxTarget(target) || sandboxStore.byId(target)) reconcileSandbox(target);
    followLaunches(target);
    redraw();
    return;
  }
  if (ui.ready && pendingDestination?.startsWith('remote-project:') && records.projects.get(pendingDestination.slice('remote-project:'.length))?.open) {
    const at = pendingDestination;
    pendingDestination = undefined;
    arrive(at);
  }
  followSpeech();
  if (standaloneSession) { redraw(); return; }
  if (ui.ready && !ui.only && !['empty','statistics',LOOSE].includes(ui.view) && !records.projects.get(ui.view)?.open && records.projects.get(ui.view)?.kind !== 'scratch') {
    const next = workspaces().find(p => p.kind === 'folder' && !ui.out.has(p.id));
    show(next?.id ?? 'empty');
  }
  if (page.error && page.errorFor && !records.projects.get(page.errorFor)?.open) clearError(page.errorFor);
  reconcile();
  if (ui.ready && !ui.only && isScratchWorkspace(ui.view) && !hasScratchSessions() && !L.tabs(layout(ui.view)).some(L.isEmptyTab) && !countdowns.has(ui.view)) {
    const next = workspaces().find(p => p.kind === 'folder' && !ui.out.has(p.id));
    show(next?.id ?? 'empty');
  }
  answerSandboxAsks();
  if (!changed || !refreshSessions(changed)) redraw();
};
/** A tap opens the New session sheet. */
function captureKey() {
  if (!ui.ready) { pendingDestination = 'capture:new-task'; return; }
  command('new-task');
}
/** The window at a waiting question: ⌃⌥J with the window in front, a click on its notification or on the line that
 *  leads to it. Brings its terminal forward and gives it the keyboard. */
function toQuestion(id: string) {
  let q = records.questions.get(id);
  if (!q) {
    for (const target of envStore.sandboxTargets) {
      q = records.forTarget(target).questions.get(id);
      if (q) break;
    }
  }
  if (ui.sheet) dismiss();
  if (q?.session_id && focusSession(q.session_id, 'question:' + id)) {
    return redraw();
  }

}
addEventListener('align52-question', event => toQuestion((event as CustomEvent<string>).detail));
/** Where the host sends the window: a session's terminal, a part of Settings, a waiting
 *  question, or the New session sheet the capture key opens. */
let pendingDestination: string | undefined;
import { receiveDevStart } from './dev-preview.tsx';
import { receivePersonGive, flushPendingGives } from '../pages/person/workspace-bridge.ts';

function arrive(at: string) {
  if (!ui.ready) { pendingDestination = at; return; }
  pendingDestination = undefined;
  if (client.bridge.remote && at.startsWith('remote-project:')) {
    const project = at.slice('remote-project:'.length);
    if (!records.projects.get(project)?.open) { pendingDestination = at; return; }
    dismiss();
    showTerminals(project, true);
    return;
  }
  const section = SECTIONS.find(([id]) => at === `settings:${id}`)?.[0];
  if (section) open({ kind: 'settings', at: section });
  else if (at.startsWith('start-dev-server:')) void receiveDevStart(at.slice('start-dev-server:'.length)).catch(fail);
  else if (at.startsWith('person-give:')) void receivePersonGive(at.slice('person-give:'.length)).catch(fail);
  else if (at.startsWith('sheet-start:')) receiveSheet(at.slice('sheet-start:'.length));
  else if (at.startsWith('new-session:')) void receiveSession(at.slice('new-session:'.length)).catch(fail);
  else if (at.startsWith('result:')) open({kind:'review',thought:at.slice(7)});
  else if (at.startsWith('terminal:')) {
    // “Terminals first”. The status menu can arrive while the window is covered.
    // Give an already attached terminal the caret even before its next animation frame.
    const id = at.slice(9);
    dismiss();
    if (focusSession(id,at) && current()?.id === id) focus(engines.get(id)?.term.textarea);
  }
  else if (at.startsWith('question:')) toQuestion(at.slice('question:'.length));
  else if (at.startsWith('board:') && records.projects.get(at.slice(6))?.open) {
    show(at.slice(6), true);
    restoreBoard(at.slice(6));
  }
  else if (at.startsWith('tab:')) arriveTab(at.slice(4));
  else if (at.startsWith('capture:')) captureKey();
  else if (at.startsWith('project:') && records.projects.get(at.slice(8))?.open) {dismiss(); showTerminals(at.slice(8));}
  else if (records.projects.has(at)) showTerminals(at);
  else focusSession(at);
}
/** What the window shows, for the host's rule of where Align52 shows itself: a workspace's terminals (by the
 *  sessions shown in its panes, each with its strip), or anything else. Said
 *  to the host when it changes; the reply is where Align52 is. */
let told = '';
function tellShows(project: string | null) {
  const shows = ui.sheet ? 'elsewhere' : project ? 'terminals' : 'elsewhere';
  const scoped = shows === 'terminals' && project
    ? L.panes(layout(project)).flatMap((p) => {
      if (!p.active || p.active === L.PROJECT || L.isEmptyTab(p.active) || L.isPageTab(p.active) || isSandboxDiffTab(p.active)) return [];
      const sid = sessionOf(p.active)?.id ?? p.active;
      const target = tabTargetOf(p.active);
      return [target === LOCAL_TARGET ? sid : target + '/' + sid];
    })
    : [];
  const said = [shows, ...scoped].join(' ');
  if (said === told) return;
  told = said;
  void call('host.where', { shows, terminals: scoped }).then(followWhere, () => {});
}
/** The host said where Align52 is. The window is the one in use only while it is in front, as the host defines it for
 *  both pages; back in use, the region that has the focus answers, as a greeting, and a preview asks whether its file
 *  changed. */
function followWhere(w: Partial<Where>) {
  const was = ui.active;
  const {place, question, target} = where;
  if (!heardWhere(w)) return;
  // In use only where it is the window that has the keyboard, or had it last: another of Align52's windows is not.
  const here = where.front && (!where.window || where.window === windowLabel);
  ui.active = here;
  // “The workspace”. A visit to a detached folder also makes it the last project.
  if (here && ui.only && records.projects.get(ui.only)?.kind === 'folder' && localStorage.getItem(projectHistoryKey('align52.lastProject')) !== ui.only) {
    localStorage.setItem(projectHistoryKey('align52.lastProject'), ui.only);
  }
  document.documentElement.classList.toggle('inactive', !here);
  // A lone composer has no read receipts, board visit or preview to change.
  // Only its tide consumes activation. Other host changes still reach the head.
  const tree = ui.view && layout(ui.view).tree;
  const room = !ui.sheet && tree && L.isPane(tree) && L.isEmptyTab(tree.active ?? '') &&
    place === where.place && question === where.question && target === where.target &&
    document.querySelector('.pane.focus > .tide-room');
  if (room) room.dispatchEvent(new CustomEvent('activation', {detail:here}));
  else redraw();
  if (here && !was) (greet(region || 'main'), refresh());
}
function speechSheet(ready: (field: HTMLTextAreaElement) => void) {
  if (ui.sheet) { dismiss(); page.focus = ''; }
  openSessionPrompt(ready);
}
bindTalkKeys(speechSheet);
void listen<{ do: string; at?: string; id?: string; low?: boolean; url?: string; over?: string; down?: string; max?: boolean; out?: string[]; back?: string | null }>('ui', ({ payload }) => {
  if (payload.do === 'talk-down') talkDown(false, speechSheet);
  else if (payload.do === 'talk-up') talkUp();
  else if (payload.do === 'focus' && payload.at) arrive(payload.at);
  // What the pointer does on the caption buttons, and whether the window is maximised (Windows).
  else if (payload.do === 'caption') captionSaid(payload);
  // A preview's frame tried to leave this machine: the host stopped it, and the person is offered the address.
  else if (payload.do === 'stopped' && payload.url) stop(payload.url);
  else if (payload.do === 'menu' && payload.id) command(payload.id);
  // Where Align52 shows itself changed: the window came in front or went behind, or the question moved.
  else if (payload.do === 'where') followWhere(payload as unknown as Partial<Where>);
  // Effects follow Low Power Mode while it is active.
  else if (payload.do === 'power') (power.low = !!payload.low), redraw();
  // The workspaces that are out in windows of their own, and the one that came back (main window).
  else if (payload.do === 'windows') applyOut(payload.out ?? [], payload.back);
  // What the host knows of new versions (update.tsx).
  else if (payload.do === 'update') updateSaid(payload as unknown as HostUpdate);
});
void askUpdate();
wireEnvironmentEvents(target => {
  // Progress for a machine offered in a picker belongs to its row.
  // A running remote terminal or Settings also owns a full rollout pane.
  if (!target || ui.sheet || standaloneSession || where.question || !ui.ready ||
      envStore.isSandboxTarget(target) || records.forTarget(target).terminals.size ||
      [...envStore.remoteTabs.values()].some(t => t.target === target)) return redraw();
  connecting.publish(target);
});
wirePageStrips();
wireSandboxEvents();
setCueSnapshotter(() => records.allRecords('terminals').map(({target, id}) => ({
  target: target === connectionTarget() ? tabTargetOf(id) : target, id, cue: cue(id, target),
})));
const environmentsLoaded = loadEnvironments().catch(() => []);
const sandboxesLoaded = loadSandboxes().catch(() => []);
askGlobalKeys(redraw);
// Keys bound by their place are named as the person's keyboard prints them (keys.ts).
watchLayout(() => call('host.layout', {}), redraw);
void call('host.power', {}).then((low) => ((power.low = !!low), redraw()), () => {});
const narrow = () => {
  const n = narrowWindow();
  if (n !== ui.narrow) { ui.narrow = n; ui.peek = false; reconcile(!n); redraw(); }
};
addEventListener('resize', narrow);
narrow();
// The terminal's faces are loaded before the first terminal measures its cells.
await fontsReady();
// A key cap shows only where its keys act now (page.ts markHeld).
watchHeld();
render(standaloneSession ? <StandaloneSheet/> : <App/>, document.body);
// Whether the window is the one in use: in front, as the host says it to both pages (followWhere).
void call('host.where', {}).then(followWhere, () => {});
// The window shows once the page has laid out its first frame with the records in it (a hidden window draws nothing),
// so its first picture restores the open project or shows first-run setup. A
// core that is slow to answer does not keep the window away for longer than a moment.
let visible = false;
const ready = () => void (visible || ((visible = true), call('host.ready', {}).catch(() => {})));
if (!standaloneSession) setTimeout(ready, 1500);
// A workspace's own window appears with its terminal's screen in it, as the main window does with its last project.
const settled = async () => {
  const id = ui.only ? current()?.id : undefined;
  for (let waited = 0; id && !engines.get(id)?.attached && waited < 1000; waited += 25) await new Promise((done) => setTimeout(done, 25));
};
// Which workspaces are out, for the marks on their rows (the main window) and for a workspace to be let go of.
void call('host.window', { do: 'out' }).then((out) => applyOut(out ?? []), () => {});
void client
  .sub(collections, records)
  .then(async () => {
    if (standaloneSession) {
      await Promise.all([environmentsLoaded, sandboxesLoaded]);
      recordsIn();
      ui.ready = true;
      redraw();
      ready();
      return;
    }
    const last = localStorage.getItem(projectHistoryKey('align52.lastProject'));
    const folders = [...records.projects.values()].filter(p => p.open && p.kind === 'folder');
    const startup = () => serves('project.startup') ? call('project.startup', last ? {last} : {}) :
      folders.find(p => p.id === last)?.id ?? folders.map(p => p.id).sort().at(-1);
    const restored = ui.only ?? await startup() ?? 'empty';
    // “The workspace” restores detached terminals in their own window.
    ui.view = ui.out.has(restored) ? folders.find(p => !ui.out.has(p.id))?.id ?? 'empty' : restored;
    ui.ready = true;
    recordsIn();
    primaryReady(resetConnectionState);
    if (page.error && page.errorFor && !records.projects.get(page.errorFor)?.open) clearError(page.errorFor);
  reconcile();
    const at = pendingDestination ?? new URLSearchParams(location.search).get('focus');
    pendingDestination = undefined;
    if (at) arrive(at);
    else show(restored);
    if (client.bridge.route || sessionStorage.getItem('align52.environment.launch')) {
      await environmentsLoaded;
      envStore.selectedNewSessionTarget = connectionTarget();
      resumeEnvironmentLaunch();
    } else firstStart();
    await environmentsLoaded;
    restoreOfflineSidebar();
    restoreRow();
    if (!client.bridge.route) {
      await sandboxesLoaded;
      connectRunningSandboxes();
      const openDiffId = consumePendingSandboxDiff();
      if (openDiffId) {
        const sb = sandboxStore.byId(openDiffId);
        if (sb?.state === 'awaiting_settle') openSandboxDiff(sb.project_id, sandboxDiffTab(sb.id));
      }
    }
    redraw();
    // Once that render is laid out (a timer, not a frame: a hidden window draws none).
    setTimeout(() => void settled().then(ready));
    void loadTerms();
  })
  .catch(e => { recordsFailed(e); if (client.incompatible) redraw(); else fail(e); ready(); });

// For the debug channel's checks and measurements (host/scripts/smoke.sh, measure.sh).
/** A terminal's screen as text (the WebGL renderer has no text in the page to read). */
const text = (id = current()?.id) => {
  const term = id ? engines.get(id)?.term : undefined;
  if (!term) return null;
  const b = term.buffer.active;
  return Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? '').join('\n').trimEnd();
};
/** Slides the sidebar and says, frame by frame, where the sidebar’s moving edge and the title stood, and where they
 *  rest two frames after it ended: a slide with no jump ends where it rests. */
const slide = () => new Promise((done) => {
  const at = () => [
    document.querySelector('.side')?.getBoundingClientRect().right ?? 0,
    document.querySelector('.crumb')!.getBoundingClientRect().left,
  ].map(position => Math.round(position * 10) / 10);
  const frames: number[][] = [];
  const before = at();
  command('sidebar');
  if (ui.slide) frames.push(before);
  const tick = () => {
    frames.push(at());
    if (ui.slide || frames.length < 2) requestAnimationFrame(tick);
    else requestAnimationFrame(() => requestAnimationFrame(() => done({ frames, rest: at(), cols: [...engines.values()].map((e) => e.term.cols) })));
  };
  requestAnimationFrame(tick);
});
/** Types a line into the terminal shown, as the keyboard would. */
const type = (line: string) => (engines.get(current()?.id ?? '')?.term.input(line + '\r', true), !!current()?.id);
Object.assign(window, {
  __ws: { retargetDraft, openSessionSheet, openNewSession, placeInFocus, workspacePlaces, openEmptyTab, besideOf, setLayout, uuid7, ui, page, fail, clearError, records, envStore, sandboxStore, menuSignIn, layout, command, greet, slide, engines, focusSession, canResumeSession, resumeSession, show, newTerminal, startAgent, startRemoteSession, startSandboxSession, openSandboxDiff, openSandboxSession, reconcileSandbox, call, echo, burst, text, type, current, dismiss, open, menu, choose, LOOSE, L, follow, refresh, stop, brings, signIns, sandboxAsks, pageStrips, driveStrips, signInStrips, countdowns, settling, sandboxEndState, redraw },
  __motion: { redraw },
  __speech: { talk, live, audio },
  __where: where,
});
