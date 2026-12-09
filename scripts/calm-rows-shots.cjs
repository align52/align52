// Headless pictures and checks from ui/dist in
// Chromium on the fixture records the other picture scripts use, dark, at 2x, no host: Settings › Agents at rest, with
// rows opened, and with the start command's field focused (its hint in the foot); Models and every other section of
// Settings; the session's head.
// And what holds on them: in Settings no ring (`.ring-o`), no "·" in what a person reads or what a
// screen reader is told; the session head shows the plain agent mark and answer without Markdown marks.
// usage: node scripts/calm-rows-shots.cjs <outdir>   (ui/dist must be built; exit status 1 on a failure)
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { serve, open, workspaceReady, settingsRowsReady } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { projects } = require('./projects-fixtures.cjs');

const out = path.resolve(process.argv[2] || 'calm-rows');
fs.mkdirSync(out, { recursive: true });
const failures = [];
const expect = (ok, what) => (console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`), ok || failures.push(what));

/** The core's first records in, then the section's rows quiet for 300 ms (settings-rows-check.cjs `section`). */
async function section(page, at) {
  await workspaceReady(page);
  await page.evaluate((a) => ((window.__ws.ui.sheet = { kind: 'settings', at: a }), window.__motion.redraw()), at);
  await settingsRowsReady(page);
}
const sheet = (page, name) => page.locator('.sheet').screenshot({ path: path.join(out, `${name}.png`) });
const text = (page, sel) => page.evaluate((s) => document.querySelector(s)?.innerText ?? '', sel);
/** What a person reads, and what a screen reader is told, in the parts matching `sel`: no "·", no ring. */
const plain = (page, sel) => page.evaluate((s) => {
  const roots = [...document.querySelectorAll(s)];
  const said = roots.flatMap((r) => [r, ...r.querySelectorAll('[aria-label], [title], [placeholder]')]).map((e) => [e.getAttribute('aria-label'), e.getAttribute('title'), e.getAttribute('placeholder')].join(' '));
  return { dots: `${roots.map((r) => r.innerText).join(' ')} ${said.join(' ')}`.includes('·'), rings: roots.reduce((n, r) => n + r.querySelectorAll('.ring-o').length, 0) };
}, sel);

/** The records with an answered thought containing Markdown for the session sheet head check. */
function results() {
  const r = scene('busy');
  const answered = r.thoughts.find((t) => t.text === 'Add offline sync for drafts');
  r.results.find((x) => x.thought_id === answered.id).summary = '**Test Witness** passes: drafts save locally and sync on reconnect.\nFiles changed: 4.';
  return { records: r, answered };
}

async function main() {
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await chromium.launch({ headless: true });
  try {
    // ——— Settings › Agents ———
    const agents = scene('busy');
    const base = agents.agents[0];
    agents.agents.push(
      { ...base, id: 'codex', name: 'Codex', program: 'codex', version: '0.9.2', identity: null, rev: 6 },
      { ...base, id: 'opencode', name: 'OpenCode', program: 'opencode', version: '1.4.0', identity: null, signed_in: false, rev: 6 },
      { ...base, id: 'agy', name: 'Antigravity', program: 'agy', installed: false, signed_in: null, version: null, identity: null, rev: 6 },
    );
    agents.agents = [...new Map(agents.agents.map((a) => [a.id, a])).values()];
    agents.prefs = [...(agents.prefs || []), { id: 'agent_commands', rev: 9, value: [{ agent: 'codex', command: 'caffeinate -i codex' }] }];
    let page = await open(browser, { label: 'workspace', records: agents, url: server.url, dpr: 2 });
    await section(page, 'agents');
    await sheet(page, 'agents-rest');
    const at = await plain(page, '.set-pane');
    expect(!at.dots && at.rings === 0, `Agents at rest: no "·", no ring (${JSON.stringify(at)})`);
    const first = await page.locator('.set-pane > .set > .t').first().textContent();
    expect(first === 'New tasks start with', `Agents: the first row is "${first}"`);
    expect(await page.locator('.sh-hint').textContent() === '', 'the foot is empty at rest');
    await page.getByRole('button', { name: 'Claude Code details', exact: true }).click();
    await page.waitForTimeout(200);
    await sheet(page, 'agents-open');
    expect(await page.locator('.ag-d .set > .t:text-is("Status")').count() === 0, 'an opened row has no Status line');
    const chev = await page.evaluate(() => [...document.querySelectorAll('.line.ag .chev')].map((c) => {
      const l = c.closest('.line.ag'), b = l.querySelector('.acts .btn');
      return { bg: getComputedStyle(c).backgroundColor, gap: b ? c.getBoundingClientRect().left - b.getBoundingClientRect().right : 99 };
    }));
    expect(chev.every((c) => c.bg === 'rgba(0, 0, 0, 0)' && c.gap >= 12), `every chevron is plain, with a gap from any button (${JSON.stringify(chev)})`);
    const start = page.locator('.line.ag[data-agent=claude] input.ag-cmd');
    await start.focus();
    await page.waitForTimeout(200);
    await sheet(page, 'agents-start-command');
    await page.context().close();

    // Behaviour, Models and the remaining settings sections.
    for (const [name, at_, records] of [['models', 'models', scene('busy')], ['thoughts', 'thoughts', scene('busy')], ['voice', 'voice', scene('busy')], ['appearance', 'appearance', scene('busy')], ['terminal', 'terminal', scene('busy')], ['about', 'about', scene('busy')]]) {
      page = await open(browser, { label: 'workspace', records, url: server.url, dpr: 2 });
      await section(page, at_);
      await page.waitForTimeout(150);
      const r = await plain(page, '.set-pane');
      expect(!r.dots && r.rings === 0, `Settings › ${at_}: no "·", no ring`);
      await sheet(page, name);
      await page.context().close();
    }
    page = await open(browser, { label: 'workspace', records: projects('settings'), url: server.url, dpr: 2 });
    await section(page, 'projects');
    await sheet(page, 'projects-rows');
    await page.context().close();

    // ——— Session sheet head ———
    const r = results();
    page = await open(browser, { label: 'workspace', records: r.records, url: server.url, dpr: 2 });
    await workspaceReady(page);
    await page.evaluate((id) => window.__ws.open({ kind: 'session', id: window.__ws.records.thoughts.get(id).session_id }), r.answered.id);
    await page.waitForTimeout(400);
    await sheet(page, 'session-head');
    expect(!(await text(page, '.sheet .sx')).includes('**'), 'the session sheet shows the answer without Markdown marks');
    expect(await page.locator('.sheet .sx .line .amark').count() === 1 && await page.locator('.sheet .sx .line:first-child > .ring-o').count() === 0, "the session's head has the agent's plain mark, no ring");
    await page.context().close();
  } finally {
    await browser.close();
    await server.close();
  }
  for (const f of failures) console.log('FAIL  ' + f);
  console.log(failures.length ? `FAIL  ${failures.length} checks of the calm rows` : `PASS  the three surfaces: no ring, no "·", the rows as decided; pictures in ${out}`);
  process.exitCode = failures.length ? 1 : 0;
}
main().catch((e) => (console.error(e), process.exit(1)));
