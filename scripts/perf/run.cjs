for (const key of ['DATA', 'TOKEN', 'SOCKET', 'SHIMS', 'PAGES_EXE']) delete process.env['ALIGN52_' + key];
const fs = require('node:fs'),
  os = require('node:os');
const { chromium, webkit } = require('playwright');
const { serve, scene } = require('../motion-pages.cjs');
const { fixture, project, term, out, root } = require('./fixture.cjs');
const { TraceMap, originalPositionFor } = require('../../ui/node_modules/@jridgewell/trace-mapping');
const probe = require('./window.cjs'),
  trace = require('./trace.cjs');
// The normal Vite build is served. A second build generates hidden maps
// only to name minified Preact functions. Require byte equality before use.
const dist = process.env.BASELINE_UI ? out + '/boardBase/ui/dist' : root + '/ui/dist';
const assets = dist + '/assets/';
const served = out + (process.env.BASELINE_UI ? '/board-base-dist' : '/board-dist');
const diagnostic = process.env.DIAG;
if (diagnostic && !['raw', 'packet', 'settle'].includes(diagnostic)) throw Error('Unknown diagnostic');
const destination = (engine, rate, run) =>
  out +
  (process.env.PILOT ? '/boardPilot-' : '/results/') +
  (process.env.BASELINE_UI ? 'previous-' : '') +
  (diagnostic ? diagnostic + '-' : '') +
  engine +
  '-' +
  rate +
  '-' +
  run +
  '.json';
const names = {};
const maps = new Map();
let preact;
for (const file of fs.readdirSync(assets).filter((s) => /^(workspace|model)-.*\.js$/.test(s))) {
  const built = fs.readFileSync(assets + file, 'utf8'),
    map = out + (process.env.BASELINE_UI ? '/board-map-before' : '/board-map') + '/assets/' + file;
  if (!fs.existsSync(map + '.map')) continue;
  if (fs.readFileSync(map, 'utf8') !== built) throw Error('map does not match');
  const source = new TraceMap(JSON.parse(fs.readFileSync(map + '.map')));
  maps.set(file, source);
  const symbol = built.match(/=([\w$]+)\.__r,\w+=\w+\?25:/)?.[1];
  if (symbol) {
    const key = built
      .slice(built.lastIndexOf('export{'))
      .split(/[{},]/)
      .find((x) => x.startsWith(symbol + ' as '))
      ?.split(' ')
      .at(-1);
    if (key)
      preact = '<script type="module">import {' + key + ' as options} from "./assets/' + file + '";trackPreact(options)</script>';
  }
  for (const [i, line] of built.split('\n').entries()) {
    for (const m of line.matchAll(/function ([\w$]+)\(/g)) {
      const o = originalPositionFor(source, { line: i + 1, column: m.index + 9 });
      if (o.source?.includes('/ui/src/') && /^[A-Z]/.test(o.name)) names[m[1]] = o.name;
    }
  }
}
if (!preact || !Object.values(names).includes('Thumbnail')) throw Error('Preact export/map changed');
const html = fs
  .readFileSync(dist + '/workspace.html', 'utf8')
  .replace('<script type="module"', preact + '<script type="module"');
const timeout = (promise, ms, label) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('timeout ' + label)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
};
async function trial(browser, origin, engine, rate, run) {
  const core = await fixture();
  const scaled = out + (fs.existsSync(out + '/boardW3') ? '/boardW' : '/board');
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, serviceWorkers: 'block' });
  const page = await context.newPage();
  let errors = 0;
  page.on('pageerror', (e) => {
    errors++;
    if (process.env.PILOT) console.log('page error', e.name, e.stack?.match(/(?:model|workspace)-[^:]+:\d+:\d+/)?.[0]);
  });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();

    return route.continue();
  });
  const prof = engine === 'chromium' ? await trace(page, rate) : null;
  // Keep only sample counts at locations in the shipped bundle. Never
  // retain call frames, runtime strings, document URLs or raw profiles.
  const sampler = prof && process.env.SAMPLE_JS ? await context.newCDPSession(page) : null;
  if (sampler) {
    await sampler.send('Profiler.enable');
    await sampler.send('Profiler.setSamplingInterval', {interval:100});
  }
  const wire = core.wire(origin);
  await page.addInitScript(probe, { wire, first: project(1), term, names, diagnostic, tagged:!!process.env.TAGGED });
  const result = { engine, rate, version: browser.version(), run, scenarios: {} };
  const ev = (fn, v) => timeout(page.evaluate(fn, v), 95000, 'eval');
  async function measure(name, arg, custom) {
    const load = os.loadavg(),
      date = Date.now();
    await sampler?.send('Profiler.start');
    await prof?.start();
    const before = await core.cpu();
    if (name === 'start') await page.goto(origin + '/workspace.html', { waitUntil: 'commit' });
    const data = await timeout(
      custom ? custom() : ev((pair) => bench.run(pair), [name, arg]),
      name === 'terminal' ? 42000 : 45000,
      name,
    );
    const tr = await prof?.end(name);
    if (sampler) {
      const {profile} = await sampler.send('Profiler.stop');
      const hot = {};
      for (const {callFrame:f, hitCount:n} of profile.nodes) {
        if (!n) continue;
        const map = maps.get(f.url.split('/').pop());
        if (!map || !f.url.startsWith(origin + '/assets/')) continue;
        const pos = originalPositionFor(map, {line:f.lineNumber+1,column:f.columnNumber});
        if (!pos.source) continue;
        const label = pos.source.split('/ui/').pop() + '#' + pos.line;
        hot[label] = (hot[label] || 0) + n;
      }
      data.samples = Object.entries(hot).sort((a,b)=>b[1]-a[1]).slice(0,30);
    }
    data.dom = await ev(() => bench.census());
    const cpu = await core.snapshots();
    const corePhases = {};
    const delta = (to, from) =>
      Object.fromEntries(['user', 'sys', 'files', 'read'].map((k, i) => [k, (to[i] - from[i]) / (i < 2 ? 1000 : 1)]));
    const base = cpu[name + '.start'] || before;
    let prev = base;
    for (const mark of Object.keys(data.marks).slice(1)) {
      const cur = cpu[name + '.' + mark];
      if (!cur) throw Error('missing core snapshot ' + name + '.' + mark);
      corePhases[mark] = delta(cur, prev);
      prev = cur;
    }
    const r = (result.scenarios[name] = { load, date, ...data, trace: tr, core: delta(prev, base), corePhases, errors });
    console.log(
      engine,
      rate,
      run,
      name,
      Math.round(r.marks.end.at),
      r.dom.tiles.length,
      r.dom.tiles.filter((t) => t.still).length,
      'calls',
      r.calls.length,
      'files',
      r.core.files,
      'renders',
      r.marks.end.counters.renders || 0,
      'trace',
      tr?.clock,
      tr?.total,
      'errors',
      errors,
    );
    if (process.env.PILOT && ['terminal'].includes(name))
      console.log(
        JSON.stringify({
          c: r.marks.end.counters,
          calls: r.calls.map((c) => [c.name, c.error, c.payload]),
          projects: r.dom.projects,
          sessions: r.dom.sessions,
          tr: tr && [tr.layouts, tr.paints, tr.tasks],
        }),
      );
    return r;
  }
  try {
    await measure('start');
    await ev(() => bench.quiet(350));
    if (diagnostic) await ev(require('./pictures.cjs'), diagnostic);
    await measure('cold');
    if (process.env.TRANSFER) {
      const prefix = root + '/output/shots/' + engine + '-' + process.env.TRANSFER + '-';
      const shot = async (label, selector = '.pb-port') => {
        await ev(async () => {
          // Match the stills comparison at rest, including the settling
          // of the board controls and any final iframe repaints.
          await bench.delay(2500);
          await bench.quiet(650);
          await Promise.all([...document.querySelectorAll('iframe')].map(async f => {
            const d = f.contentDocument;
            if (!d) return;
            await d.fonts.ready;
            await Promise.all([...d.images].map(i => i.decode().catch(() => {})));
          }));
          await bench.frame();
          await bench.frame();
        });
        await page.locator(selector).screenshot({path: prefix + label + '.png', timeout: 12000});
      };
      if (run === 1 && !process.env.TAGGED) await shot('100');
      await measure('select');
      await measure('open');
      if (run === 1 && !process.env.TAGGED) {
        await shot('page', '.page-tab-view');
        await measure('close');
        for (const zoom of [0.3,1.4]) {
          await ev(async z => {
            const port = document.querySelector('.pb-port'), p = port.getBoundingClientRect();
            const was = +port.querySelector('.board-plane').dataset.zoom;
            bench.wheel(0, -Math.log(z / was) / 0.009, true, p.x + p.width / 2, p.y + p.height / 2);
            await bench.frame();
            await bench.frame();
            await bench.until(() => Math.abs(+port.querySelector('.board-plane').dataset.zoom - z) < 0.001);
            await bench.until(() => getComputedStyle(document.querySelector('.board-zoom')).opacity === '0' &&
              !document.querySelector('.board-zoom[data-shown]'));
          }, zoom);
          await shot(String(zoom*100));
        }
      }
      if (errors) throw Error('uncaught window error');
      fs.writeFileSync(out + '/results/' + process.env.TRANSFER + '-' + engine + '-' + run + '.json',JSON.stringify(result));
      return;
    }
    if (process.env.STILLS_SHOTS) {
      await require('./stills.cjs')(page, engine, root, measure);
      return;
    }
    if (diagnostic) {
      result.pictures = await ev(() => reportPictures());
      result.traffic = { ...core.traffic() };
      if (diagnostic === 'raw') await measure('idle', 4100);
      console.log(diagnostic, result.pictures.encodes, result.pictures.staticPNG, result.traffic);
      fs.writeFileSync(destination(engine, rate, run), JSON.stringify(result));
      return;
    }
    await measure('idle', 1100);
    await measure('leave');
    await measure('warm');
    await measure('select');
    await measure('open');
    await measure('close');
    await motion();
    await measure('second', project(2));
    await ev((first) => bench.choose(first), project(1));
    await ev((t) => bench.until(() => __ws.engines.get(t)?.attached && !document.querySelector('.pb-tile')?.getClientRects().length), term);
    await ev(() => bench.quiet(350));
    if (!process.env.STILLS) {
      await measure('new');
      await ev(() => document.querySelector('#session-sheet').dispatchEvent(new Event('cancel', { cancelable: true })));

      await ev(() => bench.delay(420));
      await measure('settings');
      await ev(() => __ws.dismiss());
      await ev(() => bench.delay(420));
      await measure('statistics');
      await ev((first) => bench.choose(first), project(1));
      await ev((t) => bench.until(() => __ws.engines.get(t)?.attached && __ws.current()?.id === t), term);
      await ev(() => bench.quiet(450));
      await measure('terminal');
    }

    await core.add(31, scaled + '3');
    await ev((p) => bench.until(() => document.querySelector('[data-workspace="' + p + '"]')), project(31));
    await measure('triple', project(31));
    if (process.env.TEN) {
      await ev((id) => bench.choose(id), project(1));
      await ev((t) => bench.until(() => __ws.engines.get(t)?.attached && __ws.current()?.id === t), term);
      await ev(() => bench.quiet(420));
      await core.add(32, scaled + '10');
      await ev((p) => bench.until(() => document.querySelector('[data-workspace="' + p + '"]')), project(32));
      await measure('ten', project(32));
      await picture('ten');
    }
    await survey();
    if (errors) throw Error('uncaught window error');
    if (!process.env.STILLS && (result.scenarios.terminal.marks.end.counters.gaps || result.scenarios.terminal.marks.end.counters.streamBytes < 5000000))
      throw Error('terminal gap');
    fs.writeFileSync(destination(engine, rate, run), JSON.stringify(result));
    return result;
  } catch (e) {
    console.error(
      await timeout(
        ev(() => window.bench?.debug()),
        3000,
        'debug',
      ).catch(() => null),
    );
    throw e;
  } finally {
    try {
      await context.close();
    } finally {
      await core.close();
    }
  }
  async function survey() {
    for (let n = process.env.TEN ? 5 : 4; n <= 30; n++) await core.add(n);
    await ev(() => bench.until(() => document.querySelectorAll('.ws:not(.scratch)').length === 30));
    await ev(() => bench.quiet(400));
    await ev((id) => bench.choose(id), project(28));
    await ev(() => bench.quiet(520));
    await measure('switch', project(30));
    // Deliver complete synthetic change frames through the production decoder,
    // with project, terminal and session IDs unrelated to any real agent.
    const base = scene('beside'),
      sets = ['terminals', 'sessions', 'thoughts'].map((c) => ({ c, put: [] }));
    for (let i = 0; i < 6; i++) {
      const t = project(200 + i),
        s = project(300 + i),
        a = project(400 + i),
        pid = project(29);
      sets[0].put.push({ ...base.terminals[0], id: t, project_id: pid });
      sets[1].put.push({ ...base.sessions[0], id: s, project_id: pid, terminal_id: t, thought_id: a, state: i ? 'working' : 'idle' });
      sets[2].put.push({ ...base.thoughts[0], id: a, project_id: pid, session_id: s });
    }
    await ev((sets) => bench.push(sets), sets);
    await ev(() => bench.until(() => document.querySelectorAll('.row.s').length >= 7));
    await ev(() => bench.quiet(500));
    await measure('single', sets[1].put);
    if (process.env.EXTRA_SHOTS) {
      await page.locator('.row.s').last().scrollIntoViewIfNeeded();
      await picture('session', '#sidebar');
    }
    await measure('sessions', sets[1].put);
  }
  async function picture(name, selector = '.pb-workspace') {
    if (!process.env.EXTRA_SHOTS) return;
    if (!process.env.PILOT) throw Error('Capture extras in a separate pilot');
    await page.locator(selector).screenshot({path: root + '/output/shots/' + engine + '-' + name + '.png'});
  }
  async function motion() {
    const drive = (name) => measure(name, null, () => ev(require('./motion.cjs'), { name, steps: 24 }));
    await drive('pan');
    await picture('pan');
    await ev(async () => {
      const port = document.querySelector('.pb-port'),
        p = port.getBoundingClientRect(),
        z = +port.querySelector('.board-plane').dataset.zoom;
      bench.wheel(0, -Math.log(0.3 / z) / 0.009, true, p.x + p.width / 2, p.y + p.height / 2);
      await bench.frame();
      await bench.frame();
      await bench.delay(200);
      await bench.quiet(450);
    });
    await drive('zoom');
    await picture('zoom');
  }
}
async function main() {
  fs.mkdirSync(out + '/boardBrowser', { recursive: true });
  fs.cpSync(dist, served, { recursive: true });
  fs.writeFileSync(served + '/workspace.html', html);
  const server = await serve(served);
  try {
    for (let i = Number(process.env.FIRST || 1); i <= Number(process.env.RUNS || 1); i++) {
      const group = (process.env.ENGINES || 'c1,w1,c4').split(',');
      for (const which of group.slice(i % group.length).concat(group.slice(0, i % group.length))) {
        const engine = which[0] === 'c' ? 'chromium' : 'webkit',
          rate = Number(which[1]);
        if (engine === 'webkit' && rate !== 1) throw Error('No WebKit CPU throttle');
        if (!process.env.TRANSFER && !process.env.PILOT && !process.env.STILLS_SHOTS && fs.existsSync(destination(engine, rate, i))) continue;
        const browser = await { chromium, webkit }[engine].launch({
          headless: true,
          timeout: 30000,
          env: { ...process.env, TMPDIR: out, HOME: out + '/boardBrowser' },
          args: engine === 'chromium' ? ['--disable-background-networking'] : [],
        });
        try {
          await timeout(trial(browser, server.url, engine, rate, i), 220000, 'trial');
        } catch (e) {
          if (!process.env.KEEP_GOING) throw e;
          console.error('incomplete', engine, rate, i, e.message.slice(0, 80));
          process.exitCode = 1;
        } finally {
          await browser.close();
        }
      }
    }
  } finally {
    await server.close();
  }
}
setTimeout(() => process.exit(124), 1800000).unref();
main().catch((e) => {
  console.error(
    e.message.slice(0, 180),
    e.stack
      ?.split('\n')
      .filter((l) => l.includes('/scripts/perf/'))
      .slice(0, 3),
  );
  process.exit(1);
});
