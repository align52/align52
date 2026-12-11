// Compare a caller-supplied archived ui/dist with the joined window, at rest.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { webkit } = require('playwright');
const { serve, open, workspaceReady, settingsRowsReady } = require('../motion-pages.cjs');
const { baseRecords } = require('../remote-r3-check.cjs');

async function capture(browser, dist, output, edition, emptyInventory) {
  const server = await serve(path.resolve(dist));
  try {
    for (const width of [720,1180]) {
      const records = baseRecords();
      if (emptyInventory) records.environments = [];
      records.sessions[0].state = 'idle';
      records.sessions[0].activity = [];
      records.glance.working = 0;
      const page = await open(browser, {url:server.url, label:'workspace', records, viewport:{width,height:760}, dpr:1,
        fixed:new Date('2026-12-01T10:00:00Z')});
      try {
        await workspaceReady(page);
        await page.emulateMedia({reducedMotion:'reduce'});
        await page.evaluate(() => document.fonts.ready);
        const photograph = name => page.screenshot({
          path:path.join(output,`${edition}-${name}-${width}.png`), caret:'hide', animations:'disabled'
        });
        if (width === 720) await page.getByRole('button',{name:'Show sidebar',exact:true}).click();
        await photograph('sidebar');
        await page.getByRole('button',{name:'New session',exact:true}).click();
        await page.getByRole('dialog',{name:'New session'}).waitFor();
        // Compare the idle sheet in both builds after leaving its opener.
        await page.mouse.move(0, 0);
        await page.waitForFunction(() => !document.querySelector('button[aria-label="New session"]:hover'));
        await photograph('new-session');
        await page.keyboard.press('Escape');
        await page.evaluate(() => __ws.open({kind:'settings',at:'general'}));
        await settingsRowsReady(page);
        await photograph('settings');
        await page.getByRole('tab',{name:/^Projects/}).click();
        const projectRow = page.locator('.project-summary').first();
        if (await projectRow.count() && await projectRow.getAttribute('aria-expanded') !== 'true') await projectRow.click();
        await page.getByLabel('Dev server command',{exact:true}).waitFor();
        await settingsRowsReady(page);
        await photograph('projects');
        if (edition === 'joined') {
          await page.getByRole('button',{name:'Add environment to project',exact:true}).click();
          await page.getByRole('tab',{name:/^Environments/,selected:true}).waitFor();
          await page.getByRole('tabpanel').getByRole('button',{name:'Add environment',exact:true}).waitFor();
        }
      } finally { await page.context().close(); }
    }
  } finally { await server.close(); }
}

(async () => {
  const [reference, output] = process.argv.slice(2);
  assert.ok(reference && output,'Pass the reference ui/dist directory and a picture directory.');
  await fs.mkdir(output,{recursive:true});
  const browser = await webkit.launch();
  try {
    const current = path.resolve(__dirname,'../../ui/dist');
    await capture(browser,reference==='--empty-targets' ? current : reference,output,'reference');
    await capture(browser,current,output,'joined',reference==='--empty-targets');
    for (const width of [720,1180]) for (const scene of ['sidebar','new-session']) {
      const read = which => fs.readFile(path.join(output,`${which}-${scene}-${width}.png`));
      assert.ok((await read('reference')).equals(await read('joined')),`${scene} at ${width} px differs`);
    }
    console.log('The local-only sidebar and New session match the reference at both widths.');
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
