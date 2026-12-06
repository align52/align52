// “Routing”: exercise the shared Composer with both browser engines.
const assert = require('node:assert/strict');
const path = require('node:path');
const checkEngines = require('./check-engines.cjs');
const { serve, open, projectComposer: showComposer } = require('./motion-pages.cjs');

async function check(engine, url) {
  const browser = await engine.launch();
  try {
    const {records} = require('./craft-scenes.cjs').fixture('many','board');
    const project = records.projects.find(p => p.kind === 'folder' && p.open);
    const session = records.sessions.find(s => s.state === 'working');
    records.hints = { [project.name]: {confidence:'clear', to:{project:project.id}, brief:'', said:null} };
    const page = await open(browser, {label:'workspace', records, url});
    await showComposer(page, project.id);
    const input = page.locator('.sheet textarea:visible');
    const picker = page.locator('.sheet .cap-agent'), talk = page.locator('.sheet').getByRole('button', {name:'Talk', exact:true});
    const start = page.locator('.sheet button[type=submit]');
    for (const draft of ['', 'Tab through the foot']) {
      await input.fill(draft);
      await picker.focus();
      for (const target of [input, talk, ...(draft ? [start] : [])]) {
        await page.keyboard.press('Tab');
        assert.equal(await target.evaluate(el => el === document.activeElement), true);
      }
      assert.equal(await start.isEnabled(), !!draft);
    }
    await input.fill('');
    await input.focus();
    const mac = await page.evaluate(() => /Mac|iPhone|iPad/.test(navigator.userAgent));
    assert.equal(await input.getAttribute('writingsuggestions'), mac ? 'false' : null);
    const send = async text => { await input.fill(text); await input.press('Enter'); };
    await input.press('Meta+k');
    const places = page.locator('.places-list:visible');
    await places.waitFor();
    assert.equal(await places.locator('[data-to=later]').count(), 0);
    assert.equal(await places.getByText('For later', { exact: true }).count(), 0);
    await places.locator(`[data-to="${project.id}"]`).click();
    await places.waitFor({ state: 'detached' });
    await send('Draw the clock');
    await page.waitForFunction(() => window.__fake.sent?.text === 'Draw the clock');
    assert.equal(await page.evaluate(() => window.__fake.sent.project_id), project.id);
    await showComposer(page, project.id);
    await send(project.name);
    await page.waitForFunction(id => window.__fake.shown?.at === 'project:' + id && window.__ws.ui.view === id, project.id);
    assert.equal(await page.evaluate(() => window.__fake.calls.filter(c => c === 'thought.capture').length), 1);
    assert.equal(await page.locator('.cap-ask,.cap-hold,.cap-weight,.weight-list').count(), 0);
    await showComposer(page, project.id);
    await input.press('Meta+j');
    const agentsMenu = page.locator('.agent-list:visible');
    await agentsMenu.waitFor();
    assert.equal(await agentsMenu.locator('.cap-weight').count(), 0);
    await page.keyboard.press('Escape');
    await agentsMenu.waitFor({state:'detached'});
    await picker.click();
    await agentsMenu.waitFor();
    const usual = await picker.getAttribute('data-agent');
    const other = agentsMenu.locator(`[role=option][data-agent]:not([data-agent="${usual}"]):not([data-s=off]):not([data-model])`).first();
    const selected = await other.getAttribute('data-agent');
    await other.click();
    await agentsMenu.waitFor({ state: 'detached' });
    await send('Use the selected agent');
    await page.waitForFunction(agent => __fake.sent?.agent === agent, selected);
    await page.waitForFunction(() => __ws.ui.sheet === null);
    await showComposer(page, project.id);
    assert.equal(await picker.getAttribute('data-agent'), usual);
    await input.press('Meta+l');
    assert.equal(await page.locator('.weight-list').count(), 0);
    await page.evaluate(id => __ws.open({kind:'capture',session:id}), session.id);
    await input.fill('Update the tide clock');
    await page.locator('.capture button[type=submit]').click();
    await page.waitForFunction(id => window.__fake.sent?.session_id === id, session.id);
    await page.waitForFunction(() => __ws.ui.sheet === null);
    await page.evaluate(id => __ws.open({kind:'session',id}), session.id);
    await page.locator('.sheet .sx').waitFor();
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => __ws.ui.sheet === null);
    assert.deepEqual(page.errors, []);
    console.log(engine.name() + ' passed place list, project switching and direct capture.');
    const refused = await open(browser, {label:'workspace', records:{...records,refuse:'The project closed.'}, url});
    await showComposer(refused, project.id);
    const retry = refused.locator('#capture-input');
    await retry.fill('Keep my words');
    await retry.press('Enter');
    await refused.waitForFunction(() => document.querySelector('#capture-input').value === 'Keep my words' && window.__fake.sent);
    assert.deepEqual(refused.errors, []);
  } finally { await browser.close(); }
}
(async () => {
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const failures = [];
  try { for (const engine of checkEngines()) {
    try { await check(engine,server.url); } catch (error) { failures.push(error); }
  } }
  finally { await server.close(); }
  if (failures.length) throw new AggregateError(failures,'Composer checks failed');
})().catch(e => { console.error(e); process.exitCode = 1; });