// Pictures of the settings and speech-terms flows, from the built pages on fixture records (instrument-fixtures.cjs `flow`).
// usage: node scripts/flow-shots.cjs <outdir> [name-prefix]   (ui/dist must be built)
const fs = require('node:fs');
const path = require('node:path');
const { serve, open } = require('./motion-pages.cjs');
const { scene, flow } = require('./instrument-fixtures.cjs');

const sheet = (s) => `__ws.open(${JSON.stringify(s)})`;

// name, page, scene, flow kind, its options, what to run in the page, what to cut out (a selector's box, padded).
const SHOTS = [
  ['settings-models', 'workspace', 'normal', 'off', {}, sheet({ kind: 'settings', at: 'models' }), '.sheet'],
  ['settings-models-on', 'workspace', 'normal', 'plain', {}, sheet({ kind: 'settings', at: 'models' }), '.sheet'],
  ['settings-off', 'workspace', 'normal', 'no-service', { voice: false }, `(__fake.records.prefs.length = 0, ${sheet({ kind: 'settings', at: 'voice' })})`, '.sheet'],
  ['settings-on', 'workspace', 'normal', 'plain', {}, sheet({ kind: 'settings', at: 'models' }), '.sheet'],
  ['settings-voice', 'workspace', 'normal', 'plain', {}, sheet({ kind: 'settings', at: 'voice' }), '.sheet'],
  ['terms-speech', 'workspace', 'normal', 'no-service', { voice: false }, sheet({ kind: 'speech' }), '.sheet'],
  ['terms-speech-other', 'workspace', 'normal', 'no-service', { voice: false }, `${sheet({ kind: 'speech' })}; __motion.redraw(); setTimeout(() => { document.querySelectorAll('.terms .seg button')[2].click(); setTimeout(() => { const a = document.querySelector('.terms input'); a.focus(); document.execCommand('insertText', false, 'http://speech.example.lan:8080'); }, 100); }, 300)`, '.sheet'],
  ['terms-speech-on', 'workspace', 'normal', 'plain', {}, sheet({ kind: 'speech' }), '.sheet'],
  ['speech-no-service', 'workspace', 'normal', 'no-service', { voice: false }, sheet({ kind: 'speech' }), '.sheet'],
];

async function main(out, only = '') {
  const { chromium } = require('playwright');
  fs.mkdirSync(out, { recursive: true });
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await chromium.launch({ headless: true });
  let errors = 0;
  try {
    for (const [name, label, sc, kind, opts, act, cut] of SHOTS.filter((s) => s[0].startsWith(only))) {
      const dpr = 2;
      const base = scene(sc);
      const records = flow(base, kind, opts);
      const page = await open(browser, { label, records, url: server.url, dpr, viewport: { width: 1180, height: 820 } });
      if (label === 'workspace') await page.waitForFunction(() => window.__ws?.ui.ready);
      if (act) {
        await page.evaluate(`${act}; window.__motion.redraw()`);
      }
      await page.waitForTimeout(900);
      const box = await page.locator(cut).first().boundingBox();
      const pad = 14, clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: box.width + 2 * pad, height: Math.min(box.height + 2 * pad, 820 - Math.max(0, box.y - pad)) };
      const file = path.join(out, `${name}.png`);
      await page.screenshot({ path: file, clip });
      for (const e of page.errors) (errors++, console.error(`${name}: ${e}`));
      await page.context().close();
      console.log(file);
    }
  } finally {
    await browser.close();
    await server.close();
  }
  if (errors) process.exitCode = 1;
}
if (!process.argv[2]) (console.error('usage: node scripts/flow-shots.cjs <outdir> [name-prefix]'), process.exit(2));
main(path.resolve(process.argv[2]), process.argv[3]).catch((e) => (console.error(e), process.exit(1)));
