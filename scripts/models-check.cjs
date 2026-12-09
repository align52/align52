// “Settings › Models”: drive the sidebar local model column, Settings › Models,
// and the project context menu's local terminal option. The host and loopback server are fixtures.
const assert = require('node:assert/strict');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');

async function check() {
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await engine.launch();
  try {
    const records = scene('normal');
    const project = records.projects.find(p => p.kind === 'folder');
    const model = process.env.ALIGN52_TEST_MODEL || 'qwen3:4b';
    const address = process.env.ALIGN52_TEST_OLLAMA || 'http://127.0.0.1:11434/v1';
    records.prefs = [...records.prefs.filter(p => p.id !== 'own_model'), {id:'own_model',value:{model,address},rev:1}];
    records.localAgents = ['codex', 'claude'];
    const localSession = records.sessions[0];
    Object.assign(localSession, {local_server:address, model:'qwen3-coder:30b-with-a-long-name',name:'Project key'});
    const page = await open(browser, { label:'workspace', records, url:server.url });
    const sidebarRow = page.locator('.srow .row[data-id="' + localSession.terminal_id + '"]');
    const bounds = await sidebarRow.locator('.lbl .session-name').boundingBox();
    const modelBounds = await sidebarRow.locator('.lbl .model-name').boundingBox();
    assert.ok(bounds && modelBounds && bounds.x + bounds.width <= modelBounds.x + 1 && modelBounds.y < bounds.y + bounds.height, 'The session and its model occupy separate columns on the same line');
    assert.ok(modelBounds.width > 30, 'The local model beside its agent mark has room');
    await page.evaluate(() => window.__ws.open({kind:'settings', at:'models'}));
    const pane = page.locator('.settings');
    for (const name of ['ChatGPT', 'Local model', 'Agents on the local model']) {
      await pane.getByText(name,{exact:true}).first().waitFor();
    }
    await page.evaluate(() => {window.__ws.dismiss(); window.__ws.menu.dry = true;});
    await page.locator('.row.w').filter({hasText: project.name}).first().click({button:'right'});
    const localTerminal = await page.evaluate(name => {
      const item = window.__ws.menu.items.find(i => i.text === name);
      if (item) item.do();
      return !!item;
    }, 'Codex on ' + model);
    assert.ok(localTerminal, 'the project menu offers a local Codex terminal');
    await page.waitForFunction(() => window.__fake.sent?.text === '' && window.__fake.sent?.agent === 'codex');
    assert.deepEqual(page.errors, []);
    console.log('Sidebar local model, Models rows and local terminal menu passed.');
  } finally {
    await browser.close();
    await server.close();
  }
}
check().catch(e => { console.error(e);process.exitCode = 1; });
