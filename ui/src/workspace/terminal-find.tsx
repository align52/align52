import { Field } from '../kit/index.ts';
import { Key as ActionKey } from '../kit/key.tsx';
// Find in a terminal, “Line list” (the board's piece `find`, direction C). One light surface in the pane's top right
// corner: its head is the field, with how many matches there are and which is current, a key to the match above and
// one to the match below once there are any, and Aa once the text has a capital letter. Under it, once there are
// matches, every line of the scrollback that holds the text, once, the current one lit; the matches ringed in the
// terminal and ticked along its right edge. What is found, and which match is current, is find-lines.ts's.
import type { IDisposable, Terminal } from '@xterm/xterm';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { token } from '../motion/timing.ts';
import { I, Key } from '../ui.tsx';
import { type Found, type Place, NONE, capital, cells, collect, exactCase, excerpt, firstOf, from, lineStart, placeOf, step } from './find-lines.ts';
import { focusTerminal, label, redraw, ui } from './model.ts';
import { receipt } from './terminal-motion.ts';
import { engines } from './terminal.ts';

type Piece = { row: number; col: number; width: number };
const same = (a: Found, b: Found) => a.query === b.query && a.exact === b.exact && a.lines.length === b.lines.length &&
  a.lines.every((l, i) => { const o = b.lines[i]!; return l.row === o.row && l.end === o.end && l.text === o.text && l.hits.join() === o.hits.join(); });

/** A ring round a match's cells, drawn by xterm.js on the rows it scrolls with; `lit` is the current match's, on a
 *  dark ice cell. */
function ring(term: Terminal, p: Piece, lit: boolean, firstPaint?: (element: HTMLElement) => void): IDisposable[] {
  const b = term.buffer.active;
  const marker = term.registerMarker(p.row - b.baseY - b.cursorY);
  if (!marker) return [];
  const decoration = term.registerDecoration({ marker, x: p.col, width: p.width, layer: 'top', ...(lit ? { backgroundColor: token('--find-lit') } : {}) });
  decoration?.onRender(el => {
    el.classList.add('find-ring', ...(lit ? ['lit'] : []));
    firstPaint?.(el);
    firstPaint = undefined;
  });
  return decoration ? [decoration, marker] : [marker];
}

/** Scroll the terminal so the match is in view and not under the field: from the middle down, or below the field. */
function reveal(term: Terminal, p: Piece, field: HTMLElement) {
  const screen = term.element?.querySelector('.xterm-screen')?.getBoundingClientRect();
  if (!screen?.height) return;
  const b = term.buffer.active, rowH = screen.height / term.rows, colW = screen.width / term.cols, over = field.getBoundingClientRect();
  const left = screen.left + p.col * colW, right = left + p.width * colW;
  const beside = right <= over.left || left >= over.right;
  const covered = beside ? 0 : Math.ceil((over.bottom - screen.top) / rowH);
  const y = p.row - b.viewportY;
  if (y >= covered && y < term.rows) return;
  const want = Math.min(term.rows - 1, Math.max(Math.floor(term.rows / 2), covered));
  term.scrollToLine(Math.max(0, Math.min(b.baseY, p.row - want)));
}

export function TerminalFind({ id }: { id: string }) {
  const engine = engines.get(id);
  const field = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [loose, setLoose] = useState(false);
  const [found, setFound] = useState<Found>(NONE);
  const [index, setIndex] = useState(-1);
  /** Whether the next current match is shown in the terminal: after the person typed or moved, not after output. */
  const show = useRef(false);
  const now = useRef({ query, loose, found, index });
  now.current = { query, loose, found, index };

  function run(text: string, isLoose: boolean, moved: boolean) {
    const term = engine?.term;
    if (!term) return;
    const b = term.buffer.active, was = now.current;
    const next = collect(b, text, exactCase(text, isLoose));
    if (!moved && same(next, was.found)) return;
    const place: Place = placeOf(was.found, was.index) ?? { row: lineStart(b, b.viewportY), at: 0 };
    show.current = moved;
    setFound(next);
    setIndex(from(next, place));
  }
  function move(by: number) {
    const n = found.matches.length;
    if (!n) return;
    show.current = true;
    setIndex(step(index, n, by));
  }
  function jump(line: number) {
    show.current = true;
    setIndex(firstOf(found, line));
  }
  function close() { ui.find = ''; redraw(); engine?.term.focus(); focusTerminal(id); }

  useLayoutEffect(() => { input.current?.focus(); }, []);
  // Output that arrives while the find is open is searched too, without moving the terminal.
  useEffect(() => {
    const term = engine?.term;
    if (!term) return;
    let timer = 0;
    const again = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => { if (now.current.query) run(now.current.query, now.current.loose, false); }, 200);
    };
    const events = [term.onWriteParsed(again), term.onResize(again), term.buffer.onBufferChange(again)];
    return () => { clearTimeout(timer); events.forEach((e) => e.dispose()); };
  }, [engine]);
  // Every match ringed, in the frame the matches are listed in.
  useLayoutEffect(() => {
    const term = engine?.term;
    if (!term || !found.matches.length) return;
    const b = term.buffer.active;
    const made = found.matches.flatMap((m) => cells(b, found.lines[m.line]!, m.at, found.query.length).flatMap((p) => ring(term, p, false)));
    return () => made.forEach((d) => d.dispose());
  }, [engine, found]);
  // The current match lit, and shown in the terminal when the person moved to it.
  useLayoutEffect(() => {
    const term = engine?.term, m = found.matches[index];
    if (!term || !m) return;
    const pieces = cells(term.buffer.active, found.lines[m.line]!, m.at, found.query.length);
    // Use xterm's first real decoration paint for both ends of a user jump.
    // Output refreshes and subsequent xterm redraws leave the mark still.
    const clear: (() => void)[] = [];
    let matched = false;
    const paint = (el: HTMLElement) => {
      const row = list.current?.querySelector('b[aria-current]');
      if (!row) return;
      for (const target of matched ? [el] : [row, el]) {
        const remove = receipt(target, 'find-beat');
        if (remove) clear.push(remove);
      }
      matched = true;
    };
    const made = pieces.flatMap(p => ring(term, p, true, show.current ? paint : undefined));
    if (show.current && pieces[0] && field.current) reveal(term, pieces[0], field.current);
    show.current = false;
    return () => { clear.forEach(remove => remove()); made.forEach(d => d.dispose()); };
  }, [engine, found, index]);
  const line = found.matches[index]?.line ?? -1;
  const listed = found.lines.length > 0;
  useLayoutEffect(() => {
    const el = list.current, row = el?.children[line + 1] as HTMLElement | undefined;
    if (!el) return;
    // The list follows the current line with a line of context round it, and goes the rest of the way to an end.
    if (row) {
      const h = row.offsetHeight, context = el.clientHeight >= 3 * h ? h : 0, end = el.scrollHeight - el.clientHeight;
      let to = el.scrollTop;
      if (row.offsetTop - context < to) to = row.offsetTop - context;
      else if (row.offsetTop + h + context > to + el.clientHeight) to = row.offsetTop + h + context - el.clientHeight;
      el.scrollTop = to < h ? 0 : to > end - h ? end : to;
    }
    edges();
  }, [found, line]);
  /** The list dissolves at an edge it scrolls beyond. */
  function edges() {
    const el = list.current;
    if (!el) return;
    el.toggleAttribute('data-up', el.scrollTop > 0);
    el.toggleAttribute('data-down', el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }

  const n = found.matches.length, exact = exactCase(query, loose), lines = 'find-lines-' + id;
  const total = Math.max(1, (engine?.term.buffer.active.length ?? 1) - 1);
  const at = (row: number) => Math.min(1, row / total).toFixed(4);
  const ticks = [...new Set(found.matches.map((m) => at(found.lines[m.line]!.row)))];
  const keep = (e: MouseEvent) => e.preventDefault();
  return <>
    <div ref={field} class="terminal-find" role="search" aria-label={'Find in ' + label(id)} onKeyDown={(e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.target !== input.current) return;
      else if (e.key === 'Enter') { e.preventDefault(); move(e.shiftKey ? -1 : 1); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowUp' ? -1 : 1); }
    }}>
      <div class="find-head" onMouseDown={(e) => { if (!(e.target as Element).closest('button,input')) { e.preventDefault(); input.current?.focus(); } }}>
        <I n="search" />
        <Field inputRef={input} id="find-text" size="find" face="code" hint="Find in terminal" placeholder="Text"
          inputProps={{
            'aria-controls': listed ? lines : undefined,
            'aria-activedescendant': line >= 0 ? lines + '-' + line : undefined,
          }}
          value={query} onInput={(text) => { setQuery(text); run(text, loose, true); }} />
        {capital(query) && <ActionKey rank="quiet" type="button" class="find-case" aria-pressed={exact} aria-label="Match case" onMouseDown={keep}
          onClick={() => { setLoose(!loose); run(query, !loose, true); }}>Aa<span class="find-hint" aria-hidden="true">{exact ? 'Any case' : 'Exact case'}</span></ActionKey>}
        <span role="status" data-none={query && !n ? '' : undefined}>{n ? (index + 1) + ' of ' + n : query ? 'No matches' : ''}</span>
        {n > 0 && <>
          <ActionKey rank="quiet" square type="button" class="find-key" aria-label="Match above" aria-keyshortcuts="Shift+Enter" onMouseDown={keep} onClick={() => move(-1)}>
            <I n="up" /><span class="find-hint" aria-hidden="true">Match above<Key k="⇧↩" /></span>
          </ActionKey>
          <ActionKey rank="quiet" square type="button" class="find-key" aria-label="Match below" aria-keyshortcuts="Enter" onMouseDown={keep} onClick={() => move(1)}>
            <I n="down" /><span class="find-hint" aria-hidden="true">Match below<Key k="↩" /></span>
          </ActionKey>
        </>}
        <ActionKey rank="quiet" square type="button" class="find-close" aria-label="Close Find" aria-keyshortcuts="Escape" onClick={close}><I n="x" /></ActionKey>
      </div>
      {listed && <div ref={list} id={lines} class="find-list" role="listbox" aria-label="Lines with matches" onScroll={edges} onMouseDown={keep}>
        <i class="find-lit" aria-hidden="true" hidden={line < 0} style={{ '--at': Math.max(0, line) }} />
        {found.lines.map((l, i) => {
          const e = excerpt(l, found.query.length, 20, i === line ? found.matches[index]?.at : undefined);
          return <div key={l.row} id={lines + '-' + i} class="find-row" role="option" aria-selected={i === line} onClick={() => jump(i)}>
            {e.cut && '…'}{e.parts.map((p) => p.hit ? <b aria-current={p.current}>{p.text}</b> : p.text)}
          </div>;
        })}
      </div>}
    </div>
    {n > 0 && <div class="find-edge" aria-hidden="true">
      {ticks.map((t) => <i key={t} style={{ '--at': t }} />)}
      {line >= 0 && <i class="on" style={{ '--at': at(found.lines[line]!.row) }} />}
    </div>}
  </>;
}
