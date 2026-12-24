import { Key as ActionKey } from '../kit/key.tsx';
// The window's own chrome on Windows (host/src/chrome.rs). The Mac has the app's commands in the system's menu bar
// and the window's three buttons over the page's top row; on Windows the top row is the title bar, and holds both:
// one quiet menu button at its left, which opens the same commands grouped as the Mac's menus are, each with its
// Windows key (Alt alone or F10 opens it from the keyboard), and the three caption buttons at its right.
import { COMMANDS, spell } from '../keys.ts';
import { call, fail, redraw, serves } from '../page.ts';
import { I } from '../ui.tsx';
import { type Item, popup } from './menu.ts';
import { current, layout, open, ui } from './model.ts';
import { engines } from './terminal.ts';

type Run = (command: string) => void;
type Does = 'minimize' | 'maximize' | 'close' | 'quit';
const windowDoes = (what: Does) => void call('host.window', { do: what }).catch(fail);

/** What the host says of the caption buttons: the one under the pointer, the one held down, and whether the window
 *  is maximised. A window lies over them there, so that Windows offers its Snap layouts on Maximize; the pointer
 *  never reaches the page's buttons, and the keyboard does. */
export const caption = { over: '', down: '', max: false };
export function heard(said: { over?: string; down?: string; max?: boolean }) {
  Object.assign(caption, { over: said.over ?? '', down: said.down ?? '', max: !!said.max });
  redraw();
}

/** Edit's commands act on what has the keyboard: the terminal in front, or a field. */
function edit(what: 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll', run: Run) {
  if (what === 'undo' || what === 'redo') return run(what);
  const at = document.activeElement;
  const term = at instanceof Element && at.closest('.xterm') ? engines.get(current()?.id ?? '')?.term : undefined;
  if (term) return what === 'copy' || what === 'paste' ? run(what) : what === 'selectAll' ? term.selectAll() : undefined;
  if (what === 'paste') return void call('host.clipboard', {}).then((text) => text && document.execCommand('insertText', false, text), fail);
  document.execCommand(what);
}

/** The app's commands, grouped as the Mac's menus are. */
export function menus(run: Run): Item[] {
  const does = (text: string, id: string): Item => ({ text, key: COMMANDS[id], do: () => run(id) });
  const edits = (text: string, key: string, what: Parameters<typeof edit>[0]): Item => ({ text, key, do: () => edit(what, run) });
  return [
    { text: 'File', items: [does('New session', 'new-task'), does('New terminal', 'new-terminal'), does('New project', 'open-workspace'), does('Open project in new window', 'pop-out'), does('Move tab to new window', 'pop-tab'), '-', does('Close tab', 'close-tab'),
      { text: 'Close window', key: '⌥F4', do: () => windowDoes('close') }] },
    { text: 'Edit', items: [edits('Undo', '⌃Z', 'undo'), edits('Redo', '⌃Y', 'redo'), '-', edits('Cut', '⌃X', 'cut'), edits('Copy', '⌃C', 'copy'), edits('Paste', '⌃V', 'paste'),
      edits('Select all', '⌃A', 'selectAll'), '-', does('Find in terminal', 'find')] },
    { text: 'View', items: [does((ui.narrow ? ui.peek : ui.sidebar) ? 'Hide sidebar' : 'Show sidebar', 'sidebar'), does(layout(ui.view).focus ? 'Show all panes' : 'Focus pane', 'focus'), does('Split right', 'split-right'), does('Split down', 'split-down'), '-',
      does(current()?.projectTab ? 'Hide the board tab' : 'Show the board tab', 'project-tab'), does('Open the board beside the terminal', 'open-beside'), does('Next machine', 'next-machine'), does('Previous machine', 'previous-machine'),
      does('Switch between terminal and preview', 'preview'), does('Reload preview', 'reload-preview'), '-',
      does('Increase terminal text size', 'bigger'), does('Decrease terminal text size', 'smaller'), does('Reset terminal text size', 'reset'), '-',
      // Statistics is opened from the sidebar's foot; this line reaches it while the sidebar is hidden.
      ...(!ui.only && serves('usage.read') ? [does('Statistics', 'statistics')] : []), does('Settings', 'settings')] },
    { text: 'Window', items: [{ text: 'Minimize', do: () => windowDoes('minimize') }, { text: caption.max ? 'Restore' : 'Maximize', do: () => windowDoes('maximize') }] },
    '-',
    { text: 'About Align52', do: () => open({ kind: 'settings', at: 'general' }) },
    // Closing the window leaves Align52 in the notification area, with its tab at the top of the screen; this ends it.
    { text: 'Quit Align52', do: () => windowDoes('quit') },
  ];
}

/** Opens the menu under its button, from a click or from the keyboard. */
export function openMenu(run: Run, e: Event = new Event('menu')) {
  const button = document.querySelector('#menu-button');
  if (button) void popup(e, menus(run), button);
}

/** The menu button. Pressing it leaves the keyboard where it is: Edit's commands act on what has it. */
export function MenuButton({ run }: { run: Run }) {
  return (
    <ActionKey rank="quiet" square type="button" class="ib" id="menu-button" title={`Menu  ${spell('⌥')}`} aria-label="Menu" aria-haspopup="menu"
      onPointerDown={(e) => e.preventDefault()} onClick={(e) => openMenu(run, e)}><I n="menu" /></ActionKey>
  );
}

/** The caption buttons, as Windows 11 draws its own: hairline glyphs ten pixels across, Close red under the pointer. */
export function Caps() {
  const cap = (what: Does, label: string, glyph: preact.JSX.Element) => (
    <span class="window-control"><ActionKey rank="quiet" square class={`wb ${what}`} show={caption.down===what ? 'pressed' : caption.over===what ? 'hover' : undefined}
      aria-label={label} onClick={() => windowDoes(what)}>
      <svg viewBox="0 0 10 10" aria-hidden="true">{glyph}</svg>
    </ActionKey></span>
  );
  return (
    <span class="wbs" role="group" aria-label="Window">
      {cap('minimize', 'Minimize', <path d="M0 5.5h10" />)}
      {cap('maximize', caption.max ? 'Restore' : 'Maximize', caption.max
        ? <><path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" /><rect x=".5" y="2.5" width="7" height="7" rx="1" /></>
        : <rect x=".5" y=".5" width="9" height="9" rx="1" />)}
      {cap('close', 'Close window', <path d="M.5.5l9 9M9.5.5l-9 9" />)}
    </span>
  );
}
