// The shipped pane, through the same fixture-core connection as the Project tab.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { pageService } = require('./page-service.cjs');
const { open, serve } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { spawnSync } = require('node:child_process');

const { timelineFixture, verifyReport } = require('./fixtures/timeline.cjs');

async function main() {
  const temp = temporaryFolder();
  const root = path.join(temp, 'tidepool');
  fs.mkdirSync(path.join(root, '.align52/project'), { recursive: true });
  const { files, requests, endpoint, close } = await timelineFixture(root);
  const core = await pageService(temp);
  const served = await serve(path.resolve(__dirname, '../ui/dist'));
  let browser;
  try {
    const records = scene('beside'),
      project = records.ids.projects.cuegrid;
    const layout = records.layouts.find(l => l.id === project).tree;
    layout.tree = {...layout.tree.first, tabs:[...layout.tree.first.tabs,...layout.tree.second.tabs]};
    await core.rpc('project.add', { id: project, folder: root });
    const cli = (...args) =>
      spawnSync(core.exe, args, {
        cwd: root,
        env: { PATH: process.env.PATH, HOME: path.join(temp, 'home'), CODEX_THREAD_ID: 'fixture' },
        encoding: 'utf8',
      });
    assert.match(
      cli('show', ...files, '--in', 'interface').stdout,
      /Showed interface\/tide-window as a draft/,
    );
    const missing = cli('show', 'timelin.html');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Cannot read timelin.html.*Nearest: timeline.html/);
    const absent = cli('built', 'interface/papr-tide-gauge');
    assert.equal(absent.status, 1);
    assert.match(absent.stderr, /Nearest: interface\/tide-window/);
    assert.equal(cli('show', 'private-note.html', 'other-page.js').status, 0);
    const constructs = {
      srcdoc: `<iframe srcdoc="<script>parent.postMessage('still-executed','*')</script><img src='${endpoint}/srcdoc'>"></iframe>`,
      address: `<a href="javascript:parent.postMessage('still-executed','*')">Activate</a>`,
      refresh: `<meta http-equiv="refresh" content="0;url=${endpoint}/refresh">`,
      object: `<object data="${endpoint}/object"></object>`,
      embed: `<embed src="${endpoint}/embed">`,
    };
    for (const [name, markup] of Object.entries(constructs)) {
      fs.writeFileSync(path.join(root, name+'.html'), '<p>Still '+name+'</p>'+markup);
      assert.equal(cli('show',name+'.html','--in','interface','--as',name).status, 0);
    }
    const conn = await core.connect();
    const forward = (n, a) => (n === 'fixture.file' ? null : conn(n, a));
    forward.calls = conn.calls;
    Object.assign(
      records.projects.find((p) => p.id === project),
      { name: 'Tidepool', folder: root },
    );
    records.pageSurfaceFixture = true;
    browser = await engine.launch();
    const page = await open(browser, {
      label: 'workspace',
      records,
      url: served.url,
      viewport: { width: 1440, height: 900 },
      dpr: 1,
      query: '?project=' + project,
      init:
        'if(window===top){localStorage.setItem("align52.lastProject",' +
        JSON.stringify(project) +
        ');localStorage.setItem("align52-page-test","workspace");sessionStorage.setItem("align52-page-test","workspace");document.cookie="pageFixture=workspace"}',
      projectFixture: forward,
    });
    await page.getByRole('tab', {name:'Project', exact:true}).first().click();
    const tile = page.locator('[data-board-key="interface/tide-window"] .kit-tile');
    await tile.focus();
    await page.keyboard.press('Enter');
    const frame = page.frameLocator('.person-still iframe');
    await frame.getByText('24 minutes (still)', { exact: true }).waitFor();
    assert.equal(await frame.locator('script').count(), 0);
    const background = el => getComputedStyle(el).backgroundColor;
    assert.equal(await frame.locator('body').evaluate(background), 'rgb(244, 239, 228)');
    const dir = process.argv[process.argv.indexOf('--pictures') + 1];
    const shot = async (word) => {
      if (process.argv.includes('--pictures')) {
        fs.mkdirSync(dir, { recursive: true });
        await page
          .locator('.page-tab-view')
          .screenshot({ path: path.join(dir, word + '-' + engine.name() + '.png') });
      }
    };
    assert.ok(
      (await page.locator('.person-still iframe').boundingBox()).height > 400,
      'the fixture has room to read',
    );
    const downloads = [];
    page.on('download', (download) => downloads.push(download.suggestedFilename()));
    assert.deepEqual(
      await page.evaluate(() => [
        localStorage.getItem('align52-page-test'),
        sessionStorage.getItem('align52-page-test'),
        document.cookie.includes('pageFixture=workspace'),
      ]),
      ['workspace', 'workspace', true],
    );
    await shot('still');
    await page.getByRole('button', { name: 'Run page' }).click();
    const live = page
      .frameLocator('iframe[title="Closed page view"]')
      .frameLocator('iframe[title="Page content"]');
    await live.locator('#status[data-report]').waitFor();
    const report = JSON.parse(await live.locator('#status').getAttribute('data-report'));
    verifyReport(report);
    assert.equal(await live.locator('body').evaluate(background), 'rgb(244, 239, 228)');
    const slider = live.getByRole('slider');
    const before = await live.locator('#bar').boundingBox();
    await slider.click({ position: { x: 50, y: 5 } });
    await slider.press('Home');
    await slider.press('ArrowRight');
    await slider.press('End');
    await live.getByText('100 minutes (live)', { exact: true }).waitFor();
    assert.ok((await live.locator('#bar').boundingBox()).width > before.width);
    assert.deepEqual(
      await live
        .locator('#chart')
        .evaluate((el) => [...el.getContext('2d').getImageData(594, 18, 1, 1).data]),
      [40, 117, 119, 255],
    );
    await shot('running');
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(page.context().pages().length, 1);
    await page.getByRole('button', { name: 'Return to still' }).click();
    await frame.getByText('24 minutes (still)', { exact: true }).waitFor();
    assert.equal(await page.locator('iframe[title="Closed page view"]').count(), 0);
    assert.deepEqual(requests, []);
    await page.getByRole('button', { name: 'Run page' }).click();
    await live.locator('#status[data-report]').waitFor();
    assert.equal(cli('show', ...files, '--in', 'interface').status, 0);
    await frame.getByText('24 minutes (still)', { exact: true }).waitFor();
    assert.equal(await page.locator('iframe[title="Closed page view"]').count(), 0);
    await page.getByRole('button', { name: 'Run page' }).click();
    await live.locator('#status[data-report]').waitFor();
    await page.locator('.tabw.page-tab.on > button.x').click({ force: true });
    await page.locator('.page-opened').waitFor({ state: 'detached' });
    assert.equal(await page.locator('iframe[title="Closed page view"]').count(), 0);
    assert.deepEqual(downloads, []);
    assert.deepEqual(requests, []);
    await page.evaluate(() => {
      window.stillExecuted = false;
      window.addEventListener('message', e => { if (e.data === 'still-executed') window.stillExecuted = true; });
    });
    for (const name of Object.keys(constructs)) {
      await page.getByRole('tab', {name:'Project', exact:true}).first().click();
      await page.locator(`[data-board-key="interface/${name}"] .kit-tile`).dblclick();
      await frame.getByText('Still '+name, {exact:true}).waitFor();
      assert.equal(await frame.locator('iframe,object,embed,meta[http-equiv="refresh" i],[href],script').count(), 0, name);
      await page.getByRole('button', {name:'Run page', exact:true}).waitFor();
      if (name === 'address') await frame.locator('a').evaluate(a=>a.click());
      assert.equal(await page.evaluate(()=>window.stillExecuted), false, name);
      assert.deepEqual(requests, [], name);
      await page.locator('.tabw.page-tab.on > button.x').click({ force:true });
      await page.locator('.page-opened').waitFor({state:'detached'});
    }
    const first = await core.rpc('pages.list', { project_id: project });
    const changed = core.rpc('pages.list', { project_id: project, since: first.version });
    assert.equal(cli('built', 'interface/tide-window/paper').status, 0);
    assert.equal((await changed).pages.find(p=>p.name==='tide-window').state, 'truth');
    console.log(
      engine.name() +
        ': still, run, blocked requests, bridge isolation, click, return and index change passed',
    );
  } finally {
    await browser?.close();
    await close();
    await served.close();
    await core.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
