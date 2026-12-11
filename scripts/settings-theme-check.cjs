// Exercise the shipped Appearance controls and xterm engines over a fixture workspace.
// The real disposable service supplies the board pages and Statistics readings.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { pageService, connectPage } = require('./page-service.cjs');
const { boardUsage } = require('./fixtures/twelve-pages.cjs');
const { open, serve, scene, workspaceReady } = require('./motion-pages.cjs');
const { finishMotion } = require('./certain.cjs');

const themes = ['graphite', 'black', 'slate', 'umber'];
const now = new Date(2028, 2, 19, 16, 40).getTime();

async function seed(core, project) {
  for (const [file, html] of [
    ['rehearsal.html', '<link rel="stylesheet" href=".align52/kit.css"><section><h2>Rehearsal timer</h2><p>Four cues for the first act</p><div class="band"></div></section>'],
    ['stage.html', '<style>body{background:#234637}html[data-theme] body{background:#aabbcc}</style><body style="margin:0;color:#fbf4df"><h2>Stage left</h2><p>Stand by for cue four.</p></body>'],
  ]) {
    await core.rpc('pages.upload', { name:file, offset:0, bytes:[...Buffer.from(html)] });
    await core.rpc('pages.edit', { project_id:project, edit:{kind:'show', files:[file], area:'cues', name:file.split('.')[0],
      title:file === 'stage.html' ? 'Stage left' : 'Rehearsal timer', anchors:[], pieces:[], threads:[]} });
  }
}

async function sharedPreference(browser, core, url) {
  const first = await browser.newPage(), second = await browser.newPage();
  const chosen = (page, theme) => page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
  try {
    await Promise.all([first,second].map(async page => {
      await connectPage(page, core, url);
      await page.waitForFunction(() => window.__ws?.ui.ready);
    }));
    await core.rpc('put', {c:'prefs', id:'agent_commands', patch:[{agent:'claude',command:'claude'}]});
    await first.evaluate(() => __ws.open({kind:'settings',at:'agents'}));
    const input = first.getByLabel('Command that starts Claude Code',{exact:true});
    await input.fill('ROUTE="two words" EMPTY= claude --verbose');
    await input.press('Enter');
    const masked = 'ROUTE=•••• EMPTY=•••• claude --verbose';
    await first.waitForFunction(text=>document.querySelector('#command-claude')?.value===text,masked);
    await second.waitForFunction(text=>__ws.records.prefs.get('agent_commands')?.value[0]?.command===text,masked);
    await first.evaluate(() => __ws.open({kind:'settings',at:'appearance'}));
    await first.getByRole('radio', {name:'Umber',exact:true}).click();
    await Promise.all([chosen(first,'umber'), chosen(second,'umber')]);
    const next = await browser.newPage();
    try {
      await connectPage(next,core,url);
      await chosen(next,'umber');
      await core.rpc('put', {c:'prefs',id:'theme',patch:'graphite'});
      await Promise.all([first,second,next].map(page => chosen(page,'graphite')));
    } finally { await next.close(); }
  } finally { await first.close(); await second.close(); }
}

async function run() {
  const temp = temporaryFolder(), folder = path.join(temp, 'cuegrid');
  fs.mkdirSync(folder);
  const records = scene('beside', {now}), project = records.ids.projects.cuegrid;
  records.pageSurfaceFixture = true;
  const layout = records.layouts.find(l => l.id === project).tree;
  layout.tree = {...layout.tree.first, tabs:[...layout.tree.first.tabs, ...layout.tree.second.tabs]};
  const core = await pageService(temp);
  const out = process.argv.includes('--pictures') ? process.argv[process.argv.indexOf('--pictures') + 1] : null;
  let browser, server;
  try {
    await core.rpc('fixture.clock', {now});
    await core.rpc('project.add', {id:project, folder});
    await seed(core, project);
    await core.rpc('fixture.usage', boardUsage(project, now));
    server = await serve(path.resolve(__dirname, '../ui/dist'));
    browser = await engine.launch({headless:true});
    await sharedPreference(browser, core, server.url);
    for (const width of [720,1180]) {
      const page = await open(browser, {label:'workspace', records, url:server.url, fixed:now, dpr:1,
        viewport:{width,height:760}, projectFixture:await core.connect(),
        init:'localStorage.setItem("align52.lastProject",'+JSON.stringify(project)+')'});
      try {
        await workspaceReady(page);
        await page.emulateMedia({reducedMotion:'reduce'});
        page.setDefaultTimeout(10000);
        const shot = async (theme, name) => {
          await page.evaluate(() => document.fonts.ready);
          await finishMotion(page);
          if (!out) return;
          const dir = path.join(out, engine.name()+'-'+width, theme);
          fs.mkdirSync(dir, {recursive:true});
          await page.screenshot({path:path.join(dir,name+'.png'), animations:'disabled'});
        };
        for (const [index,theme] of themes.entries()) {
          await page.evaluate(id=>__ws.show(id), project);
          const tab = page.locator('.tab[data-id="'+records.ids.timer.terminal+'"]');
          await tab.click();
          await page.waitForFunction(()=>[...__ws.engines.values()].some(e=>e.term.buffer.active.getLine(0)?.translateToString(true)));
          await page.evaluate(()=>__ws.open({kind:'settings',at:'appearance'}));
          const group = page.getByRole('radiogroup', {name:'Theme', exact:true});
          const radio = group.getByRole('radio').nth(index);
          if (index === 1) {
            await group.getByRole('radio').first().focus();
            await page.keyboard.press('ArrowRight');
            assert.ok(await radio.evaluate(el => el === document.activeElement));
            assert.equal(await radio.getAttribute('aria-checked'), 'false');
            await page.keyboard.press('Enter');
          } else await radio.click();
          await page.waitForFunction(t=>document.documentElement.dataset.theme === t, theme);
          assert.equal(await radio.getAttribute('aria-checked'), 'true');
          assert.ok(await page.evaluate(() => {
            const css = getComputedStyle(document.documentElement);
            return [...__ws.engines.values()].every(e => {
              const t = e.term.options.theme;
              return t.foreground === css.getPropertyValue('--terminal-text').trim() &&
                t.background === css.getPropertyValue('--bg').trim()+'00' &&
                ['black','red','green','yellow','blue','magenta','cyan','white'].every(name =>
                  [false,true].every(bright => t[bright ? 'bright'+name[0].toUpperCase()+name.slice(1) : name] ===
                    css.getPropertyValue('--ansi-'+(bright?'bright-':'')+name).trim()));
            });
          }));
          for (const enabled of [false,true]) {
            for (const id of ['terminal_bold_bright','terminal_contrast']) {
              await page.evaluate(([id,value])=>__ws.call('put',{c:'prefs',id,patch:value}), [id,enabled]);
            }
            await page.waitForFunction(on=>[...__ws.engines.values()].every(e =>
              e.term.options.drawBoldTextInBrightColors === on && e.term.options.minimumContrastRatio === (on ? 4.5 : 1)),enabled);
          }
          await page.locator('.theme-label').hover();
          await shot(theme,'settings');
          await page.keyboard.press('Escape');
          await group.waitFor({state:'detached'});
          await shot(theme,'terminal');
          await page.evaluate(id=>__ws.open({kind:'session',id}), records.ids.timer.session);
          await page.locator('[role=dialog]').waitFor();
          await shot(theme,'sheet');
          await page.keyboard.press('Escape');
          await page.locator('[role=dialog]').waitFor({state:'detached'});
          await page.getByRole('tab',{name:'Project',exact:true}).first().click();
          const board = page.getByRole('button',{name:'Board',exact:true}).last();
          if (await board.isVisible()) await board.click();
          const kit = page.frameLocator('[data-board-key="cues/rehearsal"] iframe');
          const authored = page.frameLocator('[data-board-key="cues/stage"] iframe');
          await kit.getByText('Four cues for the first act').waitFor();
          const bg = await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor);
          assert.equal(await kit.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),bg);
          assert.equal(await authored.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(35, 70, 55)');
          await shot(theme,'board');
          const other = themes[(index + 1) % themes.length];
          for (const choice of [other, theme]) {
            await page.evaluate(t => __ws.call('put', {c:'prefs',id:'theme',patch:t}), choice);
            await page.waitForFunction(t => document.documentElement.dataset.theme === t, choice);
            const ground = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
            assert.equal(await kit.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),ground);
            assert.equal(await authored.locator('body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(35, 70, 55)');
          }
          await page.getByRole('button',{name:'Statistics',exact:true}).last().click();
          await page.locator('.st-pn').first().waitFor();
          await shot(theme,'statistics');
          console.log(engine.name(),width,theme);
        }
        // Playwright's document-start fixture is also offered to sandboxed frames.
        assert.deepEqual(page.errors.filter(message => !message.startsWith("Blocked script execution in 'about:srcdoc'")),[]);
      } catch (error) {
        console.error(await page.locator('body').innerText(), page.errors);
        throw error;
      } finally { await page.context().close(); }
    }
  } finally { await browser?.close(); await server?.close(); await core.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
