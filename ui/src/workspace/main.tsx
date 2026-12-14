import { Key as ActionKey } from '../kit/key.tsx';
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
import { projectHistoryKey, resetConnectionState, restoreOfflineSidebar, restoreRow, rowAction } from './model.ts';
import { waitingTerminals } from '../terminal-notices.ts';
import { render } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { type HostUpdate, uuid7, LOCAL_TARGET } from '../client.ts';
import { audio, follow as followSpeech, live, talk } from '../speech/record.ts';
import { BrandMark, I, Key, Ring } from '../ui.tsx';
import { COMMANDS, commands, hit, keyName, recorder, tip, watchLayout } from '../keys.ts';
import { mac, shownPath, titled } from '../system.ts';
import { Caps, MenuButton, heard as captionSaid, openMenu } from './chrome.tsx';
import { refreshStillGrounds } from '../pages/document.ts';
import { windowTheme } from './theme.ts';
import { apply, fontsReady, look } from './appearance.ts';
import { CoreUpdate } from './core-update.tsx';
import { EndingRows, endingAt } from './countdown.tsx';
import { Deck } from './deck.tsx';
import { follow, refresh, reload, stop, swap } from './preview.tsx';
import { Statistics } from './statistics.tsx';
import { Welcome, firstStart, welcome } from './welcome.tsx';
const effects = () => effectsOf(pref('motion_ambient'));
import * as L from './layout.ts';
import { burst, echo } from './measure.ts';
import { choose, shown as menu } from './menu.ts';
import {
  LOOSE, cue, agentName, answerKey, answerSandboxAsks, applyOut, askGlobalKeys, call, canResumeSession, client, cancelEnding, closeTerminal, countdowns, finishEnding, closeTab, copy, current, details, dismiss, fail, focus, focusSession, heardWhere, layout, loadTerms, newTerminal, onRedraw,
  focusTerminal, besideOf, open, openBeside, openSandboxDiff, serves, page, paste, tabWindow, popOut, moveToWindow, arriveTab, windowSpent, switchProject, pref, windowLabel, records, recordsFailed, recordsIn, redraw, reconcile, resumeSession, sessionOf, setLayout, settleFocus, show, showTerminals, startAgent, startRemoteSession, startSandboxSession, resumeEnvironmentLaunch, selectEnvironment, restoreTargetKey, watchHeld, textSize, textSizeBy, ui, where,
} from './model.ts';
import { envStore } from './environments.ts';
import { loadEnvironments, setCueSnapshotter, tabTargetOf, wireEnvironmentEvents } from './environments-live.ts';
import { tellFront, wirePageStrips } from './page-strips.tsx';
import { isSandboxDiffTab, sandboxDiffTab, sandboxStore } from './sandbox.ts';
import { consumePendingSandboxDiff, loadSandboxes, wireSandboxEvents } from './sandbox-live.ts';
import type { Where } from '../client.ts';
import { SECTIONS } from './settings.tsx';
import { askUpdate, heard as updateSaid } from './update.tsx';
import { NewSession, openSessionPrompt, receiveSession, receiveSheet, standaloneSession } from './new-session.tsx';
import { bindTalkKeys, talkDown, talkUp } from './talk.ts';
import { Listening } from './listening.tsx';
import { Sheets } from './sheets.tsx';
import { Sidebar, SidebarFoot } from './sidebar.tsx';
import { engines, flushFits, setLook } from './terminal.ts';

/** Below this width the sidebar hides, and its toggle and the window's buttons move into the title bar. */
const NARROW = 800;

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
      return c ? void newTerminal(c.project, { into: pane }) : open({ kind: 'open-workspace' });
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
      return ui.sheet?.kind !== 'settings' && open({ kind: 'settings', at: 'general' });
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
      if (c.surface && L.isPageTab(c.surface) && activePane && activePane.tabs.length > 1) {
        const surface = c.surface;
        const targetPane = activePane.id;
        setLayout(c.project, (cur) => L.split(cur, targetPane, axis, surface));
        requestAnimationFrame(() => focus(`.tab[data-id="${CSS.escape(c.surface!)}"]`));
        return;
      }
      return void newTerminal(c.project, { into: pane, axis });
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

/** Rule 10 moves the sidebar by transform and fits the terminal once at rest. */
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
// “The workspace”. The visible sidebar key inherits the keyboard when its twin leaves.
const sidebarKeys = '.lead button[aria-label$="sidebar"],.side-top button[aria-label$="sidebar"]';
let sidebarKeyFocus: boolean | undefined;
function rememberSidebarKey() {
  if (document.activeElement?.matches(sidebarKeys)) sidebarKeyFocus = document.activeElement.matches(':focus-visible');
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
reduced.addEventListener('change', () => {
  if (reduced.matches && ui.slide) slid();
});
function slid() {
  rememberSidebarKey();
  ui.sidebar = ui.slide === 'in';
  ui.slide = '';
  redraw();
  setTimeout(flushFits);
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
  redraw();
  setTimeout(() => ((ui.greet = ''), redraw()), 1100);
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

function Bar({ project }: { project: string | null }) {
  const p = project ? records.projects.get(project) : undefined;
  const side = ui.sidebar && !ui.narrow && !ui.slide;
  const panes = project ? L.panes(layout(project)).length : 0;
  const focused = !!project && panes > 1 && layout(project).focus;
  const focusLabel = focused ? 'Show all panes' : 'Focus pane';

  return (
    <header class={`bar${project || ui.view === 'statistics' ? '' : ' bare'}`} data-tauri-drag-region>
      {/* Room for the window's buttons, and the way back to the sidebar: there while it is away, and on its way. */}
      {!side && <span class="lead">{!mac && <MenuButton run={command} />}{!ui.only && !ui.slide && !ui.peek && <ActionKey rank="quiet" square type="button" class="ib" title={tip(ui.peek ? 'Hide sidebar' : 'Show sidebar', '⌃⌘S')} aria-label={ui.peek ? 'Hide sidebar' : 'Show sidebar'} onClick={() => command('sidebar')}><I n="sidebar" /></ActionKey>}</span>}
      {project ? (
        <span class="crumb project-label" tabIndex={0} aria-label={p?.folder ? `${p.name}, ${p.folder}` : p?.name ?? 'Scratch'}>
          <b>{p?.name ?? 'Scratch'}</b>
          {p?.folder && <><span class="path" dir="rtl"><bdi dir="ltr">{shownPath(p.folder)}</bdi></span><span class="full-path" aria-hidden="true">{p.folder}</span></>}
        </span>
      ) : <span class="crumb" data-tauri-drag-region>{ui.view === 'statistics' && <b>Statistics</b>}</span>}
      {ui.active && (where.place === 'line' ? <AsksLine project={project} /> : <StartupQuestion project={project} />)}

      <span class="bar-r">
          {project && !tabWindow && <><ActionKey rank="quiet" square type="button" class="ib" title={tip('Split right', '⌘D')} aria-label="Split right" onClick={() => command('split-right')}><I n="splitr" /></ActionKey>
          <ActionKey rank="quiet" square type="button" class="ib" title={tip('Split down', '⇧⌘D')} aria-label="Split down" onClick={() => command('split-down')}><I n="splitd" /></ActionKey></>}
          {panes > 1 && <ActionKey rank="quiet" type="button" class={focused ? 'btn pane-focus on' : 'ib pane-focus'} aria-pressed={focused}
            aria-label={focusLabel} title={focusLabel} onClick={()=>command('focus')}>
            <I n="bg"/>{focused && <><span class="focus-label">{focusLabel}</span><span class="focus-count" aria-hidden="true">1/{panes}</span></>}</ActionKey>}
          <NewSession keyVisible={!tabWindow} />
      </span>
      {titled && <Caps />}
    </header>
  );
}

// End the visible question at a glyph boundary. A CSS ellipsis reserves the
// discarded character's space, leaving an uneven gap before the waiting count.
function QuestionWords({prompt, count, shortcut}: {prompt:string; count:number; shortcut:string | null | undefined}) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const label = ref.current!;
    const bar = label.closest('.bar')!;
    const fit = () => {
      label.textContent = prompt;
      if (label.scrollWidth <= label.clientWidth) return;
      const chars = Array.from(prompt);
      let lo = 0, hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        label.textContent = chars.slice(0, mid).join('') + '…';
        if (label.scrollWidth <= label.clientWidth) lo = mid;
        else hi = mid - 1;
      }
      label.textContent = chars.slice(0, lo).join('').trimEnd() + '…';
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(bar);
    return () => observer.disconnect();
  },[prompt,count,shortcut]);
  return <span class="what" ref={ref} title={prompt} />;
}
function StartupQuestion({ project }: { project: string | null }) {
  const target = records.activeTarget;
  if (envStore.isTargetOffline(target)) return null;
  const session = [...records.sessions.values()].find(s =>
    s.project_id === project && s.terminal_id && s.activity.at(-1) === 'Prompt waiting');
  if (!session?.terminal_id) return null;
  const terminal = session.terminal_id;
  const question = [...records.questions.values()].find(q => q.session_id === session.id && q.state === 'open');
  const prompt = question?.prompt || 'Review the startup screen in the terminal';
  return <ActionKey type="button" class="asks-line" title={prompt} onClick={() => focusTerminal(terminal)}>
    <Ring agent={session.agent} s="asks" tone="asks" size={20} />
    <b>{agentName(session.agent)} asks</b>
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
    const source = id === records.activeTarget ? tabTargetOf(term) : id;
    return !envStore.isTargetOffline(source) && !envStore.isTargetReconnecting(source);
  }).length, 0) - 1;
  // The key the person recorded for it, named as their keyboard prints it; none where this copy takes no keys from
  // other apps (a review build), where it would do nothing.
  const answer = answerKey(), key = answer && keyName(answer);
  const does = 'Show the question under its terminal';
  return (
    <ActionKey type="button" class="asks-line" title={key ? tip(does, key) : does} onClick={() => rowAction(target, s.project_id, q.id, 'question')}>
      <Ring agent={s.agent ?? t?.agent ?? 'external'} s="asks" tone="asks" size={20} />
      <b>{who}</b>
      <QuestionWords prompt={q.prompt} count={more} shortcut={key} />
      {more > 0 && <span class="more">{'+' + more}</span>}
      {key && <Key k={key} />}
    </ActionKey>
  );
}

function EmptyWindow() {
  return <section class="empty-window"><BrandMark size={28} class="empty-mark" /><h1>{[...records.projects.values()].some(p => p.open && p.kind === 'folder') ? 'No project in this window' : 'No project open'}</h1>
    <ActionKey rank="primary" class="key" onClick={() => open({kind:'open-workspace'})}><I n="ret"/>Open a folder…</ActionKey></section>;
}

let leaving = false;
function StandaloneSheet() {
  useWindowLook();
  const [, tick] = useState(0);
  onRedraw(() => tick(n => n + 1));
  if (page.error) return <main class="starting-room"><Failed>{page.error}</Failed><ActionKey class="btn" onClick={() => location.reload()}>Try again</ActionKey></main>;
  return <><NewSession keyVisible={false}/><Listening/></>;
}

function App() {
  useLayoutEffect(() => { void flushPendingGives().catch(fail); });
  useLayoutEffect(() => {
    if (!ui.slide) return;
    const win = document.querySelector<HTMLElement>('.win');
    const side = win?.querySelector<HTMLElement>('.side');
    if (!win || !side || ui.narrow || reduced.matches || effects() !== 'full') { slid(); return; }
    // Craft rule 10. One clock moves the sidebar transform and lays the panes up to
    // its moving edge, including when the person reverses the slide mid-flight.
    const width = side.offsetWidth, opening = ui.slide === 'in';
    const previous = win.style.getPropertyValue('--side-visible');
    const from = previous ? parseFloat(previous) : opening ? 0 : width;
    const to = opening ? width : 0;
    const clock = new KeyframeEffect(null, [], {...timing(opening ? '--t-pane-in' : '--t-pane-out'), fill:'both'});
    const motion = new Animation(clock,document.timeline);
    motion.play();
    let frame = 0;
    const follow = () => {
      const progress = clock.getComputedTiming().progress ?? 0;
      win.style.setProperty('--side-visible', (from+(to-from)*progress)+'px');
      frame = requestAnimationFrame(follow);
    };
    follow();
    motion.onfinish = () => { win.style.setProperty('--side-visible',to+'px'); slid(); };
    return () => { cancelAnimationFrame(frame); motion.cancel(); if (!ui.slide) win.style.removeProperty('--side-visible'); };
  }, [ui.slide,ui.narrow]);
  const [, tick] = useState(0);
  onRedraw(() => tick((n) => n + 1));
  const project = ui.view === LOOSE || records.projects.get(ui.view)?.open ? ui.view : null;
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('narrow', ui.narrow);
    document.documentElement.dataset.effects = effects();
    if (ui.slide && effects() !== 'full') slid();
    document.documentElement.dataset.text = pref('text_size');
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
  if (client.incompatible) return <main class="main waiting-core"><CoreUpdate /></main>;
  // “The workspace”. The folder invitation and commands depend on the first set of records.
  if (!ui.ready) return <div class={ui.narrow ? 'win solo' : 'win'}>
    {!ui.narrow && <aside class="side"><SidebarFoot/></aside>}
    <main class="main"><header class="bar" data-tauri-drag-region>
      <span class="bar-r"><ActionKey class="newt" disabled>New session</ActionKey></span>{titled && <Caps />}
    </header><div class="starting-room">{page.error
      ? <>{ui.narrow && <Failed>{page.error}</Failed>}<ActionKey class="btn" onClick={() => location.reload()}>Try again</ActionKey></>
      : <Loading label="Starting…" />}</div></main>
  </div>;
  const side = ui.sidebar && !ui.narrow;
  return (
    <div class={`win${side ? '' : ' solo'}${ui.sheet ? ' dimmed' : ''}${ui.narrow && ui.peek ? ' peek' : ''}`} data-slide={ui.slide || undefined} data-greet={ui.greet || undefined}>
      {(side || (ui.narrow && ui.peek)) && <Sidebar />}
      <main class="main">
        <Bar project={project} />
        {!project && <EndingRows />}
        {project ? <Deck key={project + '/' + records.forTarget().generation} project={project} /> : ui.view === 'statistics' ? <Statistics /> : welcome.on ? <Welcome /> : <EmptyWindow />}
      </main>
      <Sheets />
      <Listening/>
    </div>
  );
}

records.onchange = target => {
  if (target && target !== records.activeTarget) { redraw(); return; }
  if (ui.ready && pendingDestination?.startsWith('remote-project:') && records.projects.get(pendingDestination.slice('remote-project:'.length))?.open) {
    const at = pendingDestination;
    pendingDestination = undefined;
    arrive(at);
  }
  followSpeech();
  if (standaloneSession) { redraw(); return; }
  if (ui.ready && !ui.only && !['empty','statistics',LOOSE].includes(ui.view) && !records.projects.get(ui.view)?.open) {
    const next = [...records.projects.values()].filter(p => p.kind === 'folder' && p.open && !ui.out.has(p.id));
    show(next.map(p => p.id).sort().at(-1) ?? 'empty');
  }
  reconcile();
  answerSandboxAsks();
  redraw();
};
/** A tap opens the New session sheet. */
function captureKey() {
  if (!ui.ready) { pendingDestination = 'capture:new-task'; return; }
  command('new-task');
}
/** The window at a waiting question: ⌃⌥J with the window in front, J, Y or N on a question only its terminal
 *  answers, a click on its notification or on the line that leads to it. Under its terminal where it has one, with
 *  the keyboard in the terminal when only the terminal answers it and on its answers otherwise. */
function toQuestion(id: string) {
  const q = records.questions.get(id);
  if (ui.sheet) dismiss();
  if (q?.session_id && focusSession(q.session_id, 'question:' + id)) {
    if (q.reply_via !== 'terminal') {
      const answers = `[data-question="${id}"]`;
      page.focus = answers;
      // The terminal takes the keyboard at its next frame (focusTerminal); the question's answers take it after that.
      requestAnimationFrame(() => focus(answers));
    }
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
  const terminals = shows === 'terminals' && project
    ? L.panes(layout(project)).flatMap((p) => (p.active && p.active !== L.PROJECT && !L.isPageTab(p.active) && !isSandboxDiffTab(p.active) ? [sessionOf(p.active)?.id ?? p.active] : []))
    : [];
  const scoped = records.activeTarget === LOCAL_TARGET ? terminals : terminals.map(id => records.activeTarget + '/' + id);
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
  if (!heardWhere(w)) return;
  // In use only where it is the window that has the keyboard, or had it last: another of Align52's windows is not.
  const here = where.front && (!where.window || where.window === windowLabel);
  ui.active = here;
  // “The workspace”. A visit to a detached folder also makes it the last project.
  if (here && ui.only && records.projects.get(ui.only)?.kind === 'folder' && localStorage.getItem(projectHistoryKey('align52.lastProject')) !== ui.only) {
    localStorage.setItem(projectHistoryKey('align52.lastProject'), ui.only);
  }
  document.documentElement.classList.toggle('inactive', !here);
  redraw();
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
wireEnvironmentEvents();
wirePageStrips();
wireSandboxEvents();
setCueSnapshotter(() => [...records.terminals.keys()].map((id) => ({ target: tabTargetOf(id), id, cue: cue(id) })));
const environmentsLoaded = loadEnvironments().catch(() => []);
const sandboxesLoaded = loadSandboxes().catch(() => []);
askGlobalKeys(redraw);
// Keys bound by their place are named as the person's keyboard prints them (keys.ts).
watchLayout(() => call('host.layout', {}), redraw);
void call('host.power', {}).then((low) => ((power.low = !!low), redraw()), () => {});
const narrow = () => {
  const n = innerWidth < NARROW;
  if (n !== ui.narrow) { ui.narrow = n; reconcile(!n); redraw(); }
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
    reconcile();
    const at = pendingDestination ?? new URLSearchParams(location.search).get('focus');
    pendingDestination = undefined;
    if (at) arrive(at);
    else show(restored);
    const savedTarget = localStorage.getItem(restoreTargetKey);
    if (client.bridge.route || savedTarget || sessionStorage.getItem('align52.environment.launch')) {
      await environmentsLoaded;
      envStore.activeTarget = records.activeTarget;
      envStore.selectedNewSessionTarget = records.activeTarget;
      if (client.bridge.route) localStorage.setItem(restoreTargetKey, client.bridge.route.target);
      else if (savedTarget && envStore.environmentById(savedTarget)) void selectEnvironment(savedTarget).catch(fail);
      else localStorage.removeItem(restoreTargetKey);
      resumeEnvironmentLaunch();
    } else firstStart();
    await environmentsLoaded;
    restoreOfflineSidebar();
    restoreRow();
    if (!client.bridge.route) {
      await sandboxesLoaded;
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
  __ws: { besideOf, setLayout, uuid7, ui, records, envStore, sandboxStore, layout, command, greet, slide, engines, focusSession, canResumeSession, resumeSession, show, newTerminal, startAgent, startRemoteSession, startSandboxSession, openSandboxDiff, call, echo, burst, text, type, current, dismiss, open, menu, choose, LOOSE, L, follow, refresh },
  __motion: { redraw },
  __speech: { talk, live, audio },
  __where: where,
});
