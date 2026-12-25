// The page's canvas is made of the app itself: this drives the real window headless, lifts its surfaces and the style
// rules they match, and writes both into the site. Build the window first (npm run build in ui).
//   ALIGN52_FIXTURE_CORE=<core> node scripts/render-canvas.cjs [--narrow] [--only start,sandbox] [--pictures <dir>]
// `--narrow` captures the phone's one window. scripts/render-page.sh runs both, the recordings and the stills.
// No agent, machine or container is contacted: the fixtures answer for them.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { chromium } = require('playwright');
const { serve, open, workspaceReady, emptyBoard } = require('./motion-pages.cjs');
const { placesFixture, BENCH, LOOM, id } = require('./fixtures/places.cjs');
const { PROJ_ID, TERM_LOCAL, ENV_DEVBOX, ENV_TEST_RUN, LOCAL_TARGET } = require('./remote-r3-check.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { pageService } = require('./page-service.cjs');
const parts = require('./app-parts.cjs');
const { agentKey, chooseAgent } = require('./composer-foot.cjs');
const root = path.resolve(__dirname, '..');
if (!process.env.ALIGN52_FIXTURE_CORE) throw Error('Name the fixture service in ALIGN52_FIXTURE_CORE: this script builds nothing.');
const argument = (name) => { const i = process.argv.indexOf(name); return i < 0 ? null : process.argv[i + 1]; };
const narrow = process.argv.includes('--narrow');
const only = argument('--only')?.split(','), pictures = argument('--pictures');

const SHELL = id(210), CODEX = id(202), HELLO = id(204), BOX = id(206), DEVSHELL = id(211);
const CASTS = { [TERM_LOCAL]: 'plan', [CODEX]: 'explore', [SHELL]: 'shell' };
const AGENTS = [['claude', 'Claude Code'], ['codex', 'Codex'], ['agy', 'Antigravity'], ['opencode', 'OpenCode'], ['pi', 'Pi']];
// Each model as its agent's own menu names it, as in the recorded sessions.
const MODELS = { claude: 'Sonnet 5.5', codex: narrow ? 'GPT-6.3-Astra' : 'GPT-6.2-Sol', agy: 'Gemini 4 Neon', opencode: 'Gemini 4 Hydrogen', pi: 'GPT-6.1-Sol' };
const OTHER = { claude: 'Opus 5.5', codex: narrow ? 'GPT-6.2-Sol' : 'GPT-6.3-Astra', agy: 'Gemini 4 Carbon', opencode: 'Gemini 4 Neon', pi: 'GPT-6.2-Sol' };
// The effort each recorded session itself shows, among the levels its agent offers: they are the steps of the effort key.
const EFFORT = { claude: 'medium', codex: narrow ? 'xhigh' : 'medium', agy: 'high', opencode: null, pi: 'high' };
const EFFORTS = { claude: ['low', 'medium', 'high', 'xhigh', 'max'], codex: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], agy: ['low', 'medium', 'high', 'xhigh'], opencode: [], pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'] };
const pane = (name, tabs, active = tabs[0]) => ({ id: name, tabs, active });
const layout = (tree, selected, background = []) => [{ id: PROJ_ID, rev: 1, tree: { tree, selected, boardHidden: false, background, sizes: {} } }];

function agents(records) {
  const first = records.agents[0];
  records.agents = AGENTS.map(([agent, name]) => ({ ...first, id: agent, name, program: agent, installed: true, supported: true, signed_in: true,
    choices: { models: [{ id: 'usual', label: MODELS[agent], efforts: [] }, { id: 'other', label: OTHER[agent], efforts: [] }], efforts: EFFORTS[agent], default_model: 'usual', default_effort: EFFORT[agent], read: first.checked } }));
}

/** The project of every scene: `tapped` on this computer, on devbox and in a sandbox there. */
function project(scene, change, projectFixture = emptyBoard) {
  return placesFixture(scene, { projectFixture, configure(all) {
    const { local, dev, box, main, remote, bench, config, group } = all;
    config.calls = [...new Set([...config.calls, ...projectFixture.calls.filter((name) => /^pages\./.test(name))])];
    config.calls.push('device.publication', 'settings.folder');
    // Docker runs, and the agents that can work in a sandbox are signed in there: the key under Start can start one.
    Object.assign(config, { runtime: 'docker', kept: ['claude', 'codex', 'agy', 'opencode'] });
    main.folder = '/Users/sam/tapped'; remote.folder = '/home/sam/tapped'; bench.folder = '/home/sam/tapped-bench';
    for (const member of group?.members ?? []) member.checkout = member.checkout.replace('/projects/', '/').replace('/experiments/', '/');
    for (const target of Object.values(config.targets)) {
      agents(target);
      for (const row of [...target.projects, ...target.terminals, ...target.sessions]) for (const key of ['folder', 'cwd'])
        if (row[key]) row[key] = row[key].replace('/projects/', '/').replace('/experiments/', '/');
    }
    const name = (records, terminal, title, agent, state, activity = []) => {
      const t = records.terminals.find((x) => x.id === terminal), s = records.sessions.find((x) => x.terminal_id === terminal);
      if (t) Object.assign(t, { title, agent }); if (s) Object.assign(s, { name: title, agent, state, activity });
    };
    name(local, TERM_LOCAL, 'Empty window', 'claude', 'working', ['Reading the board']);
    name(local, CODEX, TASK, 'codex', 'working', ['Exploring files']);
    name(local, id(203), 'Save drafts', 'pi', 'idle');
    name(dev, HELLO, 'Startup times', 'agy', 'working', ['Measuring']);
    if (dev?.terminals.length) { dev.terminals.push({ ...dev.terminals[0], id: DEVSHELL, title: 'zsh', agent: null }); dev.screens[DEVSHELL] = ''; }
    name(box, BOX, 'Vite upgrade', 'opencode', 'idle');
    if (local.terminals.length) local.terminals.push({ ...local.terminals[0], id: SHELL, title: 'zsh', agent: null });
    local.screens[SHELL] = '';
    if (config.environments[1]) config.environments[1].sandbox_image = 'node:22-bookworm';
    local.sessionStarts = true;
    change?.(all);
  } });
}

// ── The board's pages. Those drawn earlier are stills of the pages agents made for Align52 itself.
const picture = (name) => 'data:image/webp;base64,' + fs.readFileSync(path.join(__dirname, 'fixtures/site/pages', name + '.webp')).toString('base64');
const drawn = (name) => `<!doctype html><html lang="en"><body style="margin:0;background:#0a0a0b"><img alt="" style="display:block;width:100%" src="${picture(name)}"></body></html>`;
const HEAD = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Empty window</title><link rel="stylesheet" href=".align52/kit.css"><style>
body{margin:0;padding:18px 24px 32px;background:var(--bg);color:var(--fg);font:var(--f-text)}
h1{margin:0;padding:4px 0 16px;font:600 22px/28px var(--ui);letter-spacing:-.02em}
.view{display:block;overflow:hidden;border-radius:10px;background:#0a0a0b;box-shadow:0 0 0 1px var(--line2)}
.view svg{display:block;width:100%;height:auto}
`;
const A = '<path fill="currentColor" fill-rule="evenodd" d="M 2 14 L 4.9 4.7 Q 5.7 2 8.3 2 H 10 Q 9 2.4 8.5 4 L 6.1 11.2 Q 5.2 14 2 14 Z M 10 2 Q 10.9 2 11.3 3.4 L 14 14 Q 11.1 14 10.3 11 L 10 10 Q 11.2 9.1 11.3 7.8"/>';
const type = 'font-family="system-ui,sans-serif" text-anchor="middle"';
const key = (x, y, w, text, main, hint = '⌘O') => `<rect x="${x - w / 2}" y="${y}" width="${w}" height="26" rx="7" fill="${main ? '#f1f2f4' : '#24252a'}"/><text x="${x - 11}" y="${y + 17}" font-size="11.5" font-weight="600" ${type} fill="${main ? '#17181b' : '#e6e7ea'}">${text}</text><text x="${x + w / 2 - 17}" y="${y + 17}" font-size="10" ${type} fill="${main ? '#6d7077' : '#8d9099'}">${hint}</text>`;
const mark = (x, y, size, tone) => `<g transform="translate(${x - size / 2} ${y}) scale(${size / 16})" color="${tone}">${A}</g>`;
const say = (y, text) => `<text x="180" y="${y}" font-size="15" ${type} fill="#eceded">${text}</text>`;
const views = {
  held: mark(180, 52, 38, '#f1f2f4') + say(122, 'No project open') + key(180, 138, 132, 'Open a folder…', true),
  drop: '<rect x="18" y="18" width="324" height="176" rx="10" fill="none" stroke="#6f737c" stroke-dasharray="4 4"/>' + mark(180, 52, 38, '#54575f') + say(122, 'Drop a folder here') + key(180, 138, 122, 'or open one…', false),
  resume: mark(180, 20, 30, '#f1f2f4') + say(74, 'Pick up where you left off')
    + ['tapped', 'loom'].map((n, i) => `<rect x="92" y="${88 + 30 * i}" width="176" height="25" rx="6" fill="#15161a"/><text x="106" y="${105 + 30 * i}" font-size="11.5" font-family="system-ui,sans-serif" fill="#c9cbd1">${n}</text><text x="250" y="${105 + 30 * i}" font-size="10" ${type} fill="#8d9099">⌘${i + 1}</text>`).join('')
    + key(180, 158, 132, 'Open a folder…', true),
};
const view = (name) => `<div class="view"><svg viewBox="0 0 360 212">${views[name]}</svg></div>`;
const PHONE = 448;
// The app sets a part's keys, its mark and its remark into the part's right corner. On a phone they take the first line
// whole, and of the second what a name leaves; the page's title is the window's there. A tile on the board is wider than that.
const EMPTY = HEAD + `.feature{display:grid;grid-template-columns:240px 1fr;align-items:center;gap:26px;padding:14px 260px 14px 4px;border-top:1px solid var(--line)}
h1+.feature{border-color:var(--line2)}b{display:block;font:600 15px/21px var(--ui);letter-spacing:-.012em}span{font:14px/20px var(--ui);color:var(--fg2)}
@media(max-width:600px){body{padding:12px 16px}.feature{grid-template-columns:132px;gap:7px;padding:10px 0 12px 4px}.feature>div:last-child{order:-1}.feature span{display:none}}
@media(max-width:${PHONE}px){body{padding:0}h1{display:none}.feature{grid-template-columns:118px 1fr;gap:7px 16px;padding:43px 16px 8px}h1+.feature{border-color:transparent}.feature>div:last-child{display:contents}.feature b{order:-1;grid-column:1/-1}.feature span{display:block}}</style></head><body><h1>Empty window</h1>`
  + [['held', 'Held', 'One mark, one line, one key.'], ['drop', 'Drop', 'The window takes a folder.'], ['resume', 'Resume', 'The last projects come back.']]
    .map(([piece, name, line]) => `<div class="feature" data-piece="${piece}">${view(piece)}<div><b>${name}</b><span>${line}</span></div></div>`).join('') + '</body></html>';
const EMPTY_NEXT = HEAD + `@media(max-width:600px){main{grid-template-columns:1fr!important}body{padding:12px 16px}}main{display:grid;grid-template-columns:1fr 1fr;gap:22px;padding-top:16px;border-top:1px solid var(--line2)}p{margin:12px 0 0;font:600 15px/21px var(--ui);letter-spacing:-.012em}</style></head><body><h1>Empty window</h1><main>`
  + [['held', 'At rest'], ['drop', 'A folder over the window']].map(([piece, name]) => `<div>${view(piece)}<p>${name}</p></div>`).join('') + '</main></body></html>';
const STATES = 'stateDiagram-v2\n    [*] --> Starting\n    Starting --> Working\n    Working --> Asks\n    Asks --> Working\n    Working --> Ready\n    Ready --> Working\n';
const SCHEMA = 'CREATE TABLE session (id INTEGER PRIMARY KEY, agent TEXT, machine TEXT);\nCREATE TABLE turn (id INTEGER PRIMARY KEY, session_id INTEGER REFERENCES session(id), started INTEGER);\nCREATE TABLE usage (id INTEGER PRIMARY KEY, turn_id INTEGER REFERENCES turn(id), tokens INTEGER);\n';
// area, name, title, agent, state, days since, source
const PAGES = [
  ['app', 'empty-window', 'Empty window', 'claude', 'draft', 0, EMPTY],
  ['app', 'session-model', 'Model and effort', 'codex', 'truth', 1, drawn('session-model')],
  ['app', 'tab-window', 'Tab in its own window', 'agy', 'truth', 2, drawn('tab-window')],
  ['app', 'terminal-find', 'Find in a terminal', 'claude', 'truth', 3, drawn('terminal-find')],
  ['app', 'keys-and-shading', 'Keys and shading', 'opencode', 'truth', 4, drawn('keys-and-shading')],
  ['app', 'settings-rework', 'Settings in six sections', 'codex', 'truth', 5, drawn('settings-rework')],
  ['core', 'session-states', 'Session states', 'pi', 'draft', 1, STATES, '.mmd'],
  ['core', 'usage-tables', 'Usage tables', 'agy', 'truth', 2, SCHEMA, '.sql'],
  ['remote', 'targets', 'Remote targets', 'codex', 'draft', 1, drawn('remote-targets-screens')],
  ['remote', 'wsl', 'WSL 2 integration', 'claude', 'truth', 5, drawn('wsl-integration')],
  ['release', 'update-resume', 'Terminals across an update', 'pi', 'truth', 3, drawn('update-resume')],
  ['release', 'sandbox-limits', 'Sandbox limits', 'codex', 'truth', 6, drawn('remote-targets-sandbox-limits')],
];
const NOTES = [['app/session-model', 'claude', 'The effort stays per agent.'], ['core/usage-tables', 'you', 'One row per turn is enough.'], ['app/terminal-find', 'you', 'Good. Keep the count.']];
// What Codex is asked, as in the recording shown at that size.
const TASK = narrow ? 'Lap rule' : 'Free shortcuts';
const ASKED = narrow ? 'Where does timer.js decide that a lap is slower, and what happens when laps.txt is empty?' : 'Which keyboard shortcuts are still free in the terminal pane? Read only, change nothing.';
const NOW = Date.UTC(2026, 11, 18, 16, 40);

async function pages(core, folder) {
  const index = path.join(folder, '.align52/project/pages/index.json'), edit = (e) => core.rpc('pages.edit', { project_id: PROJ_ID, edit: e });
  const upload = async (name, source) => {
    const bytes = Buffer.from(source);
    for (let offset = 0; offset < bytes.length; offset += 49152) await core.rpc('pages.upload', { name, offset, bytes: [...bytes.subarray(offset, offset + 49152)] });
  };
  // The day each page was shown, by its address.
  const days = {};
  const put = async ([area, name, title, , state, ago, source, ending = '.html'], { at, ...more } = {}) => {
    days[area + '/' + name] = at ?? NOW - ago * 86400000 - PAGES.findIndex((x) => x[1] === name) * 1000;
    await upload(name + ending, source);
    await edit({ kind: 'show', files: [name + ending], area, name, title, anchors: [], pieces: [], threads: [], ...more });
    if (state === 'truth') await edit({ kind: 'built', name: area + '/' + name });
  };
  // The service gives a page shown without an agent's token to the person, and stamps it with this computer's clock: agents
  // made these, on the days above. What can be answered on a page is kept beside the index and found by the page's time.
  const details = path.join(folder, '.align52/project/pages/details.json');
  const sign = () => {
    const rows = JSON.parse(fs.readFileSync(index, 'utf8')), kept = fs.existsSync(details) ? JSON.parse(fs.readFileSync(details, 'utf8')) : { pages: {} };
    for (const [area, name, , agent] of PAGES) {
      const address = area + '/' + name, row = rows[address], more = kept.pages[address]; if (!row) continue;
      if (more && more.time !== row.time) throw Error(address + ': its answers are of another time');
      row.maker = { agent, session: null }; row.time = days[address]; if (more) more.time = row.time;
    }
    fs.writeFileSync(index, JSON.stringify(rows, null, 2) + '\n'); if (fs.existsSync(details)) fs.writeFileSync(details, JSON.stringify(kept, null, 2) + '\n');
  };
  for (const page of [...PAGES].reverse()) if (page[1] !== 'empty-window') await put(page);
  // In a phone's window a row has no room for its notes beside its name.
  for (const [on, , text] of narrow ? [] : NOTES) await edit({ kind: 'save_note', id: null, version: null, text, place: null, on });
  sign();
  const file = path.join(folder, '.align52/project/pages/notes.json'), store = narrow ? {} : JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!narrow) for (const note of Object.values(store.notes ?? store)) if (note?.text) note.maker = { agent: NOTES.find(([, , t]) => t === note.text)[1], session: null };
  if (!narrow) fs.writeFileSync(file, JSON.stringify(store, null, 2) + '\n');
  await core.rpc('fixture.clock', { now: NOW });
  // The life of one page: not drawn yet, a draft to answer, the next draft, built, published. It only goes forward.
  const LIFE = ['none', 'draft', 'next', 'built', 'published'], page = PAGES.find((x) => x[1] === 'empty-window');
  const nudge = () => edit({ kind: 'save_note', id: null, version: null, text: 'Next.', place: null, on: narrow ? 'remote/wsl' : 'release/update-resume' });
  const self = { upload, edit, folder, stage: 'none', async reach(stage) {
    while (LIFE.indexOf(self.stage) < LIFE.indexOf(stage)) {
      const next = LIFE[LIFE.indexOf(self.stage) + 1];
      if (next === 'draft') await put(page, { at: NOW, answer: ['held', 'drop', 'resume'] });
      if (next === 'next') await put([...page.slice(0, 6), EMPTY_NEXT], { at: NOW + 60000 });
      if (next === 'built') await edit({ kind: 'built', name: ADDRESS });
      if (next === 'published') await publish();
      if (next !== 'published') { sign(); if (self.told) await nudge(); }
      self.stage = next;
    }
  } };
  return self;
}
const ADDRESS = 'app/empty-window';
/** Publishing is the person's own key on an open page: it runs in a window of its own. */
async function publish() {
  const p = await show(project('work', ({ local }) => { local.layouts = layout(pane('p1', ['project'], 'project'), 'p1', [TERM_LOCAL, CODEX, SHELL]); }, await pagesOnly()), { width: 1000, height: 700, side: 0 });
  await openPage(p); await button(p, PUBLISH).click(); await p.locator('.publication-receipt').waitFor();
  await p.context().close();
}
const PUBLISH = 'Publish to docs/align52/';
const openPage = (p) => p.evaluate((a) => { const { ui, setLayout, L } = __ws; setLayout(ui.view, (l) => L.openPage(l, a)); }, ADDRESS);

let server, browser, core, desk, open_;
const written = { fragments: {}, scenes: {}, rules: [], keyframes: {}, properties: [], vars: '' };
/** The variables the window sets on its root as it goes, such as the grain of a field once there is one. */
function variables(text) {
  const all = new Map();
  for (const part of `${written.vars};${text ?? ''}`.match(/(?:[^;"'(]|"[^"]*"|'[^']*'|\((?:[^()"']|"[^"]*"|'[^']*'|\([^()]*\))*\))+/g) ?? []) { const at = part.indexOf(':'); const name = part.slice(0, at).trim(); if (at > 0 && !all.has(name)) all.set(name, part.slice(at + 1).trim()); }
  written.vars = [...all].map(([name, value]) => `${name}: ${value}`).join('; ');
}

/** The board of the real service. Usage has no readings in this fixture. */
async function pagesOnly() {
  const rpc = await core.connect();
  return Object.assign(async (name, args) => /^usage/.test(name) ? null : rpc(name, args), { calls: rpc.calls });
}

async function show(fixture, { width, height, side = 252, motion = 'reduce', more = {} }) {
  const init = 'localStorage.setItem("align52.lastSessionAgent","claude");localStorage.setItem("align52.lastSessionTime",Date.now()+1e9);'
    + fixture.init + `;localStorage.setItem("align52.sideWidth","${side || 252}");`;
  const p = await open(browser, { ...fixture, init, url: server.url, viewport: { width, height }, dpr: 2, fixed: NOW, ...more });
  p.setDefaultTimeout(8000);
  await p.emulateMedia({ reducedMotion: motion });
  await workspaceReady(p);
  await p.evaluate(() => __fake.emit({ do: 'where', front: true, window: 'workspace' }));
  await p.evaluate(parts.script);
  await p.mouse.move(1, height - 1);
  await p.evaluate(() => document.fonts.ready);
  if (!side && await p.locator('.side-top .kit-key').last().isVisible()) await p.locator('.side-top .kit-key').last().click();
  open_ = p;
  return p;
}

/** Collects one surface through its states. The page carries the last one; the others are steps from it. */
function recorder(p, name, selector = '.win', options = {}) {
  const states = [];
  return {
    async take(state, more = {}) {
      await p.evaluate((n) => { __parts.name = n; }, name);
      await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      let taken;
      // On a busy machine a page's picture can arrive while the others are photographed: then it is its turn.
      for (let left = 4; !taken; left--) {
        await still(p, name, selector);
        await p.evaluate((s) => __parts.styles(s), [selector, ...(options.over ?? [])]);
        taken = await p.evaluate(([s, o]) => __parts.html(s, o), [selector, { casts: CASTS, keyed: narrow, ...options, ...more }])
          .catch((error) => { if (!left || !/An iframe without a picture/.test(error)) throw error; });
      }
      for (const [from, to] of options.names ?? []) taken.html = taken.html.replaceAll(from, to);
      states.push({ state, ...taken });
      if (pictures) {
        fs.mkdirSync(pictures, { recursive: true });
        await p.screenshot({ path: path.join(pictures, `${name}-${states.length}-${state}.png`), animations: 'disabled' });
      }
    },
    /** The surface as it was in an earlier state. */
    again(state, of) { states.push({ ...states[of], state }); },
    async end({ stay } = {}) {
      const { rules, keyframes, properties, root: vars } = await p.evaluate(() => __parts.rules());
      written.rules.push(...rules.map((rule) => ({ ...rule, late: name === 'usage' ? 1 : 0, of: name }))); Object.assign(written.keyframes, keyframes);
      for (const text of properties) if (!written.properties.includes(text)) written.properties.push(text);
      variables(vars);
      const errors = (p.errors ?? []).filter((e) =>
        // Stills run no scripts, and the statistics have no readings in this fixture.
        !/Blocked script execution in 'about:srcdoc'|e\.map is not a function|reading 'limits'/.test(e));
      if (errors.length) throw Error(name + ': ' + errors.join('\n'));
      if (!stay) await p.context().close();
      const blank = await browser.newPage();
      const step = (a, b) => blank.evaluate(parts.changes, [a, b]);
      const last = states.at(-1);
      written.fragments[name] = last;
      if (states.length > 1) written.scenes[name] = { first: await step(last.html, states[0].html),
        names: states.map((s) => s.state), steps: await Promise.all(states.slice(1).map((s, i) => step(states[i].html, s.html))) };
      await blank.close();
      console.log(name, last.width + ' × ' + last.height, states.map((s) => s.state).join(', '), Math.round(last.html.length / 1024) + ' kB');
    },
  };
}

/** A page's own drawing stands in a frame of its own: photograph it at twice its size. */
async function photograph(p, frame, file, wide) {
  // The board dims a draft's picture itself: take the picture without that.
  const png = await frame.screenshot({ animations: 'disabled', style: '.kit-thumb,.kit-thumb *,.pb-thumbnail,.pb-tile,.pb-mini,.pb-mini *{opacity:1!important;filter:none!important;transition:none!important}' });
  const shrink = (width) => p.evaluate(async ([data, width]) => {
    const i = new Image(); i.src = 'data:image/png;base64,' + data; await i.decode();
    const k = width ? Math.min(1, width / i.width) : 1, c = document.createElement('canvas'); c.width = Math.round(i.width * k); c.height = Math.round(i.height * k);
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(i, 0, 0, c.width, c.height);
    return c.toDataURL('image/webp', .9).split(',')[1];
  }, [png.toString('base64'), width]);
  fs.writeFileSync(path.join(root, 'site', file), Buffer.from(await shrink(0), 'base64'));
  // The map, the list and the search show the same page as small as a stamp.
  if (wide) fs.writeFileSync(path.join(root, 'site', file.replace('.webp', '-small.webp')), Buffer.from(await shrink(200), 'base64'));
}
still.count = 0;
async function still(p, name, selector) {
  // What was hidden in the state before may be seen in this one.
  await p.evaluate(() => document.querySelectorAll('iframe[data-shot="-"]').forEach((f) => { delete f.dataset.shot; }));
  const frames = p.locator(`${selector} iframe:not([data-shot])`);
  for (let left = await frames.count(); left; left--) {
    const frame = frames.first();
    if (!await frame.isVisible()) { await frame.evaluate((el) => { el.dataset.shot = '-'; }); continue; }
    // A tile is photographed once, on the board at its full size. The machines' map shows the same pictures smaller.
    const tile = await frame.evaluate((el) => el.closest('[data-board-key],[data-mini-key]')?.getAttribute('data-board-key') ?? el.closest('[data-mini-key]')?.dataset.miniKey ?? el.closest('[data-list-entry]')?.dataset.listEntry ?? el.closest('[data-hit-address]')?.dataset.hitAddress ?? null);
    const small = await frame.evaluate((el) => !!el.closest('.pm-picture,[data-list-entry],[data-hit-address]'));
    const order = small ? await frame.evaluate((el) => [...document.querySelectorAll('.pm-picture iframe')].indexOf(el)) : 0;
    const own = tile ?? (small ? PAGES[order].slice(0, 2).join('/') : null), later = own === ADDRESS && ['next', 'built', 'published'].includes(desk.stage) ? '-next' : '';
    const stamp = small ? '-small' : '';
    const file = `assets/board/${own ? own.replace('/', '-') + later + stamp : name + (narrow ? '-phone-' : '-') + ++still.count}.webp`;
    if (small || own && narrow) { await frame.evaluate((el, src) => { el.dataset.shot = src; }, file); continue; }
    await photograph(p, frame, file, !!own);
    await frame.evaluate((el, src) => { el.dataset.shot = src; }, file);
  }
}
const button = (p, name) => p.getByRole('button', { name, exact: true });
const arrange = (p, tree, selected) => p.evaluate(([tree, selected]) => {
  const { ui, layout, setLayout, L } = __ws, l = structuredClone(layout(ui.view));
  l.tree = tree; l.selected = selected; l.background = [];
  setLayout(ui.view, L.normalize(l));
}, [tree, selected]);

const HIGH = 640;
const project_ = (tabs, active, behind, change) => async (scene = 'work') => project(scene, (all) => { all.local.layouts = layout(pane('p1', tabs, active), 'p1', behind); change?.(all); }, await pagesOnly());
const boardOnly = (scene) => project_(['project'], 'project', [TERM_LOCAL, CODEX, SHELL])(scene);
const photos = async (p, least) => {
  await p.waitForFunction((n) => document.querySelectorAll('.pb-tile iframe, .pb-mini iframe').length >= n, narrow ? 1 : least);
  await p.waitForTimeout(1500);
  for (const f of p.frames()) await f.evaluate(() => Promise.all([...document.images].map((i) => i.decode().catch(() => {})))).catch(() => {});
  await p.waitForTimeout(500);
};
/** A tab taken with the pointer and let go over a pane, as a person does it. The pane shows where it will go. */
async function drag(p, r, tab, over, state, done) {
  const from = await p.locator(`.tab[data-id="${tab}"]`).boundingBox(), to = await p.locator('.pane').first().boundingBox();
  await p.mouse.move(from.x + 40, from.y + 14); await p.mouse.down();
  await p.mouse.move(from.x + 60, from.y + 40, { steps: 4 });
  await p.mouse.move(to.x + to.width * over[0], to.y + to.height * over[1], { steps: 8 });
  await p.locator('.drop').waitFor();
  await r.take(state);
  await p.mouse.up(); await p.locator('.pane').nth(done).waitFor(); await p.mouse.move(1, p.viewportSize().height - 1);
}
/** On a phone the board stands in its window: near enough that a page can be told from another. */
async function phonePlan() {
  const p = await show(await boardOnly(), { width: PHONE, height: HIGH, side: 0 });
  await photos(p, 3);
  // Far enough back for one whole area.
  const area = p.locator('.pb-region[data-area="app"]'), at = await p.locator('.pb-port').boundingBox();
  await p.mouse.move(at.x + 60, at.y + 60); await p.keyboard.down('Control');
  for (let i = 0; i < 40 && (await area.boundingBox()).width > 392; i++) { await p.mouse.wheel(0, 12); await p.waitForTimeout(90); }
  await p.keyboard.up('Control');
  const box = await area.boundingBox();
  await p.mouse.wheel(box.x - 28, box.y - at.y - 40); await p.mouse.move(1, HIGH - 1); await photos(p, 6);
  const r = recorder(p, 'plan', '.win');
  await r.take('canvas');
  await button(p, 'Find on board').click(); await p.locator('.pb-find input').waitFor(); await p.mouse.move(1, HIGH - 1); await r.take('finder');
  await p.locator('.pb-find input').fill('window'); await p.waitForTimeout(400); await r.take('typed');
  await p.keyboard.press('Enter'); await p.locator('[data-selected]').waitFor(); await p.waitForTimeout(900); await photos(p, 3); await r.take('found');
  await p.keyboard.press('Escape'); await button(p, 'List').click(); await p.mouse.move(1, HIGH - 1);
  await p.locator('.pb-list-row').nth(6).waitFor(); await p.waitForTimeout(1000); await r.take('list');
  await r.end();
}
const surfaces = {
  // One project, its agents and its shell, before and after two drops.
  async window() {
    if (narrow) {
      const p = await show(project('work', ({ local }) => { local.layouts = layout(pane('p1', [TERM_LOCAL, CODEX, SHELL], TERM_LOCAL), 'p1', ['project']); local.layouts[0].tree.boardHidden = false; }), { width: PHONE, height: HIGH, side: 0 });
      const r = recorder(p, 'window', '.win', { over: ['.drop', '.drag-ghost'], casts: { [TERM_LOCAL]: 'report', [CODEX]: 'rule', [SHELL]: 'shell52' } });
      await r.take('tabs');
      await drag(p, r, SHELL, [.5, .9], 'over-below', 1); await r.take('below');
      // The divider is drawn down until the agent has its whole screen again.
      const line = await p.locator('.divider').boundingBox(), x = line.x + line.width / 2, y = line.y + line.height / 2;
      const down = 38 + 30 + 8 + 26 * 15 + 8;
      await p.mouse.move(x, y); await p.mouse.down(); await p.mouse.move(x, down, { steps: 8 }); await p.mouse.up(); await p.mouse.move(1, HIGH - 1); await p.waitForTimeout(200);
      await r.take('sized');
      await p.locator(`.tab[data-id="${CODEX}"]`).click(); await p.mouse.move(1, HIGH - 1); await r.take('codex');
      return r.end();
    }
    const p = await show(project('work', ({ local }) => { local.layouts = layout(pane('p1', ['project', TERM_LOCAL, SHELL, CODEX], TERM_LOCAL), 'p1'); }), { width: 1278, height: 740 });
    const r = recorder(p, 'window', '.win', { over: ['.drop', '.drag-ghost'] });
    await r.take('tabs');
    await drag(p, r, SHELL, [.45, .9], 'over-below', 1); await r.take('below');
    await drag(p, r, CODEX, [.92, .55], 'over-beside', 2); await r.take('beside');
    await r.end();
  },
  // The board's tab goes and comes with one key. While it is hidden, its key in the head says that an agent drew a page.
  async claude() {
    const p = await show(await project_(['project', TERM_LOCAL], TERM_LOCAL, [CODEX, SHELL])(), narrow ? { width: PHONE, height: HIGH, side: 0 } : { width: 704, height: 520, side: 0 });
    const r = recorder(p, 'claude', '.win', { casts: { [TERM_LOCAL]: narrow ? 'report' : 'board' } });
    await r.take('working');
    await p.keyboard.press('Meta+u'); await photos(p, 3); await r.take('board');
    await p.waitForFunction(() => Object.keys(localStorage).some((k) => /boardSeen/.test(k)));
    await p.keyboard.press('Meta+u'); await p.locator('.board-key').waitFor(); await r.take('hidden');
    desk.told = true; await desk.reach('draft');
    await p.waitForFunction(() => document.querySelector('.board-key b')?.textContent === '1'); await r.take('arrived');
    if (narrow) { await p.locator('.board-key').click(); await p.mouse.move(1, HIGH - 1); await p.locator(`[data-board-key="${ADDRESS}"] iframe`).waitFor(); await photos(p, 3); await r.take('shown'); }
    await r.end();
  },
  // The page's own tile, as a draft.
  async draft() {
    await desk.reach('draft');
    const p = await show(await boardOnly(), { width: 1100, height: 700, side: 0 });
    await p.locator(`[data-board-key="${ADDRESS}"]`).waitFor(); await photos(p, 3);
    const r = recorder(p, 'draft', `[data-board-key="${ADDRESS}"]`); await r.take('draft'); await r.end();
  },
  // A page and the person's answer on it.
  async answer() {
    await desk.reach('draft');
    const p = await show(await project_(['project'], 'project', [TERM_LOCAL, CODEX, SHELL], ({ local }) => { local.sessions[0].state = 'idle'; })(), { width: narrow ? PHONE : 1000, height: narrow ? HIGH : 700, side: 0 });
    await p.locator(`[data-board-key="${ADDRESS}"]`).waitFor();
    await openPage(p);
    await p.locator('.page-tab-view .person-still iframe').first().waitFor();
    const part = (piece) => p.locator(`.person-part[data-piece-overlay="${piece}"]`);
    const over = async (piece) => { const b = await part(piece).boundingBox(); await p.mouse.move(b.x + b.width * .45, b.y + b.height / 2); };
    const say = (piece, name) => part(piece).getByRole('button', { name, exact: true });
    await part('held').waitFor();
    const r = recorder(p, 'answer');
    await r.take('open');
    await over('held'); await say('held', 'Want Held').hover(); await r.take('over-held');
    await say('held', 'Want Held').click(); await p.mouse.move(2, 690); await r.take('held');
    await over('drop'); await say('drop', 'Want Drop').hover(); await r.take('over-drop'); await say('drop', 'Want Drop').click(); await over('drop'); await r.take('drop');
    await say('drop', 'Add remark on Drop').click();
    const field = part('drop').getByRole('textbox').first();
    await field.waitFor(); await r.take('remark');
    await field.fill('only while a folder is over the window'); await r.take('remark-typed');
    await part('drop').getByRole('button', { name: 'Save remark', exact: true }).click();
    await over('resume'); await r.take('over-resume');
    await say('resume', 'Discard Resume').click(); await p.mouse.move(2, 690); await r.take('answered');
    await button(p, 'Send to agent').click();
    await p.locator('dialog.kit-compose[open]').waitFor(); await r.take('compose');
    await p.locator('dialog.kit-compose footer button[data-rank="primary"]').click();
    await p.locator('dialog.kit-compose[open]').waitFor({ state: 'detached' });
    await p.waitForTimeout(500); await openPage(p);
    await r.take('sent');
    desk.told = true; await desk.reach('next');
    await p.waitForTimeout(500); await openPage(p);
    await p.waitForFunction(() => document.querySelector('.page-tab-view') && !document.querySelector('.person-part'));
    await p.waitForTimeout(900);
    await r.take('next');
    await r.end();
  },
  // Its tile once it is built.
  async built() {
    await desk.reach('built');
    const p = await show(await boardOnly(), { width: 1100, height: 700, side: 0 });
    await p.locator(`[data-board-key="${ADDRESS}"]`).waitFor(); await photos(p, 3);
    const r = recorder(p, 'built', `[data-board-key="${ADDRESS}"]`); await r.take('built'); await r.end();
  },
  // The same page when it is built: one key puts it into the repository.
  async publish() {
    await desk.reach('built');
    const p = await show(await project_(['project', TERM_LOCAL], 'project', [CODEX, SHELL], ({ local }) => { local.sessions[0].state = 'idle'; })(), { width: narrow ? PHONE : 1000, height: narrow ? HIGH : 700, side: 0 });
    await p.locator(`[data-board-key="${ADDRESS}"]`).waitFor(); await openPage(p);
    await button(p, PUBLISH).waitFor(); await p.waitForTimeout(900);
    const r = recorder(p, 'publish');
    await r.take('built');
    await button(p, PUBLISH).click(); await p.mouse.move(2, 690); await p.locator('.publication-receipt').waitFor(); await p.waitForTimeout(500); desk.stage = 'published';
    await r.take('published');
    if (narrow) { await p.locator('.tab[data-id="project"]').click(); await p.mouse.move(1, HIGH - 1); await photos(p, 3); await r.take('stamped'); }
    await r.end();
  },
  // Its tile then, and the same tile found on the board.
  async done() {
    await desk.reach('published');
    const p = await show(await boardOnly(), { width: 1614, height: 900, side: 0 });
    const tile = `[data-board-key="${ADDRESS}"]`;
    await p.locator(tile).waitFor(); await photos(p, 6);
    const r = recorder(p, 'done', tile); await r.take('published');
    await button(p, 'Find on board').click(); await p.locator('.pb-find input').fill('window'); await p.waitForTimeout(300);
    await p.keyboard.press('Enter'); await p.locator(tile + ' [data-selected]').waitFor(); await p.waitForTimeout(700); await p.mouse.move(1, 899);
    await r.take('found');
    await r.end();
  },
  // The board with everything on it.
  async plan() {
    await desk.reach('published');
    if (narrow) return phonePlan();
    const p = await show(await boardOnly(), { width: 3300, height: 1200, side: 0 });
    await p.locator(`[data-board-key="${ADDRESS}"]`).waitFor(); await photos(p, 9);
    const r = recorder(p, 'plan', '.win', { drop: ['.pb-tools'] });
    await r.take('board');
    await r.end();
  },
  // The board's own line, and the field that finds a page.
  async finder() {
    await desk.reach('published');
    const p = await show(await boardOnly(), { width: 900, height: 700, side: 0 });
    await p.locator(`[data-board-key="${ADDRESS}"]`).waitFor(); await photos(p, 3);
    const line = recorder(p, 'line', '.pb-line'); await line.take('rest');
    await button(p, 'Find on board').click(); await p.locator('.pb-find input').waitFor(); await p.mouse.move(1, 699); await line.take('open');
    await line.end({ stay: true });
    const r = recorder(p, 'finder', '.pb-find'); await r.take('open');
    await p.locator('.pb-find input').fill('window'); await p.waitForTimeout(400); await r.take('typed');
    await r.end();
  },
  // The same pages as rows.
  async list() {
    await desk.reach('published');
    const p = await show(await boardOnly(), { width: 1614, height: 1060, side: 0 });
    await button(p, 'List').click();
    await p.locator('.pb-list-row').nth(11).waitFor(); await p.waitForTimeout(1200);
    const r = recorder(p, 'list', '.win', { drop: ['.pb-tools'] });
    await r.take('list');
    await r.end();
  },
  // A machine that is cut off keeps its card and comes back by itself.
  async map() {
    await desk.reach('published');
    const p = await show(await boardOnly(narrow ? 'work' : 'many'), { width: narrow ? PHONE : 1336, height: HIGH, side: 0 });
    await button(p, 'Machines').click(); await p.mouse.move(1, HIGH - 1);
    await p.locator('.pm-card').nth(narrow ? 2 : 3).waitFor();
    await p.waitForFunction(() => document.querySelectorAll('.pm-picture iframe').length >= 6);
    await p.waitForTimeout(600);
    const r = recorder(p, 'map');
    await r.take('map');
    await p.evaluate(() => __placesFixture.lose());
    await p.getByText('Reconnecting', { exact: true }).waitFor(); await p.waitForTimeout(500);
    await r.take('cut');
    r.again('back', 0);
    await r.end();
  },
  async settings() {
    const p = await show(project('work', ({ local }) => { local.layouts = layout(pane('p1', ['project'], 'project'), 'p1', [TERM_LOCAL, CODEX, SHELL]); }, await pagesOnly()), { width: narrow ? PHONE : 430, height: 420, side: 0 });
    await button(p, 'Machines').click();
    await p.locator('.pm-board').click();
    await p.locator('.pm-setting').nth(2).waitFor();
    const r = recorder(p, 'settings', '.win', { drop: ['.pm-head + .pm-setting', '.pm-setting:last-child'] });
    await r.take('settings');
    await r.end();
  },
  // The window moves to the next machine, and a session starts there: which agent, which model, and the prompt.
  async start() {
    const p = await show(project('work', ({ local, dev }) => {
      local.layouts = layout(pane('p1', ['project', TERM_LOCAL], TERM_LOCAL), 'p1', [SHELL]);
      local.terminals = local.terminals.filter((t) => t.id !== CODEX); local.sessions = local.sessions.filter((s) => s.terminal_id !== CODEX);
    }), narrow ? { width: PHONE, height: HIGH, side: 0 } : { width: 252 + 880, height: HIGH });
    await p.evaluate(([target, tab]) => {
      const { ui, layout, setLayout, L, envStore } = __ws, l = structuredClone(layout(ui.view));
      envStore.tabTarget.set(tab, target); l.tree.tabs.push(tab); setLayout(ui.view, L.normalize(l));
    }, [ENV_DEVBOX, DEVSHELL]);
    await p.locator(`.tab[data-id="${DEVSHELL}"]`).waitFor();
    // The shell on devbox was used last there, so the key comes back to it.
    await p.locator(`.tab[data-id="${DEVSHELL}"]`).click(); await p.waitForTimeout(300); await p.locator(`.tab[data-id="${TERM_LOCAL}"]`).click(); await p.mouse.move(1, HIGH - 1); await p.waitForTimeout(300);
    const prompt = p.locator('.pane.focus .new-composer textarea');
    const r = recorder(p, 'start', '.win', { names: [['Bench task', TASK]], casts: { [TERM_LOCAL]: narrow ? 'report' : 'board', [DEVSHELL]: narrow ? 'tests52' : 'tests' } });
    await r.take('here');
    await p.keyboard.press('Meta+j'); await p.waitForFunction((id) => document.querySelector('.tabw.on .tab')?.dataset.id === id, DEVSHELL); await p.waitForTimeout(300); await r.take('devbox');
    await p.keyboard.press('Meta+n'); await prompt.waitFor(); await r.take('new');
    await agentKey(p).click(); await p.locator('.draft-agents').waitFor(); await p.mouse.move(1, HIGH - 1); await r.take('agents');
    await p.keyboard.press('Escape'); await chooseAgent(p, 'Codex'); await p.mouse.move(1, HIGH - 1); await r.take('codex');
    await prompt.fill(ASKED); await r.take('asked');
    await prompt.press('Meta+Enter');
    await p.waitForFunction(() => starts.length === 1 && !document.querySelector('.new-tab'));
    await p.waitForTimeout(300);
    const tab = await p.locator('.tabw.on .tab').getAttribute('data-id');
    await r.take('started', { casts: { [tab]: narrow ? 'rule' : 'devbox' } });
    await r.end();
  },
  // The same composer, and the key under Start: a new sandbox from the folder on devbox, its image, and the agent inside.
  async sandbox() {
    const p = await show(project('work', ({ local, dev, group }) => {
      local.layouts = layout(pane('p1', ['project'], 'project'), 'p1', [TERM_LOCAL, CODEX, SHELL]);
      dev.sessions = []; dev.terminals = [];
      group.members = group.members.filter((m) => m.target !== ENV_TEST_RUN);
    }), narrow ? { width: PHONE, height: HIGH, side: 0 } : { width: 252 + PHONE, height: 540 });
    const prompt = p.locator('.pane.focus .new-composer textarea'), start = p.locator('.pane.focus .sandbox-start');
    await p.keyboard.press('Meta+n'); await prompt.waitFor();
    await p.evaluate((ref) => __ws.retargetDraft(ref), { target: ENV_DEVBOX, project_id: PROJ_ID });
    await p.locator('.pane.focus .sandbox-start:enabled:not([aria-disabled])').waitFor(); await prompt.focus();
    const r = recorder(p, 'sandbox', '.win', { names: [['Bench task', 'Slower laps']] });
    await r.take('new');
    await prompt.fill('Which laps in laps.txt does timer.js flag as slower, and by how much?'); await r.take('asked');
    await button(p, 'Sandbox image').click();
    await p.locator('[data-picker]:popover-open').waitFor(); await p.mouse.move(1, 499); await r.take('image');
    await p.getByRole('menuitemradio', { name: /node:22-bookworm/ }).click(); await p.mouse.move(1, 499); await r.take('chosen');
    // The machine answers when the picture is taken: the sandbox is made, then its agent starts.
    await p.evaluate(() => {
      const host = __remoteHost, launch = __placesFixture.launch;
      window.__remoteHost = (name, args) => name === 'host.environment_place_sandbox' && args.start ? new Promise((done) => { window.made = () => done(host(name, args)); }) : host(name, args);
      __placesFixture.launch = function (...args) { window.begun = () => launch.apply(this, args); };
    });
    await start.click(); await p.mouse.move(1, 499);
    await p.waitForFunction(() => window.made && document.querySelector('.sandbox-deck[data-busy]')); await r.take('making');
    await p.evaluate(() => made());
    await p.waitForFunction(() => window.begun); await r.take('starting');
    await p.evaluate(() => begun());
    await p.waitForFunction(() => starts.length === 1 && !document.querySelector('.new-tab')); await p.waitForTimeout(300);
    const tab = await p.locator('.tabw.on .tab').getAttribute('data-id');
    await r.take('inside', { casts: { [tab]: 'laps' } });
    await r.end();
  },
  // The head of the window that ends the page: nothing is open in it.
  async empty() {
    const p = await show(project('one', ({ local }) => { local.layouts = layout(pane('p1', ['project'], 'project'), 'p1', [TERM_LOCAL, CODEX, SHELL]); }), { width: narrow ? PHONE : 1180, height: narrow ? HIGH : 700, side: 0 });
    await p.keyboard.press('Meta+n'); await p.locator('.new-composer').waitFor();
    const r = recorder(p, 'empty');
    await r.take('empty');
    await r.end();
  },
  // The window around the statistics on a phone. The readings themselves come from the gallery below.
  async figures() {
    if (!narrow) return;
    await desk.reach('published');          // Its line counts the board's pages.
    const p = await show(await boardOnly(), { width: PHONE, height: HIGH, side: 0 });
    await button(p, 'Statistics').click(); await p.mouse.move(1, HIGH - 1); await p.waitForTimeout(500);
    const r = recorder(p, 'figures'); await r.take('statistics'); await r.end();
  },
  // What every agent used. The readings are the statistics gallery's own.
  async usage() {
    const ui = path.join(root, 'ui'), out = path.join(root, 'output/tmp/gallery');
    // Built every time: one kept from an earlier run would show the Statistics as they were then.
    const { build } = await import(require('node:url').pathToFileURL(path.join(ui, 'node_modules/vite/dist/node/index.js')).href);
    await build({ root: ui, configFile: path.join(ui, 'vite.config.ts'), logLevel: 'error', build: { outDir: out, emptyOutDir: true,
      rollupOptions: { input: path.join(ui, 'src/workspace/statistics-gallery/index.html') } } });
    const gallery = await serve(out), context = await browser.newContext({ viewport: { width: narrow ? PHONE : 1180, height: 780 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    const p = await context.newPage();
    await p.goto(gallery.url + '/src/workspace/statistics-gallery/index.html?case=month');
    await p.locator('.st-tab').waitFor(); await p.evaluate(parts.script); await p.evaluate(() => document.fonts.ready);
    // The entrance is the view's own: its rules match while the attribute stands, and the page sets it again.
    await p.evaluate(() => { __parts.name = 'usage'; document.querySelector('.st-tab').setAttribute('data-enter', ''); __parts.styles(['.st-tab']); document.querySelector('.st-tab').removeAttribute('data-enter'); });
    // The large figures are hundreds of small squares each, too many to paint while a window travels: they are pictures.
    const figures = await p.locator('.st-pix').all();
    for (const [i, figure] of figures.entries()) {
      const file = `assets/board/figure-${i + 1}${narrow ? '-phone' : ''}.webp`, box = await figure.boundingBox();
      const png = await figure.screenshot({ omitBackground: true, style: 'html,body,body *{background:none!important;box-shadow:none!important;border-color:transparent!important}' });
      const webp = await p.evaluate(async (data) => { const i = new Image(); i.src = 'data:image/png;base64,' + data; await i.decode(); const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; c.getContext('2d').drawImage(i, 0, 0); return c.toDataURL('image/webp', .95).split(',')[1]; }, png.toString('base64'));
      fs.writeFileSync(path.join(root, 'site', file), Buffer.from(webp, 'base64'));
      await figure.evaluate((el, { file, w, h }) => { const f = document.createElement('iframe'), css = getComputedStyle(el); f.dataset.shot = file; f.className = 'st-pix'; f.setAttribute('style', `display:${css.display};width:${w}px;height:${h}px;margin:${css.margin};border:0;background:none;visibility:inherit`); el.replaceWith(f); }, { file, w: box.width, h: box.height });
    }
    // Codex runs the model here that its composer and its sessions name.
    const r = recorder(p, 'usage', '.st-tab', { names: [['gpt-6.2-astra', MODELS.codex.toLowerCase()]], drop: ['.st-usage-pn', '.st-projects-pn', ...(narrow ? ['.st-limits'] : [])] });
    await r.take('month');
    await r.end();
    await gallery.close();
  },
};

function css() {
  // The order of the app's own style sheets decides between two rules that both match.
  const seen = new Set(), blocks = [];
  const place = ({ key, late = 0 }) => { const [sheet, , at] = key.split('|'); return [late, Number(sheet), ...at.split('/').map(Number)]; };
  const rules = written.rules.map((rule, i) => ({ ...rule, at: place(rule), i })).sort((a, b) => {
    for (let i = 0; i < Math.max(a.at.length, b.at.length); i++) if (a.at[i] !== b.at[i]) return (a.at[i] ?? -1) - (b.at[i] ?? -1);
    return a.i - b.i;
  });
  for (const { scoped, body, wrap } of rules) {
    // A part shown in the app must not show through a window the page hides.
    const text = [...wrap].reverse().reduce((inner, w) => `${w}{${inner}}`, `${scoped}{${body.replace(/visibility: visible/g, 'visibility: inherit')}}`);
    if (!seen.has(text)) { seen.add(text); blocks.push(text); }
  }
  // Only the stop that plays moves. What animates is named, so that starting a scene does not restyle a whole window.
  const resting = [...new Set(rules.filter(({ body }) => /animation(-name)?: (?!none)/.test(body)).map(({ scoped }) => '.stop:not(.playing) ' + scoped))];
  if (resting.length) blocks.push(resting.join(',') + '{animation-play-state:paused !important}');
  return [`/* The app's own rules, as they match the surfaces on the page's canvas. Written by scripts/render-canvas.cjs. */`,
    ...written.properties, ...blocks, `.ui.ui{${written.vars}}`, ...Object.values(written.keyframes)].join('\n') + '\n';
}

(async () => {
  server = await serve(path.join(root, 'ui/dist'));
  browser = await chromium.launch();
  const temp = temporaryFolder(path.join(os.tmpdir(), 'align52-canvas-')), folder = path.join(temp, 'tapped');
  fs.mkdirSync(path.join(folder, '.align52/project'), { recursive: true });
  // Publishing writes into the project's repository.
  execFileSync('git', ['-C', folder, 'init', '-q', '-b', 'main']);
  for (const [k, v] of [['user.name', 'Sam'], ['user.email', 'sam@example.com']]) execFileSync('git', ['-C', folder, 'config', k, v]);
  core = await pageService(temp);
  await core.rpc('project.add', { id: PROJ_ID, folder });
  desk = await pages(core, folder);
  const cache = path.join(root, narrow ? 'output/canvas-narrow.json' : 'output/canvas.json');
  const kept = only && fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, 'utf8')) : null;
  try {
    for (const [name, run] of Object.entries(surfaces)) if (only ? only.includes(name) : !narrow || !['draft', 'built', 'done', 'finder', 'list', 'settings'].includes(name)) await run().catch(async (error) => {
      if (pictures && open_ && !open_.isClosed()) console.error(await open_.evaluate(() => (window.__fake?.calls ?? []).slice(-14).map((c) => c.name ?? c)));
      if (pictures && open_ && !open_.isClosed()) { fs.mkdirSync(pictures, { recursive: true }); await open_.screenshot({ path: path.join(pictures, name + '-failed.png') }); console.error(open_.errors); }
      throw error;
    });
  } finally { await browser.close(); await server.close(); await core.close(); }
  if (kept) {
    kept.rules = kept.rules.filter((rule) => !only.includes(rule.of));
    for (const key of ['fragments', 'scenes', 'keyframes']) written[key] = { ...kept[key], ...written[key] };
    written.rules = [...kept.rules, ...written.rules]; written.properties = [...new Set([...kept.properties, ...written.properties])];
    variables(kept.vars);
  }
  fs.mkdirSync(path.dirname(cache), { recursive: true });
  fs.writeFileSync(cache, JSON.stringify(written));
  // The page loads one of the two: every surface at the size of a desk, or at the size of a phone.
  const { fragments, scenes } = written;
  if (narrow) for (const name of ['draft', 'built', 'done', 'line', 'finder', 'list', 'settings']) { delete fragments[name]; delete scenes[name]; written.rules = written.rules.filter((r) => r.of !== name); }
  // A part the app shows must still go when its window goes.
  fs.writeFileSync(path.join(root, `site/canvas/${narrow ? 'narrow' : 'wide'}.json`), JSON.stringify({ fragments, scenes }).replace(/visibility: ?visible/g, 'visibility:inherit'));
  // Each size has its own rules: a rule for a small window must not reach a large one.
  const sheet = path.join(root, `site/canvas/${narrow ? 'narrow' : 'wide'}.css`);
  fs.writeFileSync(sheet, css().replace(/[ \t]+$/gm, ''));
  console.log(path.basename(sheet), Math.round(fs.statSync(sheet).size / 1024) + ' kB');
})().catch((error) => { console.error(error); process.exit(1); });
