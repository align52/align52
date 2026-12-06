// Device-scale 2 photographs and interaction checks against the isolated gallery.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium} = require('playwright');

async function main(out) {
  if (!out) throw Error('Give the photograph directory.');
  const ui = path.resolve(__dirname, '../../../..');
  const dist = await fs.mkdtemp(path.join(os.tmpdir(), 'board-gallery-'));
  const {build} = await import(pathToFileURL(path.join(ui,'node_modules/vite/dist/node/index.js')).href);
  let browser;
  try {
    await build({root:ui,configFile:path.join(ui,'vite.config.ts'),logLevel:'error',build:{
      outDir:dist,emptyOutDir:true,rollupOptions:{input:path.join(__dirname,'index.html')},
    }});
    browser = await chromium.launch();
    await fs.mkdir(out,{recursive:true});
    const errors = [];
    for (const [size,width] of [['wide',1440],['narrow',430]]) {
      const context = await browser.newContext({viewport:{width,height:820},deviceScaleFactor:2,
        reducedMotion:'reduce'});
      await context.addInitScript(() => {
        let text = '';
        Object.defineProperty(navigator,'clipboard',{value:{
          writeText: async value => { text = value; }, readText: async () => text,
        }});
      });
      await context.route('**/*',async route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'https://board.test') return route.abort();
        await route.fulfill({path:path.join(dist,url.pathname)});
      });
      const page = await context.newPage();
      page.setDefaultTimeout(7500);
      page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
      const url = 'https://board.test/src/pages/board/gallery/index.html';
      await page.goto(url);
      const canvas = page.getByRole('region',{name:'Project board',exact:true});
      const tile = page.locator('[data-board-key="interface/poolside"] .kit-tile');
      await tile.waitFor();
      assert.equal(await page.locator('.kit-tile').count(),12);
      const ready = async () => {
        await tile.waitFor();
        await page.waitForFunction(() => {
          const port = document.querySelector('.pb-port').getBoundingClientRect();
          return Array.from(document.querySelectorAll('.pb-tile')).every(el => {
            const r = el.getBoundingClientRect();
            if(r.right <= port.left || r.left >= port.right || r.bottom <= port.top || r.top >= port.bottom) return true;
            return !!el.querySelector('iframe')?.contentDocument?.querySelector('svg');
          });
        });
        await page.evaluate(() => document.fonts.ready);
      };
      const shot = name => page.screenshot({path:path.join(out,name+'.png')});
      await ready();
      await tile.click();
      assert.equal(await tile.getAttribute('aria-pressed'),'true');
      await page.mouse.move(width-2,2);
      if (size === 'wide') {
        await shot('detail-wide');
        await canvas.press('f');
        await ready();
      }
      await shot(size);
      await tile.press('Enter');
      const opened = page.getByRole('complementary',{name:'Opened page'});
      const frame = opened.frameLocator('iframe[title="Page content"]');
      const picture = frame.locator('svg');
      await picture.waitFor();
      const bounds = await picture.boundingBox();
      await page.mouse.move(bounds.x + bounds.width/2,bounds.y + bounds.height/2);
      const address = 'interface/poolside/diagram-option';
      const copy = opened.getByRole('button',{name:'Copy the name '+address,exact:true});
      await copy.waitFor();
      const copiedInside = await opened.locator('iframe').evaluate(f => {
        const data = new DataTransfer();
        f.contentDocument.dispatchEvent(new ClipboardEvent('copy',{clipboardData:data,cancelable:true}));
        return data.getData('text/plain');
      });
      assert.equal(copiedInside,address);
      await copy.click();
      assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),address);
      await shot('page-'+size);
      await opened.getByRole('button',{name:'Close page',exact:true}).click();
      await page.getByRole('button',{name:/^Idea bin,/}).click();
      const bin = page.getByRole('complementary',{name:'Idea bin'});
      await bin.getByRole('button',{name:'Copy the name interface/start/paper'}).click();
      assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'interface/start/paper');
      await shot('bin-'+size);
      await bin.getByRole('button',{name:'Close idea bin'}).click();
      await canvas.press('f');
      if (size === 'wide') {
        // Fit first, then zoom about the centre. Wait for semantic state rather than a motion interval.
        const port = await canvas.boundingBox();
        await page.mouse.move(port.x+port.width/2,port.y+port.height/2);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0,75);
        await page.keyboard.up('Control');
      }
      await page.locator('.board-plane[data-overview]').waitFor({state:'attached'});
      assert.equal(await page.locator('.pb-region').count(),3);
      assert.equal(await page.locator('.kit-thread').count(),3);
      await shot('overview-'+size);
      if (size === 'wide') {
        await page.reload();
        await ready();
        const box = await tile.boundingBox();
        const xy = await tile.locator('..').evaluate(el => [el.offsetLeft,el.offsetTop]);
        await page.mouse.move(box.x+50,box.y+50);
        await page.mouse.down();
        await page.mouse.move(box.x+98,box.y+74,{steps:4});
        await page.mouse.up();
        const where = await tile.locator('..').evaluate(el=>[el.offsetLeft,el.offsetTop]);
        assert.deepEqual(where,[xy[0]+48,xy[1]+24]);
        await page.reload();
        assert.deepEqual(await tile.locator('..').evaluate(el=>[el.offsetLeft,el.offsetTop]),where);
        await page.emulateMedia({reducedMotion:'no-preference'});
        // Drive the kit's finite dissolve one interval callback per step. No motion is sampled on a real clock.
        const {GONE} = require('../../../kit/dither.ts');
        await page.evaluate(() => {
          const interval = window.setInterval;
          const duration = getComputedStyle(document.documentElement).getPropertyValue('--t-step').trim();
          const step = parseFloat(duration) * (duration.endsWith('ms') ? 1 : 1000);
          window.setInterval = (callback,delay,...args) => {
            if (delay !== step) return interval(callback,delay,...args);
            window.boardDissolves = (window.boardDissolves ?? 0) + 1;
            window.advanceBoardDissolve = callback;
            return 0;
          };
          document.dispatchEvent(new Event('gallery-retire'));
        });
        for (let step=1; step<GONE; step++) {
          await page.locator('[data-board-key="interface/poolside"] .kit-tile[data-step="'+step+'"]').waitFor();
          await page.evaluate(()=>window.advanceBoardDissolve());
        }
        await tile.waitFor({state:'detached'});
        assert.equal(await page.evaluate(()=>window.boardDissolves),1);
        await page.getByRole('button',{name:'Idea bin, 2 pages'}).waitFor();
        for (const variant of ['code','cell','markdown']) {
          await page.goto(url+'?case='+variant);
          await tile.dblclick();
          if (variant === 'cell') {
            await opened.getByRole('button',{name:'Run this cell in Tidepool'}).waitFor();
            await page.evaluate(()=>document.dispatchEvent(new Event('gallery-saved-output')));
            await opened.getByRole('button',{name:'Close page',exact:true}).click();
            await tile.frameLocator('iframe').getByText('46.9 seconds',{exact:true}).waitFor();
          } else {
            const target = variant === 'code' ? frame.getByText('GET /laps',{exact:true}) : frame.locator('pre');
            await target.waitFor();
            const r = await target.boundingBox();
            await page.mouse.move(r.x+15,variant === 'code' ? r.y+r.height/2 : r.y+r.height-6);
            const piece = variant === 'code' ? 'get-laps' : 'recovery-option';
            await opened.getByRole('button',{name:'Copy the name interface/poolside/'+piece}).waitFor();
          }
        }
        await page.goto(url+'?case=empty');
        await canvas.waitFor();
        assert.equal(await page.locator('.pb-line,.pb-region,.kit-tile,.board-zoom').count(),0);
      }
      await context.close();
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    await fs.rm(dist,{recursive:true,force:true});
  }
}
main(process.argv[2]).catch(e => { console.error(e); process.exitCode = 1; });
