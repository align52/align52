// Check the device and project Statistics panes against the same disposable service.
// node scripts/statistics-check.cjs [--webkit] [--pictures <dir>] [--flow-only | --gallery-only]
const { temporaryFolder } = require('./test-folder.cjs');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const engine = require('./check-browser.cjs');
const { open, serve, boardWindow } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { pageService } = require('./page-service.cjs');

const name = engine.name();
const at = process.argv.indexOf('--pictures');
const out = at > 0 ? path.resolve(process.argv[at + 1]) : '';
if (out) fs.mkdirSync(out, { recursive: true });
const step = (words) => console.log(name + ': ' + words);
const M = 1e6, MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
// Figures keep their unit on their line with a no-break space; the assertions read it as a plain space.
const plain = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v).replace(/\u00a0/g, ' ')));
const deepEqual = assert.deepEqual, equal = assert.equal;
Object.assign(assert, { deepEqual: (a, b, m) => deepEqual(plain(a), b, m), equal: (a, b, m) => equal(typeof a === 'string' ? plain(a) : a, b, m) });

const uuid7 = (n) => {
  const hex = (Date.now() + n).toString(16).padStart(12, '0') + crypto.randomUUID().replace(/-/g, '').slice(12);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

/** A git checkout with one old commit, written by hand: the service asks git for its numbers, and this check runs no
 *  program of its own. */
function checkout(root) {
  const g = path.join(root, '.git');
  for (const d of ['objects', 'refs/heads', 'refs/tags']) fs.mkdirSync(path.join(g, d), { recursive: true });
  fs.writeFileSync(path.join(g, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(path.join(g, 'config'), '[core]\n\trepositoryformatversion = 0\n\tbare = false\n');
  const object = (type, body) => {
    const raw = Buffer.concat([Buffer.from(type + ' ' + body.length + '\0'), body]);
    const id = crypto.createHash('sha1').update(raw).digest('hex');
    fs.mkdirSync(path.join(g, 'objects', id.slice(0, 2)), { recursive: true });
    fs.writeFileSync(path.join(g, 'objects', id.slice(0, 2), id.slice(2)), zlib.deflateSync(raw));
    return id;
  };
  const tree = object('tree', Buffer.alloc(0));
  const who = 'Fixture <fixture@example.com> 1600000000 +0000';
  fs.writeFileSync(path.join(g, 'refs/heads/main'), object('commit', Buffer.from(`tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nStart.\n`)) + '\n');
}

async function addPages(device, project, areas) {
  for (const area of areas) {
    await device('pages.upload', {name:'overview.md', offset:0, bytes:[...Buffer.from('# Overview')]});
    await device('pages.edit', {project_id:project, edit:{kind:'show',files:['overview.md'],area,name:'overview',anchors:[],pieces:[],threads:[]}});
  }
}

/** The figures the service is given, in millions of tokens, and what each window must show of them. */
function figures(T, P, Q, L, terminal) {
  const day = new Date(T).setHours(0, 0, 0, 0);
  const h = (hh, mm = 0) => day + hh * HOUR + mm * MIN;
  const ago = (k) => day - k * DAY + 12 * HOUR;
  const tokens = (m) => ({ input: Math.round(m * M * 0.1), output: Math.round(m * M * 0.02), cache_read: Math.round(m * M * 0.8), cache_write: Math.round(m * M) - Math.round(m * M * 0.1) - Math.round(m * M * 0.02) - Math.round(m * M * 0.8), reasoning: null, total: Math.round(m * M) });
  const turn = (from, to, m, sub = false) => ({ time: from, end: to, model: 'fixture-model', sub_agent: sub, tokens: tokens(m), writes: [] });
  const session = (agent, id, project, turns, worker = false) => {
    const total = turns.reduce((n, t) => n + t.tokens.total, 0) / M, sub = turns.filter((t) => t.sub_agent).reduce((n, t) => n + t.tokens.total, 0) / M;
    return { agent, session: id, terminal: null, folder: null, project, models: ['fixture-model'], first: turns[0].time, last: Math.max(...turns.map((t) => t.end)),
      tokens: tokens(total), sub_agents: tokens(sub), agent_cost_usd: 12.5, known: 'measured', note: agent === 'agy' ? 'Antigravity’s transcript can miss a generation.' : null,
      unread: 0, read: T - 2 * MIN, turns, more_turns: 0, waits: [], worker };
  };
  const old = [100, 200, 150, 120, 80, 160];
  const sessions = [
    ...Array.from({length:500}, (_, i) => session('claude', 'range-' + i, P, [turn(ago(45), ago(45) + MIN, 1)])),
    session('claude', 'cc-1', P, [turn(h(8, 30), h(9, 40), 30), turn(h(9), h(9, 30), 20, true), turn(h(10), h(10, 45), 12), turn(h(14, 10), h(14, 30), 10)]),
    session('codex', 'cx-1', P, [turn(h(11, 40), h(14, 2), 121)], true),
    session('claude', 'cc-2', P, [turn(h(7, 30), h(8, 45), 40), turn(h(9, 10), h(9, 50), 15)]),
    session('agy', 'ag-1', P, [turn(h(12), h(12, 50), 31)]),
    session('codex', 'cx-earlier-in-month', P, [turn(ago(9), ago(9) + HOUR, 155)]),
    session('claude', 'cc-last-month', P, [turn(ago(25), ago(25) + HOUR, 239)]),
    session('claude', 'cc-old', P, old.flatMap((m, i) => [turn(ago(6 - i), ago(6 - i) + 40 * MIN, m * 0.4), turn(ago(6 - i) + 5 * MIN, ago(6 - i) + 30 * MIN, m * 0.6, true)])),
    session('codex', 'cx-old', P, [turn(ago(5), ago(5) + HOUR, 300), turn(ago(3), ago(3) + HOUR, 250), turn(ago(1), ago(1) + HOUR, 280), turn(ago(1) + 10 * MIN, ago(1) + 40 * MIN, 80, true)]),
    session('codex', 'cx-q', Q, [turn(ago(2), ago(2) + HOUR, 90)]),
    session('claude', 'cc-3', Q, [turn(h(13), h(14, 20), 9)]),
    session('claude', 'cc-x', null, [turn(ago(4), ago(4) + HOUR, 40)]),
    session('agy', 'ag-l', L, [turn(h(11), h(12, 30), 25)]),
  ];
  const read = T - 3 * MIN;
  const limits = [
    { agent: 'claude', plan: 'max', limited: true, reading: false, windows: [
      { kind: 'weekly', name: 'seven_day', state: { state: 'used', percent: 24.9, resets: T + 5 * DAY }, read, source: 'get_usage' },
      { kind: 'five_hour', name: 'five_hour', state: { state: 'absent' }, read, source: 'get_usage' },
      { kind: 'model', name: 'Fable', state: { state: 'used', percent: 17, resets: null }, read, source: 'get_usage' },
      { kind: 'spend', name: 'spend', state: { state: 'absent' }, read, source: 'get_usage' },
    ], provider: { read, window_started: T - 2 * DAY, day: null,
      surfaces: [{ key: 'claude_code', name: 'Claude Code', percent: 100, percent_of_limit: 21 }],
      models: [{ name: 'Fable', used_percent_of_weekly: 8, allowance_percent_of_weekly: 50 }],
      week: { requests: 9528, sessions: 63, habits: [{ key: 'subagent_heavy', percent: 100, count: 3 }, { key: 'long_context', percent: 87, count: 2 }],
        advice: [{ key: 'long_context', percent: 87, title: 'Start fresh when you switch tasks', detail: 'run /clear' }],
        agents: [{ name: 'general-purpose', percent: 74 }], skills: [], plugins: [], mcp_servers: [] } } },
    { agent: 'codex', plan: 'pro', limited: true, reading: false, provider: null, windows: [
      { kind: 'weekly', name: 'codex', state: { state: 'used', percent: 1.2, resets: T + 6 * DAY }, read, source: 'rollout' },
      { kind: 'five_hour', name: 'codex', state: { state: 'unknown', why: 'The agent named no share used.' }, read, source: 'rollout' },
    ] },
    { agent: 'agy', plan: null, limited: null, reading: false, provider: null, windows: [
      { kind: 'other', name: 'gemini-pro', state: { state: 'used', percent: 38, resets: T + 3 * HOUR }, read, source: 'status_payload' },
    ] },
  ];
  const waits = [{ agent: 'claude', session: 'cc-2', start: h(8, 50), end: h(9, 5), source: 'question' }, { agent: 'claude', session: 'cc-3', start: h(14, 31), end: null, source: 'question' }];
  const w = (agent, session, time, place) => ({ project: P, agent, session, time, place });
  const writes = [
    w('claude', 'cc-1', h(8, 45), 'workspace-window/overview'), w('claude', 'cc-1', h(9, 15), 'workspace-window/overview'), w('claude', 'cc-1', h(10, 20), 'workspace-window/overview'), w('claude', 'cc-1', h(14, 20), 'workspace-window/overview'),
    w('codex', 'cx-1', h(12), 'record/overview'), w('codex', 'cx-1', h(13), 'record/overview'), w('codex', null, h(13, 40), 'record/overview'),
    w('claude', 'cc-2', h(8), 'core/overview'), w('claude', 'cc-2', h(8, 20), 'core/overview'), w('claude', 'cc-2', h(9, 30), 'site/overview'),
    w('codex', 'cx-earlier-in-month', ago(9), 'board/overview'),
    w('agy', 'ag-1', h(12, 30), 'site/overview'),
  ];
  const file = (p, part, added, removed) => ({ path: p, part, added, removed });
  const commits = [
    { project: P, time: h(13, 30), agent: 'claude', files: [file('ui/board.ts', 'board/overview', 120, 14), file('ui/window.ts', 'workspace-window/overview', 60, 20), file('README.md', null, 5, 1)] },
    { project: P, time: h(10), agent: null, files: [file('core/a.rs', 'core/overview', 30, 3)] },
    { project: Q, time: h(12), agent: 'codex', files: [file('notes/a.md', null, 300, 100), file('notes/b.md', null, 100, 20)] },
    // The ledger has a code registry, and none of what changed lies in what it maps.
    { project: L, time: h(12), agent: 'agy', files: [file('docs/a.md', null, 50, 5)] },
  ];
  const live = (agent, agent_session, project, state, since, m, doing = [], worker = false, n = 0, terminal = null) =>
    ({ session: uuid7(n), agent, agent_session, project, terminal, state, doing, since, tokens: tokens(m ?? 0), tokens_at: since, worker });
  const now = [
    live('claude', 'cc-1', P, 'working', h(14, 10), 72, [{ word: 'writing', at: 'workspace-window/overview', part: 'workspace-window/overview', name: 'Workspace window', since: h(14, 20) }], false, 1),
    live('codex', 'cx-1', P, 'working', h(11, 40), 121, [{ word: 'building', at: 'board/overview', part: 'board/overview', name: 'Board order', since: h(11, 40) }], true, 2),
    live('claude', 'cc-3', Q, 'waiting', h(14, 31), 9, [], false, 3, terminal),
    live('agy', 'ag-l', L, 'prompt', null, null, [], false, 4),
  ];
  return { day, h, ago, fixture: { sessions, limits, waits, writes, commits, now } };
}


// ——— What every Statistics view must keep ———

/** The token types' own colours (the owner's choice, never an agent's) and the makers' colours of the statistics. */
const TYPE_COLOURS = { input: 'rgb(52, 226, 124)', output: 'rgb(255, 82, 200)', reasoning: 'rgb(65, 214, 255)', cache_write: 'rgb(196, 245, 58)', cache_read: 'rgb(124, 92, 255)' };
const MAKER_COLOURS = { claude: 'rgb(255, 127, 80)', codex: 'rgb(245, 246, 248)', agy: 'rgb(79, 157, 255)', pi: 'rgb(54, 194, 224)', opencode: 'rgb(143, 152, 171)' };
const TYPES = ['input', 'output', 'reasoning', 'cache_write', 'cache_read'];
const fmt = (n) => Math.round(n).toLocaleString('en-US');
/** The five parts of rows, as the tab adds them: Output is the output less its reasoning. */
function partsOf(rows) {
  const p = { input: 0, output: 0, reasoning: 0, cache_write: 0, cache_read: 0, total: 0 };
  for (const r of rows) {
    const t = r.tokens, reasoning = t.reasoning ?? 0;
    p.input += t.input ?? 0; p.output += Math.max(0, (t.output ?? 0) - reasoning); p.reasoning += reasoning;
    p.cache_write += t.cache_write ?? 0; p.cache_read += t.cache_read ?? 0; p.total += t.total;
  }
  return p;
}

async function assertNoPlaceholders(stats) {
  const contents = await stats.evaluate((el) => [
    el.textContent,
    ...Array.from(el.querySelectorAll('[data-read], [aria-label], [aria-valuetext]'), (node) =>
      ['data-read', 'aria-label', 'aria-valuetext'].map((attr) => node.getAttribute(attr)).join(' ')),
  ].join(' '));
  assert.doesNotMatch(contents, /\b(?:unknown|none|no (?:reading|limit|changed lines|line counts|recorded tokens|sessions|value))\b/i);
  assert.doesNotMatch(contents, /·/, 'no dot separates two things');
}
/** Nothing breaks onto a second line, nothing runs out of the tab, and with reduced motion nothing moves. */
async function assertLaidOut(stats, still = true) {
  const got = await stats.evaluate((el) => {
    const scroller = el.closest('.statistics') ?? el;
    // A text that breaks onto a second line lays out in boxes at more than one height.
    const lines = [], walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), range = document.createRange();
    for (let node; (node = walk.nextNode());) {
      if (!node.textContent.trim() || node.parentElement.closest('.st-od-t, [aria-hidden=true]')) continue;
      range.selectNodeContents(node);
      const tops = [...range.getClientRects()].filter((r) => r.width > 0.5).map((r) => r.top);
      if (tops.length > 1 && Math.max(...tops) - Math.min(...tops) > 4) lines.push(node.parentElement.className + ': ' + node.textContent);
    }
    // The Total's type labels stand side by side, none over the next.
    const labels = [...el.querySelectorAll('.st-clabs > span')].map((e) => e.getBoundingClientRect());
    const meet = (a, b) => a.left < b.right + 4 && b.left < a.right + 4 && a.top < b.bottom && b.top < a.bottom;
    const overlaps = labels.flatMap((a, i) => labels.slice(i + 1).filter((b) => meet(a, b)).map((b) => [Math.round(a.left), Math.round(b.left)]));
    return { overflow: scroller.scrollWidth - scroller.clientWidth, lines, overlaps, animations: el.getAnimations({ subtree: true }).length };
  });
  assert.deepEqual(got.overlaps, [], 'no label of the Total covers the next');
  assert.equal(got.overflow, 0, 'nothing runs out of the tab');
  assert.deepEqual(got.lines, [], 'nothing wraps');
  if (still) assert.equal(got.animations, 0, 'nothing moves with reduced motion');
}
/** The tab gets narrower at once, as when the sidebar opens or its window is dragged. Read in the same task, before
 *  anything could measure anew, and at the start of the next frame, while the last one still stands on the screen. */
async function assertNarrows(tab, where) {
  const got = await tab.evaluate((el) => new Promise((done) => {
    const view = el.closest('.statistics'), bar = el.querySelector('.st-mainbar');
    const read = () => ({
      over: view.scrollWidth - view.clientWidth,
      bar: bar.lastElementChild ? Math.round(bar.lastElementChild.getBoundingClientRect().right - bar.getBoundingClientRect().right) : 0,
    });
    requestAnimationFrame(() => {
      const wide = view.clientWidth;
      view.style.width = wide - 46 + 'px';
      const at = read().over, narrower = wide - view.clientWidth;
      requestAnimationFrame(() => {
        const painted = read();
        view.style.width = '';
        done({ narrower, at, painted });
      });
    });
  }));
  assert.deepEqual(got, { narrower: 46, at: 0, painted: { over: 0, bar: 0 } }, where + ': a narrower tab holds its figures from the first frame');
}
/** Each type the figures carry has its entry in its own colour; a type without tokens has none. */
async function assertTypes(scope, expected) {
  const got = await scope.locator('.st-clabs [data-type]').evaluateAll((els) => els.map((e) => [e.dataset.type, getComputedStyle(e.querySelector('.st-sw')).backgroundColor, e.querySelector('.st-od-t').textContent]));
  const want = TYPES.filter((t) => expected[t] > 0).map((t) => [t, TYPE_COLOURS[t], fmt(expected[t])]);
  assert.deepEqual(got, want, 'the Total names each type with its exact count in its own colour');
  const legend = await scope.locator('.st-usage-pn .st-lgs [data-type]').evaluateAll((els) => els.map((e) => e.dataset.type));
  if (legend.length) assert.deepEqual(legend, want.map(([t]) => t), 'the usage legend has exactly the types with tokens');
}
const pixels = (scope) => scope.locator('.st-total .st-half.tok .st-pix').getAttribute('aria-label');
const usdWords = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

// ——— Columns, the range picker, the cost of a hover and the build-up ———

/** In every row of every table, no two cells' drawn boxes meet: each cell's text, figures, marks and bars, cut to the
 *  boxes that clip them, keep at least 4px from every other cell's on the same line. */
async function assertCellsApart(scope, where, detail) {
  const met = await scope.evaluate((root) => {
    const range = document.createRange();
    const shown = (el) => { const s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none'; };
    const drawn = (cell, row) => {
      let box = null;
      const add = (r, from) => {
        let { left, right, top, bottom } = r;
        for (let el = from; el && el !== row.parentElement; el = el.parentElement) {
          const s = getComputedStyle(el);
          if (s.overflowX === 'visible' && !/inline-size|paint|strict|content/.test(s.contain)) continue;
          const b = el.getBoundingClientRect();
          left = Math.max(left, b.left); right = Math.min(right, b.right); top = Math.max(top, b.top); bottom = Math.min(bottom, b.bottom);
        }
        if (right - left < 0.5 || bottom - top < 0.5) return;
        box = box ? { left: Math.min(box.left, left), right: Math.max(box.right, right), top: Math.min(box.top, top), bottom: Math.max(box.bottom, bottom) }
          : { left, right, top, bottom };
      };
      const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      for (let n; (n = walk.nextNode());) {
        const host = n.parentElement;
        if (!n.textContent.trim() || host.closest('.st-od-t') || !shown(host)) continue;
        range.selectNodeContents(n);
        for (const r of range.getClientRects()) add(r, host);
      }
      for (const el of cell.querySelectorAll('.st-od-d, .st-mk, .st-sw, .st-pbar, .st-mbar, .st-abar, .st-mt, .st-blk, .st-go svg'))
        if (shown(el) && !el.closest('[style*="visibility: hidden"]')) add(el.getBoundingClientRect(), el.parentElement);
      if (cell.matches('.st-mk, .st-od-d, .st-pbar, .st-mbar, .st-abar, .st-mt')) add(cell.getBoundingClientRect(), row);
      return box;
    };
    const rows = root.querySelectorAll('.st-uhead, .st-urow, .st-drow, .st-pcols, .st-lgs, .st-inspected, .st-inspect .st-pcols > span, .st-inspect .st-sub, .st-phd, .st-prow, .st-lhd, .st-lrow, .st-l3hd, .st-l3row, .st-agrow, .st-clabs');
    const out = [];
    const breakdowns = [];
    let measured = 0;
    for (const row of rows) {
      if (!shown(row) || row.getBoundingClientRect().height === 0) continue;
      const cells = [...row.children].filter((c) => shown(c)).map((c) => [c, drawn(c, row)]).filter(([, b]) => b);
      measured++;
      if (row.matches('.st-pcols') && cells.length) breakdowns.push(row.closest('.st-inspect').className);
      for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
        const [[ca, a], [cb, b]] = [cells[i], cells[j]];
        if (!(a.top < b.bottom && b.top < a.bottom)) continue;
        const gap = Math.max(b.left - a.right, a.left - b.right);
        if (gap < 4) out.push(row.className + ': "' + ca.textContent.trim().slice(0, 24) + '" and "' + cb.textContent.trim().slice(0, 24) + '" ' + gap.toFixed(1) + 'px apart');
      }
    }
    return { out, measured, breakdowns };
  });
  assert.ok(met.measured > 3, where + ': rows measured');
  if (detail) assert.deepEqual(met.breakdowns, [detail], where + ': measured the visible breakdown');
  assert.deepEqual(met.out, [], where + ': no two cells meet');
}

/** Hover, keyboard focus and a hold all use the same fixed space outside the table. */
async function checkUsageRow(page, scope, row, where, verify) {
  const inspector = scope.locator('.st-usage-slot .st-inspect');
  const measure = () => row.evaluate((el) => {
    const panel = el.closest('.st-usage-pn'), table = panel.querySelector('.st-usage');
    const slot = panel.querySelector('.st-usage-slot'), preview = slot.querySelector('.st-inspect');
    const box = (node) => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      return [left, top, right, bottom];
    };
    return {
      key: el.dataset.row, pressed: el.getAttribute('aria-pressed'), described: el.getAttribute('aria-describedby'),
      label: el.querySelector('.st-lab b, .st-urow > .st-ell').textContent, total: el.querySelector('.st-urow .st-num').textContent,
      layout: [box(panel), box(table), box(slot), ...[...table.querySelectorAll('.st-urow')].map(box)],
      scroll: [scrollY, panel.closest('.statistics').scrollTop, table.scrollTop],
      inline: table.querySelectorAll('.st-det,.st-drow,[aria-expanded]').length,
      preview: preview && {
        key: preview.dataset.inspecting, id: preview.id, box: box(preview),
        label: preview.querySelector('.st-inspected b').textContent, total: preview.querySelector('.st-inspected .st-num').textContent,
        overflow: [slot.scrollWidth - slot.clientWidth, slot.scrollHeight - slot.clientHeight],
      },
    };
  });
  const content = (detail) => detail.evaluate((el) => ({
    parts: [...el.querySelectorAll('.st-pcols [data-type]')].map((e) => [e.dataset.type, e.querySelector('.st-num').textContent]),
    sub: el.querySelector('.st-sub').textContent,
    entries: [...el.querySelectorAll('.st-drow[data-agent]')].map((e) => [e.dataset.agent, e.querySelector('.st-ell').textContent, e.querySelector('.st-num').textContent]),
    // Marks and bars stand in one column each, whatever the length of a row's figure.
    columns: ['.st-mks', '.st-bw'].map((part) => new Set([...el.querySelectorAll('.st-drow[data-agent] ' + part)].map((e) => {
      const { left, right } = e.getBoundingClientRect();
      return left.toFixed(2) + ' ' + right.toFixed(2);
    })).size),
  }));
  const still = (a, b) => {
    assert.deepEqual(b.scroll, a.scroll, where + ' scroll');
    assert.equal(b.layout.length, a.layout.length);
    b.layout.forEach((rect, i) => assert.ok(rect.every((n, j) => Math.abs(n - a.layout[i][j]) <= .5),
      where + ' moved ' + (['panel', 'table', 'slot'][i] ?? 'row ' + (i - 3)) + ' ' + JSON.stringify([a.layout[i], rect])));
  };
  const checkPreview = async (before, trigger, held = false) => {
    const s = await measure(), card = s.preview;
    still(before, s);
    // In a single project's Project grouping there is only one row.
    assert.ok(s.layout.length >= 4, where + ' measured every usage row');
    assert.equal(s.inline, 0);
    assert.ok(card, where + ' ' + trigger + ' shows the figures');
    assert.equal(s.pressed, String(held));
    assert.ok(card.id && card.id === s.described);
    assert.deepEqual([card.key, card.label, card.total], [s.key, s.label, s.total]);
    const [panel, table, slot] = s.layout;
    assert.ok(slot[0] >= table[2] + 4 || slot[3] <= table[1] - 4, where + ' inspector must be beside or above the table');
    assert.ok(slot[0] >= panel[0] && slot[1] >= panel[1] && slot[2] <= panel[2] && slot[3] <= panel[3]);
    assert.deepEqual(card.box, slot, where + ' inspector uses the reserved space');
    assert.deepEqual(card.overflow, [0, 0], where + ' all preview figures fit');
    await assertCellsApart(scope, where + ' ' + trigger, 'st-inspect');
    const { columns, ...shown } = await content(inspector);
    assert.ok(columns.every((n) => n <= 1), where + ' ' + trigger + ' keeps marks and bars in one column each, got ' + columns);
    return plain(shown);
  };
  try {
    await page.mouse.move(1, 1);
    // Finish positioning before measuring. Locator hover/click can themselves
    // scroll WebKit, so use the same point in the window for both events.
    const point = await row.evaluate(async e => {
      e.scrollIntoView({ block: 'center', behavior: 'instant' });
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      const b = e.querySelector('.st-urow').getBoundingClientRect();
      return [b.x + b.width / 2, b.y + b.height / 2];
    });
    const before = await measure();
    assert.equal(before.inline, 0);
    assert.equal(before.preview, null);
    await page.mouse.move(...point);
    const expected = await checkPreview(before, 'hover');
    assert.ok(expected.parts.length);
    assert.equal(expected.parts.reduce((n, [, value]) => n + Number(value.replaceAll(',', '')), 0),
      Number(before.total.replaceAll(',', '')), where + ' inspected parts add up to the row');
    if (verify) await verify(inspector);
    await page.mouse.move(1, 1);
    const left = await measure();
    still(before, left);
    assert.equal(left.preview, null);
    assert.equal(left.described, null);
    assert.equal(await scope.locator('.st-usage-slot .st-lgs').count(), 1);
    await row.focus();
    assert.deepEqual(await checkPreview(before, 'focus'), expected);
    for (const action of ['Enter', 'Space', 'click']) {
      const activate = () => action === 'click' ? page.mouse.click(...point) : row.press(action);
      await activate();
      assert.deepEqual(await checkPreview(before, action, true), expected);
      await activate();
      assert.deepEqual(await checkPreview(before, action + ' release'), expected);
    }
    await page.mouse.move(1, 1);
    await row.blur();
    assert.equal(await inspector.count(), 0);
  } catch (error) {
    console.error(where, JSON.stringify(await measure().catch(String)));
    throw error;
  }
}

/** The range picker: one band per week row, caps at its ends, a preview while choosing, either order, a drag across
 *  both months, Escape, no future day, and the usage marks at the same place in every day. */
async function rangePicker(p, tab, width) {
  // Keep the original day even when choosing it replaces that month before the event bubbles.
  await tab.evaluate((el) => {
    window.rangeClicks = [];
    el.addEventListener('pointerdown', (event) => {
      const day = event.target.closest('[data-day]')?.dataset.day;
      if (day) window.rangeClicks.push([day, el.querySelector('.st-cd.a')?.dataset.day, el.querySelector('.st-pname').textContent]);
    }, true);
  });
  const day = (d) => tab.locator(`.st-cd[data-day="${d}"]`);
  const pname = () => tab.locator('.st-pname').textContent();
  const pressed = () => tab.locator('.st-cd[aria-pressed=true]').evaluateAll((els) => els.map((e) => e.dataset.day));
  const centre = async (d) => { const b = await day(d).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const days = (from, to) => { const out = []; for (let t = Date.parse(from + 'T12:00Z'); t <= Date.parse(to + 'T12:00Z'); t += DAY) out.push(new Date(t).toISOString().slice(0, 10)); return out; };
  // Per week row of each month, the days in the span: neighbouring cells that touch, each drawn, rounded only where the
  // span or the row begins and ends; a cap on the span's first and last day.
  const band = () => tab.locator('.st-cds').evaluateAll((grids) => grids.flatMap((g) => {
    const rows = new Map();
    [...g.children].forEach((c, i) => c.classList.contains('in') && rows.set(Math.floor(i / 7), [...(rows.get(Math.floor(i / 7)) ?? []), [i, c]]));
    return [...rows.values()].map((row) => {
      const faults = [];
      row.forEach(([i, c], k) => {
        const s = getComputedStyle(c, '::before'), d = c.dataset.day;
        if (s.backgroundColor === 'rgba(0, 0, 0, 0)') faults.push(d + ' not drawn');
        if (k > 0) {
          const [j, prev] = row[k - 1];
          if (i !== j + 1) faults.push(d + ' apart from the day before');
          const gap = c.getBoundingClientRect().left - prev.getBoundingClientRect().right;
          if (Math.abs(gap) > 0.5) faults.push(d + ' ' + gap + 'px from the day before');
        }
        if ((k === 0) !== parseFloat(s.borderTopLeftRadius) > 0) faults.push(d + ' left rounding ' + s.borderTopLeftRadius);
        if ((k === row.length - 1) !== parseFloat(s.borderTopRightRadius) > 0) faults.push(d + ' right rounding ' + s.borderTopRightRadius);
      });
      return { days: row.map(([, c]) => c.dataset.day), faults };
    });
  }));
  const caps = () => tab.locator('.st-cd:is(.s,.e)').evaluateAll((els) => els.map((e) => {
    const s = getComputedStyle(e, '::after');
    return [e.dataset.day, s.backgroundImage !== 'none' ? 'filled' : s.boxShadow !== 'none' ? 'ring' : 'none'];
  }));
  // The band as drawn, read from a picture of the months on a line between each day's number and its mark: in every
  // week row it is lighter than the panel from the first chosen day's left edge to the last one's right edge and not a
  // pixel beyond, and no day outside the span is lighter than the panel.
  const drawn = async () => {
    const shot = await tab.locator('.st-mgs').screenshot({ animations: 'disabled', caret: 'initial' });
    return tab.locator('.st-mgs').evaluate(async (box, data) => {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.width; canvas.height = img.height;
      const g = canvas.getContext('2d');
      g.drawImage(img, 0, 0);
      const o = box.getBoundingClientRect(), k = img.width / o.width;
      const at = (x, y) => [...g.getImageData(Math.floor((x - o.left) * k), Math.floor((y - o.top) * k), 1, 1).data.slice(0, 3)];
      const [m1, m2] = box.querySelectorAll('.st-mg');
      const top = m1.querySelector('.st-cd[data-day]').getBoundingClientRect().top;
      // Sample the gap between months, also when they stack at narrow widths.
      const a = m1.getBoundingClientRect(), b = m2.getBoundingClientRect();
      const panel = b.top >= a.bottom ? at(a.left + 12, (a.bottom + b.top) / 2) : at((a.right + b.left) / 2, top + 22);
      const lighter = (px) => px[0] + px[1] + px[2] > panel[0] + panel[1] + panel[2] + 9;
      const faults = [];
      for (const grid of box.querySelectorAll('.st-cds')) {
        const cells = [...grid.children];
        for (let r = 0; r < cells.length; r += 7) {
          const row = cells.slice(r, r + 7).filter((c) => c.dataset.day), chosen = row.filter((c) => c.classList.contains('in'));
          for (const c of row) {
            const b = c.getBoundingClientRect();
            if (!c.classList.contains('in') && !c.matches(':hover') && lighter(at(b.left + b.width / 2, b.top + 22))) faults.push(c.dataset.day + ' is drawn inside a band');
          }
          if (!chosen.length) continue;
          const first = chosen[0].getBoundingClientRect(), last = chosen.at(-1).getBoundingClientRect(), y = first.top + 22;
          // A cap's raised edge casts its shadow two pixels onto the band beside it.
          const edges = chosen.filter((c) => c.matches('.s, .e')).flatMap((c) => { const b = c.getBoundingClientRect(); return [b.left, b.right]; });
          for (let x = first.left + 1; x <= last.right - 1; x++) {
            if (edges.some((e) => Math.abs(x - e) <= 2)) continue;
            if (!lighter(at(x, y))) { faults.push('the band from ' + chosen[0].dataset.day + ' breaks at ' + Math.round(x - first.left) + 'px'); break; }
          }
          const before = chosen[0].previousElementSibling, after = chosen.at(-1).nextElementSibling;
          if (!before?.matches(':hover') && lighter(at(first.left - 2, y))) faults.push('the band begins before ' + chosen[0].dataset.day);
          if (!after?.matches(':hover') && lighter(at(last.right + 2, y))) faults.push('the band ends after ' + chosen.at(-1).dataset.day);
          // Each day's band is its cell's own box: it reaches no further than the day.
          for (const c of chosen) { const s = getComputedStyle(c, '::before'); if (parseFloat(s.left) || parseFloat(s.right)) faults.push(c.dataset.day + ' band inset ' + s.left + ' ' + s.right); }
        }
      }
      return faults;
    }, shot.toString('base64'));
  };
  const assertBand = async (want, what) => {
    const got = await band();
    assert.deepEqual(got.flatMap((r) => r.faults), [], what + ': one continuous band per week row');
    assert.deepEqual(got.map((r) => r.days).flat(), want, what + ': the band holds the span');
    assert.deepEqual(await drawn(), [], what + ': the band begins and ends at the span\'s first and last day in every row');
  };
  // Every day's number and usage mark stand at the same place in its cell.
  const marks = await tab.locator('.st-cd[data-day]').evaluateAll((els) => {
    const at = (c, sel) => { const e = c.querySelector(sel); if (!e) return null; const a = c.getBoundingClientRect(), b = e.getBoundingClientRect(); return Math.round(b.left - a.left) + ',' + Math.round(a.bottom - b.bottom); };
    return { marks: [...new Set(els.map((c) => at(c, 'i')).filter(Boolean))], numbers: [...new Set(els.map((c) => at(c, 'em')))] };
  });
  assert.equal(marks.marks.length, 1, 'usage marks at one place in every day: ' + marks.marks);
  assert.equal(marks.numbers.length, 1, 'day numbers at one place in every day: ' + marks.numbers);
  // The chosen span.
  assert.equal(await pname(), '24 Nov to 4 Dec 2026');
  await assertBand(days('2026-11-24', '2026-12-04'), 'chosen');
  assert.deepEqual(await caps(), [['2026-11-24', 'filled'], ['2026-12-04', 'filled']], 'the span has a cap at each end');
  assert.ok(await day('2026-12-10').isDisabled(), 'no day after today');
  if (out && width === 1440) await shoot(tab.locator('.st-cal'), 'gallery-range');
  // A future day takes no click.
  await p.mouse.click(...(await centre('2026-12-12')));
  assert.equal(await tab.locator('.st-cal.choosing').count(), 0, 'a future day does not start a span');
  // The first click sets one end; the pointer over another day draws the span to it before the second click.
  await day('2026-11-17').click();
  assert.equal(await tab.locator('.st-cal.choosing').count(), 1);
  assert.deepEqual(await pressed(), ['2026-11-17']);
  await day('2026-12-03').hover();
  await assertBand(days('2026-11-17', '2026-12-03'), 'preview');
  assert.deepEqual(await caps(), [['2026-11-17', 'filled'], ['2026-12-03', 'ring']], 'the clicked end is a cap, the end under the pointer a ring');
  assert.equal(await pname(), '24 Nov to 4 Dec 2026', 'a preview chooses nothing');
  if (out && width === 1440) await shoot(tab.locator('.st-cal'), 'gallery-range-choosing');
  // Escape lets go of the first click and shows the span chosen before.
  await p.keyboard.press('Escape');
  assert.equal(await tab.locator('.st-cal.choosing').count(), 0, 'Escape cancels');
  await assertBand(days('2026-11-24', '2026-12-04'), 'after Escape');
  assert.equal(await pname(), '24 Nov to 4 Dec 2026');
  // Two clicks, the earlier day first and the later day first.
  await day('2026-11-10').click();
  await day('2026-11-20').click();
  assert.equal(await pname(), '10 to 20 Nov 2026');
  await assertBand(days('2026-11-10', '2026-11-20'), 'earlier day first');
  await day('2026-11-14').click();
  await day('2026-11-03').click();
  assert.equal(await pname(), '3 to 14 Nov 2026');
  await assertBand(days('2026-11-03', '2026-11-14'), 'later day first');
  // A drag from one month into the other, the span drawn as it goes.
  await p.mouse.move(...(await centre('2026-10-27')));
  await p.mouse.down();
  await p.mouse.move(...(await centre('2026-10-31')), { steps: 3 });
  await p.mouse.move(...(await centre('2026-11-02')), { steps: 3 });
  await assertBand(days('2026-10-27', '2026-11-02'), 'while dragging');
  await p.mouse.move(...(await centre('2026-11-05')), { steps: 3 });
  await p.mouse.up();
  assert.equal(await pname(), '27 Oct to 5 Nov 2026', 'a drag across both months');
  await assertBand(days('2026-10-27', '2026-11-05'), 'dragged');
  // A crossing span keeps both ends and every intermediate column.
  await day('2026-10-01').click();
  await day('2026-11-20').click();
  assert.equal(await pname(), '1 Oct to 20 Nov 2026');
  assert.equal(await tab.locator('.st-col').count(), 51);
  await assertBand(days('2026-10-01', '2026-11-20'), 'across months');
  await day('2026-10-31').click();
  await day('2026-10-01').click();
  assert.equal(await pname(), '1 to 31 Oct 2026');
  assert.deepEqual(await p.evaluate(() => window.reading.period), { from: '2026-10-01', to: '2026-10-31' });
  assert.equal(await pixels(tab), '0', 'the gallery has no October usage');
  assert.deepEqual(await tab.locator('.st-mgh').allTextContents(), ['September 2026', 'October 2026']);
  await assertBand(days('2026-10-01', '2026-10-31'), 'a whole month');
  // Spans that begin and end mid-week, on a Monday and on a Sunday, of one day and across the months, chosen in
  // either order, each seen while choosing and once chosen.
  const spans = [['2026-10-13', '2026-10-29'], ['2026-10-25', '2026-10-19'], ['2026-10-07', '2026-10-07'], ['2026-10-01', '2026-09-29'], ['2026-09-30', '2026-10-05']];
  for (const [a, b] of spans) {
    const [from, to] = a <= b ? [a, b] : [b, a];
    await day(a).click();
    await day(b).hover();
    await assertBand(days(from, to), from + ' to ' + to + ' while choosing');
    await day(b).click();
    await assertBand(days(from, to), from + ' to ' + to + ' chosen');
  }
  await tab.getByRole('button', { name: 'Back to this month' }).click();
  assert.equal(await pname(), 'December 2026');
  assert.equal(await tab.getByRole('region', { name: 'Choose a range' }).count(), 0);
}

/** The period arrows stay where they are: a quick run of real clicks at one point on an arrow steps the period once a
 *  click, and no period's name, kind of period or way back moves either arrow by a fraction of a pixel. The page notes
 *  every name it draws together with the arrows' boxes at that moment. */
async function assertArrowsStay(p, tab, where, scenario) {
  const boxes = () => tab.locator('.st-nav .st-ar').evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].join(' '); }));
  const home = await boxes();
  await tab.evaluate((el) => {
    const name = el.querySelector('.st-pname');
    window.named = [];
    window.namer?.disconnect();
    window.namer = new MutationObserver(() => window.named.push([name.textContent,
      [...el.querySelectorAll('.st-nav .st-ar')].map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height].join(' '); })]));
    window.namer.observe(name, { childList: true, characterData: true, subtree: true });
  });
  const taken = () => p.evaluate(() => { const n = window.named; window.named = []; return n; });
  const pname = () => tab.locator('.st-pname').textContent();
  const centre = async (label) => { const b = await tab.getByRole('button', { name: label, exact: true }).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const run = async (unit, n, far) => {
    const start = await pname();
    const back = await centre('Previous ' + unit);
    for (let i = 0; i < n; i++) await p.mouse.click(...back);
    const forward = await centre('Next ' + unit);
    const there = await taken();
    for (let i = 0; i < n; i++) await p.mouse.click(...forward);
    const again = await taken();
    const what = where + ', ' + n + ' clicks on each ' + unit + ' arrow';
    assert.equal(there.length, n, what + ': every click back lands');
    assert.equal(again.length, n, what + ': every click forward lands');
    assert.equal(new Set(there.map(([t]) => t)).size, n, what + ': a new period at each click');
    if (far) assert.equal(there.at(-1)[0], far, what);
    assert.equal(again.at(-1)[0], start, what + ': back where it began');
    assert.deepEqual([...new Set([...there, ...again].map(([, b]) => JSON.stringify(b)))], [JSON.stringify(home)], what + ': the arrows never move');
  };
  const kind = async (label) => {
    await tab.getByRole('group', { name: 'Period' }).getByRole('button', { name: label, exact: true }).click();
    assert.deepEqual(await boxes(), home, where + ': ' + label + ' leaves the arrows in place');
    await taken();
  };
  if (scenario === 'range') return run('range', 20, '18 to 28 Apr 2026');
  await kind('Day');
  await run('day', 20, 'Thu 19 Nov 2026');
  await kind('Week');
  await run('week', 20, '20 to 26 Jul 2026');
  await kind('Range');
  await kind('Month');
  await run('month', 12, 'December 2025');
}

/** Stop the clock before the first pointer event. Every crossing has to be
 *  complete by the next sample, with no row traversal or new figures block. */
async function hoverCost(browser, url, errors) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  p.on('pageerror', e => errors.push(String(e)));
  await p.clock.install({ time: Date.parse('2026-12-09T16:40:00Z') });
  await p.goto(url + '?case=long');
  await p.clock.pauseAt(new Date('2026-12-09T16:41:00Z'));
  await p.evaluate(() => {
    window.changes = new Set();
    new MutationObserver(list => {
      for (const m of list) {
        const el = m.target instanceof Element ? m.target : m.target.parentElement;
        changes.add(el.closest('.st-ug')?.dataset.row ?? (el.closest('.st-usage-slot') ? 'slot' : 'outside'));
      }
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  const sample = () => p.evaluate(() => {
    const slot = document.querySelector('.st-usage-slot');
    const card = slot.querySelector('.st-inspect');
    const result = {
      key: card?.dataset.inspecting, total: card?.querySelector('.st-num').textContent,
      described: [...document.querySelectorAll('.st-ug[aria-describedby]')].map(e => e.dataset.row),
      changed: [...changes].sort(), work: drawn(), same: card === window.previous,
      motions: slot.getAnimations({ subtree: true }).length,
      delayed: [slot, ...slot.querySelectorAll('*')].some(el => {
        const css = getComputedStyle(el);
        return css.animationName !== 'none' || css.transitionDuration.split(',').some(t => parseFloat(t) > 0);
      }),
    };
    window.previous = card;
    changes.clear();
    return result;
  });
  for (const [group, count] of [['Day', 30], ['Session', 400]]) {
    await p.getByRole('button', { name: group, exact: true }).evaluate(e => e.click());
    const rows = await p.locator('.st-ug').evaluateAll(els => els.map(e => {
      const b = e.getBoundingClientRect();
      return { key: e.dataset.row, total: e.querySelector('.st-num').textContent, x: b.left + 30, y: b.top + 16 };
    }));
    assert.equal(rows.length, count);
    const boxes = () => p.evaluate(() =>
      [...document.querySelectorAll('.st-usage-slot, .st-usage, .st-ug')].map(e => {
        const { x, y, width, height } = e.getBoundingClientRect();
        return [x, y, width, height];
      }));
    const layout = await boxes();
    await sample();
    const calls = new Set();
    for (let i = 0; i <= 8; i++) {
      const { x, y, key, total } = rows[i];
      await p.mouse.move(x, y, { steps: i ? 3 : 1 });
      const s = await sample();
      assert.deepEqual([s.key, s.total, s.described], [key, total, [key]], 'figures at once without advancing time');
      assert.deepEqual(s.changed, [key, 'slot', ...(i ? [rows[i - 1].key] : [])].sort());
      assert.deepEqual([s.motions, s.delayed], [0, false]);
      assert.deepEqual(await boxes(), layout, 'slot, list and every row stay put');
      const { work } = s;
      assert.deepEqual([work.table, work.diffed, work.rows, work.other], [0, 0, [], 0], 'no list render, row diff or unrelated component');
      assert.deepEqual([work.slot, work.detail], [1, 1]);
      if (i) {
        assert.ok(s.same, 'the figures block is reused');
        calls.add(work.slot + work.detail + work.inside);
      }
      await p.mouse.move(x + 2, y);
      const same = await sample();
      assert.deepEqual(same.changed, []);
      assert.deepEqual(same.work, { rows: [], diffed: 0, table: 0, slot: 0, detail: 0, inside: 0, other: 0 });
    }
    step(count + ' ' + group + ' rows, 8 crossings: ' + [...calls].join('/') + ' component calls per move, all in the slot, 0 row diffs, 0 replacements, 0 motions');
    await p.mouse.move(2, 2);
    assert.equal((await sample()).key, undefined);
  }
  await p.close();
}

/** Exercise the two independent highlights and inspect the same panel after
 *  shrinking it. A tap has no preceding mouse hover. */
async function usageHolds(browser, url, errors) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 1000 }, hasTouch: true });
  p.on('pageerror', e => errors.push(String(e)));
  await p.goto(url + '?case=month');
  const panel = p.locator('.st-usage-pn'), rows = panel.locator('.st-ug');
  const first = rows.nth(1), other = rows.nth(3);
  const a = await first.getAttribute('data-row'), b = await other.getAttribute('data-row');
  const away = () => p.mouse.move(1, 1);
  const check = async (shown, held) => {
    const actual = await panel.evaluate(el => {
      const picked = [...el.querySelectorAll('.st-ug[aria-pressed=true]')];
      return {
        shown: el.querySelector('.st-inspect')?.dataset.inspecting ?? null,
        held: picked.map(r => r.dataset.row),
        glow: picked.every(r => {
          const s = getComputedStyle(r);
          return s.boxShadow !== 'none' && s.outlineStyle === 'none' && r.getAnimations().length === 0;
        }),
        legend: !!el.querySelector('.st-lgs'),
        inline: el.querySelectorAll('.st-ulist .st-drow').length,
      };
    });
    assert.deepEqual(actual, { shown, held: held ? [held] : [], glow: true, legend: !shown, inline: 0 });
  };
  const picture = async label => { if (out) await shoot(panel, 'usage-' + label); };
  await panel.evaluate(e => e.scrollIntoView({ block: 'center' }));
  await first.hover();
  await check(a, null);
  await picture('pointer');
  await first.click();
  await away();
  await check(a, a);
  await picture('held');
  await other.hover();
  await check(b, a);
  await picture('preview');
  await panel.locator('.st-usage-slot').hover();
  await check(a, a);
  await other.click();
  await away();
  await check(b, b);
  await other.click();
  await check(b, null);
  await away();
  await check(null, null);
  await first.focus();
  await p.keyboard.press('Enter');
  await p.keyboard.press('Tab');
  await check(await rows.nth(2).getAttribute('data-row'), a);
  await rows.nth(2).blur();
  await check(a, a);
  await p.keyboard.press('Escape');
  await check(null, null);
  await first.click();
  await panel.getByRole('button', { name: 'Session', exact: true }).click();
  await check(null, null);
  const more = panel.locator('.st-ug.more');
  assert.equal(await more.evaluate(e => e.matches('[role],[aria-pressed],[tabindex]')), false);
  await more.click();
  await check(null, null);
  await first.click();
  await away();
  const session = await first.getAttribute('data-row');
  await check(session, session);
  await p.getByRole('button', { name: 'Previous month' }).click();
  await check(null, null);
  await p.goto(url + '?case=month');
  await p.setViewportSize({ width: 560, height: 1000 });
  await panel.evaluate(e => e.scrollIntoView({ block: 'center' }));
  const geometry = () => panel.evaluate(e => [...e.querySelectorAll('.st-usage-slot,.st-usage,.st-ug')].map(n => {
    const b = n.getBoundingClientRect();
    return [b.x, b.y, b.width, b.height];
  }));
  const before = await geometry(), slot = before.at(-1);
  assert.ok(slot[1] + slot[3] < before[0][1], 'the narrow slot is above the list');
  await first.tap();
  await check(a, a);
  assert.deepEqual(await geometry(), before);
  await picture('narrow');
  await first.tap();
  await check(null, null);
  await first.tap();
  await check(a, a);
  await other.hover();
  await check(b, a);
  await away();
  await check(a, a);
  assert.deepEqual(await geometry(), before);
  await first.tap();
  await check(null, null);
  await p.close();
}

const LAYOUT = /^(width|height|min-|max-|top|left|right|bottom|inset|margin|padding|grid|flex|gap|row-gap|column-gap|font-size|line-height|border(-\w+)?-width|all$)/;
/** The build-up plays in full when the Statistics are first drawn, never again while browsing, and a
 *  figure that stays as it was plays nothing. Every motion is read from its definition as it starts; a step is over once
 *  no motion it started still runs. No motion moves a layout property. */
async function buildUp(browser, url, errors) {
  const p = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'no-preference' });
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.addInitScript(() => {
    window.played = [];
    const note = (e, find) => {
      const a = find();
      if (!a) return;
      const props = a.effect.getKeyframes().flatMap((k) => Object.keys(k)).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k));
      window.played.push({ name: e.animationName ?? e.propertyName, end: a.effect.getComputedTiming().endTime, endless: a.effect.getTiming().iterations === Infinity,
        props: a.transitionProperty ? [a.transitionProperty] : props, panel: e.target.closest('.st-pn')?.getAttribute('aria-label') ?? 'page', total: !!e.target.closest('.st-total') });
    };
    const of = (e) => document.getAnimations().filter((a) => a.effect.target === e.target && (a.effect.pseudoElement ?? '') === (e.pseudoElement ?? ''));
    document.addEventListener('animationstart', (e) => note(e, () => of(e).find((a) => a.animationName === e.animationName)), true);
    document.addEventListener('transitionrun', (e) => note(e, () => of(e).find((a) => a.transitionProperty === e.propertyName)), true);
  });
  const tab = p.locator('.st-tab');
  const settle = async (what) => {
    // Over when no motion that ends still runs.
    await p.waitForFunction(() => !document.getAnimations().some((a) => a.effect.getTiming().iterations !== Infinity && a.playState === 'running'), null, { timeout: 15000 });
    const got = await p.evaluate(() => { const g = window.played; window.played = []; return g; });
    const props = [...new Set(got.flatMap((g) => g.props))];
    assert.deepEqual(props.filter((k) => LAYOUT.test(k.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase()))), [], what + ': no motion moves a layout property');
    const ending = got.filter((g) => !g.endless);
    const builds = ending.filter(g => /^st-(pxin|nz|grow|up)$/.test(g.name));
    return { builds: builds.length, n: ending.length, end: Math.max(0, ...builds.map((g) => g.end)),
      names: [...new Set(builds.map((g) => g.name))].sort(), panels: [...new Set(ending.map((g) => g.panel))].sort(), total: ending.filter((g) => g.total).length };
  };
  await p.goto(url + '?case=month');
  await tab.waitFor();
  const first = await settle('the first drawing');
  assert.equal(await tab.evaluate((e) => e.classList.contains('quick')), false);
  assert.deepEqual(first.names, ['st-grow', 'st-nz', 'st-pxin', 'st-up'], 'the first drawing builds up in full');
  assert.ok(Math.abs(first.end - 440) < .5, 'the opening uses a single arrival clock without row delays: ' + first.end);
  const noEntrance = (s, what) => {
    assert.equal(s.builds, 0, what + ': no entrance animation');
    assert.ok(!s.panels.includes('Limits'), what + ': Limits stays still');
  };
  // Transitions on the layout itself are none: what eases is colour, shadow, opacity, transform, clip and mask.
  const easing = await tab.evaluate((root) => [...root.querySelectorAll('*')].flatMap((el) => {
    const s = getComputedStyle(el), props = s.transitionProperty.split(', '), times = s.transitionDuration.split(', ');
    return props.filter((k, i) => parseFloat(times[i % times.length]) > 0).map((k) => k);
  }));
  assert.deepEqual([...new Set(easing)].filter((k) => LAYOUT.test(k)), [], 'no transition on a layout property');
  await tab.getByRole('button', { name: 'Previous month' }).click();
  noEntrance(await settle('a step of the month'), 'a step of the month');
  assert.equal(await tab.evaluate((e) => e.classList.contains('browsing')), true);
  await tab.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Week', exact: true }).click();
  noEntrance(await settle('a switch to the week'), 'a switch to the week');
  await tab.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Month', exact: true }).click();
  noEntrance(await settle('a switch to the month'), 'a switch to the month');
  // What stays as it was plays nothing: a new grouping moves only the usage rows, choosing a range only the days.
  const grouped = await (async () => { await tab.getByRole('group', { name: 'Group usage by' }).getByRole('button', { name: 'Model' }).click(); return settle('a new grouping'); })();
  noEntrance(grouped, 'a new grouping');
  assert.ok(grouped.panels.every(p => p === 'Usage'), 'a new grouping moves only the usage rows');
  await tab.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Range', exact: true }).click();
  const picking = await settle('the days to choose from');
  assert.equal(picking.total, 0, 'the Total stays still while its period stays');
  await tab.getByRole('button', { name: 'Back to this month' }).count() && await tab.getByRole('button', { name: 'Back to this month' }).click();
  await tab.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Month', exact: true }).click();
  await settle('back to the month');
  await tab.getByRole('button', { name: 'Show align52 statistics' }).click();
  noEntrance(await settle('a project opened'), 'a project opened');
  await tab.getByRole('button', { name: 'All projects' }).click();
  noEntrance(await settle('back to all projects'), 'back to all projects');
  step('the first drawing builds up in ' + Math.round(first.end) + ' ms, browsing starts zero entrance animations');
  await p.close();
}

// ——— The gallery: invented readings shaped like the chosen draft ———

async function gallery(browser, temp) {
  const ui = path.resolve(__dirname, '../ui'), dir = path.join(temp, 'gallery');
  const { build } = await import(require('node:url').pathToFileURL(path.join(ui, 'node_modules/vite/dist/node/index.js')).href);
  await build({ root: ui, configFile: path.join(ui, 'vite.config.ts'), logLevel: 'error', build: {
    outDir: dir, emptyOutDir: true, rollupOptions: { input: path.join(ui, 'src/workspace/statistics-gallery/index.html') },
  } });
  const server = await serve(dir);
  const url = server.url + '/src/workspace/statistics-gallery/index.html';
  const errors = [];
  const page = async (width, motion = 'reduce', dpr = 1) => {
    const p = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: dpr, reducedMotion: motion });
    p.on('pageerror', (e) => errors.push(String(e)));
    p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    return p;
  };
  const go = async (p, scenario) => {
    await p.goto(url + '?case=' + scenario);
    const tab = p.locator('.st-tab');
    await tab.waitFor();
    return tab;
  };
  const titles = (tab) => tab.locator('.st-pn').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
  try {
    // Figures arrive once. Only fresh working samples mark a lane, and even they settle.
    const moving = await page(1440, 'no-preference');
    for (const scenario of ['sparse', 'month']) {
      const tab = await go(moving, scenario);
      // What moves is read from its definition, and what never ends from the animations that run.
      const motion = await tab.evaluate((el) => {
        const all = el.getAnimations({ subtree: true });
        const endless = all.filter((a) => a.effect.getTiming().iterations === Infinity);
        return {
          glyphs: el.querySelectorAll('.st-total .st-pix [data-glyph]').length,
          rising: [...el.querySelectorAll('.st-total .st-pix [data-glyph]')].filter((e) => getComputedStyle(e).animationName === 'st-pxin').length,
          endless: endless.map((a) => a.animationName),
          working: el.querySelectorAll('.st-lrow[data-state=working]').length,
          marks: all.filter((a) => a.animationName === 'st-ld' && a.effect.target.closest('.st-lrow[data-state=working] .st-ld')).length,
        };
      });
      assert.ok(motion.glyphs > 0);
      assert.equal(motion.rising, motion.glyphs, 'every glyph of the Total rises out of noise');
      assert.deepEqual(motion.endless, [], 'no motion loops between samples');
      assert.equal(motion.marks, motion.working, 'one live mark for each working session');
      assert.equal(motion.marks > 0, scenario === 'month', scenario + ': motion only while sessions run');
    }
    await moving.close();
    for (const width of [1440, 720, 366]) {
      const p = await page(width);
      for (const scenario of ['month', 'week', 'day', 'range', 'choosing', 'empty', 'sparse', 'one', 'large', 'novalue', 'project']) {
        const tab = await go(p, scenario);
        const where = scenario + ' at ' + width;
        await assertNoPlaceholders(tab);
        await assertLaidOut(tab);
        await assertNarrows(tab, where);
        const panels = await titles(tab);
        if (scenario === 'empty') {
          assert.deepEqual(panels, ['Total', 'Tokens over time', 'Usage', 'Projects']);
          assert.equal(await pixels(tab), '0');
          assert.equal(await tab.locator('.st-stk i, .st-ug').count(), 0);
          continue;
        }
        const expected = {
          month: ['Total', 'Running now', 'Limits', 'Tokens over time', 'Usage', 'Projects'],
          sparse: ['Total', 'Limits', 'Tokens over time', 'Usage', 'Projects'],
          range: ['Choose a range', 'Total', 'Running now', 'Limits', 'Tokens over time', 'Usage', 'Projects'],
          project: ['Total', 'Running now', 'Agents', 'Tokens over time', 'Usage'],
        };
        assert.deepEqual(panels, expected[scenario] ?? expected[scenario === 'choosing' ? 'range' : 'month'], where);
        const types = await tab.locator('.st-clabs [data-type]').evaluateAll((els) => els.map((e) => [e.dataset.type, getComputedStyle(e.querySelector('.st-sw')).backgroundColor]));
        assert.deepEqual(types, scenario === 'sparse' ? [['input', TYPE_COLOURS.input]] : TYPES.map((t) => [t, TYPE_COLOURS[t]]), where + ': types in their own colours');
        // The Total's value is the sum of the priced rows, in its own half; without a priced row there is no half.
        const valued = scenario !== 'sparse';
        assert.equal(await tab.locator('.st-total .st-half.val').count(), valued ? 1 : 0, where + ': a value wherever a row has one');
        assert.equal(await tab.locator('.st-usage-pn').getByText('API value').count(), 0, where + ': usage rows carry no value');
        if (valued) {
          const want = await p.evaluate(() => { const v = window.reading; return v.days.filter((r) => r.day >= v.period.from && r.day <= v.period.to && (!v.project || r.project === v.project.project)).reduce((n, r) => n + (r.value_usd ?? 0), 0); });
          assert.equal(await tab.locator('.st-total .st-half.val .st-pix').getAttribute('aria-label'), usdWords(want), where + ': the value is the sum of the priced rows');
        }
        const makers = await tab.locator('.st-tokens .st-lgline [data-agent]').evaluateAll((els) => els.map((e) => e.dataset.agent));
        if (scenario === 'one') assert.deepEqual(makers, ['codex']);
        if (scenario === 'sparse') {
          assert.deepEqual(makers, ['claude']);
          assert.equal(await tab.getByText('This device').count(), 0, 'without Elsewhere only Used');
          assert.deepEqual(await tab.locator('.st-l3hd > span').allTextContents(), ['Window', '', 'Used', 'Resets']);
          assert.deepEqual(await tab.locator('.st-usage-pn .st-seg button').allTextContents(), ['Day', 'Model', 'Session', 'Project']);
        }
        if (scenario === 'month') {
          // This device is Used less Elsewhere.
          const weekly = tab.locator('.st-l3[data-agent=claude] [data-window="weekly:seven_day"] .st-num .st-od-t');
          assert.deepEqual(await weekly.allTextContents(), ['59 %', '47 %', '12 %']);
          assert.deepEqual(await tab.locator('.st-l3').evaluateAll((els) => els.map((e) => e.dataset.agent)), ['claude', 'codex', 'agy']);
          assert.equal(await tab.locator('[data-window^="other:"]').count(), 0, 'an unknown window has no row');
          assert.deepEqual(await tab.locator('.st-lrow').evaluateAll((els) => els.map((e) => e.dataset.state)), ['working', 'waiting', 'working', 'working', 'waiting', 'working']);
          assert.equal(await tab.locator('.st-lrow[data-state=waiting] .st-blk.wait').count(), 2, 'a waiting lane ends in the waiting colour');
          assert.equal(await tab.locator('.st-col').count(), 31);
          assert.equal(await tab.locator('.st-col.fut').count(), 22, 'the days still to come are drawn as the shape of the month');
          assert.equal(await tab.locator('.st-pname').textContent(), 'December 2026');
          assert.equal(await tab.getByRole('button', { name: 'Next month' }).isDisabled(), true);
          assert.equal(await tab.getByRole('button', { name: 'Back to this month' }).count(), 0, 'no way back at the current month');
          const row = tab.locator('.st-ug[data-row="2026-12-07"]');
          await checkUsageRow(p, tab.locator('.st-usage-pn'), row, where, async (inspector) => {
            assert.ok(await inspector.evaluate((e) => e.getBoundingClientRect().height) > 100, 'the inspector shows the breakdown');
            assert.deepEqual(await inspector.locator('.st-pcols [data-type]').evaluateAll((els) => els.map((e) => e.dataset.type)), TYPES);
            const bars = await inspector.locator('.st-drow[data-agent]').evaluateAll((els) => els.map((e) => [e.dataset.agent, getComputedStyle(e.querySelector('.st-mbar')).backgroundColor]));
            assert.ok(bars.length >= 5 && bars.every(([a, c]) => MAKER_COLOURS[a] === c), "models in their maker's colour: " + JSON.stringify(bars));
            if (out && width === 1440) await shoot(tab.locator('.st-usage-pn'), 'gallery-usage-hover');
          });
          // A project row opens that project's statistics, and All projects leads back.
          await tab.getByRole('button', { name: 'Show align52 statistics' }).click();
          await tab.locator('.st-back').waitFor();
          assert.equal(await tab.locator('.st-pj b').textContent(), 'align52');
          assert.deepEqual(await titles(tab), ['Total', 'Running now', 'Agents', 'Tokens over time', 'Usage']);
          assert.match(await tab.locator('.st-total .st-caps').textContent(), /of all projects/);
          assert.deepEqual(await tab.locator('.st-usage-pn .st-seg button').allTextContents(), ['Day', 'Model', 'Session', 'Project']);
          await tab.getByRole('button', { name: 'All projects' }).click();
          await tab.getByRole('region', { name: 'Projects' }).waitFor();
          assert.equal(await tab.locator('.st-back').count(), 0);
          // The arrows step the month; the way back appears away from now and takes the tab back.
          await tab.getByRole('button', { name: 'Previous month' }).click();
          assert.equal(await tab.locator('.st-pname').textContent(), 'November 2026');
          await tab.getByRole('button', { name: 'Back to this month' }).click();
          assert.equal(await tab.locator('.st-pname').textContent(), 'December 2026');
        }
        if (scenario === 'novalue') {
          // A row without a list price leaves its value out and takes nothing from the rest.
          assert.equal(await tab.locator('.st-projects .st-prow').count() > 0, true);
          assert.equal(await tab.locator('.st-total .st-half.val .st-vrow').count() > 0, true, 'the projects with their value');
        }
        if (scenario === 'week') {
          assert.equal(await tab.locator('.st-pname').textContent(), '7 to 13 Dec 2026');
          assert.equal(await tab.locator('.st-col').count(), 7);
        }
        if (scenario === 'day') {
          assert.equal(await tab.locator('.st-pname').textContent(), 'Wed 9 Dec 2026');
          assert.equal(await tab.locator('.st-col').count(), 24);
          assert.deepEqual(await tab.locator('.st-usage-pn .st-seg button').allTextContents(), ['Day', 'Model', 'Session', 'Project']);
          await tab.getByRole('button', { name: 'Previous day' }).click();
          assert.equal(await tab.locator('.st-pname').textContent(), 'Tue 8 Dec 2026');
          await tab.getByRole('button', { name: 'Back to today' }).click();
          assert.equal(await tab.locator('.st-pname').textContent(), 'Wed 9 Dec 2026');
        }
        if (scenario === 'range') {
          try { await rangePicker(p, tab, width); } catch (error) {
            const measured = await p.evaluate(() => {
              const { period, days } = window.reading;
              return {
                clicks: window.rangeClicks.slice(-4), period,
                heading: document.querySelector('.st-pname')?.textContent,
                pending: document.querySelector('.st-pending')?.textContent,
                total: document.querySelector('.tok .st-pix')?.getAttribute('aria-label'),
                sum: days.filter((d) => d.day >= period.from && d.day <= period.to).reduce((n, d) => n + d.tokens.total, 0),
                months: [...document.querySelectorAll('.st-mgh')].map((e) => e.textContent),
                caps: [...document.querySelectorAll('.st-cd:is(.s,.e)')].map((e) => e.dataset.day),
              };
            }).catch(String);
            console.error('Range picker at ' + width, measured);
            throw error;
          }
        }
        if (scenario === 'project' && out && width === 1440) await shoot(tab, 'gallery-project');
        if (out && width === 1440 && (scenario === 'month' || scenario === 'week')) await shoot(tab, 'gallery-' + scenario);
        await assertNoPlaceholders(tab);
      }
      await p.close();
    }
    // Columns take their widths from what they hold: in every grouping, with a row held, no two cells meet.
    for (const width of [1440, 1024, 720]) {
      const p = await page(width);
      for (const scenario of ['month', 'large', 'novalue', 'project']) {
        const tab = await go(p, scenario);
        await assertCellsApart(tab, scenario + ' at ' + width);
        for (const group of await tab.locator('.st-usage-pn .st-seg button').allTextContents()) {
          await tab.getByRole('group', { name: 'Group usage by' }).getByRole('button', { name: group, exact: true }).click();
          if (out && width === 1440 && scenario === 'month' && group === 'Session') await shoot(tab.locator('.st-usage-pn'), 'gallery-usage-session');
          const first = tab.locator('.st-ug:not(.more)').first();
          await checkUsageRow(p, tab, first, scenario + ' by ' + group + ' at ' + width);
        }
      }
      await p.close();
    }
    step('hover, focus and holds leave rows in place, no two cells meet at 1440, 1024 and 720');
    for (const width of [1440, 720, 366]) {
      const p = await page(width);
      for (const scenario of ['month', 'range', 'project']) await assertArrowsStay(p, await go(p, scenario), scenario + ' at ' + width, scenario);
      await p.close();
    }
    step('a run of clicks on a period arrow lands every time and the arrows never move');
    await hoverCost(browser, url, errors);
    await usageHolds(browser, url, errors);
    step('hold, temporary preview, replacement, release, grouping, period and narrow touch');
    await buildUp(browser, url, errors);
    assert.deepEqual(errors, [], 'the gallery reported no error');
  } finally {
    await server.close();
  }
}
const shoot = (locator, label) => locator.screenshot({ path: path.join(out, label + '-' + name + '.png'), animations: 'disabled' });

async function flow(browser, url) {
  const { checkFlow } = require('./statistics-flow.cjs');
  for (const mode of ['joined', 'offline', 'project']) step(await checkFlow(browser, url, mode));
}

async function main() {
  const temp = temporaryFolder(path.join(os.tmpdir(), 'stv-'));
  if (process.argv.includes('--gallery-only')) {
    const browser = await engine.launch();
    try { return await gallery(browser, temp); } finally { await browser.close(); }
  }
  if (process.argv.includes('--flow-only')) {
    const server = await serve(path.resolve(__dirname, '../ui/dist'));
    let browser;
    try {
      browser = await engine.launch();
      return await flow(browser, server.url);
    } finally { await browser?.close(); await server.close(); }
  }
  const root = path.join(temp, 'align52'), notes = path.join(temp, 'notes'), ledger = path.join(temp, 'ledger');
  for (const folder of [root,notes,ledger]) checkout(folder);
  const records = scene('beside'), P = records.ids.projects.cuegrid, Q = records.ids.projects.fieldnotes, L = records.ids.projects.ledger;
  const T = new Date(2028, 2, 19, 14, 40).getTime();
  const zone = -new Date(T).getTimezoneOffset();
  // The session that waits on the person runs in one of the scene's terminals, so its row can show it.
  const F = figures(T, P, Q, L, records.ids.timer.terminal);
  const core = await pageService(temp);
  const device = core.rpc;
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  let browser;
  try {
    browser = await engine.launch();
    await device('fixture.clock', { now: T });
    await device('project.add', { id: P, folder: root });
    await device('project.add', { id: Q, folder: notes });
    await device('project.add', { id: L, folder: ledger });
    await addPages(device,P,['board','core','record','site','workspace-window']);
    await addPages(device,Q,['notes']);
    await addPages(device,L,['ledger']);
    await device('fixture.usage', F.fixture);
    // The service reads the agents' folders, each project's plan and its git in the background; the figures are whole once all are read.
    const ask = (project) => device('usage.read', { day: null, zone, refresh: false, project, from: null, to: null });
    for (let i = 0; ; i++) {
      const [p, q, l] = [await ask(P), await ask(Q), await ask(L)];
      if (p.read !== null && p.project?.lines_known === 'measured' && q.project?.lines_known === 'measured' && l.project?.lines_known === 'measured' && p.project.parts.length) break;
      if(i>200) throw Error("The fixture figures did not arrive.");
      await new Promise((ok) => setTimeout(ok, 50));
    }

    step('the service holds the figures');

    const shown = structuredClone(records);
    Object.assign(shown.projects.find((p) => p.id === P), { name: 'align52', folder: root });
    Object.assign(shown.projects.find((p) => p.id === Q), { folder: notes });
    Object.assign(shown.projects.find((p) => p.id === L), { folder: ledger });
    for (const [id, name] of [['agy', 'Antigravity'], ['pi', 'Pi'], ['opencode', 'OpenCode']]) {
      shown.agents.push({ ...shown.agents.find((a) => a.id === 'claude'), id, name });
    }
    shown.liveFromService = true;
    const VIEW = { width: 1440, height: 900 };
    // The overview in the workspace window, a project's statistics in the window of its plan.
    const openPage = async (query, records = shown) => {
      const p = await open(browser, { label: 'workspace', records, url: server.url, viewport: VIEW, dpr: out ? 2 : 1, projectFixture: await core.connect(), fixed: T,
        query, init: 'localStorage.setItem("align52.lastProject",' + JSON.stringify(P) + ');' });
      p.setDefaultTimeout(12000);
      await p.waitForFunction(() => window.__ws?.ui.ready, null, { timeout: 12000 });
      pages.push(p);
      return p;
    };
    const pages = [];
    /** Waits until `get` gives `want` (the tab keeps its figures while the next period loads), then compares once more. */
    const until = async (get, want, what) => {
      let got;
      for (let i = 0; i < 120; i++) {
        got = await get();
        if (JSON.stringify(plain(got)) === JSON.stringify(want)) break;
        await new Promise((ok) => setTimeout(ok, 50));
      }
      assert.deepEqual(got, want, what);
    };
    const inspect = async (page, project) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const stats = page.getByRole('region', { name: 'Statistics', exact: true });
      const tab = stats.locator('.st-tab');
      await tab.waitFor();
      assert.equal(await tab.evaluate((e) => e.classList.contains('quick')), false, 'the first open in a window builds up in full');
      const titles = () => tab.locator('.st-pn').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
      const pname = () => tab.locator('.st-pname').textContent();
      const press = (label) => tab.getByRole('button', { name: label, exact: true }).click();
      const columns = () => tab.locator('.st-col').count();
      const period = (label) => tab.getByRole('group', { name: 'Period' }).getByRole('button', { name: label, exact: true }).click();
      // The Total of a period is the service's rows of its days, to the token, with each type in its own colour.
      const total = async (from, to, mine = project) => {
        const view = await device('usage.read', { project: mine ? P : null, day: from === to ? from : null, zone, refresh: false, from, to });
        const parts = partsOf(view.days.filter((r) => r.day >= from && r.day <= to && (!mine || r.project === P)));
        assert.ok(parts.total > 0, from + ' to ' + to + ' counts tokens');
        await until(() => pixels(tab), fmt(parts.total), 'the Total of ' + from + ' to ' + to);
        await assertTypes(tab, parts);
        assert.equal(await tab.locator('.st-total .st-half.val').count(), 0, 'no value half where the service names no value');
        return parts.total;
      };
      await until(pname, 'March 2028');
      const month = await total('2028-03-01', '2028-03-31');
      assert.deepEqual(await titles(), project ? ['Total', 'Running now', 'Agents', 'Tokens over time', 'Usage']
        : ['Total', 'Running now', 'Limits', 'Tokens over time', 'Usage', 'Projects']);
      await assertNoPlaceholders(tab);
      await assertLaidOut(tab);
      assert.equal(await tab.locator('[data-agent=pi], [data-agent=opencode]').count(), 0, 'an agent without figures has no entry');
      assert.equal(await tab.locator('table, [role=tooltip]').count(), 0);
      assert.equal(await columns(), 31);
      assert.equal(await tab.locator('.st-col.fut').count(), 12);
      assert.ok(await tab.getByRole('button', { name: 'Next month' }).isDisabled());
      assert.equal(await tab.getByRole('button', { name: 'Back to this month' }).count(), 0);
      assert.deepEqual(await tab.locator('.st-lrow').evaluateAll((els) => els.map((e) => e.dataset.agent + ' ' + e.dataset.state).sort()),
        project ? ['claude working', 'codex working'] : ['claude waiting', 'claude working', 'codex working'], 'a lane for each session that runs, none for one only started');
      if (!project) {
        const limits = await tab.locator('.st-l3').evaluateAll((els) => els.map((e) => [e.dataset.agent,
          [...e.querySelectorAll('.st-l3row')].map((r) => r.firstElementChild.textContent + ' ' + r.querySelector('.st-num .st-od-t').textContent)]));
        assert.deepEqual(limits.sort(), [['agy', ['gemini-pro 38 %']], ['claude', ['Weekly 24.9 %', 'Fable 17 %']], ['codex', ['Weekly 1.2 %']]], 'an absent or unknown window has no row');
        assert.equal(await tab.getByText('This device').count(), 0, 'without Elsewhere a limit shows what is used');
        assert.deepEqual(await tab.locator('.st-prow').evaluateAll((els) => els.map((e) => e.dataset.project)), [P, Q, L], 'a row for each project that counts tokens; other folders open no project');
      }
      // The arrows and the period keys step through the service's calendar; the way back shows only away from now.
      await press('Previous month');
      await until(pname, 'February 2028');
      assert.notEqual(await total('2028-02-01', '2028-02-29'), month);
      assert.equal(await columns(), 29, 'a leap February');
      await press('Back to this month');
      await until(pname, 'March 2028');
      await period('Week');
      await until(pname, '13 to 19 Mar 2028');
      await total('2028-03-13', '2028-03-19');
      assert.equal(await columns(), 7);
      await period('Day');
      await until(pname, 'Sun 19 Mar 2028');
      await total('2028-03-19', '2028-03-19');
      assert.equal(await columns(), 24, 'a day in hours');
      assert.deepEqual(await tab.locator('.st-usage-pn .st-seg button').allTextContents(), ['Day', 'Model', 'Session', 'Project']);
      await press('Previous day');
      await until(pname, 'Sat 18 Mar 2028');
      await press('Back to today');
      await until(pname, 'Sun 19 Mar 2028');
      await period('Month');
      await until(pname, 'March 2028');
      await until(() => pixels(tab), fmt(month), 'month settled before inspecting its rows');
      // Check the previewed and held figures against the service.
      assert.deepEqual(await tab.locator('.st-usage-pn .st-seg button').allTextContents(), ['Day', 'Model', 'Session', 'Project']);
      const row = tab.locator('.st-ug[data-row="2028-03-19"]');
      const today = partsOf((await device('usage.read', { project: project ? P : null, day: null, zone, refresh: false, from: '2028-03-01', to: '2028-03-31' }))
        .days.filter((r) => r.day === '2028-03-19' && (!project || r.project === P)));
      await checkUsageRow(page, tab.locator('.st-usage-pn'), row, project ? 'project' : 'device', async (inspector) => {
        assert.ok(await inspector.evaluate((e) => e.getBoundingClientRect().height) > 40, 'the inspector shows the breakdown');
        assert.deepEqual(await inspector.locator('.st-pcols [data-type]').evaluateAll((els) => els.map((e) => [e.dataset.type, e.querySelector('.st-num').textContent])),
          TYPES.filter((t) => today[t] > 0).map((t) => [t, fmt(today[t])]));
        const bars = await inspector.locator('.st-drow[data-agent]').evaluateAll((els) => els.map((e) => [e.dataset.agent, getComputedStyle(e.querySelector('.st-mbar')).backgroundColor]));
        assert.ok(bars.length > 0 && bars.every(([a, c]) => MAKER_COLOURS[a] === c), "models in their maker's colour: " + JSON.stringify(bars));
      });
      // A range is two clicks across the month grid.
      await period('Range');
      await tab.getByRole('region', { name: 'Choose a range' }).waitFor();
      await tab.locator('.st-cd[data-day="2028-02-01"]').click();
      await tab.locator('.st-cd[data-day="2028-03-19"]').click();
      await until(pname, '1 Feb to 19 Mar 2028');
      await total('2028-02-01', '2028-03-19');
      assert.equal(await columns(), 48);
      if (!project) {
        await page.mouse.move(0,0);
        await require('./review-shot.cjs')(page, 'statistics', async () => {
          assert.equal(await tab.locator('.st-cd.in').count(), 48);
        });
      }
      // Four of the 500 largest sessions in the shared reading are outside P.
      assert.equal(await tab.locator('.st-details').innerText(), project ? 'Details for 496 of 508' : 'Details for 500 of 512');
      if (!project) {
        await page.keyboard.press('Escape');
        await require('./review-shot.cjs')(page, 'statistics-figures');
        await tab.getByRole('group',{name:'Group usage by'}).getByText('Session',{exact:true}).click();
        const sums = await tab.locator('.st-ug .st-urow .st-num').evaluateAll(nodes =>
          nodes.reduce((sum,n) => sum + Number(n.textContent.replaceAll(',', '')), 0));
        assert.equal(sums, Number((await pixels(tab)).replaceAll(',', '')));
        await period('Range');
      }
      await tab.locator('.st-cd[data-day="2028-03-10"]').click();
      await tab.locator('.st-cd[data-day="2028-03-16"]').click();
      await until(pname, '10 to 16 Mar 2028');
      await total('2028-03-10', '2028-03-16');
      if (out) await shoot(stats, 'app-range' + (project ? '-project' : ''));
      await press('Back to this month');
      await until(pname, 'March 2028');
      if (!project) {
        // A project row opens that project's statistics in the tab, and All projects leads back.
        await tab.getByRole('button', { name: 'Show align52 statistics' }).click();
        await tab.locator('.st-back').waitFor();
        assert.equal(await tab.locator('.st-pj b').textContent(), 'align52');
        await total('2028-03-01', '2028-03-31', true);
        assert.deepEqual(await titles(), ['Total', 'Running now', 'Agents', 'Tokens over time', 'Usage']);
        assert.match(await tab.locator('.st-total .st-caps').textContent(), /of all projects/);
        await press('All projects');
        await tab.getByRole('region', { name: 'Projects' }).waitFor();
        await until(() => pixels(tab), fmt(month), 'back to all projects');
      } else {
        assert.equal(await tab.locator('.st-back').count(), 0, 'a project window shows its own project only');
        assert.match(await tab.locator('.st-total .st-caps').textContent(), /of all projects/);
      }
      if (out) await shoot(stats, 'app-' + (project ? 'project' : 'month'));
      await assertNoPlaceholders(tab);
      assert.equal(await tab.evaluate((el) => el.getAnimations({ subtree: true }).length), 0);
      step(project ? 'project statistics passed' : 'device statistics passed');
    };
    const devicePage=await openPage('');
    await devicePage.locator('.side-foot .foot-limits button').first().click();
    await inspect(devicePage,false);
    // A later open of the Statistics in the same window plays the short build-up.
    await devicePage.locator(`.side [data-workspace="${P}"] .name`).click();
    await devicePage.locator('.statistics').waitFor({ state: 'detached' });
    await devicePage.locator('.side-foot .foot-limits button').first().click();
    await devicePage.locator('.st-tab').waitFor();
    assert.equal(await devicePage.locator('.st-tab.quick').count(), 1, 'a later open of the Statistics builds up in short');
    step('a later open builds up in short');
    const projectPage=await openPage('?project='+P+'&window=w1', boardWindow(shown, P));
    await projectPage.getByRole('button',{name:'Statistics',exact:true}).last().click();
    await inspect(projectPage,true);
    for (const p of pages) assert.deepEqual(p.errors, [], 'the page reported no error');
    await flow(browser, server.url);
    await gallery(browser,temp);
    console.log(name + ': both Statistics windows and gallery passed.');
  } finally {
    await browser?.close();
    await server.close();
    await core.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
