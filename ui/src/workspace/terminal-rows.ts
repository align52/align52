// The rows of a terminal on screen. xterm.js writes every letter as before (its own row factory: the same type, colours
// and spans), but its renderer builds all rows of the screen anew for each line it moves, and shows whole lines only.
// Here a row, once drawn, is kept as long as its cells are the same, and moves with the text:
//
// - The history is a scrolled page. Its rows lie in a scroller of the browser's own at their places in the whole output,
//   with a screen of rows drawn above and below what is seen. The browser moves it, pixel for pixel with the fingers
//   and with the system's momentum, also while this page is busy; a frame that only moves builds nothing, and a line
//   that comes near is built once, before it is seen.
// - A full-screen program (an agent that scrolls itself) repaints its whole list for every step. The rows that only
//   moved are found by their cells and moved together, as one layer; the lines that came in are the only ones built.
//   After the person's own wheel the layer glides from line to line instead of jumping.
//
// xterm.js stays the model: where the view is (`ydisp`), whether it follows the output, the selection, the links and the
// search's rings are its own. What is used of its insides is listed in `inside` and checked once, at the first terminal:
// should another version of xterm.js lack any of it, the terminal draws as xterm.js draws and nothing is lost.
import type { Terminal } from '@xterm/xterm';
import { moved } from './terminal-moved.ts';

// The parts of xterm.js 6.0.0 this takes hold of (its version is pinned in package.json).
type Line = { _data: Uint32Array; _combined: Record<string, string>; _extendedAttrs: Record<string, { ext: number } | undefined> };
type Lines = { length: number; get(i: number): Line | undefined; onTrim(f: (n: number) => void): { dispose(): void } };
type Buffer = { lines: Lines; ybase: number; ydisp: number; x: number; y: number };
type Cell = [number, number];
type Decoration = { marker: { line: number }; options: { x?: number; width?: number; height?: number; layer?: string }; backgroundColorRGB?: { rgba: number }; foregroundColorRGB?: { rgba: number } };
type Renderer = {
  dimensions: { css: { canvas: { width: number; height: number }; cell: { width: number; height: number } }; device: { cell: { height: number }; canvas: { height: number } } };
  _rowFactory: { createRow(...a: unknown[]): HTMLElement[]; handleSelectionChanged(start?: Cell, end?: Cell, column?: boolean): void };
  _rowContainer: HTMLElement; _selectionContainer: HTMLElement; _rowElements: HTMLElement[]; _widthCache: unknown;
  _refreshRowElements(): void; _updateDimensions(): void; _setCellUnderline(x: number, x2: number, y: number, y2: number, cols: number, on: boolean): void;
  renderRows(start: number, end: number): void; handleSelectionChanged(start?: Cell, end?: Cell, column?: boolean): void; clear(): void;
};
type Core = {
  screenElement: HTMLElement;
  buffer: Buffer;
  optionsService: { rawOptions: { cursorBlink: boolean; cursorStyle: string; cursorInactiveStyle: string }; onOptionChange(f: () => void): void };
  coreService: { decPrivateModes: { cursorBlink?: boolean; cursorStyle?: string; synchronizedOutput: boolean }; isCursorHidden: boolean; isCursorInitialized: boolean };
  _bufferService: { cols: number; rows: number; isUserScrolling: boolean; buffers: { alt: Buffer } };
  _coreBrowserService: { isFocused: boolean; dpr: number };
  _decorationService: { decorations: Iterable<Decoration> };
  _themeService: { onChangeColors(f: () => void): void };
  _mouseService: { getCoords(e: { clientX: number; clientY: number }, el: HTMLElement, cols: number, rows: number, selection?: boolean): Cell | undefined };
  _renderService: { _renderer: { value?: Renderer }; addRefreshCallback(f: () => void): number; refreshRows(a: number, b: number): void };
  _viewport: {
    _onRequestScrollLines: { fire(n: number): void }; _handleScroll(): void; _sync(): void; queueSync(): void; scrollLines(n: number): void; scrollToLine(n: number): void;
    _scrollableElement: { updateOptions(o: object): void; setScrollDimensions(d: object): void; setScrollPosition(p: object): void };
  };
  _store: { _toDispose?: Iterable<object> };
};
function inside(term: Terminal): Core | null {
  const core = (term as unknown as { _core?: Core })._core, r = core?._renderService?._renderer?.value, v = core?._viewport;
  const there = [r?._rowFactory?.createRow, r?._rowContainer, r?._selectionContainer, r?._rowElements, r?._widthCache, r?._refreshRowElements, r?._updateDimensions, r?._setCellUnderline,
    r?.renderRows, r?.handleSelectionChanged, r?.clear, core?.buffer?.lines?.get(0)?._data, core?.buffer?.lines?.onTrim, core?._bufferService?.buffers?.alt, core?._mouseService?.getCoords,
    core?._decorationService, core?._themeService?.onChangeColors, core?._coreBrowserService, core?.optionsService?.rawOptions, core?.coreService?.decPrivateModes, core?.screenElement,
    core?._renderService?.addRefreshCallback, v?._onRequestScrollLines, v?._handleScroll, v?._sync, v?.queueSync, v?.scrollLines, v?.scrollToLine, v?._scrollableElement?.updateOptions];
  return there.every(Boolean) ? core! : null;
}

/** Tells when it is put into the page: an element moved to another pane is scrolled to its start by the browser. */
class Scroller extends HTMLElement {
  placed = () => {};
  connectedCallback() {
    this.placed();
  }
}
if (!customElements.get('term-scroll')) customElements.define('term-scroll', Scroller);

/** A row that is drawn, and what it was drawn from. */
type Row = { el: HTMLElement; data: Uint32Array; hash: number; extra: string; mark: string; age: number; top: number };

/** Rows drawn beyond each edge of the screen, in screens; and how many are kept before the farthest are taken away. */
const AHEAD = 1, KEEP = 2;
/** The most rows built beyond the edge in one frame, unless the view moves faster. */
const FILL = 8;
/** Rows taken away that are kept to be written again. */
const SPARE = 60;
/** Lines the output may drop from its start before the rows are numbered anew (never while the person scrolls). */
const DROPPED = 2000;
/** How long after the last movement the view counts as at rest, and after the last output the terminal. */
const REST_MS = 160, QUIET_MS = 400;
/** A full-screen program's answer to the wheel glides when it comes this soon after it, for as long as the steps are apart. */
const ANSWER_MS = 400, GLIDE = { first: 70, least: 16, most: 110 };
const still = matchMedia('(prefers-reduced-motion: reduce)');

/** The cells of a line as one number, 0 for one with nothing on it: rows with the same number are compared in full. */
function hashOf(data: Uint32Array, extra: string) {
  let h = 0x811c9dc5, some = 0;
  for (let i = 0; i < data.length; i += 3) {
    const c = data[i]!, fg = data[i + 1]!, bg = data[i + 2]!;
    // A written space is as empty as a cell never written, unless it has a ground, a line or is inverse.
    some |= ((c & 0x1fffff) === 32 ? 0 : c & 0x1fffff) | (bg & 0x3ffffff) | (fg & 0x94000000);
    h = Math.imul(h ^ c, 0x01000193); h = Math.imul(h ^ fg, 0x01000193); h = Math.imul(h ^ bg, 0x01000193);
  }
  for (let i = 0; i < extra.length; i++) h = Math.imul(h ^ extra.charCodeAt(i), 0x01000193);
  return some || extra ? h | 1 : 0;
}
function same(a: Uint32Array, b: Uint32Array) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
/** What a line says beside its cells: joined characters, and the underlines and links of cells. xterm.js leaves what
 *  was there when a cell is written anew, and only the cell's own mark says whether it still counts. */
function extraOf(line: Line) {
  let s = '';
  for (const x in line._combined) if (line._data[+x * 3]! & 0x200000) s += x + line._combined[x];
  for (const x in line._extendedAttrs) if (line._data[+x * 3 + 2]! & 0x10000000) s += `;${x}:${line._extendedAttrs[x]?.ext}`;
  return s;
}

export class TerminalRows {
  private readonly core: Core;
  private readonly renderer: Renderer;
  private readonly scroller = document.createElement('term-scroll') as Scroller;
  /** Gives the scroller its height. */
  private readonly space = document.createElement('div');
  /** Holds the search's rings, which xterm.js places from the view's first line. */
  private readonly rings: HTMLElement | null;
  private lines: Lines;
  private trims: { dispose(): void };
  /** Lines the buffer has dropped from its start: a line's number is this and its index, and stays its own. */
  private dropped = 0;
  /** The number of the line at the scroller's start. */
  private base = 0;
  /** The drawn rows, one after the other, and the number of the first. */
  private rows: Row[] = [];
  private from = 0;
  /** Grows with each change of the look: what was drawn before is drawn anew. */
  private age = 0;
  private h = 1;
  /** Where the scroller was when it was last read or put there. */
  private at = 0;
  /** The farthest the scroller goes. */
  private limit = 0;
  /** What of a pixel the scroller could not take when it was put to a line: the rows stand that much higher. */
  private nudge = 0;
  /** Taken out of the page or never put into it: where the scroller says it is means nothing. */
  private lost = true;
  /** The size changed and the frame that draws it is still to come. */
  private resized = false;
  private queued = false;
  private filling = false;
  private hovered = false;
  /** Nothing was written for a while. */
  private quiet = false;
  private quietTimer = 0;
  private speed = 0;
  private movedAt = -Infinity;
  private restTimer = 0;
  private link: { x: number; x2: number; y: number; y2: number; cols: number } | null = null;
  private selection: { start: Cell; end: Cell; column: boolean } | null = null;
  private selected = '';
  /** Rows built since the start, for the checks. */
  built = 0;

  // A full-screen program: its screen's rows from top to bottom, and the part of it that moves.
  private alt = false;
  private screen: Row[] = [];
  private readonly block = document.createElement('div');
  private readonly sheet = document.createElement('div');
  /** The first and last screen row of the moving part, and how many lines its rows' places are ahead of the screen's. */
  private part: { top: number; end: number; ahead: number } | null = null;
  private wheelAt = -Infinity;
  private stepAt = -Infinity;
  private pace = GLIDE.first;
  private glide: { by: number; at: number; ms: number; run: Animation } | null = null;
  private flatTimer = 0;

  static on(term: Terminal): TerminalRows | null {
    const core = inside(term);
    return core && new TerminalRows(core);
  }

  private constructor(core: Core) {
    this.core = core;
    const r = (this.renderer = core._renderService._renderer.value!), screen = core.screenElement;
    this.lines = core.buffer.lines;
    this.trims = this.lines.onTrim((n) => void (this.dropped += n));
    this.scroller.className = 'term-scroll';
    // Never a stop of the Tab key: the terminal's own text field has the keyboard.
    this.scroller.tabIndex = -1;
    this.block.className = 'term-block';
    this.sheet.className = 'term-sheet';
    this.block.append(this.sheet);
    for (const el of r._rowElements.splice(0)) el.remove();
    this.space.append(r._rowContainer, r._selectionContainer);
    this.scroller.append(this.space);
    screen.append(this.scroller);
    this.rings = screen.querySelector('.xterm-decoration-container');
    if (this.rings) this.space.append(this.rings);

    // The renderer, row by row.
    r._refreshRowElements = () => {};
    const sized = r._updateDimensions;
    r._updateDimensions = () => {
      sized.call(r);
      this.sized();
    };
    r.renderRows = () => this.draw();
    r.clear = () => this.forget();
    r.handleSelectionChanged = (start, end, column) => this.select(start, end, !!column);
    r._setCellUnderline = (x, x2, y, y2, cols, on) => {
      const d = core.buffer.ydisp;
      this.link = on ? { x: y < 0 ? 0 : x, x2, y: y + d, y2: y2 + d, cols } : null;
      this.draw();
    };
    core.optionsService.onOptionChange(() => void this.age++);
    core._themeService.onChangeColors(() => void this.age++);

    // The view. xterm.js asks for lines; where they are in pixels, and the mark at the edge, are kept here.
    const v = core._viewport, bar = v._scrollableElement, options = bar.updateOptions;
    bar.updateOptions = (o) => options.call(bar, { ...o, handleMouseWheel: false });
    bar.updateOptions({});
    v._handleScroll = () => {};
    v._sync = v.queueSync = () => this.queue();
    v.scrollLines = (n) => this.go(core.buffer.ydisp + n);
    v.scrollToLine = (n) => this.go(n);

    // A cell under the pointer: the view may start within a line, and end within one more than the screen has.
    const m = core._mouseService, coords = m.getCoords;
    m.getCoords = (e, el, cols, rows, selection) => {
      const by = el === screen ? this.into : 0;
      return coords.call(m, by ? { clientX: e.clientX, clientY: e.clientY + by } : e, el, cols, by ? rows + 1 : rows, selection);
    };
    // The same for the rings: the row that is only partly in view has its rings too.
    for (const part of core._store._toDispose ?? []) {
      const p = part as { _decorationElements?: unknown; _bufferService?: Core['_bufferService'] };
      if (p._decorationElements && p._bufferService) p._bufferService = Object.create(p._bufferService, { rows: { get: () => core._bufferService.rows + 1 } }) as Core['_bufferService'];
    }

    this.scroller.placed = () => {
      this.lost = true;
      requestAnimationFrame(() => this.sync());
    };
    this.scroller.addEventListener('scroll', () => this.scrolled(), { passive: true });
    // Shown again after it was hidden, or given another size.
    new ResizeObserver(() => {
      this.lost = true;
      this.sync();
    }).observe(this.scroller);
    // What is above and below is drawn when the pointer comes, before the fingers move.
    screen.addEventListener('pointerenter', () => ((this.hovered = true), this.queue()));
    screen.addEventListener('pointerleave', () => (this.hovered = false));
    this.sized();
    this.draw();
  }

  /** How far into its first line the view starts, in pixels. */
  get into() {
    if (this.alt || this.lost) return 0;
    return Math.max(0, Math.min(this.h, this.pos() - this.core.buffer.ydisp * this.h));
  }

  /** The person turned the wheel over a program that scrolls itself. */
  wheeled() {
    this.wheelAt = performance.now();
  }

  dispose() {
    this.trims.dispose();
    for (const timer of [this.restTimer, this.flatTimer, this.quietTimer]) clearTimeout(timer);
    this.glide?.run.cancel();
  }

  // --- sizes and looks -----------------------------------------------------------------------------------------------

  /** Takes the cell's size. A row is a whole number of the screen's own pixels high: xterm.js spreads what is missing
   *  to the next whole pixel of the whole screen over all of its rows, and none of them would start on one. */
  private sized() {
    const { css, device } = this.renderer.dimensions, { rows } = this.core._bufferService;
    css.cell.height = device.cell.height / this.core._coreBrowserService.dpr;
    css.canvas.height = css.cell.height * rows;
    this.core.screenElement.style.height = `${css.canvas.height}px`;
    this.h = css.cell.height || 1;
    this.space.style.setProperty('--row-h', `${this.h}px`);
    this.space.style.setProperty('--row-w', `${css.canvas.width}px`);
    this.age++;
    this.lost = this.resized = true;
  }

  private forget() {
    this.flat();
    for (const row of [...this.rows, ...this.screen]) this.drop(row);
    this.rows = [];
    this.screen = [];
  }

  // --- one row -------------------------------------------------------------------------------------------------------

  private readonly spare: Row[] = [];
  private make(): Row {
    return this.spare.pop() ?? { el: document.createElement('div'), data: new Uint32Array(0), hash: 0, extra: '', mark: '', age: -1, top: NaN };
  }
  private drop(row: Row) {
    row.el.remove();
    row.age = -1;
    if (this.spare.length < SPARE) this.spare.push(row);
  }
  private put(row: Row, top: number) {
    if (row.top !== top) row.el.style.top = `${(row.top = top)}px`;
  }

  /** What shows on a row beside its line: the cursor, the selection, a link under the pointer, the search's marks. */
  private marks(): (index: number) => string {
    const { core, link, selection } = this, b = core.buffer, o = core.optionsService.rawOptions, modes = core.coreService.decPrivateModes;
    const cursor = b.ybase + b.y, focused = core._coreBrowserService.isFocused;
    const shape = core.coreService.isCursorHidden || !core.coreService.isCursorInitialized ? 'hidden' :
      `${modes.cursorStyle ?? o.cursorStyle}/${modes.cursorBlink ?? o.cursorBlink}/${o.cursorInactiveStyle}/${focused}`;
    const drawn = new Map<number, string>();
    for (const d of core._decorationService.decorations)
      for (let i = 0; i < (d.options.height ?? 1); i++) {
        const y = d.marker.line + i;
        drawn.set(y, `${drawn.get(y) ?? ''}d${d.options.x ?? 0},${d.options.width ?? 1},${d.options.layer},${d.backgroundColorRGB?.rgba},${d.foregroundColorRGB?.rgba}`);
      }
    return (y) => {
      let s = drawn.size ? drawn.get(y) ?? '' : '';
      if (y === cursor) s += `c${Math.min(b.x, core._bufferService.cols - 1)},${shape}`;
      if (link && y >= link.y && y <= link.y2) s += `l${y === link.y ? link.x : 0},${(y === link.y2 ? link.x2 : link.cols) - 1}`;
      if (selection && y >= selection.start[1] && y <= selection.end[1]) {
        const { start, end, column } = selection;
        s += column ? `s${start[0]}|${end[0]}` : `s${y === start[1] ? start[0] : 0}-${y === end[1] ? end[0] : 'end'}`;
        s += focused;
      }
      return s;
    };
  }

  /** Draws a row of the buffer into `row`, unless it shows it already. */
  private show(row: Row, line: Line, y: number, mark: string) {
    const extra = extraOf(line);
    if (row.age === this.age && row.mark === mark && row.extra === extra && same(row.data, line._data)) return;
    if (row.data.length === line._data.length) row.data.set(line._data);
    else row.data = line._data.slice();
    row.extra = extra;
    row.mark = mark;
    row.age = this.age;
    row.hash = this.alt ? hashOf(row.data, extra) : 0;
    this.write(row, line, y);
  }
  private write(row: Row, line: Line, y: number) {
    const { core, link, renderer: r } = this, b = core.buffer, o = core.optionsService.rawOptions, modes = core.coreService.decPrivateModes;
    const cols = core._bufferService.cols, linked = link && y >= link.y && y <= link.y2;
    this.built++;
    row.el.replaceChildren(...r._rowFactory.createRow(line, y, y === b.ybase + b.y, modes.cursorStyle ?? o.cursorStyle, o.cursorInactiveStyle, Math.min(b.x, cols - 1),
      modes.cursorBlink ?? o.cursorBlink, r.dimensions.css.cell.width, r._widthCache,
      linked ? (y === link.y ? link.x : 0) : -1, linked ? (y === link.y2 ? link.x2 : link.cols) - 1 : -1));
  }

  // --- drawing -------------------------------------------------------------------------------------------------------

  private draw() {
    // Within a synchronized frame (mode 2026) the screen is half written: xterm.js asks again at the frame's end.
    if (this.core.coreService.decPrivateModes.synchronizedOutput) return;
    this.resized = false;
    const { core } = this, b = core.buffer, alt = b === core._bufferService.buffers.alt;
    if (b.lines !== this.lines) {
      // Another screen, or the terminal was reset: its lines are other lines.
      this.trims.dispose();
      this.lines = b.lines;
      this.trims = b.lines.onTrim((n) => void (this.dropped += n));
      this.dropped = this.base = 0;
      this.lost = true;
      this.forget();
    }
    if (alt !== this.alt) {
      this.alt = alt;
      this.scroller.classList.toggle('still', alt);
      this.forget();
    }
    if (alt) this.drawScreen();
    this.quiet = false;
    clearTimeout(this.quietTimer);
    if (!alt) this.quietTimer = window.setTimeout(() => ((this.quiet = true), this.queue()), QUIET_MS);
    this.sync();
  }

  private queue() {
    // A history that was cleared has nothing to be scrolled back to: the view follows the output again. (An agent that
    // writes all of its session anew clears it first, and left the view at the start of it.)
    const { core } = this;
    if (!core.buffer.ybase && core.buffer !== core._bufferService.buffers.alt) core._bufferService.isUserScrolling = false;
    if (this.queued) return;
    this.queued = true;
    // Runs after the frame's own drawing, which may have done it already.
    core._renderService.addRefreshCallback(() => this.queued && this.sync());
  }

  /** A line's place in the scroller. */
  private y(number: number) {
    return (number - this.base) * this.h;
  }
  /** Where the view starts, in pixels from the first line there is. */
  private pos() {
    const { ybase } = this.core.buffer;
    if (this.at >= this.limit) return ybase * this.h;
    return Math.max(0, Math.min(ybase * this.h, this.at - this.nudge - this.y(this.dropped)));
  }

  /** xterm.js, or a key, moves the view to a line: at once, and to the line's start. */
  private go(line: number) {
    const b = this.core.buffer, by = Math.max(0, Math.min(b.ybase, line)) - b.ydisp;
    if (by || this.into) this.lost = true;
    if (by) this.core._viewport._onRequestScrollLines.fire(by);
    this.queue();
  }

  /** The browser moved the view. */
  private scrolled() {
    if (this.lost || this.alt || this.resized) return;
    const now = this.scroller.scrollTop;
    // What was put there from here says nothing new.
    if (Math.abs(now - this.at) < 1) return;
    const b = this.core.buffer;
    this.speed = Math.abs(now - this.at) / this.h;
    this.at = now;
    this.limit = this.scroller.scrollHeight - this.scroller.clientHeight;
    this.movedAt = performance.now();
    clearTimeout(this.restTimer);
    this.restTimer = window.setTimeout(() => this.queue(), REST_MS);
    // Any pixel away from the end is a line up: from there on the view stays where the person has it.
    const line = Math.min(b.ybase, Math.floor(this.pos() / this.h + 1e-3));
    if (line !== b.ydisp) this.core._viewport._onRequestScrollLines.fire(line - b.ydisp);
    this.queue();
  }

  /** Brings the page in line with xterm.js: the scroller's height and place, the rows in and around the view. */
  private sync() {
    const { core, scroller, h } = this, b = core.buffer, { rows } = core._bufferService;
    this.queued = false;
    if (b.lines !== this.lines || this.resized) return this.draw();
    const moving = performance.now() - this.movedAt < REST_MS, half = core.coreService.decPrivateModes.synchronizedOutput;
    // A half-written screen is not looked at, but the person may move the view meanwhile.
    if (half && !moving) return;
    if (!scroller.isConnected || !scroller.clientHeight) {
      // Out of sight: no more is kept than what is seen first.
      this.lost = true;
      this.spare.length = 0;
      while (this.rows.length > rows) this.from < this.dropped + b.ydisp ? (this.rows.shift()!.el.remove(), this.from++) : this.rows.pop()!.el.remove();
      return;
    }
    // Lines dropped from the start leave an empty stretch above the first one there is. It is closed at rest, or when
    // the view follows the output, or has come to it.
    const gap = this.dropped - this.base, into = this.into;
    let renumbered = false;
    if (gap && (b.ydisp === b.ybase ? gap > DROPPED : !moving || this.at < this.y(this.dropped) + h)) {
      this.base = this.dropped;
      this.lost = renumbered = true;
    }
    const last = (this.dropped + b.ybase - this.base) * h, tall = `${this.alt ? rows * h : Math.floor(last + 1e-3) + rows * h}px`;
    const grew = this.space.style.height !== tall;
    if (grew) this.space.style.height = tall;

    // The view is not where xterm.js has it: the output moved on with the view at its end, or a key or a search did.
    // The rows are laid where it will stand, and it is put there after them: the page is laid out once.
    const line = this.lost ? -1 : Math.floor(this.pos() / h + 1e-3);
    const end = Math.floor(last + 1e-3), short = Math.abs(end - last) < 1e-3 ? 0 : end - last;
    const put = this.alt ? this.lost || this.nudge !== 0 : line !== b.ydisp || (b.ydisp === b.ybase && (this.at < this.limit || this.nudge !== short));
    if (put) this.aim(this.alt ? 0 : (this.dropped + b.ydisp - this.base) * h + (renumbered && b.ydisp < b.ybase ? into : 0));
    if (put || grew) this.limit = this.alt ? 0 : end;
    if (!moving) this.speed = 0;
    if (!this.alt) this.fill(renumbered, half);
    if (put) {
      if (scroller.scrollTop !== this.at) scroller.scrollTop = this.at;
      this.at = scroller.scrollTop;
      this.limit = scroller.scrollHeight - scroller.clientHeight;
    }
    this.paintSelection();
    if (this.rings) this.rings.style.top = `${this.alt ? 0 : this.y(this.dropped + b.ydisp) + this.nudge}px`;
    const bar = core._viewport._scrollableElement;
    bar.setScrollDimensions({ height: rows * h, scrollHeight: b.lines.length * h });
    bar.setScrollPosition({ scrollTop: this.alt ? b.ydisp * h : this.pos() });
  }

  /** Takes `to` for the place where the view starts. The scroller stands on whole pixels, the rows make up the rest. */
  private aim(to: number) {
    this.at = Math.floor(to + 1e-3);
    const nudge = Math.abs(this.at - to) < 1e-3 ? 0 : this.at - to;
    if (nudge !== this.nudge) {
      this.nudge = nudge;
      this.renderer._rowContainer.style.top = this.renderer._selectionContainer.style.top = nudge ? `${nudge}px` : '';
    }
    this.lost = false;
  }

  /** The rows seen are there and right; then those beyond the edges, a few each frame. */
  private fill(renumbered: boolean, half: boolean) {
    const b = this.core.buffer, { rows } = this.core._bufferService, first = this.dropped, end = first + b.lines.length;
    const top = first + b.ydisp, foot = Math.min(end, top + rows + (this.into ? 1 : 0)), holder = this.renderer._rowContainer;
    // Rows of lines that are gone, and all of them when the view jumped away from what is drawn.
    if (this.rows.length && (top > this.from + this.rows.length || foot < this.from)) {
      for (const row of this.rows) this.drop(row);
      this.rows = [];
    }
    if (!this.rows.length) this.from = top;
    const near = KEEP * rows, lead = Math.max(first, top - near), tail = Math.min(end, foot + near);
    while (this.rows.length && this.from < lead) this.drop(this.rows.shift()!), this.from++;
    while (this.rows.length && this.from + this.rows.length > tail) this.drop(this.rows.pop()!);
    if (!this.rows.length) this.from = top;

    const mark = this.marks();
    this.rows.forEach((row, i) => {
      const n = this.from + i;
      if (renumbered) this.put(row, this.y(n));
      if (!half) this.show(row, this.lines.get(n - first)!, n - first, mark(n - first));
    });
    const add = (before: boolean) => {
      const n = before ? --this.from : this.from + this.rows.length, row = this.make();
      this.put(row, this.y(n));
      this.show(row, this.lines.get(n - first)!, n - first, mark(n - first));
      if (before) this.rows.unshift(row), holder.prepend(row.el);
      else this.rows.push(row), holder.append(row.el);
    };
    while (this.from > top) add(true);
    while (this.from + this.rows.length < foot) add(false);

    // Beyond the edges while the person scrolls or is about to, and once the output rests: a program that writes on and
    // on with nobody at the terminal builds what is seen and no more.
    if (!this.hovered && !this.quiet && !(performance.now() - this.movedAt < REST_MS)) return;
    const above = Math.max(first, top - AHEAD * rows), below = Math.min(end, foot + AHEAD * rows);
    let left = Math.max(FILL, Math.ceil(this.speed * 2));
    while (left > 0 && (this.from > above || this.from + this.rows.length < below)) {
      if (this.from > above) add(true), left--;
      if (left > 0 && this.from + this.rows.length < below) add(false), left--;
    }
    if (this.filling || (this.from <= above && this.from + this.rows.length >= below)) return;
    this.filling = true;
    requestAnimationFrame(() => {
      this.filling = false;
      this.sync();
    });
  }

  // --- the selection -------------------------------------------------------------------------------------------------

  private select(start: Cell | undefined, end: Cell | undefined, column: boolean) {
    this.renderer._rowFactory.handleSelectionChanged(start, end, column);
    this.selection = start && end ? { start, end, column } : null;
    if (!this.resized) this.draw();
  }

  /** Its ground, where the lines are: it moves with them, and is written only when it changes. */
  private paintSelection() {
    const { selection: s, renderer: r, h } = this, { width: w } = r.dimensions.css.cell, wide = r.dimensions.css.canvas.width;
    const boxes: [number, number, number, number][] = [];
    if (s) {
      const [a, b] = [s.start[1], s.end[1]], box = (y: number, x: number, x2: number, n = 1) => {
        if (n > 0) boxes.push([this.alt ? y * h : this.y(this.dropped + y), Math.min(x * w, wide), Math.max(0, Math.min((x2 - x) * w, wide - x * w)), n * h]);
      };
      const all = this.core._bufferService.cols;
      if (s.column) box(a, Math.min(s.start[0], s.end[0]), Math.max(s.start[0], s.end[0]), b - a + 1);
      else if (a === b) box(a, s.start[0], s.end[0]);
      else {
        box(a, s.start[0], all);
        box(a + 1, 0, all, b - a - 1);
        box(b, 0, s.end[0]);
      }
    }
    const key = boxes.join('|');
    if (key === this.selected) return;
    this.selected = key;
    r._selectionContainer.replaceChildren(...boxes.map(([top, left, width, height]) => {
      const el = document.createElement('div');
      Object.assign(el.style, { top: `${top}px`, left: `${left}px`, width: `${width}px`, height: `${height}px` });
      return el;
    }));
  }

  // --- a full-screen program -----------------------------------------------------------------------------------------

  private drawScreen() {
    const b = this.core.buffer, { rows } = this.core._bufferService, holder = this.renderer._rowContainer, mark = this.marks();
    // A selection lies over all of the screen as one ground, and a new size or look draws every row anew.
    if (this.part && (this.selection || this.screen.length !== rows || this.screen.some((r) => r.age !== this.age))) this.flat();
    while (this.screen.length > rows) this.drop(this.screen.pop()!);
    while (this.screen.length < rows) {
      const row = this.make();
      this.screen.push(row);
      holder.append(row.el);
    }
    const lines = Array.from({ length: rows }, (_, y) => b.lines.get(b.ydisp + y));
    if (lines.some((l) => !l)) return;
    const other = this.screen.reduce((n, row, y) => n + (row.age === this.age && !same(row.data, lines[y]!._data) ? 1 : 0), 0);
    if (other > 3 && !this.selection) {
      const now = lines.map((l) => hashOf(l!._data, extraOf(l!)));
      const step = moved(this.screen.map((r) => r.hash), now, this.part);
      if (step) this.shift(step);
    }
    this.screen.forEach((row, y) => {
      this.put(row, this.part && y >= this.part.top && y <= this.part.end ? (y + this.part.ahead - this.part.top) * this.h : y * this.h);
      this.show(row, lines[y]!, b.ydisp + y, mark(b.ydisp + y));
    });
  }

  /** The rows `top` to `end` show what stood `by` rows further down: they go up together, and new ones come in. */
  private shift({ top, end, by }: { top: number; end: number; by: number }) {
    const { screen, sheet, block, h } = this, size = end - top + 1, now = performance.now();
    const offset = this.offset(now);
    if (!this.part || this.part.top !== top || this.part.end !== end) {
      this.flat();
      this.part = { top, end, ahead: by > 0 ? 0 : size };
      screen[end + 1] ? screen[end + 1]!.el.before(block) : this.renderer._rowContainer.append(block);
      for (let y = top; y <= end; y++) sheet.append(screen[y]!.el), this.put(screen[y]!, (y + this.part.ahead - top) * h);
      Object.assign(block.style, { top: `${top * h}px`, height: `${size * h}px` });
      sheet.style.height = `${2 * size * h}px`;
    }
    const part = this.part;
    // The sheet has room for twice what is seen; at its edge the rows are laid at its other end again.
    if (part.ahead + by < 0 || part.ahead + by > size) {
      const over = (by > 0 ? 0 : size) - part.ahead;
      part.ahead += over;
      for (const row of [...this.leaving, ...screen.slice(top, end + 1)]) this.put(row, row.top + over * h);
    }
    part.ahead += by;
    const kept = screen.slice(top, end + 1), gone = by > 0 ? kept.splice(0, by) : kept.splice(by);
    const fresh = gone.map(() => this.make());
    screen.splice(top, size, ...(by > 0 ? [...kept, ...fresh] : [...fresh, ...kept]));
    if (by > 0) sheet.append(...fresh.map((r) => r.el));
    else sheet.prepend(...fresh.map((r) => r.el));
    this.leaving.push(...gone);

    // After the person's own wheel the lines glide to their place, as long as the steps are apart; else they are there.
    const answers = now - this.wheelAt < ANSWER_MS && !still.matches;
    const apart = now - this.stepAt;
    this.stepAt = now;
    this.pace = apart > 2 * GLIDE.most ? GLIDE.first : Math.max(GLIDE.least, Math.min(GLIDE.most, (this.pace + apart) / 2));
    const most = (size / 2) * h, left = answers ? Math.max(-most, Math.min(most, offset + by * h)) : 0;
    // What is out of sight for good, and with no glide everything that went out.
    this.leaving = this.leaving.filter((row) => {
      const y = row.top - part.ahead * h + left, seen = left !== 0 && y > -h && y < size * h;
      if (!seen) this.drop(row);
      return seen;
    });
    this.glide?.run.cancel();
    this.glide = null;
    const rest = `translateY(${-part.ahead * h}px)`;
    sheet.style.transform = rest;
    sheet.classList.add('moves');
    if (Math.abs(left) >= 1) {
      const run = sheet.animate([{ transform: `translateY(${left - part.ahead * h}px)` }, { transform: rest }], { duration: this.pace, easing: 'linear' });
      this.glide = { by: left, at: now, ms: this.pace, run };
      run.onfinish = () => {
        if (this.glide?.run !== run) return;
        this.glide = null;
        this.sweep();
      };
    } else this.sweep();
    clearTimeout(this.flatTimer);
    this.flatTimer = window.setTimeout(() => sheet.classList.remove('moves'), 1000);
  }

  /** Rows on their way out of the moving part, in sight until it stands. */
  private leaving: Row[] = [];
  private sweep() {
    for (const row of this.leaving) this.drop(row);
    this.leaving = [];
  }
  private offset(now: number) {
    const g = this.glide;
    return g ? g.by * Math.max(0, 1 - (now - g.at) / g.ms) : 0;
  }

  /** Puts the moving part's rows back among the others. */
  private flat() {
    this.glide?.run.cancel();
    this.glide = null;
    this.sweep();
    clearTimeout(this.flatTimer);
    if (!this.part) return;
    const { top, end } = this.part;
    for (let y = top; y <= end; y++) this.block.before(this.screen[y]!.el), this.put(this.screen[y]!, y * this.h);
    this.block.remove();
    this.sheet.style.transform = '';
    this.sheet.classList.remove('moves');
    this.part = null;
  }
}
