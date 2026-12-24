// What the terminal's scrolling is measured and checked with (terminal-scroll-check.cjs). Library; and on its own, the
// measurement: NODE_PATH=<root>/node_modules node scripts/terminal-scroll.cjs --chromium | --webkit [dist folder]
// prints, for each way of scrolling, how far the text moved and what was rebuilt for it. Counts are the proof; the
// milliseconds are an indication and compare only between runs made in the same minutes.
const { open, serve, scene, workspaceReady, GPU } = require('./motion-pages.cjs');
const path = require('node:path');
const now = Date.parse('2026-12-19T13:00Z');

/** One project whose only pane holds one terminal. */
function one() {
  const records = scene('beside', { now });
  const { id, tree } = records.layouts[0], { first } = tree.tree;
  tree.tree = { ...first, tabs: first.tabs.slice(0, 1), active: first.tabs[0] };
  records.terminals = records.terminals.filter((t) => t.project_id !== id || first.tabs[0] === t.id);
  records.sessions = records.sessions.filter((s) => s.project_id !== id || first.tabs[0] === s.terminal_id);
  return records;
}

async function terminalPage(browser, url, { width = 1440, height = 900, dpr = 2, reducedMotion = 'no-preference', records = one() } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: dpr, reducedMotion });
  const p = await open(browser, { label: 'workspace', url, records, inContext: context,
    init: 'localStorage.setItem("align52.lastProject",' + JSON.stringify(records.ids.projects.cuegrid) + ')' });
  await p.evaluate(() => __fake.emit({ do: 'where', front: true, window: 'workspace' }));
  await workspaceReady(p);
  await p.waitForFunction(() => __ws.engines.get(__ws.current()?.id)?.attached);
  await p.evaluate(() => document.fonts.ready);
  await p.evaluate(tools);
  await p.evaluate(() => __t.fit());
  return p;
}

/** In the page: the terminal at hand, its text, what was rebuilt, and a stand-in for a full-screen agent. */
function tools() {
  const engine = () => __ws.engines.get(__ws.current().id);
  const term = () => engine().term;
  const screen = () => engine().element.querySelector('.xterm-screen');
  const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
  const frames = async (n) => { for (let i = 0; i < n; i++) await frame(); };
  const write = (data) => new Promise((r) => term().write(data, r));

  // Agent output as the recordings have it: true colours, bold, dim, box drawing, wide characters, links, long lines.
  const tint = (r, g, b) => `\x1b[38;2;${r};${g};${b}m`, off = '\x1b[0m';
  function line(i, cols) {
    const id = `L${String(i).padStart(5, '0')}`;
    switch (i % 12) {
      case 0: return `${id} ${tint(215, 119, 87)}⏺${off} \x1b[1mUpdate\x1b[22m(ui/src/workspace/terminal.ts)`;
      case 1: return `${id}   ⎿  \x1b[1mAdded ${i % 97}\x1b[22m lines, \x1b[1mremoved ${i % 31}\x1b[22m`;
      case 2: return `${id}       ${tint(136, 136, 136)}${i}${off}  ${tint(249, 38, 114)}const${off} rows ${tint(249, 38, 114)}=${off} buffer.${tint(166, 226, 46)}lines${off}.get(${tint(190, 132, 255)}${i}${off});`;
      case 3: return `${id}       \x1b[48;2;34;92;43m${i} + ${tint(248, 248, 242)}  if (${tint(230, 219, 116)}'scroll'${tint(248, 248, 242)} in view) follow(view, ${i});  ${off}`;
      case 4: return `${id}       \x1b[48;2;122;41;54m${i} - ${tint(248, 248, 242)}  view.scrollTop = Math.round(${i} / cell);  ${off}`;
      case 5: return `${id} ${'The history a person scrolls through holds long sentences that wrap onto a second row of the pane. '.repeat(2).slice(0, cols + 20)}`;
      case 6: return `${id} ╭${'─'.repeat(Math.min(60, cols - 12))}╮`;
      case 7: return `${id} │ \x1b[32m✔\x1b[39m 端末の履歴を滑らかに 🚀 ${String(i).padEnd(20)} \x1b[2m(ctrl+o to expand)\x1b[22m`;
      case 8: return `${id} ╰${'─'.repeat(Math.min(60, cols - 12))}╯`;
      case 9: return `${id} see \x1b]8;;https://example.com/${i}\x1b\\the notes\x1b]8;;\x1b\\ and https://example.com/page/${i}`;
      case 10: return `${id} \x1b[31mred \x1b[32mgreen \x1b[33myellow \x1b[34mblue \x1b[35mmagenta \x1b[36mcyan \x1b[1mbold \x1b[3mitalic \x1b[4munder\x1b[0m \x1b[7minverse\x1b[0m`;
      default: return id;
    }
  }
  async function fill(n, from = 0) {
    const cols = term().cols;
    for (let at = from; at < from + n; at += 500) {
      let out = '';
      for (let i = at; i < Math.min(from + n, at + 500); i++) out += line(i, cols) + '\r\n';
      await write(out);
    }
    await frames(3);
  }

  // Everything done to the document under the terminal, and to which rows. A row is an element that holds a line's spans.
  // Moving a row that is kept is no building: only elements never seen before count as made.
  const work = { rows: new Set(), nodes: 0, styles: 0, touched: 0 }, known = new WeakSet();
  const fresh = (n) => {
    if (n.nodeType !== 1) return 0;
    const all = [n, ...n.querySelectorAll('*')].filter((e) => !known.has(e));
    for (const e of all) known.add(e);
    return all.length;
  };
  const seen = (records) => {
    for (const m of records) {
      if (m.target.closest?.('.scrollbar,.term-more')) continue;
      if (m.type === 'attributes') { work.styles++; continue; }
      if (m.target.nodeType !== 1) continue;
      let made = false;
      for (const n of m.addedNodes) {
        const spans = n.nodeName === 'SPAN' ? !known.has(n) : n.nodeName === 'DIV' && [...n.querySelectorAll('span')].some((e) => !known.has(e));
        work.nodes += fresh(n);
        if (n.nodeName === 'DIV' && spans) work.rows.add(n), work.touched++;
        else if (spans) made = true;
      }
      if (made) work.rows.add(m.target), work.touched++;
    }
  };
  fresh(engine().element);
  const watch = new MutationObserver(seen);
  watch.observe(engine().element, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
  function counted() {
    seen(watch.takeRecords());
    const c = { rows: work.rows.size, touched: work.touched, nodes: work.nodes, styles: work.styles };
    work.rows.clear(); work.nodes = work.styles = work.touched = 0;
    return c;
  }

  /** The screen's rows as they are seen: each drawn row inside the screen, from top to bottom, its text and its place. */
  function rows() {
    const box = screen().getBoundingClientRect();
    const all = [...screen().querySelectorAll('.xterm-rows>div:not(.term-block),.term-sheet>div')].map((e) => {
      const r = e.getBoundingClientRect(), part = e.closest('.term-block')?.getBoundingClientRect() ?? box;
      return { text: e.textContent.replace(/\u00a0/g, ' ').trimEnd(), top: r.top - box.top, height: r.height, seen: Math.min(r.bottom, part.bottom, box.bottom) - Math.max(r.top, part.top, box.top) };
    });
    return all.filter((r) => r.seen > .5).map(({ seen, ...r }) => r).sort((a, b) => a.top - b.top);
  }
  /** Where the text is, in pixels of the whole output: grows as the person scrolls towards the end. */
  function place() {
    const r = rows().find((r) => /^L\d{5}/.test(r.text));
    if (!r) return null;
    const b = term().buffer.active, id = r.text.slice(0, 6);
    // The row of the buffer with that line's start: from the view's top, where it is or just above it.
    for (let y = Math.max(0, b.viewportY - 3); y < b.viewportY + term().rows + 1; y++)
      if (b.getLine(y)?.translateToString(true).startsWith(id)) return y * r.height - r.top;
    return null;
  }

  // --- a full-screen agent -------------------------------------------------------------------------------------------
  // It turns on what the recorded agents turn on, keeps a long list above a fixed foot, and answers every wheel report
  // by moving the list and repainting: `all` writes every row anew, as Codex and Claude Code do when the list moves.
  // `sync` wraps each picture in a synchronized frame (mode 2026). Its bytes arrive in pieces of `piece`, the most a
  // Mac's pseudo-terminal hands over at a time.
  const agent = { at: 400, reports: 0, painted: 0, step: 1, sync: true, piece: 1024, log: [] };
  const foot = 4;
  function picture() {
    const { cols, rows } = term();
    let out = agent.sync ? '\x1b[?2026h' : '';
    out += '\x1b[?25l';
    for (let y = 0; y < rows - foot; y++) out += `\x1b[${y + 1};1H${line(agent.at + y, cols).slice(0, 400).replace(/The history.*/, (s) => s.slice(0, cols - 8))}\x1b[0m\x1b[K`;
    const rule = '─'.repeat(cols);
    out += `\x1b[${rows - 3};1H${tint(136, 136, 136)}${rule}${off}\x1b[${rows - 2};1H❯ \x1b[K\x1b[${rows - 1};1H${tint(136, 136, 136)}${rule}${off}`;
    out += `\x1b[${rows};1H  picture ${agent.painted} at ${agent.at}\x1b[K\x1b[${rows - 2};3H\x1b[?25h`;
    return out + (agent.sync ? '\x1b[?2026l' : '');
  }
  const bytes = new TextEncoder();
  async function paint() {
    agent.painted++;
    const all = bytes.encode(picture());
    let done;
    for (let i = 0; i < all.length; i += agent.piece) done = write(all.subarray(i, i + agent.piece));
    await done;
    return all.length;
  }
  let listening;
  async function enter(options = {}) {
    Object.assign(agent, { at: 400, reports: 0, painted: 0, step: 1, sync: true, piece: 1024, log: [] }, options);
    await write('\x1b[?2004h\x1b[?1004h\x1b[?1049h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h');
    let from = __fake.terminalInput.length;
    // The program reads its input when it comes and paints once for what it read, as they do.
    listening = setInterval(() => {
      const all = __fake.terminalInput.slice(from).filter((r) => r.term === __ws.current().id);
      from = __fake.terminalInput.length;
      let moved = 0;
      for (const { text } of all) for (const m of text.matchAll(/\x1b\[<(64|65);\d+;\d+M/g)) moved += m[1] === '64' ? -1 : 1, agent.reports++;
      if (!all.length || !moved) return;
      agent.at = Math.max(0, agent.at + moved * agent.step);
      agent.log.push({ moved });
      void paint();
    }, 0);
    await paint();
    await frames(3);
  }
  async function leave() {
    clearInterval(listening);
    await write('\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1049l\x1b[?1004l\x1b[?2004l');
    await frames(3);
  }

  window.__t = { engine, term, screen, frame, frames, write, fill, line, counted, rows, place, agent, paint, picture, enter, leave,
    // The fake core records a size without sending its mark: give the terminal its pane's size once.
    fit() {
      const d = engine().fit.proposeDimensions();
      term().resize(d.cols, d.rows);
      term().focus();
      return frames(3);
    },
    cell: () => screen().getBoundingClientRect().height / term().rows,
  };
}

/** Puts the pointer in the middle of the terminal. */
async function over(p) {
  const box = await p.evaluate(() => __t.screen().getBoundingClientRect().toJSON());
  await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  return box;
}

/** One turn of the wheel by `dy` pixels: what moved and what was rebuilt, frame by frame until nothing changes. */
async function turn(p, dy, look = 'place') {
  await p.evaluate((look) => {
    __t.counted();
    __t.was = __t[look]?.() ?? null;
    __t.seen = [];
    __t.run = true;
    (async () => { while (__t.run) { await __t.frame(); __t.seen.push(__t[look]?.() ?? null); } })();
  }, look);
  await p.mouse.wheel(0, dy);
  return p.evaluate(async (look) => {
    await __t.frames(4);
    __t.run = false;
    const at = __t[look]?.() ?? null, c = __t.counted();
    return { moved: at === null || __t.was === null ? null : at - __t.was, ...c, frames: __t.seen.findIndex((s) => s !== __t.was) };
  }, look);
}

const sum = (l, k) => l.reduce((n, s) => n + s[k], 0);
const round = (n) => Math.round(n * 100) / 100;

async function measure(browser, url, name) {
  const p = await terminalPage(browser, url);
  const shape = await p.evaluate(() => ({ cols: __t.term().cols, rows: __t.term().rows, cell: __t.cell() }));
  console.log(`${name}: ${shape.cols} columns, ${shape.rows} rows of ${round(shape.cell)} px`);
  const cdp = browser.browserType().name() === 'chromium' ? await p.context().newCDPSession(p) : null;
  if (cdp) await cdp.send('Performance.enable');
  const metrics = async () => !cdp ? null : Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  const say = (what, steps, asked, before, after) => {
    const moving = steps.filter((s) => s.moved);
    const jumps = steps.map((s) => Math.abs(s.moved ?? 0));
    console.log(`  ${what.padEnd(26)} asked ${asked} px, moved ${round(sum(steps, 'moved'))} px; steps that moved ${moving.length} of ${steps.length}, largest ${round(Math.max(...jumps))} px; ` +
      `per step rows ${round(sum(steps, 'rows') / steps.length)}, built ${round(sum(steps, 'touched') / steps.length)}, nodes ${round(sum(steps, 'nodes') / steps.length)}` +
      (before ? `; styles ${after.RecalcStyleCount - before.RecalcStyleCount}, layouts ${after.LayoutCount - before.LayoutCount}, style+layout ${round((after.RecalcStyleDuration + after.LayoutDuration - before.RecalcStyleDuration - before.LayoutDuration) * 1000 / steps.length)} ms, script ${round((after.ScriptDuration - before.ScriptDuration) * 1000 / steps.length)} ms a step` : ''));
  };
  const run = async (what, deltas, look) => {
    const before = await metrics(), steps = [];
    for (const d of deltas) steps.push(await turn(p, d, look));
    say(what, steps, sum(deltas.map((d) => ({ d })), 'd'), before, await metrics());
    return steps;
  };
  const fling = []; for (let v = 90; v >= 1; v *= .88) fling.push(-Math.round(v));

  await p.evaluate(() => __t.fill(9000));
  await over(p);
  console.log(' history');
  await run('wheel notches', Array(6).fill(-100));
  await run('small deltas', Array(24).fill(0).map((_, i) => -(1 + i % 4)));
  await run('fling', fling);
  for (const n of [1, 2]) {
    const s = await p.evaluate(async () => {
      __t.counted();
      const was = __t.place(), t = performance.now();
      __t.term().scrollPages(-1);
      await __t.frames(3);
      return { moved: __t.place() - was, ...__t.counted() };
    });
    if (n === 2) say('page key', [s], 'one page');
  }
  const during = await p.evaluate(async () => {
    const was = __t.rows()[2].text; __t.counted();
    for (let i = 0; i < 20; i++) { await __t.write(__t.line(9000 + i, __t.term().cols) + '\r\n'); await __t.frame(); }
    await __t.frames(2);
    return { stays: __t.rows()[2].text === was, ...__t.counted() };
  });
  console.log('   output while scrolled up   ', JSON.stringify(during));

  console.log(' full screen');
  await p.evaluate(() => __t.term().scrollToBottom());
  await p.evaluate(() => __t.enter());
  const agentRun = async (what, deltas) => {
    const from = await p.evaluate(() => ({ reports: __t.agent.reports, at: __t.agent.at, painted: __t.agent.painted }));
    const before = await metrics(), steps = [];
    for (const d of deltas) steps.push(await turn(p, d, 'none'));
    const after = await metrics();
    const to = await p.evaluate(() => ({ reports: __t.agent.reports, at: __t.agent.at, painted: __t.agent.painted }));
    const px = Math.abs(sum(deltas.map((d) => ({ d })), 'd')), painted = to.painted - from.painted;
    console.log(`  ${what.padEnd(26)} ${px} px = ${round(px / shape.cell)} lines; reports ${to.reports - from.reports}, pictures ${painted}; a picture: rows ${round(sum(steps, 'rows') / painted)}, built ${round(sum(steps, 'touched') / painted)}, nodes ${round(sum(steps, 'nodes') / painted)}` +
      (before ? `, style+layout ${round((after.RecalcStyleDuration + after.LayoutDuration - before.RecalcStyleDuration - before.LayoutDuration) * 1000 / painted)} ms, script ${round((after.ScriptDuration - before.ScriptDuration) * 1000 / painted)} ms` : ''));
  };
  await agentRun('wheel notches', Array(6).fill(100));
  await agentRun('small deltas', Array(24).fill(0).map((_, i) => (1 + i % 4)));
  await agentRun('fling', fling.map((d) => -d));
  // What one whole picture costs in the window, from its first byte to layout, over many pictures.
  const cost = await p.evaluate(async () => {
    const parse = [], draw = [];
    for (let i = 0; i < 60; i++) {
      __t.agent.at++;
      const all = new TextEncoder().encode(__t.picture());
      await __t.frame();
      const t = performance.now();
      await __t.write(all);
      const u = performance.now();
      const v = await new Promise((r) => requestAnimationFrame(() => {
        // Runs after the terminal's own frame callback, which its write asked for first.
        const a = performance.now(); r(a);
      }));
      const start = document.timeline.currentTime;
      __t.screen().getBoundingClientRect(); void __t.screen().offsetHeight;
      parse.push(u - t); draw.push(performance.now() - start);
      void v;
    }
    const at = (l, q) => l.sort((a, b) => a - b)[Math.floor(l.length * q)];
    return { bytes: new TextEncoder().encode(__t.picture()).length, parse: [at(parse, .1), at(parse, .5)], frame: [at(draw, .1), at(draw, .5)] };
  });
  console.log(`   one picture: ${cost.bytes} bytes; parse ${cost.parse.map(round).join(' / ')} ms, frame to layout ${cost.frame.map(round).join(' / ')} ms (fastest tenth / middle)`);
  if (p.errors.length) console.log('  page errors', p.errors);
  await p.context().close();
}

module.exports = { terminalPage, over, turn, one, tools, measure };

if (require.main === module) (async () => {
  const dist = process.argv.slice(2).find((a) => !a.startsWith('--')) || path.join(__dirname, '..', 'ui', 'dist');
  const server = await serve(path.resolve(dist));
  for (const engine of require('./check-engines.cjs')()) {
    const browser = await engine.launch(engine.name() === 'chromium' ? { args: GPU } : {});
    try { await measure(browser, server.url, engine.name()); } finally { await browser.close(); }
  }
  await server.close();
})().catch((e) => { console.error(e); process.exit(1); });
