// The separator between two panes, held and let go, in headless Chromium or WebKit on the built pages and fixture
// records: Claude Code left, Codex right, both with thousands of lines of text, and a size the core is asked for coming
// back as the core sends it, a size mark in the stream and then the program's whole screen drawn again. Every step is
// driven (a pointer move, a frame the core sends, two animation frames); nothing waits on the clock. It fails when:
// - while the separator is held it is more than half a pixel from the pointer after a move, or after a frame that
//   arrives meanwhile (a terminal's row as a resize writes it, a session's row, a layout frame with the committed
//   arrangement), in either direction;
// - the pointer resting while held, the separator does not stay there once both programs have been told the size;
// - let go, the separator is not where it was let go, the committed ratio is not that one, or a later frame moves it;
// - at the end a terminal's columns and rows are not what its pane has room for, or the last size it was told is not;
// - while held, a terminal is told a size more often than once per pointer step or sooner than LIVE_MS after the one
//   before (terminal.ts).
// It prints what a drag costs: fits, sizes told, main-thread time per step (Chromium) and the longest frame.
// usage: node scripts/separator-check.cjs [--chromium|--webkit]   (ui/dist must be built)
const fs = require('node:fs');
const path = require('node:path');
const { serve, open, workspaceReady } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');

const LIVE_MS = Number(/const LIVE_MS = (\d+)/.exec(fs.readFileSync(path.resolve(__dirname, '../ui/src/workspace/terminal.ts'), 'utf8'))?.[1]);
const frames = (page, n = 2) => page.evaluate((n) => new Promise((done) => {
  const next = (k) => (k ? requestAnimationFrame(() => next(k - 1)) : done());
  next(n);
}), n);
const lines = (who, n) => Array.from({ length: n }, (_, i) => `${who} ${String(i).padStart(5)} ` + 'reads the rehearsal timer and writes the cue sheet again '.repeat(3)).join('\n');

async function main() {
  const engine = require('./check-browser.cjs');
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await engine.launch({ headless: true });
  const failures = [];
  const expect = (ok, what) => ok || failures.push(what);
  const report = [];
  try {
    expect(LIVE_MS > 0, 'terminal.ts names no LIVE_MS');
    const records = scene('beside');
    const P = records.ids.projects.cuegrid;
    const session = (agent) => records.sessions.find((s) => s.project_id === P && s.agent === agent && s.state !== 'ended');
    const left = session('claude').terminal_id, right = session('codex').terminal_id;
    const others = records.terminals.filter((t) => t.project_id === P && t.state === 'running' && t.id !== left && t.id !== right).map((t) => t.id);
    const layout = records.layouts.find((l) => l.id === P);
    layout.tree = {
      tree: { id: 's1', axis: 'x', ratio: 50, first: { id: 'pa', tabs: [left], active: left }, second: { id: 'pb', tabs: [right], active: right } },
      selected: 'pa', focus: false, background: others, sizes: {},
    };
    records.screens = { ...records.screens, [left]: lines('claude', 6000), [right]: lines('codex', 6000) };
    records.resizeEcho = 'redraw';
    const page = await open(browser, { label: 'workspace', records, url: server.url, viewport: { width: 1400, height: 800 } });
    await workspaceReady(page);
    await page.evaluate((p) => window.__ws.show(p), P);
    // Both grids at what their panes have room for, and the program told so.
    const fitted = () => page.waitForFunction((ids) => ids.every((id) => {
      const e = window.__ws.engines.get(id), d = e?.attached && e.fit.proposeDimensions();
      const told = window.__fake.sizes.filter((s) => s.id === id).at(-1);
      return d && e.term.cols === d.cols && e.term.rows === d.rows && told?.cols === d.cols && told.rows === d.rows;
    }), [left, right], { timeout: 20000 });
    await page.waitForSelector('.divider[data-axis=x]');
    await fitted();
    await page.evaluate(() => {
      addEventListener('pointermove', (e) => (window.__pointer = e.clientX), true);
      addEventListener('pointerdown', (e) => (window.__pointer = e.clientX), true);
      window.__fits = 0;
      for (const e of window.__ws.engines.values()) {
        const fit = e.fitNow.bind(e);
        e.fitNow = () => (window.__fits++, fit());
      }
    });
    const cdp = engine.name() === 'chromium' ? await page.context().newCDPSession(page) : null;
    if (cdp) await cdp.send('Performance.enable');
    const metrics = async () => {
      if (!cdp) return null;
      const { metrics } = await cdp.send('Performance.getMetrics');
      return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
    };
    const at = () => page.evaluate(() => {
      const v = document.querySelector('.divider[data-axis=x]').getBoundingClientRect();
      return { center: v.x + v.width / 2, pointer: window.__pointer };
    });
    const where = async (what) => {
      const s = await at();
      expect(Math.abs(s.center - s.pointer) <= 0.5, `${what}: the separator stands at ${s.center.toFixed(2)}, the pointer at ${s.pointer.toFixed(2)}`);
      return s;
    };
    // What the core sends between two moves: a terminal's row (a resize writes it), a session's row, the layout.
    const deliver = (kind) => page.evaluate(([kind, P, left]) => {
      const f = window.__fake, rev = f.nextRev();
      const row = kind === 'terminal' ? f.records.terminals.find((t) => t.id === left) : kind === 'session' ? f.records.sessions.find((s) => s.terminal_id === left) : null;
      if (row) return f.push({ t: 'change', rev, sets: [{ c: kind + 's', put: [{ ...row, rev }] }] });
      const stored = f.records.layouts.find((l) => l.id === P);
      f.push({ t: 'change', rev, sets: [{ c: 'layouts', put: [{ ...stored, rev }] }] });
    }, [kind, P, left]);
    const shownRatio = () => page.evaluate((P) => window.__ws.layout(P).tree.ratio, P);
    const expectedRatio = (x) => page.evaluate((x) => {
      const d = document.querySelector('.deck').getBoundingClientRect();
      return ((x - d.x - 0.5) / (d.width - 1)) * 100;
    }, x);

    for (const [name, dir] of [['right', 1], ['left', -1]]) {
      const start = await at();
      const y = 420;
      let x = start.center;
      const sizesBefore = await page.evaluate(() => window.__fake.sizes.length);
      const fitsBefore = await page.evaluate(() => window.__fits);
      const m0 = await metrics();
      await page.evaluate(() => {
        const t = (window.__frames = []);
        const tick = (now) => { t.push(now); if (window.__frames === t) requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
      });
      await page.mouse.move(x, y);
      await page.mouse.down();
      let steps = 0;
      // Held: moves, each followed by what the core sends meanwhile.
      for (let i = 0; i < 6; i++) {
        x += dir * 37.3;
        await page.mouse.move(x, y);
        steps++;
        await frames(page);
        await where(`${name}, held, after move ${i + 1}`);
        for (const kind of ['terminal', 'session', 'layout']) {
          await deliver(kind);
          await frames(page);
          await where(`${name}, held, after a ${kind} frame that arrived after move ${i + 1}`);
        }
      }
      // A run of small moves, one per frame, as a hand makes them.
      for (let i = 0; i < 40; i++) {
        x += dir * 2.7;
        await page.mouse.move(x, y);
        steps++;
        await frames(page, 1);
      }
      await where(`${name}, held, after a run of small moves`);
      // The pointer rests while held: the programs are told the size, their rows and redraws come back.
      await fitted();
      await where(`${name}, held and resting once both programs have the size`);
      const held = await page.evaluate(() => window.__fake.sizes.length);
      await page.mouse.up();
      const longest = await page.evaluate(() => {
        const t = window.__frames;
        window.__frames = null;
        return Math.max(...t.slice(1).map((v, i) => v - t[i]));
      });
      const m1 = await metrics();
      await fitted();
      const let_go = await where(`${name}, let go`);
      const want = await expectedRatio(let_go.pointer);
      // The commit is written once the write before it is answered: wait for it, and fail below if it never comes.
      await page.waitForFunction(([P, want]) => window.__fake.puts.some((p) => p.c === 'layouts' && p.id === P
        && Math.abs(window.__ws.L.normalize(p.patch.tree).tree.ratio - want) < 0.01), [P, want], { timeout: 5000 }).catch(() => {});
      const put = await page.evaluate((P) => window.__fake.puts.filter((p) => p.c === 'layouts' && p.id === P).at(-1)?.patch.tree, P);
      const putRatio = put ? await page.evaluate((t) => window.__ws.L.normalize(t).tree.ratio, put) : null;
      expect(putRatio !== null && Math.abs(putRatio - want) < 0.01, `${name}, let go at ratio ${want.toFixed(3)}: the core was given ${putRatio === null ? 'nothing' : putRatio}`);
      expect(Math.abs((await shownRatio()) - want) < 0.01, `${name}, let go at ratio ${want.toFixed(3)}: the window shows ${await shownRatio()}`);
      // Later frames: the core's own echo of the commit, and a terminal's row from the last size told.
      if (put) await page.evaluate(([P, tree]) => {
        const f = window.__fake, rev = f.nextRev(), stored = f.records.layouts.find((l) => l.id === P);
        f.push({ t: 'change', rev, sets: [{ c: 'layouts', put: [{ ...stored, rev, tree }] }] });
      }, [P, put]);
      await frames(page);
      await deliver('terminal');
      await frames(page);
      await where(`${name}, let go, after later frames`);
      // Sizes told while held: no more than one per step, LIVE_MS apart; the last one told is the final size.
      const told = await page.evaluate(([from, to]) => window.__fake.sizes.slice(from, to).filter((s) => s.call === 'terminal.resize'), [sizesBefore, held]);
      const all = await page.evaluate((from) => window.__fake.sizes.slice(from).filter((s) => s.call === 'terminal.resize'), sizesBefore);
      for (const id of [left, right]) {
        const mine = told.filter((s) => s.id === id);
        const gaps = mine.slice(1).map((s, i) => s.at - mine[i].at);
        expect(mine.length <= steps, `${name}: a terminal was told ${mine.length} sizes in ${steps} steps`);
        expect(gaps.every((g) => g >= LIVE_MS - 1), `${name}: a terminal was told sizes ${Math.min(...gaps).toFixed(1)} ms apart, sooner than ${LIVE_MS} ms`);
        const room = await page.evaluate((id) => { const e = window.__ws.engines.get(id), d = e.fit.proposeDimensions(); return { cols: d.cols, rows: d.rows, has: [e.term.cols, e.term.rows] }; }, id);
        const last = all.filter((s) => s.id === id).at(-1);
        expect(last?.cols === room.cols && last.rows === room.rows, `${name}: a terminal was last told ${last ? last.cols + 'x' + last.rows : 'nothing'}, its pane has room for ${room.cols}x${room.rows}`);
        expect(room.has[0] === room.cols && room.has[1] === room.rows, `${name}: a terminal's grid is ${room.has.join('x')}, its pane has room for ${room.cols}x${room.rows}`);
      }
      const fits = (await page.evaluate(() => window.__fits)) - fitsBefore;
      const cost = m0 && m1 ? ((m1.TaskDuration - m0.TaskDuration) * 1000) / steps : null;
      report.push(`${name}: ${steps} steps, ${fits} fits, ${told.filter((s) => s.id === left).length}+${told.filter((s) => s.id === right).length} sizes told while held, ${all.length - told.length} at let go`
        + (cost !== null ? `, ${cost.toFixed(1)} ms of main-thread work per step` : '') + `, longest frame ${longest.toFixed(1)} ms`);
    }
    if (page.errors.length) failures.push(...page.errors.map((e) => `page error: ${e}`));
  } finally {
    await browser.close();
    await server.close();
  }
  console.log(report.join('\n'));
  if (failures.length) {
    console.error(`separator-check (${require('./check-browser.cjs').name()}): ${failures.length} failed\n- ` + failures.join('\n- '));
    process.exit(1);
  }
  console.log(`separator-check (${require('./check-browser.cjs').name()}): passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
