// “Settings › Models” and “Routing”: drive the same controls on Home and in
// Settings that a person uses. The host and the configured loopback server are fixtures.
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
    for (const name of ['ChatGPT', 'Local model', 'The helper runs on', 'The helper does', 'Agents on the local model']) {
      await pane.getByText(name,{exact:true}).first().waitFor();
    }
    assert.equal(await page.locator('#set-tab-placing').count(), 0);
    assert.equal(await pane.locator('.model-jobs').first().getByRole('switch').count(), 5);
    const job = pane.locator('.model-jobs').first().getByRole('switch').first();
    await job.click();
    await page.waitForFunction(() => window.__fake.records.prefs.find(p => p.id === 'model_choices')?.value.jobs.first_draft === false);
    await page.evaluate(() => __ws.dismiss());
    const samples = {};
    for (const agent of ['codex', 'claude']) {
      for (const local of [true,false]) {
        await require('./motion-pages.cjs').projectComposer(page, project.id);
        await page.locator('.cap-agent').first().click();
        const option = 'button[data-agent="' + agent + '"]' + (local ? '[data-model]' : ':not([data-model])');
        await page.locator(option).first().click();
        assert.equal(await page.locator('.cap-agent').first().getAttribute('data-agent'), agent);
        const field = page.locator('#capture-input');
        const text = local ? 'What does this project make, and which colour is decided? Reply with only the flower and the colour from your brief. Do not use tools.' : 'Describe the next tide';
        const previous = await page.evaluate(() => window.__fake.sent?.id);
        await field.fill(text);
        await field.press('Enter');
        await page.waitForFunction(id => window.__fake.sent && window.__fake.sent.id !== id, previous);
        const sent = await page.evaluate(() => window.__fake.sent);
        // The ordinary default is implicit in a capture. Every local selection names its agent.
        if (local || sent.agent !== undefined) assert.equal(sent.agent, agent);
        assert.equal(sent.local_server, local ? address : undefined);
        assert.equal(sent.text,text);
        if (local) { assert.equal(sent.model,model); samples[agent] = sent; }
      }
    }
    // The live Rust check replays the picker captures in its own temporary project.
    if (process.env.ALIGN52_TEST_PICKER_SAMPLE) {
      require('node:fs').writeFileSync(process.env.ALIGN52_TEST_PICKER_SAMPLE, JSON.stringify(samples));
    }
    await page.evaluate(() => {window.__ws.dismiss(); window.__ws.menu.dry = true;});
    await page.locator('.row.w').filter({hasText: records.projects.find(p => p.kind === 'folder').name}).first().click({button:'right'});
    const localTerminal = await page.evaluate(name => {
      const item = window.__ws.menu.items.find(i => i.text === name);
      if (item) item.do();
      return !!item;
    }, 'Codex on ' + model);
    assert.ok(localTerminal, 'the project menu offers a local Codex terminal');
    await page.waitForFunction(() => window.__fake.sent?.text === '' && window.__fake.sent?.agent === 'codex');
    assert.deepEqual(page.errors, []);
    console.log('Models rows, job switch, local picker and ordinary picker passed.');
  } finally {
    await browser.close();
    await server.close();
  }
}
check().catch(e => { console.error(e);process.exitCode = 1; });
