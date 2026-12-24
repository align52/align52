// How a terminal scrolls: NODE_PATH=<root>/node_modules node scripts/terminal-scroll-check.cjs [--chromium | --webkit]
// Build ui/dist first. Counted facts and end states only: how far the text moved for how far the wheel did, which rows
// were built for it, and that what stands on the screen is what xterm.js itself draws for the same bytes. Time is
// never sampled; what is waited for is a state.
const assert = require('node:assert/strict');
const path = require('node:path');
const { serve, GPU } = require('./motion-pages.cjs');
const { terminalPage, over, turn } = require('./terminal-scroll.cjs');
const pass = (id) => console.log('PASS ' + id);
const sum = (l, k) => l.reduce((n, s) => n + s[k], 0);
/** The wheel is exact to the pixel; a row's place is read with the sixty-fourths a page's layout counts in. */
const near = (a, b, what) => assert.ok(Math.abs(a - b) < .06, `${what}: ${a} is not ${b}`);

/** The screen's picture, without what lies over it. */
async function picture(p) {
  await p.evaluate(async () => {
    for (const m of document.querySelectorAll('.term-more,.term-link')) m.style.visibility = 'hidden';
    __t.engine().element.classList.remove('scrolling');
    await __t.frames(3);
  });
  const clip = await p.evaluate(() => __t.screen().getBoundingClientRect().toJSON());
  const shot = await p.screenshot({ clip, animations: 'disabled' });
  await p.evaluate(() => { for (const m of document.querySelectorAll('.term-more,.term-link')) m.style.visibility = ''; });
  return shot;
}
/** The same bytes in a terminal xterm.js draws itself, in the place of the app's. */
async function plain(p, data, line = null) {
  await p.evaluate(async ({ data, line }) => {
    const e = __t.engine(), t = __t.term(), host = document.createElement('div'), view = document.createElement('div');
    host.className = 'term'; view.className = 'term-view'; host.append(view);
    e.element.after(host);
    e.element.style.visibility = 'hidden';
    const options = Object.fromEntries(['fontFamily', 'fontSize', 'lineHeight', 'cursorStyle', 'cursorBlink', 'drawBoldTextInBrightColors', 'minimumContrastRatio', 'theme'].map((k) => [k, t.options[k]]));
    const x = new t.constructor({ ...options, cols: t.cols, rows: t.rows, scrollback: 10000, allowTransparency: true, allowProposedApi: true });
    x.open(view);
    __t.plain = { x, host };
    for (const d of data) await new Promise((r) => x.write(d, r));
    if (line !== null) x.scrollToLine(line);
    host.style.pointerEvents = 'none';
    await __t.frames(4);
    if (host.querySelector('.term-scroll')) throw Error('the terminal compared with is not a plain one');
  }, { data, line });
}
async function unplain(p) {
  await p.evaluate(() => { __t.plain.x.dispose(); __t.plain.host.remove(); __t.engine().element.style.visibility = ''; });
}
/** Pixels that differ by more than 10 of 255: Chromium scales an emoji's picture anew where a layer begins elsewhere, and
 *  one pixel at its edge comes out up to 8 lighter. */
async function differ(p, a, b) {
  if (a.equals(b)) return 0;
  return p.evaluate(async ([a, b]) => {
    const read = async (s) => {
      const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode();
      const c = document.createElement('canvas'); c.width = i.width; c.height = i.height;
      const g = c.getContext('2d'); g.drawImage(i, 0, 0);
      return g.getImageData(0, 0, c.width, c.height);
    };
    const x = await read(a), y = await read(b);
    if (x.width !== y.width || x.height !== y.height) return Infinity;
    let n = 0;
    window.__where = [];
    for (let i = 0; i < x.data.length; i += 4) if ([0, 1, 2].some((k) => Math.abs(x.data[i + k] - y.data[i + k]) > 10))
      n++ < 8 && __where.push([(i / 4) % x.width, Math.floor(i / 4 / x.width), [...x.data.slice(i, i + 3)], [...y.data.slice(i, i + 3)]]);
    return n;
  }, [a.toString('base64'), b.toString('base64')]);
}

async function history(browser, url) {
  const p = await terminalPage(browser, url);
  try {
    // The bytes are kept to be given to a plain terminal too.
    await p.evaluate(async () => {
      const cols = __t.term().cols;
      // Reset first: the fixture's terminal shows a screen of its own.
      __t.said = ['\x1bc\x1b[?25l'];
      let s = '';
      for (let i = 0; i < 3000; i++) s += __t.line(i, cols) + '\r\n';
      __t.said.push(s);
      for (const d of __t.said) await __t.write(d);
      await __t.frames(3);
    });
    const said = await p.evaluate(() => __t.said);
    await over(p);
    await p.waitForFunction(() => __t.engine().rows.rows.length >= 2 * __t.term().rows);
    const cell = await p.evaluate(() => __t.cell());

    // Pixel for pixel, both ways, and a row is built only when its line comes near.
    const steps = [];
    for (let i = 0; i < 24; i++) steps.push(await turn(p, -(1 + i % 4)));
    steps.forEach((s, i) => near(s.moved, -(1 + i % 4), `step ${i} of a pixel or a few`));
    const px = 60, lines = Math.ceil(px / cell);
    assert.ok(sum(steps, 'touched') <= lines, `${sum(steps, 'touched')} rows built for ${lines} lines of travel`);
    assert.ok(steps.filter((s) => s.touched === 0).length >= steps.length - lines, 'a step within a line builds nothing');
    assert.ok(steps.every((s) => s.nodes <= 60), 'a step makes no more than one line’s elements');
    near((await turn(p, 7)).moved, 7, 'back down');
    pass('history: every pixel of the wheel moves the text one pixel; within a line nothing is built');

    // A fling that dies away: all of its way, and as many rows as lines came near.
    const fling = [];
    for (let v = 90; v >= 1; v *= .88) fling.push(-Math.round(v));
    const flung = [];
    for (const d of fling) flung.push(await turn(p, d));
    const way = fling.reduce((a, b) => a + b, 0);
    near(sum(flung, 'moved'), way, 'a fling');
    assert.ok(sum(flung, 'touched') <= Math.ceil(-way / cell) + 2, `a fling over ${Math.ceil(-way / cell)} lines built ${sum(flung, 'touched')} rows`);
    pass('history: a fling goes all of its way and builds each line once');

    // What stands there is what xterm.js draws, at a line and at the end.
    for (const line of [1503, 7, null]) {
      const at = await p.evaluate(async (line) => {
        const t = __t.term();
        line === null ? t.scrollToBottom() : t.scrollToLine(line);
        await __t.frames(3);
        return { y: t.buffer.active.viewportY, into: __t.engine().rows.into, first: __t.rows()[0].top, lines: __t.rows().length };
      }, line);
      assert.equal(at.into, 0, 'a jump lands at a line’s start');
      near(at.first, 0, 'the first row');
      const mine = await picture(p);
      await plain(p, said, line);
      const texts = await p.evaluate(() => [__t.rows().map((r) => r.text), [...__t.plain.host.querySelectorAll('.xterm-rows>div')].map((e) => e.textContent.replace(/\u00a0/g, ' ').trimEnd())]);
      const its = await picture(p);
      await unplain(p);
      assert.deepEqual(texts[0], texts[1], `the rows at ${line ?? 'the end'}`);
      const n = await differ(p, mine, its);
      if (n) console.log('  where', JSON.stringify(await p.evaluate(() => __where)));
      assert.equal(n, 0, `pixels that differ from xterm.js's own drawing at ${line ?? 'the end'}`);
    }
    pass('history: at rest the picture is xterm.js’s own, to the pixel');

    // Both ends.
    await p.evaluate(() => __t.term().scrollToBottom());
    await p.evaluate(() => __t.frames(3));
    const end = await p.evaluate(() => __t.place());
    near((await turn(p, -1)).moved, -1, 'a pixel away from the end');
    assert.equal(await p.locator('.term-more:visible').count(), 1, 'the way back to the end is offered');
    // Output now comes below what is seen, and what is seen stays; at the end it is followed.
    const stays = await p.evaluate(async () => {
      const was = __t.place(), first = __t.rows()[1].text, cols = __t.term().cols;
      for (let i = 0; i < 6; i++) { await __t.write(__t.line(6 + i, cols) + '\r\n'); await __t.frame(); }
      await __t.frames(2);
      return { moved: __t.place() - was, same: __t.rows()[1].text === first, following: !__t.term()._core._bufferService.isUserScrolling };
    });
    assert.deepEqual(stays, { moved: 0, same: true, following: false }, 'output while the view is one pixel from the end');
    // A long turn may glide to where it goes: what is waited for is that it stands there.
    await turn(p, 4000);
    await p.waitForFunction(() => { const b = __t.term().buffer.active; return b.viewportY === b.baseY && __t.engine().rows.into === 0; });
    const follows = await p.evaluate(async () => {
      const b = __t.term().buffer.active, at = b.viewportY === b.baseY;
      __t.counted();
      for (let i = 0; i < 6; i++) { await __t.write(__t.line(6 + i, __t.term().cols) + '\r\n'); await __t.frame(); }
      await __t.frames(2);
      const last = __t.rows().at(-2);
      return { at, still: b.viewportY === b.baseY, last: last.text.startsWith('L00011'), into: __t.engine().rows.into, built: __t.counted().touched, hidden: document.querySelector('.term-more').hidden };
    });
    assert.ok(follows.at && follows.still && follows.last && follows.into === 0 && follows.hidden, 'at its end the view follows the output ' + JSON.stringify(follows));
    assert.ok(follows.built <= 12, `6 lines of output built ${follows.built} rows`);
    await turn(p, -10_000_000);
    await p.waitForFunction(() => __t.term().buffer.active.viewportY === 0 && __t.rows()[0].top === 0);
    const top = await p.evaluate(() => ({ y: __t.term().buffer.active.viewportY, first: __t.rows()[0] }));
    assert.ok(top.y === 0 && top.first.text.startsWith('L00000') && top.first.top === 0, 'the start of the history ' + JSON.stringify(top));
    near((await turn(p, -30)).moved, 0, 'beyond the start');
    assert.ok(end > 0);
    pass('history: both ends hold; output is followed at the end and leaves the view alone one pixel away from it');

    // Nothing stops the wheel over the history; a full-screen program gets it. Chromium scrolls without asking the page
    // first, as no listener there could stop it; WebKit needs one on the terminal to tell the page the wheel at all.
    const listening = await p.evaluate(async () => {
      const stops = () => { const e = new WheelEvent('wheel', { deltaY: 30, bubbles: true, cancelable: true }); __t.engine().rows.scroller.dispatchEvent(e); return e.defaultPrevented; };
      const history = stops();
      await __t.write('\x1b[?1049h'); const pager = stops();
      await __t.write('\x1b[?1000h'); const mouse = stops();
      await __t.write('\x1b[?1000l\x1b[?1049l'); const after = stops();
      return { history, pager, mouse, after, kept: [...__t.term()._core._store._toDispose].filter((d) => d._type === 'wheel' && d._node).length };
    });
    assert.deepEqual(listening, { history: false, pager: true, mouse: true, after: false, kept: browser.browserType().name() === 'chromium' ? 0 : 1 }, 'who may stop the wheel');
    pass('history: the wheel is the browser’s alone, and a full-screen program’s while there is one');
  } finally { await p.context().close(); }
  assert.deepEqual(p.errors, [], 'page errors');
}

async function full(browser, url) {
  const p = await terminalPage(browser, url);
  try {
    // A history that is full: each line that comes drops one from its start.
    await p.evaluate(() => __t.fill(10400));
    await over(p);
    const drawn = await p.evaluate(() => ({ lines: __t.term().buffer.active.length, rows: __t.engine().rows.rows.length, screen: __t.term().rows }));
    assert.equal(drawn.lines, 10000 + drawn.screen);
    for (let i = 0; i < 12; i++) await turn(p, -110);
    await turn(p, -4);
    const most = await p.evaluate(() => __t.screen().querySelectorAll('.xterm-rows>div').length);
    assert.ok(most <= 5 * drawn.screen + 2, `${most} rows are drawn of ${drawn.lines}`);
    const stays = await p.evaluate(async () => {
      const was = __t.rows().slice(0, 6), cols = __t.term().cols;
      for (let i = 0; i < 30; i++) { await __t.write(__t.line(10400 + i, cols) + '\r\n'); await __t.frame(); }
      await __t.frames(3);
      const moving = __t.rows().slice(0, 6);
      // At rest the lines are numbered anew; nothing may be seen of it.
      while (__t.engine().rows.base !== __t.engine().rows.dropped) { await __t.write(' '); await __t.frame(); }
      await __t.frames(2);
      return { was, moving, rest: __t.rows().slice(0, 6), into: __t.engine().rows.into };
    });
    assert.deepEqual(stays.moving, stays.was, 'lines dropped from the start while the person reads');
    assert.deepEqual(stays.rest, stays.was, 'the same once the view rests');
    assert.ok(stays.into > 0, 'the view still starts within a line');
    near((await turn(p, -5)).moved, -5, 'and scrolls on from there');
    pass('history: a full one drops its first lines unseen; the rows drawn do not grow with its length');

    // Cleared, and written again.
    const cleared = await p.evaluate(async () => {
      __t.term().clear(); await __t.frames(3);
      const none = __t.rows().filter((r) => r.text).length;
      await __t.fill(300, 100); await __t.frames(2);
      return { none, last: __t.rows().at(-2).text.slice(0, 6), y: __t.term().buffer.active.viewportY === __t.term().buffer.active.baseY };
    });
    assert.ok(cleared.none <= 1 && cleared.last === 'L00399' && cleared.y, 'after a clear ' + JSON.stringify(cleared));
    // Last on this page: at an edge the system stretches first, and takes that back before it scrolls again.
    near((await turn(p, 50)).moved, 0, 'beyond the end');
    pass('history: cleared and filled again; nothing lies beyond its end');
  } finally { await p.context().close(); }
  assert.deepEqual(p.errors, [], 'page errors');
}

async function cells(browser, url) {
  const p = await terminalPage(browser, url);
  try {
    await p.evaluate(async () => {
      let s = '';
      for (let i = 0; i < 400; i++) s += `row${String(i).padStart(3, '0')} alpha${i} https://example.com/${i} omega\r\n`;
      await __t.write(s); await __t.frames(3);
    });
    const box = await over(p);
    for (const d of [-120, -7]) await turn(p, d);
    const into = await p.evaluate(() => __t.engine().rows.into);
    assert.ok(into > 0, 'the view starts within a line');
    const size = await p.evaluate(() => ({ w: __t.screen().getBoundingClientRect().width / __t.term().cols, h: __t.cell() }));
    /** The row seen at a place, and the middle of its cell. */
    const at = (row, col) => p.evaluate(({ row, col, w }) => {
      const r = __t.rows().at(row), b = __t.screen().getBoundingClientRect();
      const top = Math.max(r.top, 0), foot = Math.min(r.top + r.height, b.height);
      return { text: r.text, x: b.x + col * w, y: b.y + (top + foot) / 2 };
    }, { row, col, w: size.w });
    const drag = async (row) => {
      const from = await at(row, 0), to = await at(row, 6.1);
      await p.mouse.move(from.x + 1, from.y); await p.mouse.down(); await p.mouse.move(to.x, to.y, { steps: 3 }); await p.mouse.up();
      await p.evaluate(() => __t.frames(2));
      const got = await p.evaluate(() => {
        const g = __t.screen().querySelector('.xterm-selection div').getBoundingClientRect(), b = __t.screen().getBoundingClientRect();
        return { words: __t.term().getSelection(), top: g.top - b.top, height: g.height, width: g.width };
      });
      return { ...got, text: from.text, row: await p.evaluate((row) => __t.rows().at(row).top, row) };
    };
    // In the middle; and the last row, of which only a part is seen.
    for (const row of [20, -1]) {
      const s = await drag(row);
      assert.equal(s.words, s.text.slice(0, 6), `the words selected in row ${row}`);
      near(s.top, s.row, 'the selection’s ground lies on its row');
      near(s.width, 6 * size.w, 'and is as wide as its cells');
    }
    // It moves with its line, and nothing of it is written anew.
    const was = await p.evaluate(() => ({ top: __t.screen().querySelector('.xterm-selection div').getBoundingClientRect().top, el: (window.__ground = __t.screen().querySelector('.xterm-selection div')) && 1 }));
    await turn(p, -33);
    const now = await p.evaluate(() => ({ top: __ground.getBoundingClientRect().top, same: __ground.isConnected, words: __t.term().getSelection() }));
    near(now.top - was.top, 33, 'the selection moves with the text');
    assert.ok(now.same, 'its ground is the same element');
    await p.evaluate(() => __t.term().clearSelection());
    pass('cells: words are selected where the pointer is, also in a row only partly seen, and stay on their line');

    // A link under the pointer (its rows are asked for from 1).
    const link = await at(12, 20);
    await p.keyboard.down(process.platform === 'darwin' ? 'Meta' : 'Control');
    await p.mouse.move(link.x + 40, link.y); await p.mouse.move(link.x + 42, link.y);
    await p.waitForFunction(() => __t.screen().querySelector('.xterm-rows span[style*="text-decoration: underline"]'));
    const lit = await p.evaluate(() => [...__t.screen().querySelectorAll('.xterm-rows span[style*="text-decoration: underline"]')].map((s) => ({ text: s.textContent, row: s.closest('div').textContent }))[0]);
    assert.equal(lit.row.trimEnd(), link.text, 'the link underlined is on the row under the pointer');
    assert.equal(lit.text, link.text.match(/https:\S+/)[0]);
    await p.keyboard.up(process.platform === 'darwin' ? 'Meta' : 'Control');
    pass('cells: the link under the pointer is the one underlined');

    // The search’s ring lies on the words found, wherever the view stands, also on the row that is only partly seen.
    const ring = await p.evaluate(async () => {
      const t = __t.term(), b = t.buffer.active, seen = __t.rows(), h = __t.cell(), out = [];
      for (const y of [b.viewportY + 9, b.viewportY + t.rows]) {
        const m = t.registerMarker(y - b.baseY - b.cursorY), d = t.registerDecoration({ marker: m, x: 7, width: 5 });
        await __t.frames(3);
        const text = b.getLine(y).translateToString(true), row = __t.rows().find((r) => r.text === text), e = d.element?.getBoundingClientRect(), s = __t.screen().getBoundingClientRect();
        out.push({ row: row.top, ring: e && e.top - s.top, left: e && e.left - s.left, shown: d.element && getComputedStyle(d.element).display });
        d.dispose();
      }
      return { out, h, n: seen.length };
    });
    for (const r of ring.out) {
      assert.equal(r.shown, 'block');
      near(r.ring, r.row, 'a ring lies on its row');
      near(r.left, 7 * size.w, 'and on its cells');
    }
    pass('cells: a mark of the search lies on its words, also on a row only partly seen');

    // Another pane, another size: an element that is moved loses its place in the browser, not here.
    await p.evaluate(() => __t.term().scrollToLine(123));
    await p.evaluate(() => __t.frames(3));
    const kept = await p.evaluate(async () => {
      const e = __t.engine().element, home = e.parentElement, before = __t.rows()[0].text;
      const next = e.nextSibling;
      e.remove(); home.insertBefore(e, next);
      await __t.frames(3);
      const moved = __t.rows()[0].text;
      e.hidden = true; e.style.display = 'none'; await __t.frames(3); e.hidden = false; e.style.display = '';
      // It is drawn once the browser says it is seen again.
      while (!__t.rows().length) await __t.frame();
      await __t.frames(3);
      return { before, moved, shown: __t.rows()[0].text, y: __t.term().buffer.active.viewportY };
    });
    assert.deepEqual([kept.moved, kept.shown, kept.y], [kept.before, kept.before, 123], 'moved to another pane, hidden and shown');
    pass('cells: a terminal moved to another pane, or hidden and shown, stands where it stood');
    void box;
  } finally { await p.context().close(); }
  assert.deepEqual(p.errors, [], 'page errors');
}

/** Rows that are no whole number of the page's pixels high, as on a screen at one and a half times its size. */
async function fractions(browser, url) {
  const p = await terminalPage(browser, url, { dpr: 1.5, height: 880 });
  try {
    const h = await p.evaluate(async () => {
      __t.term().options.lineHeight = 1.1;
      await __t.fit(); await __t.fill(700);
      return __t.engine().rows.h;
    });
    assert.ok(h % 1, `a row is ${h} px high`);
    const end = async (what) => {
      await p.waitForFunction(() => { const b = __t.term().buffer.active; return b.viewportY === b.baseY && __t.engine().rows.into === 0; });
      const r = await p.evaluate(() => ({ n: __t.rows().length, rows: __t.term().rows, last: __t.rows().at(-1).top }));
      assert.equal(r.n, r.rows, what);
      near(r.last, (r.rows - 1) * h, what);
    };
    await end('the last row at the end');
    for (let i = 0; i < 3; i++) {
      await p.evaluate(async (i) => { await __t.write(__t.line(700 + i, 80) + '\r\n'); await __t.frames(2); }, i);
      await end(`after line ${i} more`);
    }
    await over(p);
    const steps = [];
    for (const d of [-1, -2, -3, -4, -40]) steps.push(await turn(p, d));
    near(sum(steps, 'moved') + 50, 0, 'fifty pixels up');
    const stays = await p.evaluate(async () => { const was = __t.place(); await __t.write('one more\r\n'); await __t.frames(2); return __t.place() - was; });
    near(stays, 0, 'output meanwhile');
    await turn(p, 3000);
    await end('back at the end');
    for (const y of [101, 102, 103]) near(await p.evaluate(async (y) => { __t.term().scrollToLine(y); await __t.frames(3); return __t.rows()[0].top; }, y), 0, `a jump to line ${y}`);
    pass('history: rows of a broken height stand and scroll the same');
  } finally { await p.context().close(); }
  assert.deepEqual(p.errors, [], 'page errors');
}

async function agent(browser, url, reducedMotion) {
  const p = await terminalPage(browser, url, { reducedMotion });
  const still = reducedMotion === 'reduce';
  try {
    // A turn over a terminal with no history to scroll, before the program is there: it may not cost the ones after it.
    await over(p);
    await p.mouse.wheel(0, 30);
    await p.evaluate(() => __t.enter());
    const cell = await p.evaluate(() => __t.cell());
    // What the page sees of each turn, which is what counts, and each message that left for it.
    await p.evaluate(() => {
      __t.px = 0; __t.events = 0; __t.late = 0;
      const inputs = () => __fake.terminalInput.length;
      __t.screen().addEventListener('wheel', (e) => { __t.px += e.deltaY; __t.events++; const was = inputs(); queueMicrotask(() => { __t.sent = (__t.sent ?? 0) + (inputs() > was); }); }, true);
    });
    const told = async (deltas) => {
      const was = await p.evaluate(() => ({ px: __t.px, reports: __t.agent.reports, events: __t.events, inputs: __fake.terminalInput.length, painted: __t.agent.painted, built: __t.engine().rows.built }));
      for (const d of deltas) await p.mouse.wheel(0, d);
      // Until all of it has reached the page. Headless Chromium tells the page a turn in the screen's own pixels.
      const way = deltas.reduce((a, b) => a + b, 0) / (browser.browserType().name() === 'chromium' ? 2 : 1);
      await p.waitForFunction(({ px, way }) => Math.abs(__t.px - px - way) < 1, { px: was.px, way });
      const want = await p.evaluate((was) => __t.px - was.px, was);
      const lines = Math.floor(Math.abs(want) / cell + .5);
      await p.waitForFunction(({ was, lines }) => Math.abs(__t.agent.reports - was.reports) >= lines, { was, lines });
      await p.evaluate(() => __t.frames(4));
      const now = await p.evaluate((was) => ({ reports: __t.agent.reports - was.reports, events: __t.events - was.events, inputs: __fake.terminalInput.length - was.inputs, painted: __t.agent.painted - was.painted, built: __t.engine().rows.built - was.built }), was);
      return { ...now, lines };
    };
    const small = await told(Array(60).fill(3)), fling = [];
    for (let v = 90; v >= 1; v *= .88) fling.push(-Math.round(v));
    const flung = await told(fling), big = await told([600]);
    for (const [what, r] of Object.entries({ small, flung })) {
      assert.equal(r.reports, r.lines, `${what}: a line told for each line's height travelled`);
      assert.ok(r.inputs <= r.events, `${what}: one message an event at most`);
    }
    assert.ok(big.inputs === 1 && big.reports > 3, 'a long turn is one message: ' + JSON.stringify(big));
    pass(`agent${still ? ', reduced motion' : ''}: each line's height the wheel turns is told once, in one message an event`);

    // What a picture builds: the lines that came in, and the foot's one row that tells something new.
    const steps = await p.evaluate(async () => {
      const out = [];
      for (const by of [1, 1, 1, 3, -2, -1, 1, 5]) {
        const was = __t.engine().rows.built;
        __t.agent.at += by;
        await __t.paint(); await __t.frames(2);
        out.push({ by, built: __t.engine().rows.built - was });
      }
      return out;
    });
    for (const s of steps) assert.ok(s.built <= Math.abs(s.by) + 2, `a list that moved ${s.by} built ${s.built} rows`);
    // Far beyond the sheet's end and back again.
    await p.evaluate(async () => {
      for (let i = 0; i < 130; i++) { __t.agent.at += i < 90 ? 1 : -2; await __t.paint(); await __t.frame(); }
      await Promise.all(__t.engine().element.getAnimations({ subtree: true }).filter((a) => a.effect.target.className?.includes?.('term-sheet')).map((a) => a.finished.catch(() => {})));
      await __t.frames(3);
    });
    const text = await p.evaluate(() => ({ seen: __t.rows().map((r) => [r.text, Math.round(r.top / __t.cell() * 100) / 100]), said: Array.from({ length: __t.term().rows }, (_, y) => [__t.term().buffer.active.getLine(y).translateToString(true).trimEnd(), y]) }));
    assert.deepEqual(text.seen, text.said, 'every row stands in its place with its own text');
    const mine = await picture(p);
    await plain(p, await p.evaluate(() => ['\x1b[?1049h\x1b[?1000h\x1b[?1003h\x1b[?1006h', __t.picture() + '\x1b[?25l']));
    await p.evaluate(async () => { await __t.write('\x1b[?25l'); });
    const its = await picture(p);
    await unplain(p);
    const mine2 = await picture(p);
    assert.equal(await differ(p, mine2, its), 0, 'pixels that differ from xterm.js’s own drawing');
    void mine;
    pass(`agent${still ? ', reduced motion' : ''}: a repaint builds the lines that came in; the picture is xterm.js’s own`);

    // The answer to the wheel glides, from where the lines stood to where they stand; not with reduced motion, and
    // never what the program does of itself.
    const glides = await p.evaluate(async () => {
      const running = () => __t.engine().element.querySelector('.term-sheet')?.getAnimations().map((a) => a.effect.getKeyframes().map((k) => new DOMMatrix(k.transform).f)) ?? [];
      const rows = __t.engine().rows, seen = {};
      rows.wheelAt = -Infinity;
      __t.agent.at++; await __t.paint(); await __t.frame();
      seen.itself = running().length;
      rows.wheeled(); __t.agent.at++; await __t.paint(); await new Promise((r) => { const f = () => rows.part && rows.stepAt > rows.wheelAt ? r() : requestAnimationFrame(f); f(); });
      seen.asked = running();
      const a = __t.engine().element.querySelector('.term-sheet').getAnimations()[0];
      if (a) { a.pause(); a.currentTime = 0; seen.start = __t.rows()[5].top; a.finish(); }
      await __t.frames(2);
      seen.end = __t.rows()[5].top; seen.rest = running().length; seen.leaving = rows.leaving.length;
      return seen;
    });
    assert.equal(glides.itself, 0, 'a program that moves its list of itself is shown at once');
    assert.equal(glides.asked.length, still ? 0 : 1, 'the answer to the wheel');
    if (!still) near(glides.asked[0][0] - glides.asked[0][1], cell, 'it starts where the lines stood, a line away');
    assert.ok(glides.rest === 0 && glides.leaving === 0, 'and leaves nothing behind ' + JSON.stringify(glides));
    near(glides.end % cell, 0, 'at its end each row is in its place');
    pass(still ? 'agent, reduced motion: the lines are in their place at once' : 'agent: the answer to the wheel glides from line to line and comes to rest in its place');

    // A synchronized frame is seen whole or not at all.
    const torn = await p.evaluate(async () => {
      const was = JSON.stringify(__t.rows());
      __t.agent.at += 100;
      const all = __t.picture(), half = Math.floor(all.length / 2);
      await __t.write(all.slice(0, half));
      await __t.frames(4);
      const during = JSON.stringify(__t.rows()) === was;
      // A turn of the wheel meanwhile shows nothing of it either.
      __t.engine().rows.queue(); await __t.frames(2);
      const still = JSON.stringify(__t.rows()) === was;
      await __t.write(all.slice(half));
      await __t.frame(); await __t.frame();
      return { during, still, after: __t.rows()[0].text.startsWith('L') && JSON.stringify(__t.rows()) !== was };
    });
    assert.deepEqual(torn, { during: true, still: true, after: true }, 'half a synchronized frame');
    pass(`agent${still ? ', reduced motion' : ''}: half a synchronized frame is never seen`);

    // Back at the history: what was there stands there, and scrolls.
    await p.evaluate(() => __t.leave());
    await p.evaluate(() => __t.fill(200));
    near((await turn(p, -4)).moved, -4, 'the history after the program ended');
    pass(`agent${still ? ', reduced motion' : ''}: after it ends the history scrolls as before`);
  } finally { await p.context().close(); }
  assert.deepEqual(p.errors, [], 'page errors');
}

(async () => {
  const server = await serve(path.join(__dirname, '..', 'ui', 'dist'));
  try {
    for (const engine of require('./check-engines.cjs')()) {
      console.log(engine.name());
      const browser = await engine.launch(engine.name() === 'chromium' ? { args: GPU } : {});
      try {
        await history(browser, server.url);
        await full(browser, server.url);
        await cells(browser, server.url);
        await fractions(browser, server.url);
        await agent(browser, server.url, 'no-preference');
        await agent(browser, server.url, 'reduce');
      } finally { await browser.close(); }
    }
  } finally { await server.close(); }
  console.log('terminal-scroll-check: ok');
})().catch((e) => { console.error(e); process.exit(1); });
