// How long the page's frames take while the camera travels: every leg of the way down (or up, with --back), scrolled in a
// second and a half as a wheel does, on a screen of two pixels to one. Prints the median, the 95th percentile and the
// slowest frame of each leg, the slowest per run, and where it was. Before and after, an empty page says how late this
// machine's frames are on their own.
//   node scripts/frame-times.cjs [--webkit|--chromium] [--runs 3] [--legs top>0,0>1] [--size 1440x900] [--back]
const path = require('node:path');
const playwright = require('playwright');
const { serve, GPU } = require('./motion-pages.cjs');
const arg = (name, or) => { const i = process.argv.indexOf('--' + name); return i < 0 ? or : process.argv[i + 1]; };
const has = (name) => process.argv.includes('--' + name);
(async () => {
  const server = await serve(path.resolve(__dirname, '../build/pages'));
  const [width, height] = arg('size', '1440x900').split('x').map(Number), runs = Number(arg('runs', 3)), back = has('back');
  for (const engine of has('webkit') ? ['webkit'] : has('chromium') ? ['chromium'] : ['webkit', 'chromium']) {
    const legs = {}, floor = [];
    for (let run = 0; run < runs; run++) {
      const browser = await playwright[engine].launch(engine === 'chromium' ? { args: GPU } : {});
      const idle = async () => { const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 }); await page.setContent('<body style="background:#111;height:4000px">'); await page.waitForTimeout(300); floor.push(await page.evaluate(() => new Promise((done) => { let last = performance.now(), worst = 0, n = 0; const tick = () => { const now = performance.now(); if (n++ > 3) worst = Math.max(worst, now - last); last = now; n < 95 ? requestAnimationFrame(tick) : done(worst); }; requestAnimationFrame(tick); }))); await page.close(); };
      await idle();
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 2 });
      await page.goto(server.url + '/index.html');
      await page.waitForFunction(() => window.A52Board && !document.getElementById('gl').hidden, null, { timeout: 60000 });
      await page.waitForTimeout(3500);
      const END = await page.evaluate(() => A52Board.END);
      const list = arg('legs') ? arg('legs').split(',').map((l) => l.split('>')) : [['top', 0], ...Array.from({ length: END }, (_, i) => [i, i + 1])];
      for (const [from, to] of back ? list.reverse().map(([a, b]) => [b, a]) : list) {
        const frames = await page.evaluate(async ([from, to]) => {
          const y = (u) => u === 'top' ? 0 : A52Board.scrollFor(+u), a = y(from), b = y(to), out = [];
          scrollTo({ top: a, behavior: 'instant' }); await new Promise((r) => setTimeout(r, 2600));
          await new Promise((done) => {
            const began = performance.now(); let last = began, was = A52Board.u;
            const tick = () => {
              const now = performance.now(), q = Math.min(1, (now - began) / 1500), e = q < .5 ? 2 * q * q : 1 - Math.pow(-2 * q + 2, 2) / 2, u = A52Board.u;
              if (now - began > 40 && u !== was) out.push([now - last, u]);
              last = now; was = u; scrollTo({ top: a + (b - a) * e, behavior: 'instant' });
              now - began < 2100 ? requestAnimationFrame(tick) : done();
            };
            requestAnimationFrame(tick);
          });
          return out;
        }, [from, to]);
        const leg = legs[from + ' > ' + to] ??= { all: [], worst: [] }, worst = frames.reduce((m, f) => f[0] > m[0] ? f : m, [0, 0]);
        leg.all.push(...frames.map((f) => f[0])); leg.worst.push(worst[0].toFixed(0) + ' at ' + worst[1].toFixed(2));
      }
      await page.close(); await idle(); await browser.close();
    }
    const at = (list, q) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))].toFixed(0);
    console.log(`${engine} ${width}x${height} at 2x, ${runs} runs, milliseconds. An empty page's slowest frame, before and after each run: ${floor.map((f) => f.toFixed(0)).join(' ')}`);
    for (const [name, { all, worst }] of Object.entries(legs)) console.log(`${name.padEnd(9)} median ${at(all, .5)}  95 % ${at(all, .95)}  over 25: ${String(all.filter((f) => f > 25).length).padStart(2)} of ${all.length}  slowest: ${worst.join('  ')}`);
  }
  await server.close();
})().catch((error) => { console.error(error); process.exitCode = 1; });
