// Check the rebuilt window on both current and earlier cores during an update.
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open, scene } = require('./motion-pages.cjs');

const failures = [];
const expect = (ok, what) => (console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`), ok || failures.push(what));
const NEWER = ['pages.list', 'settings.project', 'settings.models','models.agents','route.guess', 'route.preview', 'placings.count', 'placings.clear', 'chatgpt.sign_in', 'chatgpt.sign_out', 'own_model.set', 'own_model.remove', 'own_model.list'];

/** Opens the workspace on the normal scene, on a core of 2.0.0 (`earlier`) or of this build. */
async function at(browser, url, earlier) {
  const page = await open(browser, { label: 'workspace', records: scene('normal'), url, dpr: 1, earlier });
  await page.waitForFunction(() => window.__ws?.ui.ready, null, { timeout: 15000 });
  return page;
}
const asked = (page) => page.evaluate((newer) => window.__fake.calls.filter((c) => newer.includes(c)), NEWER);
const said = (page) => page.evaluate(() => [...document.querySelectorAll('.err, .error, [role=alert]')].map((e) => e.textContent.trim()).filter(Boolean));
const settings = (page, at) => page.evaluate((s) => ((window.__ws.ui.sheet = { kind: 'settings', at: s }), window.__motion.redraw()), at).then(() => page.waitForTimeout(400));

async function run(browser, url, earlier) {
  const of = earlier ? '2.0.0' : 'this build';
  const page = await at(browser, url, earlier);
  await settings(page, 'projects');
  expect((await asked(page)).includes('settings.project') === !earlier, `${of}: per-project options follow the core's capabilities`);
  await settings(page, 'models');
  expect((await asked(page)).includes('settings.models') === !earlier, `${of}: models match the core's capabilities`);
  // Settings › Agents: Claude Code's inline start command field appears only where the core names its program.
  await settings(page, 'agents');
  const start = (await page.locator('.line.ag[data-agent="claude"] input.ag-cmd').count()) > 0;
  expect(earlier ? !start : start, `${of}: Claude Code's row ${start ? 'has' : 'has no'} start command field`);
  const all = await asked(page), shown = await said(page);
  if (earlier) expect(!all.length, `2.0.0: nothing it does not answer was asked of it (${all.join(', ') || 'none'})`);
  expect(!shown.length, `${of}: no error shown (${shown.join(' | ') || 'none'})`);
  expect(!page.errors.length, `${of}: no page error (${page.errors.join(' | ') || 'none'})`);
  await page.context().close();
}

async function main(dist) {
  const server = await serve(dist);
  const browser = await engine.launch();
  try {
    await run(browser, server.url, true);
    await run(browser, server.url, false);
  } finally {
    await browser.close();
    await server.close();
  }
  console.log(failures.length ? `\n${failures.length} failed` : '\nall passed');
  process.exit(failures.length ? 1 : 0);
}

const flag = process.argv.indexOf('--dist');
main(path.resolve(flag > 0 ? process.argv[flag + 1] : path.join(__dirname, '../ui/dist'))).catch((e) => (console.error(e), process.exit(1)));
