// “Home”. Hold the first snapshot and drive the controls on both sides of startup.
const path = require('node:path');
const { serve, open } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { projects } = require('./projects-fixtures.cjs');

const CLAIMS = /No project yet|saved for later|Save for later|\d of \d done|Nothing running/i;
const failures = [];
let ENGINE = 'chromium';
const expect = (ok, what) => ok || failures.push(`[${ENGINE}] ${what}`);
const until = async (read, ok, ms = 10000) => {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < end) (await new Promise((r) => setTimeout(r, 50)), (v = await read()));
  return v;
};
const foot = (p) => p.evaluate(() => document.querySelector('.side-foot [role=status]')?.textContent ?? null);
const claims = (p) => p.evaluate((re) => (document.body.innerText.match(new RegExp(re, 'i')) ?? [''])[0], CLAIMS.source);
const captures = (p) => p.evaluate(() => window.__fake.calls.filter((c) => c === 'thought.capture').length);
const welcome = (p) => p.evaluate(() => window.__fake.welcome());

async function emptyWindow(browser, url) {
  // The empty folder invitation follows the first complete snapshot.
  let page = await open(browser, { label: 'workspace', records: { ...projects('first-agents'), prefs: [{ id: 'setup_hidden', value: false, rev: 9 }], holdWelcome: true }, url, dpr: 1 });
  await page.waitForSelector('.bar .newt');
  expect((await foot(page)) === 'Starting…', `The window while the core has not answered: the status line says "${await foot(page)}", not "Starting…"`);
  const said = await claims(page);
  expect(!said, `The window while the core has not answered says "${said}", which it does not know yet`);
  expect(!(await page.evaluate(() => !!document.querySelector('.welcome'))), 'The window while the core has not answered: the welcome is there');
  await welcome(page);
  const after = await until(() => foot(page), (v) => v !== 'Starting…');
  expect(after !== 'Starting…', `The window once the core has answered: the status line says "${after}"`);
  expect(await until(() => page.evaluate(() => !!document.querySelector('.empty-window,.deck')), (v) => v), 'The window once the core has answered shows its heading or project');
  expect(await page.locator('.empty-window .key').isVisible() && await page.locator('.bar-r button').count() === 1 && await page.getByRole('button',{name:'New session',exact:true}).isVisible(), 'The empty window offers Open a folder and the session menu.');
  for (const e of page.errors) failures.push(`[${ENGINE}] Home, a first start: page: ${e}`);
  await page.context().close();

  // Keyboard and host menu commands share the toolbar's readiness gate.
  page = await open(browser, {label:'workspace',records:{...scene('normal'),holdWelcome:true},url,dpr:1});
  await page.locator('.newt:disabled').waitFor();
  for (const id of ['new-task','settings','open-workspace','find','new-terminal'])
    await page.evaluate(id=>__fake.emit({do:'menu',id}),id);
  await page.keyboard.press('Meta+n');
  expect(await page.locator('button:enabled:not(.wb),.empty-window, [role=dialog]').count()===0,'Startup exposed a command before the snapshot');
  expect(await captures(page)===0,'Startup sent a task before the snapshot');
  await welcome(page);
  await page.locator('.newt:enabled').click();
  await page.getByRole('dialog',{name:'New session'}).waitFor();
  const before = await page.evaluate(() => __ws.current()?.id);
  await page.keyboard.press('Meta+Enter');
  await page.waitForFunction(old => __ws.current()?.id && __ws.current().id !== old && document.activeElement?.closest('.xterm'), before);
  expect(await captures(page) === 0,'The connected session opens a terminal without capturing a task');
  await page.context().close();

  // The global shortcut works while the core supplies its first records.
  page = await open(browser, {label:'workspace',records:{...scene('normal'),holdWelcome:true},url,dpr:1});
  await page.evaluate(() => { __fake.emit({do:'focus', at:'capture:new-task'}); });
  await welcome(page);
  await page.getByRole('dialog',{name:'New session'}).waitFor();
  await page.context().close();

  // A refused snapshot keeps the actual failure and its retry in the window.
  page = await open(browser, {label:'workspace',records:{...scene('normal'),holdWelcome:true,subRefuse:'the store is locked'},url,dpr:1});
  await page.locator('.newt:disabled').waitFor();
  await welcome(page);
  await page.getByRole('alert').filter({hasText:'the store is locked'}).waitFor();
  expect((await page.locator('.side-foot .foot-error').innerText()).includes('the store is locked'),'The sidebar foot shows the snapshot error');
  expect(await page.getByRole('button',{name:'Try again'}).isEnabled(),'The refused snapshot has no retry');
  expect(await page.locator('.newt').isDisabled(),'The refused snapshot enabled task capture');
  await page.context().close();

  // 5: the window is shown (host.ready) with the counts when the core answers at once or within the page's 1.5 s,
  // and saying "Starting…" when it is slower.
  for (const [how, extra, starting] of [['at once', {}, false], ['in 1 s', { welcomeMs: 1000 }, false], ['not yet', { holdWelcome: true }, true]]) {
    page = await open(browser, { label: 'workspace', records: { ...scene('normal'), ...extra }, url, dpr: 1 });
    const shown = await until(() => page.evaluate(() => window.__fake.ready ?? null), (v) => !!v, 5000);
    expect(!!shown && (shown.foot === 'Starting…') === starting, `the core answering ${how}: the window was shown ${shown ? `after ${Math.round(shown.at)} ms saying "${shown.foot}"` : 'never'}${starting ? ', not "Starting…"' : ''}`);
    await page.context().close();
  }
}

async function main() {
  const dist = process.argv.includes('--dist') ? process.argv[process.argv.indexOf('--dist') + 1] : path.join(__dirname, '../ui/dist');
  const server = await serve(path.resolve(dist));
  const checkEngines = require('./check-engines.cjs');
  try {
    for (const engine of checkEngines()) {
      const name = engine.name();
      ENGINE = name;
      const browser = await engine.launch({ headless: true }).catch((e) => {
        if (name !== 'webkit') throw e;
        if (process.env.CI) failures.push('WebKit is not installed for Playwright, so these were not tried in the Mac\'s engine');
        else console.log('NOTE  WebKit is not installed for Playwright: tried in Chromium only');
        return null;
      });
      if (!browser) continue;
      try {
        await emptyWindow(browser, server.url);
      } finally {
        await browser.close();
      }
    }
  } finally {
    await server.close();
  }
  for (const f of failures) console.log('FAIL  ' + f);
  console.log(failures.length ? `FAIL  while the core starts: ${failures.length} things wrong` : 'PASS  while the core starts the page says "Starting…" and claims nothing it does not know, enables actions with the first records, and a core that answers in time is never seen starting');
  process.exitCode = failures.length ? 1 : 0;
}
main().catch((e) => (console.error(e), process.exit(1)));
