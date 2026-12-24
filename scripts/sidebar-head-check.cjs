// Headless verification and 2x visual captures for app/sidebar-head (direction C, marker C2, personal order,
// project close with Undo and running sandboxes, and docked Scratch + New session chooser).
// Flags: --chromium | --webkit, --pictures <dir>
// Runs with NODE_PATH pointing to Playwright; never uses wall-clock sleeps.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { chromium, webkit } = require('playwright');
const { serve, open, workspaceReady } = require('./motion-pages.cjs');
const { baseRecords, sampleSandbox, fixtureHostInit } = require('./remote-r6-check.cjs');
const { ENV_DEVBOX } = require('./remote-r3-check.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { pageService } = require('./page-service.cjs');

const root = path.resolve(__dirname, '..');
const NOW = Date.UTC(2026, 11, 17, 10, 48, 0);

function picDir() {
  const idx = process.argv.indexOf('--pictures');
  if (idx < 0) return null;
  const next = process.argv[idx + 1];
  return next && !next.startsWith('--') ? path.resolve(root, next) : path.join(root, 'output/sidebar-head');
}

function engines() {
  if (process.argv.includes('--chromium')) return [chromium];
  if (process.argv.includes('--webkit')) return [webkit];
  return [chromium, webkit];
}

const COUNTDOWN_DRIVER = `(() => {
  const realSet = window.setTimeout, realClear = window.clearTimeout;
  const timers = new Map();
  window.setTimeout = function(fn, ms, ...args) {
    let id;
    const wrapped = (...a) => { timers.delete(id); return typeof fn === 'function' ? fn(...a) : undefined; };
    id = realSet.call(window, wrapped, ms, ...args);
    if (typeof fn === 'function' && ms >= 9000) timers.set(id, () => { realClear.call(window, id); timers.delete(id); fn(...args); });
    return id;
  };
  window.clearTimeout = function(id) {
    timers.delete(id);
    return realClear.call(window, id);
  };
  window.__expireCountdowns = () => {
    const due = [...timers.values()];
    for (const run of due) run();
    return due.length;
  };
})();`;

function makeUuid(n) {
  const hex = n.toString(16).padStart(12, '0');
  return `019a8b6c-7d10-7000-8000-${hex}`;
}

function makeAgents() {
  return [
    {
      id: 'claude', name: 'Claude Code', program: 'claude', installed: true, supported: true, command_fails: null,
      signed_in: true, version: '2.1.0', identity: 'test@example.com',
      choices: { models: [{ id: 'sonnet', name: 'Sonnet 4.6', default: true }], efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
    },
    {
      id: 'codex', name: 'Codex', program: 'codex', installed: true, supported: true, command_fails: null,
      signed_in: true, version: '1.4.0', identity: 'test@example.com',
      choices: { models: [{ id: 'gpt-5', name: 'GPT-5', default: true }], efforts: ['low', 'medium', 'high'], default_effort: 'medium' },
    },
  ];
}

function makeUsage() {
  return [
    { agent: 'claude', plan: 'Week', used: 62, limit: null, unit: 'percent', resets: NOW + 3 * 86400e3 },
    { agent: 'codex', plan: 'Week', used: 34, limit: null, unit: 'percent', resets: NOW + 4 * 86400e3 },
  ];
}

function buildScene({ projectSpecs, currentName, scratchSessions = [], extraPrefs = [] }) {
  const projects = [];
  const terminals = [];
  const sessions = [];
  const thoughts = [];
  const questions = [];
  const layouts = [];
  const runs = {};
  const screens = {};
  const idByName = {};
  let seq = 100;

  for (const spec of projectSpecs) {
    const pid = spec.id || makeUuid(++seq);
    idByName[spec.name] = pid;
    projects.push({
      id: pid, rev: 1, name: spec.name, folder: spec.folder || `/Users/example/work/${spec.name.toLowerCase().replace(/\s+/g, '-')}`,
      kind: 'folder', color: '#7aa2f7', git: spec.git ?? true, isolate: 'busy', open: true, available: true,
    });
    const tabIds = [];
    for (const s of spec.sessions || []) {
      const tid = s.tid || makeUuid(++seq);
      const sid = s.sid || makeUuid(++seq);
      const thid = s.thid || makeUuid(++seq);
      tabIds.push(tid);
      const isShell = s.kind === 'shell';
      terminals.push({
        id: tid, rev: 1, project_id: pid, title: s.title, kind: isShell ? 'shell' : 'agent',
        agent: isShell ? null : (s.agent || 'claude'), state: s.termState || 'running', cols: 100, rows: 30, exit: null,
      });
      screens[tid] = `${spec.name}: ${s.title}\r\n`;
      if (s.runs) runs[tid] = s.runs;
      if (!isShell) {
        sessions.push({
          id: sid, rev: 1, project_id: pid, thought_id: thid, terminal_id: tid,
          agent: s.agent || 'claude', name: s.title, state: s.state || 'working',
          adopted: false, activity: [], created: NOW - (s.agoMs || 360000), updated: NOW - (s.agoMs || 60000),
        });
        thoughts.push({
          id: thid, rev: 1, text: s.title, strokes: [], source: 'typed', mode: 'ask',
          phase: s.state === 'ready' ? 'done' : 'working', status: s.state === 'ready' ? 'done' : 'working',
          reason: null, live: true, project_id: pid, session_id: sid, brief: s.title, route: null,
          placed: 'picked', agent: s.agent || 'claude', model: null, workdir: null, hold_until: null,
          read: false, created: NOW - (s.agoMs || 360000), updated: NOW - (s.agoMs || 60000),
        });
        if (s.asks) {
          questions.push({
            id: makeUuid(++seq), rev: 1, session_id: sid, terminal_id: tid, project_id: pid,
            state: 'open', text: s.asks, kind: 'permission', created: NOW - 120000, updated: NOW - 120000,
          });
        }
      }
    }
    if (tabIds.length) {
      layouts.push({
        id: pid, rev: 1,
        tree: { tree: { kind: 'pane', id: 'p1', tabs: tabIds, active: tabIds[0] }, selected: 'p1', focus: false, background: [], sizes: {}, windows: {} },
      });
    }
  }

  const scratchId = makeUuid(++seq);
  projects.push({
    id: scratchId, rev: 1, name: 'Scratch', folder: '', kind: 'scratch', color: '#9aa5b1',
    git: false, isolate: 'never', open: true, available: true,
  });
  const scratchTabs = [];
  for (const s of scratchSessions) {
    const tid = s.tid || makeUuid(++seq);
    const sid = s.sid || makeUuid(++seq);
    const thid = s.thid || makeUuid(++seq);
    scratchTabs.push(tid);
    const isShell = s.kind === 'shell';
    terminals.push({
      id: tid, rev: 1, project_id: scratchId, title: s.title, kind: isShell ? 'shell' : 'agent',
      agent: isShell ? null : (s.agent || 'codex'), state: 'running', cols: 100, rows: 30, exit: null,
    });
    screens[tid] = `Scratch: ${s.title}\r\n`;
    if (s.runs) runs[tid] = s.runs;
    if (!isShell) {
      sessions.push({
        id: sid, rev: 1, project_id: scratchId, thought_id: thid, terminal_id: tid,
        agent: s.agent || 'codex', name: s.title, state: 'working', adopted: false, activity: [],
        created: NOW - (s.agoMs || 120000), updated: NOW - (s.agoMs || 38000),
      });
      thoughts.push({
        id: thid, rev: 1, text: s.title, strokes: [], source: 'typed', mode: 'ask', phase: 'working',
        status: 'working', reason: null, live: true, project_id: scratchId, session_id: sid, brief: s.title,
        route: null, placed: 'picked', agent: s.agent || 'codex', model: null, workdir: null, hold_until: null,
        read: false, created: NOW - (s.agoMs || 120000), updated: NOW - (s.agoMs || 38000),
      });
    }
  }
  if (scratchTabs.length) {
    layouts.push({
      id: scratchId, rev: 1,
      tree: { tree: { kind: 'pane', id: 'p1', tabs: scratchTabs, active: scratchTabs[0] }, selected: 'p1', focus: false, background: [], sizes: {}, windows: {} },
    });
  }

  return {
    records: {
      projects, terminals, sessions, thoughts, questions, layouts, runs, screens,
      cards: [], previews: [], agents: makeAgents(), usage: makeUsage(),
      prefs: [
        { id: 'theme', value: 'graphite', rev: 1 },
        { id: 'motion_ambient', value: 'still', rev: 1 },
        { id: 'session_rows', value: 'two_lines', rev: 1 },
        { id: 'setup_hidden', value: true, rev: 1 },
        ...extraPrefs,
      ],
      startup: currentName ? idByName[currentName] : projects[0]?.id ?? null,
    },
    idByName,
    scratchId,
  };
}

async function raf(page) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function sidebarNames(page) {
  return page.locator('.tree > section.ws > .row.w .name .lbl').allTextContents();
}

async function captureSidebar(page, dir, name, { fullBar = false } = {}) {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.evaluate(() => document.fonts.ready);
  await raf(page);
  if (fullBar) {
    const side = await page.locator('.side').boundingBox();
    const bar = await page.locator('.main > .bar').boundingBox();
    await page.screenshot({
      path: path.join(dir, name),
      clip: { x: 0, y: 0, width: Math.ceil(bar.x + bar.width), height: Math.ceil(Math.max(side.height, 420)) },
      animations: 'disabled',
    });
    return;
  }
  const side = await page.locator('.side').boundingBox();
  await page.screenshot({
    path: path.join(dir, name),
    clip: { x: Math.floor(side.x), y: Math.floor(side.y), width: Math.ceil(side.width), height: Math.ceil(side.height) },
    animations: 'disabled',
  });
}

async function assertCellMark(page, expectedProjectName, label) {
  const info = await page.evaluate(() => {
    const marks = [...document.querySelectorAll('.side .cellmark')];
    return marks.map((el) => {
      const row = el.closest('.row.w');
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(row);
      return {
        name: row?.querySelector('.name .lbl')?.textContent ?? '',
        on: !!row?.classList.contains('on'),
        x: r.x, y: r.y, width: r.width, height: r.height,
        bg: cs.backgroundColor, shadow: cs.boxShadow, borderLeft: cs.borderLeftWidth,
      };
    });
  });
  assert.equal(info.length, 1, `${label}: exactly one CellMark expected, got ${JSON.stringify(info)}`);
  const m = info[0];
  assert.equal(m.name, expectedProjectName, `${label}: CellMark on current project`);
  assert.equal(m.on, true, `${label}: CellMark row has .on`);
  assert.equal(m.width, 12, `${label}: CellMark width 12`);
  assert.equal(m.height, 12, `${label}: CellMark height 12`);
  assert.ok(Math.abs(m.x - Math.round(m.x)) < 0.01, `${label}: CellMark x on whole pixel (${m.x})`);
  assert.ok(Math.abs(m.y - Math.round(m.y)) < 0.01, `${label}: CellMark y on whole pixel (${m.y})`);
  assert.equal(m.bg, 'rgba(0, 0, 0, 0)', `${label}: no lit background on current row`);
  assert.equal(m.shadow, 'none', `${label}: no shadow/strip on current row`);
  assert.equal(m.borderLeft, '0px', `${label}: no accent rail on current row`);
}

async function runSuite(engine, url, pictures) {
  let checks = 0;
  const pass = () => { checks++; };
  const browser = await engine.launch({ headless: true });
  const dpr = pictures ? 2 : 1;

  try {
    // ── 1. Head direction C, add key, single project with 3 sessions, Scratch absent when empty ──
    {
      const { records } = buildScene({
        projectSpecs: [
          {
            name: 'Poolside',
            sessions: [
              { title: 'Lane reservations', agent: 'claude', agoMs: 360000 },
              { title: 'Export weekly totals', agent: 'codex', agoMs: 240000 },
              { title: 'Fix duplicate lanes', agent: 'codex', agoMs: 42000 },
            ],
          },
        ],
        currentName: 'Poolside',
      });
      const page = await open(browser, {
        label: 'workspace', records, url, viewport: { width: 1180, height: 760 }, dpr, fixed: NOW,
        init: 'localStorage.setItem("align52.sideWidth", "352");',
      });
      try {
        await workspaceReady(page);
        await raf(page);
        assert.equal(await page.locator('.tree .machine-line, .place-key').count(), 0, 'single-folder projects keep the two-level tree and plain head');
        // No Projects heading row, no .new-project button, Scratch absent when empty.
        assert.equal(await page.locator('.sec, .sec-name, .new-project').count(), 0, 'no Projects heading or bottom New project button');
        assert.equal(await page.locator('.ws.scratch').count(), 0, 'Scratch absent when empty');
        pass();

        // Projects start directly under .side-top.
        const geom = await page.evaluate(() => {
          const top = document.querySelector('.side-top').getBoundingClientRect();
          const first = document.querySelector('.tree > .ws').getBoundingClientRect();
          const add = document.querySelector('.side-top .side-add');
          const toggle = document.querySelector('.side-top .ib:not(.side-add)');
          return {
            topBottom: top.bottom, firstTop: first.top,
            addRect: add.getBoundingClientRect().toJSON(),
            toggleRect: toggle.getBoundingClientRect().toJSON(),
            addOpacity: Number(getComputedStyle(add).opacity),
            addPointer: getComputedStyle(add).pointerEvents,
          };
        });
        assert.ok(Math.abs(geom.firstTop - geom.topBottom) <= 1, `projects start at top (${geom.firstTop} vs ${geom.topBottom})`);
        assert.ok(geom.addRect.right <= geom.toggleRect.left, 'add key sits left of sidebar toggle');
        assert.ok(Math.abs((geom.addRect.top + geom.addRect.height / 2) - (geom.toggleRect.top + geom.toggleRect.height / 2)) < 1, 'add key aligned vertically with toggle');
        assert.equal(geom.addOpacity, 0, 'add key hidden at rest');
        assert.equal(geom.addPointer, 'none', 'add key not clickable when hidden');
        pass();

        // C2 marker on 1 project, whole pixels, no lit row.
        await assertCellMark(page, 'Poolside', '1 project');
        pass();

        await captureSidebar(page, pictures, '01-one-project-three-sessions.png');

        // Hover sidebar reveals add key; clicking opens the + menu (not the folder picker directly);
        // "Open a folder…" calls host folder picker, and ⌘O still calls the folder picker directly.
        await page.locator('.side').hover();
        await raf(page);
        const hovered = await page.locator('.side-top .side-add').evaluate((el) => ({
          opacity: Number(getComputedStyle(el).opacity),
          pe: getComputedStyle(el).pointerEvents,
        }));
        assert.equal(hovered.opacity, 1, 'add key visible on sidebar hover');
        assert.equal(hovered.pe, 'auto', 'add key interactive on sidebar hover');
        await captureSidebar(page, pictures, '01b-head-hover-add.png');
        await page.locator('.side-top .side-add').click();
        const addMenu = page.locator('.side-add-menu:popover-open');
        await addMenu.waitFor();
        assert.equal(await page.evaluate(() => __fake.picked.length), 0, 'clicking + opens menu rather than folder picker directly');
        assert.deepEqual(
          await addMenu.locator('[role=menuitem] > span:first-child').allTextContents(),
          ['Open a folder…', 'Scratch session'],
          '+ menu with 0 recents shows Open a folder… and Scratch session',
        );
        await addMenu.locator('[role=menuitem]', { hasText: 'Open a folder' }).click();
        await addMenu.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => __fake.picked.length), 1, 'Open a folder… in + menu triggers host folder picker');
        await page.keyboard.press('Meta+o');
        await raf(page);
        assert.equal(await page.evaluate(() => __fake.picked.length), 2, '⌘O keeps opening host folder picker directly');
        assert.equal(await page.locator('.side-add-menu:popover-open').count(), 0, '⌘O does not open the + menu');
        pass();

        // Move mouse away and verify add key hides again, then reveal via keyboard focus (:focus-visible).
        await page.mouse.move(900, 400);
        await page.locator('.side-top .ib:not(.side-add)').focus();
        await raf(page);
        assert.equal(await page.locator('.side-top .side-add').evaluate((el) => Number(getComputedStyle(el).opacity)), 0, 'add key hides when pointer leaves sidebar');
        const prevControl = engine.name() === 'webkit' && process.platform === 'darwin' ? 'Alt+Shift+Tab' : 'Shift+Tab';
        await page.keyboard.press(prevControl);
        await raf(page);
        assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('side-add')), true, `keyboard ${prevControl} reaches add key`);
        const keyFocusOpacity = await page.locator('.side-top .side-add').evaluate((el) => Number(getComputedStyle(el).opacity));
        assert.equal(keyFocusOpacity, 1, 'add key visible on keyboard focus');
        pass();
        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }
    }

    // ── 2. 12 projects and 20 projects with C2 marker, whole pixels, no wrap, hover stability ──
    {
      const twelveSpecs = [
        { name: 'tapped', sessions: [{ title: 'Tab order', agent: 'codex', asks: 'Allow run?', agoMs: 360000 }, { title: 'Sidebar layout', agent: 'claude', agoMs: 180000 }] },
        { name: 'Atlas', sessions: [{ title: 'Schema', agent: 'claude' }] },
        { name: 'Chorus', sessions: [{ title: 'Record a new take', agent: 'claude', agoMs: 120000 }] },
        { name: 'Daybook', sessions: [{ title: 'Notes', agent: 'codex' }] },
        { name: 'Field guide', sessions: [{ title: 'Check map', agent: 'codex', asks: 'Approve edit?' }] },
        { name: 'Signal desk', sessions: [{ title: 'Alerts', agent: 'claude' }] },
        { name: 'Kite', sessions: [{ title: 'Build', agent: 'codex' }] },
        { name: 'Poolside', sessions: [{ title: 'Lane reservations', agent: 'claude', agoMs: 360000 }, { title: 'Export weekly totals', agent: 'codex', agoMs: 240000 }] },
        { name: 'Northwind', sessions: [{ title: 'Orders', agent: 'claude' }] },
        { name: 'Rehearsal', sessions: [{ title: 'Cue sheet', agent: 'codex', state: 'ready', agoMs: 900000 }] },
        { name: 'Scout', sessions: [{ title: 'Crawler', agent: 'claude' }] },
        { name: 'Verse', sessions: [{ title: 'Metering', agent: 'codex' }] },
      ];
      const { records, idByName } = buildScene({ projectSpecs: twelveSpecs, currentName: 'Poolside' });
      const customOrder = twelveSpecs.map((p) => idByName[p.name]);
      const foldNames = ['Atlas', 'Daybook', 'Field guide', 'Signal desk', 'Kite', 'Northwind', 'Scout', 'Verse'];
      const page = await open(browser, {
        label: 'workspace', records, url, viewport: { width: 1180, height: 900 }, dpr, fixed: NOW,
        init: `localStorage.setItem("align52.sideWidth","352");localStorage.setItem("align52.projectOrder",${JSON.stringify(JSON.stringify(customOrder))});`,
      });
      try {
        await workspaceReady(page);
        await page.evaluate((ids) => { for (const id of ids) __ws.ui.folded.add(id); __motion.redraw(); }, foldNames.map((n) => idByName[n]));
        await raf(page);
        assert.deepEqual(await sidebarNames(page), twelveSpecs.map((p) => p.name), '12 projects rendered in personal order');
        await assertCellMark(page, 'Poolside', '12 projects');
        // No row wraps and hovering Poolside keeps name x, row height, and fold x steady.
        const beforeHover = await page.evaluate((pid) => {
          const row = document.querySelector(`section.ws[data-workspace="${pid}"] > .row.w`);
          return {
            rowH: row.getBoundingClientRect().height,
            nameX: row.querySelector('.name .lbl').getBoundingClientRect().x,
            foldX: row.querySelector('.fold').getBoundingClientRect().x,
            allHeightOk: [...document.querySelectorAll('.tree > section.ws > .row.w')].every((r) => Math.abs(r.getBoundingClientRect().height - 36) < 0.5),
          };
        }, idByName.Poolside);
        assert.ok(beforeHover.allHeightOk, 'all 12 project rows are single-line 36px');
        await captureSidebar(page, pictures, '02-twelve-projects.png');

        await page.locator(`section.ws[data-workspace="${idByName.Poolside}"] > .row.w`).hover();
        await raf(page);
        const onHover = await page.evaluate((pid) => {
          const row = document.querySelector(`section.ws[data-workspace="${pid}"] > .row.w`);
          return {
            rowH: row.getBoundingClientRect().height,
            nameX: row.querySelector('.name .lbl').getBoundingClientRect().x,
            foldX: row.querySelector('.fold').getBoundingClientRect().x,
          };
        }, idByName.Poolside);
        assert.equal(onHover.rowH, beforeHover.rowH, 'row height does not shift on hover');
        assert.equal(onHover.nameX, beforeHover.nameX, 'project name does not shift on hover');
        assert.ok(Math.abs(onHover.foldX - beforeHover.foldX) < 0.5, 'fold chevron does not shift on hover');
        pass();
        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }

      // 20 projects
      const extraEight = ['Library', 'Pitch', 'Ledger', 'Workshop', 'Frame', 'Meter', 'Transit', 'Harbour'].map((name) => ({
        name, sessions: [{ title: 'Check', agent: 'claude' }],
      }));
      const twentySpecs = [...twelveSpecs.slice(0, 3), extraEight[0], extraEight[1], extraEight[2], ...twelveSpecs.slice(3, 7), extraEight[3], extraEight[4], ...twelveSpecs.slice(7), ...extraEight.slice(5)];
      const twenty = buildScene({ projectSpecs: twentySpecs, currentName: 'Poolside' });
      const twentyOrder = twentySpecs.map((p) => twenty.idByName[p.name]);
      const foldTwenty = twentySpecs.filter((p) => !['tapped', 'Poolside', 'Rehearsal'].includes(p.name)).map((p) => twenty.idByName[p.name]);
      const page20 = await open(browser, {
        label: 'workspace', records: twenty.records, url, viewport: { width: 1180, height: 900 }, dpr, fixed: NOW,
        init: `localStorage.setItem("align52.sideWidth","352");localStorage.setItem("align52.projectOrder",${JSON.stringify(JSON.stringify(twentyOrder))});`,
      });
      try {
        await workspaceReady(page20);
        await page20.evaluate((ids) => { for (const id of ids) __ws.ui.folded.add(id); __motion.redraw(); }, foldTwenty);
        await raf(page20);
        assert.equal((await sidebarNames(page20)).length, 20, '20 projects rendered');
        await assertCellMark(page20, 'Poolside', '20 projects');
        await captureSidebar(page20, pictures, '03-twenty-projects.png');
        pass();
        assert.deepEqual(page20.errors, []);
      } finally {
        await page20.context().close();
      }
    }

    // ── 3. Drag reorder (all 6 states, both directions, Escape, outside cancel, reload, detached window, new project last, keyboard ⌥↑/⌥↓) ──
    {
      const dragSpecs = [
        { name: 'Atlas', sessions: [{ title: 'One', agent: 'claude' }] },
        { name: 'Chorus', sessions: [{ title: 'Two', agent: 'claude' }] },
        { name: 'Kite', sessions: [{ title: 'Three', agent: 'codex' }] },
        { name: 'Poolside', sessions: [{ title: 'Lane reservations', agent: 'claude', agoMs: 360000 }, { title: 'Export weekly totals', agent: 'codex', agoMs: 240000 }] },
        { name: 'Verse', sessions: [{ title: 'S1', agent: 'claude' }, { title: 'S2', agent: 'codex' }, { title: 'S3', agent: 'claude' }] },
      ];
      const { records, idByName } = buildScene({ projectSpecs: dragSpecs, currentName: 'Poolside' });
      const context = await browser.newContext({ viewport: { width: 1180, height: 420 }, deviceScaleFactor: dpr });
      const page = await open(browser, {
        label: 'workspace', records, url, inContext: context, dpr, fixed: NOW,
        init: 'if(window===top && !localStorage.getItem("align52.sideWidth")) localStorage.setItem("align52.sideWidth","352");',
      });
      try {
        await workspaceReady(page);
        // Fold everything except Poolside (matching sidebar-head.html section 04).
        await page.evaluate((ids) => { for (const id of ids) __ws.ui.folded.add(id); __motion.redraw(); }, [idByName.Atlas, idByName.Chorus, idByName.Kite, idByName.Verse]);
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Atlas', 'Chorus', 'Kite', 'Poolside', 'Verse'], 'initial alphabetical order');
        await captureSidebar(page, pictures, '04a-drag-rest.png');

        const poolsideName = page.locator(`section.ws[data-workspace="${idByName.Poolside}"] > .row.w > .name`);
        const poolsideBox = await poolsideName.boundingBox();
        const cx = poolsideBox.x + 80;
        const cy = poolsideBox.y + poolsideBox.height / 2;

        // State 02: hover over Poolside -> open hand cursor + actions shown.
        await page.mouse.move(cx, cy);
        await raf(page);
        assert.equal(await poolsideName.evaluate((el) => getComputedStyle(el).cursor), 'grab', 'draggable project row has grab cursor');
        await captureSidebar(page, pictures, '04b-drag-hover.png');
        pass();

        // Below 6px threshold: no drag lift.
        await page.mouse.down();
        await page.mouse.move(cx, cy - 4);
        await raf(page);
        assert.equal(await page.locator('.project-ghost').count(), 0, 'below 6px does not lift');
        assert.equal(await page.locator('[data-project-gap]').count(), 0, 'below 6px opens no gap');

        // State 03: Lifted after >= 6px movement -> ghost with name + session count, expanded Poolside folds into gap at origin without .lands.
        await page.mouse.move(cx, cy - 8);
        await raf(page);
        assert.equal(await page.locator('.project-ghost').count(), 1, 'ghost appears on lift');
        assert.equal(await page.locator('.project-ghost b').textContent(), 'Poolside');
        assert.equal(await page.locator('.project-ghost span').textContent(), '2 sessions');
        assert.equal(await page.locator(`section.ws[data-workspace="${idByName.Poolside}"]`).count(), 0, 'carried expanded project folds out of list');
        assert.equal(await page.locator('[data-project-gap]').count(), 1, 'gap opens at origin');
        assert.equal(await page.locator('[data-project-gap].lands').count(), 0, 'origin gap has no insertion bar yet');
        await captureSidebar(page, pictures, '04c-drag-lifted.png');
        pass();

        // State 04: Drag UP to after Atlas -> gap moves to slot 1 with .lands insertion bar.
        const chorusBox = await page.locator(`section.ws[data-workspace="${idByName.Chorus}"] > .row.w`).boundingBox();
        await page.mouse.move(cx, chorusBox.y + 4);
        await raf(page);
        const gapState = await page.evaluate(() => {
          const kids = [...document.querySelectorAll('.tree > .ws')];
          const idx = kids.findIndex((el) => el.hasAttribute('data-project-gap'));
          const gap = kids[idx];
          return { idx, lands: gap?.classList.contains('lands'), barH: gap ? getComputedStyle(gap.querySelector('.gapbox'), '::before').height : '' };
        });
        assert.equal(gapState.idx, 1, 'gap moved to slot 1 (after Atlas)');
        assert.equal(gapState.lands, true, 'moved gap carries .lands');
        assert.equal(gapState.barH, '2px', 'landing mark is 2px accent bar');
        await captureSidebar(page, pictures, '04d-drag-moving-gap.png');
        pass();

        // State 05: Drop -> Poolside moves to 2nd and re-opens with both sessions!
        await page.mouse.up();
        await raf(page);
        assert.equal(await page.locator('.project-ghost').count(), 0, 'ghost removed on drop');
        assert.deepEqual(await sidebarNames(page), ['Atlas', 'Poolside', 'Chorus', 'Kite', 'Verse'], 'Poolside dropped in 2nd place');
        assert.equal(await page.locator(`section.ws[data-workspace="${idByName.Poolside}"] .srow`).count(), 2, 'Poolside sessions expanded again after drop');
        await captureSidebar(page, pictures, '04e-drag-dropped.png');
        pass();

        // State 06: Drag a folded project (Verse) UP and check it stays folded while carried and after drop; then drag DOWN!
        const verseBox = await page.locator(`section.ws[data-workspace="${idByName.Verse}"] > .row.w > .name`).boundingBox();
        await page.mouse.move(verseBox.x + 60, verseBox.y + 18);
        await page.mouse.down();
        await page.mouse.move(verseBox.x + 60, verseBox.y + 10);
        await raf(page);
        const chorusNow = await page.locator(`section.ws[data-workspace="${idByName.Chorus}"] > .row.w`).boundingBox();
        await page.mouse.move(verseBox.x + 60, chorusNow.y + 4);
        await raf(page);
        assert.equal(await page.locator('.project-ghost b').textContent(), 'Verse');
        assert.equal(await page.locator('.project-ghost span').textContent(), '3 sessions');
        await captureSidebar(page, pictures, '04f-drag-folded.png');
        await page.mouse.up();
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Atlas', 'Poolside', 'Verse', 'Chorus', 'Kite'], 'folded Verse moved up');
        assert.equal(await page.locator(`section.ws[data-workspace="${idByName.Verse}"] .fold`).getAttribute('aria-expanded'), 'false', 'Verse stayed folded after drop');
        pass();

        // Drag DOWN: move Atlas from 1st to after Chorus (slot 3).
        const atlasBox = await page.locator(`section.ws[data-workspace="${idByName.Atlas}"] > .row.w > .name`).boundingBox();
        const kiteBox = await page.locator(`section.ws[data-workspace="${idByName.Kite}"] > .row.w`).boundingBox();
        await page.mouse.move(atlasBox.x + 60, atlasBox.y + 18);
        await page.mouse.down();
        await page.mouse.move(atlasBox.x + 60, atlasBox.y + 28);
        await raf(page);
        await page.mouse.move(atlasBox.x + 60, kiteBox.y + 28);
        await raf(page);
        await page.mouse.up();
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Poolside', 'Verse', 'Chorus', 'Kite', 'Atlas'], 'drag down moved Atlas to end');
        pass();

        // Escape cancels drag.
        const poolNow = await page.locator(`section.ws[data-workspace="${idByName.Poolside}"] > .row.w > .name`).boundingBox();
        await page.mouse.move(poolNow.x + 60, poolNow.y + 18);
        await page.mouse.down();
        await page.mouse.move(poolNow.x + 60, poolNow.y + 120);
        await raf(page);
        assert.equal(await page.locator('.project-ghost').count(), 1);
        await page.keyboard.press('Escape');
        await raf(page);
        assert.equal(await page.locator('.project-ghost').count(), 0, 'Escape ended drag');
        assert.deepEqual(await sidebarNames(page), ['Poolside', 'Verse', 'Chorus', 'Kite', 'Atlas'], 'Escape left order unchanged');
        await page.mouse.up();
        pass();

        // Release outside sidebar cancels drag.
        const verseNow = await page.locator(`section.ws[data-workspace="${idByName.Verse}"] > .row.w > .name`).boundingBox();
        await page.mouse.move(verseNow.x + 60, verseNow.y + 18);
        await page.mouse.down();
        await page.mouse.move(verseNow.x + 60, verseNow.y - 10);
        await raf(page);
        await page.mouse.move(700, 120);
        await raf(page);
        await page.mouse.up();
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Poolside', 'Verse', 'Chorus', 'Kite', 'Atlas'], 'releasing outside sidebar left order unchanged');
        pass();

        // Keyboard reorder ⌥↑ and ⌥↓ with focus preserved.
        const chorusBtn = page.locator(`section.ws[data-workspace="${idByName.Chorus}"] > .row.w > .name`);
        await chorusBtn.focus();
        await page.keyboard.press('Alt+ArrowUp');
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Poolside', 'Chorus', 'Verse', 'Kite', 'Atlas'], '⌥↑ moved Chorus up');
        assert.equal(await page.evaluate(() => document.activeElement?.closest('section.ws')?.dataset.workspace), idByName.Chorus, 'focus stayed on Chorus after ⌥↑');
        await page.keyboard.press('Alt+ArrowDown');
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Poolside', 'Verse', 'Chorus', 'Kite', 'Atlas'], '⌥↓ moved Chorus down');
        assert.equal(await page.evaluate(() => document.activeElement?.closest('section.ws')?.dataset.workspace), idByName.Chorus, 'focus stayed on Chorus after ⌥↓');
        pass();

        // Newly opened project goes to the end even if alphabetically first!
        await page.evaluate((id) => {
          __fake.push({
            t: 'change', rev: 500,
            sets: [{
              c: 'projects',
              put: [{ id, rev: 500, name: 'aardvark', folder: '/Users/example/work/aardvark', kind: 'folder', color: '#7aa2f7', git: true, isolate: 'busy', open: true, available: true }],
            }],
          });
        }, makeUuid(9901));
        await page.waitForFunction(() => [...document.querySelectorAll('.tree > section.ws > .row.w .name .lbl')].some((e) => e.textContent === 'aardvark'));
        assert.deepEqual(await sidebarNames(page), ['Poolside', 'Verse', 'Chorus', 'Kite', 'Atlas', 'aardvark'], 'newly opened project appended at end');
        pass();

        // Survives reload AND visible in a second/detached window sharing localStorage (with live storage sync).
        await page.reload();
        await workspaceReady(page);
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Poolside', 'Verse', 'Chorus', 'Kite', 'Atlas'], 'personal order survived reload');
        pass();

        const secondWindow = await open(browser, { label: 'workspace', records, url, inContext: context, dpr, fixed: NOW });
        await workspaceReady(secondWindow);
        await raf(secondWindow);
        assert.deepEqual(await sidebarNames(secondWindow), ['Poolside', 'Verse', 'Chorus', 'Kite', 'Atlas'], 'second window sees saved order');
        // Reorder in first window -> second window updates live via storage event!
        await page.locator(`section.ws[data-workspace="${idByName.Verse}"] > .row.w > .name`).focus();
        await page.keyboard.press('Alt+ArrowUp');
        await secondWindow.waitForFunction(() => document.querySelector('.tree > section.ws > .row.w .name .lbl')?.textContent === 'Verse');
        assert.deepEqual(await sidebarNames(secondWindow), ['Verse', 'Poolside', 'Chorus', 'Kite', 'Atlas'], 'second window follows live order change');
        // Detached project window (?project=<id>) shares the same origin localStorage and reads the same saved order!
        const detached = await open(browser, { label: 'workspace', query: `?project=${idByName.Poolside}`, records, url, inContext: context, dpr, fixed: NOW });
        await workspaceReady(detached);
        assert.deepEqual(
          await detached.evaluate(() => JSON.parse(localStorage.getItem('align52.projectOrder') || '[]').map((id) => __ws.records.projects.get(id)?.name).filter(Boolean)),
          ['Verse', 'Poolside', 'Chorus', 'Kite', 'Atlas'],
          'detached project window shares the exact saved personal order',
        );
        pass();

        assert.deepEqual(page.errors, []);
        assert.deepEqual(secondWindow.errors, []);
        assert.deepEqual(detached.errors, []);
      } finally {
        await context.close();
      }
    }

    // ── 4. Linked environment groups keep their saved personal order ──
    {
      const linkedRecs = buildScene({
        projectSpecs: [
          { name: 'Atlas', folder: '/work/atlas', sessions: [] },
          { name: 'Chorus', folder: '/work/chorus', sessions: [] },
          { name: 'Poolside', folder: '/work/poolside', sessions: [] },
        ],
        currentName: 'Atlas',
      });
      const chorusId = linkedRecs.idByName.Chorus;
      const envInit = `(() => {
        window.__remoteHost = (name) => {
          if (name === 'host.environments_list') return {
            environments: [{ id: ${JSON.stringify(ENV_DEVBOX)}, name: 'Studio', hops: [{ kind: 'ssh', host: 'studio' }], state: 'online', offline: false, generation: 1 }],
          };
          if (name === 'host.environment_projects') return {
            v: 1,
            projects: [{ project: 'grp-chorus', members: [{ target: '00000000-0000-0000-0000-000000000000', project_id: ${JSON.stringify(chorusId)}, checkout: '/work/chorus' }] }],
          };
          if (name === 'host.sandbox_list') return { sandboxes: [] };
          if (name === 'host.sandbox_runtime') return { runtime: null };
          return {};
        };
      })();`;
      const page = await open(browser, {
        label: 'workspace', records: linkedRecs.records, url, viewport: { width: 1180, height: 760 }, dpr: 1, fixed: NOW, init: envInit,
      });
      try {
        await workspaceReady(page);
        await page.waitForFunction(() => __ws.envStore.hasRemoteEnvironments());
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Atlas', 'Chorus', 'Poolside']);
        // Move linked group Chorus up to first via keyboard ⌥↑, verify order key is grp-chorus and survives reload!
        await page.locator('section.ws[data-order-key="grp-chorus"] > .row.w > .name').focus();
        await page.keyboard.press('Alt+ArrowUp');
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Chorus', 'Atlas', 'Poolside'], 'linked group moved up in personal order');
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('align52.projectOrder') || '[]'));
        assert.equal(saved[0], 'grp-chorus', 'linked group saved by group ID');
        pass();
        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }
    }

    // ── 5. Project close ×: busy terminals (count, Undo, expiry), idle shells, empty project ──
    {
      const closeSpecs = [
        { name: 'Atlas', sessions: [{ title: 'Idle shell', kind: 'shell' }] },
        {
          name: 'Poolside',
          sessions: [
            { title: 'Lane reservations', agent: 'claude', agoMs: 360000, runs: { state: 'running', what: ['Claude Code'], session: null } },
            { title: 'Export weekly totals', agent: 'codex', agoMs: 240000, runs: { state: 'running', what: ['Codex'], session: null } },
            { title: 'Fix duplicate lanes', agent: 'codex', agoMs: 42000, runs: { state: 'running', what: ['Codex'], session: null } },
          ],
        },
        { name: 'Daybook', sessions: [] },
        { name: 'Chorus', sessions: [{ title: 'Cue', agent: 'claude' }] },
      ];
      const { records, idByName } = buildScene({ projectSpecs: closeSpecs, currentName: 'Poolside' });
      const order = closeSpecs.map((p) => idByName[p.name]);
      const page = await open(browser, {
        label: 'workspace', records, url, viewport: { width: 1180, height: 420 }, dpr, fixed: NOW,
        init: `${COUNTDOWN_DRIVER}\nlocalStorage.setItem("align52.sideWidth","352");localStorage.setItem("align52.projectOrder",${JSON.stringify(JSON.stringify(order))});`,
      });
      try {
        await workspaceReady(page);
        await page.evaluate((ids) => { for (const id of ids) __ws.ui.folded.add(id); __motion.redraw(); }, [idByName.Atlas, idByName.Chorus]);
        await raf(page);

        // Equal gaps between the keys, with no phantom fold slot on empty projects.
        const poolRow = page.locator(`section.ws[data-workspace="${idByName.Poolside}"] > .row.w`);
        await poolRow.hover();
        await raf(page);
        const poolBoxes = await poolRow.evaluate((row) => {
          const rect = (sel) => row.querySelector(sel)?.getBoundingClientRect().toJSON() ?? null;
          return { pop: rect('.pop'), x: rect('.close-project'), fold: rect('.fold') };
        });
        assert.ok(poolBoxes.pop && poolBoxes.x && poolBoxes.fold, 'hovered project row shows pop, ×, and fold');
        assert.deepEqual([Math.round(poolBoxes.pop.width), Math.round(poolBoxes.pop.height)], [28, 28], 'pop key is 28×28');
        assert.deepEqual([Math.round(poolBoxes.x.width), Math.round(poolBoxes.x.height)], [28, 28], '× key is 28×28');
        assert.deepEqual([Math.round(poolBoxes.fold.width), Math.round(poolBoxes.fold.height)], [20, 28], 'fold key is 20×28');
        assert.equal(Math.round(poolBoxes.x.left - poolBoxes.pop.right), 4, '4 px gap between new-window and ×');
        assert.equal(Math.round(poolBoxes.fold.left - poolBoxes.x.right), 4, '4 px gap between × and fold chevron');

        for (const key of [poolBoxes.pop, poolBoxes.x])
          assert.equal(key.y + key.height / 2, poolBoxes.fold.y + poolBoxes.fold.height / 2);
        // Empty projects use the full row width.
        const daybookRow = page.locator(`section.ws[data-workspace="${idByName.Daybook}"] > .row.w`);
        assert.equal(await daybookRow.locator('.fold').count(), 0, 'empty project hides fold chevron');
        await daybookRow.hover();
        await raf(page);
        const daybookX = daybookRow.locator('.close-project');
        const daybookBox = await daybookX.boundingBox();
        assert.equal(daybookBox.x + daybookBox.width, poolBoxes.fold.right, 'no blank fold column');
        await daybookX.hover();
        await raf(page);
        assert.equal(await page.locator('.close-project.explain').count(), 0, 'no expanding close-project variant');
        assert.equal((await daybookX.textContent()).trim(), '', '× button carries no inline text');
        assert.equal(await daybookX.getAttribute('aria-label'), 'Close project', 'empty project × accessible name');
        const daybookHint = page.locator('.row-hint[data-open]');
        await daybookHint.waitFor();
        assert.equal((await daybookHint.textContent()).trim(), 'Close project', 'empty project × hover hint has no count');
        const daybookBoxHover = await daybookX.boundingBox();
        assert.ok(Math.abs(daybookBoxHover.x - daybookBox.x) <= 0.5 && Math.abs(daybookBoxHover.width - 28) <= 0.5, '× stays fixed size and place on hover');
        await daybookX.click();
        await daybookRow.waitFor({ state: 'detached' });
        assert.equal(await page.locator('.ending-row').count(), 0, 'empty project closes immediately without countdown');
        pass();

        // Poolside with 3 busy terminals: hover row -> window key + square × + fold; hover × -> × stays fixed 28×28,
        // new-window key stays visible at the exact same box, and the hover hint names "Close and end 3 terminals".
        await poolRow.hover();
        await raf(page);
        assert.equal(await poolRow.locator('.pop').count(), 1, 'row hover shows open-in-new-window key');
        const poolX = poolRow.locator('.close-project');
        const poolPop = poolRow.locator('.pop');
        const beforePop = await poolPop.boundingBox();
        const beforeX = await poolX.boundingBox();
        await captureSidebar(page, pictures, '05a-close-row-hover.png');

        await poolX.hover();
        await raf(page);
        assert.equal(await poolRow.locator('.pop').count(), 1, 'hovering × keeps new-window key visible');
        const afterPop = await poolPop.boundingBox();
        const afterX = await poolX.boundingBox();
        assert.ok(Math.abs(afterPop.x - beforePop.x) <= 0.5 && Math.abs(afterPop.width - beforePop.width) <= 0.5, 'new-window key never moves when hovering ×');
        assert.ok(Math.abs(afterX.x - beforeX.x) <= 0.5 && Math.abs(afterX.width - 28) <= 0.5 && Math.abs(afterX.height - 28) <= 0.5, '× stays 28×28 in place on hover');
        assert.equal((await poolX.textContent()).trim(), '', '× never expands with text inside the button');
        assert.equal(await poolX.getAttribute('aria-label'), 'Close and end 3 terminals', '× accessible name names 3 terminals');
        const poolHint = page.locator('.row-hint[data-open]');
        await poolHint.waitFor();
        assert.equal((await poolHint.textContent()).trim(), 'Close and end 3 terminals', '× hover hint names exact count of terminals');
        const hintBox = await poolHint.boundingBox();
        assert.ok(hintBox.y + hintBox.height <= afterX.y + 0.5 || hintBox.y >= afterX.y + afterX.height - 0.5, 'hover hint never covers × under the pointer');
        await captureSidebar(page, pictures, '05b-close-x-hover.png');
        pass();

        // Click × -> title bar countdown with count, sidebar row says "Ends 3 terminals", no dialog.
        await poolX.click();
        const barEnding = page.locator(`[data-ending="${idByName.Poolside}"]`);
        await barEnding.waitFor();
        assert.equal(await page.getByRole('dialog').count(), 0, 'no confirmation dialog');
        const barText = (await barEnding.innerText()).replace(/\s+/g, ' ').trim();
        assert.ok(barText.includes('Close Poolside'), `countdown names project: ${barText}`);
        assert.ok(barText.includes('in 10 s'), `countdown starts at 10 s: ${barText}`);
        assert.ok(barText.includes('3 terminals'), `countdown names terminal count: ${barText}`);
        assert.equal((await poolRow.locator('.ends').textContent()).trim(), 'Ends 3 terminals', 'sidebar row shows Ends 3 terminals');
        await captureSidebar(page, pictures, '05c-close-countdown.png', { fullBar: true });
        pass();

        // Undo restores everything without closing project or stopping terminals (and cancels timer!).
        await barEnding.getByRole('button', { name: 'Undo' }).click();
        await barEnding.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.__expireCountdowns()), 0, 'Undo cancelled the 10 s timer');
        assert.equal(await poolRow.count(), 1, 'Undo keeps project in sidebar');
        assert.equal(await page.evaluate((pid) => __ws.records.terminals.size > 0 && [...__ws.records.terminals.values()].filter((t) => t.project_id === pid && t.state === 'running').length, idByName.Poolside), 3, 'Undo keeps all 3 terminals running');
        pass();

        // Click × again and trigger the 10 s expiry timer -> project removed and terminals stopped with stop: true.
        await poolRow.hover();
        await poolRow.locator('.close-project').click();
        await barEnding.waitFor();
        assert.equal(await page.evaluate(() => window.__expireCountdowns()), 1, '10 s countdown timer fired');
        await poolRow.waitFor({ state: 'detached' });
        assert.ok(await page.evaluate((pid) => (__fake.closed || []).some((c) => c.id === pid && c.stop === true), idByName.Poolside), 'expiry sent project.close with stop: true');
        await page.waitForFunction((pid) => [...__ws.records.terminals.values()].filter((t) => t.project_id === pid && t.state === 'running').length === 0, idByName.Poolside);
        pass();

        // Idle shells only (Atlas): closes at once without countdown, stops idle shell.
        const atlasRow = page.locator(`section.ws[data-workspace="${idByName.Atlas}"] > .row.w`);
        await atlasRow.hover();
        await atlasRow.locator('.close-project').click();
        await atlasRow.waitFor({ state: 'detached' });
        assert.equal(await page.locator('.ending-row').count(), 0, 'idle-only project closes without countdown');
        assert.ok(await page.evaluate((pid) => (__fake.closed || []).some((c) => c.id === pid && c.stop === true), idByName.Atlas), 'idle-only project stops its shell');
        pass();

        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }
    }

    // ── 6. Running sandbox ends with its project (named in countdown, Undo keeps it running, expiry ends it & preserves unreviewed changes) ──
    {
      const recs = baseRecords();
      recs.prefs.push({ id: 'motion_ambient', value: 'still', rev: 2 });
      const sb = sampleSandbox({ state: 'running', files: 2, insertions: 4, deletions: 1 });
      const sandboxId = sb.id;
      const sandboxProject = sb.project_id;
      const sbEnv = {
        id: sandboxId, name: sb.name, hops: [{ kind: 'docker', container: sb.container, runtime: 'docker' }],
        state: 'online', offline: false, generation: 1, sandbox: true, sandbox_project_id: sandboxProject, sandbox_image: sb.image, sandbox_network: sb.network,
      };
      const page = await open(browser, {
        label: 'workspace', records: recs, url, viewport: { width: 1180, height: 760 }, dpr: 1, fixed: NOW,
        init: `${COUNTDOWN_DRIVER}\n${fixtureHostInit({ environments: [sbEnv], sandboxes: [sb] })}`,
      });
      try {
        await workspaceReady(page);
        await page.evaluate(() => __r6Host.emitSandboxes());
        const sbRow = page.locator(`section.ws[data-workspace="${sandboxProject}"] .sb-srow[data-sandbox="${sandboxId}"]`);
        await sbRow.waitFor();
        assert.equal(await sbRow.getAttribute('data-sandbox-state'), 'running', 'sandbox row is running before close');
        await raf(page);

        const projRow = page.locator(`section.ws[data-workspace="${sandboxProject}"] > .row.w`);
        await projRow.hover();
        const xBtn = projRow.locator('.close-project');
        await xBtn.hover();
        await raf(page);
        assert.equal((await xBtn.textContent()).trim(), '', 'sandbox project × stays an icon key');
        assert.equal(await xBtn.getAttribute('aria-label'), 'Close and end 1 terminal, 1 sandbox', '× accessible name names running terminal and sandbox');
        await page.locator('.row-hint[data-open]').waitFor();
        assert.equal((await page.locator('.row-hint[data-open]').textContent()).trim(), 'Close and end 1 terminal, 1 sandbox', '× hover hint names running terminal and sandbox');
        pass();

        // Click × -> countdown names terminal and sandbox, Undo keeps sandbox running!
        await xBtn.click();
        const barEnding = page.locator(`[data-ending="${sandboxProject}"]`);
        await barEnding.waitFor();
        const barText = (await barEnding.innerText()).replace(/\s+/g, ' ').trim();
        assert.ok(barText.includes('1 terminal, 1 sandbox'), `countdown names terminal and sandbox: ${barText}`);
        assert.equal((await projRow.locator('.ends').textContent()).trim(), 'Ends 1 terminal, 1 sandbox', 'sidebar row names terminal and sandbox');
        await barEnding.getByRole('button', { name: 'Undo' }).click();
        await barEnding.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => __r6Host.log.filter((l) => l.name === 'host.sandbox_end').length), 0, 'Undo does not end sandbox');
        assert.equal(await sbRow.getAttribute('data-sandbox-state'), 'running', 'sandbox stays running after Undo');
        pass();

        // Click × again and trigger 10 s expiry timer -> calls host.sandbox_end, preserves unreviewed changes as awaiting_settle, closes project,
        // and reopening project restores the Awaiting review row!
        await projRow.hover();
        await projRow.locator('.close-project').click();
        await barEnding.waitFor();
        assert.equal(await page.evaluate(() => window.__expireCountdowns()), 1, 'sandbox project 10 s countdown timer fired');
        await projRow.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => __r6Host.log.filter((l) => l.name === 'host.sandbox_end').length), 1, 'expiry calls host.sandbox_end once');
        assert.equal(await page.evaluate(() => sessionStorage.getItem('align52.openSandboxDiff')), null, 'closing project does not stash open-diff reload key');

        // Reopen the project -> awaiting_review sandbox row returns immediately (proving unreviewed changes stayed on disk)!
        await page.evaluate((pid) => {
          const p = __ws.records.projects.get(pid);
          __fake.push({ t: 'change', rev: 900, sets: [{ c: 'projects', put: [{ ...p, rev: 900, open: true }] }] });
        }, sandboxProject);
        await projRow.waitFor();
        await page.locator(`section.ws[data-workspace="${sandboxProject}"] .sb-srow[data-sandbox="${sandboxId}"][data-sandbox-state="awaiting_review"]`).waitFor();
        pass();

        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }

      // Sandbox-only case (0 local terminals + 1 running sandbox): still gets 10 s Undo countdown naming "1 sandbox".
      const soloRecs = baseRecords();
      soloRecs.terminals = [];
      soloRecs.sessions = [];
      soloRecs.thoughts = [];
      soloRecs.layouts = [];
      soloRecs.prefs.push({ id: 'motion_ambient', value: 'still', rev: 2 });
      const soloPage = await open(browser, {
        label: 'workspace', records: soloRecs, url, viewport: { width: 1180, height: 760 }, dpr: 1, fixed: NOW,
        init: `${COUNTDOWN_DRIVER}\n${fixtureHostInit({ environments: [sbEnv], sandboxes: [sb] })}`,
      });
      try {
        await workspaceReady(soloPage);
        await soloPage.evaluate(() => __r6Host.emitSandboxes());
        await soloPage.locator(`section.ws[data-workspace="${sandboxProject}"] .sb-srow[data-sandbox="${sandboxId}"][data-sandbox-state="running"]`).waitFor();
        const soloRow = soloPage.locator(`section.ws[data-workspace="${sandboxProject}"] > .row.w`);
        await soloRow.hover();
        const soloX = soloRow.locator('.close-project');
        await soloX.hover();
        await raf(soloPage);
        assert.equal((await soloX.textContent()).trim(), '', 'sandbox-only × stays an icon key');
        assert.equal(await soloX.getAttribute('aria-label'), 'Close and end 1 sandbox', 'sandbox-only × accessible name names 1 sandbox');
        await soloPage.locator('.row-hint[data-open]').waitFor();
        assert.equal((await soloPage.locator('.row-hint[data-open]').textContent()).trim(), 'Close and end 1 sandbox', 'sandbox-only × hover hint names 1 sandbox');
        await soloX.click();
        const soloEnding = soloPage.locator(`[data-ending="${sandboxProject}"]`);
        await soloEnding.waitFor();
        assert.ok((await soloEnding.innerText()).includes('1 sandbox'), 'sandbox-only countdown names 1 sandbox');
        assert.equal((await soloRow.locator('.ends').textContent()).trim(), 'Ends 1 sandbox', 'sandbox-only row says Ends 1 sandbox');
        await soloEnding.getByRole('button', { name: 'Undo' }).click();
        await soloEnding.waitFor({ state: 'detached' });
        assert.equal(await soloPage.evaluate(() => __r6Host.log.filter((l) => l.name === 'host.sandbox_end').length), 0, 'sandbox-only Undo leaves sandbox running');
        pass();
        assert.deepEqual(soloPage.errors, []);
      } finally {
        await soloPage.context().close();
      }
    }

    // ── 7. Scratch lifecycle, docked position, Scratch × with Undo/expiry, and New session menu chooser (one size) ──
    {
      const { records, idByName, scratchId } = buildScene({
        projectSpecs: [
          { name: 'Atlas', sessions: [{ title: 'Plan', agent: 'claude' }] },
          { name: 'Chorus', sessions: [{ title: 'Take', agent: 'claude' }] },
        ],
        currentName: 'Atlas',
        scratchSessions: [
          { title: 'Quick check', agent: 'codex', agoMs: 120000, runs: { state: 'running', what: ['Codex'], session: null } },
          { title: 'Draft reply', agent: 'claude', agoMs: 38000, runs: { state: 'running', what: ['Claude Code'], session: null } },
        ],
      });
      const page = await open(browser, {
        label: 'workspace', records, url, viewport: { width: 1180, height: 420 }, dpr, fixed: NOW,
        init: `${COUNTDOWN_DRIVER}\nlocalStorage.setItem("align52.sideWidth","352");window.__remoteHost=(n)=>n==="host.sandbox_runtime"?{runtime:"docker"}:{};`,
      });
      try {
        await workspaceReady(page);
        await page.evaluate((ids) => { for (const id of ids) __ws.ui.folded.add(id); __motion.redraw(); }, [idByName.Atlas, idByName.Chorus]);
        await raf(page);

        // Scratch is docked outside .tree right above .side-foot!
        const dockInfo = await page.evaluate(() => {
          const dock = document.querySelector('.side > section.ws.scratch.dock');
          const foot = document.querySelector('.side > .side-foot');
          const tree = document.querySelector('.side > .tree');
          return {
            inTree: !!tree.querySelector('.ws.scratch'),
            dockRect: dock?.getBoundingClientRect().toJSON(),
            footRect: foot?.getBoundingClientRect().toJSON(),
            borderTop: dock ? getComputedStyle(dock).borderTopWidth : '',
          };
        });
        assert.equal(dockInfo.inTree, false, 'Scratch is docked outside .tree');
        assert.ok(dockInfo.dockRect && Math.abs(dockInfo.dockRect.bottom - dockInfo.footRect.top) <= 1, 'Scratch sits directly above .side-foot');
        assert.equal(dockInfo.borderTop, '1px', 'Scratch dock has top hairline');
        await captureSidebar(page, pictures, '06a-scratch-occupied.png');
        pass();

        // Hover Scratch × -> stays square 28×28, hint says "End 2 terminals"; click -> title bar countdown "End 2 Scratch terminals".
        const scratchRow = page.locator('.ws.scratch.dock > .row.w');
        await scratchRow.hover();
        const scratchX = scratchRow.locator('.close-project');
        const scratchBoxBefore = await scratchX.boundingBox();
        await scratchX.hover();
        await raf(page);
        const scratchBoxAfter = await scratchX.boundingBox();
        assert.ok(Math.abs(scratchBoxAfter.width - 28) <= 0.5 && Math.abs(scratchBoxAfter.x - scratchBoxBefore.x) <= 0.5, 'Scratch × stays fixed 28×28 in place on hover');
        assert.equal((await scratchX.textContent()).trim(), '', 'Scratch × carries no inline text');
        assert.equal(await scratchX.getAttribute('aria-label'), 'End 2 terminals', 'Scratch × accessible name names 2 terminals');
        await page.locator('.row-hint[data-open]').waitFor();
        assert.equal((await page.locator('.row-hint[data-open]').textContent()).trim(), 'End 2 terminals', 'Scratch × hover hint names 2 terminals');
        await captureSidebar(page, pictures, '06b-scratch-x-hover.png');

        await scratchX.click();
        const scratchEnding = page.locator(`[data-ending="${scratchId}"]`);
        await scratchEnding.waitFor();
        const sText = (await scratchEnding.innerText()).replace(/\s+/g, ' ').trim();
        assert.ok(sText.includes('End 2 Scratch terminals'), `Scratch countdown title: ${sText}`);
        assert.ok(sText.includes('Quick check') && sText.includes('Draft reply'), `Scratch countdown names sessions: ${sText}`);
        assert.ok(sText.includes('End now'), `Scratch countdown has End now: ${sText}`);
        pass();

        // Undo keeps Scratch and both terminals running.
        await scratchEnding.getByRole('button', { name: 'Undo' }).click();
        await scratchEnding.waitFor({ state: 'detached' });
        assert.equal(await page.locator('.ws.scratch.dock .srow').count(), 2, 'Undo keeps both Scratch sessions');
        pass();

        // Expiry ends both terminals and removes Scratch dock from sidebar (without calling project.close!).
        await scratchRow.hover();
        await scratchRow.locator('.close-project').click();
        await scratchEnding.waitFor();
        assert.equal(await page.evaluate(() => window.__expireCountdowns()), 1, 'Scratch 10 s countdown timer fired');
        await page.locator('.ws.scratch.dock').waitFor({ state: 'detached' });
        assert.equal(await page.evaluate((sid) => (__fake.closed || []).some((c) => c.id === sid), scratchId), false, 'Scratch never calls project.close');
        pass();

        // Open New session (⌘N): verify Scratch is in Project menu, switching to Scratch keeps dialog size & rows unchanged, and starting lands in docked Scratch!
        await page.setViewportSize({ width: 1180, height: 760 });
        await page.evaluate(()=>__ws.openSessionSheet());
        await page.locator('#session-sheet').waitFor();
        await raf(page);
        const measureDialog = () => page.evaluate(() => {
          const rect = (s) => document.querySelector(s)?.getBoundingClientRect().toJSON() ?? null;
          return {
            sheet: rect('#session-sheet'),
            project: rect('#session-sheet [aria-label=Project]'),
            env: rect('#session-sheet [aria-label="Machine and folder"]'),
            prompt: rect('#session-sheet textarea'),
            agent: rect('#session-sheet .kit-destination'),
            foot: rect('#session-sheet footer'),
          };
        });
        const beforeScratch = await measureDialog();
        await page.locator('#session-sheet [aria-label=Project]').click();
        const menu = page.locator('.surface-menu.session-projects:popover-open');
        await menu.waitFor();
        const scratchOpt = menu.locator('button[role=menuitemradio]', { hasText: 'Scratch' });
        assert.equal(await scratchOpt.count(), 1, 'Scratch appears in New session Project chooser');
        assert.equal(await scratchOpt.locator('small').count(), 0, 'Scratch option shows no folder subtitle');
        if (pictures) {
          await scratchOpt.hover();
          await raf(page);
          const box = await page.locator('#session-sheet').boundingBox();
          await page.screenshot({
            path: path.join(pictures, '07-new-session-chooser.png'),
            clip: { x: Math.max(0, Math.floor(box.x) - 16), y: Math.max(0, Math.floor(box.y) - 16), width: Math.ceil(box.width) + 32, height: Math.ceil(box.height) + 32 },
            animations: 'disabled',
          });
        }
        await scratchOpt.click();
        await raf(page);
        const afterScratch = await measureDialog();
        assert.ok(Math.abs(afterScratch.sheet.height - beforeScratch.sheet.height) <= 0.5, `New session height held steady (${beforeScratch.sheet.height} -> ${afterScratch.sheet.height})`);
        for (const key of ['project', 'env', 'prompt', 'agent', 'foot']) {
          if (beforeScratch[key] && afterScratch[key]) {
            assert.ok(Math.abs(afterScratch[key].y - beforeScratch[key].y) <= 0.5, `New session ${key} y held steady`);
          }
        }
        pass();

        // Start a session in Scratch -> docked Scratch reappears with the new session!
        await page.locator('#session-sheet footer [data-rank=primary]').click();
        await page.locator('.ws.scratch.dock').waitFor();
        assert.equal(await page.evaluate((sid) => __ws.ui.view === sid, scratchId), true, 'starting Scratch session switches view to Scratch');
        await assertCellMark(page, 'Scratch', 'Scratch current');
        pass();

        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }
    }

    // -----------------------------------------------------------------------
    // 10. Bounded redraws & zero storage write-back loops (linked groups across
    //     two windows, standalone ?session-sheet, and Scratch emptying via core)
    // -----------------------------------------------------------------------
    {
      const boundedRecs = buildScene({
        projectSpecs: [
          { name: 'Atlas', folder: '/work/atlas', sessions: [] },
          { name: 'Chorus', folder: '/work/chorus', sessions: [] },
          { name: 'Poolside', folder: '/work/poolside', sessions: [] },
        ],
        currentName: 'Atlas',
        scratchSessions: [
          { kind: 'shell', title: 'zsh', runs: { state: 'idle', what: [], session: null } },
        ],
      });
      const chorusId = boundedRecs.idByName.Chorus;
      const scratchId = boundedRecs.scratchId;
      const scratchTermId = boundedRecs.records.terminals.find((t) => t.project_id === scratchId).id;
      const counterInit = (withGroups) => `(() => {
        window.__orderWrites = 0;
        window.__orderStorageEvents = 0;
        window.__domMutations = 0;
        const origSet = Storage.prototype.setItem;
        Storage.prototype.setItem = function (...args) {
          if (args[0] === 'align52.projectOrder') window.__orderWrites++;
          return origSet.apply(this, args);
        };
        addEventListener('storage', (e) => {
          if (e.key === 'align52.projectOrder' || e.key === null) window.__orderStorageEvents++;
        });
        window.__remoteHost = (name) => {
          if (name === 'host.environments_list') return {
            environments: [{ id: ${JSON.stringify(ENV_DEVBOX)}, name: 'Studio', hops: [{ kind: 'ssh', host: 'studio' }], state: 'online', offline: false, generation: 1 }],
          };
          if (name === 'host.environment_projects') return {
            v: 1,
            projects: ${withGroups ? `[{ project: 'grp-chorus', members: [{ target: '00000000-0000-0000-0000-000000000000', project_id: ${JSON.stringify(chorusId)}, checkout: '/work/chorus' }] }]` : '[]'},
          };
          if (name === 'host.sandbox_list') return { sandboxes: [] };
          if (name === 'host.sandbox_runtime') return { runtime: null };
          return {};
        };
      })();`;

      const win1 = await open(browser, {
        label: 'workspace', records: boundedRecs.records, url, viewport: { width: 1180, height: 760 }, dpr: 1, fixed: NOW, init: counterInit(true),
      });
      try {
        await workspaceReady(win1);
        await win1.waitForFunction(() => __ws.envStore.hasRemoteEnvironments());
        await raf(win1);

        // Second window in the same context (shared localStorage + storage events) without link-group metadata yet.
        const win2 = await open(browser, {
          inContext: win1.context(), label: 'workspace', records: boundedRecs.records, url, viewport: { width: 1180, height: 760 }, dpr: 1, fixed: NOW, init: counterInit(false),
        });
        await workspaceReady(win2);
        await raf(win2);

        // Standalone ?session-sheet in the same context must also stay quiet and never trigger redraw or storage churn.
        const sheet = await open(browser, {
          inContext: win1.context(), label: 'workspace', records: boundedRecs.records, url, query: '?session-sheet', viewport: { width: 520, height: 420 }, dpr: 1, fixed: NOW, init: counterInit(true),
        });
        await workspaceReady(sheet);
        await raf(sheet);

        // Reset counters and observe DOM mutations + order writes across driven redraws and a keyboard reorder.
        const arm = (p) => p.evaluate(() => {
          window.__orderWrites = 0;
          window.__orderStorageEvents = 0;
          window.__domMutations = 0;
          window.__mo?.disconnect();
          window.__mo = new MutationObserver(() => { window.__domMutations++; });
          window.__mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true });
        });
        await Promise.all([arm(win1), arm(win2), arm(sheet)]);

        // Trigger explicit redraws on win1 and move linked group Chorus up -> must write once and settle immediately.
        await win1.evaluate(() => __ws.redraw());
        await win1.locator('section.ws[data-order-key="grp-chorus"] > .row.w > .name').focus();
        await win1.keyboard.press('Alt+ArrowUp');
        for (let i = 0; i < 4; i++) {
          await Promise.all([raf(win1), raf(win2), raf(sheet)]);
        }
        const readStats = (p) => p.evaluate(() => ({
          writes: window.__orderWrites,
          storageEvents: window.__orderStorageEvents,
          muts: window.__domMutations,
        }));
        const [s1, s2, ss] = await Promise.all([readStats(win1), readStats(win2), readStats(sheet)]);
        assert.equal(s1.writes, 1, `linked-group reorder writes localStorage once (got ${s1.writes})`);
        assert.equal(s2.writes, 0, `sibling window must not write back on storage event (got ${s2.writes})`);
        assert.equal(ss.writes, 0, `standalone ?session-sheet must not write project order (got ${ss.writes})`);
        assert.ok(s1.storageEvents === 0 && s2.storageEvents <= 1 && ss.storageEvents <= 1,
          `no storage-event ping-pong (${JSON.stringify({ s1, s2, ss })})`);

        // Settled frames after reorder produce zero further mutations or writes.
        await Promise.all([arm(win1), arm(win2), arm(sheet)]);
        for (let i = 0; i < 4; i++) {
          await Promise.all([raf(win1), raf(win2), raf(sheet)]);
        }
        const [q1, q2, qs] = await Promise.all([readStats(win1), readStats(win2), readStats(sheet)]);
        assert.equal(q1.writes + q2.writes + qs.writes, 0, `zero order writes at rest (${JSON.stringify({ q1, q2, qs })})`);
        assert.ok(q1.muts <= 2 && q2.muts <= 2 && qs.muts <= 2, `bounded DOM mutations at rest (${JSON.stringify({ q1, q2, qs })})`);
        pass();

        // View Scratch, then end its last terminal via a core record change: view leaves Scratch once and settles.
        await win1.evaluate((sid) => __ws.show(sid), scratchId);
        await raf(win1);
        assert.equal(await win1.evaluate((sid) => __ws.ui.view === sid, scratchId), true, 'viewing Scratch before last session ends');
        await arm(win1);
        await win1.evaluate((tid) => {
          __fake.push({ t: 'change', rev: 999, sets: [{ c: 'terminals', del: [tid] }] });
        }, scratchTermId);
        await win1.waitForFunction((sid) => __ws.ui.view !== sid && !document.querySelector('.ws.scratch.dock'), scratchId);
        for (let i = 0; i < 4; i++) await raf(win1);
        const afterScratchEnd = await win1.evaluate(() => ({
          view: __ws.ui.view,
          writes: window.__orderWrites,
          muts: window.__domMutations,
        }));
        assert.ok(afterScratchEnd.view !== scratchId && afterScratchEnd.view !== 'empty',
          `empty Scratch switches cleanly to a folder project (got ${afterScratchEnd.view})`);
        assert.equal(afterScratchEnd.writes, 0, `ending Scratch writes no project order (got ${afterScratchEnd.writes})`);
        assert.ok(afterScratchEnd.muts <= 40, `bounded mutations when leaving emptied Scratch (got ${afterScratchEnd.muts})`);
        await arm(win1);
        for (let i = 0; i < 4; i++) await raf(win1);
        const settledScratch = await readStats(win1);
        assert.equal(settledScratch.muts, 0, `zero further mutations after leaving Scratch (got ${settledScratch.muts})`);
        pass();

        assert.deepEqual(win1.errors, []);
        assert.deepEqual(win2.errors, []);
        assert.deepEqual(sheet.errors, []);
      } finally {
        await win1.context().close();
      }
    }

    // -----------------------------------------------------------------------
    // 11. Real fixture core: closing projects never sends a failing call or
    //     leaves a failure line in the foot; foot errors clear on close & Dismiss
    // -----------------------------------------------------------------------
    {
      const temp = temporaryFolder(path.join(os.tmpdir(), 'sidebar-head-core-'));
      const dirs = ['alpha', 'beta', 'gamma', 'delta'].map((n) => {
        const d = path.join(temp, n);
        fs.mkdirSync(d, { recursive: true });
        return d;
      });
      const core = await pageService(temp);
      const idAlpha = '019a8b6c-7d10-7000-8000-000000000101';
      const idBeta = '019a8b6c-7d10-7000-8000-000000000102';
      const idGamma = '019a8b6c-7d10-7000-8000-000000000103';
      const idDelta = '019a8b6c-7d10-7000-8000-000000000104';
      let ctx;
      try {
        await core.rpc('project.add', { id: idAlpha, folder: dirs[0] });
        await core.rpc('project.add', { id: idBeta, folder: dirs[1] });
        await core.rpc('project.add', { id: idGamma, folder: dirs[2] });
        await core.rpc('project.add', { id: idDelta, folder: dirs[3] });
        // Put a board page in Alpha so Alpha has an active board tab and pages.list watch.
        await core.rpc('pages.upload', { name: 'notes.md', offset: 0, bytes: [...Buffer.from('# Notes\n')] });
        await core.rpc('pages.edit', {
          project_id: idAlpha,
          edit: { kind: 'show', files: ['notes.md'], name: 'notes', area: null, title: 'Notes', anchors: [], pieces: [], threads: [] },
        });

        ctx = await browser.newContext({ viewport: { width: 1180, height: 760 }, deviceScaleFactor: dpr });
        const page = await ctx.newPage();
        page.errors = [];
        page.on('pageerror', (e) => page.errors.push(String(e)));

        // Wire real core socket with full TX/RX call spy.
        const socket = net.createConnection(core.address);
        await once(socket, 'connect');
        socket.on('error', (error) => { if (!['EPIPE', 'ECONNRESET'].includes(error.code)) throw error; });
        const sentById = new Map();
        const wireEvents = [];
        let rxRest = Buffer.alloc(0);
        const parseFrames = (buf, dir) => {
          let cur = dir === 'rx' ? Buffer.concat([rxRest, buf]) : buf;
          while (cur.length >= 5) {
            const len = cur.readUInt32LE(0);
            if (cur.length < 4 + len) break;
            if (cur[4] === 0) {
              try {
                const obj = JSON.parse(cur.toString('utf8', 5, 4 + len));
                if (dir === 'tx' && obj.t === 'call') {
                  sentById.set(obj.id, obj);
                  wireEvents.push({ kind: 'tx', id: obj.id, name: obj.name, args: obj.args });
                } else if (dir === 'rx' && obj.t === 'reply') {
                  const req = sentById.get(obj.id);
                  wireEvents.push({ kind: obj.err ? 'err' : 'ok', id: obj.id, name: req?.name, args: req?.args, err: obj.err });
                }
              } catch { /* ignore non-json frames */ }
            }
            cur = cur.subarray(4 + len);
          }
          if (dir === 'rx') rxRest = cur;
        };
        await page.exposeBinding('windowWire', (_, bytes) => {
          const b = Buffer.from(bytes);
          parseFrames(b, 'tx');
          if (!socket.destroyed) socket.write(b);
        });
        await page.exposeBinding('windowReady', () => {
          const payload = Buffer.from(JSON.stringify({ ...core.hello, role: 'page', abilities: [] }));
          const header = Buffer.alloc(5);
          header.writeUInt32LE(payload.length + 1);
          socket.write(Buffer.concat([header, payload]));
        });
        let delivery = Promise.resolve();
        socket.on('data', (bytes) => {
          parseFrames(bytes, 'rx');
          delivery = delivery.then(() => page.evaluate((b) => window.deliver(b), Array.from(bytes))).catch(() => socket.destroy());
        });
        await page.addInitScript(COUNTDOWN_DRIVER);
        await page.addInitScript(() => {
          if (window !== window.top) return;
          const callbacks = new Map(), listeners = new Map();
          let serial = 0, channel, index = 0;
          window.deliver = (bytes) => callbacks.get(channel)({ index: index++, message: new Uint8Array(bytes).buffer });
          window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
          window.__TAURI_INTERNALS__ = {
            metadata: { currentWindow: { label: 'workspace' }, currentWebview: { label: 'workspace', windowLabel: 'workspace' } },
            transformCallback(cb) { callbacks.set(++serial, cb); return serial; },
            unregisterCallback(id) { callbacks.delete(id); },
            convertFileSrc(p) { return p; },
            async invoke(cmd, args, options) {
              if (cmd === 'bridge_open') { if (args.secondary) return; channel = args.frames.id; await window.windowReady(); }
              else if (cmd === 'bridge_send' && !options?.headers?.['x-align52-secondary']) await window.windowWire(Array.from(new Uint8Array(args)));
              else if (cmd === 'bridge_host') {
                const { id, name, args: a } = JSON.parse(args.frame);
                const ok = name === 'host.environments_list' ? { environments: [] }
                  : name === 'host.sandbox_list' ? { sandboxes: [] }
                  : name === 'host.sandbox_runtime' ? { runtime: null }
                  : name === 'host.window' && a.do === 'out' ? [] : null;
                return JSON.stringify({ t: 'reply', id, ok });
              } else if (cmd === 'plugin:event|listen') { const id = ++serial; listeners.set(id, args); return id; }
              else if (cmd === 'plugin:event|unlisten') listeners.delete(args.eventId);
            },
          };
        });
        page.once('close', () => socket.destroy());
        await page.goto(`${url}/workspace.html`);
        await page.waitForFunction(() => window.__ws?.ui?.ready);
        await page.evaluate((id) => window.__ws.show(id), idAlpha);
        // Wait until Alpha's board tab renders and pages.list(since) is parked on the core.
        await page.locator('.pb-tile, [data-page]').first().waitFor();
        await page.waitForFunction(() => true);
        const waitParked = async (pid) => {
          const deadline = Date.now() + 5000;
          while (!wireEvents.some((e) => e.kind === 'tx' && e.name === 'pages.list' && e.args?.project_id === pid && e.args?.since)) {
            if (Date.now() > deadline) throw new Error(`pages.list(since) did not park for ${pid}`);
            await raf(page);
          }
        };
        await waitParked(idAlpha);

        const assertNoCloseCallErrors = (sinceIdx, label) => {
          const sentIds = new Set(wireEvents.slice(sinceIdx).filter((e) => e.kind === 'tx').map((e) => e.id));
          const failedSent = wireEvents.slice(sinceIdx).filter((e) => e.kind === 'err' && sentIds.has(e.id));
          assert.deepEqual(failedSent, [], `${label}: no call sent on/after close answered with an error`);
        };

        // 11a. Close current project Alpha (empty, board tab open) with ×.
        const mark1 = wireEvents.length;
        const alphaRow = page.locator(`section.ws[data-workspace="${idAlpha}"] > .row.w`);
        await alphaRow.hover();
        await alphaRow.locator('.close-project').click();
        await alphaRow.waitFor({ state: 'detached' });
        await waitParked(idBeta);
        for (let i = 0; i < 3; i++) await raf(page);
        assertNoCloseCallErrors(mark1, 'close current empty project with board');
        assert.equal(await page.locator('.side-foot .foot-error').count(), 0, 'no foot error after closing current project with board');
        pass();

        // 11b. Close non-current project Delta while viewing Beta.
        const mark2 = wireEvents.length;
        const deltaRow = page.locator(`section.ws[data-workspace="${idDelta}"] > .row.w`);
        await deltaRow.hover();
        await deltaRow.locator('.close-project').click();
        await deltaRow.waitFor({ state: 'detached' });
        for (let i = 0; i < 3; i++) await raf(page);
        assertNoCloseCallErrors(mark2, 'close non-current project');
        assert.equal(await page.locator('.side-foot .foot-error').count(), 0, 'no foot error after closing non-current project');
        pass();

        // 11c. Open an idle shell in Beta (plus project-scoped foot error) and close Beta with ×.
        await page.evaluate((id) => window.__ws.newTerminal(id), idBeta);
        await page.waitForFunction((pid) => [...__ws.records.terminals.values()].some((t) => t.project_id === pid && t.state === 'running'), idBeta);
        await page.evaluate((pid) => window.__ws.fail(new Error('Project-scoped transient failure'), pid), idBeta);
        await page.locator('.side-foot .foot-error').waitFor();
        const mark3 = wireEvents.length;
        const betaRow = page.locator(`section.ws[data-workspace="${idBeta}"] > .row.w`);
        await betaRow.hover();
        await betaRow.locator('.close-project').click();
        await betaRow.waitFor({ state: 'detached' });
        await waitParked(idGamma);
        for (let i = 0; i < 3; i++) await raf(page);
        assertNoCloseCallErrors(mark3, 'close current project with idle shell');
        assert.equal(await page.locator('.side-foot .foot-error').count(), 0, 'closing project clears both its watch and its project-scoped foot error');
        pass();

        // 11d. Start a busy process in Gamma (last open project), close via × -> 10 s countdown -> expire -> 0 errors & clean foot!
        await page.evaluate((id) => window.__ws.newTerminal(id, { argv: ['/bin/sh', '-c', 'sleep 30'] }), idGamma);
        await page.waitForFunction((pid) => [...__ws.records.terminals.values()].some((t) => t.project_id === pid && t.state === 'running'), idGamma);
        const mark4 = wireEvents.length;
        const gammaRow = page.locator(`section.ws[data-workspace="${idGamma}"] > .row.w`);
        await gammaRow.hover();
        await gammaRow.locator('.close-project').click();
        const gammaEnding = page.locator(`[data-ending="${idGamma}"]`);
        await gammaEnding.waitFor();
        assert.equal(await page.evaluate(() => window.__expireCountdowns()), 1, 'real-core busy project countdown fired');
        await gammaRow.waitFor({ state: 'detached' });
        for (let i = 0; i < 4; i++) await raf(page);
        assertNoCloseCallErrors(mark4, 'close last project after busy countdown');
        assert.equal(await page.locator('.side-foot .foot-error').count(), 0, 'no foot error after closing last project with busy terminal');
        if (pictures) await captureSidebar(page, pictures, '05d-foot-after-close.png');
        pass();

        // 11e. Reopening a closed project from the + menu works cleanly on the real core with 0 errors and no foot error.
        const mark5 = wireEvents.length;
        await page.locator('.side').hover();
        await page.locator('.side-top .side-add').click();
        const realAddMenu = page.locator('.side-add-menu:popover-open');
        await realAddMenu.waitFor();
        await realAddMenu.locator(`[data-recent-project="${idAlpha}"]`).click();
        await page.locator(`section.ws[data-workspace="${idAlpha}"]`).waitFor();
        await waitParked(idAlpha);
        for (let i = 0; i < 3; i++) await raf(page);
        assertNoCloseCallErrors(mark5, 'reopen closed project from + menu');
        assert.equal(await page.locator('.side-foot .foot-error').count(), 0, 'no foot error after reopening closed project');
        pass();

        // 11f. A standing foot error has a Dismiss key that clears it and restores the foot.
        await page.evaluate(() => window.__ws.fail(new Error('Could not reach the folder.')));
        await page.locator('.side-foot .foot-error').waitFor();
        const dismissBtn = page.locator('.side-foot .foot-error-dismiss');
        await dismissBtn.waitFor();
        await dismissBtn.click();
        await page.locator('.side-foot .foot-error').waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => window.__ws.page.error), '', 'Dismiss clears page.error');
        pass();

        assert.deepEqual(page.errors, []);
      } finally {
        await ctx?.close();
        await core.close();
      }
    }

    // -----------------------------------------------------------------------
    // 12. Tab strip + key placement (one tab: right after last tab; many tabs:
    //     docked at right edge beside scrolling tabs) + pictures
    // -----------------------------------------------------------------------
    {
      const oneTabScene = buildScene({
        projectSpecs: [
          { name: 'Poolside', sessions: [{ title: 'Claude Code', agent: 'claude' }] },
        ],
        currentName: 'Poolside',
      });
      const page = await open(browser, {
        label: 'workspace', records: oneTabScene.records, url, viewport: { width: 960, height: 420 }, dpr, fixed: NOW,
      });
      try {
        await workspaceReady(page);
        await raf(page);
        const oneState = await page.evaluate(() => {
          const pane = document.querySelector('.pane');
          const strip = pane.querySelector('.tab-strip');
          const last = strip.querySelector('.tabw:last-of-type');
          const add = pane.querySelector('.tab-add');
          return {
            pane: pane.getBoundingClientRect().toJSON(),
            last: last.getBoundingClientRect().toJSON(),
            add: add.getBoundingClientRect().toJSON(),
            overflows: strip.scrollWidth > strip.clientWidth + 1,
          };
        });
        assert.equal(oneState.overflows, false, 'single tab does not overflow');
        assert.ok(Math.abs(oneState.add.left - oneState.last.right) <= 0.5, `single tab: + sits right after last tab (${oneState.add.left} vs ${oneState.last.right})`);
        assert.ok(oneState.add.right < oneState.pane.right - 200, 'single tab: + is left-oriented next to tab, not at far right');
        if (pictures) {
          const paneBox = await page.locator('.pane').boundingBox();
          await page.screenshot({
            path: path.join(pictures, '08a-tabs-one-tab.png'),
            clip: { x: Math.floor(paneBox.x), y: Math.floor(paneBox.y), width: Math.ceil(paneBox.width), height: 96 },
            animations: 'disabled',
          });
        }
        // Add tabs until the strip overflows -> + docks at the right edge of the pane while tabs scroll beside it.
        for (let i = 0; i < 8; i++) {
          await page.locator('.pane .tab-add').click();
          await raf(page);
        }
        const manyState = await page.evaluate(() => {
          const pane = document.querySelector('.pane');
          const strip = pane.querySelector('.tab-strip');
          const add = pane.querySelector('.tab-add');
          return {
            pane: pane.getBoundingClientRect().toJSON(),
            strip: strip.getBoundingClientRect().toJSON(),
            add: add.getBoundingClientRect().toJSON(),
            overflows: strip.scrollWidth > strip.clientWidth + 1,
          };
        });
        assert.equal(manyState.overflows, true, 'many tabs overflow the tab strip');
        assert.ok(Math.abs(manyState.add.right - manyState.pane.right) <= 0.5, 'many tabs: + docks at pane right edge');
        assert.ok(manyState.strip.right <= manyState.add.left + 0.5, 'many tabs: scrolling tab strip clips beside +');
        if (pictures) {
          const paneBox = await page.locator('.pane').boundingBox();
          await page.screenshot({
            path: path.join(pictures, '08b-tabs-many-tabs.png'),
            clip: { x: Math.floor(paneBox.x), y: Math.floor(paneBox.y), width: Math.ceil(paneBox.width), height: 96 },
            animations: 'disabled',
          });
        }
        pass();
        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }
    }

    // -----------------------------------------------------------------------
    // 13. Sidebar + menu: steady width (0 vs 5 recents), max 5 MRU closed
    //     projects with non-wrapping two-column rows, keyboard route, reopen
    //     in saved personal order without stale errors, and Scratch session route
    // -----------------------------------------------------------------------
    {
      const menuSpecs = [
        { name: 'Atlas', folder: '/Users/sam/work/atlas', sessions: [] },
        { name: 'Beacon', folder: '/Users/sam/work/beacon', sessions: [] },
        { name: 'Chorus', folder: '/Users/sam/work/chorus', sessions: [] },
        { name: 'Daybook', folder: '/Users/sam/work/daybook', sessions: [] },
        { name: 'Ember', folder: '/Users/sam/work/ember', sessions: [] },
        { name: 'Fable', folder: '/Users/sam/work/very-long-workspace-folder-name/fable', sessions: [] },
        { name: 'Grove', folder: '/Users/sam/work/grove', sessions: [] },
        { name: 'Harbor', folder: '/Users/sam/work/harbor', sessions: [] },
      ];
      const { records, idByName } = buildScene({ projectSpecs: menuSpecs, currentName: 'Atlas' });
      // Save a personal order where Chorus sits between Atlas and Harbor (so reopening Chorus restores index 1).
      const savedOrder = ['Atlas', 'Chorus', 'Harbor', 'Beacon', 'Daybook', 'Ember', 'Fable', 'Grove'].map((n) => idByName[n]);
      // Start with all 8 open first to measure the 0-recents width, then close 6 projects via core state!
      const visitTimes = {
        Chorus: NOW - 10_000,
        Fable: NOW - 20_000,
        Daybook: NOW - 30_000,
        Ember: NOW - 40_000,
        Beacon: NOW - 50_000,
        Grove: NOW - 60_000, // 6th oldest -> excluded by max 5 cap!
      };
      const initVisited = Object.entries(visitTimes)
        .map(([name, ts]) => `localStorage.setItem(${JSON.stringify('align52.visited.' + idByName[name])},${JSON.stringify(String(ts))});`)
        .join('');
      const page = await open(browser, {
        label: 'workspace', records, url, viewport: { width: 1180, height: 640 }, dpr, fixed: NOW,
        init: `localStorage.setItem("align52.projectOrder",${JSON.stringify(JSON.stringify(savedOrder))});${initVisited}`,
      });
      try {
        await workspaceReady(page);
        await raf(page);

        // Measure + menu width with 0 recents.
        await page.locator('.side').hover();
        await page.locator('.side-top .side-add').click();
        const menu = page.locator('.side-add-menu:popover-open');
        await menu.waitFor();
        const widthZero = (await menu.boundingBox()).width;
        assert.equal(await menu.locator('.add-recent').count(), 0, '0 recents when all projects are open');
        // Escape closes menu and returns focus to the + key.
        await page.keyboard.press('Escape');
        await menu.waitFor({ state: 'detached' });
        await raf(page);
        assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('side-add')), true, 'Escape returns focus to + key');

        // Close 6 projects (as if released with ×), leaving Atlas and Harbor open.
        await page.evaluate(async (closedIds) => {
          for (const id of closedIds) await __ws.call('project.close', { id, stop: false });
        }, ['Beacon', 'Chorus', 'Daybook', 'Ember', 'Fable', 'Grove'].map((n) => idByName[n]));
        await raf(page);
        assert.deepEqual(await sidebarNames(page), ['Atlas', 'Harbor']);

        // Open + menu from keyboard (Enter on focused + key) -> shows Open a folder…, 5 MRU recents, Scratch session.
        await page.locator('.side-top .side-add').focus();
        await page.keyboard.press('Enter');
        await menu.waitFor();
        const widthFive = (await menu.boundingBox()).width;
        assert.ok(Math.abs(widthFive - widthZero) <= 0.5, `+ menu keeps one steady width (${widthZero} vs ${widthFive})`);
        assert.deepEqual(
          await menu.locator('.add-recent .add-recent-name').allTextContents(),
          ['Chorus', 'Fable', 'Daybook', 'Ember', 'Beacon'],
          'recents list shows at most 5 closed projects in MRU order (excluding 6th Grove)',
        );
        // Every recent row renders name + short path in two columns on one line (never wraps or clips vertically).
        const recentLayout = await menu.locator('.add-recent').evaluateAll((rows) => rows.map((r) => {
          const rb = r.getBoundingClientRect();
          const nb = r.querySelector('.add-recent-name').getBoundingClientRect();
          const pb = r.querySelector('.add-recent-path').getBoundingClientRect();
          return {
            rowH: Math.round(rb.height),
            nameLines: Math.round(nb.height / parseFloat(getComputedStyle(r.querySelector('.add-recent-name')).lineHeight)),
            pathLines: Math.round(pb.height / parseFloat(getComputedStyle(r.querySelector('.add-recent-path')).lineHeight)),
            disjoint: nb.right <= pb.left + 0.5,
            pathText: r.querySelector('.add-recent-path').textContent,
          };
        }));
        for (const r of recentLayout) {
          assert.equal(r.rowH, 28, `recent row is 28px tall (${JSON.stringify(r)})`);
          assert.equal(r.nameLines, 1, `recent name stays on one line (${JSON.stringify(r)})`);
          assert.equal(r.pathLines, 1, `recent path stays on one line (${JSON.stringify(r)})`);
          assert.equal(r.disjoint, true, `recent name and path stay in separate columns (${JSON.stringify(r)})`);
          assert.ok(r.pathText.startsWith('~/'), `recent path uses short ~ path (${r.pathText})`);
        }
        assert.equal(await menu.locator('hr[role=separator]').count(), 2, 'hairlines separate Open a folder…, recents, and Scratch session');
        if (pictures) {
          const mb = await menu.boundingBox();
          await page.screenshot({
            path: path.join(pictures, '01c-add-menu.png'),
            clip: { x: 0, y: 0, width: Math.max(360, Math.ceil(mb.x + mb.width) + 16), height: Math.ceil(mb.y + mb.height) + 20 },
            animations: 'disabled',
          });
        }

        // Keyboard route: first item is focused on open; ArrowDown reaches Chorus (first recent), Enter reopens it in its saved slot!
        assert.equal(await page.evaluate(() => document.activeElement?.textContent?.includes('Open a folder')), true, 'first menu item focused on open');
        // Seed a stale error scoped to Chorus first to prove reopening clears it.
        await page.evaluate((id) => __ws.fail(new Error('Stale project error'), id), idByName.Chorus);
        await page.keyboard.press('ArrowDown');
        await raf(page);
        assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-recent-project')), idByName.Chorus, 'ArrowDown focuses most recent project Chorus');
        await page.keyboard.press('Enter');
        await menu.waitFor({ state: 'detached' });
        await page.locator(`section.ws[data-workspace="${idByName.Chorus}"]`).waitFor();
        assert.deepEqual(await sidebarNames(page), ['Atlas', 'Chorus', 'Harbor'], 'reopened Chorus returns to its saved personal order slot');
        assert.equal(await page.locator('.side-foot .foot-error').count(), 0, 'reopening Chorus leaves no stale failure line');
        pass();

        // Keyboard route to "Scratch session": ArrowUp from first item wraps to Scratch session -> opens New session with Scratch chosen!
        await page.locator('.side-top .side-add').focus();
        await page.keyboard.press('Enter');
        await menu.waitFor();
        await page.keyboard.press('ArrowUp');
        await raf(page);
        assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Scratch session', 'ArrowUp wraps to Scratch session');
        await page.keyboard.press('Enter');
        await menu.waitFor({ state: 'detached' });
        await page.locator('.new-composer').waitFor();
        assert.equal((await page.locator('.draft-head [aria-label=Project]').textContent()).trim(), 'Scratch', 'Scratch session opens New session with Scratch chosen');
        await page.keyboard.press('Escape');
        await page.locator('.new-composer').waitFor({ state: 'detached' });
        pass();

        assert.deepEqual(page.errors, []);
      } finally {
        await page.context().close();
      }
    }
  } finally {
    await browser.close();
  }
  return checks;
}

async function main() {
  const pictures = picDir();
  const server = await serve(path.join(root, 'ui/dist'));
  try {
    for (const engine of engines()) {
      const count = await runSuite(engine, server.url, engine === chromium ? pictures : null);
      console.log(`sidebar-head-check (${engine.name()}): ${count} checks passed${pictures && engine === chromium ? ` + screenshots in ${path.relative(root, pictures)}` : ''}`);
    }
  } finally {
    await server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
