// The picture behind the first screen's glass: the page's own board (site/canvas.js), photographed flat in the state in
// which the camera reaches it. Run after scripts/build-site.py. Writes site/assets/hero-e/board-<size>.webp and, at twice
// the size, the one window the first screen looks at from near by (close-<size>.webp). It prints where every terminal's
// rows lie, for the lines that stream in site/hero-e.js.
// Last it takes the still of the resting letter; --still takes only that.
//   node scripts/render-hero-e.cjs [--still] [--png <dir>]
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { serve, GPU } = require('./motion-pages.cjs');
const root = path.resolve(__dirname, '..'), out = path.join(root, 'site/assets/hero-e');
const keep = process.argv.includes('--png') ? process.argv[process.argv.indexOf('--png') + 1] : null;
// The board's extent in its own pixels, with room for the shadows, and texels per pixel.
const SIZES = { wide: { w: 5548, h: 1850, view: [1440, 900] }, narrow: { w: 2062, h: 2790, view: [390, 844] } };
const EDGE = 60, NEAR = { wide: '#start', narrow: '.phone-card[data-name=start]' };
(async () => {
  const server = await serve(path.join(root, 'build/pages')), browser = await chromium.launch();
  fs.mkdirSync(out, { recursive: true });
  try {
    if (!process.argv.includes('--still')) for (const [name, { w, h, view }] of Object.entries(SIZES)) for (const near of [false, true]) {
      const page = await browser.newPage({ viewport: { width: view[0], height: view[1] }, deviceScaleFactor: near ? 2 : 1 });
      // The page picks its board by the window's width; the photograph needs a larger window than that.
      await page.addInitScript((narrow) => { const real = matchMedia.bind(window); window.matchMedia = (q) => q === '(max-width: 999px)' ? { matches: narrow, addEventListener() {} } : real(q); }, name === 'narrow');
      await page.goto(server.url + '/index.html');
      await page.waitForFunction(() => window.A52Board);
      // On a phone the board is made of the chapters' pictures (scripts/render-stills.cjs) and the window that stays.
      if (name === 'narrow') await page.waitForFunction(() => [...document.querySelectorAll('.phone-card')].every((c) => c.full));
      const terminals = await page.evaluate(async ([EDGE, w, h, narrow]) => {
        await document.fonts.ready; await new Promise((d) => setTimeout(d, 400));
        window.requestAnimationFrame = () => 0;                       // The camera stays where it is from here on.
        for (const s of A52Board.stops) s.scene.finish();
        A52Board.stops[0].scene.rewind();                             // The first stop waits at its first frame.
        const css = document.createElement('style'), whole = 'visibility:visible!important;opacity:1!important';
        // The page is answered and published at one place: before the visit begins it is the answered one.
        css.textContent = `html,body,#main,.view{background:none!important}.top,#passage,#end,.chrome,#ground,#cells,.stop>h2{display:none!important}
          #track{height:0!important}#tour,#table,.view{position:absolute!important;inset:0!important;width:${w + 400}px!important;height:${h + 400}px!important;overflow:visible!important;perspective:none!important;${whole}}` + (narrow ? `
          .phone-frame{left:${EDGE + A52Board.places.terminals[0]}px!important;top:${EDGE + A52Board.places.terminals[1]}px!important;width:448px!important;height:640px!important;transform:none!important}
          .phone-window,.phone-crowd{transform:none!important}.phone-crowd{${whole}}.veil{display:none!important}` : `
          #publish,.photo,.chord,.views,.hand,.thing-list{display:none!important}
          .world{left:${EDGE}px!important;top:${EDGE}px!important;transform:none!important;transform-style:flat!important}.stop{visibility:visible!important;transform:none!important;transform-style:flat!important}
          .edge{transform:none!important;box-shadow:none!important}.stop>:is(.thing,.aside,.edge),.aside>*,.shown,.forming{${whole}}`);
        document.head.append(css);
        for (const i of document.images) { i.loading = 'eager'; try { await i.decode(); } catch {} }
        if (narrow) return [...A52Board.stops.find((s) => s.name === 'start').box.querySelectorAll('.xterm-rows')].map((el) => { const r = el.getBoundingClientRect(), o = document.querySelector('.phone-window').getBoundingClientRect(), at = A52Board.places.start; return { stop: 'start', cast: el.dataset.cast, x: r.left - o.left + at[0], y: r.top - o.top + at[1], w: r.width, h: r.height, lines: el.textContent.split('\n').map((l) => l.trimEnd().length) }; });
        return [...document.querySelectorAll('.stop .xterm-rows')].map((el) => { const r = el.getBoundingClientRect(); return { stop: el.closest('.stop').id, cast: el.dataset.cast, x: r.left + scrollX - EDGE, y: r.top + scrollY - EDGE, w: r.width, h: r.height, lines: el.textContent.split('\n').map((l) => l.trimEnd().length) }; });
      }, [EDGE, w, h, name === 'narrow']);
      await page.setViewportSize({ width: w + 2 * EDGE, height: h + 2 * EDGE });
      await page.waitForTimeout(400);
      const file = `${near ? 'close' : 'board'}-${name}`, png = path.join(keep ?? out, file + '.png'), webp = path.join(out, file + '.webp');
      const part = near ? await page.locator(NEAR[name]).boundingBox() : undefined;
      await page.screenshot({ path: png, omitBackground: true, clip: part });
      execFileSync('cwebp', ['-quiet', '-q', '78', '-alpha_q', '70', '-m', '6', png, '-o', webp]);
      if (!keep) fs.rmSync(png);
      console.log(file, near ? JSON.stringify({ x: part.x - EDGE, y: part.y - EDGE, w: part.width, h: part.height }) : (w + 2 * EDGE) + ' × ' + (h + 2 * EDGE), Math.round(fs.statSync(webp).size / 1024) + ' kB');
      if (!near) for (const t of terminals) console.log('  ' + JSON.stringify(t));
      await page.close();
    }
    // The resting letter as a still: what stands before the glass is ready, without WebGL and without motion. The build
    // must already hold the photographs above.
    const gpu = await chromium.launch({ args: GPU });
    try {
      for (const [name, view, wide, high, ratio, quality] of [['wide', [1440, 900], 2.2, 1.44, 1.7, 74], ['narrow', [390, 844], 1.32, 1.44, 1.3, 74]]) {
        const page = await gpu.newPage({ viewport: { width: view[0], height: view[1] }, deviceScaleFactor: 1 });
        await page.goto(server.url + '/index.html');
        await page.waitForFunction(() => !document.getElementById('gl').hidden, null, { timeout: 60000 });
        const png = path.join(keep ?? out, `still-${name}.png`), webp = path.join(out, `still-${name}.webp`);
        fs.writeFileSync(png, Buffer.from((await page.evaluate((a) => A52Hero.picture(...a), [wide, high, ratio])).split(',')[1], 'base64'));
        execFileSync('cwebp', ['-quiet', '-q', String(quality), '-m', '6', png, '-o', webp]);
        if (!keep) fs.rmSync(png);
        console.log('still-' + name, Math.round(fs.statSync(webp).size / 1024) + ' kB');
        await page.close();
      }
    } finally { await gpu.close(); }
  } finally { await browser.close(); await server.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
