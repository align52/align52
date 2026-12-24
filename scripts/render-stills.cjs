// The page's stops as pictures: for a visitor without scripts, and for the board seen from far away. Each stands in
// site/assets/stops twice, on a desk and on a phone. `-first` is a stop before it has played, `-bare` the same without
// what the cells of the way there will make, `-gone` a stop that has played without what its cells took along: Safari shows these while the camera travels. Run after build-site.py.
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { serve } = require('./motion-pages.cjs');
const root = path.resolve(__dirname, '..');
(async () => {
  const server = await serve(path.join(root, 'build/pages')), browser = await chromium.launch();
  try {
    for (const [size, viewport, deviceScaleFactor] of [['', { width: 1320, height: 900 }, 1.5], ['-phone', { width: 488, height: 900 }, 2]]) {
    const page = await browser.newPage({ viewport, deviceScaleFactor, reducedMotion: 'reduce' });
    await page.goto(server.url + '/index.html');
    await page.waitForFunction(() => window.A52Board);
    for (const stop of await page.locator('.stop').all()) {
      const name = await stop.getAttribute('id');
      for (const kind of size ? name === 'terminals' ? ['', '-first'] : [''] : ['', '-first', '-bare', '-gone']) {
      if (kind && !await page.evaluate(([name, kind]) => A52Board.pose(name, kind), [name, kind])) continue;
      const thing = stop.locator('> .thing').first();
      // The whole stop, with what stands beside its window, and nothing of the ground behind them.
      await thing.evaluate((el) => window.scrollTo(0, scrollY + el.getBoundingClientRect().top - 90));
      const clip = await stop.evaluate((el) => { const thing = el.querySelector(':scope > .thing'), r = thing.getBoundingClientRect(), of = (n) => parseFloat(el.style.getPropertyValue(n)); return { x: Math.round(r.x - (parseFloat(getComputedStyle(thing).marginLeft) || 0) * of('--z')), y: Math.round(r.y), width: Math.round(of('--w') * of('--z')), height: Math.round(of('--h') * of('--z')) }; });
      const png = await page.screenshot({ clip, animations: 'disabled', omitBackground: true, style: 'html,body,#table,#main,#tour{background:none!important}#top{display:none!important}' });
      const webp = await page.evaluate(async (data) => {
        const i = new Image(); i.src = 'data:image/png;base64,' + data; await i.decode();
        const c = document.createElement('canvas'); c.width = i.width; c.height = i.height; c.getContext('2d').drawImage(i, 0, 0);
        return [c.toDataURL('image/webp', .82).split(',')[1], i.width, i.height];
      }, png.toString('base64'));
      fs.writeFileSync(path.join(root, 'site/assets/stops', name + kind + size + '.webp'), Buffer.from(webp[0], 'base64'));
      console.log(name + kind + size, Math.round(webp[1] / deviceScaleFactor) + ' × ' + Math.round(webp[2] / deviceScaleFactor), Math.round(Buffer.from(webp[0], 'base64').length / 1024) + ' kB');
      }
    }
    await page.close();
    }
  } finally { await browser.close(); await server.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
