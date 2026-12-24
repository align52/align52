// One terminal on screen: xterm.js on the core's stream (design §9). The engine outlives its
// tab's moves between panes (its element is moved, never rebuilt) and a close to the background
// (its stream closes, the process runs on); reopened, it continues from the offset it has, so
// nothing is redrawn when nothing was missed. xterm.js follows the size marks, so the screen and
// the process agree at every byte; the page only asks for a size (terminal.resize).
import type { Places, PlaceRef } from './places.ts';
import type { Mark, StartTerminal } from '../../../core/proto/protocol.ts';
import { FitAddon } from '@xterm/addon-fit';
import { type ILink, Terminal } from '@xterm/xterm';
import { LOCAL_TARGET, type Stream } from '../client.ts';
import { call, client, fail, records, redraw } from '../page.ts';
import { tabTargetOf, terminalId } from './environments-live.ts';
import { pageClient } from './target-pages.ts';
import { type Look, look as ownLook, snap, terminalOptions } from './appearance.ts';
import { type Found, find, lineAt, pointsAt, range } from './links.ts';
import { LINK, links, ours, spell } from '../keys.ts';
import { FILES, shownPath } from '../system.ts';

import { current, sessionOf, ui } from './model.ts';
import { dragWords } from './board-drag.ts';
import { TerminalRows } from './terminal-rows.ts';
import { forwardWheel, parseAtOnce } from './terminal-wheel.ts';

/** The fewest columns and rows a terminal is ever asked to have. A pane that cannot be measured is no size: one not
 *  laid out yet, hidden, or squeezed to nothing on its way somewhere has no room at all, and xterm.js's fit answers
 *  2 columns by 1 row for it. A shell started at that, or told it, draws its prompt two characters to a line, and on
 *  Windows the console keeps what it drew. Below the floor the terminal keeps the size it has and its pane shows a
 *  part of it. */
export const FLOOR = { cols: 20, rows: 4 };
/** Bytes the core may send ahead of what xterm.js has parsed. */
const WINDOW = 1 << 20;
const encoder = new TextEncoder();
const empty = new Uint8Array(0);
const RELEASE = '\x1b[?9;1000;1002;1003;1004;1005;1006;1015;1016;2004;2026l\x1b[?1l\x1b>\x1b[<u\x1b[=0u\x1b[>4;0m\x1b[?47l\x1b[0m\x1b[?25h';
let look: Look = ownLook();

// Links. An address or a path a terminal prints is a link only while ⌘ is held, as in Mac terminals: then it is
// underlined under the pointer, ⌘-click opens it and ⇧⌘-click shows a file in Finder. A plain click is never a link's:
// it belongs to the program in the terminal. Whether ⌘ is held is said on the page's root, which the styles follow.
// (On Windows the key is Control, as in its terminals: keys.ts LINK.)
const held = (on: boolean) => document.documentElement.toggleAttribute('data-cmd', on);
addEventListener('keydown', (e) => e.key === LINK && held(true), true);
addEventListener('keyup', (e) => e.key === LINK && held(false), true);
addEventListener('blur', () => held(false));
/** What the host says a path is, asked once for a few seconds: null when it does not exist or may not be opened. */
const probes = new Map<string, { at: number; found: Promise<string | null> }>();
function probe(target: string, cwd: string, envTarget = LOCAL_TARGET) {
  if (envTarget !== LOCAL_TARGET) return Promise.resolve(null);
  const key = `${cwd}\n${target}`, had = probes.get(key);
  if (had && Date.now() - had.at < 5000) return had.found;
  if (probes.size > 400) probes.clear();
  const found = call('host.open', { target, cwd, probe: true }).catch(() => null);
  probes.set(key, { at: Date.now(), found });
  return found;
}

/** What the previews take part in (preview.tsx): a link followed with ⌘, which is shown beside the terminal where it
 *  can be and handed to the host otherwise; and output arriving, after which a preview asks whether its file changed. */
export const hooks = {
  follow: (terminal: string, to: Pick<Found, 'kind' | 'target'>, cwd: string, e: Pick<MouseEvent, 'shiftKey' | 'altKey'>) => {
    const envTarget = tabTargetOf(terminal);
    return void call('host.open', {
      target: to.target,
      cwd,
      reveal: e.shiftKey,
      ...(envTarget !== LOCAL_TARGET && to.kind === 'path' ? { environment: envTarget, terminal } : {}),
    }).catch(fail);
  },
  output: (_terminal: string) => {},
};

export class Engine {
  readonly id: string;
  /** `.term`, moved between panes' surfaces as its tab moves. */
  readonly element = document.createElement('div');
  readonly term: Terminal;
  readonly fit = new FitAddon();
  /** Its rows on screen, and how they scroll; null where xterm.js draws them itself. */
  readonly rows: TerminalRows | null;
  private stream: Stream | null = null;
  private opening = false;
  private ended = false;
  /** Bytes this stream carried, and where in the terminal's output they start. */
  private received = 0;
  private base = { offset: 0, at: 0 };
  /** Where a reconnect continues: the terminal offset of the next byte. */
  private resume: number | null = null;
  /** Before the live mark the bytes are history: what they ask is not the program's to read. */
  private replaying = true;
  private reply = false;
  private asked = '';
  private scrollTimer = 0;
  /** While it is scrolled back: how many lines are below, and the way to the end. */
  private readonly more = document.createElement('button');
  private below = 0;
  /** Typed once the stream is live. */
  private queued = '';
  /** The folder its shell says it is in (OSC 7), when it says. */
  private cwd = '';
  /** What the link under the pointer opens, where that is not what its text says: shown at the terminal's foot. */
  private readonly tip = document.createElement('div');
  size: number;
  /** Times the core restarted this stream because it fell behind (measured, never expected). */
  gaps = 0;
  /** The terminal offset the last stream continued from; null when it replayed the ring. */
  resumed: number | null = null;

  constructor(id: string, size: number) {
    this.id = id;
    this.size = size;
    this.element.className = 'term';
    // FitAddon measures its parent: give it the content box inside the padding.
    const viewport = document.createElement('div');
    viewport.className = 'term-view';
    this.element.append(viewport);
    this.term = new Terminal({ ...terminalOptions(look, size), scrollback: 10000, allowTransparency: true, allowProposedApi: true });
    this.term.loadAddon(this.fit);
    this.term.open(viewport);
    this.rows = TerminalRows.on(this.term);
    // xterm paints its selection. Let the browser drag the selected cells
    // without xterm starting a fresh selection on that same mouse press.
    viewport.addEventListener('mousedown', e => {
      viewport.draggable = false;
      const selection = this.term.getSelectionPosition();
      if (!selection || e.button || e.shiftKey) return;
      const box = viewport.querySelector('.xterm-screen')!.getBoundingClientRect();
      const x = Math.floor((e.clientX - box.left) * this.term.cols / box.width);
      const y = this.term.buffer.active.viewportY + Math.floor((e.clientY - box.top + (this.rows?.into ?? 0)) * this.term.rows / box.height);
      if (y < selection.start.y || y > selection.end.y || (y === selection.start.y && x < selection.start.x) ||
          (y === selection.end.y && x >= selection.end.x)) return;
      viewport.draggable = true;
      e.stopPropagation();
    }, true);
    viewport.addEventListener('dragstart', e => {
      const session = sessionOf(this.id);
      dragWords(e, this.term.getSelection(), session?.agent);
    });
    viewport.addEventListener('dragend', () => { viewport.draggable = false; });
    // The rows stay the browser's own text (terminal-rows.ts), not a picture drawn with WebGL: that sets the letters on
    // another grid, a page may have 16 of them, and one that is lost is a blank pane.
    this.mute();
    // The pane can take the keyboard while its history is still being parsed.
    // Queue those keys with the launch text. Replies to queries in history stay muted.
    const typed = (data: string) => {
      if (!this.reply && (this.stream || this.opening)) {
        // Covers IME, paste and programmatic input as well as a physical key.
        this.dismissPeek();
        this.type(data);
        if (pending.has(this)) queueFit(this);
      }
      // A strip that only tells at the foot of this session's pane leaves when the person types (page-strips.tsx).
      if (!this.reply) dispatchEvent(new CustomEvent('align52-typed', { detail: this.id }));
    };
    // A turn of the wheel is one message, however many lines it is for a program that scrolls itself.
    let turn: string | null = null;
    this.term.onData((data) => void (turn === null ? typed(data) : (turn += data)));
    forwardWheel(this.term, (tell) => {
      turn = '';
      try {
        tell();
      } finally {
        const all = turn;
        turn = null;
        if (all) typed(all);
      }
      this.rows?.wheeled();
    });
    this.term.onBinary((data) => this.write(Uint8Array.from(data, (c) => c.charCodeAt(0))));
    // The app's keys are the application menu's and the page's, never input (keys.ts `ours`).
    this.term.attachCustomKeyEventHandler((e) => {
      if (ours(e)) return false;
      if (e.type === 'keydown') this.dismissPeek();
      return true;
    });
    // No bar: while it is scrolled back a pill says how many lines are below and returns to the end (⌘↓ too), and
    // the hair-thin mark of where the person is shows only while they scroll.
    this.more.type = 'button';
    this.more.className = 'btn term-more';
    this.more.hidden = true;
    this.more.innerHTML = `<span></span><kbd>${spell('⌘↓')}</kbd>`;
    this.more.onclick = () => (this.term.scrollToBottom(), this.term.focus());
    this.element.append(this.more);
    this.term.onScroll(() => {
      const b = this.term.buffer.active, below = b.baseY - b.viewportY;
      if (below !== this.below) {
        this.below = below;
        this.more.hidden = !below;
        this.more.firstElementChild!.textContent = `↓ ${below.toLocaleString()} ${below === 1 ? 'line' : 'lines'}`;
      }
      if (!below) return;
      this.element.classList.add('scrolling');
      clearTimeout(this.scrollTimer);
      this.scrollTimer = window.setTimeout(() => this.element.classList.remove('scrolling'), 500);
    });
    new ResizeObserver(() => queueFit(this)).observe(viewport);
    this.tip.className = 'term-link';
    this.tip.hidden = true;
    this.element.append(this.tip);
    this.term.registerLinkProvider({ provideLinks: (y, done) => void this.links(y).then((l) => done(l.length ? l : undefined)) });
    // A hyperlink the program printed itself (OSC 8), under the same rules; its target is shown where its text is not it.
    this.term.options.linkHandler = {
      allowNonHttpProtocols: true,
      activate: (e, uri) => this.follow(e, pointsAt(uri)),
      hover: (_e, uri, r) => this.point(pointsAt(uri), this.term.buffer.active.getLine(r.start.y - 1)?.translateToString(true, r.start.x - 1, r.end.x) ?? ''),
      leave: () => this.point(null),
    };
    this.term.parser.registerOscHandler(7, (data) => {
      const at = pointsAt(data);
      if (at?.kind === 'path') this.cwd = at.target;
      return true;
    });
  }

  private recordTarget() {
    return tabTargetOf(this.id);
  }

  /** The folder a path this terminal prints is taken from: where its shell says it is, else where its session runs
   *  (a copy of the project, for a run in one), else where the terminal started. */
  private folder() {
    const slice = records.forTarget(this.recordTarget());
    const runs = [...slice.sessions.values()].filter((s) => s.terminal_id === terminalId(this.id) && s.cwd).sort((a, b) => (a.id < b.id ? 1 : -1))[0];
    return this.cwd || runs?.cwd || slice.terminals.get(terminalId(this.id))?.cwd || '';
  }

  /** The links in the line that screen row `y` (from 1) is part of: every web address, and every path the host says
   *  exists where it may be opened. */
  async links(y: number): Promise<ILink[]> {
    const { text, cells } = lineAt(this.term.buffer.active, y - 1, this.term.cols), cwd = this.folder();
    const envTarget = tabTargetOf(this.id);
    const all = await Promise.all(find(text).map(async (f): Promise<ILink | null> => {
      const real = f.kind === 'web' ? f.target : await probe(f.target, cwd, envTarget);
      return real === null ? null : {
        range: range(cells, f.start, f.end), text: text.slice(f.start, f.end),
        activate: (e) => this.follow(e, f), hover: () => this.point(f, f.target, real), leave: () => this.point(null),
      };
    }));
    return all.filter((l) => l !== null);
  }

  /** ⌘-click: what can be shown beside the terminal is; anything else the host opens, or says why not. With ⇧ a file
   *  is shown in Finder; with ⌥ the other of the two is done (preview.tsx follow). */
  private follow(e: Pick<MouseEvent, 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>, to: Pick<Found, 'kind' | 'target'> | null) {
    if (links(e) && to) hooks.follow(this.id, to, this.folder(), e);
  }

  /** Says what the link under the pointer opens, where its text does not: the whole path of a file, with the way to
   *  show it in Finder; the address behind a program's hyperlink. */
  private point(to: Pick<Found, 'kind' | 'target'> | null, shown = '', real?: string | null) {
    const at = (this.tip.dataset.at = to ? to.target : '');
    this.tip.hidden = true;
    if (!to) return;
    void (real !== undefined ? Promise.resolve(real) : to.kind === 'web' ? Promise.resolve(to.target) : probe(to.target, this.folder(), tabTargetOf(this.id))).then((real) => {
      if (this.tip.dataset.at !== at || !real || real === shown.trim()) return;
      const path = document.createElement('b'), how = document.createElement('i');
      path.textContent = to.kind === 'web' ? real : shownPath(real);
      how.textContent = to.kind === 'web' ? '' : `${spell('⇧')} shows the file in ${FILES}`;
      this.tip.replaceChildren(path, how);
      this.tip.hidden = false;
    });
  }

  /** Replies xterm.js makes to queries in history are dropped (prototype/terminal-protocol.js):
   *  the core answered those while no window was attached. */
  private mute() {
    const query = () => {
      this.reply = this.replaying;
      if (this.reply) queueMicrotask(() => (this.reply = false));
      return false;
    };
    const p = this.term.parser;
    for (const id of [{ final: 'n' }, { prefix: '?', final: 'n' }, { final: 'c' }, { prefix: '>', final: 'c' },
      { intermediates: '$', final: 'p' }, { prefix: '?', intermediates: '$', final: 'p' }, { final: 't' }])
      p.registerCsiHandler(id, query);
    p.registerCsiHandler({ prefix: '?', final: 'h' }, (params) => (params.includes(1004) ? query() : false));
    p.registerDcsHandler({ intermediates: '$', final: 'q' }, query);
    for (const id of [4, 10, 11, 12]) p.registerOscHandler(id, (data) => (data.split(';').includes('?') ? query() : false));
  }

  get attached() {
    return !!this.stream;
  }

  get exited() {
    return this.ended;
  }

  /** Opens the stream: from where this engine left off, else from the start of the ring; with
   *  `start`, the terminal is started first (the id is the attempt, so a repeat only attaches). */
  async attach(start?: StartTerminal, destination?: { places: Places; ref: PlaceRef }) {
    if (this.stream || this.opening) return;
    this.opening = true;
    this.ended = false;
    const target = this.recordTarget();
    const conn = pageClient(target);
    if (!conn) {
      this.opening = false;
      throw new Error('The environment is offline.');
    }
    const row = records.forTarget(target).terminals.get(terminalId(this.id));
    const dims = this.measure();
    const cols = dims?.cols ?? row?.cols ?? this.term.cols;
    const rows = dims?.rows ?? row?.rows ?? this.term.rows;
    this.asked = `${cols}x${rows}`;
    this.replaying = true;
    this.received = 0;
    try {
      const from = this.resume;
      this.resumed = from;
      const size = { id: terminalId(this.id), cols, rows, credit: WINDOW, ...(from !== null ? { from } : {}) };
      const on: Pick<Stream, 'ondata' | 'onmark' | 'onclose'> = {
        ondata: (bytes) => {
          const n = bytes.length;
          this.received += n;
          parseAtOnce(this.term);
          this.term.write(bytes, () => this.stream?.consumed(n));
          hooks.output(this.id);
        },
        onmark: (m) => this.mark(m),
        onclose: () => {
          this.resume = this.offset();
          this.stream = null;
          this.queued = '';
          redraw();
        },
      };
      this.stream = destination && start
        ? (await destination.places.startTerminal(destination.ref, size, start, on)).stream
        : await conn.open('terminal.open', { ...size, ...(start ? { start } : {}) }, on);
      this.base = { offset: this.stream.from ?? 0, at: 0 };
    } finally {
      this.opening = false;
      if (!this.stream) this.queued = '';
    }
    // The pane may have changed while the stream opened, or had no size to measure before.
    queueFit(this);
  }

  /** Closes the stream; the process runs on and this engine keeps its screen. */
  detach() {
    if (!this.stream) return;
    this.resume = this.offset();
    this.stream.close();
    this.stream = null;
    this.queued = '';
  }

  private offset() {
    return this.base.offset + (this.received - this.base.at);
  }

  private mark(m: Mark) {
    if (m.gap) {
      // The stream starts again from the ring's start: the old screen goes with it.
      this.gaps++;
      this.base = { offset: m.from ?? 0, at: m.at };
      this.term.write(empty, () => this.term.reset());
    }
    if (m.size) {
      const [cols, rows] = m.size;
      this.term.write(empty, () => this.term.resize(cols, rows));
    }
    if (m.live)
      this.term.write(empty, () => {
        this.replaying = false;
        const text = this.queued;
        this.queued = '';
        if (text) this.write(encoder.encode(text));
      });
    if (m.exit !== undefined) {
      this.ended = true;
      redraw();
    }
  }

  write(bytes: Uint8Array) {
    if (this.stream && !this.replaying) this.stream.write(bytes);
  }

  private dismissPeek() {
    if (!ui.peek || ui.sheet || current()?.id !== this.id) return;
    ui.peek = false;
    // Remove the covering surface synchronously, before xterm takes the input.
    const overlay = document.querySelector<HTMLElement>('.win.peek>.side');
    if (overlay) overlay.hidden = true;
    this.term.focus();
    redraw();
  }

  /** Text as if typed, once the terminal is live. */
  type(text: string) {
    if (this.stream && !this.replaying) this.write(encoder.encode(text));
    else this.queued += text;
  }

  /** Text as a paste: bracketed when the program asked for it, with no Enter added. */
  paste(text: string) {
    if (this.stream) this.term.paste(text);
  }

  /** The columns and rows the pane has room for; nothing where it cannot be measured or is below the floor. */
  private measure() {
    if (!this.element.isConnected || !this.element.getClientRects().length) return undefined;
    const d = this.fit.proposeDimensions();
    return d && d.cols >= FLOOR.cols && d.rows >= FLOOR.rows ? d : undefined;
  }

  /** Asks for the size the pane has room for; xterm.js takes it when the mark comes back. A
   *  terminal that ended has no process to ask, so its screen is sized here. True when a size was asked or taken. */
  fitNow(): boolean {
    const d = this.measure();
    // While its stream opens the terminal has the size it was opened at; attach asks again once it is open.
    if (!d || this.opening) return false;
    const want = `${d.cols}x${d.rows}`;
    const target = this.recordTarget();
    const has = records.forTarget(target).terminals.get(terminalId(this.id));
    if (has?.state !== 'running' || !this.stream) {
      if (this.term.cols === d.cols && this.term.rows === d.rows) return false;
      this.term.resize(d.cols, d.rows);
      return true;
    }
    // Another window may have asked for a size since (the workspace's own window, once it closes): what this one asked
    // last is only the size it wants if the process still has it.
    if (want === this.asked && has?.cols === d.cols && has.rows === d.rows) return false;
    this.asked = want;
    const conn = pageClient(target);
    if (conn) void conn.call('terminal.resize', { id: terminalId(this.id), cols: d.cols, rows: d.rows }).catch(() => {});
    return true;
  }

  setLook(l: Look, size: number) {
    Object.assign(this.term.options, terminalOptions(l, size));
    this.size = size;
    queueFit(this);
  }

  setSize(size: number) {
    this.term.options.fontSize = snap(look.fontFamily, size);
    this.size = size;
    queueFit(this);
  }

  /** Gives the pointer and the keyboard modes back after a program that left them captured
   *  (terminal-protocol.js: release). */
  release() {
    this.term.write(RELEASE, () => this.term.focus());
  }

  dispose() {
    pending.delete(this);
    this.detach();
    clearTimeout(this.scrollTimer);
    this.rows?.dispose();
    this.term.dispose();
    this.element.remove();
  }
}

// Reflow once the pointer pauses rather than on every frame of a drag (1.2's queueFit).
const pending = new Set<Engine>();
let fitTimer = 0;
// While the person drags the sidebar's edge the terminals keep their size, however long the pointer pauses, and take the
// new one once when the edge is let go (sidebar.tsx SideEdge).
let fitsHeld = false;
// While a divider is held its terminals follow it (deck.tsx Divider). The pane clips or reveals its terminal at once; a
// size told costs the frame it comes back in its budget (xterm.js reflows the history and the browser lays the screen
// out again, 8 to 25 ms in WebKit), so a program is told in a frame in which the pointer did not move, one program per
// frame, each no sooner than LIVE_MS after it was told last; the size the divider is let go at is told at once.
const LIVE_MS = 50;
let live = false, liveFrame = 0, liveTimer = 0, moved = false;
const toldAt = new Map<Engine, number>();
const told = (e: Engine) => toldAt.get(e) ?? -Infinity;
const stir = () => void (moved = true);
export function queueFit(e: Engine) {
  pending.add(e);
  clearTimeout(fitTimer);
  if (fitsHeld || ui.slide) return;
  if (live) followSoon();
  else fitTimer = window.setTimeout(flushFits, 100);
}
function followSoon() {
  if (liveFrame || liveTimer || !pending.size) return;
  const wait = Math.min(...[...pending].map(told)) + LIVE_MS - performance.now();
  if (wait > 0) liveTimer = window.setTimeout(() => ((liveTimer = 0), followSoon()), wait);
  else liveFrame = requestAnimationFrame(follow);
}
function follow() {
  liveFrame = 0;
  // The pointer moved since the frame before: this frame draws the divider there, and the next one is asked.
  if (moved) {
    moved = false;
    liveFrame = requestAnimationFrame(follow);
    return;
  }
  const now = performance.now();
  // The one told longest ago first; one whose size did not change gives its turn to the next.
  for (const e of [...pending].sort((a, b) => told(a) - told(b))) {
    if (told(e) + LIVE_MS > now) break;
    pending.delete(e);
    if (e.fitNow()) {
      toldAt.set(e, now);
      break;
    }
  }
  followSoon();
}
/** A divider held (on) and let go (off): the terminals follow it while held and take its final size when let go. */
export function followFits(on: boolean) {
  live = on;
  moved = false;
  if (on) return void addEventListener('pointermove', stir, true);
  removeEventListener('pointermove', stir, true);
  cancelAnimationFrame(liveFrame);
  clearTimeout(liveTimer);
  liveFrame = liveTimer = 0;
  toldAt.clear();
  flushFits();
}
export function holdFits(on: boolean) {
  fitsHeld = on;
  if (!on) flushFits();
}
export function flushFits() {
  clearTimeout(fitTimer);
  // The pane queues its final measurement when the disclosure settles.
  if (ui.slide || fitsHeld) return;
  const all = [...pending];
  pending.clear();
  for (const e of all) e.fitNow();
}

export const engines = new Map<string, Engine>();
export function engine(id: string, size = look.fontSize): Engine {
  let e = engines.get(id);
  if (!e) engines.set(id, (e = new Engine(id, size)));
  return e;
}

/** The look every terminal takes; `size` gives each its own text size. */
export function setLook(l: Look, size: (id: string) => number) {
  look = l;
  for (const e of engines.values()) e.setLook(l, size(e.id));
}
export const currentLook = () => look;
