// The workspace receives a registered remote URL and the host's forwarded URL.
// Only the forwarded origin serves the fixture. The Rust check exercises PortDial.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const { PNG } = require(path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/utilsBundle.js'));
const { webkit } = require('playwright');
const { serve, open } = require('../motion-pages.cjs');
const { fixture } = require('../craft-scenes.cjs');

async function run() {
  const ui = await serve(path.resolve('ui/dist'));
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<title>Rehearsal timer</title><style>body{background:#181b20;color:#ddd;font:18px system-ui;margin:32px}h1{font-size:26px}time{font:42px ui-monospace,monospace}</style><h1>Rehearsal timer</h1><time>04:32</time>');
  });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const forwarded = 'http://127.0.0.1:' + server.address().port + '/timer';
    browser = await webkit.launch();
    const { records, id, ids } = fixture('one', 'preview');
    records.remoteRoute = { target: '00000000-0000-4000-8000-000000000001', generation: 3 };
    for (const width of [720, 1180]) {
      const page = await open(browser, { url: ui.url, records, label: 'workspace', dpr: 1, viewport: {width, height: 720} });
      await page.waitForFunction(() => window.__ws?.ui.ready);
      await page.evaluate(({ id, terminal, forwarded }) => {
        const runtime = window.__TAURI_INTERNALS__;
        const invoke = runtime.invoke.bind(runtime);
        runtime.invoke = (name, args, opts) => {
          // Headless layout fixture for the native child. The detached WKWebView
          // test separately drives the real authenticated proxy and policy.
          if (name === 'page_surface' && args.action.kind === 'server') {
            if (args.action.preview_id !== 'remote-preview' || args.action.address !== forwarded) throw Error('Wrong preview surface');
            const frame = document.createElement('iframe');
            frame.className = 'fixture-child';
            frame.src = forwarded;
            document.querySelector('.page-live-surface').replaceChildren(frame);
            return Promise.resolve();
          }
          if (name === 'bridge_host') {
            const call = JSON.parse(args.frame);
            if (call.name === 'host.frame' && call.args.preview === 'remote-preview') {
              return Promise.resolve(JSON.stringify({ t: 'reply', id: call.id, ok: { base: forwarded, url: forwarded, listens: true } }));
            }
          }
          return invoke(name, args, opts);
        };
        __ws.show(id);
        const preview = { id: 'remote-preview', rev: 120, terminal_id: terminal, project_id: id,
          target: 'http://localhost:5173/timer', title: 'Rehearsal timer', kind: 'web', by: 'device' };
        const tree = { id: 'preview', tabs: [terminal, preview.id], active: preview.id };
        __fake.push({ t: 'change', rev: 120, sets: [{ c: 'previews', put: [preview] }] });
        __fake.push({ t: 'change', rev: 121, sets: [{ c: 'layouts', put: [{ id, rev: 121, tree: { tree, selected: 'preview', sizes: {}, background: [] } }] }] });
      }, { id, terminal: ids.id, forwarded });
      const output = process.env.A52RT_PREVIEW_SHOTS || 'build/remote-preview-pictures';
      fs.mkdirSync(output, { recursive: true });

      await page.frameLocator('iframe.fixture-child').getByText('04:32').waitFor();
      assert.equal(await page.locator('iframe.fixture-child').getAttribute('src'), forwarded);
      assert.equal(await page.locator('.pv-external').count(), 0);
      assert.equal(await page.locator('iframe.pv-f').count(), 0);
      // A WebKit iframe can have a DOM before its surface has been composited
      // after a responsive layout change. Verify the fixture's background pixels.
      const photo = path.join(output, width + '.png');
      await page.waitForFunction(w => innerWidth === w, width);
      let painted = false;
      const end = Date.now() + 10000;
      do {
        const area = await page.locator('iframe.fixture-child').boundingBox();
        if (!area || area.width < 150) continue;
        await page.screenshot({path: photo, animations: 'disabled'});
        const point = [area.x + area.width / 2, area.y + area.height / 2].map(Math.floor);
        const png = PNG.sync.read(fs.readFileSync(photo));
        const start = (point[1] * png.width + point[0]) * 4;
        painted = png.data.subarray(start, start + 3).equals(Buffer.from([24, 27, 32]));
      } while (!painted && Date.now() < end);
      assert.ok(painted, 'The remote preview must be painted in the saved screenshot');
      // Deliver the host destination before the project subscription catches up.
      // A stale detached-window mark must never turn this into a focus-taking host call.
      if (width === 720) {
        const project = '019a8b6c-7d10-7000-8000-00000000f001';
        await page.evaluate(({ id, project }) => {
          window.fixtureFront = 0;
          const runtime = window.__TAURI_INTERNALS__;
          const invoke = runtime.invoke.bind(runtime);
          runtime.invoke = (name, args, opts) => {
            if (name === 'bridge_host') {
              const call = JSON.parse(args.frame);
              if (call.name === 'host.window' && call.args.do === 'front') window.fixtureFront++;
            }
            return invoke(name, args, opts);
          };
          __ws.ui.out.add(project);
          __fake.emit({ do: 'focus', at: 'remote-project:' + project });
          __fake.push({ t: 'change', rev: 122, sets: [{ c: 'projects',
            put: [{ ...__ws.records.projects.get(id), id: project, folder: '/fixture/second', open: true }] }] });
        }, { id, project });
        await page.waitForFunction(id => __ws.ui.view === id, project);
        assert.equal(await page.evaluate(() => window.fixtureFront), 0);
      }
      await page.context().close();
    }
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
    await ui.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
