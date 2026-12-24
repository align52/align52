// The wheel over a program that scrolls itself: a full-screen agent, or a pager. The program is told lines; what the
// fingers did is pixels. xterm.js tells one line for an event whatever its length, and takes a trackpad's pixels at
// 0.3 of what they are, so most of a fling never reached the program, and the less the busier the machine, since the
// system then joins events into fewer, longer ones. Here every line's height the fingers move is one line told, all of
// an event's lines in one message, sent within the event.
import type { Terminal } from '@xterm/xterm';
import { WheelLines } from './terminal-moved.ts';

type Core = {
  screenElement: HTMLElement;
  buffer: { hasScrollback: boolean };
  _bufferService: { rows: number };
  coreMouseService: { activeProtocol: string; triggerMouseEvent(e: object): boolean };
  coreService: { decPrivateModes: { applicationCursorKeys: boolean }; triggerDataEvent(data: string, user: boolean): void };
  _mouseService: { getMouseReportCoords(e: MouseEvent, el: HTMLElement): { col: number; row: number; x: number; y: number } | undefined };
  _renderService: { dimensions: { css: { cell: { height: number } } } };
  _writeBuffer?: { handleUserInput?(): void };
  _store: { _toDispose?: Iterable<object> };
};
const coreOf = (term: Terminal) => (term as unknown as { _core: Core })._core;

/** One notch of a mouse wheel in pixels, as macOS counts the slowest one. */
const NOTCH = 4.000244140625;
/** The lines a notch is elsewhere, as Windows and Linux terminals have it. */
const NOTCH_LINES = 3;

/** The wheel's way in pixels, and whether it is a wheel that turns in notches rather than a trackpad. */
export function travel(e: Pick<WheelEvent, 'deltaY' | 'deltaMode'> & { wheelDeltaY?: number }, line: number, rows: number): { pixels: number; notch: boolean } {
  const { deltaY, deltaMode, wheelDeltaY = 0 } = e;
  if (deltaMode === 1) return { pixels: deltaY * line, notch: true };
  if (deltaMode === 2) return { pixels: deltaY * rows * line, notch: true };
  if (deltaY && !Number.isInteger(deltaY) && Number.isInteger(deltaY / NOTCH)) return { pixels: deltaY, notch: true };
  // A trackpad's own count is three times its pixels in WebKit; a wheel's is 120 a notch everywhere.
  if (Math.abs(deltaY) >= 50 && wheelDeltaY && wheelDeltaY % 120 === 0 && wheelDeltaY !== -3 * deltaY)
    return { pixels: (-wheelDeltaY / 120) * NOTCH_LINES * line, notch: true };
  return { pixels: deltaY, notch: false };
}

/** Tells the terminal's program the wheel. `together` is given what sends an event's lines, to send them as one. */
export function forwardWheel(term: Terminal, together: (tell: () => void) => void) {
  const core = coreOf(term), lines = new WheelLines(), told = () => !['NONE', 'X10'].includes(core.coreMouseService.activeProtocol);
  const forward = (e: WheelEvent) => {
    const mouse = core.coreMouseService, listens = told();
    // The terminal's own history: the browser scrolls it (terminal-rows.ts).
    if (!listens && core.buffer.hasScrollback) return true;
    // With ⇧ the wheel goes sideways.
    if (!e.deltaY || e.shiftKey) return false;
    const line = core._renderService.dimensions.css.cell.height, way = travel(e, line, core._bufferService.rows);
    const n = lines.take(way.pixels * (e.altKey || e.ctrlKey ? term.options.fastScrollSensitivity ?? 5 : 1), line, way.notch);
    const at = n && listens ? core._mouseService.getMouseReportCoords(e, core.screenElement) : undefined;
    if (n) together(() => {
      const arrow = `\x1b${core.coreService.decPrivateModes.applicationCursorKeys ? 'O' : '['}${n < 0 ? 'A' : 'B'}`;
      if (!listens) core.coreService.triggerDataEvent(arrow.repeat(Math.abs(n)), true);
      // Button 4 is the wheel; up is 0 and down 1.
      else if (at) for (let i = 0; i < Math.abs(n); i++) mouse.triggerMouseEvent({ ...at, button: 4, action: n < 0 ? 0 : 1, ctrl: e.ctrlKey, alt: e.altKey, shift: false });
    });
    e.preventDefault();
    e.stopPropagation();
    return false;
  };
  // While a program listens to the mouse, xterm.js listens to the wheel for it and asks here.
  term.attachCustomWheelEventHandler(forward);
  // It also listens at all other times, for full-screen programs that do not, and may stop what the wheel does. With such
  // a listener Chromium asks the page before it scrolls the history, a frame later than it could: there it is taken off,
  // and one is there only while such a program is. In WebKit it stays: it scrolls in the same frame all the same, and
  // over a history with nothing in it yet it swallows the wheel, and every turn after it, when the terminal has none.
  if (!/Chrome\//.test(navigator.userAgent)) return;
  for (const part of core._store._toDispose ?? []) {
    const listener = part as { _type?: string; _node?: HTMLElement; dispose(): void };
    if (listener._type !== 'wheel' || listener._node !== term.element) continue;
    listener.dispose();
    const pager = (e: WheelEvent) => void (told() || forward(e));
    const attend = () => {
      term.element!.removeEventListener('wheel', pager);
      if (term.buffer.active.type === 'alternate') term.element!.addEventListener('wheel', pager, { passive: false });
    };
    term.buffer.onBufferChange(attend);
    attend();
  }
}

/** What comes next from the program is read as it comes, as after a key: xterm.js puts it off to a timer of its own
 *  otherwise, and a picture that came just before a frame would wait for the one after. */
export const parseAtOnce = (term: Terminal) => coreOf(term)._writeBuffer?.handleUserInput?.();
