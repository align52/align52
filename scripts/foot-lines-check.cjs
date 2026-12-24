// Headless proof for Option C ("no lines") on app/foot-lines:
// every Align52 message lives as a single key on its tab (or in-tab Undo / title-bar countdown for closing),
// never above, under or over a terminal. Drives every message kind (#01-#60), verifies terminal size/cols/rows
// and tab width invariance, warnings before approvals, actions, attention ring, sidebar words, overflow cues,
// multi-message stacking, and captures 2x screenshots to output/foot-lines/ for visual review.
// Usage: NODE_PATH=.../node_modules node scripts/foot-lines-check.cjs [--chromium | --webkit]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const browserEngine = require('./check-browser.cjs');
const { serve, open, workspaceReady, emptyBoard } = require('./motion-pages.cjs');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'ui/dist');
const SHOTS = path.join(ROOT, 'output/foot-lines');

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`  ok  ${name}`);
}

function near(a, b, msg, eps = 0.5) {
  assert.ok(Math.abs(a - b) <= eps, `${msg}: expected ${b} (±${eps}), got ${a}`);
}

function assertFixedRect(now, base, label) {
  near(now.x, base.x, `${label} x`);
  near(now.y, base.y, `${label} y`);
  near(now.width, base.width, `${label} width`);
  near(now.height, base.height, `${label} height`);
}

async function settle(page) {
  await page.evaluate(
    () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
  );
}

async function measureTab(page, tabId) {
  return page.evaluate((id) => {
    const tabBtn = document.querySelector(`.tab[data-id="${CSS.escape(id)}"]`);
    const tabw = tabBtn?.closest('.tabw');
    const pane = tabw?.closest('.pane');
    const surface = pane?.querySelector('.surface');
    const eng = window.__ws?.engines.get(id);
    const key = tabw?.querySelector('.tab-key');
    const dock = tabw?.querySelector('.tab-dock');
    const pop = document.querySelector('.tab-notice-menu:popover-open');
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    };
    const row = document.querySelector(`.srow[data-id="${CSS.escape(id)}"]`);
    const rowText = row?.textContent?.trim() ?? '';
    const rowTint = row?.querySelector('[data-tint]')?.getAttribute('data-tint') ?? null;
    const rowWords =
      row?.querySelector('.told-words, .sb-state, .row-attn, .compact-state')?.textContent?.trim() ?? '';
    return {
      tabw: rect(tabw),
      machine: tabw?.hasAttribute('data-machine'),
      tabFailed: tabw?.getAttribute('data-tab-failed') === 'true',
      tabAttn: tabw?.getAttribute('data-tab-attn') === 'true',
      surface: rect(surface),
      cols: eng?.term?.cols ?? null,
      rows: eng?.term?.rows ?? null,
      keyLabel: key?.textContent?.trim() ?? null,
      keyTone: key?.getAttribute('data-tone') ?? null,
      keyKind: key?.getAttribute('data-tab-key') ?? null,
      keyCut: key ? key.scrollWidth > key.clientWidth + 1 : false,
      keyRect: rect(key),
      dockRect: rect(dock),
      attnRing: !!pane?.querySelector('.pane-attn'),
      strips: document.querySelectorAll('.strip').length,
      sbBars: document.querySelectorAll('.sb-bar, .sb-pending-list').length,
      pageDots: document.querySelectorAll('.page-asks').length,
      popOpen: !!pop,
      popText: pop?.innerText ?? '',
      popRect: rect(pop),
      popItems: pop ? pop.querySelectorAll('.tab-notice-item').length : 0,
      popButtons: pop ? [...pop.querySelectorAll('.tn-actions button')].map((b) => b.textContent.trim()) : [],
      popNonKitButtons: pop ? pop.querySelectorAll('.tn-actions button:not(.kit-key)').length : 0,
      popNestedBoxes: pop
        ? [...pop.querySelectorAll('*')].filter((el) => {
            if (el.matches('button, button *, svg, svg *')) return false;
            const cs = getComputedStyle(el);
            const hasFullBorder =
              parseFloat(cs.borderTopWidth) > 0 &&
              parseFloat(cs.borderBottomWidth) > 0 &&
              parseFloat(cs.borderLeftWidth) > 0 &&
              parseFloat(cs.borderRightWidth) > 0;
            const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
            return hasFullBorder || hasShadow;
          }).length
        : 0,
      rowText,
      rowWords,
      rowTint,
    };
  }, tabId);
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

const SCREEN_AGENT = [
  '\x1b[38;5;209m✻\x1b[0m \x1b[1mClaude Code\x1b[0m \x1b[2mv2.1.326 · ~/projects/rehearsal\x1b[0m',
  '',
  '\x1b[2m>\x1b[0m \x1b[1mRefactor the auth token refresh so sessions stay signed in across reloads.\x1b[0m',
  '',
  '\x1b[32m●\x1b[0m \x1b[1mUpdate\x1b[0m(src/auth/refresh.ts)',
  '  \x1b[2m⎿  Updated with 42 additions and 11 removals\x1b[0m',
  '\x1b[32m●\x1b[0m \x1b[1mBash\x1b[0m(npm test -- auth)',
  '  \x1b[2m⎿\x1b[0m  \x1b[32m✓\x1b[0m refresh.test.ts \x1b[2m(12 tests) 184ms\x1b[0m',
  '     Tests  \x1b[1;32m12 passed\x1b[0m \x1b[2m(12)\x1b[0m',
  '',
  'Ready for review.',
].join('\r\n');

const SCREEN_SHELL = [
  '\x1b[34mrehearsal\x1b[0m \x1b[35mmain\x1b[0m \x1b[32m❯\x1b[0m git status -sb',
  '\x1b[32m## main\x1b[0m...\x1b[31morigin/main\x1b[0m',
  ' \x1b[31mM\x1b[0m src/auth/refresh.ts',
  '\x1b[34mrehearsal\x1b[0m \x1b[35mmain\x1b[0m \x1b[32m❯\x1b[0m ',
].join('\r\n');

function makeAgent(id, signedIn = true, now = Date.UTC(2026, 11, 17, 12, 0, 0)) {
  return {
    id,
    name: id === 'claude' ? 'Claude Code' : 'Codex',
    program: id,
    supported: true,
    own: false,
    note: null,
    checks: true,
    options: [],
    stale: false,
    rev: 5,
    checked: now,
    installed: true,
    version: id === 'claude' ? '2.1.326' : '0.169.0',
    signed_in: signedIn,
    identity: signedIn ? 'dev@example.com' : null,
    events: true,
    resume: true,
  };
}

function makeBaseRecords(extra = {}) {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const project = {
    id: 'p1',
    rev: 1,
    name: 'Rehearsal',
    folder: '/Users/dev/rehearsal',
    kind: 'folder',
    color: '#7aa2f7',
    git: true,
    isolate: 'busy',
    open: true,
    available: true,
  };
  const agents = [makeAgent('claude', true, now), makeAgent('codex', true, now)];
  const terminals = extra.terminals || [
    { id: 't-agent', rev: 1, project_id: 'p1', kind: 'agent', title: 'Refactor auth flow', agent: 'claude', cwd: '', argv: ['claude'], cols: 100, rows: 30, state: 'running', exit: null },
    { id: 't-shell', rev: 1, project_id: 'p1', kind: 'shell', title: 'zsh', cwd: '', argv: [], cols: 100, rows: 30, state: 'running', exit: null },
  ];
  const thoughts = extra.thoughts || [
    {
      id: 'th-1', rev: 1, text: 'Refactor auth flow', strokes: [], source: 'typed', mode: 'ask',
      phase: 'working', status: 'working', reason: null, live: true, project_id: 'p1', session_id: 's-agent',
      brief: 'Refactor auth flow', route: null, placed: 'picked', agent: 'claude', model: null,
      workdir: null, hold_until: null, read: true, created: now - 60_000, updated: now,
    },
  ];
  const sessions = extra.sessions || [
    { id: 's-agent', rev: 1, project_id: 'p1', terminal_id: 't-agent', agent: 'claude', adopted: false, state: 'working', thought_id: 'th-1', turn: 1, resume: null, name: null, named_at: null, model: null, cwd: '', exit: null, error: null, activity: [] },
  ];
  const layouts = extra.layouts || [
    {
      id: 'p1',
      rev: 1,
      tree: {
        tree: { id: 'pane-1', tabs: ['t-agent', 't-shell'], active: 't-agent' },
        selected: 'pane-1',
        focus: false,
        background: [],
        sizes: {},
      },
    },
  ];
  const screens = Object.fromEntries(terminals.map((t) => [t.id, t.kind === 'shell' ? SCREEN_SHELL : SCREEN_AGENT]));
  return {
    projects: [project],
    agents,
    terminals,
    sessions,
    thoughts,
    results: [],
    questions: [],
    devices: [],
    layouts,
    glance: { rev: 1, working: 0, needs_you: 0, done: 0, failed: 0, question: null, retiring: false, usage: 0 },
    screens,
    prefs: [{ id: 'motion_ambient', value: 'still', rev: 1 }],
    ...extra,
  };
}

/** Asserts the core Option C invariants for one tab notice state, opens its detail popover, checks content, and optionally takes a screenshot. */
async function assertNoticeCase(page, tabId, base, spec) {
  await settle(page);
  const before = await measureTab(page, tabId);
  assert.equal(before.strips, 0, `${spec.name}: no .strip anywhere`);
  assert.equal(before.sbBars, 0, `${spec.name}: no .sb-bar or .sb-pending-list anywhere`);
  assert.equal(before.pageDots, 0, `${spec.name}: no .page-asks dot anywhere`);
  if (base.surface) assertFixedRect(before.surface, base.surface, `${spec.name} terminal surface`);
  if (base.cols !== null) assert.equal(before.cols, base.cols, `${spec.name} cols unchanged`);
  if (base.rows !== null) assert.equal(before.rows, base.rows, `${spec.name} rows unchanged`);
  assert.equal(before.machine, base.machine, spec.name + ' compares the same machine label');
  assertFixedRect(before.tabw, base.tabw, `${spec.name} tab width unchanged`);
  assert.equal(before.keyLabel, spec.key, `${spec.name} tab key label`);
  assert.equal(before.keyCut, false, `${spec.name} tab key text must not truncate`);
  if (spec.tone) assert.equal(before.keyTone, spec.tone, `${spec.name} tab key tone`);
  if (spec.failed) assert.equal(before.tabFailed, true, `${spec.name} tab failed state`);
  if (spec.attn !== undefined) assert.equal(before.attnRing, spec.attn, `${spec.name} attention ring`);
  if (spec.sidebar) {
    assert.ok(
      before.rowWords.includes(spec.sidebar) || before.rowText.includes(spec.sidebar),
      `${spec.name} sidebar words: expected "${spec.sidebar}", got rowWords="${before.rowWords}" rowText="${before.rowText}"`,
    );
  }
  if (spec.sidebarTint) {
    assert.equal(before.rowTint, spec.sidebarTint, `${spec.name} sidebar tint`);
  }

  // Open detail popover with one click on the tab key.
  await page.locator(`.tab[data-id="${tabId}"]`).locator('..').locator('.tab-key').click();
  await settle(page);
  const openState = await measureTab(page, tabId);
  assert.equal(openState.popOpen, true, `${spec.name}: detail popover opens on one press`);
  assert.equal(openState.strips, 0, `${spec.name}: still no .strip when open`);
  assert.equal(openState.popNonKitButtons, 0, `${spec.name}: all detail actions use .kit-key`);
  assert.equal(openState.popNestedBoxes, 0, `${spec.name}: flat detail popover has no nested boxes`);
  if (base.surface) assertFixedRect(openState.surface, base.surface, `${spec.name} surface open`);
  if (base.cols !== null) assert.equal(openState.cols, base.cols, `${spec.name} cols open`);
  if (base.rows !== null) assert.equal(openState.rows, base.rows, `${spec.name} rows open`);
  assertFixedRect(openState.tabw, before.tabw, `${spec.name} tab width open`);

  for (const needle of spec.words || []) {
    assert.ok(
      openState.popText.includes(needle),
      `${spec.name}: detail missing "${needle}". Got:\n${openState.popText}`,
    );
  }
  if (spec.actions) {
    for (const act of spec.actions) {
      assert.ok(
        openState.popButtons.some((b) => b.includes(act)),
        `${spec.name}: detail missing action "${act}". Got: ${JSON.stringify(openState.popButtons)}`,
      );
    }
  }
  if (spec.noActions) {
    assert.equal(openState.popButtons.length, 0, `${spec.name}: expected no actions, got ${JSON.stringify(openState.popButtons)}`);
  }
  if (spec.shot) await shot(page, spec.shot);
  return openState;
}

async function closePopover(page) {
  await page.keyboard.press('Escape');
  await settle(page);
  const stillOpen = await page.evaluate(() => !!document.querySelector('.tab-notice-menu:popover-open'));
  assert.equal(stillOpen, false, 'Escape closes detail popover');
}

async function runResultsAndFailures(browser, url) {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const page = await open(browser, {
    label: 'workspace',
    url,
    dpr: 2,
    records: makeBaseRecords(),
    viewport: { width: 1220, height: 760 },
  });
  await workspaceReady(page);
  await settle(page);

  const agentBase = await measureTab(page, 't-agent');
  assert.ok(agentBase.cols > 20 && agentBase.rows > 10, `terminal mounted: ${agentBase.cols}x${agentBase.rows}`);
  assert.equal(agentBase.strips, 0, 'baseline has no .strip');

  // #01 Result ready (pending)
  await page.evaluate((ts) => {
    const th = {
      id: 'th-1', rev: 2, text: 'Refactor auth flow', strokes: [], source: 'typed', mode: 'ask',
      phase: 'done', status: 'done', reason: null, live: false, project_id: 'p1', session_id: 's-agent',
      brief: 'Refactor auth flow', route: null, placed: 'picked', agent: 'claude', model: null,
      workdir: { path: '/tmp/wt-auth', branch: 'a52/auth', destination: 'main', base: 'abc1234', left_out: false, changes: 'pending', files: 4, insertions: 82, deletions: 19, conflict_files: [] },
      hold_until: null, read: false, created: ts - 60_000, updated: ts,
    };
    const sess = { ...window.__ws.records.sessions.get('s-agent'), rev: 2, thought_id: 'th-1' };
    const res = { id: 'res-1', rev: 2, thought_id: 'th-1', session_id: 's-agent', turn: 1, kind: 'changes', summary: 'Split token refresh from session cookies and added unit coverage.' };
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'sessions', put: [sess] }, { c: 'thoughts', put: [th] }, { c: 'results', put: [res] }] });
  }, now);
  await assertNoticeCase(page, 't-agent', agentBase, {
    name: '#01 Result ready',
    key: 'Review changes',
    attn: false,
    words: ['Result', 'Split token refresh from session cookies'],
    actions: ['Discard', 'Review changes'],
    shot: '01-result-ready',
  });
  // Verify "Review changes" opens result:th-1 tab, then close it to return to t-agent
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Review changes' }).click();
  await settle(page);
  assert.equal(await page.evaluate(() => !!document.querySelector('.tabw.on .tab[data-id="result:th-1"]')), true, '#01 Review changes opens result:th-1 tab');
  await page.evaluate(() => window.__ws.command('close-tab'));
  await settle(page);
  // Verify "Discard" opens settle sheet
  await page.locator('.tab[data-id="t-agent"]').locator('..').locator('.tab-key').click();
  await settle(page);
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Discard' }).click();
  await settle(page);
  assert.equal(await page.evaluate(() => window.__ws.ui.sheet?.kind), 'settle', '#01 Discard opens settle sheet');
  await page.evaluate(() => window.__ws.dismiss());
  await settle(page);
  ok('#01 Result ready + Review changes + Discard actions');

  // #02 Changes kept
  await page.evaluate((ts) => {
    const prev = window.__ws.records.thoughts.get('th-1');
    const th = { ...prev, rev: 3, workdir: { ...prev.workdir, changes: 'kept', conflict_files: [] }, updated: ts };
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'thoughts', put: [th] }] });
  }, now);
  await assertNoticeCase(page, 't-agent', agentBase, {
    name: '#02 Changes kept',
    key: 'Changes kept',
    attn: false,
    words: ['Result', 'Kept', 'Split token refresh'],
    actions: ['Discard', 'Review changes'],
  });
  await closePopover(page);
  ok('#02 Result kept');

  // #03 Discarding
  await page.evaluate(() => {
    window.__ws.settling.set('th-1', { step: 'settling' });
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-agent', agentBase, {
    name: '#03 Discarding',
    key: 'Discarding…',
    attn: false,
    sidebar: 'Discarding…',
    words: ['Result', 'Discarding'],
    noActions: true,
  });
  await closePopover(page);
  ok('#03 Result discarding');

  // #07 Discard failed
  await page.evaluate(() => {
    window.__ws.settling.set('th-1', { step: 'said', why: 'Could not remove worktree: directory is in use.' });
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-agent', agentBase, {
    name: '#07 Discard failed',
    key: 'Discard failed',
    tone: 'failed',
    failed: true,
    sidebar: 'Discard failed',
    sidebarTint: 'failed',
    words: ['Could not remove worktree: directory is in use.'],
    actions: ['Discard', 'Review changes'],
    shot: '07-discard-failed',
  });
  await closePopover(page);
  ok('#07 Discard failed');

  // #04 Discarded
  await page.evaluate((ts) => {
    window.__ws.settling.delete('th-1');
    const prev = window.__ws.records.thoughts.get('th-1');
    const th = { ...prev, rev: 4, workdir: { ...prev.workdir, changes: 'discarded', conflict_files: [] }, updated: ts };
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'thoughts', put: [th] }] });
  }, now);
  const discState = await assertNoticeCase(page, 't-agent', agentBase, {
    name: '#04 Discarded',
    key: 'Discarded',
    attn: false,
    words: ['Result', 'Discarded'],
    actions: ['Review changes'],
  });
  assert.ok(!discState.popButtons.includes('Discard'), '#04 Discarded omits Discard button');
  await closePopover(page);
  ok('#04 Result discarded');

  // #05 Ended without outcome (unheard: agent with events: false)
  await page.evaluate((ts) => {
    const prev = window.__ws.records.thoughts.get('th-1');
    const claude = { ...window.__ws.records.agents.get('claude'), rev: 6, events: false };
    const th = { ...prev, rev: 5, status: 'done', phase: 'done', reason: null, workdir: { ...prev.workdir, changes: 'pending', files: 2, insertions: 10, deletions: 3, conflict_files: [] }, updated: ts };
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'agents', put: [claude] }, { c: 'thoughts', put: [th] }, { c: 'results', del: ['res-1'] }] });
  }, now);
  await assertNoticeCase(page, 't-agent', agentBase, {
    name: '#05 Ended without outcome',
    key: 'No outcome',
    attn: false,
    words: ['Result', 'ended without reporting an outcome'],
    actions: ['Discard', 'Review changes'],
  });
  await closePopover(page);
  await page.evaluate(() => {
    const claude = { ...window.__ws.records.agents.get('claude'), rev: 7, events: true };
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'agents', put: [claude] }] });
  });
  ok('#05 Ended without outcome');

  // #06 Merge conflict
  await page.evaluate((ts) => {
    const prev = window.__ws.records.thoughts.get('th-1');
    const th = { ...prev, rev: 6, status: 'done', phase: 'done', reason: null, workdir: { ...prev.workdir, changes: 'pending', files: 2, insertions: 10, deletions: 3, conflict_files: ['src/auth.ts'] }, updated: ts };
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'thoughts', put: [th] }] });
  }, now);
  await assertNoticeCase(page, 't-agent', agentBase, {
    name: '#06 Merge conflict',
    key: 'Merge conflict',
    tone: 'failed',
    failed: true,
    sidebar: 'Merge conflict',
    sidebarTint: 'failed',
    words: ['src/auth.ts'],
    actions: ['Discard', 'Review changes'],
    shot: '06-merge-conflict',
  });
  await closePopover(page);
  // Clear workdir back to baseline and verify size unchanged
  await page.evaluate((ts) => {
    const prev = window.__ws.records.thoughts.get('th-1');
    const th = { ...prev, rev: 7, status: 'working', phase: 'working', live: true, workdir: null, updated: ts };
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'thoughts', put: [th] }] });
  }, now);
  await settle(page);
  const afterResults = await measureTab(page, 't-agent');
  assertFixedRect(afterResults.surface, agentBase.surface, 'after results surface');
  assertFixedRect(afterResults.tabw, agentBase.tabw, 'after results tab width');
  assert.equal(afterResults.cols, agentBase.cols, 'after results cols');
  assert.equal(afterResults.rows, agentBase.rows, 'after results rows');
  ok('#06 Merge conflict + restore invariants');

  // #56 Terminal open error (on narrow 120px shell tab t-shell!)
  await page.locator('.tab[data-id="t-shell"]').click();
  await settle(page);
  const shellBase = await measureTab(page, 't-shell');
  near(shellBase.tabw.width, 120, 'short shell tab starts at 120px');

  await page.evaluate(() => {
    window.__ws.ui.openErrors.set('t-shell', 'spawn /bin/zsh: permission denied');
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-shell', shellBase, {
    name: '#56 Terminal open error',
    key: 'Open failed',
    tone: 'failed',
    failed: true,
    words: ['Align52 could not open a terminal in Rehearsal.', 'spawn /bin/zsh: permission denied'],
    actions: ['Open terminal again'],
    shot: '56-open-failed',
  });
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Open terminal again' }).click();
  await settle(page);
  await page.evaluate(() => { window.__ws.ui.openErrors.delete('t-shell'); window.__ws.redraw(); });
  await settle(page);
  ok('#56 Terminal unavailable on 120px tab');

  // #57 Pane limit
  await page.evaluate(() => {
    window.__ws.ui.full.set('t-shell', true);
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-shell', shellBase, {
    name: '#57 Pane limit',
    key: 'Pane limit',
    tone: 'failed',
    failed: true,
    words: ['already open in the maximum number of panes', 'Close a view'],
    actions: ['Try again'],
    shot: '57-pane-limit',
  });
  await closePopover(page);
  await page.evaluate(() => { window.__ws.ui.full.delete('t-shell'); window.__ws.redraw(); });
  await settle(page);
  ok('#57 Pane limit');

  // #58 Preview refused
  await page.evaluate(() => {
    window.__ws.ui.refused.set('t-shell', { target: '/etc/hosts', said: 'That file lies outside this project.', cwd: '/Users/dev/rehearsal' });
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-shell', shellBase, {
    name: '#58 Preview refused',
    key: 'Preview failed',
    tone: 'failed',
    failed: true,
    words: ['Align52 could not preview /etc/hosts.', 'That file lies outside this project.'],
    actions: ['Open /etc/hosts', 'Dismiss'],
    shot: '58-preview-refused',
  });
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Dismiss' }).click();
  await settle(page);
  assert.equal(await page.evaluate(() => window.__ws.ui.refused.has('t-shell')), false, '#58 Dismiss clears refused');
  ok('#58 Preview refused + Dismiss');

  // #20, #21, #22 Sandbox requested (no network / providers / full network)
  await page.locator('.tab[data-id="t-agent"]').click();
  await settle(page);
  for (const [idx, [num, net, netText, shotName]] of [
    ['#20', 'none', 'No network', null],
    ['#21', 'providers', 'Model providers only', '21-sandbox-ask'],
    ['#22', 'full', 'Full network', null],
  ].entries()) {
    await page.evaluate(({ id, net }) => {
      const prev = window.__ws.records.sessions.get('s-agent');
      const sess = { ...prev, rev: (prev.rev || 1) + 1, sandbox_ask: { id, network: net } };
      window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'sessions', put: [sess] }] });
    }, { id: `ask-${idx + 1}`, net });
    await assertNoticeCase(page, 't-agent', agentBase, {
      name: `${num} Sandbox requested (${net})`,
      key: 'Review sandbox',
      tone: 'asks',
      attn: true,
      sidebar: 'Asks sandbox',
      sidebarTint: 'waits',
      words: ['Claude Code asks for a sandbox for Rehearsal', netText, ...(net === 'full' ? ['send your sandbox sign-in anywhere'] : [])],
      actions: ['Open the sandbox', 'No sandbox'],
      shot: shotName,
    });
    // Ensure approving key is NOT on the tab itself
    const tabHasOpen = await page.evaluate(() =>
      document.querySelector('.tab[data-id="t-agent"]')?.parentElement?.querySelector('.tab-key')?.textContent?.includes('Open the sandbox'),
    );
    assert.equal(tabHasOpen, false, `${num}: approving key lives only in detail`);
    await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'No sandbox' }).click();
    await settle(page);
    ok(`${num} Sandbox requested (${net}) + network warning + No sandbox`);
  }

  assert.deepEqual(page.errors, [], `No console/page errors: ${page.errors.join('; ')}`);
  await page.context().close();
}

async function runCountdowns(browser, url) {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const page = await open(browser, {
    label: 'workspace',
    url,
    dpr: 2,
    clock: true,
    records: makeBaseRecords({
      terminals: [
        { id: 't-agent', rev: 1, project_id: 'p1', kind: 'agent', title: 'Refactor auth flow', agent: 'claude', cwd: '', argv: ['claude'], cols: 100, rows: 30, state: 'running', exit: null },
        { id: 't-shell', rev: 1, project_id: 'p1', kind: 'shell', title: 'zsh', cwd: '', argv: [], cols: 100, rows: 30, state: 'running', exit: null },
        { id: 't-bg', rev: 1, project_id: 'p1', kind: 'shell', title: 'dev watcher', cwd: '', argv: [], cols: 100, rows: 30, state: 'running', exit: null },
      ],
      layouts: [
        {
          id: 'p1',
          rev: 1,
          tree: {
            tree: { id: 'pane-1', tabs: ['t-agent', 't-shell'], active: 't-agent' },
            selected: 'pane-1',
            focus: false,
            background: ['t-bg'],
            sizes: {},
          },
        },
      ],
    }),
    viewport: { width: 1220, height: 760 },
  });
  await page.clock.runFor(600);
  await workspaceReady(page);
  await page.clock.runFor(100);

  const base = await measureTab(page, 't-agent');

  // #08 Close running terminal — directly pressable Undo for full 10s, driven via fake clock (zero wall-clock sleep)
  await page.evaluate(() => {
    const deadline = Date.now() + 10_000;
    window.__ws.countdowns.set('t-agent', {
      request: { kind: 'close-tab', project: 'p1', id: 't-agent', runs: { state: 'busy', what: ['npm test'] } },
      deadline,
      phase: 'countdown',
      timer: setTimeout(() => {}, 10_000),
    });
    window.__ws.redraw();
  });
  await page.clock.runFor(50);

  for (const [stepMs, expectedSec] of [[0, '10'], [1000, '9'], [4000, '5'], [4000, '1']]) {
    if (stepMs) await page.clock.runFor(stepMs);
    const snap = await measureTab(page, 't-agent');
    assert.equal(snap.strips, 0, `#08 no .strip at ${expectedSec}s`);
    assertFixedRect(snap.surface, base.surface, `#08 surface at ${expectedSec}s`);
    assertFixedRect(snap.tabw, base.tabw, `#08 tab width at ${expectedSec}s`);
    assert.equal(snap.cols, base.cols, `#08 cols at ${expectedSec}s`);
    assert.equal(snap.rows, base.rows, `#08 rows at ${expectedSec}s`);
    const undoText = await page.locator('.tabw[data-surface=terminal] .ending-tab .undo-tab').textContent();
    assert.ok(undoText.includes('Undo') && undoText.includes(expectedSec), `#08 Undo shows ${expectedSec}s, got "${undoText}"`);
    assert.equal(await page.locator('.tab-notice-menu:popover-open').count(), 0, '#08 Undo needs no popover');
    if (expectedSec === '9') await shot(page, '08-undo-tab');
  }
  // Directly click Undo on the tab at 1s remaining!
  await page.locator('.ending-tab .undo-tab').click();
  await page.clock.runFor(200);
  assert.equal(await page.locator('.ending-tab').count(), 0, '#08 Undo cancelled countdown directly');
  const restored = await measureTab(page, 't-agent');
  assertFixedRect(restored.surface, base.surface, '#08 restored surface');
  assertFixedRect(restored.tabw, base.tabw, '#08 restored tab width');
  ok('#08/#10/#11 In-tab Undo directly pressable for all 10s without changing terminal size');

  // #09/#12 Background & project countdown in title bar (.window-endings), never shrinking terminal
  await page.evaluate(() => {
    window.__ws.countdowns.set('p1', {
      request: { kind: 'close-workspace', project: 'p1', busy: [{ id: 't-bg', runs: { state: 'busy', what: ['vite'] } }] },
      deadline: Date.now() + 10_000,
      phase: 'countdown',
      timer: setTimeout(() => {}, 10_000),
    });
    window.__ws.redraw();
  });
  await page.clock.runFor(50);
  const bgSnap = await measureTab(page, 't-agent');
  assert.equal(bgSnap.strips, 0, '#12 no .strip');
  assertFixedRect(bgSnap.surface, base.surface, '#12 surface unchanged');
  assert.equal(bgSnap.cols, base.cols, '#12 cols unchanged');
  assert.equal(bgSnap.rows, base.rows, '#12 rows unchanged');
  assert.ok((await page.locator('.window-endings .ending-row').textContent()).includes('Close Rehearsal'), '#12 title bar shows project countdown');
  await shot(page, '12-titlebar-countdown');
  await page.locator('.window-endings .ending-row button', { hasText: 'Undo' }).click();
  await page.clock.runFor(50);
  ok('#09/#12 Background & project countdown in title bar');

  // #13 Failure to end in tab
  await page.evaluate(() => {
    window.__ws.countdowns.set('t-agent', {
      request: { kind: 'stop', project: 'p1', id: 't-agent', runs: { state: 'busy', what: ['claude'] } },
      deadline: Date.now(),
      phase: 'failed',
      reason: 'Could not stop process (EPERM)',
    });
    window.__ws.redraw();
  });
  await page.clock.runFor(50);
  const failSnap = await measureTab(page, 't-agent');
  assertFixedRect(failSnap.surface, base.surface, '#13 failed end surface unchanged');
  assertFixedRect(failSnap.tabw, base.tabw, '#13 failed end tab width unchanged');
  assert.ok(failSnap.rowWords.includes('Stop failed'), `#13 sidebar shows Stop failed, got "${failSnap.rowWords}"`);
  assert.equal(failSnap.rowTint, 'failed', '#13 sidebar tint failed');
  await page.locator('.ending-tab .undo-tab').click();
  await page.clock.runFor(50);
  ok('#13 Failed ending stays in tab with sidebar failure words');

  assert.deepEqual(page.errors, [], `Countdown errors: ${page.errors.join('; ')}`);
  await page.context().close();
}

async function runSandboxAndRemote(browser, url) {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  const sbId = 'sb-1';
  const envId = 'env-1';
  const wslId = 'env-wsl';
  const records = makeBaseRecords({
    resizeEcho:true,
    environments: [
      {
        id: sbId, name: 'Sandbox', state: 'online', sandbox: true,
        sandbox_project_id: 'p1', sandbox_image: 'node:22-bookworm', sandbox_network: 'providers',
        hops: [{ kind: 'docker', container: 'a52-sb-1', runtime: 'docker' }],
      },
      {
        id: envId, name: 'dev-box', state: 'online', sandbox: false,
        hops: [{ kind: 'ssh', host: 'dev-box.internal', user: 'dev' }],
      },
      {
        id: wslId, name: 'Ubuntu', state: 'online', sandbox: false,
        hops: [{ kind: 'wsl', distro: 'Ubuntu' }],
      },
    ],
    sandboxes: [
      {
        id: sbId, name: 'Sandbox', project_id: 'p1', project_name: 'Rehearsal',
        image: 'node:22-bookworm', runtime: 'docker', network: 'providers',
        network_label: 'Model providers', container: 'a52-sb-1', state: 'running',
        refused_hosts: ['www.googleapis.com:443'],
        branch: 'a52/sb-1', left_out: false, files: 2, insertions: 24, deletions: 4,
        created: now - 90_000, agent: 'claude',
      },
    ],
    terminals: [
      { id: 't-sb', rev: 1, project_id: 'p1', kind: 'agent', title: 'Fix billing retry', agent: 'claude', cwd: '', argv: ['claude'], cols: 100, rows: 30, state: 'running', exit: null },
      { id: 't-rem', rev: 1, project_id: 'p1', kind: 'agent', title: 'Deploy worker', agent: 'claude', cwd: '', argv: ['claude'], cols: 100, rows: 30, state: 'running', exit: null },
      { id: 't-wsl', rev: 1, project_id: 'p1', kind: 'shell', title: 'WSL shell', cwd: '', argv: [], cols: 100, rows: 30, state: 'running', exit: null },
    ],
    sessions: [
      { id: 's-sb', rev: 1, project_id: 'p1', terminal_id: 't-sb', agent: 'claude', adopted: false, state: 'idle', thought_id: 'th-sb', turn: 1, resume: null, name: null, named_at: null, model: null, cwd: '', exit: null, error: null, activity: [] },
      { id: 's-rem', rev: 1, project_id: 'p1', terminal_id: 't-rem', agent: 'claude', adopted: false, state: 'idle', thought_id: 'th-rem', turn: 1, resume: null, name: null, named_at: null, model: null, cwd: '', exit: null, error: null, activity: [] },
    ],
    thoughts: [
      {
        id: 'th-sb', rev: 1, text: 'Fix billing retry', strokes: [], source: 'typed', mode: 'ask',
        phase: 'done', status: 'done', reason: null, live: false, project_id: 'p1', session_id: 's-sb',
        brief: 'Fix billing retry', route: null, placed: 'picked', agent: 'claude', model: null,
        workdir: null, hold_until: null, read: true, created: now - 90_000, updated: now,
      },
      {
        id: 'th-rem', rev: 1, text: 'Deploy worker', strokes: [], source: 'typed', mode: 'ask',
        phase: 'done', status: 'done', reason: null, live: false, project_id: 'p1', session_id: 's-rem',
        brief: 'Deploy worker', route: null, placed: 'picked', agent: 'claude', model: null,
        workdir: null, hold_until: null, read: true, created: now - 80_000, updated: now,
      },
    ],
    layouts: [
      {
        id: 'p1',
        rev: 1,
        tree: {
          tree: { id: 'pane-1', tabs: ['t-sb', 't-rem', 't-wsl'], active: 't-sb' },
          selected: 'pane-1',
          focus: false,
          background: [],
          sizes: {},
        },
      },
    ],
  });

  const page = await open(browser, {
    label: 'workspace',
    url,
    dpr: 2,
    records,
    viewport: { width: 1220, height: 760 },
    init: () => {
      window.__remoteCalls = [];
      window.__remoteHost = (name, args) => {
        window.__remoteCalls.push({ name, args });
        if (name === 'host.environments_list') return { environments: window.__fake.records.environments ?? [] };
        if (name === 'host.sandbox_list') return { sandboxes: window.__fake.records.sandboxes ?? [] };
        if (name === 'host.environment_page_open') return { paste: window.__nextPagePaste ?? null };
        if (name === 'host.environment_pages_set') return { on: true, off: [args.target] };
        if (name === 'host.sandbox_end') {
          if (window.__failSandboxEnd) throw new Error('Docker daemon did not respond.');
          return {
            sandbox: {
              ...window.__fake.records.sandboxes[0],
              state: 'awaiting_settle',
              files: 2,
              insertions: 24,
              deletions: 4,
            },
          };
        }
        return null;
      };
    },
  });
  await workspaceReady(page);
  // Wait for the initial stream to take its pane size before saving the baseline.
  await page.waitForFunction(() => {
    const engine = __ws.engines.get('t-sb');
    const size = engine?.fit.proposeDimensions();
    return size && size.cols === engine.term.cols && size.rows === engine.term.rows;
  });
  // Bind tabs to their targets (sandbox, remote SSH, WSL)
  await page.evaluate(() => {
    const {records,envStore} = window.__ws;
    for (const [id,target] of [['t-sb','sb-1'],['t-rem','env-1'],['t-wsl','env-wsl']]) {
      envStore.tabTarget.set(id,target);
      const slice = records.forTarget(target);
      slice.terminals.set(id,{...records.terminals.get(id),target});
      for (const s of records.sessions.values()) if (s.terminal_id===id) {
        slice.sessions.set(s.id,{...s,target});
        slice.thoughts.set(s.thought_id,{...records.thoughts.get(s.thought_id),target});
      }
    }
    window.__ws.redraw();
  });
  await settle(page);

  const sbBase = await measureTab(page, 't-sb');

  // #14 Standing Sandbox key (no .sb-bar!)
  await assertNoticeCase(page, 't-sb', sbBase, {
    name: '#14 Standing Sandbox key',
    key: 'Sandbox',
    tone: 'tag',
    attn: false,
    words: ['Sandbox', 'Image', 'node:22-bookworm', 'Network', 'Model providers', 'Refused hosts', 'www.googleapis.com:443'],
    actions: ['End sandbox'],
    shot: '14-sandbox-key',
  });
  // Test #15 End sandbox failure (keeps detail informative & marks tab End failed)
  await page.evaluate(() => { window.__failSandboxEnd = true; });
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'End sandbox' }).click();
  await settle(page);
  const endFailState = await measureTab(page, 't-sb');
  assertFixedRect(endFailState.tabw, sbBase.tabw, '#15 failed tab');
  assert.equal(endFailState.keyLabel, 'End failed', '#15 end sandbox failure label');
  assert.equal(endFailState.keyTone, 'failed', '#15 end sandbox failure tone');
  assert.ok(endFailState.popText.includes('Docker daemon did not respond.'), '#15 end error shown');
  await closePopover(page);
  await page.evaluate(() => { window.__ws.sandboxEndState.delete('sb-1'); window.__failSandboxEnd = false; window.__ws.redraw(); });
  await settle(page);
  ok('#14/#15 Standing Sandbox key + End sandbox failure');

  assertFixedRect((await measureTab(page, 't-sb')).tabw, sbBase.tabw, '#15 closed tab');
  // #43 Sandbox temporary sign-in & #44 unready sign-in
  await page.evaluate(() => {
    window.__ws.signInStrips.tell('sb-1', {
      title: 'Your sign-in stays only in this sandbox',
      sub: 'Nothing from this session is kept after the sandbox ends.',
    });
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-sb', sbBase, {
    name: '#43 Temporary sign-in',
    key: 'Temporary sign-in',
    tone: 'done',
    attn: false,
    words: ['Your sign-in stays only in this sandbox', 'Nothing from this session is kept'],
    shot: '43-temp-signin',
  });
  await closePopover(page);
  await page.evaluate(() => {
    window.__ws.signInStrips.tell('sb-1', {
      why: 'unready',
      title: 'Sign-in could not be prepared for this sandbox',
      sub: 'Sign in inside the terminal instead.',
    });
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-sb', sbBase, {
    name: '#44 Sign-in unready',
    key: 'Sign-in unready',
    tone: 'asks',
    attn: false,
    words: ['Sign-in could not be prepared for this sandbox'],
  });
  await closePopover(page);
  await page.evaluate(() => { window.__ws.signInStrips.drop('sb-1'); window.__ws.redraw(); });
  await settle(page);
  ok('#43/#44 Sandbox temporary & unready sign-in');

  // #16 Unsettled sandbox with hidden sidebar, #17/#18/#19 Low-disk / unreadable / below-floor stops
  for (const [num, stopReason, lowBytes, hideSidebar, expectedKey, expectedSidebar, shotName] of [
    ['#16', null, null, true, 'Review sandbox', null, null],
    ['#17', 'Stopped because this computer had less than 5 GB free.', null, false, 'Sandbox stopped', 'Halted', '17-sandbox-stopped'],
    ['#18', 'Stopped because free space could not be read.', null, false, 'Sandbox stopped', 'Halted', null],
    ['#19', null, 48_000_000, false, 'Sandbox stopped', 'Halted', null],
  ]) {
    if (hideSidebar) {
      await page.evaluate(() => window.__ws.command('sidebar'));
      await settle(page);
    }
    const curBase = hideSidebar ? await measureTab(page, 't-sb') : sbBase;
    await page.evaluate(({ stopReason, lowBytes }) => {
      window.__ws.sandboxStore.setSandboxes([
        {
          ...window.__fake.records.sandboxes[0],
          id: 'sb-stopped',
          name: 'Auth trial',
          state: 'awaiting_settle',
          stop_reason: stopReason,
          low_disk_discard_bytes: lowBytes,
        },
        window.__fake.records.sandboxes[0],
      ]);
      window.__ws.redraw();
    }, { stopReason, lowBytes });
    await settle(page);
    await assertNoticeCase(page, 't-sb', curBase, {
      name: `${num} Pending/stopped sandbox`,
      key: expectedKey,
      failed: !hideSidebar,
      words: ['Auth trial', ...(stopReason ? [stopReason] : []), ...(lowBytes ? ['Below the disk floor after recovery'] : [])],
      actions: ['Review sandbox diff'],
      shot: shotName,
    });
    if (expectedSidebar) {
      const sbRowWords = await page.locator('.sb-srow[data-sandbox="sb-stopped"] .sb-state').textContent();
      assert.equal(sbRowWords.trim(), expectedSidebar, `${num} sandbox sidebar row says "${expectedSidebar}"`);
      const state = page.locator('.sb-srow[data-sandbox="sb-stopped"] .sb-state');
      assert.equal(await state.getAttribute('title'), stopReason || 'The sandbox stopped because disk space is low');
      const sbRowTint = await state.getAttribute('data-tint');
      assert.equal(sbRowTint, 'failed', `${num} sandbox sidebar row failed tint`);
    }
    await closePopover(page);
    if (hideSidebar) await page.evaluate(() => window.__ws.command('sidebar'));
    await page.evaluate(() => {
      window.__ws.sandboxStore.setSandboxes([window.__fake.records.sandboxes[0]]);
      window.__ws.redraw();
    });
    await settle(page);
    ok(`${num} Sandbox pending/stopped state`);
  }

  // Multi-message stacking on t-sb: Standing Sandbox + Result ready + Page ask (3 notices -> 1 key "Review page")
  await page.evaluate((ts) => {
    const th = {
      id: 'th-sb', rev: 2, text: 'Fix billing retry', strokes: [], source: 'typed', mode: 'ask',
      phase: 'done', status: 'done', reason: null, live: false, project_id: 'p1', session_id: 's-sb',
      brief: 'Fix billing retry', route: null, placed: 'picked', agent: 'claude', model: null,
      workdir: { path: '/tmp/wt-bill', branch: 'a52/bill', destination: 'main', base: 'abc1234', left_out: false, changes: 'pending', files: 2, insertions: 24, deletions: 4, conflict_files: [] },
      hold_until: null, read: false, created: ts - 30_000, updated: ts,
    };
    const sess = { ...window.__ws.records.sessions.get('s-sb'), rev: 2, thought_id: 'th-sb' };
    const sandbox = window.__ws.records.forTarget('sb-1');
    sandbox.sessions.set(sess.id,{...sess,target:'sb-1'});
    sandbox.thoughts.set(th.id,{...th,target:'sb-1'});
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'sessions', put: [sess] }, { c: 'thoughts', put: [th] }] });
    window.__fake.emit({
      target: 'sb-1', terminal: 't-sb', environment: 'Sandbox', sandbox: true,
      kind: 'asks', ask: 'ask-stack', why: 'sandbox', host: 'claude.ai', signin: 'Claude Code',
    }, 'environment_page');
  }, now);
  const stackState = await assertNoticeCase(page, 't-sb', sbBase, {
    name: 'Multi-message stack (page + result + sandbox)',
    key: 'Review page',
    tone: 'asks',
    attn: true,
    words: ['claude.ai', 'Align52 cannot tell Claude Code from another program', 'Result', 'node:22-bookworm'],
    actions: ['Open in my browser', 'Review changes', 'End sandbox'],
    shot: 'multi-notice-stack',
  });
  assert.equal(stackState.popItems, 3, 'detail lists all 3 waiting notices on one calm surface');
  await closePopover(page);
  // Clean up stacked notices
  await page.evaluate((ts) => {
    const prev = window.__ws.records.thoughts.get('th-sb');
    window.__ws.records.forTarget('sb-1').thoughts.set(prev.id,{...prev,rev:3,target:'sb-1',workdir:null,updated:ts});
    window.__fake.push({ t: 'change', rev: window.__fake.nextRev(), sets: [{ c: 'thoughts', put: [{ ...prev, rev: 3, workdir: null, updated: ts }] }] });
    window.__ws.pageStrips.drop('sb-1/t-sb');
    window.__ws.redraw();
  }, now);
  await settle(page);
  ok('Multi-message stacking shows single most urgent key and lists all 3 in detail');

  // Switch to remote tab t-rem for browser page cases (#23-#36), sign-in (#37-#42), install (#47-#49), bring (#50-#55)
  await page.locator('.tab[data-id="t-rem"]').click();
  await settle(page);
  const remBase = await measureTab(page, 't-rem');

  // #23-#29 Browser page asks (behind, sandbox, port-busy direct, port-busy end wait, carry, off)
  const pageCases = [
    {
      name: '#23 Page asks (behind)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'asks', ask: 'p23', why: 'behind', host: 'github.com' },
      key: 'Review page', attn: true, sidebar: 'Opens github.com', sidebarTint: 'waits',
      words: ['A program on dev-box wants to open github.com', 'not in front'],
      actions: ['Open in my browser', 'Close'],
      shot: '23-page-ask',
    },
    {
      name: '#24 Page asks (sandbox plain)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'Sandbox', sandbox: true, kind: 'asks', ask: 'p24', why: 'sandbox', host: 'example.com' },
      key: 'Review page', attn: true, sidebar: 'Opens example.com', sidebarTint: 'waits',
      words: ['A program in Sandbox wants to open example.com', 'never opens a page by itself'],
      actions: ['Open in my browser', 'Close'],
      shot: '24-sandbox-page-ask',
    },
    {
      name: '#25 Page asks (sandbox sign-in warning)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'Sandbox', sandbox: true, kind: 'asks', ask: 'p25', why: 'sandbox', host: 'claude.ai', signin: 'Claude Code', logout: 'in claude.ai Settings › Account' },
      key: 'Review page', attn: true, sidebar: 'Opens claude.ai', sidebarTint: 'waits',
      words: ['A program in Sandbox wants to open claude.ai', 'Align52 cannot tell Claude Code from another program', 'in claude.ai Settings › Account'],
      actions: ['Open in my browser', 'Close'],
    },
    {
      name: '#26 Port busy (direct, no key)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'asks', ask: 'p26', why: 'port', direct: true, takes: false, port: 8443, holder: 'Ubuntu', host: 'auth.example.com' },
      key: 'Port in use', attn: true, sidebar: 'Port in use', sidebarTint: 'waits',
      words: ['port 8443', 'Ubuntu', 'Finish or stop it there'],
      actions: ['Close'],
      shot: '26-port-busy',
    },
    {
      name: '#27 Port busy (end other wait and open)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'asks', ask: 'p27', why: 'port', port: 8443, holder: 'staging', host: 'auth.example.com' },
      key: 'Review page', attn: true, sidebar: 'Opens auth.example.com', sidebarTint: 'waits',
      words: ['port 8443', 'staging', 'Ends the wait'],
      actions: ['End that wait and open', 'Close'],
    },
    {
      name: '#28 Page asks (carry answer)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'asks', ask: 'p28', why: 'carry', port: 54545, back: '/callback', host: 'login.example.com' },
      key: 'Review page', attn: true, sidebar: 'Opens login.example.com', sidebarTint: 'waits',
      words: ['port 54545', '/callback', 'without your browser’s cookies'],
      actions: ['Open in my browser', 'Close'],
    },
    {
      name: '#29 Page asks (auto-open off)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'asks', ask: 'p29', why: 'off', host: 'docs.example.com' },
      key: 'Review page', attn: true, sidebar: 'Opens docs.example.com', sidebarTint: 'waits',
      words: ['opening pages from dev-box is switched off'],
      actions: ['Open in my browser', 'Close'],
    },
    {
      name: '#30 Page held (not https)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'held', address: 'http://192.168.1.4/admin', not_https: true, local: true },
      key: 'Page held', attn: false,
      words: ['Not opened: http://192.168.1.4/admin', 'not https and points into the local network'],
      actions: ['Copy address'],
      shot: '30-page-held',
    },
    {
      name: '#31 Page opened',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'opened', host: 'github.com' },
      key: 'Page opened', attn: false,
      words: ['Opened github.com in your browser'],
      actions: ['Stop opening pages from dev-box'],
    },
    {
      name: '#32 Page opened (paste code)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'opened', host: 'auth.example.com', paste: { port: 8443, taken: true } },
      key: 'Paste code', attn: true, sidebar: 'Paste code', sidebarTint: 'waits',
      words: ['Opened auth.example.com in your browser', 'another program on this computer holds port 8443', 'paste it into the session'],
      actions: ['Stop opening pages from dev-box', 'Close'],
      shot: '32-paste-code',
    },
    {
      name: '#33 Page opened (sandbox sign-in)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'Sandbox', sandbox: true, kind: 'opened', host: 'claude.ai', signin: 'Claude Code' },
      key: 'Page opened', attn: false,
      words: ['Opened claude.ai in your browser', 'its answer goes to the program in Sandbox'],
      noActions: true,
    },
    {
      name: '#34 Page opened (sandbox offline)',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'Sandbox', sandbox: true, kind: 'opened', host: 'claude.ai', offline: 'Claude Code', paste: { port: 0, taken: false, sandbox: true } },
      key: 'No network', attn: false,
      words: ['which has no network', 'cannot finish there'],
      noActions: true,
    },
    {
      name: '#35 Answer unreached',
      payload: { target: 'env-1', terminal: 't-rem', environment: 'dev-box', kind: 'unreached', host: 'auth.example.com', port: 8443, unreached: 'silent' },
      key: 'Answer lost', tone: 'failed', failed: true, attn: true, sidebar: 'Answer lost', sidebarTint: 'failed',
      words: ['The answer from auth.example.com did not reach dev-box', 'Nothing on dev-box took the answer on port 8443'],
      actions: ['Close'],
      shot: '35-answer-lost',
    },
  ];

  for (const pc of pageCases) {
    await page.evaluate((payload) => {
      window.__fake.emit(payload, 'environment_page');
    }, pc.payload);
    await assertNoticeCase(page, 't-rem', remBase, pc);
    // Test specific actions on key cases
    if (pc.name.startsWith('#23')) {
      // Closing keeps sidebar row waiting and clicking sidebar row reopens it!
      await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Close' }).click();
      await settle(page);
      const afterClose = await measureTab(page, 't-rem');
      assert.equal(afterClose.keyLabel, null, '#23 Close hides tab key');
      assert.ok(afterClose.rowWords.includes('Opens github.com'), '#23 sidebar keeps waiting words after Close');
      await page.locator('.srow[data-id="t-rem"] button.row.s').click();
      await settle(page);
      assert.equal((await measureTab(page, 't-rem')).keyLabel, 'Review page', '#23 clicking sidebar row brings Review page back');
      // Now press Open in my browser
      await page.locator('.tab[data-id="t-rem"]').locator('..').locator('.tab-key').click();
      await settle(page);
      await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Open in my browser' }).click();
      await settle(page);
      const calledOpen = await page.evaluate(() => window.__remoteCalls.some((c) => c.name === 'host.environment_page_open' && c.args.ask === 'p23'));
      assert.equal(calledOpen, true, '#23 Open in my browser calls host.environment_page_open');
    } else if (pc.name.startsWith('#30')) {
      await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Copy address' }).click();
      await settle(page);
      assert.equal(await page.evaluate(() => window.__fake.clipboard), 'http://192.168.1.4/admin', '#30 Copy address copies full URL');
      await closePopover(page);
    } else if (pc.name.startsWith('#31')) {
      // Clicking "Stop opening pages from dev-box" transitions to #36 Auto-open off!
      await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Stop opening pages from dev-box' }).click();
      await settle(page);
      const stoppedState = await measureTab(page, 't-rem');
      assert.equal(stoppedState.keyLabel, 'Auto-open off', '#36 Stop opening transitions to Auto-open off');
      assert.ok(stoppedState.popText.includes('Settings › Agents turns this back on.'), '#36 detail explains Settings › Agents');
      await closePopover(page);
    } else {
      await closePopover(page);
    }
    await page.evaluate(() => { window.__ws.pageStrips.drop('env-1/t-rem'); window.__ws.redraw(); });
    await settle(page);
    ok(pc.name);
  }

  // #37-#42 Remote agent sign-in
  await page.evaluate((ts) => {
    // Make claude appear unsigned-in on env-1
    window.__ws.records.forTarget('env-1').agents.set('claude', {
      id: 'claude', name: 'Claude Code', program: 'claude', supported: true, own: false, note: null,
      checks: true, options: [], stale: false, rev: 5, checked: ts, installed: true, version: '2.1.326',
      signed_in: false, identity: null, events: true, resume: true,
    });
    window.__ws.redraw();
  }, now);
  await assertNoticeCase(page, 't-rem', remBase, {
    name: '#37 Sign-in offer',
    key: 'Sign in',
    tone: 'asks',
    attn: true,
    sidebar: 'Sign in',
    sidebarTint: 'waits',
    words: ['Claude Code', 'dev-box'],
    actions: ['Sign in on dev-box', 'Close'],
    shot: '37-signin-offer',
  });
  await closePopover(page);
  ok('#37 Remote agent sign-in offer');

  for (const [num, run, expectedKey, expectedTone, expectedAttn, expectedSidebar, expectedWords, expectedActions] of [
    ['#38', { target: 'env-1', agent: 'claude', project: 'p1', terminal: 't-rem', phase: 'signing', started: now, pastes: false }, 'Signing in…', 'info', false, 'Signing in', ['Signing in to Claude Code on dev-box', 'Finish in your browser'], ['Stop']],
    ['#39', { target: 'env-1', agent: 'claude', project: 'p1', terminal: 't-rem', phase: 'signing', started: now, pastes: true }, 'Paste code', 'asks', true, 'Paste code', ['Signing in to Claude Code on dev-box', 'paste the code'], ['Stop']],
    ['#40', { target: 'env-1', agent: 'claude', project: 'p1', terminal: 't-rem', phase: 'timed-out', started: now, pastes: false }, 'Sign-in timed out', 'failed', true, 'Sign-in timed out', ['Claude Code is not signed in on dev-box', 'ten minutes', 'administrators'], ['Sign in again on dev-box', 'Close']],
    ['#41', { target: 'env-1', agent: 'claude', project: 'p1', terminal: 't-rem', phase: 'ended', started: now, pastes: false }, 'Sign-in ended', 'failed', true, 'Sign-in ended', ['Claude Code is not signed in on dev-box', 'Its sign-in command ended', 'administrators'], ['Sign in again on dev-box', 'Close']],
    ['#42', { target: 'env-1', agent: 'claude', project: 'p1', terminal: 't-rem', phase: 'signed-in', started: now, pastes: false }, 'Signed in', 'done', false, null, ['Claude Code is signed in on dev-box', 'administrators'], []],
  ]) {
    await page.evaluate((r) => {
      window.__ws.signIns.set('env-1/claude', r);
      window.__ws.redraw();
    }, run);
    await assertNoticeCase(page, 't-rem', remBase, {
      name: `${num} Sign-in (${run.phase})`,
      key: expectedKey,
      tone: expectedTone,
      failed: expectedTone === 'failed',
      attn: expectedAttn,
      sidebar: expectedSidebar ?? undefined,
      words: expectedWords,
      actions: expectedActions.length ? expectedActions : undefined,
      noActions: expectedActions.length === 0,
    });
    await closePopover(page);
    ok(`${num} Sign-in (${run.phase})`);
  }
  await page.evaluate(() => {
    window.__ws.signIns.clear();
    window.__ws.records.forTarget('env-1').agents.clear();
    window.__ws.redraw();
  });
  await settle(page);

  // #47-#49 Agent setup (installing, checking, failed)
  for (const [num, phase, expectedKey, expectedTone, expectedSidebar, expectedActions, shotName] of [
    ['#47', 'installing', 'Installing…', 'info', 'Installing', ['Stop'], null],
    ['#48', 'checking', 'Checking…', 'info', 'Checking', [], null],
    ['#49', 'failed', 'Install failed', 'failed', 'Install failed', ['Try again', 'Open a shell on dev-box'], '49-install-failed'],
  ]) {
    await page.evaluate((ph) => {
      window.__ws.envStore.setups.set('t-rem', {
        id: 't-rem', target: 'env-1', project: 'p1', phase: ph,
        offer: { agent: 'claude', name: 'Claude Code', command: 'curl -fsSL https://claude.ai/install.sh | bash' },
        reason: ph === 'failed' ? 'curl exited with status 22' : undefined,
      });
      window.__ws.redraw();
    }, phase);
    await assertNoticeCase(page, 't-rem', remBase, {
      name: `${num} Agent setup (${phase})`,
      key: expectedKey,
      tone: expectedTone,
      failed: phase === 'failed',
      sidebar: expectedSidebar,
      sidebarTint: phase === 'failed' ? 'failed' : undefined,
      words: ['Claude Code', 'dev-box'],
      actions: expectedActions.length ? expectedActions : undefined,
      noActions: expectedActions.length === 0,
      shot: shotName,
    });
    await closePopover(page);
    ok(`${num} Agent setup (${phase})`);
  }
  await page.evaluate(() => { window.__ws.envStore.setups.delete('t-rem'); window.__ws.redraw(); });
  await settle(page);

  // #50-#55 Bring setup (offer, bringing, done, key needed, partial failure, failure)
  const bringDoneView = {
    title: 'Claude Code is ready on dev-box, set up as on this computer',
    rows: [['Skills', '3'], ['MCP servers', '2']],
    stayed: 'Sign-ins and detected keys stayed on this computer; key detection is best effort.',
    kept: 'Kept as you have it on dev-box: settings.json.',
    failed: [],
    left: [],
  };
  for (const [num, step, expectedKey, expectedTone, expectedSidebar, expectedWords, expectedActions, shotName] of [
    ['#50', { phase: 'offer', holds: '3 skills and 2 MCP servers' }, 'Bring setup', 'asks', null, ['Bring your Claude Code setup', '3 skills and 2 MCP servers'], ['Bring my setup', 'Not now'], '50-bring-setup'],
    ['#51', { phase: 'bringing', done: 1, parts: 3 }, 'Copying setup…', 'info', 'Copying setup', ['Bringing your setup to dev-box', '1 of 3 parts brought'], [], null],
    ['#52', { phase: 'done', view: bringDoneView }, 'Setup copied', 'done', null, ['Claude Code is ready on dev-box', 'Skills 3', 'MCP servers 2'], [], '52-setup-copied'],
    ['#53', { phase: 'done', view: { ...bringDoneView, key: 'One MCP server needs its key on dev-box.' } }, 'Key needed', 'asks', null, ['One MCP server needs its key on dev-box.'], [], null],
    ['#54', { phase: 'failed', partly: true, reason: 'Could not write mcp.json.' }, 'Partial copy', 'failed', 'Partial copy', ['Could not write mcp.json.'], ['Try again', 'Close'], null],
    ['#55', { phase: 'failed', partly: false, reason: 'Connection dropped.' }, 'Copy failed', 'failed', 'Copy failed', ['Connection dropped.'], ['Try again', 'Close'], null],
  ]) {
    await page.evaluate((st) => {
      window.__ws.brings.set('pane-1', { target: 'env-1', step: st });
      window.__ws.redraw();
    }, step);
    const st = await assertNoticeCase(page, 't-rem', remBase, {
      name: `${num} Bring setup (${step.phase})`,
      key: expectedKey,
      tone: expectedTone,
      failed: step.phase === 'failed',
      sidebar: expectedSidebar ?? undefined,
      words: expectedWords,
      actions: expectedActions.length ? expectedActions : undefined,
      noActions: expectedActions.length === 0,
      shot: shotName,
    });
    if (num === '#52') assert.ok(!st.popText.includes('·'), '#52 bring counts use space, no middot');
    await closePopover(page);
    ok(`${num} Bring setup (${step.phase})`);
  }
  await page.evaluate(() => { window.__ws.brings.delete('pane-1'); window.__ws.redraw(); });
  await settle(page);

  // #45/#46 Windows drive notice on WSL tab
  await page.locator('.tab[data-id="t-wsl"]').click();
  await settle(page);
  const wslBase = await measureTab(page, 't-wsl');
  await page.evaluate(() => {
    window.__ws.driveStrips.tell(`${window.__ws.placeInFocus().target}/p1`, {
      title: 'This project is on your Windows drive',
      sub: 'Files read faster from Ubuntu’s own home folder.',
      command: 'cp -r /mnt/c/proj ~/proj',
      hint: 'Copy the move command',
    });
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-wsl', wslBase, {
    name: '#45 Windows drive (with command)',
    key: 'Windows drive',
    tone: 'done',
    attn: false,
    words: ['This project is on your Windows drive', 'Files read faster'],
    actions: ['Copy command'],
    shot: '45-windows-drive',
  });
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Copy command' }).click();
  await settle(page);
  assert.equal(await page.evaluate(() => window.__fake.clipboard), 'cp -r /mnt/c/proj ~/proj', '#45 Copy command copies to clipboard');
  await closePopover(page);
  await page.evaluate(() => {
    window.__ws.driveStrips.tell(`${window.__ws.placeInFocus().target}/p1`, {
      title: 'This project is on your Windows drive',
      sub: 'Files read faster from Ubuntu’s own home folder.',
    });
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 't-wsl', wslBase, {
    name: '#46 Windows drive (no command)',
    key: 'Windows drive',
    tone: 'done',
    attn: false,
    words: ['This project is on your Windows drive'],
    noActions: true,
  });
  await closePopover(page);
  ok('#45/#46 Windows drive notices + Copy command');

  assert.deepEqual(page.errors, [], `Sandbox/Remote errors: ${page.errors.join('; ')}`);
  await page.context().close();
}

async function runDevServerPreviewAndOverflow(browser, url) {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  // Start a tiny local preview server so #59 (dev server) and #60 (framed preview external link) work end-to-end
  const previewServer = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html><body><h1>Preview ok</h1></body></html>');
  });
  await new Promise((r) => previewServer.listen(0, '127.0.0.1', r));
  const previewPort = previewServer.address().port;
  const previewAddr = `http://127.0.0.1:${previewPort}`;

  const manyTabs = Array.from({ length: 8 }, (_, i) => `t-${i + 1}`);
  const records = makeBaseRecords({
    frames: previewAddr,
    pageSurfaceFixture: true,
    terminals: manyTabs.map((id, i) => ({
      id,
      rev: 1,
      project_id: 'p1',
      kind: i % 2 === 0 ? 'agent' : 'shell',
      title: i === 0 ? 'Dev server runner' : `Worker session ${i + 1}`,
      agent: i % 2 === 0 ? 'claude' : undefined,
      cwd: '',
      argv: i % 2 === 0 ? ['claude'] : [],
      cols: 100,
      rows: 30,
      state: 'running',
      exit: null,
    })),
    sessions: [
      { id: 's-1', rev: 1, project_id: 'p1', terminal_id: 't-1', agent: 'claude', adopted: false, state: 'idle', thought_id: null, turn: 1, resume: null, name: null, named_at: null, model: null, cwd: '', exit: null, error: null, activity: [] },
    ],
    previews: [
      { id: 'pv-1', rev: 1, project_id: 'p1', terminal_id: 't-1', kind: 'web', target: previewAddr, title: 'App preview', by: 'agent', created: now, updated: now },
    ],
    layouts: [
      {
        id: 'p1',
        rev: 1,
        tree: {
          tree: { id: 'pane-1', tabs: [...manyTabs, 'pv-1'], active: 't-1' },
          selected: 'pane-1',
          focus: false,
          background: [],
          sizes: {},
        },
      },
    ],
  });

  const projectFixture = Object.assign(
    async (name, args) => {
      if (name === 'pages.list') {
        if (args?.since !== undefined) return new Promise(() => {});
        return {
          version: '1',
          areas: [],
          pages: [],
          preview: {
            command: 'npm run dev',
            servers: [{ terminal: 't-1', address: previewAddr }],
          },
        };
      }
      return null;
    },
    { calls: [...emptyBoard.calls, 'pages.content'] },
  );

  const page = await open(browser, {
    label: 'workspace',
    url,
    dpr: 2,
    records,
    projectFixture,
    viewport: { width: 1020, height: 740 },
  });
  await workspaceReady(page);
  await settle(page);

  // #59 Dev server key on t-1
  const devBase = await measureTab(page, 't-1');
  assert.equal(devBase.strips, 0, '#59 no .strip');
  assert.equal(devBase.keyLabel, 'Dev server', '#59 tab shows Dev server key');
  assert.equal(devBase.attnRing, false, '#59 Dev server shows no attention ring');
  await page.locator('.tab[data-id="t-1"]').locator('..').locator('.tab-key').click();
  await settle(page);
  const devOpen = await measureTab(page, 't-1');
  assert.equal(devOpen.popOpen, true, '#59 Dev server detail opens');
  assert.ok(devOpen.popText.includes(`127.0.0.1:${previewPort}`), `#59 detail shows server address, got "${devOpen.popText}"`);
  assert.ok(devOpen.popButtons.some((b) => b.includes('Open preview')), '#59 detail has Open preview');
  await page.locator('.tab-notice-menu:popover-open button[aria-label="Copy server address"]').click();
  await settle(page);
  assert.equal(await page.evaluate(() => window.__fake.clipboard), previewAddr, '#59 Copy server address copies full URL');
  await shot(page, '59-dev-server');
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Open preview' }).click();
  await settle(page);
  assert.ok((await page.locator('.kit-preview-pane').count()) > 0, '#59 Open preview opens preview split');
  await page.locator('.kit-preview-pane button[aria-label="Close preview"]').click();
  await settle(page);
  ok('#59 Dev server key + Open preview action');

  // Overflow attention cue when a waiting tab scrolls off-screen (left and right)
  await page.evaluate(() => {
    window.__fake.emit({
      target: window.__ws.placeInFocus().target, terminal: 't-8', environment: 'dev-box',
      kind: 'asks', ask: 'ask-far', why: 'behind', host: 'oauth.example.com',
    }, 'environment_page');
  });
  await settle(page);
  const rightCue = await page.evaluate(() => {
    const strip = document.querySelector('.tab-strip');
    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event('scroll'));
    return {
      overflows: strip.scrollWidth > strip.clientWidth,
      more: document.querySelector('.tabs')?.getAttribute('data-attn-more') ?? '',
    };
  });
  await settle(page);
  const rightCueAfter = await page.evaluate(() => document.querySelector('.tabs')?.getAttribute('data-attn-more') ?? '');
  assert.equal(rightCue.overflows, true, 'tab strip overflows horizontally');
  assert.ok(rightCueAfter.includes('right'), `off-screen waiting tab on right sets data-attn-more="right", got "${rightCueAfter}"`);
  await shot(page, 'overflow-cue-right');

  // Scroll to the far right and put a waiting page on t-1 (now off-screen to the left!)
  await page.evaluate(() => {
    const t = window.__ws.placeInFocus().target;
    window.__ws.pageStrips.drop(`${t}/t-8`);
    window.__fake.emit({
      target: t, terminal: 't-1', environment: 'dev-box',
      kind: 'asks', ask: 'ask-left', why: 'behind', host: 'oauth.example.com',
    }, 'environment_page');
    const strip = document.querySelector('.tab-strip');
    strip.scrollLeft = strip.scrollWidth;
    strip.dispatchEvent(new Event('scroll'));
  });
  await settle(page);
  const leftCue = await page.evaluate(() => document.querySelector('.tabs')?.getAttribute('data-attn-more') ?? '');
  assert.ok(leftCue.includes('left'), `off-screen waiting tab on left sets data-attn-more="left", got "${leftCue}"`);
  await page.evaluate(() => {
    const strip = document.querySelector('.tab-strip');
    strip.scrollLeft = 0;
    strip.dispatchEvent(new Event('scroll'));
  });
  await settle(page);
  const clearedCue = await page.evaluate(() => document.querySelector('.tabs')?.getAttribute('data-attn-more') ?? '');
  assert.equal(clearedCue, '', 'scrolling waiting tab back into view clears overflow cue');
  await page.evaluate(() => { window.__ws.pageStrips.drop(`${window.__ws.placeInFocus().target}/t-1`); window.__ws.redraw(); });
  ok('Scrolling tab strip overflow cue lights left/right in attention tone and clears in view');

  // #60 Preview external link on pv-1
  await page.locator('.tab[data-id="pv-1"]').click();
  await settle(page);
  const pvBase = await measureTab(page, 'pv-1');
  await page.evaluate(() => {
    window.__ws.stop('https://docs.example.com/guide');
    window.__ws.redraw();
  });
  await assertNoticeCase(page, 'pv-1', { ...pvBase, surface: null, cols: null, rows: null }, {
    name: '#60 Preview external link',
    key: 'Review link',
    tone: 'asks',
    attn: false,
    words: ['The preview requested an external address, https://docs.example.com/guide.'],
    actions: ['Open in browser', 'Dismiss'],
    shot: '60-preview-link',
  });
  await page.locator('.tab-notice-menu:popover-open .tn-actions button', { hasText: 'Open in browser' }).click();
  await settle(page);
  const openedExt = await page.evaluate(() => window.__fake.opened.some((o) => o.target === 'https://docs.example.com/guide'));
  assert.equal(openedExt, true, '#60 Open in browser calls host.open with external URL');
  assert.equal((await measureTab(page, 'pv-1')).keyLabel, null, '#60 opening clears Review link key');
  ok('#60 Preview external link + Open in browser');

  assert.deepEqual(page.errors, [], `Dev/Preview/Overflow errors: ${page.errors.join('; ')}`);
  await page.context().close();
  await new Promise((r) => previewServer.close(r));
}

(async () => {
  fs.mkdirSync(SHOTS, { recursive: true });
  const srv = await serve(DIST);
  const browser = await browserEngine.launch({ headless: true });
  try {
    console.log(`foot-lines-check (${browserEngine.name()}):`);
    await runResultsAndFailures(browser, srv.url);
    await runCountdowns(browser, srv.url);
    await runSandboxAndRemote(browser, srv.url);
    await runDevServerPreviewAndOverflow(browser, srv.url);
    console.log(`\nPASS: ${passed} checks green, 0 .strip elements, screenshots in output/foot-lines/`);
  } finally {
    await browser.close();
    await srv.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
