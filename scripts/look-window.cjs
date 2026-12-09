// Photograph the same fixture and text preference at three window widths.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { serve } = require('./motion-pages.cjs');
const { visit } = require('./state-pictures.cjs');
const { states } = require('./craft-scenes.cjs');

const screens = 'startup welcome-projects welcome-agents welcome-voice terminal find session reply capture speech move preview result settle'.split(' ');
const sizes = ['default','small','large'];
const widths = [1280,720,360];
const directory = (screen,engine) => path.join(process.env.ALIGN52_STATE_OUT || 'output/rebuild/states', screen, 'window', engine);
async function photograph(page,screen,state,engine) {
  const dir = directory(screen,engine);
  fs.mkdirSync(dir, {recursive:true});
  for (const [n,size] of sizes.entries()) {
    await page.evaluate(({size,n}) => __fake.push({t:'change',rev:10001+n,sets:[{c:'prefs',put:[{id:'text_size',rev:10001+n,value:size}]}]}), {size,n});
    await page.waitForFunction(size => document.documentElement.dataset.text === size, size);
    for (const width of widths) {
      await page.setViewportSize({width,height:760});
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      if (screen === 'preview') {
        const preview = page.locator('.tab[data-id="cue-preview"]:visible');
        if (await preview.count() && await preview.getAttribute('aria-selected') !== 'true') await preview.click();
      }
      await page.screenshot({path:path.join(dir,state+'-'+size+'-'+width+'.jpg'),quality:82,animations:'disabled',caret:'hide'});
    }
  }
}
async function capture() {
  const server = await serve(path.resolve(process.env.ALIGN52_SURFACE_DIST || 'ui/dist'));
  const engine = process.argv.includes('--webkit') ? webkit : chromium;
  const selected = process.env.ALIGN52_SCREENS?.split(',') || screens;
  const failures = [];
  try {
    for (const state of states) {
      const missing = selected.filter(screen => process.argv.includes('--fresh') || sizes.some(size => widths.some(w =>
        !fs.existsSync(path.join(directory(screen,engine.name()),state+'-'+size+'-'+w+'.jpg')))));
      const batch = engine === webkit ? 1 : 3;
      for (let start = 0; start < missing.length; start += 6) {
        const browser = await engine.launch();
        try {
          for (let i = start; i < Math.min(start+6,missing.length); i += batch) {
            const results = await Promise.allSettled(missing.slice(i,Math.min(i+batch,start+6)).map(async screen => {
              const page = await visit(browser,server.url,screen,state);
              try {
                await photograph(page,screen,state,engine.name());
                assert.deepEqual(page.errors, []);
              } finally {await page.context().close();}
            }));
            results.forEach((r,j) => {if (r.status === 'rejected') failures.push(missing[i+j]+' '+state+': '+r.reason);});
          }
        } finally {await browser.close();}
      }
      console.log(engine.name(),state,'captured',missing.length,'screens');
    }
  } finally {await server.close();}
  assert.deepEqual(failures, []);
}
module.exports = { photograph, screens, directory };
if (require.main === module) capture().catch(error => {console.error(error);process.exitCode=1;});
