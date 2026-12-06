// From the repository root: node ui/src/pages/forms/run/gallery/shots.cjs <output-directory>
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

async function main() {
  const ui = path.resolve(__dirname, '../../../../..');
  const { serve } = require(path.join(ui, '../scripts/motion-pages.cjs'));
  const { build } = await import(pathToFileURL(path.join(ui, 'node_modules/vite/dist/node/index.js')).href);
  const out = process.argv[2];
  if (!out) throw Error('Give the photograph directory.');
  const dist = await fs.mkdtemp(path.join(os.tmpdir(), 'forms-run-gallery-'));
  let server, browser;
  try {
    await build({ root: ui, configFile: path.join(ui, 'vite.config.ts'), logLevel: 'warn',
      build: { outDir: dist, emptyOutDir: true, rollupOptions: { input: path.join(__dirname, 'index.html') } } });
    server = await serve(dist);
    browser = await chromium.launch();
    await fs.mkdir(out, { recursive: true });
    const errors = [];
    for (const [size, width] of [['wide', 1280], ['narrow', 430]]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
      const page = await context.newPage();
      page.on('pageerror', e => errors.push(e.message));
      for (const form of ['python', 'javascript', 'typescript', 'shell', 'sqlite', 'notebook', 'jsx', 'tsx']) {
        await page.goto(server.url + '/src/pages/forms/run/gallery/index.html?form=' + form);
        await page.waitForFunction(() => {
          const frames = Array.from(document.querySelectorAll('iframe'));
          return frames.length > 0 && frames.every(f => f.contentDocument?.body.inert &&
            f.clientHeight > 0 && Array.from(f.contentDocument.images).every(i => i.complete && i.naturalWidth));
        });
        await page.evaluate(() => document.fonts.ready);
        if (form === 'notebook') {
          const n = await page.evaluate(() => Array.from(document.querySelectorAll('iframe')).reduce((n,f) => n + f.contentDocument.querySelectorAll('table').length, 0));
          assert.equal(n, 2);
        }
        const sheet = page.locator('main.g-sheet');
        await sheet.screenshot({path: path.join(out, form + '-' + size + '.png')});
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, form + ' fits');
        if (form === 'jsx' || form === 'tsx') {
          await page.locator('[data-case=after]').getByRole('button', { name:'Run preview in tidepool' }).click();
          const live = page.frameLocator('iframe[title="Fixture live preview"]');
          await live.getByText('46.9 s').waitFor();
          await sheet.screenshot({path: path.join(out, form + '-live-' + size + '.png')});
          await page.getByRole('button', { name:'Return to still' }).click();
          await page.frameLocator('[data-case=after] iframe[title="React still"]').locator('h2').filter({ hasText: 'Poolside splits' }).waitFor();
        }
      }
      await context.close();
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server?.close();
    await fs.rm(dist, { recursive:true, force:true });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
