// Closing a terminal (README, Arrange your workspace; docs/trial-checklist.md 26 to 29). Headless, from ui/dist on
// fixture records, with real pointer and key events, against a stand-in core that says what runs in each terminal
// as the core's `terminal.runs` does. It fails when
// - ⌘W on a shell with nothing running in it asks anything, or leaves its tab, or does not stop it;
// - ⌘W on a shell where a program runs does not ask, or the question does not name the program; on an agent's live
//   session it does not ask in Ask mode (stop and close, cancel);
// - a session or terminal row of the sidebar has no cross, or shows it at rest, or not under the pointer or with
//   keyboard focus on the row; showing it moves the row's words or its mark; its target is smaller than 20 px, or
//   less than 8 px from where the row's words end; it does not close as ⌘W does (at once when nothing runs, asked
//   when something does, by name, and for a row in the background with Stop);
// - closing a workspace asks more than once, or does not name what runs where, or asks at all when only shells with
//   nothing running in them are left, which then close with it.
// And dragging a tab (README, Arrange your workspace), with a real pointer in Chromium and in WebKit, the Mac's engine
// (where CI is set a missing WebKit fails; at a desk it says so in a NOTE). It fails when
// - a tab dropped onto another pane's five content zones (left, right, top, bottom 28 % edges split beside/above/below;
//   middle joins as a tab) does not preview the matching half or pane, does not produce the matching layout tree node
//   with no dummy pane, or does not give the moved terminal keyboard focus;
// - a tab dropped on its own pane's four edges does not split it, or its middle does not cancel cleanly;
// - a tab dropped on a pane's tab strip does not join its tabs there;
// - a pane's only tab dragged over its own content offers anything, or changes anything when dropped there.
// With --pictures DIR it also writes the rows at rest, under the pointer and with focus, and both questions, at 1x
// and 2x, and the half a dragged tab would take, lit, in each engine.
// usage: node scripts/closing-check.cjs [--dist folder] [--pictures folder]   (ui/dist must be built)
const path = require('node:path');
const { finishMotion, nextFrames } = require('./certain.cjs');
const fs = require('node:fs');
const { serve, open } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const arg = (name) => (process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : null);
const dist = path.resolve(arg('--dist') || path.join(__dirname, '../ui/dist'));
const pictures = arg('--pictures') && path.resolve(arg('--pictures'));

/** The busy scene, with a program running in its dev server's shell, an idle shell in the background of its first
 *  workspace, and a fourth workspace that holds two idle shells only; with `panes`, a third beside them in a pane of
 *  its own. */
function records(panes = false) {
  const r = scene('busy');
  const cuegrid = r.ids.projects.cuegrid;
  const term = (title, project) => ({ id: `0199a000-0000-7000-8000-${String(r.terminals.length).padStart(12, '0')}`, rev: 3, project_id: project, kind: 'shell', title, cwd: '', argv: [], cols: 100, rows: 30, state: 'running', exit: null });
  const dev = r.terminals.find((t) => t.title === 'dev server');
  const zsh = r.terminals.find((t) => t.title === 'zsh');
  const spare = term('zsh', cuegrid);
  r.terminals.push(spare);
  r.layouts.find((l) => l.id === cuegrid).tree.background = [spare.id];
  const quiet = { ...r.projects.find((p) => p.id === cuegrid), id: '0199a000-0000-7000-8000-00000000aaaa', name: 'notes', folder: '/Users/example/notes', rev: 4 };
  r.projects.push(quiet);
  const a = term('zsh', quiet.id);
  r.terminals.push(a);
  const b = term('bash', quiet.id);
  r.terminals.push(b);
  let tree = { id: 'pq', tabs: [a.id, b.id], active: a.id }, c = null;
  if (panes) {
    c = term('sh', quiet.id);
    r.terminals.push(c);
    tree = { id: 'sq', axis: 'x', ratio: 50, first: tree, second: { id: 'pr', tabs: [c.id], active: c.id } };
  }
  r.layouts.push({ id: quiet.id, rev: 6, tree: { tree, selected: 'pq', focus: false, background: [], sizes: {} } });
  r.runs = { [dev.id]: { state: 'running', what: ['npm run dev'], session: null } };
  return { r, ids: { cuegrid, quiet: quiet.id, dev: dev.id, zsh: zsh.id, spare: spare.id, a: a.id, b: b.id, c: c?.id } };
}

/** Dragging a tab, in the notes workspace laid out as zsh and bash in one pane and sh in a second beside it. Each
 *  case on a page of its own: a tab is pressed, moved past the drag threshold, then to `to` (a point relative to a
 *  pane's content, the space under its tabs), where the lit half is read before the release. */
async function dragging(browser, url, engine, failures) {
  const check = (ok, what) => (console.log(`${ok ? 'ok  ' : 'FAIL'} [${engine}] ${what}`), ok || failures.push(`[${engine}] ${what}`));
  const near = (p, q) => !!p && !!q && ['left', 'top', 'width', 'height'].every((k) => Math.abs(p[k] - q[k]) <= 1.5);
  const say = (b) => (b ? `${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}×${Math.round(b.height)}` : 'nothing');
  async function attempt(name, { tab, over, at, picture }, judge) {
    const { r, ids } = records(true);
    const page = await open(browser, { label: 'workspace', records: r, url, dpr: 1 });
    await page.locator(`section.ws[data-workspace="${ids.quiet}"] .row.w .name`).click();
    await page.locator(`.tab[data-id="${ids.b}"]`).waitFor();
    await finishMotion(page);
    // A pane's content, and its halves, by a tab in it.
    const content = (id) => page.evaluate((i) => {
      const p = document.querySelector(`.tab[data-id="${i}"]`).closest('.pane'), r = p.getBoundingClientRect();
      const bar = p.querySelector('.tabs').getBoundingClientRect();
      return { left: r.left, top: bar.bottom, width: r.width, height: r.bottom - bar.bottom, strip: { top: bar.top, height: bar.height }, end: p.querySelector('.tabw:last-of-type').getBoundingClientRect().right };
    }, id);
    const state = () => page.evaluate((project) => {
      const panes = [...document.querySelectorAll('.pane:not([hidden])')].map((p) => {
        const b = p.getBoundingClientRect();
        return { tabs: [...p.querySelectorAll('.tab:not([data-id="project"])')].map((t) => t.dataset.id), left: b.left, top: b.top };
      });
      const keys = [...window.__ws.engines].find(([, e]) => e.element.contains(document.activeElement))?.[0] ?? null;
      return { panes, keys, layout: JSON.stringify(window.__ws.layout(project).tree) };
    }, ids.quiet);
    const c = await content(ids[over]);
    const before = await state();
    const t = await page.locator(`.tab[data-id="${ids[tab]}"]`).boundingBox();
    await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2);
    await page.mouse.down();
    await page.mouse.move(t.x + t.width / 2 + 8, t.y + t.height / 2 + 8, { steps: 2 });
    const point = at(c);
    await page.mouse.move(point.x, point.y, { steps: 10 });
    await nextFrames(page, 2);
    const lit = await page.evaluate(() => {
      const m = document.querySelector('.drop');
      if (!m || m.hidden) return null;
      const b = m.getBoundingClientRect();
      return { left: b.left, top: b.top, width: b.width, height: b.height, zone: m.dataset.zone ?? null };
    });
    if (picture && pictures) await page.screenshot({ path: path.join(pictures, `drag-${picture}-${engine}.png`) });
    await page.mouse.up();
    await finishMotion(page);
    await nextFrames(page, 2);
    const after = await state();
    const pane = (id) => after.panes.find((p) => p.tabs.includes(ids[id]));
    judge({ name, c, lit, before, after, pane, ids, check, near, say });
    check(!page.errors.length, `${name}: the page said nothing wrong (${page.errors.join('; ')})`);
    await page.context().close();
  }
  const half = (c, side) => (side === 'left' || side === 'right'
    ? { left: c.left + (side === 'right' ? c.width / 2 : 0), top: c.top, width: c.width / 2, height: c.height }
    : { left: c.left, top: c.top + (side === 'bottom' ? c.height / 2 : 0), width: c.width, height: c.height / 2 });

  const shape = (raw, ids) => {
    const label = (t) => (t === ids.a ? 'a' : t === ids.b ? 'b' : t === ids.c ? 'c' : t);
    const walk = (n) => {
      if (!n) return null;
      if (Array.isArray(n.tabs)) return n.tabs.filter((t) => t !== 'project').map(label).join(',');
      return [n.axis, walk(n.first), walk(n.second)];
    };
    return JSON.stringify(walk(JSON.parse(raw)));
  };
  const zoneAt = (c, zone) => (
    zone === 'left' ? { x: c.left + c.width * 0.14, y: c.top + c.height * 0.5 }
    : zone === 'right' ? { x: c.left + c.width * 0.86, y: c.top + c.height * 0.5 }
    : zone === 'top' ? { x: c.left + c.width * 0.5, y: c.top + c.height * 0.18 }
    : zone === 'bottom' ? { x: c.left + c.width * 0.5, y: c.top + c.height * 0.82 }
    : { x: c.left + c.width * 0.5, y: c.top + c.height * 0.5 }
  );

  // 1-5. Dragging a tab onto another pane's five zones: left, right, top, bottom (well beyond 72 px!) and middle.
  const otherCases = [
    ['left', '["x","a",["x","b","c"]]', half],
    ['right', '["x","a",["x","c","b"]]', half],
    ['top', '["x","a",["y","b","c"]]', half],
    ['bottom', '["x","a",["y","c","b"]]', half],
    ['center', '["x","a","c,b"]', (c) => ({ left: c.left, top: c.top, width: c.width, height: c.height })],
  ];
  for (const [idx, [zone, expected, preview]] of otherCases.entries()) {
    await attempt(`${idx + 1}. bash dragged to ${zone} of the other pane`, { tab: 'b', over: 'c', at: (c) => zoneAt(c, zone), picture: `other-${zone}` },
      ({ name, c, lit, after, ids }) => {
        const want = preview(c, zone);
        check(lit?.zone === zone && near(lit, want), `${name}: preview lights ${zone} (${lit?.zone} ${say(lit)}; want ${say(want)})`);
        const got = shape(after.layout, ids);
        check(got === expected, `${name}: layout tree is ${expected} (got ${got})`);
        check(after.keys === ids.b, `${name}: bash has the keyboard`);
      });
  }

  // 6-10. Dragging a single-tab pane (sh) onto the other pane's five zones collapses its source pane with no dummy pane.
  const paneCases = [
    ['left', '["x","c","a,b"]'],
    ['right', '["x","a,b","c"]'],
    ['top', '["y","c","a,b"]'],
    ['bottom', '["y","a,b","c"]'],
    ['center', '"a,b,c"'],
  ];
  for (const [idx, [zone, expected]] of paneCases.entries()) {
    await attempt(`${idx + 6}. sh pane dragged to ${zone} of the other pane`, { tab: 'c', over: 'a', at: (c) => zoneAt(c, zone) },
      ({ name, after, ids }) => {
        const got = shape(after.layout, ids);
        check(got === expected, `${name}: layout tree is ${expected} (got ${got})`);
        check(after.keys === ids.c, `${name}: sh has the keyboard`);
      });
  }

  // 11-14. Dragging a tab to the four edges of its own multi-tab pane splits in both directions.
  const ownCases = [
    ['left', '["x",["x","b","a"],"c"]'],
    ['right', '["x",["x","a","b"],"c"]'],
    ['top', '["x",["y","b","a"],"c"]'],
    ['bottom', '["x",["y","a","b"],"c"]'],
  ];
  for (const [idx, [zone, expected]] of ownCases.entries()) {
    await attempt(`${idx + 11}. bash dragged to ${zone} of its own pane`, { tab: 'b', over: 'b', at: (c) => zoneAt(c, zone) },
      ({ name, c, lit, after, ids }) => {
        check(lit?.zone === zone && near(lit, half(c, zone)), `${name}: the ${zone} half is lit (${lit?.zone} ${say(lit)})`);
        const got = shape(after.layout, ids);
        check(got === expected, `${name}: layout tree is ${expected} (got ${got})`);
        check(after.keys === ids.b, `${name}: bash has the keyboard`);
      });
  }

  // 15. Middle of its own pane: nothing offered, nothing changed.
  await attempt('15. bash dragged to the middle of its own pane', { tab: 'b', over: 'b', at: (c) => zoneAt(c, 'center') },
    ({ name, lit, before, after }) => {
      check(!lit, `${name}: nothing is lit (${say(lit)})`);
      check(after.layout === before.layout, `${name}: on release nothing changed`);
    });

  // 16. The other pane's tab strip, after its tab: it joins those tabs there.
  await attempt('16. bash dropped on the other pane\'s tabs', { tab: 'b', over: 'c', at: (c) => ({ x: c.end + 30, y: c.strip.top + c.strip.height / 2 }) },
    ({ name, lit, after, pane, ids }) => {
      check(lit?.zone === 'tab' && lit.width <= 3, `${name}: a place between tabs is lit (${lit?.zone} ${say(lit)})`);
      check(after.panes.length === 2 && JSON.stringify(pane('c')?.tabs) === JSON.stringify([ids.c, ids.b]) && JSON.stringify(pane('a')?.tabs) === JSON.stringify([ids.a]),
        `${name}: on release bash is a tab after sh (${JSON.stringify(after.panes.map((p) => p.tabs.length))})`);
    });

  // 17. A pane's only tab over its own content: nothing offered, nothing changed.
  await attempt('17. sh, the only tab of its pane, dragged over its own content', { tab: 'c', over: 'c', at: (c) => zoneAt(c, 'right') },
    ({ name, lit, before, after }) => {
      check(!lit, `${name}: nothing is lit (${say(lit)})`);
      check(after.layout === before.layout, `${name}: on release nothing changed`);
    });
}

async function main() {
  const engine = require('./check-browser.cjs');
  const server = await serve(dist), browser = await engine.launch({ headless: true }), failures = [], measured = {};
  const expect = (ok, what) => ok || (failures.push(what), console.error(`FAIL ${what}`));
  if (pictures) fs.mkdirSync(pictures, { recursive: true });

  for (const dpr of [1, 2]) {
    const { r, ids } = records();
    // A countdown also applies to projects saved by versions with an ending preference.
    const page = await open(browser, { label: 'workspace', records: r, url: server.url, dpr });
    const at = `${dpr}x`;
    const sheet = () => page.evaluate(() => {
      const s = document.querySelector('.sheet');
      return s && { title: s.querySelector('#sheet-title')?.textContent ?? '', text: s.textContent ?? '' };
    });
    const calls = (name) => page.evaluate((n) => window.__fake.calls.filter((c) => c === n).length, name);
    const tab = (id) => page.locator(`.tab[data-id="${id}"]`);
    const row = (id) => page.locator(`.srow[data-id="${id}"]`);
    const settle = async () => { await finishMotion(page); await nextFrames(page, 2); };
    // The first workspace, by a click on its name in the sidebar.
    await page.locator(`section.ws[data-workspace="${ids.cuegrid}"] .row.w .name`).click();
    await settle();

    // Every session and terminal row has its cross, hidden at rest.
    const rows = await page.evaluate(() => [...document.querySelectorAll('.side .row.s')].map((b) => ({
      id: b.dataset.id, cross: !!b.parentElement?.matches('.srow') && !!b.parentElement.querySelector(':scope > .x'),
      shown: b.parentElement?.querySelector(':scope > .x') ? getComputedStyle(b.parentElement.querySelector(':scope > .x')).opacity : 'none',
    })));
    expect(rows.length >= 8, `${at}: the sidebar shows ${rows.length} session rows`);
    for (const x of rows) expect(x.cross && x.shown === '0', `${at}: row ${x.id} has no cross, or shows it at rest (${x.shown})`);
    if (pictures) await page.locator('aside.side').screenshot({ path: path.join(pictures, `sidebar-rest-${at}.png`) });
    // “Craft”: an agent's session row says its task whole, in two lines at most, its second line ending after a whole
    // word where it is longer, the whole kept for the pointer; an agent's tab with no part known says its task's first
    // words, whole words, never a word cut.
    const told = await page.evaluate(() => [...document.querySelectorAll('.side .row.s.told .task')].map((t) => ({ text: t.textContent, full: t.dataset.full,
      lines: Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)) })));
    expect(told.length >= 2, `${at}: the sidebar shows ${told.length} agents' sessions with their task`);
    // Whole, or its first words, then “…”: the words before it end where the task has a space or a stop.
    const wholeCut = (text, full) => text === full || (text.endsWith('…') && full.startsWith(text.slice(0, -1)) && /[\s,;:.]/.test(full.charAt(text.length - 1)));
    for (const t of told) expect(t.lines >= 1 && t.lines <= 2 && wholeCut(t.text, t.full),
      `${at}: a session row's task is whole in two lines or cut after a whole word: ${JSON.stringify(t)}`);
    const tabs = await page.evaluate(() => [...document.querySelectorAll('.tab .st.of')].map((s) => { const l = s.closest('.tab').querySelector('.lbl');
      return { text: l.textContent, full: l.dataset.full ?? l.textContent, where: !!l.querySelector('.where') }; }));
    expect(tabs.some((x) => !x.where), `${at}: an agent's tab with no part known is shown`);
    for (const t of tabs.filter((x) => !x.where)) expect(wholeCut(t.text, t.full), `${at}: an agent's tab says its task's first words, whole: ${JSON.stringify(t)}`);

    // Under the pointer: shown, and nothing of the row moves.
    const place = (id) => page.evaluate((i) => {
      const s = document.querySelector(`.srow[data-id="${i}"]`), r = (e) => e && e.getBoundingClientRect();
      const box = (e) => e && { l: r(e).left, t: r(e).top, w: r(e).width, h: r(e).height };
      return { mark: box(s.querySelector('.st')), words: box(s.querySelector('.lbl')), row: box(s.querySelector('.row')), x: box(s.querySelector(':scope > .x')),
        opacity: getComputedStyle(s.querySelector(':scope > .x')).opacity, ends: r(s.querySelector('.lbl')).right };
    }, id);
    for (const id of [ids.dev, ids.zsh, ids.spare]) {
      const before = await place(id);
      const b = before.row;
      await page.mouse.move(b.l + b.w / 3, b.t + b.h / 2);
      await finishMotion(row(id));
      const after = await place(id);
      expect(after.opacity === '0.75', `${at}: the cross of ${id} is not shown under the pointer (${after.opacity})`);
      expect(JSON.stringify(after.mark) === JSON.stringify(before.mark), `${at}: the mark of ${id} moved: ${JSON.stringify(before.mark)} to ${JSON.stringify(after.mark)}`);
      expect(after.words.l === before.words.l && after.words.t === before.words.t, `${at}: the words of ${id} moved`);
      expect(after.x.w >= 20 && after.x.h >= 20, `${at}: the cross is ${after.x.w} × ${after.x.h}`);
      expect(after.x.l - after.ends >= 8, `${at}: the row's words end ${after.x.l - after.ends} px from the cross`);
      measured[`${at} ${id === ids.dev ? 'dev server' : id === ids.zsh ? 'zsh' : 'zsh (background)'}`] = { row: `${b.w} × ${b.h}`, cross: `${after.x.w} × ${after.x.h}`, rowTargetLeftOfCross: `${after.x.l - b.l} px`, wordsToCross: `${after.x.l - after.ends} px` };
      if (pictures && id === ids.dev) await page.locator('aside.side').screenshot({ path: path.join(pictures, `sidebar-hover-${at}.png`) });
    }
    await page.mouse.move(700, 700);

    // With keyboard focus: Tab from Home to the first session row shows its cross, and its cross is the next stop.
    await row(ids.dev).locator('.row').focus();
    const nextControl = engine.name() === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
    let focused = '';
    for (let i = 0; i < 40 && !focused; i++) {
      await page.keyboard.press(nextControl);
      focused = await page.evaluate(() => document.activeElement?.matches('.srow > .row') ? document.activeElement.dataset.id : '');
    }
    expect(!!focused, `${at}: Tab never reached a session row`);
    if (focused) {
      const p = await place(focused);
      expect(p.opacity === '0.75', `${at}: the cross is not shown with keyboard focus on its row (${p.opacity})`);
      await page.keyboard.press(nextControl);
      expect(await page.evaluate(() => document.activeElement?.matches('.srow > .x')), `${at}: the cross is not the next stop after its row`);
      if (pictures) await page.locator('aside.side').screenshot({ path: path.join(pictures, `sidebar-focus-${at}.png`) });
    }

    // ⌘W on the shell with nothing running: closed at once, stopped, no question.
    await tab(ids.zsh).click();
    await settle();
    const stops = await calls('terminal.stop');
    await page.keyboard.press('Meta+w');
    await settle();
    expect(!(await sheet()), `${at}: ⌘W on an idle shell asked: ${JSON.stringify(await sheet())}`);
    expect(!(await tab(ids.zsh).count()), `${at}: ⌘W left the idle shell's tab`);
    expect((await calls('terminal.stop')) === stops + 1, `${at}: ⌘W did not stop the idle shell`);

    // ⌘W where a program runs: asked, by its name; Esc keeps it.
    await tab(ids.dev).click();
    await settle();
    await page.keyboard.press('Meta+w');
    await settle();
    const ending = page.locator('[data-ending="'+ids.dev+'"]');
    expect(await ending.count() === 1 && (await ending.getAttribute('aria-label')).includes('npm run dev'), at+': countdown names the running program');
    await page.keyboard.press('Escape');
    await settle();
    expect(!(await sheet()) && (await tab(ids.dev).count()) === 1, `${at}: Esc did not keep the running program: ${JSON.stringify(await sheet())}, ${await tab(ids.dev).count()} tabs, focus on ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80))}`);

    // An agent's live session asks as before.
    const timer = r.thoughts.find((t) => t.text.startsWith('Make the rehearsal timer'));
    const agentTerm = r.sessions.find((s) => s.id === timer.session_id).terminal_id;
    await tab(agentTerm).click();
    await settle();
    await page.keyboard.press('Meta+w');
    await settle();
    expect(await page.locator('[data-ending="'+agentTerm+'"]').count() === 1, at+': live agent has a countdown');
    await page.keyboard.press('Escape');
    await settle();
    expect(!(await sheet()), `${at}: Esc did not put away the question about the agent's session: ${JSON.stringify(await sheet())}`);

    // The sidebar's cross: the idle shell in the background closes at once; the running program is asked about.
    const cross = async (id) => {
      const b = (await place(id)).row;
      await page.mouse.move(b.l + b.w / 2, b.t + b.h / 2);
      await finishMotion(row(id));
      await row(id).locator(':scope > .x').click();
      await settle();
    };
    await cross(ids.spare);
    expect(!(await sheet()) && !(await row(ids.spare).count()), `${at}: the cross of an idle shell in the background did not close it at once`);
    await cross(ids.dev);
    expect(await ending.count() === 1, at+': closing from the sidebar gives the terminal its countdown');
    await page.keyboard.press('Escape');
    await settle();

    // Closing a workspace: asked once, naming what runs where.
    await page.evaluate(() => { window.__ws.menu.dry = true; });
    const runsBefore = await calls('terminal.runs');
    await page.locator(`section.ws[data-workspace="${ids.cuegrid}"] .row.w`).click({ button: 'right' });
    await page.evaluate(() => window.__ws.choose('Close project'));
    const projectEnding = page.locator('[data-ending="'+ids.cuegrid+'"]');
    await projectEnding.waitFor();
    const endingText = await projectEnding.innerText();
    const endingLabel = (await projectEnding.getAttribute('aria-label')) || '';
    expect(await projectEnding.count() === 1 && /\d+ terminals?/.test(endingText) && endingLabel.includes('npm run dev'), at+': project countdown names terminal count and running programs');
    expect((await calls('terminal.runs')) > runsBefore, at+': queried running processes');
    await projectEnding.getByText('Undo').click();
    await settle();
    // One with only idle shells closes with no question, its shells stopped with it.
    await page.locator(`section.ws[data-workspace="${ids.quiet}"] .row.w`).click({ button: 'right' });
    await page.evaluate(() => window.__ws.choose('Close project'));
    await page.waitForFunction((id) => (window.__fake.closed || []).some((c) => c.id === id), ids.quiet, { timeout: 0 });
    const closed = await page.evaluate(() => window.__fake.closed || []);
    expect(!(await sheet()) && closed.some((c) => c.id === ids.quiet && c.stop === true), `${at}: a workspace of idle shells asked, or was not closed with them: ${JSON.stringify(closed)}`);

    expect(!page.errors.length, `${at}: the page said ${page.errors.join('; ')}`);
    await page.context().close();
  }
  await dragging(browser, server.url, engine.name(), failures);
  await browser.close();
  if (!process.argv.some(arg => arg === '--webkit' || arg === '--chromium')) {
    const apple = await require('playwright').webkit.launch({ headless: true }).catch(() => {
      if (process.env.CI) expect(false, 'WebKit is not installed for Playwright, so dragging was not tried in the Mac\'s engine');
      else console.log('NOTE  WebKit is not installed for Playwright: dragging tried in Chromium only');
    });
    if (apple) await dragging(apple, server.url, 'webkit', failures).finally(() => apple.close());
  }
  server.close();
  console.log(JSON.stringify(measured, null, 1));
  if (failures.length) {
    for (const f of failures) console.error(`FAIL ${f}`);
    process.exit(1);
  }
  console.log('closing-check: ok');
}

main().catch((e) => { console.error(String(e).split('\n')[0]); process.exit(1); });
