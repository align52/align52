// End-to-end headless check for "Pages you answer" (Chromium and WebKit).
// Driven strictly by end states and real IPC/DOM updates — zero wall-clock sleeps.
// Usage:
//   node scripts/pages-you-answer-check.cjs --chromium
//   node scripts/pages-you-answer-check.cjs --webkit
//   node scripts/pages-you-answer-check.cjs --chromium --shots output/pages-you-answer
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { pageService } = require('./page-service.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const SUPPORTED_AGENTS = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'agy', name: 'Antigravity' },
  { id: 'codex', name: 'Codex' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'pi', name: 'Pi' },
];

const shotsIdx = process.argv.indexOf('--shots');
const shotsDir = shotsIdx !== -1 ? process.argv[shotsIdx + 1] : null;

const WEEKLY_DIGEST_V1 = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Weekly digest email</title>
<link rel="stylesheet" href=".align52/kit.css">
<style>
  :root { --lit-ice: #9ec0ee; --patina: #6ee7b7; --asks: #e5aa54; --stat-bar: #8c95a6; --diagram-tie: #4b5262; --diagram-quiet: #323742; --sketch-violet: #b692f6; --well: #16181f; }
  body { margin: 0; padding: 18px 24px 32px; background: var(--bg); color: var(--fg); font: var(--f-text); }
  .heading { display: flex; align-items: baseline; justify-content: space-between; padding: 4px 0 14px; }
  .heading h1 { margin: 0; font: 600 22px/28px var(--ui); letter-spacing: -.02em; }
  .feature { border-top: 1px solid var(--line); }
  .heading + .feature { border-color: var(--line2); }
  .fline { display: grid; grid-template-columns: 132px 1fr; align-items: center; gap: 20px; padding: 10px 260px 10px 4px; min-height: 69px; }
  .art { display: flex; align-items: center; justify-content: center; }
  .thumb { width: 132px; height: 48px; display: block; }
  .words { min-width: 0; }
  .fname { font: 600 15px/21px var(--ui); letter-spacing: -.012em; color: var(--fg); }
  .pitch { font: var(--f-text); margin-top: 3px; color: var(--fg2); }
</style>
</head>
<body>
<div class="heading"><h1>Weekly digest email</h1></div>
<div class="feature" data-piece="delivery"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 132 48"><path d="M13 18H119M13 32H119" fill="none" stroke="var(--line2)" stroke-width="1"/><text x="20" y="13" style="font:500 9px var(--ui);fill:var(--fg2)" text-anchor="middle">M</text><rect x="16" y="21" width="8" height="8" rx="1.25" fill="var(--lit-ice)"/><rect x="16" y="35" width="8" height="5" rx="1" fill="var(--fg2)" opacity="0.47"/><text x="35" y="13" style="font:500 9px var(--ui);fill:var(--fg2)" text-anchor="middle">T</text><rect x="31" y="21" width="8" height="8" rx="1.25" fill="var(--lit-ice)" opacity="0.5"/><text x="50" y="13" style="font:500 9px var(--ui);fill:var(--fg2)" text-anchor="middle">W</text><rect x="46" y="21" width="8" height="8" rx="1.25" fill="var(--lit-ice)" opacity="0.5"/><text x="65" y="13" style="font:500 9px var(--ui);fill:var(--fg2)" text-anchor="middle">T</text><rect x="61" y="21" width="8" height="8" rx="1.25" fill="var(--lit-ice)" opacity="0.5"/><text x="80" y="13" style="font:500 9px var(--ui);fill:var(--fg2)" text-anchor="middle">F</text><rect x="76" y="21" width="8" height="8" rx="1.25" fill="var(--lit-ice)" opacity="0.5"/><text x="95" y="13" style="font:500 9px var(--ui);fill:var(--fg2)" text-anchor="middle">S</text><rect x="91" y="21" width="8" height="8" rx="1.25" fill="var(--lit-ice)" opacity="0.5"/><text x="110" y="13" style="font:500 9px var(--ui);fill:var(--fg2)" text-anchor="middle">S</text><rect x="106" y="21" width="8" height="8" rx="1.25" fill="var(--lit-ice)" opacity="0.5"/></svg></div><div class="words"><div class="fname">Delivery</div><div class="pitch">Daily or weekly for all projects.</div></div></div></div>
<div class="feature" data-piece="ranking"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 132 48"><text x="17" y="14" style="font:500 10px var(--mono);fill:var(--fg2)" text-anchor="middle">1</text><rect x="30" y="6" width="77" height="8" rx="2" fill="var(--stat-bar)"/><text x="17" y="28" style="font:500 10px var(--mono);fill:var(--fg2)" text-anchor="middle">2</text><rect x="30" y="20" width="53" height="8" rx="2" fill="var(--stat-bar)" opacity="0.81"/><text x="17" y="42" style="font:500 10px var(--mono);fill:var(--fg2)" text-anchor="middle">3</text><rect x="30" y="34" width="36" height="8" rx="2" fill="var(--stat-bar)" opacity="0.62"/></svg></div><div class="words"><div class="fname">Team ranking</div><div class="pitch">Rank teammates by tasks finished.</div></div></div></div>
<div class="feature" data-piece="activity"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 520 190"><path d="M63 148h268" fill="none" stroke="var(--diagram-quiet)" stroke-width="1"/><rect x="71" y="119" width="24" height="30" rx="2" fill="var(--lit-ice)" opacity="0.69"/><rect x="109" y="74" width="24" height="75" rx="2" fill="var(--lit-ice)" opacity="0.69"/><rect x="147" y="104" width="24" height="45" rx="2" fill="var(--lit-ice)" opacity="0.69"/><rect x="185" y="59" width="24" height="90" rx="2" fill="var(--lit-ice)" opacity="0.94"/><rect x="223" y="89" width="24" height="60" rx="2" fill="var(--lit-ice)" opacity="0.69"/><rect x="261" y="134" width="24" height="15" rx="2" fill="var(--lit-ice)" opacity="0.69"/><rect x="299" y="104" width="24" height="45" rx="2" fill="var(--lit-ice)" opacity="0.69"/><text x="437" y="123" style="font:620 56px var(--ui);fill:var(--fg)" text-anchor="middle">24</text><text x="437" y="147" style="font:500 16px var(--ui);fill:var(--fg2)" text-anchor="middle">tasks</text></svg></div><div class="words"><div class="fname">Activity chart</div><div class="pitch">Plot finished tasks by day.</div></div></div></div>
<div class="feature" data-piece="finished"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 132 48"><path d="M14 10l3 3 6-7" fill="none" stroke="var(--patina)" stroke-width="1.8"/><rect x="32" y="8" width="69" height="4" rx="1" fill="var(--fg2)" opacity="0.7"/><path d="M14 24l3 3 6-7" fill="none" stroke="var(--patina)" stroke-width="1.8"/><rect x="32" y="22" width="45" height="4" rx="1" fill="var(--fg2)" opacity="0.6"/><path d="M14 38l3 3 6-7" fill="none" stroke="var(--patina)" stroke-width="1.8"/><rect x="32" y="36" width="79" height="4" rx="1" fill="var(--fg2)" opacity="0.5"/></svg></div><div class="words"><div class="fname">Finished tasks</div><div class="pitch">Link to work completed this week.</div></div></div></div>
<div class="feature" data-piece="deadlines"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 132 48"><text x="12" y="18" style="font:500 10.5px var(--mono);fill:var(--fg2)">21 Dec</text><rect x="63" y="11" width="53" height="5" rx="1" fill="var(--asks)" opacity="0.83"/><text x="12" y="36" style="font:500 10.5px var(--mono);fill:var(--fg2)">23 Dec</text><rect x="63" y="29" width="35" height="5" rx="1" fill="var(--asks)" opacity="0.56"/></svg></div><div class="words"><div class="fname">Next deadlines</div><div class="pitch">Show what’s due in the next seven days.</div></div></div></div>
<div class="feature" data-piece="time"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 132 48"><circle cx="29" cy="24" r="13" fill="none" stroke="var(--diagram-tie)" stroke-width="2"/><path d="M29 11a13 13 0 1 1-12 18" fill="none" stroke="var(--sketch-violet)" stroke-width="2.5"/><path d="M29 16v8l5 4" fill="none" stroke="var(--fg2)" stroke-width="1.7"/><text x="53" y="29" style="font:530 15px var(--mono);fill:var(--stat-bar)">6h 20m</text></svg></div><div class="words"><div class="fname">Time log</div><div class="pitch">Break down hours by project.</div></div></div></div>
<div class="feature" data-piece="blockers"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 132 48"><path d="M14 34 27 11 40 34Z M27 19V26 M27 30v.5" fill="none" stroke="var(--asks)" stroke-width="1.8"/><rect x="53" y="15" width="53" height="5" rx="1" fill="var(--fg2)" opacity="0.92"/><rect x="53" y="27" width="41" height="4" rx="1" fill="var(--fg2)" opacity="0.48"/></svg></div><div class="words"><div class="fname">Blockers</div><div class="pitch">Name the blocker and its owner.</div></div></div></div>
<div class="feature" data-piece="quiet"><div class="fline"><div class="art"><svg class="thumb" viewBox="0 0 132 48"><path d="M23 10 Q19 28 39 27 A14 14 0 1 1 23 10Z" fill="none" stroke="var(--lit-ice)" stroke-width="1.75"/><path d="M54 28h8M70 28h8M86 28h8M102 28h8" fill="none" stroke="var(--diagram-tie)" stroke-width="1.7"/></svg></div><div class="words"><div class="fname">Quiet weeks</div><div class="pitch">Skip the email if nothing changed.</div></div></div></div>
</body>
</html>`;

const WEEKLY_DIGEST_V2 = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Weekly digest email</title>
<link rel="stylesheet" href=".align52/kit.css">
<style>
  :root { --lit-ice: #9ec0ee; --patina: #6ee7b7; --asks: #e5aa54; --stat-bar: #8c95a6; --diagram-tie: #4b5262; --diagram-quiet: #323742; --sketch-violet: #b692f6; --well: #16181f; }
  body { margin: 0; padding: 18px 24px 32px; background: var(--bg); color: var(--fg); font: var(--f-text); }
  .heading { display: flex; align-items: baseline; justify-content: space-between; padding: 4px 0 16px; }
  .heading h1 { margin: 0; font: 600 22px/28px var(--ui); }
  .week { font: var(--f-code); color: var(--fg2); }
  .spec { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 24px; padding: 14px 4px; border-block: 1px solid var(--line2); }
  .specname { font: var(--f-small); color: var(--fg2); }
  .datum { font: var(--f-text); color: var(--fg); margin-top: 4px; }
  .weekshow { padding: 20px 4px 14px; }
  .groupname { font: var(--f-title); color: var(--fg); margin-bottom: 8px; }
  .numbers { display: flex; align-items: flex-end; gap: 32px; }
  .count strong { display: block; font: 600 56px/64px var(--ui); letter-spacing: -.04em; }
  .count span { font: var(--f-text); color: var(--fg2); }
  .plot { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 10px; flex: 1; align-items: end; }
  .chartday { text-align: center; font: var(--f-small); color: var(--fg2); }
  .amount { margin: 4px auto 0; background: color-mix(in srgb, var(--lit-ice) 75%, var(--well)); width: 58%; border-radius: 3px 3px 0 0; }
  .amount.peak { background: var(--lit-ice); }
  .dayname { padding-top: 6px; border-top: 1px solid var(--line2); }
  .transcript { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; padding: 14px 4px 10px; }
  .detail { border-top: 1px solid var(--line); height: 38px; display: flex; align-items: center; justify-content: space-between; font: var(--f-text); }
  .stamp { font: var(--f-small); color: var(--fg2); }
</style>
</head>
<body>
<div class="heading"><h1>Weekly digest email</h1><span class="week">14–20 Dec</span></div>
<div class="spec">
  <div><div class="specname">Delivery</div><div class="datum">Every Monday for starred projects only</div></div>
  <div><div class="specname">Quiet weeks</div><div class="datum">Skip the email if nothing changed</div></div>
</div>
<div class="weekshow">
  <div class="groupname">Activity chart</div>
  <div class="numbers">
    <div class="count"><strong>24</strong><span>tasks finished</span></div>
    <div class="plot">
      <div class="chartday"><div>2</div><div class="amount" style="height:34px"></div><div class="dayname">Mon</div></div>
      <div class="chartday"><div>5</div><div class="amount" style="height:85px"></div><div class="dayname">Tue</div></div>
      <div class="chartday"><div>3</div><div class="amount" style="height:51px"></div><div class="dayname">Wed</div></div>
      <div class="chartday"><div>6</div><div class="amount peak" style="height:102px"></div><div class="dayname">Thu</div></div>
      <div class="chartday"><div>4</div><div class="amount" style="height:68px"></div><div class="dayname">Fri</div></div>
      <div class="chartday"><div>1</div><div class="amount" style="height:17px"></div><div class="dayname">Sat</div></div>
      <div class="chartday"><div>3</div><div class="amount" style="height:51px"></div><div class="dayname">Sun</div></div>
    </div>
  </div>
</div>
<div class="transcript">
  <div><div class="groupname">Finished tasks</div><div class="detail"><span>Invite links</span><span class="stamp">Atlas</span></div><div class="detail"><span>Export receipts</span><span class="stamp">Folio</span></div></div>
  <div><div class="groupname">Next deadlines</div><div class="detail"><span>Pricing review</span><span class="stamp">21 Dec</span></div><div class="detail"><span>Launch brief</span><span class="stamp">23 Dec</span></div></div>
  <div><div class="groupname">Blockers</div><div class="detail"><span>Missing copy</span><span class="stamp">Noor</span></div><div class="detail"><span>Design sign-off</span><span class="stamp">Luca</span></div></div>
</div>
</body>
</html>`;

const PRODUCT_OPTIONS_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Product page options</title>
<link rel="stylesheet" href=".align52/kit.css">
<style>
  body { margin: 0; padding: 18px 24px; background: var(--bg); color: var(--fg); font: var(--f-text); }
  .intro { padding: 12px 0; color: var(--fg2); }
  .row { border-top: 1px solid var(--line); padding: 14px 260px 14px 4px; min-height: 64px; }
  .row b { display: block; font: 600 15px/21px var(--ui); }
</style>
</head>
<body>
<section class="intro"><p>Undeclared summary text without data-piece.</p></section>
<div class="row" data-piece="hero"><b>Hero: bold, wide</b><span>Large product headline and CTA.</span></div>
<div class="row" data-piece="cards"><b>Cards (3-up)</b><span>Three side-by-side plan cards.</span></div>
<div class="row" data-piece="table"><b>Comparison, full</b><span>Feature matrix table across tiers.</span></div>
<div class="row" data-piece="footer"><b>Footer</b><span>Legal links and newsletter signup.</span></div>
</body>
</html>`;

const PLAIN_PAGE_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Landing page</title>
<link rel="stylesheet" href=".align52/kit.css">
<style>
  body { margin: 0; padding: 18px 24px; background: var(--bg); color: var(--fg); font: var(--f-text); }
  .tall { border-top: 1px solid var(--line); padding: 16px 24px 56px 4px; min-height: 120px; box-sizing: border-box; }
  .tall b { display: block; font: 600 15px/21px var(--ui); }
  .tiny { border-top: 1px solid var(--line); height: 26px; line-height: 26px; padding: 0 4px; box-sizing: border-box; }
  .row { border-top: 1px solid var(--line); padding: 16px 220px 16px 4px; min-height: 70px; box-sizing: border-box; }
  .row b { display: block; font: 600 15px/21px var(--ui); }
</style>
</head>
<body>
<div class="tall" data-piece="banner"><b>Hero banner</b><span>Headline and product screenshot.</span></div>
<div class="tiny" data-piece="tiny-a"><b>Line A</b></div>
<div class="tiny" data-piece="tiny-b"><b>Line B</b></div>
<div class="row" data-piece="notes"><b>Notes:</b><span>Trailing colon part name check.</span></div>
</body>
</html>`;

// Parts that are no rows: one large drawing, parts side by side, parts inside parts and a part longer than the window.
const TALL_PARTS_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>Tall parts</title>
<style>
  html, body { background: #f4f1ea; }
  body { margin: 0; padding: 24px; color: #222; font: 15px/22px system-ui; }
  svg { display: block; width: 100%; height: auto; }
  .flat { margin: 16px 0; height: 64px; background: #fff; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .pair > div { height: 300px; background: #fff; }
  .outer { margin: 16px 0; padding: 0 16px 16px; background: #fff; }
  .inner { height: 240px; background: #ffcf5c; }
  .line { height: 64px; border-top: 1px solid #ddd; }
  .long { height: 2400px; background: linear-gradient(#fff, #9cc4f8); }
</style>
</head>
<body>
<svg data-piece="dunes" viewBox="0 0 1160 640">
  <rect width="1160" height="640" fill="#1b1b1b"/><path d="M0 330H700V560H0Z" fill="#6e949c"/>
  <path d="M0 560C300 560 460 440 640 330C800 220 940 0 1160 0V560Z" fill="#c8b79d"/>
</svg>
<div class="flat" data-piece="flat"><b>Flat</b></div>
<div class="pair"><div data-piece="left"><b>Left</b></div><div data-piece="right"><b>Right</b></div></div>
<div class="outer" data-piece="outer"><div class="inner" data-piece="inner"><b>Inner</b></div></div>
<div class="outer" style="padding:0 0 16px" data-piece="list"><div class="line" data-piece="first"><b>First</b></div><div class="line" data-piece="second"><b>Second</b></div><div class="line" data-piece="third"><b>Third</b></div></div>
<div class="long" data-piece="long"><b>Long</b></div>
</body>
</html>`;

// A page that is one part: the head's remark and drawing are that part's too.
const ONE_PART_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>Dune profile</title><style>body { margin: 0; padding: 24px; background: #0a0a0a; color: #eee; }</style></head>
<body><svg data-piece="dunes" title="Dunes" viewBox="0 0 1160 640" width="1000" style="display:block"><rect width="1160" height="640" fill="#1b1b1b"/><path d="M0 560C300 560 460 440 640 330C800 220 940 0 1160 0V560Z" fill="#c8b79d"/></svg></body>
</html>`;

function runCli(exe, cwd, dataDir, homeDir, args) {
  const env = { ...process.env, ALIGN52_DATA: dataDir, HOME: homeDir, USERPROFILE: homeDir, CLAUDECODE: '1' };
  delete env.ALIGN52_SOCKET;
  delete env.ALIGN52_TOKEN;
  delete env.CODEX_THREAD_ID;
  delete env.OPENCODE;
  return execFileSync(exe, args, {
    cwd,
    encoding: 'utf8',
    env,
  });
}

async function main() {
  const temp = temporaryFolder(path.join(os.tmpdir(), 'align52-pages-you-answer-'));
  const folder = path.join(temp, 'project');
  fs.mkdirSync(path.join(folder, '.align52', 'project'), { recursive: true });
  const v1File = path.join(folder, 'weekly-digest.html');
  const v2File = path.join(folder, 'weekly-digest-v2.html');
  const optsFile = path.join(folder, 'product-options.html');
  const plainFile = path.join(folder, 'product-page.html');
  fs.writeFileSync(v1File, WEEKLY_DIGEST_V1);
  fs.writeFileSync(v2File, WEEKLY_DIGEST_V2);
  fs.writeFileSync(optsFile, PRODUCT_OPTIONS_HTML);
  fs.writeFileSync(plainFile, PLAIN_PAGE_HTML);

  let checks = 0;
  const ok = (cond, msg) => {
    assert.ok(cond, msg);
    checks++;
  };
  const eq = (a, b, msg) => {
    assert.deepEqual(a, b, msg);
    checks++;
  };

  const dataDir = path.join(temp, 'data');
  const homeDir = path.join(temp, 'home');
  const cli = (...args) => runCli(exe, folder, dataDir, homeDir, args);
  let core = await pageService(temp);
  const exe = core.exe;
  let server;
  let browser;
  const openPages = [];

  try {
    // Prepare fixture records with one open project and one idle Claude Code session ("Digest email").
    const records = scene('busy');
    const project = records.projects[0].id;
    Object.assign(records.projects[0], { name: 'Atlas', folder, open: true });
    records.agents = SUPPORTED_AGENTS.map(({ id, name }) => ({
      ...records.agents[0],
      id,
      name,
      program: id,
      identity: null,
      version: '1.0.0',
      installed: true,
      supported: true,
      signed_in: true,
    }));
    const claudeTerm = records.terminals.find((t) => t.project_id === project && t.state === 'running');
    const claudeSession = records.sessions.find((s) => s.project_id === project && s.terminal_id === claudeTerm?.id);
    if (claudeSession) {
      claudeSession.agent = 'claude';
      claudeSession.name = 'Digest email';
      claudeSession.state = 'idle';
    }
    await core.rpc('project.add', { id: project, folder });

    // Show initial Weekly digest page via the real CLI with --answer.
    const showOut = cli(
      'show',
      'weekly-digest.html',
      '--in', 'mail',
      '--as', 'weekly-digest',
      '--answer', 'delivery,ranking,activity,finished,deadlines,time,blockers,quiet',
    );
    ok(showOut.includes('Showed mail/weekly-digest as a draft.'), 'CLI showed mail/weekly-digest');

    server = await serve(path.resolve(__dirname, '../ui/dist'));
    browser = await engine.launch();

    const shot = async (page, name) => {
      if (!shotsDir) return;
      fs.mkdirSync(shotsDir, { recursive: true });
      await page.screenshot({ path: path.join(shotsDir, `${name}.png`), animations: 'disabled' });
    };

    const openWindow = async (activeAddress, opts = {}) => {
      const p = await open(browser, {
        label: 'workspace',
        records: structuredClone(records),
        url: server.url,
        viewport: { width: 1440, height: 900 },
        dpr: 2,
        query: `?project=${project}`,
        projectFixture: await core.connect(),
        ...opts,
      });
      openPages.push(p);
      await p.locator('.tabs .tab').first().waitFor();
      await p.evaluate(([pid]) => __ws.setLayout(pid, (l) => (l.tree && 'ratio' in l.tree ? { ...l, tree: { ...l.tree, ratio: 68 } } : l)), [project]);
      await p.getByRole('tab', { name: 'Project', exact: true }).first().click();
      await p.locator('.pb-port').waitFor();
      if (activeAddress) {
        await p.locator(`[data-board-key="${activeAddress}"]`).waitFor();
        await p.evaluate(([pid, addr]) => __ws.setLayout(pid, (l) => __ws.L.openPage(l, addr)), [project, activeAddress]);
        await p.locator(`.tab[data-id="page:${activeAddress}"][aria-selected="true"]`).waitFor();
        await p.locator('.page-tab-view .person-still iframe').first().waitFor();
      }
      return p;
    };

    // ── A. The eight drawn states on mail/weekly-digest ────────────────────────────────────────
    const win1 = await openWindow('mail/weekly-digest');
    const partOverlay = (p, slug) => p.locator(`.person-part[data-piece-overlay="${slug}"]`);

    // State 01: open page, 8 open in head, hover Delivery -> controls appear without size change, old bar gone.
    await win1.locator('.kit-head-tally').waitFor();
    eq(
      (await win1.locator('.kit-head-tally').innerText()).replace(/\s+/g, ' ').trim(),
      '8 open',
      'state 01 tally shows 8 open',
    );
    eq(await win1.locator('.page-piece-bar, .kit-piece-outline').count(), 0, 'retired selection bar and outline are gone');
    eq(await win1.getByRole('button', { name: 'Open piece', exact: true }).count(), 0, 'Open piece button is gone');
    eq(await win1.getByRole('button', { name: 'Copy name', exact: true }).count(), 0, 'Copy name button is gone');

    await partOverlay(win1, 'delivery').waitFor();
    const deliveryBox = await partOverlay(win1, 'delivery').boundingBox();
    await win1.mouse.move(deliveryBox.x + 220, deliveryBox.y + deliveryBox.height / 2);
    await partOverlay(win1, 'delivery').getByRole('button', { name: 'Want Delivery', exact: true }).waitFor();
    await partOverlay(win1, 'delivery').getByRole('button', { name: 'Discard Delivery', exact: true }).waitFor();

    // Verify NO control changes size or position when hovered.
    for (const btnName of ['Want Delivery', 'Discard Delivery', 'Add remark on Delivery', 'Draw on Delivery']) {
      const btn = partOverlay(win1, 'delivery').getByRole('button', { name: btnName, exact: true });
      const before = await btn.boundingBox();
      await btn.hover();
      const after = await btn.boundingBox();
      ok(
        Math.abs(before.x - after.x) <= 0.5 &&
          Math.abs(before.y - after.y) <= 0.5 &&
          Math.abs(before.width - after.width) <= 0.5 &&
          Math.abs(before.height - after.height) <= 0.5,
        `control "${btnName}" keeps exact size and position on hover`,
      );
    }
    // Move pointer back onto Want for State 01 picture.
    await partOverlay(win1, 'delivery').getByRole('button', { name: 'Want Delivery', exact: true }).hover();
    await shot(win1, 'moment-01');

    // State 02: Want Delivery, Discard Team ranking.
    await partOverlay(win1, 'delivery').getByRole('button', { name: 'Want Delivery', exact: true }).click();
    await win1.locator('.person-part[data-piece-overlay="delivery"][data-meaning="keep"]').waitFor();
    const rankBox = await partOverlay(win1, 'ranking').boundingBox();
    await win1.mouse.move(rankBox.x + 220, rankBox.y + rankBox.height / 2);
    await partOverlay(win1, 'ranking').getByRole('button', { name: 'Discard Team ranking', exact: true }).click();
    await win1.locator('.person-part[data-piece-overlay="ranking"][data-meaning="drop"]').waitFor();
    eq(await partOverlay(win1, 'ranking').locator('.person-part-scrim').count(), 1, 'discarded row has receding scrim');
    eq(
      (await win1.locator('.kit-head-tally').innerText()).replace(/\s+/g, ' ').trim(),
      '1 wanted 1 discarded 6 open',
      'state 02 tally shows 1 wanted, 1 discarded, 6 open',
    );
    await win1.mouse.move(deliveryBox.x + 220, deliveryBox.y + deliveryBox.height / 2);
    await partOverlay(win1, 'delivery').getByRole('button', { name: 'Add remark on Delivery', exact: true }).waitFor();
    await shot(win1, 'moment-02');

    const assertRemarkEditorClean = async (page, slug, { expectMode, checkOwnTextClear = false } = {}) => {
      const report = await page.evaluate(({ slug, checkOwnTextClear }) => {
        const part = document.querySelector(`.person-part[data-piece-overlay="${slug}"]`);
        const ed = part?.querySelector('.person-remark-editor');
        const iframe = document.querySelector('.page-tab-view .person-still iframe');
        if (!part || !ed || !iframe?.contentDocument) return { missing: true };
        const pr = part.getBoundingClientRect();
        const er = ed.getBoundingClientRect();
        const ir = iframe.getBoundingClientRect();
        const mode = ed.getAttribute('data-editor-mode');
        const insidePart =
          er.top >= pr.top - 1 &&
          er.bottom <= pr.bottom + 1 &&
          er.left >= pr.left - 1 &&
          er.right <= pr.right + 1;

        const allParts = [...document.querySelectorAll('.person-part')].map((el) => ({
          slug: el.getAttribute('data-piece-overlay'),
          r: el.getBoundingClientRect(),
        }));
        const siblings = allParts.filter((p) => p.slug !== slug);
        const slicedSiblings = [];
        const slicedSiblingTexts = [];
        for (const sib of siblings) {
          const overlaps =
            er.left < sib.r.right - 1 &&
            er.right > sib.r.left + 1 &&
            er.top < sib.r.bottom - 1 &&
            er.bottom > sib.r.top + 1;
          if (!overlaps) continue;
          const coversWhole = er.top <= sib.r.top + 1.5 && er.bottom >= sib.r.bottom - 1.5;
          if (!coversWhole) {
            slicedSiblings.push({ slug: sib.slug, sibTop: sib.r.top, sibBottom: sib.r.bottom, edTop: er.top, edBottom: er.bottom });
          }
          // Check actual text nodes inside the sibling element in the still iframe.
          const sibEl = iframe.contentDocument.querySelector(`[data-piece="${sib.slug}"]`);
          if (sibEl) {
            const walker = iframe.contentDocument.createTreeWalker(sibEl, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              if (!node.textContent?.trim()) continue;
              const range = iframe.contentDocument.createRange();
              range.selectNodeContents(node);
              const tr = range.getBoundingClientRect();
              if (!tr.width || !tr.height) continue;
              const top = ir.top + tr.top;
              const bottom = ir.top + tr.bottom;
              const left = ir.left + tr.left;
              const right = ir.left + tr.right;
              const textOverlaps = er.left < right - 1 && er.right > left + 1 && er.top < bottom - 1 && er.bottom > top + 1;
              if (textOverlaps && !coversWhole) {
                slicedSiblingTexts.push({ slug: sib.slug, text: node.textContent.trim(), top, bottom, edTop: er.top, edBottom: er.bottom });
              }
            }
          }
        }

        let ownTextOverlap = false;
        if (checkOwnTextClear) {
          const ownEl = iframe.contentDocument.querySelector(`[data-piece="${slug}"]`);
          if (ownEl) {
            const walker = iframe.contentDocument.createTreeWalker(ownEl, NodeFilter.SHOW_TEXT);
            let node;
            while ((node = walker.nextNode())) {
              if (!node.textContent?.trim()) continue;
              const range = iframe.contentDocument.createRange();
              range.selectNodeContents(node);
              const tr = range.getBoundingClientRect();
              if (!tr.width || !tr.height) continue;
              const left = ir.left + tr.left;
              const right = ir.left + tr.right;
              const top = ir.top + tr.top;
              const bottom = ir.top + tr.bottom;
              if (er.left < right - 1 && er.right > left + 1 && er.top < bottom - 1 && er.bottom > top + 1) {
                ownTextOverlap = true;
              }
            }
          }
        }

        const fieldBox = ed.querySelector('.kit-field-box');
        const saveBtn = ed.querySelector('button[type="submit"]');
        const saveRect = saveBtn?.getBoundingClientRect();
        const saveInside = !!saveRect && saveRect.right <= er.right + 1 && saveRect.bottom <= er.bottom + 1;
        return {
          mode,
          insidePart,
          slicedSiblings,
          slicedSiblingTexts,
          ownTextOverlap,
          hasFineGrainField: !!fieldBox,
          saveInside,
          editorCenterY: (er.top + er.bottom) / 2,
        };
      }, { slug, checkOwnTextClear });
      ok(!report.missing, `remark editor on ${slug} mounted cleanly`);
      if (expectMode) eq(report.mode, expectMode, `remark editor on ${slug} uses ${expectMode} mode`);
      if (report.mode !== 'snap') {
        ok(report.insidePart, `remark editor on ${slug} stays strictly inside its part box`);
      }
      eq(report.slicedSiblings, [], `remark editor on ${slug} slices no sibling part box`);
      eq(report.slicedSiblingTexts, [], `remark editor on ${slug} partially covers no sibling part text`);
      if (checkOwnTextClear) {
        ok(!report.ownTextOverlap, `remark editor on ${slug} does not cover ${slug}'s own text`);
      }
      ok(report.hasFineGrainField, `remark editor on ${slug} uses fine-grain Field`);
      ok(report.saveInside, `Save remark button fits cleanly inside ${slug} editor`);
      return report;
    };

    // State 03: Add remark on Delivery; verify Escape cancels, editor stays in row without slicing Team ranking, then Save remark persists in place.
    await partOverlay(win1, 'delivery').getByRole('button', { name: 'Add remark on Delivery', exact: true }).click();
    const remarkField = win1.getByRole('textbox', { name: 'Remark on Delivery', exact: true });
    await remarkField.waitFor();
    await remarkField.fill('temporary text');
    await win1.keyboard.press('Escape');
    await remarkField.waitFor({ state: 'detached' });
    eq(await partOverlay(win1, 'delivery').locator('.person-remark-read').count(), 0, 'Escape cancels remark without saving');

    await win1.mouse.move(deliveryBox.x + 220, deliveryBox.y + deliveryBox.height / 2);
    await partOverlay(win1, 'delivery').getByRole('button', { name: 'Add remark on Delivery', exact: true }).click();
    await remarkField.waitFor();
    await remarkField.fill('weekly, not daily; only projects I starred');
    const deliveryEditMetrics = await assertRemarkEditorClean(win1, 'delivery', { expectMode: 'rail', checkOwnTextClear: true });
    await shot(win1, 'moment-03');
    await win1.getByRole('button', { name: 'Save remark', exact: true }).click();
    await remarkField.waitFor({ state: 'detached' });
    await partOverlay(win1, 'delivery').locator('.person-remark-quote').filter({ hasText: 'weekly, not daily; only projects I starred' }).waitFor();
    const savedDeliveryBox = await partOverlay(win1, 'delivery').locator('.person-remark-read').boundingBox();
    ok(
      savedDeliveryBox &&
        Math.abs((savedDeliveryBox.y + savedDeliveryBox.height / 2) - deliveryEditMetrics.editorCenterY) <= 2,
      'saved remark rests in the same row band as the editor without moving vertically',
    );
    ok(true, 'saved remark appears at Delivery');

    // State 04: Want Activity chart, open Draw dialog, draw strokes, test Undo, attach sketch.
    const actBox = await partOverlay(win1, 'activity').boundingBox();
    await win1.mouse.move(actBox.x + 220, actBox.y + actBox.height / 2);
    await partOverlay(win1, 'activity').getByRole('button', { name: 'Want Activity chart', exact: true }).click();
    await win1.locator('.person-part[data-piece-overlay="activity"][data-meaning="keep"]').waitFor();
    await partOverlay(win1, 'activity').getByRole('button', { name: 'Draw on Activity chart', exact: true }).click();

    const sketchDialog = win1.getByRole('dialog', { name: 'Draw on Activity chart', exact: true });
    await sketchDialog.waitFor();
    const canvas = sketchDialog.getByLabel('Drawing canvas');
    const cbox = await canvas.boundingBox();
    // Draw a circle around the right side ("24") and an arrow pointing left.
    const drawStroke = async (pts) => {
      const [sx, sy] = pts[0];
      await win1.mouse.move(cbox.x + cbox.width * sx, cbox.y + cbox.height * sy);
      await win1.mouse.down();
      for (const [px, py] of pts.slice(1)) {
        await win1.mouse.move(cbox.x + cbox.width * px, cbox.y + cbox.height * py, { steps: 3 });
      }
      await win1.mouse.up();
    };
    const circlePts = Array.from({ length: 19 }, (_, i) => {
      const a = (i / 18) * Math.PI * 2;
      return [0.755 + Math.cos(a) * 0.085, 0.56 + Math.sin(a) * 0.145];
    });
    const arcPts = [
      [0.68, 0.45], [0.60, 0.36], [0.50, 0.31], [0.40, 0.32], [0.30, 0.37], [0.22, 0.45],
    ];
    await drawStroke(circlePts);
    await drawStroke(arcPts);
    // Verify Undo works and re-draw.
    eq(await sketchDialog.locator('g.align52-sketch-marks > *').count(), 2, 'two strokes drawn on canvas');
    await sketchDialog.getByRole('button', { name: 'Undo', exact: true }).click();
    eq(await sketchDialog.locator('g.align52-sketch-marks > *').count(), 1, 'Undo removes last stroke');
    await drawStroke(arcPts);
    eq(await sketchDialog.locator('g.align52-sketch-marks > *').count(), 2, 're-drawn arrow present');
    await shot(win1, 'moment-04');

    await sketchDialog.getByRole('button', { name: 'Attach sketch', exact: true }).click();
    await sketchDialog.waitFor({ state: 'detached' });
    await partOverlay(win1, 'activity').locator('.person-part-sketch-thumb svg').waitFor();
    ok(true, 'attached sketch thumbnail renders over Activity chart picture');

    // Verify View sketch re-opens with saved marks and Close without saving keeps it intact.
    await partOverlay(win1, 'activity').getByRole('button', { name: 'View sketch on Activity chart', exact: true }).first().click();
    await sketchDialog.waitFor();
    eq(await sketchDialog.locator('g.align52-sketch-marks > *').count(), 2, 'View sketch restores saved strokes');
    await sketchDialog.getByRole('button', { name: 'Close without saving', exact: true }).click();
    await sketchDialog.waitFor({ state: 'detached' });

    // State 05: Mark Finished tasks, Next deadlines, Blockers Want; Time log Discard; Quiet weeks open.
    const markPartUi = async (slug, buttonLabel) => {
      const b = await partOverlay(win1, slug).boundingBox();
      await win1.mouse.move(b.x + 220, b.y + b.height / 2);
      await partOverlay(win1, slug).getByRole('button', { name: buttonLabel, exact: true }).click();
    };
    await markPartUi('finished', 'Want Finished tasks');
    await markPartUi('deadlines', 'Want Next deadlines');
    await markPartUi('time', 'Discard Time log');
    await markPartUi('blockers', 'Want Blockers');
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '5 wanted 2 discarded 1 open',
    );
    // Move mouse away to capture calm resting State 05.
    await win1.mouse.move(4, 4);
    await partOverlay(win1, 'quiet').locator('.person-part-status[data-meaning="open"]').waitFor();
    eq(
      (await partOverlay(win1, 'quiet').locator('.person-part-status').innerText()).replace(/\s+/g, ' ').trim(),
      '? Open',
      'unmarked Quiet weeks shows ? Open',
    );
    await shot(win1, 'moment-05');

    // State 06: Open Send to agent -> exact composed prompt prefilled + attachment preview + editable.
    await win1.getByRole('button', { name: 'Send to agent', exact: true }).click();
    const compose = win1.locator('dialog.kit-compose[open]');
    await compose.waitFor();
    const promptBox = compose.getByRole('textbox', { name: 'Note to the agent', exact: true });
    const expectedExamplePrompt = [
      'Revise mail/weekly-digest and show me the next draft.',
      'Keep Delivery, Activity chart, Finished tasks, Next deadlines and Blockers.',
      'Delivery: weekly, not daily; only projects I starred',
      'Activity chart: see the attached sketch at .align52/project/pages/answers/mail/weekly-digest/activity.svg.',
      'Discard Team ranking and Time log.',
      'Quiet weeks is open. You decide.',
    ].join('\n');
    eq(await promptBox.inputValue(), expectedExamplePrompt, 'composed prompt matches Weekly digest example exactly');
    await compose.locator('.kit-compose-attachment').filter({ hasText: 'Activity chart' }).filter({ hasText: 'activity.svg' }).waitFor();
    eq(await compose.locator('.kit-compose-attachment-thumb svg').count(), 1, 'Send to agent shows sketch thumbnail');
    await shot(win1, 'moment-06');

    // Verify prompt is editable and Copy as a prompt copies the edited version.
    const edited = expectedExamplePrompt + '\nKeep the tone crisp.';
    await promptBox.fill(edited);
    await compose.getByRole('button', { name: 'Copy as a prompt', exact: true }).click();
    await compose.getByText('Prompt copied.').waitFor();
    eq(
      await win1.evaluate(() => window.__fake?.clipboard ?? window.__copied?.at(-1)),
      edited,
      'Copy as a prompt copies the edited multi-line prompt',
    );
    // Restore original and send to agent (fixture clipboard/give call).
    await promptBox.fill(expectedExamplePrompt);
    // Record pages.give call sent to core when clicking Send.
    const sendBtn = compose.locator('footer button[data-rank="primary"]');
    await sendBtn.click();
    await compose.waitFor({ state: 'detached' });

    // State 07: Answers STAY on the page after sending!
    await win1.evaluate(([pid]) => __ws.setLayout(pid, (l) => __ws.L.openPage(l, 'mail/weekly-digest')), [project]);
    await win1.locator('.tab[data-id="page:mail/weekly-digest"][aria-selected="true"]').waitFor();
    eq(
      (await win1.locator('.kit-head-tally').innerText()).replace(/\s+/g, ' ').trim(),
      '5 wanted 2 discarded 1 open',
      'answers stay after sending',
    );
    await shot(win1, 'moment-07');

    // Nothing of answers appears in `align52 read` (board list OR page read)!
    const readAll = cli('read');
    const readPage = cli('read', 'mail/weekly-digest');
    ok(!readAll.includes('weekly, not daily') && !readAll.includes('activity.svg'), 'align52 read hides answers');
    ok(!readPage.includes('weekly, not daily') && !readPage.includes('activity.svg'), 'align52 read <page> hides answers');

    // Long remark on Delivery: scrolls inside fine-grain Field without leaving row, cuts at whole-word boundary with ellipsis at rest, reopens full text!
    const longRemark =
      'Send only on Monday mornings for starred projects, group completed tasks by area, and drop zero-activity weeks automatically.';
    await partOverlay(win1, 'delivery').locator('.person-remark-read').click();
    await remarkField.waitFor();
    await remarkField.fill(longRemark);
    await assertRemarkEditorClean(win1, 'delivery', { expectMode: 'rail', checkOwnTextClear: true });
    const longInputScrolls = await remarkField.evaluate((el) => el.scrollWidth > el.clientWidth);
    ok(longInputScrolls, 'long remark scrolls horizontally inside the typing field');
    await win1.getByRole('button', { name: 'Save remark', exact: true }).click();
    await remarkField.waitFor({ state: 'detached' });
    await win1.mouse.move(4, 4);
    await win1.waitForFunction((full) => {
      const q = document.querySelector('.person-part[data-piece-overlay="delivery"] .person-remark-quote');
      return q?.getAttribute('data-full-remark') === full && (q.textContent ?? '').endsWith('…”');
    }, longRemark);
    const truncatedText = (await partOverlay(win1, 'delivery').locator('.person-remark-quote').textContent()) ?? '';
    const innerCut = truncatedText.slice(1, -2); // strip leading “ and trailing …”
    ok(truncatedText.startsWith('“') && truncatedText.endsWith('…”'), 'long remark at rest is quoted with an ellipsis');
    ok(
      longRemark.startsWith(innerCut) && /[\s,;:—–-]/.test(longRemark[innerCut.length] ?? ''),
      `long remark cuts cleanly at a whole-word boundary (got ${truncatedText})`,
    );
    await shot(win1, 'moment-long-remark');
    // Reopening the truncated remark shows the entire string in full inside the editor.
    await partOverlay(win1, 'delivery').locator('.person-remark-read').click();
    await remarkField.waitFor();
    eq(await remarkField.inputValue(), longRemark, 'reopening truncated remark reveals the full text');
    await win1.keyboard.press('Escape');
    await remarkField.waitFor({ state: 'detached' });

    // State 08: Agent shows the next version -> answers and sketch files are GONE!
    const v2Out = cli(
      'show',
      'weekly-digest-v2.html',
      '--in', 'mail',
      '--as', 'weekly-digest',
    );
    ok(v2Out.includes('Renewed mail/weekly-digest as a draft.'), 'CLI renewed mail/weekly-digest');
    await win1.frameLocator('.person-still iframe').getByText('Every Monday for starred projects only').waitFor();
    eq(await win1.locator('.kit-head-tally').count(), 0, 'new version without --answer has no tally');
    eq(await win1.locator('.person-part-sketch-thumb').count(), 0, 'new version clears sketch thumbnails');
    eq(await win1.locator('.person-remark-read').count(), 0, 'new version clears remarks');
    ok(!fs.existsSync(path.join(folder, '.align52/project/pages/answers/mail/weekly-digest/activity.svg')), 'sketch file deleted on disk');
    ok(!fs.existsSync(path.join(folder, '.align52/project/pages/answers.json')), 'answers.json removed when empty');
    await shot(win1, 'moment-08');

    // Verify Send to agent on blank page opens empty as today.
    await win1.getByRole('button', { name: 'Send to agent', exact: true }).click();
    await compose.waitFor();
    eq(await promptBox.inputValue(), '', 'empty state opens blank Send to agent dialog');
    eq(await compose.locator('.kit-compose-attachments').count(), 0, 'empty state shows no attachments');
    await compose.getByRole('button', { name: /^Close\b/ }).click();
    await compose.waitFor({ state: 'detached' });

    // ── B. Custom marks, pick-one, controls only on declared parts, edge-case prompts ──────────
    cli(
      'show',
      'product-options.html',
      '--in', 'site',
      '--as', 'product-options',
      '--answer', 'hero,cards,table',
      '--marks', 'Want:keep,Later:neutral,Discard:drop',
      '--pick-one', 'cards,table',
    );
    await win1.evaluate(([pid]) => __ws.setLayout(pid, (l) => __ws.L.openPage(l, 'site/product-options')), [project]);
    await win1.locator('.tab[data-id="page:site/product-options"][aria-selected="true"]').waitFor();
    await partOverlay(win1, 'hero').waitFor();

    // Only declared parts get overlays (4 parts, NOT the undeclared .intro section).
    eq(await win1.locator('.person-part').count(), 4, 'controls appear only on declared parts');

    // Non-answerable declared part `footer` has Add remark & Draw, and NO mark keys.
    const footerBox = await partOverlay(win1, 'footer').boundingBox();
    await win1.mouse.move(footerBox.x + 120, footerBox.y + footerBox.height / 2);
    await partOverlay(win1, 'footer').getByRole('button', { name: 'Add remark on Footer', exact: true }).waitFor();
    await partOverlay(win1, 'footer').getByRole('button', { name: 'Draw on Footer', exact: true }).waitFor();
    eq(await partOverlay(win1, 'footer').getByRole('button', { name: /Want|Later|Discard/ }).count(), 0, 'non-answerable part offers no marks');

    // Edge case: ONLY a drawing on footer (nothing marked).
    await partOverlay(win1, 'footer').getByRole('button', { name: 'Draw on Footer', exact: true }).click();
    const footerDialog = win1.getByRole('dialog', { name: 'Draw on Footer', exact: true });
    await footerDialog.waitFor();
    const fc = await footerDialog.getByLabel('Drawing canvas').boundingBox();
    await win1.mouse.move(fc.x + fc.width * 0.25, fc.y + fc.height * 0.5);
    await win1.mouse.down();
    await win1.mouse.move(fc.x + fc.width * 0.75, fc.y + fc.height * 0.5, { steps: 3 });
    await win1.mouse.up();
    await footerDialog.getByRole('button', { name: 'Attach sketch', exact: true }).click();
    await footerDialog.waitFor({ state: 'detached' });

    await win1.getByRole('button', { name: 'Send to agent', exact: true }).click();
    await compose.waitFor();
    eq(
      await promptBox.inputValue(),
      [
        'Revise site/product-options and show me the next draft.',
        'Cards (3-up) and "Comparison, full" are open. You choose one.',
        '"Hero: bold, wide" is open. You decide.',
        'Footer: see the attached sketch at .align52/project/pages/answers/site/product-options/footer.svg.',
      ].join('\n'),
      'only-a-drawing edge case prompt matches exact wording with quoted punctuation',
    );
    await compose.getByRole('button', { name: /^Close\b/ }).click();
    await compose.waitFor({ state: 'detached' });

    // Pick-one mutual exclusion + custom neutral mark ("Later") + whole-page remark & drawing.
    await markPartUi('cards', 'Want Cards (3-up)');
    await win1.locator('.person-part[data-piece-overlay="cards"][data-meaning="keep"]').waitFor();
    await markPartUi('table', 'Want Comparison, full');
    await win1.locator('.person-part[data-piece-overlay="table"][data-meaning="keep"]').waitFor();
    eq(
      await win1.locator('.person-part[data-piece-overlay="cards"][data-meaning="keep"]').count(),
      0,
      'pick-one clears sibling mark when another option is chosen',
    );
    await markPartUi('hero', 'Later Hero: bold, wide');
    await win1.locator('.person-part[data-piece-overlay="hero"][data-meaning="neutral"]').waitFor();
    eq(
      (await win1.locator('.kit-head-tally').innerText()).replace(/\s+/g, ' ').trim(),
      '1 wanted 1 later',
      'custom marks tally reflects keep and neutral with settled pick-one',
    );

    // Whole-page remark and whole-page drawing from the page head.
    await win1.locator('.kit-pane-actions').getByRole('button', { name: 'Add remark', exact: true }).click();
    const wholeField = win1.getByRole('textbox', { name: 'Remark on whole page', exact: true });
    await wholeField.waitFor();
    await wholeField.fill('Tighten the spacing overall.');
    await win1.locator('.page-whole-answer').getByRole('button', { name: 'Save remark', exact: true }).click();
    await win1.locator('.page-whole-answer .person-remark-quote').filter({ hasText: 'Tighten the spacing overall.' }).waitFor();

    await win1.locator('.kit-pane-actions').getByRole('button', { name: 'Draw', exact: true }).click();
    const wholeDialog = win1.getByRole('dialog', { name: 'Draw on Product page options', exact: true });
    await wholeDialog.waitFor();
    const wc = await wholeDialog.getByLabel('Drawing canvas').boundingBox();
    await win1.mouse.move(wc.x + wc.width * 0.2, wc.y + wc.height * 0.3);
    await win1.mouse.down();
    await win1.mouse.move(wc.x + wc.width * 0.6, wc.y + wc.height * 0.6, { steps: 3 });
    await win1.mouse.up();
    await wholeDialog.getByRole('button', { name: 'Attach sketch', exact: true }).click();
    await wholeDialog.waitFor({ state: 'detached' });
    await win1.locator('.page-whole-sketch-thumb svg').waitFor();

    await win1.getByRole('button', { name: 'Send to agent', exact: true }).click();
    await compose.waitFor();
    eq(
      await promptBox.inputValue(),
      [
        'Revise site/product-options and show me the next draft.',
        'Choose "Comparison, full" instead of Cards (3-up).',
        'Later: "Hero: bold, wide".',
        'Footer: see the attached sketch at .align52/project/pages/answers/site/product-options/footer.svg.',
        'Whole page: Tighten the spacing overall. See the attached sketch at .align52/project/pages/answers/site/product-options/product-options.svg.',
      ].join('\n'),
      'full custom marks + pick-one + whole-page remark/sketch prompt matches exact text',
    );
    eq(await compose.locator('.kit-compose-attachment').count(), 2, 'Send to agent lists both part and whole-page sketches');
    await compose.getByRole('button', { name: /^Close\b/ }).click();
    await compose.waitFor({ state: 'detached' });

    // Edge case: everything discarded (and remove sketches + whole-page remark).
    await win1.locator('.kit-pane-actions').getByRole('button', { name: 'View sketch', exact: true }).click();
    await wholeDialog.waitFor();
    await wholeDialog.getByRole('button', { name: 'Remove sketch', exact: true }).click();
    await wholeDialog.waitFor({ state: 'detached' });

    await partOverlay(win1, 'footer').getByRole('button', { name: 'View sketch on Footer', exact: true }).first().click();
    await footerDialog.waitFor();
    await footerDialog.getByRole('button', { name: 'Remove sketch', exact: true }).click();
    await footerDialog.waitFor({ state: 'detached' });

    await win1.locator('.kit-pane-actions').getByRole('button', { name: 'Edit remark', exact: true }).click();
    await wholeField.fill('');
    await win1.locator('.page-whole-answer').getByRole('button', { name: 'Save remark', exact: true }).click();
    await win1.locator('.page-whole-answer').waitFor({ state: 'detached' });

    // Clear hero and table, then discard all three answerable parts.
    await partOverlay(win1, 'hero').locator('.person-part-status-key').click();
    await partOverlay(win1, 'table').locator('.person-part-status-key').click();
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '3 open',
    );
    await markPartUi('hero', 'Discard Hero: bold, wide');
    await markPartUi('cards', 'Discard Cards (3-up)');
    await markPartUi('table', 'Discard Comparison, full');
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '3 discarded',
    );
    await win1.getByRole('button', { name: 'Send to agent', exact: true }).click();
    await compose.waitFor();
    eq(
      await promptBox.inputValue(),
      [
        'Revise site/product-options and show me the next draft.',
        'Discard "Hero: bold, wide", Cards (3-up) and "Comparison, full".',
      ].join('\n'),
      'everything-discarded edge case prompt matches exact wording',
    );
    await compose.getByRole('button', { name: /^Close\b/ }).click();
    await compose.waitFor({ state: 'detached' });

    // ── B2. Opening an answerable page from List view (click row) and from Search (Enter) ────
    await win1.getByRole('tab', { name: 'Project', exact: true }).first().click();
    await win1.getByRole('button', { name: 'List', exact: true }).click();
    await win1.locator('.pb-list').waitFor();
    // Expand `site` group if folded in List view, then click the row for site/product-options.
    const siteRow = win1.locator('[data-list-key="site/product-options"]');
    if (!(await siteRow.isVisible())) {
      await win1.locator('[data-list-area="site"] > .pb-list-area').click();
      await siteRow.waitFor({ state: 'visible' });
    }
    await siteRow.click();
    await win1.locator('.tab[data-id="page:site/product-options"][aria-selected="true"]').waitFor();
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '3 discarded',
    );
    await partOverlay(win1, 'footer').waitFor();
    ok(true, 'clicking a List row opens the answerable page with live tally and answering controls');

    // Open via List search ("/" -> query -> Enter focuses row -> Enter opens page).
    await win1.getByRole('tab', { name: 'Project', exact: true }).first().click();
    await win1.locator('.pb-list').waitFor();
    await win1.locator('.pb-list-row').first().focus();
    await win1.keyboard.press('/');
    await win1.locator('.pb-find-list input').waitFor();
    await win1.locator('.pb-find-list input').fill('product-options');
    await win1.locator('.pb-list-row[data-list-key="site/product-options"][data-selected]').waitFor();
    await win1.keyboard.press('Enter');
    await win1.locator('.pb-list-row[data-list-key="site/product-options"]:focus').waitFor();
    await win1.keyboard.press('Enter');
    await win1.locator('.tab[data-id="page:site/product-options"][aria-selected="true"]').waitFor();
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '3 discarded',
    );
    ok(true, 'List search Enter opens the answerable page with answering controls');

    // Open via Board search ("/" -> query -> Enter jumps to card -> Enter opens page).
    await win1.getByRole('tab', { name: 'Project', exact: true }).first().click();
    await win1.getByRole('button', { name: 'Board', exact: true }).click();
    await win1.locator('.pb-port').waitFor();
    await win1.locator('.pb-find-key').click();
    await win1.locator('.pb-find input').waitFor();
    await win1.locator('.pb-find input').fill('product-options');
    await win1.locator('.pb-find-hit[data-hit-address="site/product-options"][data-chosen]').waitFor();
    await win1.keyboard.press('Enter');
    await win1.locator('.pb-find').waitFor({ state: 'detached' });
    await win1.locator('[data-board-key="site/product-options"] > .kit-tile[data-selected]').waitFor();
    await win1.keyboard.press('Enter');
    await win1.locator('.tab[data-id="page:site/product-options"][aria-selected="true"]').waitFor();
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '3 discarded',
    );
    ok(true, 'Board search Enter opens the answerable page with answering controls');

    // ── C. Plain page without --answer: tall bottom editor, tiny row snap, trailing-colon name ─
    cli('show', 'product-page.html', '--in', 'site', '--as', 'product-page');
    await win1.evaluate(([pid]) => __ws.setLayout(pid, (l) => __ws.L.openPage(l, 'site/product-page')), [project]);
    await win1.locator('.tab[data-id="page:site/product-page"][aria-selected="true"]').waitFor();
    await partOverlay(win1, 'banner').waitFor();
    eq(await win1.locator('.kit-head-tally').count(), 0, 'plain page shows no tally');
    eq(await win1.locator('.kit-pane-actions').getByRole('button', { name: 'Add remark', exact: true }).count(), 1, 'plain page head has Add remark');
    eq(await win1.locator('.kit-pane-actions').getByRole('button', { name: 'Draw', exact: true }).count(), 1, 'plain page head has Draw');

    // Tall part (>= 96px): remark editor opens on the line of the key that was pressed, in the part's corner.
    const bannerBox = await partOverlay(win1, 'banner').boundingBox();
    await win1.mouse.move(bannerBox.x + 120, bannerBox.y + bannerBox.height / 2);
    const bannerKey = partOverlay(win1, 'banner').getByRole('button', { name: 'Add remark on Hero banner', exact: true });
    const bannerKeyBox = await bannerKey.boundingBox();
    await bannerKey.click();
    const bannerField = win1.getByRole('textbox', { name: 'Remark on Hero banner', exact: true });
    await bannerField.waitFor();
    const bannerEditor = await assertRemarkEditorClean(win1, 'banner', { expectMode: 'corner', checkOwnTextClear: true });
    ok(
      Math.abs(bannerEditor.editorCenterY - (bannerKeyBox.y + bannerKeyBox.height / 2)) <= 1,
      'remark editor on a tall part stands on the line of the key that opened it',
    );
    await win1.keyboard.press('Escape');
    await bannerField.waitFor({ state: 'detached' });

    // Tiny part (< 40px): remark editor snaps cleanly to whole sibling row boundaries, never slicing text.
    const tinyABox = await partOverlay(win1, 'tiny-a').boundingBox();
    await win1.mouse.move(tinyABox.x + 120, tinyABox.y + tinyABox.height / 2);
    await partOverlay(win1, 'tiny-a').getByRole('button', { name: 'Add remark on Line A', exact: true }).click();
    const tinyField = win1.getByRole('textbox', { name: 'Remark on Line A', exact: true });
    await tinyField.waitFor();
    await assertRemarkEditorClean(win1, 'tiny-a', { expectMode: 'snap' });
    await win1.keyboard.press('Escape');
    await tinyField.waitFor({ state: 'detached' });

    // Part whose name ends in a colon ("Notes:") is quoted before the prompt's colon separator.
    const notesBox = await partOverlay(win1, 'notes').boundingBox();
    await win1.mouse.move(notesBox.x + 120, notesBox.y + notesBox.height / 2);
    await partOverlay(win1, 'notes').getByRole('button', { name: 'Add remark on Notes:', exact: true }).click();
    const notesField = win1.getByRole('textbox', { name: 'Remark on Notes:', exact: true });
    await notesField.waitFor();
    await notesField.fill('keep this short');
    await win1.getByRole('button', { name: 'Save remark', exact: true }).click();
    await notesField.waitFor({ state: 'detached' });
    // The editor closes on submit. As for Delivery above, confirm the
    // service returned the saved remark before checking its punctuation.
    await partOverlay(win1, 'notes').locator('.person-remark-quote').filter({ hasText: 'keep this short' }).waitFor();
    await win1.getByRole('button', { name: 'Send to agent', exact: true }).click();
    await compose.waitFor();
    eq(
      await promptBox.inputValue(),
      [
        'Revise site/product-page and show me the next draft.',
        '"Notes:": keep this short',
      ].join('\n'),
      'part name ending in colon is quoted before colon separator in composed prompt',
    );
    await compose.getByRole('button', { name: /^Close\b/ }).click();
    await compose.waitFor({ state: 'detached' });

    // ── D. Shared live by two windows, kept across reload, kept across core restart ────────────
    await win1.evaluate(([pid]) => __ws.setLayout(pid, (l) => __ws.L.openPage(l, 'site/product-options')), [project]);
    await win1.locator('.tab[data-id="page:site/product-options"][aria-selected="true"]').waitFor();
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '3 discarded',
    );

    const win2 = await openWindow('site/product-options');
    await win2.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '3 discarded',
    );
    ok(true, 'second window sees existing answer state');

    // Change mark in Window 1 -> Window 2 updates live without reload.
    await partOverlay(win1, 'hero').locator('.person-part-status-key').click();
    await markPartUi('hero', 'Want Hero: bold, wide');
    await win2.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '1 wanted 2 discarded',
    );
    ok(true, 'second window receives live answer update');

    // Reload Window 1 -> state persists.
    await win1.reload();
    await win1.waitForFunction(() => !!window.__ws);
    await win1.locator('.tabs .tab').first().waitFor();
    await win1.getByRole('tab', { name: 'Project', exact: true }).first().click();
    await win1.locator('.pb-port').waitFor();
    await win1.evaluate(([pid]) => __ws.setLayout(pid, (l) => __ws.L.openPage(l, 'site/product-options')), [project]);
    await win1.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '1 wanted 2 discarded',
    );
    ok(true, 'answer state persists across window reload');

    // Restart the core process on the same data directory -> state persists!
    const deviceKey = core.hello.auth.key;
    await win1.close();
    await win2.close();
    openPages.length = 0;
    await core.close();
    core = await pageService(temp, undefined, process.env, undefined, false, deviceKey);
    await core.rpc('project.add', { id: project, folder });

    const win3 = await openWindow('site/product-options');
    await win3.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '1 wanted 2 discarded',
    );
    ok(true, 'answer state persists across core restart');

    // ── E. Keyboard-only route & Effects: Still mode ───────────────────────────────────────────
    // Move pointer out of the way so hover does not trigger controls.
    await win3.mouse.move(0, 0);
    // Clear hero via keyboard: focus its status key and press Enter.
    const heroStatus = partOverlay(win3, 'hero').locator('.person-part-status-key');
    await heroStatus.focus();
    await win3.keyboard.press('Enter');
    await win3.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '2 discarded 1 open',
    );
    const tabKey = engine.name() === 'webkit' ? 'Alt+Tab' : 'Tab';
    // Focus part via keyboard focus button, Tab to Want (visible focus ring), press Enter.
    await partOverlay(win3, 'hero').locator('.person-part-focus').focus();
    await partOverlay(win3, 'hero').getByRole('button', { name: 'Want Hero: bold, wide', exact: true }).waitFor();
    await win3.keyboard.press(tabKey);
    const focused = await win3.evaluate(() => {
      const el = document.activeElement;
      if (!(el instanceof HTMLElement)) return null;
      const cs = getComputedStyle(el);
      return {
        label: el.getAttribute('aria-label'),
        outlineStyle: cs.outlineStyle,
        outlineWidth: cs.outlineWidth,
      };
    });
    eq(focused?.label, 'Want Hero: bold, wide', 'Tab moves focus onto Want control');
    ok(
      focused && focused.outlineStyle !== 'none' && parseFloat(focused.outlineWidth) > 0,
      `keyboard focus is visible on control (got ${JSON.stringify(focused)})`,
    );
    await win3.keyboard.press('Enter');
    await win3.waitForFunction(() =>
      document.querySelector('.kit-head-tally')?.innerText.replace(/\s+/g, ' ').trim() === '1 wanted 2 discarded',
    );
    // Tab to Add remark via keyboard, press Enter, type remark, press Enter to save!
    await partOverlay(win3, 'hero').locator('.person-part-focus').focus();
    await partOverlay(win3, 'hero').getByRole('button', { name: 'Add remark on Hero: bold, wide', exact: true }).waitFor();
    await win3.keyboard.press(tabKey);
    await win3.keyboard.press('Enter');
    const heroRemark = win3.getByRole('textbox', { name: 'Remark on Hero: bold, wide', exact: true });
    await heroRemark.waitFor();
    await win3.keyboard.type('Keep headline short');
    await win3.keyboard.press('Enter');
    await partOverlay(win3, 'hero').locator('.person-remark-quote').filter({ hasText: 'Keep headline short' }).waitFor();
    ok(true, 'full keyboard route (focus, mark, remark, save) works without pointer');

    // Still mode: verify zero transition durations and zero active animations on answering controls.
    await win3.evaluate(() => {
      document.documentElement.dataset.effects = 'still';
    });
    const stillMetrics = await win3.evaluate(() => {
      const actions = [...document.querySelectorAll('.person-part-actions')];
      return {
        durations: actions.map((el) => getComputedStyle(el).transitionDuration),
        runningAnimations: actions.flatMap((el) => el.getAnimations()).length,
      };
    });
    ok(
      stillMetrics.durations.every((d) => d === '0s'),
      `Still mode disables answering transitions (got ${JSON.stringify(stillMetrics.durations)})`,
    );
    eq(stillMetrics.runningAnimations, 0, 'Still mode has zero running animations on answering controls');

    // ── F. Keys on tall parts: the top right corner of what can be seen of the part ─────────────
    fs.writeFileSync(path.join(folder, 'tall-parts.html'), TALL_PARTS_HTML);
    cli('show', 'tall-parts.html', '--in', 'site', '--as', 'tall-parts', '--answer', 'left,right,outer,inner,list,first,second');
    const tall = await openWindow('site/tall-parts');
    await partOverlay(tall, 'long').waitFor();

    // Every box below is read in one go once each overlay lies on its part of the page again: no time enters.
    const settled = () => tall.waitForFunction(() => {
      const frame = document.querySelector('.page-tab-view .person-still iframe');
      const origin = frame.getBoundingClientRect();
      return [...document.querySelectorAll('.page-tab-view .person-part')].every((part) => {
        const over = part.getBoundingClientRect();
        const own = frame.contentDocument.querySelector(`[data-piece="${part.dataset.pieceOverlay}"]`).getBoundingClientRect();
        return Math.abs(over.top - origin.top - own.top) < 0.5 && Math.abs(over.left - origin.left - own.left) < 0.5
          && Math.abs(over.width - own.width) < 0.5 && Math.abs(over.height - own.height) < 0.5;
      });
    });
    // The pointer rests in the page's margin, over no part, as when a person scrolls there.
    const scrollTo = async (slug, offset) => {
      const still = await tall.locator('.page-tab-view .person-still').boundingBox();
      await tall.mouse.move(still.x + 6, still.y + still.height / 2);
      await tall.evaluate(([slug, offset]) => {
        const doc = document.querySelector('.page-tab-view .person-still iframe').contentDocument;
        const el = doc.querySelector(`[data-piece="${slug}"]`);
        doc.scrollingElement.scrollTop += el.getBoundingClientRect().top + offset;
      }, [slug, offset]);
      await settled();
    };
    const look = (slug) => tall.evaluate((slug) => {
      const plain = (r) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
      const still = document.querySelector('.page-tab-view .person-still');
      const frame = still.querySelector('iframe');
      const root = frame.contentDocument.documentElement;
      const f = frame.getBoundingClientRect();
      const field = { left: f.left, top: f.top, right: f.left + root.clientWidth, bottom: f.top + root.clientHeight };
      const parts = [...still.querySelectorAll('.person-part')].map((el) => ({
        slug: el.dataset.pieceOverlay,
        box: plain(el.getBoundingClientRect()),
        shown: getComputedStyle(el.querySelector('.person-part-rail')).opacity !== '0',
        controls: [...el.querySelectorAll('.person-part-rail :is(.kit-key, .person-part-status, .person-remark-read, .person-remark-editor)')]
          .filter((c) => !c.parentElement.closest('.person-remark-editor'))
          .map((c) => ({ name: c.textContent.trim(), box: plain(c.getBoundingClientRect()), ground: getComputedStyle(c).backgroundColor })),
      }));
      const mine = parts.find((p) => p.slug === slug);
      const all = mine.controls.map((c) => c.box);
      const keys = all.length ? {
        left: Math.min(...all.map((b) => b.left)), top: Math.min(...all.map((b) => b.top)),
        right: Math.max(...all.map((b) => b.right)), bottom: Math.max(...all.map((b) => b.bottom)),
      } : null;
      const own = frame.contentDocument.querySelector(`[data-piece="${slug}"]`).getBoundingClientRect();
      const covers = [];
      const standing = parts.filter((p) => p.shown).flatMap((p) => p.controls.map((c) => ({ ...c, slug: p.slug })));
      standing.forEach((a, i) => standing.slice(i + 1).forEach((b) => {
        if (Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left) > 0.5
          && Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top) > 0.5) covers.push([a.slug, a.name, b.slug, b.name]);
      }));
      return { field, part: mine.box, shown: mine.shown, controls: mine.controls, keys, covers, page: { ...plain(own), scroll: root.scrollTop }, host: still.scrollTop };
    }, slug);
    const near = (a, b, msg) => ok(Math.abs(a - b) <= 0.5, `${msg} (got ${a}, wanted ${b})`);
    const opaque = (seen, what) => {
      ok(seen.controls.length > 0, `${what} has controls`);
      for (const c of seen.controls) {
        const alpha = /^(?:rgba|color)\(.*[,/]\s*([\d.]+)\)$/.exec(c.ground);
        ok(!/^rgba\(|\//.test(c.ground) || Number(alpha?.[1]) === 1, `${what}: "${c.name}" has a solid ground (got ${c.ground})`);
      }
    };
    const inCorner = (seen, what, top = Math.max(seen.part.top, seen.field.top) + 8) => {
      near(seen.keys.right, Math.min(seen.part.right, seen.field.right) - 8, `${what}: keys end at the right inset`);
      near(seen.keys.top, top, `${what}: keys stand at the top inset`);
    };
    const pointAt = async (slug, x = 0.4, y = 0.5) => {
      const seen = await look(slug);
      const top = Math.max(seen.part.top, seen.field.top), bottom = Math.min(seen.part.bottom, seen.field.bottom);
      await tall.mouse.move(seen.part.left + seen.part.width * x, top + (bottom - top) * y);
      await tall.locator(`.person-part[data-piece-overlay="${slug}"][data-pointed]`).waitFor();
    };

    // One large drawing: the corner, solid grounds, a page that stays put and a way to the key that keeps the part.
    const resting = await look('dunes');
    eq(resting.controls.length, 0, 'a resting drawing carries nothing');
    await pointAt('dunes');
    const drawing = await look('dunes');
    inCorner(drawing, 'drawing');
    opaque(drawing, 'drawing');
    eq(drawing.page, resting.page, 'the page does not move under the keys');
    await tall.evaluate(() => {
      const part = document.querySelector('.person-part[data-piece-overlay="dunes"]');
      window.__lost = [];
      window.__watch = new MutationObserver((records) => { for (const r of records) if (!part.hasAttribute('data-pointed')) __lost.push(r.attributeName); });
      __watch.observe(part, { attributes: true });
    });
    const drawKey = partOverlay(tall, 'dunes').getByRole('button', { name: /^Draw on/ });
    const drawBox = await drawKey.boundingBox();
    await tall.mouse.move(drawBox.x + drawBox.width / 2, drawBox.y + drawBox.height / 2, { steps: 24 });
    await tall.locator('.person-part[data-piece-overlay="dunes"] .kit-key:hover').waitFor();
    eq(await tall.evaluate(() => { __watch.disconnect(); return __lost; }), [], 'the drawing stays pointed at all the way to its key');
    const onKey = await look('dunes');
    eq(onKey.keys, drawing.keys, 'the keys stand still under the pointer');
    opaque(onKey, 'drawing with a key under the pointer');
    await shot(tall, 'tall-drawing');

    // The remark opens on the line of its key, rests there and stays there after a scroll.
    const addKey = partOverlay(tall, 'dunes').getByRole('button', { name: /^Add remark on/ });
    const addBox = await addKey.boundingBox();
    await addKey.click();
    const dunesField = partOverlay(tall, 'dunes').getByRole('textbox');
    await dunesField.waitFor();
    const writing = await look('dunes');
    near((writing.keys.top + writing.keys.bottom) / 2, addBox.y + addBox.height / 2, 'the remark opens on the line of its key');
    near(writing.keys.right, drawing.keys.right, 'the remark opens at the inset of its key');
    opaque(writing, 'open remark');
    await dunesField.fill('steeper on the sea side');
    await tall.keyboard.press('Enter');
    await partOverlay(tall, 'dunes').locator('.person-remark-quote').filter({ hasText: 'steeper on the sea side' }).waitFor();
    await tall.mouse.move(2, 2);
    await tall.locator('.person-part[data-pointed]').waitFor({ state: 'detached' });
    const written = await look('dunes');
    inCorner(written, 'saved remark');
    opaque(written, 'saved remark');

    // A flat row keeps its keys in its middle.
    await scrollTo('flat', -200);
    await pointAt('flat');
    const flat = await look('flat');
    near((flat.keys.top + flat.keys.bottom) / 2, (flat.part.top + flat.part.bottom) / 2, 'flat row: keys stand in the middle');
    near(flat.keys.right, flat.part.right - 8, 'flat row: keys end at the right inset');
    opaque(flat, 'flat row on a light page');

    // Side by side: the mark of one part and the keys of the other each stay in their own part.
    await scrollTo('left', -100);
    await pointAt('left');
    inCorner(await look('left'), 'left of two');
    await partOverlay(tall, 'left').getByRole('button', { name: /^Want/ }).click();
    await tall.locator('.person-part[data-piece-overlay="left"][data-meaning="keep"]').waitFor();
    await pointAt('right');
    const right = await look('right');
    inCorner(right, 'right of two');
    ok(right.keys.left >= right.part.left, 'right of two: keys stay in their part');
    eq(right.covers, [], 'parts side by side: no control covers another');
    const left = await look('left');
    inCorner(left, 'mark at rest');
    opaque(left, 'mark at rest');

    // Inside one another: marks at rest, keys of the inner and keys of the outer part.
    await scrollTo('outer', -100);
    await tall.mouse.move(2, 2);
    await tall.locator('.person-part[data-pointed]').waitFor({ state: 'detached' });
    const outerRest = await look('outer');
    inCorner(outerRest, 'outer part at rest');
    eq(outerRest.covers, [], 'nested parts at rest: no control covers another');
    const innerRest = await look('inner');
    ok(innerRest.shown && outerRest.shown, 'both nested marks can be read');
    await pointAt('inner');
    const inner = await look('inner');
    eq(inner.covers, [], 'inner part pointed at: no control covers another');
    near(inner.keys.top, innerRest.keys.top, 'the inner mark stands still when its keys appear');
    eq((await look('outer')).keys, outerRest.keys, 'the outer mark stands still beside the keys of the inner part');
    await pointAt('list', 0.4, 0.99);
    eq((await look('list')).covers, [], 'part around flat rows pointed at: no control covers another');
    await pointAt('first');
    const first = await look('first');
    near((first.keys.top + first.keys.bottom) / 2, (first.part.top + first.part.bottom) / 2, 'flat row inside a part keeps its middle');
    eq(first.covers, [], 'flat row inside a part pointed at: no control covers another');

    // Longer than the window: the top of the visible piece, the same with the keyboard, and out with the part's end.
    await scrollTo('long', 700);
    await pointAt('long');
    const long = await look('long');
    ok(long.part.top < long.field.top - 600, 'the top of the long part is out of view');
    inCorner(long, 'long part scrolled', long.field.top + 8);
    await tall.mouse.wheel(0, 400);
    await tall.waitForFunction((from) => document.querySelector('.page-tab-view .person-still iframe').contentDocument.scrollingElement.scrollTop > from + 100, long.page.scroll);
    await settled();
    const further = await look('long');
    eq(further.keys, long.keys, 'the keys stay where they are while the part scrolls under the pointer');
    // The wheel beside a part scrolls the page itself. Every overlay follows it there too.
    const margin = await tall.locator('.page-tab-view .person-still').boundingBox();
    await tall.mouse.move(margin.x + 6, margin.y + margin.height / 2);
    await tall.mouse.wheel(0, -300);
    await tall.waitForFunction((from) => document.querySelector('.page-tab-view .person-still iframe').contentDocument.scrollingElement.scrollTop < from - 100, further.page.scroll);
    await settled();
    ok(true, 'the parts follow a page scrolled beside them');
    await shot(tall, 'tall-scrolled');
    for (const seen of [36, 30]) {
      await scrollTo('long', 2400 - seen);
      const end = await look('long');
      if (end.part.bottom - end.field.top > seen + 1) break; // The page ends before.
      ok(end.keys.top >= end.field.top - 0.5 && end.keys.bottom <= end.part.bottom + 0.5, `last ${seen} px: keys stay whole inside the part and the page`);
    }
    await tall.mouse.move(2, 2);
    await scrollTo('dunes', -24);
    await partOverlay(tall, 'long').locator('.person-part-focus').focus();
    await tall.locator('.person-part[data-piece-overlay="long"][data-pointed]').waitFor();
    await settled();
    const focusedLong = await look('long');
    eq(focusedLong.host, 0, 'focus below the window scrolls the page, not the frame around it');
    eq(focusedLong.field, long.field, 'the page keeps its place under its head');
    inCorner(focusedLong, 'long part focused with the keyboard');

    // A narrow window: the keys wrap inside their part and stay whole.
    await tall.setViewportSize({ width: 560, height: 800 });
    await settled();
    for (const slug of ['dunes', 'left', 'right', 'inner', 'long']) {
      await scrollTo(slug, -60);
      await pointAt(slug, 0.3, 0.7);
      const seen = await look(slug);
      ok(
        seen.keys.left >= seen.field.left && seen.keys.right <= seen.field.right && seen.keys.top >= seen.field.top,
        `narrow window: keys of ${slug} stay whole inside the page (got ${JSON.stringify(seen.keys)} in ${JSON.stringify(seen.field)})`,
      );
      near(seen.keys.right, Math.min(seen.part.right, seen.field.right) - 8, `narrow window: ${slug} keeps the right inset`);
      eq(seen.covers, [], `narrow window: no control on ${slug} covers another`);
    }
    await shot(tall, 'tall-narrow');
    for (const slug of ['left', 'right', 'inner']) {
      await scrollTo(slug, -60);
      await pointAt(slug, 0.3, 0.7);
      await partOverlay(tall, slug).getByRole('button', { name: /^Add remark on/ }).click();
      await partOverlay(tall, slug).getByRole('textbox').waitFor();
      const open = await look(slug);
      // A typing field keeps 200 px. A narrower part lends it the room beside it, inside the page.
      const room = open.part.width - 16 >= 200 ? open.part : open.field;
      ok(
        open.keys.left >= room.left && open.keys.right <= room.right && open.keys.top >= open.part.top && open.keys.bottom <= open.part.bottom,
        `narrow window: the open remark on ${slug} stays whole (got ${JSON.stringify(open.keys)} in ${JSON.stringify(room)})`,
      );
      eq(open.covers, [], `narrow window: the open remark on ${slug} covers no other control`);
      await tall.keyboard.press('Escape');
      await partOverlay(tall, slug).getByRole('textbox').waitFor({ state: 'detached' });
    }
    // A part narrower than one key, at the page's very edge.
    await tall.evaluate(() => {
      const left = document.querySelector('.page-tab-view .person-still iframe').contentDocument.querySelector('[data-piece="left"]');
      left.style.cssText = 'width: 60px; margin-left: -24px';
    });
    await settled();
    await scrollTo('left', -60);
    await pointAt('left', 0.5, 0.7);
    const slim = await look('left');
    ok(slim.part.width < 61 && slim.controls.length > 2, 'the slim part carries its mark and its keys');
    ok(
      slim.controls.every((c) => c.box.left >= slim.field.left && c.box.right <= slim.field.right),
      `a part narrower than a key keeps its keys whole inside the page (got ${JSON.stringify(slim.keys)})`,
    );

    // ── G. A page with one part: the head carries the remark and the drawing, once ─────────────
    fs.writeFileSync(path.join(folder, 'dune-profile.html'), ONE_PART_HTML);
    cli('show', 'dune-profile.html', '--in', 'site', '--as', 'one-drawing');
    cli('show', 'dune-profile.html', '--in', 'site', '--as', 'one-question', '--answer', 'dunes');
    const one = await openWindow('site/one-drawing');
    const view = one.locator('.page-tab-view');
    const dunes = partOverlay(one, 'dunes');
    const drawn = () => one.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
    const names = async (root) => (await root.getByRole('button').allInnerTexts()).map((t) => t.trim()).filter(Boolean);
    const overDunes = async () => {
      const b = await dunes.boundingBox();
      const at = { x: b.x + b.width * 0.4, y: b.y + b.height * 0.5 };
      await one.mouse.move(at.x, at.y);
      ok(
        await one.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.person-part[data-piece-overlay="dunes"]'), at),
        'the pointer is over the only part',
      );
      await drawn();
    };
    await dunes.waitFor();
    await overDunes();
    eq(await names(dunes), [], 'the only part offers no keys under the pointer');
    eq(await one.locator('.person-part[data-pointed], .person-part-wash').count(), 0, 'the only part does not answer the pointer');
    for (const name of ['Add remark', 'Draw']) {
      eq(await view.getByRole('button', { name: new RegExp(`^${name}`) }).count(), 1, `"${name}" stands once on a page with one part`);
      eq(await one.locator('.kit-pane-actions').getByRole('button', { name, exact: true }).count(), 1, `"${name}" stands in the head`);
    }
    await shot(one, 'one-part');

    // The keyboard passes the part by: from the last key of the head it reaches no stop on the page.
    eq(await one.locator('.person-part button').count(), 0, 'the only part has no stop for the keyboard');
    await one.locator('.kit-pane-actions').getByRole('button', { name: 'Send to agent', exact: true }).focus();
    await one.keyboard.press(engine.name() === 'webkit' ? 'Alt+Tab' : 'Tab');
    ok(await one.evaluate(() => !document.activeElement?.closest('.person-part')), 'Tab from the head does not stop on the part');

    // The head's remark and drawing are the page's, and the prompt says so.
    await one.locator('.kit-pane-actions').getByRole('button', { name: 'Add remark', exact: true }).click();
    const oneWhole = one.getByRole('textbox', { name: 'Remark on whole page', exact: true });
    await oneWhole.waitFor();
    await oneWhole.fill('Make the slope gentler.');
    await one.keyboard.press('Enter');
    await one.locator('.page-whole-answer .person-remark-quote').filter({ hasText: 'Make the slope gentler.' }).waitFor();
    const drawOn = async (key, name) => {
      await key.click();
      const dialog = one.getByRole('dialog', { name, exact: true });
      await dialog.waitFor();
      const c = await dialog.getByLabel('Drawing canvas').boundingBox();
      await one.mouse.move(c.x + c.width * 0.3, c.y + c.height * 0.4);
      await one.mouse.down();
      await one.mouse.move(c.x + c.width * 0.6, c.y + c.height * 0.6, { steps: 3 });
      await one.mouse.up();
      await dialog.getByRole('button', { name: 'Attach sketch', exact: true }).click();
      await dialog.waitFor({ state: 'detached' });
    };
    await drawOn(one.locator('.kit-pane-actions').getByRole('button', { name: 'Draw', exact: true }), 'Draw on Dune profile');
    await one.locator('.page-whole-sketch-thumb svg').waitFor();
    eq(await dunes.locator('.person-part-sketch-thumb, .person-remark-read').count(), 0, 'the answer for the page stands in the head only');
    const oneCompose = one.locator('dialog.kit-compose[open]');
    const composed = async () => {
      await one.locator('.kit-pane-actions').getByRole('button', { name: 'Send to agent', exact: true }).click();
      await oneCompose.waitFor();
      const text = await oneCompose.getByRole('textbox', { name: 'Note to the agent', exact: true }).inputValue();
      await oneCompose.getByRole('button', { name: /^Close\b/ }).click();
      await oneCompose.waitFor({ state: 'detached' });
      return text;
    };
    eq(
      await composed(),
      [
        'Revise site/one-drawing and show me the next draft.',
        'Whole page: Make the slope gentler. See the attached sketch at .align52/project/pages/answers/site/one-drawing/one-drawing.svg.',
      ].join('\n'),
      'the prompt names the whole page as what the remark and the sketch are about',
    );

    // A remark and a sketch that 4.1.0 saved on the part itself: shown, edited and removed there.
    const onePage = (await core.rpc('pages.list', { project_id: project })).pages.find((p) => p.name === 'one-drawing');
    const onPart = (edit) => core.rpc('pages.answer', { project_id: project, name: 'site/one-drawing', version: onePage.version, edit });
    await onPart({ kind: 'remark', piece: 'dunes', text: 'from 4.1.0' });
    await core.rpc('pages.upload', { project_id: project, name: 'dunes.svg', offset: 0, bytes: [...Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1160 640"><path d="M100 100L600 400" stroke="#b692f6" fill="none"/></svg>')] });
    await onPart({ kind: 'attach_sketch', piece: 'dunes', file: 'dunes.svg' });
    await dunes.locator('.person-remark-quote').filter({ hasText: 'from 4.1.0' }).waitFor();
    await dunes.locator('.person-part-rail').getByRole('button', { name: 'View sketch on Dunes', exact: true }).waitFor();
    await overDunes();
    eq((await names(dunes.locator('.person-part-rail'))).map((t) => t.replace(/\s+/g, ' ')), ['View sketch', 'You “from 4.1.0”'], 'an earlier answer stands alone in the corner');
    await dunes.locator('.person-remark-read').click();
    const dunesRemark = one.getByRole('textbox', { name: 'Remark on Dunes', exact: true });
    await dunesRemark.waitFor();
    await dunesRemark.fill('edited now');
    await one.keyboard.press('Enter');
    await dunes.locator('.person-remark-quote').filter({ hasText: 'edited now' }).waitFor();
    await dunes.locator('.person-remark-read').click();
    await dunesRemark.fill('');
    await one.keyboard.press('Enter');
    await dunes.locator('.person-remark-read').waitFor({ state: 'detached' });
    await dunesRemark.waitFor({ state: 'detached' });
    await dunes.locator('.person-part-rail').getByRole('button', { name: 'View sketch on Dunes', exact: true }).click();
    const dunesDialog = one.getByRole('dialog', { name: 'Draw on Dunes', exact: true });
    await dunesDialog.waitFor();
    await dunesDialog.getByRole('button', { name: 'Remove sketch', exact: true }).click();
    await dunesDialog.waitFor({ state: 'detached' });
    await dunes.locator('.person-part-sketch-thumb').waitFor({ state: 'detached' });
    eq(await one.locator('.person-part button').count(), 0, 'after the last answer is removed the part offers nothing again');

    // Answerable: its marks stay, the remark and the drawing are the head's.
    await one.evaluate(([pid]) => __ws.setLayout(pid, (l) => __ws.L.openPage(l, 'site/one-question')), [project]);
    await one.locator('.tab[data-id="page:site/one-question"][aria-selected="true"]').waitFor();
    await one.locator('.kit-head-tally').waitFor();
    await dunes.waitFor();
    await overDunes();
    await one.locator('.person-part[data-piece-overlay="dunes"][data-pointed]').waitFor();
    eq(await names(dunes), ['Want', 'Discard'], 'an answerable only part offers its marks and nothing the head has');
    await dunes.getByRole('button', { name: 'Want Dunes', exact: true }).click();
    await one.locator('.person-part[data-piece-overlay="dunes"][data-meaning="keep"]').waitFor();
    await overDunes();
    eq(await names(dunes), ['Wanted'], 'a marked only part carries its mark alone');
    eq(await composed(), ['Revise site/one-question and show me the next draft.', 'Keep Dunes.'].join('\n'), 'the mark on the only part reaches the prompt');

    console.log(`PASS ${engine.name()} pages-you-answer (${checks} checks)`);
  } catch (err) {
    for (const p of openPages) {
      if (p.errors?.length) console.error('Page errors:', p.errors);
    }
    throw err;
  } finally {
    for (const p of openPages) await p.close().catch(() => {});
    await browser?.close();
    await server?.close();
    await core?.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
