const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve } = require('./motion-pages.cjs');
const { connectPage } = require('./page-service.cjs');
const { devFixture, request, verify } = require('./fixtures/dev-server.cjs');

async function check(browser, server, width, pictures) {
  const f = await devFixture();
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    deviceScaleFactor: 2,
    reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  page.setDefaultTimeout(18000);
  const button = (name) => page.getByRole('button', { name, exact: true });
  const devKey = () => page.locator('.tabw.on .tab-key[data-tab-key="dev-server"]');
  const openTabPreview = async () => {
    await devKey().click();
    await page.locator('.tab-notice-menu:popover-open').getByRole('button', { name: 'Open preview', exact: true }).click();
  };
  async function frameBoardTile() {
    await page.locator('.zoom-bar').evaluate(el=>{el.value=String(Math.round(1000*Math.log(.68/.1)/Math.log(50)));el.dispatchEvent(new Event('input',{bubbles:true}));});
    const port = await page.locator('.pb-port').boundingBox();
    const tile = await page.locator('[data-board-key="interface/poolside-timer"] .kit-tile').boundingBox();
    if (!port || !tile) throw Error('Board tile has no bounds');
    const move = Math.max(0, port.x + 64 - tile.x);
    if (!move) return;
    const x = port.x + port.width / 2, y = port.y + port.height * 0.8;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + move, y, { steps: 4 });
    await page.mouse.up();
  }
  const shot = async (name) => {
    if (!pictures) return;
    await page.evaluate(async () => {
      await document.fonts.ready;
      for (const a of document.getAnimations())
        if (Number.isFinite(a.effect?.getTiming().iterations)) a.finish();
    });
    await page.screenshot({ path: path.join(pictures, name + '-' + width + '.png') });
  };
  try {
    const previous = (await f.index()).pages.find(p=>p.name==='lap-pace');
    await f.core.rpc('pages.edit',{project_id:f.project,edit:{kind:'remove_from_board',name:previous.name,version:previous.version}});
    await require('./fixtures/twelve-pages.cjs').seedPages(f.core,f.project,f.root,null);
    await connectPage(page, f.core, server.url, '', true);
    const folder = page.getByRole('button', { name: 'Tidepool', exact: true });
    if (await folder.count()) await folder.click();
    const board = page.getByRole('tab', { name: 'Project', exact: true });
    await board.click();
    await button('Start dev server').waitFor();
    await frameBoardTile();
    await shot('start-server');
    await button('Start dev server').click();
    await devKey().waitFor();
    assert.equal(await page.locator('.strip').count(), 0);
    await shot('terminal-row');
    const info = (await f.index()).preview;
    assert.equal(info.servers.length, 1);
    const { address, terminal } = info.servers[0];
    assert.match(await request(address, '/__read'), new RegExp('Preview: ' + address.replaceAll('.', '\\.')));
    await page.evaluate(() => localStorage.setItem('align52-workspace-test', 'private'));
    // Emulate the native navigation delegate only in this test's child frame.
    await page.route('**/*', (route) => {
      const r = route.request();
      return r.isNavigationRequest() &&
        r.frame() !== page.mainFrame() &&
        new URL(r.url()).origin !== new URL(address).origin
        ? route.abort()
        : route.continue();
    });
    await openTabPreview();
    const frame = page.frameLocator('[title="Fixture dev server"]');
    await frame.locator('#pace').getByText('47 s').waitFor();
    const first = JSON.parse(await request(address, '/__next'));
    verify(first, '47 s');
    await shot('terminal-preview');
    f.change();
    const updated = JSON.parse(await request(address, '/__next'));
    verify(updated, '46 s');
    assert.equal(updated.instance, first.instance);
    await button('Reload preview').click();
    verify(JSON.parse(await request(address, '/__next')), '46 s');
    if (width === 1440) {
      await page.locator('.side-foot button[aria-label*="Statistics"]').first().click();
      await page.getByRole('complementary', { name: 'Dev server preview' }).waitFor({ state: 'detached' });
      await button('Tidepool').click();
      await openTabPreview();
      await frame.locator('#pace').getByText('46 s').waitFor();
    }
    await button('Close preview').click();
    assert.equal(await page.locator('[title="Fixture dev server"]').count(), 0);
    await board.click();
    await button('Copy preview address').waitFor();
    const tile = page.locator('[data-board-key="interface/poolside-timer"] .kit-tile');
    await frameBoardTile();
    await tile.click();
    await shot('running-address');
    await button('Open preview').click();
    await frame.locator('#pace').getByText('46 s').waitFor();
    await shot('board-preview');
    await request(address, '/__end');
    await page.getByText(address + ' no longer answers.', { exact: true }).waitFor();
    assert.equal(await page.locator('[title="Fixture dev server"]').count(), 0);
    await shot('server-ended');
    await button('Close preview').click();
    await button('Start dev server').waitFor();
    const rows = (await f.index()).preview;
    assert.equal(rows.servers.length, 0);
    assert.ok(terminal);
    const options = {project_id:f.project};
    const {settings} = await f.core.rpc('settings.folder',options);
    await f.core.rpc('settings.folder',{...options,set:{...settings,dev_command:'npm run dev'}});
    assert.equal((await f.core.rpc('settings.folder',options)).settings.dev_command, 'npm run dev');
    if (width === 1440) {
      // The board in a tab window of its own: the Project tab moved out of the main window, and back after.
      await page.evaluate((p) => __ws.setLayout(p, __ws.L.takeOut(__ws.layout(p), 'project', 'w1')), f.project);
      assert.deepEqual(await page.evaluate((p) => __ws.L.tabs(__ws.layout(p).windows.w1), f.project), ['project']);
      const detached = await context.newPage();
      await connectPage(detached, f.core, server.url, '?project=' + f.project + '&window=w1', true);
      await detached.getByRole('button', { name: 'Start dev server' }).click();
      await devKey().waitFor();
      const restarted = (await f.index()).preview.servers;
      assert.equal(restarted.length, 1);
      assert.notEqual(restarted[0].terminal, terminal);
      await request(restarted[0].address, '/__end');
      await devKey().waitFor({ state: 'detached' });
      await detached.close();
      await page.evaluate((p) => __ws.setLayout(p, __ws.L.putBackWindow(__ws.layout(p), 'w1')), f.project);
    }
  } catch (error) {
    console.error('Service preview:', (await f.index()).preview);
    console.error((await page.locator('body').innerText()).slice(-1800));
    throw error;
  } finally {
    await context.close();
    await f.close();
  }
}

(async () => {
  const pictures = process.argv.includes('--pictures')
    ? process.argv[process.argv.indexOf('--pictures') + 1]
    : null;
  if (pictures) fs.mkdirSync(pictures, { recursive: true });
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  let browser;
  try {
    browser = await engine.launch();
    for (const width of pictures ? [1440, 720] : [1440]) await check(browser, server, width, pictures);
    console.log(engine.name() + ': Vite terminal, HMR, board, disposal, CLI and settings passed');
  } finally {
    await browser?.close();
    await server.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
