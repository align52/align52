// Settings reads the machine pool. Board launch policy belongs to the project in Machines.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { scene, open, serve } = require('./motion-pages.cjs');
const { pageService } = require('./page-service.cjs');
const { temporaryFolder } = require('./test-folder.cjs');

async function check(out = path.resolve('output/shots', engine.name() + '-board-settings')) {
  const temp = temporaryFolder(), folder = path.join(temp, 'Tidepool');
  fs.mkdirSync(folder);
  const records = scene('beside'), id = records.ids.projects.cuegrid;
  Object.assign(records.projects.find(p => p.id === id), { name: 'Tidepool', folder: '~/Projects/Tidepool' });
  const core = await pageService(temp);
  let browser, server;
  try {
    await core.rpc('project.add', { id, folder });
    server = await serve(path.resolve(__dirname, '../ui/dist'));
    browser = await engine.launch();
    fs.mkdirSync(out, { recursive: true });
    for (const width of [1440, 720]) {
      const page = await open(browser, { label: 'workspace', records, url: server.url,
        query: '?project=' + id, projectFixture: await core.connect(), viewport: { width, height: 900 }, dpr: 2 });
      try {
        await page.waitForFunction(() => window.__ws?.ui.ready);
        const args = {project_id:id};
        const policy = await core.rpc('settings.shared',args);
        for (const board_level of ['off','mention','remind']) {
          const set = {...policy,board_level};
          await core.rpc('settings.shared',{...args,set});
          assert.deepEqual(await core.rpc('settings.shared',args),set);
        }
        await page.evaluate(() => __ws.open({ kind: 'settings', at: 'environments' }));
        await page.locator('.env-projects').filter({hasText:'Tidepool'}).first().waitFor();
        assert.equal(await page.locator('#set-tab-projects').count(),0);
        assert.equal(await page.locator('.settings [aria-label="Agents and the board"]').count(),0);
        assert.equal((await core.rpc('settings.shared',args)).board_level,'remind');
        await page.mouse.move(0, 0);
        await page.evaluate(async () => { await document.fonts.ready; for (const a of document.getAnimations())
          if (Number.isFinite(a.effect?.getTiming().iterations)) a.finish(); });
        await page.screenshot({ path: path.join(out, 'settings-' + width + '.png') });
      } finally { await page.context().close(); }
    }
  } finally { await browser?.close(); await server?.close(); await core.close(); }
}

check(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 'output/board-settings').catch(e => { console.error(e); process.exitCode = 1; });
