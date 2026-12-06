// node ui/src/pages/person/gallery/shots.mjs <output-directory>
// Build only the gallery. Intercept every request in a disposable browser context; no listener or host.
import { build } from 'vite';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ui = fileURLToPath(new URL('../../../../', import.meta.url));
const entry = 'src/pages/person/gallery/index.html';
const out = process.argv[2];
if (!out) throw Error('Supply the photograph directory.');
const dist = await mkdtemp(path.join(tmpdir(), 'align52-person-'));
let browser;
try {
  await build({ root: ui, configFile: path.join(ui, 'vite.config.ts'), logLevel: 'error',
    build: { outDir: dist, rollupOptions: { input: path.join(ui, entry) } } });
  await mkdir(out, { recursive: true });
  browser = await chromium.launch({ timeout: 15000 });
  for (const [size, width] of [['wide', 1040], ['narrow', 390]]) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
    try {
      await context.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.hostname !== 'person.test') return route.abort();
        await route.fulfill({ path: path.join(dist, decodeURIComponent(url.pathname)) });
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', e => { errors.push(String(e)); console.error(e); });
      const open = async name => {
        await page.goto('http://person.test/' + entry + '?case=' + name);
        await page.getByRole('main').waitFor();
        await page.evaluate(() => document.fonts.ready);
      };
      const shot = async name => {
        await page.mouse.move(0, 0);
        const overflow = await page.locator('main').evaluate(el => el.scrollWidth - el.clientWidth);
        assert.ok(overflow <= 1, name + ' exceeds its viewport by ' + overflow);
        await page.locator('main').screenshot({ path: path.join(out, name + '-' + size + '.png') });
      };
      const result = () => page.locator('body').getAttribute('data-value');
      await open('select');
      await shot('select');
      await open('give');
      await page.getByRole('textbox', { name: 'Note to the agent' }).fill('Keep the lap counter visible.');
      await shot('give');
      await page.getByRole('button', { name: /Give interface.* to Claude Code/ }).click();
      assert.equal(await result(), 'interface/poolside-screen: Keep the lap counter visible.');
      await page.getByRole('button', { name: /as a prompt/ }).click();
      assert.equal(await result(), 'interface/poolside-screen: Keep the lap counter visible.');
      await page.getByRole('button', { name: /to a new session/ }).click();
      await page.getByRole('button', { name: /to a new Antigravity/ }).click();
      assert.equal(await page.locator('body').getAttribute('data-action'), 'agy');
      await open('draw');
      await page.getByLabel('Sketch name').fill('Lap rhythm');
      const paperBox = await page.getByLabel('Drawing canvas').boundingBox();
      const mark = (x,y) => page.mouse.move(paperBox.x+paperBox.width*x,paperBox.y+paperBox.height*y,{steps:4});
      await mark(.1,.6); await page.mouse.down();
      for (const [x,y] of [[.25,.6],[.35,.2],[.44,.65],[.6,.6],[.72,.24],[.84,.6],[.92,.56]]) await mark(x,y);
      await page.mouse.up();
      await page.screenshot({path:path.join(out,'draw-'+size+'.png')});
      await page.getByRole('button',{name:'Close without saving'}).click();
      await page.getByRole('dialog').waitFor({state:'detached'});
      await open('piece');
      const paper = page.getByRole('button', { name: 'Point at interface/start-button/paper' });
      await paper.waitFor();
      const target = await paper.boundingBox();
      await page.mouse.click(target.x + target.width / 2, target.y + target.height / 2);
      await page.getByRole('region', { name: 'Give interface/start-button/paper' }).waitFor();
      assert.equal(await paper.getAttribute('aria-pressed'), 'true');
      await shot('piece');
      await page.getByRole('button', { name: 'Copy name', exact: true }).click();
      assert.equal(await result(), 'interface/start-button/paper');
      const glass = page.getByRole('button', { name: 'Point at interface/start-button/glass' });
      await glass.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('region', { name: 'Give interface/start-button/glass' }).waitFor();
      assert.deepEqual(errors, []);
      console.log(size + ': four photographs and fixture interactions passed');
    } finally { await context.close(); }
  }
} finally {
  await browser?.close();
  await rm(dist, { recursive: true, force: true });
}
