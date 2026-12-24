// Exercise the same preview record across file types and authors. Raw cached text must never become frame markup.
const assert = require('node:assert/strict');
const path = require('node:path');
const { webkit } = require('playwright');
const { serve, open } = require('../motion-pages.cjs');
const { fixture } = require('../craft-scenes.cjs');

async function run() {
  const ui = await serve(path.resolve('ui/dist'));
  let browser;
  try {
    browser = await webkit.launch();
    for (const remote of [false, true]) {
      const { records, id, ids } = fixture('one', 'preview');
      if (remote) records.remoteRoute = { target: '00000000-0000-4000-8000-000000000001', generation: 1 };
      const target = '/fixture/still.html';
      records.reads = { [target]: { kind: 'html', text: '<h1>Agent still</h1>' } };
      const page = await open(browser, { url: ui.url, records, label: 'workspace' });
      await page.waitForFunction(() => window.__ws?.ui.ready);
      await page.evaluate(({ id, terminal, target }) => {
        __ws.show(id);
        const preview = { id: 'preview-still', terminal_id: terminal, project_id: id, rev: 120, target, title: 'Still', kind: 'file', by: 'agent' };
        const tree = { id: 'preview', tabs: [terminal, preview.id], active: preview.id };
        __fake.push({ t: 'change', rev: 120, sets: [{ c: 'previews', put: [preview] }] });
        __fake.push({ t: 'change', rev: 121, sets: [{ c: 'layouts', put: [{ id, rev: 121, tree: { tree, selected: 'preview', sizes: {}, background: [] } }] }] });
      }, { id, terminal: ids.id, target });
      const frame = page.frameLocator('iframe.picture-frame');
      await frame.getByRole('heading', { name: 'Agent still' }).waitFor();
      const policy = await frame.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
      for (const directive of ["default-src 'none'", "img-src data:", "connect-src 'none'", "script-src 'none'"]) assert.ok(policy.split('; ').includes(directive));
      assert.equal(await page.locator('iframe.picture-frame').getAttribute('sandbox'), '');
      // A person-selected file can also leave text in this view's cache.
      await page.evaluate(target => {
        __fake.records.reads[target] = { kind: 'text', text: '<b>Cached plain text</b>' };
      }, target);
      await page.getByRole('button', { name: /^Reload preview/ }).first().click();
      await page.getByText('<b>Cached plain text</b>', { exact: true }).waitFor();
      await page.evaluate(target => {
        const p = __ws.records.previews.get('preview-still');
        __fake.push({ t: 'change', rev: 122, sets: [{ c: 'previews', put: [{ ...p, rev: 122, by: 'person' }] }] });
        __fake.records.reads[target] = { kind: 'html', text: '<h1>Person still</h1>' };
      }, target);
      await page.getByRole('button', { name: /^Reload preview/ }).first().click();
      await page.waitForFunction(() => !document.body.innerText.includes('<b>Cached plain text</b>'));
      await page.evaluate(() => {
        const p = __ws.records.previews.get('preview-still');
        __fake.push({ t: 'change', rev: 123, sets: [{ c: 'previews', put: [{ ...p, rev: 123, by: 'agent' }] }] });
      });
      const output = page.locator('iframe.picture-frame');
      await output.waitFor({state:'attached'});
      assert.doesNotMatch(await output.getAttribute('srcdoc'), /Cached plain text/);
      await page.context().close();
    }
  } finally {
    await browser?.close();
    await ui.close();
  }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
