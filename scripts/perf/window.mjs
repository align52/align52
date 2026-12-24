import fs from 'node:fs';
import { chromium, webkit } from 'playwright';
import { base, start, save, uuid } from './peer.mjs';
import { visible, list } from './board.mjs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { pageAddress } from '../../ui/src/pages/board/model.ts';
import assert from 'node:assert/strict';
// Aggregate immediately. The trace itself can contain private text and never goes to disk.
function trace(events) {
  const begin = events.find((e) => e.name === 'beginMeasure');
  const end = events.find((e) => e.name === 'endMeasure');
  assert(begin && end);
  const map = {
    FunctionCall: 'script',
    EvaluateScript: 'script',
    EventDispatch: 'script',
    RunMicrotasks: 'script',
    FireAnimationFrame: 'script',
    TimerFire: 'script',
    UpdateLayoutTree: 'style',
    Layout: 'layout',
    PrePaint: 'paint',
    Paint: 'paint',
  };
  const result = { script: 0, style: 0, layout: 0, paint: 0, layouts: 0, paints: 0, decodes: 0, withCpu: 0 };
  const sampled = events.filter((e) => e.ts >= begin.ts && e.ts < end.ts && e.pid === begin.pid);
  result.decodes = sampled.filter((e) => e.name === 'Decode Image' || e.name === 'ImageDecodeTask').length;
  const stack = [];
  for (const e of sampled
    .filter((e) => e.tid === begin.tid && e.ph === 'X' && Object.hasOwn(map, e.name))
    .sort((a, b) => a.ts - b.ts || b.dur - a.dur)) {
    if (e.name === 'Layout') result.layouts++;
    if (e.name === 'Paint') result.paints++;
    if (e.tdur == null) continue;
    result.withCpu++;
    while (stack.length && stack.at(-1).end <= e.ts) stack.pop();
    const group = map[e.name];
    if (stack.length) result[stack.at(-1).group] -= e.tdur / 1000;
    result[group] += e.tdur / 1000;
    stack.push({ end: e.ts + e.dur, group });
  }
  return result;
}
const scale = Number(process.argv[2] || 1);
assert([1, 3, 10].includes(scale));
const watch = process.argv.includes('--watch');
const deliveryCheck = process.argv.includes('--delivery-check');
const suffix = watch ? 'Watch' : String(scale);
const folder = base + '/boardWeb' + suffix,
  project_id = uuid(1);
if (!fs.existsSync(folder)) fs.cpSync(base + '/board' + scale, folder, { recursive: true });
const c = await start(base + '/webdata' + suffix);
try {
  await c.peer.call('project.add', { id: project_id, folder });
  await c.quiet();
  const idx = await list(c.peer);
  const tiles = visible(idx);
  const size = (p) => fs.statSync(folder + '/.align52/project/pages/files/' + p.files[0].digest).size;
  const pick = visible(idx)
    .filter((p) => size(p) > 49152)
    .sort((a, b) => size(a) - size(b))[0];
  const root = folder + '/.align52/project/pages/';
  const original = watch ? fs.readFileSync(root + 'files/' + pick.files[0].digest) : null;
  let version = 0;
  for (const engine of scale === 1 ? [chromium, webkit] : [chromium]) {
    const browser = await engine.launch({ headless: true, timeout: 15000 });
    try {
      const rows = [];
      for (let i = 0; i < (deliveryCheck ? 2 : Number(process.env.REPS || 7)); i++) {
        const peer = await c.connect();
        const ctx = await browser.newContext({
          viewport: { width: 1440, height: 900 },
          deviceScaleFactor: 2,
          serviceWorkers: 'block',
        });
        await ctx.route('**/*', async (r) => {
          const u = new URL(r.request().url()),
            path = resolve(base + '/web', '.' + u.pathname);
          if (
            u.origin !== 'https://bench.invalid' ||
            !path.startsWith(base + '/web/') ||
            !fs.existsSync(path)
          )
            return r.abort();
          await r.fulfill({ path });
        });
        const page = await ctx.newPage();
        let faults = 0;
        const order = [];
        page.on('pageerror', () => faults++);
        await page.exposeFunction('pick', () => pick);
        if (watch) {
          const index = JSON.parse(fs.readFileSync(root + 'index.json', 'utf8')),
            p = index[pageAddress(pick)];
          p.version = uuid(32000 + ++version);
          const blob = Buffer.concat([original, Buffer.from('<!--' + version + '-->')]);
          const digest = createHash('sha256').update(blob).digest('hex');
          fs.writeFileSync(root + 'files/' + digest, blob);
          p.files[0].digest = digest;
          fs.writeFileSync(folder + '/publish', JSON.stringify(index, null, 2) + '\n');
          await page.exposeFunction('publish', () => fs.renameSync(folder + '/publish', root + 'index.json'));
        }
        // Playwright's binding is text-only. Preserve frame order, actual core
        // wire counts and credit, including when a watch never replies.
        let delivery = Promise.resolve();
        peer.raw = (packet) => {
          delivery = delivery.then(() => page.evaluate((encoded) => window.packet(encoded),
            packet.toString('base64'))).catch(() => { if (!page.isClosed()) faults++; });
        };
        await page.exposeFunction('rpc', (message) => {
          const {t, name, args} = message;
          if (t === 'call') {
            if (!['pages.list','pages.content','pages.answer_read','pages.answer_sketch'].includes(name)
              || args.project_id !== project_id) throw Error('unexpected RPC');
            if (name === 'pages.content' && !args.offset)
              order.push([tiles.findIndex(p => pageAddress(p) === args.name), +!!args.file]);
          } else if (t !== 'credit' && t !== 'close') throw Error('unexpected message');
          peer.forward(message);
        });
        if (deliveryCheck) {
          const large = tiles.reduce((a,b)=>size(a)>size(b)?a:b).files[0].digest;
          await page.addInitScript(settings=>Object.assign(window,settings), {large,tagged:!!i,inspectPackets:true});
        }
        await page.goto('https://bench.invalid/index.html');
        await page.waitForFunction(() => typeof window.run === 'function', null, { timeout: 5000 });
        if (deliveryCheck) {
          const near=JSON.parse(fs.readFileSync(base+(process.env.ORIGINAL_VIEW?'/boardOriginalLayout':'/boardLayout'+scale)));
          if (process.env.EXTRA_TILE) near.push(...process.env.EXTRA_TILE.split(',').map(Number));
          assert.equal(new Set(near).size,8);
          const input=near.map(n=>tiles[n]);
          const source=input.flatMap(p=>p.files).reduce((n,f)=>n+fs.statSync(root+'files/'+f.digest).size,0);
          const result=await page.evaluate(p=>window.checkDelivery(p),input);
          assert.equal(faults,0);
          assert.equal(result.callsMade,8);
          assert.equal(result.closed,6);
          assert.equal(result.copied,source);
          assert.equal(result.sliced,0);
          assert(result.transferred+result.tag < 1.05*source);
          assert.equal(!!result.acks,!!i);
          rows.push({...result,source,tagged:!!i});
          save(engine.name()+'Delivery',rows);
          console.log(engine.name(),rows.at(-1));
          await ctx.close();
          peer.socket.destroy();
          continue;
        }
        const row = {};
        const session = engine === chromium ? await ctx.newCDPSession(page) : null;
        let events = [];
        session?.on('Tracing.dataCollected', ({ value }) => events.push(...value));
        for (const mode of watch
          ? ['canvas', 'edit']
          : scale === 1
            ? ['one', 'hits', 'cached', 'open', 'canvas']
            : ['canvas']) {
          const tracing = session && mode !== 'hits';
          if (tracing) {
            events = [];
            await session.send('Tracing.start', {
              categories: 'devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline,v8',
              transferMode: 'ReportEvents',
            });
          }
          const a = c.sample();
          const window = await page.evaluate((m) => globalThis.run(m), mode);
          const core = c.elapsed(a);
          if (tracing) {
            const done = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve));
            await session.send('Tracing.end');
            await done;
            Object.assign(window, trace(events));
          }
          console.log(
            engine.name(),
            i,
            mode,
            window.wall,
            window.frames,
            window.calls,
            window.withCpu,
            window.stable,
            faults,
          );
          row[mode] = { ...core, window, faults, primaries: order.filter((x) => !x[1]).length };
          if (mode === 'edit') assert(order.length > 0 && order.every((x) => x[0] === tiles.indexOf(pick)));
          if (!watch && mode === 'canvas' && !i && engine === chromium) {
            const runs = order.filter((x) => !x[1]).map((x) => x[0]);
            assert(runs.length === window.frames && runs.every((x) => x >= 0));
            fs.writeFileSync(base + '/boardLayout' + scale, JSON.stringify(runs));
          }
          order.length = 0;
          assert(mode === 'hits' || window.stable >= 2);
        }
        await ctx.close();
        peer.socket.destroy();
        rows.push(row);
        save(engine.name() + suffix, rows);
      }
    } finally {
      await browser.close();
    }
  }
} finally {
  await c.stop();
}
