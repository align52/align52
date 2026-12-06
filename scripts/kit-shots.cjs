#!/usr/bin/env node
// Photographs of the kit's gallery (ui/kit.html): every piece alone at a wide and a narrow window, and the composed
// board as a whole window, wide and narrow, at device scale 2, in WebKit (the Mac app's engine) and Chromium (the
// Windows app's). The gallery is built into a throwaway folder and served from memory; nothing is left running.
//   node scripts/kit-shots.cjs --out <folder> [--engines webkit,chromium] [--only tile,board]
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium, webkit } = require('playwright');
const { temporaryFolder } = require('./test-folder.cjs');
const { serve } = require('./motion-pages.cjs');

const ui = path.resolve(__dirname, '../ui');
const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };
const PIECES = ['tile', 'header', 'state', 'name', 'key', 'rows', 'field', 'thread', 'dither', 'frame', 'rail', 'code-output', 'drawing', 'outline'];
const WIDE = { width: 1440, height: 900 }, NARROW = { width: 720, height: 900 }, SLIM = { width: 480, height: 900 };

/** Build the gallery beside the workspace page into `dir`, with the app's own Vite configuration. */
async function buildKit(dir) {
  const { build } = await import(pathToFileURL(path.join(ui, 'node_modules/vite/dist/node/index.js')).href);
  await build({ root: ui, configFile: path.join(ui, 'vite.config.ts'), logLevel: 'warn',
    build: { outDir: dir, emptyOutDir: true, rollupOptions: { input: { kit: path.join(ui, 'kit.html') } } } });
  if (!fs.existsSync(path.join(dir, 'kit.html'))) throw Error('The gallery was not built into ' + dir);
  return dir;
}

/** Open the gallery and wait until it has drawn: its faces loaded, two frames passed. */
async function openKit(browser, url, { viewport, query = '', reduced = false, dpr = 2 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: dpr, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(url + '/kit.html' + query);
  await page.waitForSelector('.g-root');
  await page.evaluate(() => document.fonts.ready.then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))));
  if (errors.length) throw Error('The gallery reported: ' + errors.join('; '));
  return page;
}

/** One piece, alone, cut out with the gallery's own margin. Motion is reduced, so every piece stands in its still
 *  state and no photograph depends on when it was taken. */
async function piece(browser, url, name, viewport, file) {
  const page = await openKit(browser, url, { viewport: { ...viewport, height: 3000 }, query: '?only=' + name, reduced: true });
  const box = await page.locator(`[data-shot="${name}"]`).boundingBox();
  if (!box) throw Error('The gallery has no piece ' + name);
  const pad = 32;
  await page.screenshot({ path: file, clip: { x: 0, y: Math.max(0, box.y - pad), width: viewport.width, height: Math.ceil(box.height + pad * 2) } });
  await page.context().close();
}

async function board(browser, url, viewport, file) {
  const page = await openKit(browser, url, { viewport, query: '?only=board', reduced: true });
  await page.screenshot({ path: file });
  await page.context().close();
}

async function main() {
  const out = path.resolve(arg('--out', 'output/kit'));
  const engines = arg('--engines', 'webkit,chromium').split(',');
  const only = arg('--only', '').split(',').filter(Boolean);
  const wanted = (name) => !only.length || only.includes(name);
  const server = await serve(await buildKit(temporaryFolder()));
  try {
    for (const name of engines) {
      const browser = await { chromium, webkit }[name].launch();
      const dir = path.join(out, name);
      fs.mkdirSync(dir, { recursive: true });
      try {
        for (const p of PIECES.filter(wanted)) {
          await piece(browser, server.url, p, WIDE, path.join(dir, p + '.png'));
          await piece(browser, server.url, p, ['tile', 'key', 'rows', 'rail'].includes(p) ? NARROW : SLIM, path.join(dir, p + '-narrow.png'));
        }
        if (wanted('board')) {
          await board(browser, server.url, WIDE, path.join(dir, 'board-wide.png'));
          await board(browser, server.url, NARROW, path.join(dir, 'board-narrow.png'));
        }
      } finally {
        await browser.close();
      }
      console.log(name + ': ' + fs.readdirSync(dir).filter((f) => f.endsWith('.png')).length + ' photographs in ' + dir);
    }
  } finally {
    await server.close();
  }
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { buildKit, openKit, PIECES };
