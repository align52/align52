// Check the device and project Statistics panes against the same disposable service.
// node scripts/statistics-check.cjs [--webkit] [--pictures <dir>]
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
    ({ session: uuid7(n), agent, agent_session, project, terminal, state, doing, since, tokens: m === null ? null : Math.round(m * M), tokens_at: since, worker });
  const now = [
    live('claude', 'cc-1', P, 'working', h(14, 10), 72, [{ word: 'writing', at: 'workspace-window/overview', part: 'workspace-window/overview', name: 'Workspace window', since: h(14, 20) }], false, 1),
    live('codex', 'cx-1', P, 'working', h(11, 40), 121, [{ word: 'building', at: 'board/overview', part: 'board/overview', name: 'Board order', since: h(11, 40) }], true, 2),
    live('claude', 'cc-3', Q, 'waiting', h(14, 31), 9, [], false, 3, terminal),
    live('agy', 'ag-l', L, 'prompt', null, null, [], false, 4),
  ];
  return { day, h, ago, fixture: { sessions, limits, waits, writes, commits, now } };
}

/** Decode an 8-bit non-interlaced PNG buffer into { width, height, channels, data }. */
function decodePng(buf) {
  let pos = 8, width = 0, height = 0, colorType = 0;
  const parts = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      assert.equal(body[8], 8, 'expected 8-bit PNG');
      colorType = body[9];
      assert.equal(body[12], 0, 'expected non-interlaced PNG');
    } else if (type === 'IDAT') parts.push(body);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  assert.ok(channels > 0, 'unsupported PNG color type ' + colorType);
  const raw = zlib.inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const data = Buffer.alloc(height * stride);
  const paeth = (a, b, c) => {
    const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= channels ? data[dst + i - channels] : 0;
      const b = y > 0 ? data[dst - stride + i] : 0;
      const c = y > 0 && i >= channels ? data[dst - stride + i - channels] : 0;
      data[dst + i] = (x + (filter === 1 ? a : filter === 2 ? b : filter === 3 ? ((a + b) >> 1) : filter === 4 ? paeth(a, b, c) : 0)) & 255;
    }
  }
  return { width, height, channels, data };
}

async function assertHistoryHover(browser, url) {
  const configs = [
    { width: 1580, dpr: 2, ranges: ['month', 'day', 'week'] },
    { width: 1320, dpr: 2, ranges: ['month', 'day', 'week'] },
    { width: 1005, dpr: 1.5, ranges: ['month', 'day', 'week'] },
    { width: 720, dpr: 1, ranges: ['month', 'day', 'week'] },
  ];
  for (const { width, dpr, ranges } of configs) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, deviceScaleFactor: dpr, reducedMotion: 'reduce' });
    try {
      for (const range of ranges) {
        await page.goto(url + '?case=' + range);
        const slider = page.locator('.stat-history [role=slider]');
        await slider.waitFor();
        for (const sub of range === 'month' ? ['current', 'prev'] : ['current']) {
          if (sub === 'prev') {
            await page.getByRole('button', { name: 'Previous month', exact: true }).click();
            await page.locator('.stat-history [data-buckets="29"]').waitFor();
          }
          const raster = slider.locator('.stat-raster');
          await raster.scrollIntoViewIfNeeded();
          const meta = await slider.evaluate((el) => {
            const svg = el.querySelector('.stat-raster > svg');
            const [,, vw, vh] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
            const box = svg.getBoundingClientRect();
            const bg = getComputedStyle(el.closest('.stat-panel')).backgroundColor.match(/\d+/g).map(Number);
            return { count: Number(el.dataset.buckets), cols: vw / 4, rows: vh / 4, bg, box: { x: box.x, y: box.y, width: box.width, height: box.height } };
          });
          const span = (i) => {
            const x = Math.floor((i * meta.cols) / meta.count);
            const end = Math.floor(((i + 1) * meta.cols) / meta.count);
            return { x, width: Math.max(1, end - x - (range === 'week' ? 0 : 1)), end };
          };
          const base = decodePng(await raster.screenshot());
          const sampleY = Math.min(base.height - 1, Math.round(((48 * 4 + 1.5) / (meta.rows * 4)) * base.height));
          const isLit = (img, col) => {
            const px = Math.min(img.width - 1, Math.max(0, Math.round(((col * 4 + 1.5) / (meta.cols * 4)) * img.width)));
            const off = (sampleY * img.width + px) * img.channels;
            const contrast =
              Math.abs(base.data[off] - meta.bg[0]) +
              Math.abs(base.data[off + 1] - meta.bg[1]) +
              Math.abs(base.data[off + 2] - meta.bg[2]);
            const diff =
              Math.abs(img.data[off] - base.data[off]) +
              Math.abs(img.data[off + 1] - base.data[off + 1]) +
              Math.abs(img.data[off + 2] - base.data[off + 2]);
            return diff <= Math.max(1, contrast * 0.25);
          };
          const picks = [0, Math.floor(meta.count / 2), meta.count - 1];
          for (const i of picks) {
            const s = span(i);
            for (const col of [s.x, s.x + s.width - 1]) {
              const clientX = meta.box.x + ((col + 0.5) / meta.cols) * meta.box.width;
              await page.mouse.move(clientX, meta.box.y + meta.box.height / 2);
              assert.equal(
                await slider.getAttribute('data-inspecting'),
                String(i),
                `${range}/${sub} w=${width} dpr=${dpr} col=${col} should select stack ${i}`,
              );
            }
            const lit = decodePng(await raster.screenshot());
            const highlighted = [];
            const expected = [];
            for (let b = 0; b < meta.count; b++) {
              const bs = span(b);
              for (let col = bs.x; col < bs.x + bs.width; col++) {
                if (b === i) expected.push(col);
                if (isLit(lit, col)) highlighted.push(col);
              }
            }
            assert.deepEqual(
              highlighted,
              expected,
              `${range}/${sub} w=${width} dpr=${dpr} cols=${meta.cols} stack=${i} highlighted columns mismatch`,
            );
            if (i + 1 < meta.count) {
              const nextCol = span(i + 1).x;
              const nextX = meta.box.x + ((nextCol + 0.5) / meta.cols) * meta.box.width;
              await page.mouse.move(nextX, meta.box.y + meta.box.height / 2);
              assert.equal(
                await slider.getAttribute('data-inspecting'),
                String(i + 1),
                `${range}/${sub} w=${width} dpr=${dpr} neighbor col=${nextCol} should select stack ${i + 1}`,
              );
            }
          }
          await page.mouse.move(0, 0);
        }
      }
    } finally {
      await page.close();
    }
  }
}

async function gallery(browser,temp) {
  const ui = path.resolve(__dirname,'../ui'), dir=path.join(temp,'gallery');
  const { build }=await import(require('node:url').pathToFileURL(path.join(ui,'node_modules/vite/dist/node/index.js')).href);
  await build({root:ui,configFile:path.join(ui,'vite.config.ts'),logLevel:'error',build:{
    outDir:dir,emptyOutDir:true,rollupOptions:{input:path.join(ui,'src/workspace/statistics-gallery/index.html')}
  }});
  const server=await serve(dir);
  const url=server.url+'/src/workspace/statistics-gallery/index.html';
  try {
    const moving=await browser.newPage({reducedMotion:'no-preference', viewport:{width:1440,height:900}});
    moving.on('pageerror',e=>console.error('Gallery error',e));
    moving.on('console',m=>{if(m.type()==='error')console.error('Gallery console',m.text());});
    // Pause before style resolution. Seek every animation explicitly to both ends.
    await moving.addInitScript(()=>document.addEventListener('DOMContentLoaded',()=>{
      const style=document.createElement('style'); style.textContent='.stat-ink { animation-play-state:paused !important }';document.head.append(style);
    }));
    await moving.goto(url);
    await moving.locator('.stat-ink').first().waitFor({state:'attached',timeout:6000});
    const motion=await moving.evaluate(()=>{
      const all=document.getAnimations(), cells=all.filter(a=>a.animationName==='stat-develop');
      for(const a of cells){a.pause();a.currentTime=0;}
      const start=cells.every(a=>getComputedStyle(a.effect.target).opacity==='0');
      for(const a of cells)a.finish();
      return {finite:all.every(a=>a.effect.getTiming().iterations===1),count:cells.length,start,
        end:cells.every(a=>getComputedStyle(a.effect.target).opacity==='1')};
    });
    assert.ok(motion.count>10&&motion.finite&&motion.start&&motion.end,JSON.stringify(motion));
    await moving.close();
    for(const width of [1440,720]) {
      const p=await browser.newPage({viewport:{width,height:900},deviceScaleFactor:2,reducedMotion:'reduce'});
      let weeklyChange;
      for(const scenario of ['week','day','month','empty','one','large','hover']) {
        await p.goto(url+'?case='+scenario);
        const dashboard=p.locator('.stat-dashboard');
        await dashboard.waitFor();
        assert.equal(await dashboard.locator('.stat-panel').count(),8);
        const geometry=await dashboard.evaluate(el=>{
          const panels=[...el.querySelectorAll('.stat-headlines .stat-panel')].map(e=>e.getBoundingClientRect());
          const marks=[...el.querySelectorAll('.stat-gauge-labels > span')].map(e=>e.getBoundingClientRect());
          return {separate: marks[1].left-marks[0].right>=4, stacked:panels[1].top>=panels[0].bottom, overflow:el.scrollWidth-el.clientWidth,
            animations:el.getAnimations({subtree:true}).length};
        });
        assert.deepEqual(geometry,{separate:true,stacked:width===720,overflow:0,animations:0});
        if (scenario === 'week' || scenario === 'month') {
          const facts = await dashboard.locator('.stat-facts b').allTextContents();
          const days = scenario === 'week' ? 7 : 19;
          assert.equal(facts[3], String(days * 7));
          assert.equal(facts[5], String(days * 7 * 3));
          if (scenario === 'week') weeklyChange = facts[1];
          else assert.notEqual(facts[1], weeklyChange);
        }
        if(scenario==='one') assert.equal(await dashboard.locator('.stat-shares .stat-row').count(),1);
        if(scenario==='empty') assert.ok(await p.getByText('No sessions recorded today.').isVisible());
        if(scenario==='large') assert.match(await dashboard.locator('.stat-areas').textContent(),/100.%.*/);
        if(scenario==='hover') await dashboard.locator('.stat-shares [data-agent=claude]').hover();
        if(out) await p.locator('.stat-page').screenshot({path:path.join(out,scenario+'-'+width+'.png')});
      }
      await p.close();
    }
    await assertHistoryHover(browser, url);
  } finally {await server.close();}
}

async function main() {
  const temp = temporaryFolder(path.join(os.tmpdir(), 'stv-'));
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
    const inspect = async (page, project) => {
      await page.emulateMedia({reducedMotion:'reduce'});
      const stats = page.getByRole('region',{name:'Statistics',exact:true});
      const plot = stats.getByRole('slider',{name:'Inspect token stacks'});
      const click = label => stats.getByRole('button',{name:label,exact:true}).click();
      const bucketCount = async n => {
        await stats.locator('[data-buckets="'+n+'"]').waitFor();
        assert.equal(await plot.getAttribute('aria-valuemax'), String(n));
      };
      const headline = async (from, to) => {
        const view = await device('usage.read',{project:project ? P : null, day:null, zone, refresh:false, from, to});
        const rows = view.projects.filter(p => !project || p.project === P);
        const total = rows.reduce((n,p) => n + p.tokens.total, 0), previous = view.instrument.previous;
        const change = 100 * (total - previous) / previous;
        const expected = [
          (change > 0 ? '+' : '') + change.toLocaleString('en-US',{maximumFractionDigits:1}) + ' %',
          String(rows.reduce((n,p) => n + p.sessions, 0)), String(view.instrument.page_writes),
        ];
        const facts = await stats.locator('.stat-facts b').allTextContents();
        assert.deepEqual([facts[1], facts[3], facts[5]],expected);
        return expected;
      };
      await bucketCount(168);
      const week = await headline(null,null);
      assert.equal(await stats.locator('.stat-panel').count(),8);
      assert.equal(await stats.locator('[aria-expanded], table, [role=tooltip]').count(),0);
      const today = await stats.getByRole('region',{name:'Today',exact:true}).getByRole('img').getAttribute('aria-label');
      await click('Show day');
      await bucketCount(24);
      await plot.press('Home');
      for(let i=0;i<9;i++) await plot.press('ArrowRight');
      assert.match(await plot.getAttribute('aria-valuetext'),/09:00.*35/);
      const box = await plot.boundingBox();
      await plot.press('End');
      assert.match(await plot.getAttribute('aria-valuetext'),/23:00/);
      assert.deepEqual(await plot.boundingBox(),box);
      await plot.press('Escape');
      const current = new Date(T);
      const length = offset => new Date(current.getFullYear(),current.getMonth()+offset+1,0).getDate();
      await click('Show month');
      await bucketCount(length(0));
      const month = await headline('2028-03-01','2028-03-31');
      for (let i=0; i<week.length; i++) assert.notEqual(week[i],month[i]);
      assert.ok(await stats.getByRole('button',{name:'Next month'}).isDisabled());
      const dates=stats.locator('.stat-dates'), nowMonth=await dates.textContent();
      await click('Previous month');
      await stats.locator('.stat-panel').first().waitFor();
      await bucketCount(length(-1));
      assert.notEqual(await dates.textContent(),nowMonth);
      assert.equal(await stats.getByRole('region',{name:'Today',exact:true}).getByRole('img').getAttribute('aria-label'),today);
      await click('Next month'); await bucketCount(length(0));
      await click('Previous month'); await bucketCount(length(-1));
      await click('Back to now'); await bucketCount(length(0));
      assert.equal(await dates.textContent(),nowMonth);
      await click('Show week'); await bucketCount(168);
      const share=stats.getByRole('region',{name:'Share by agent'});
      await share.locator('[data-agent=claude]').scrollIntoViewIfNeeded();
      const read=share.locator('output'), before=await read.boundingBox();
      await share.locator('[data-agent=claude]').hover();
      assert.match(await read.textContent(),/Claude Code.*tokens/);
      assert.deepEqual(await read.boundingBox(),before);
      assert.equal(await stats.locator('.stat-dashboard').getAttribute('data-focus'),'claude');
      assert.equal(await stats.evaluate(el=>el.getAnimations({subtree:true}).length),0);
      step(project?'project dashboard passed':'device dashboard passed');
    };
    const devicePage=await openPage('');
    await devicePage.locator('.side .tree > .stat-place').click();
    await inspect(devicePage,false);
    const projectPage=await openPage('?project='+P+'&window=w1', boardWindow(shown, P));
    await projectPage.getByRole('button',{name:'Statistics',exact:true}).last().click();
    await inspect(projectPage,true);
    for (const p of pages) assert.deepEqual(p.errors, [], 'the page reported no error');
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
