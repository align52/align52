// Drive the actual terminal processes through the UI and a core with its own data and home.
const { temporaryFolder } = require('./test-folder.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pageService: planService} = require('./page-service.cjs');
const {connectPage} = require('./page-service.cjs');
const { serve } = require('./motion-pages.cjs');
const root = path.resolve(__dirname, '..');
const film = process.argv.includes('--record');
const shots = process.env.ALIGN52_COUNTDOWN_OUT || path.join(root, 'output/rebuild/p31/countdowns');

async function check() {
  const tmp = temporaryFolder(path.join(os.tmpdir(), 'tt-end-'));
  const project = path.join(tmp, 'Rehearsal');
  fs.mkdirSync(project);
  for (const name of ['rehearsal', 'cues'])
    fs.writeFileSync(path.join(project, name + '.log'), name + ' is ready\n');
  const core = await planService(tmp, undefined, { ...process.env, SHELL:'/bin/zsh', ZDOTDIR:path.join(tmp,'home') });
  const site = await serve(path.resolve(process.env.ALIGN52_SURFACE_DIST || path.join(root, 'ui/dist')));
  const browser = await require('./check-browser.cjs').launch();
  const size = {width:1100, height:660};
  const context = await browser.newContext({viewport:size, ...(film ? {recordVideo:{dir:tmp,size}} : {})});
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  if (process.argv.includes('--webkit')) await page.emulateMedia({reducedMotion:'reduce'});
  const tab = id => page.locator('.tab[data-id="' + id + '"]');
  const ending = id => page.locator('[data-ending="' + id + '"]');
  const state = id => core.rpc('terminal.runs', {id});
  // Asked again until it holds. `page.waitForFunction` takes the Promise of an async predicate as true at once, so a
  // wait for the service's word is made here.
  const until = async (what, holds) => {
    const end = Date.now() + 8000;
    while (!(await holds())) {
      if (Date.now() > end) throw new Error('No ' + what + ' within 8 s');
      await new Promise((done) => setTimeout(done, 50));
    }
  };
  const runs = id => page.evaluate(id => __ws.call('terminal.runs', {id}), id);
  // The typed command itself runs: a login shell's own start runs programs of its own (/etc/zprofile's path_helper,
  // /etc/zshrc's locale on a Mac), which the service names as running too.
  const run = async (id, command) => {
    await page.waitForFunction(id => __ws.engines.get(id)?.attached, id);
    await page.evaluate(({id,command}) => __ws.engines.get(id).type(command + '\r'), {id, command});
    await until(command + ' running', async () => {
      const now = await runs(id);
      return now.state === 'running' && now.what.includes(command);
    });
  };
  const shot = async name => {
    if (film || process.env.ALIGN52_COUNTDOWN_OUT) {
      fs.mkdirSync(shots, {recursive:true});
      await page.screenshot({path:path.join(shots, name + '.png')});
      await page.waitForTimeout(950);
    }
  };
  const menu = async (key, item) => {
    await key.click({button:'right'});
    assert(await page.evaluate(item => __ws.choose(item), item), item);
  };
  try {
    await core.rpc('put', {c:'prefs', id:'setup_hidden', patch:true});
    await connectPage(page, core, site.url);
    await page.waitForFunction(() => window.__ws?.ui.ready);
    await page.evaluate(project => { window.testFolder = project; __ws.menu.dry = true; }, project);
    await page.getByRole('button', {name:'Open a folder…',exact:true}).click();
    await page.locator('.pb-port').waitFor();
    const projectId = await page.evaluate(() => __ws.ui.view);
    // The board in a tab window of its own: the Project tab moved out of the main window.
    await page.evaluate(p => __ws.setLayout(p, __ws.L.takeOut(__ws.layout(p), 'project', 'w1')), projectId);
    assert.deepEqual(await page.evaluate(p => __ws.L.tabs(__ws.layout(p).windows.w1), projectId), ['project']);
    const second = await context.newPage();
    await connectPage(second,core,site.url,'?project='+projectId+'&window=w1');
    await second.waitForFunction(()=>window.__ws?.ui.ready);
    await page.bringToFront();
    const launch = (title, axis) => page.evaluate(({title,axis}) => __ws.newTerminal(__ws.ui.view, {title,axis}), {title,axis});
    // “Ending running work”. An attached PTY can still be running shell startup.
    // Wait for a command to finish before testing the idle-shell close path.
    const idleShell = async title => {
      const id = await launch(title);
      await page.waitForFunction(id => __ws.engines.get(id)?.attached, id);
      await page.evaluate(id => __ws.engines.get(id).type("printf '%s%s\\n' shell ready\r"), id);
      await until('an idle shell', async () =>
        await page.evaluate(() => __ws.text().includes('shellready')) && (await runs(id)).state === 'idle');
      return id;
    };
    const idle = await idleShell('Shell');
    await tab(idle).click();
    await page.keyboard.press('Meta+w');
    await tab(idle).waitFor({state:'detached'});
    assert.deepEqual(await page.locator('.ending-row,.sheet').allInnerTexts(), []);
    assert.equal((await state(idle)).state, 'ended');
    const a = await launch('Rehearsal log');
    await run(a, 'tail -f rehearsal.log');
    const b = await launch('Cue log', 'x');
    await run(b, 'tail -f cues.log');
    await tab(a).click();
    await tab(a).locator('..').locator('.x').click();
    await ending(a).getByRole('timer',{name:'in 10 s'}).waitFor();
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.equal(await second.locator('[role=dialog],.ending-row').count(),0);
    await shot('tab-start');
    await tab(b).click();
    await page.keyboard.press('Meta+Backspace');
    await ending(b).getByRole('timer',{name:'in 10 s'}).waitFor();
    assert.equal(await page.locator('.pane:has(.ending-row)').count(), 2);
    for (const pane of await page.locator('.pane:has(.ending-row)').all()) {
      assert((await pane.locator('.surface').boundingBox()).height > 400, 'Scrollback stays visible during the countdown');
    }
    if (process.argv.includes('--webkit')) {
      assert.equal(await ending(a).evaluate(row => row.getAnimations({subtree:true}).length), 0);
    }
    await shot('both');
    await ending(a).getByRole('button',{name:'Undo'}).click();
    await ending(a).waitFor({state:'detached'});
    assert.equal((await state(a)).state,'running');
    await shot('tab-undo');
    await tab(b).click();
    await page.keyboard.press('Escape');
    await ending(b).waitFor({state:'detached'});
    assert.equal((await state(b)).state,'running');
    await page.keyboard.press('Meta+Backspace');
    await ending(b).getByRole('timer',{name:'in 10 s'}).waitFor();
    await shot('stop-start');
    await ending(b).getByRole('button',{name:'Undo'}).click();
    await ending(b).waitFor({state:'detached'});
    await shot('stop-undo');
    // Stop pressed again retains this very terminal and the last lines it read.
    await tab(b).click();
    await page.keyboard.press('Meta+Backspace');
    await ending(b).waitFor();
    await page.keyboard.press('Meta+Backspace');
    await page.waitForFunction(id => __ws.records.terminals.get(id).state !== 'running', b);
    assert.equal(await tab(b).count(),1);
    assert((await page.evaluate(id => __ws.text(id), b)).includes('cues is ready'));
    await menu(tab(a), 'Move to sidebar');
    await tab(a).waitFor({state:'detached'});
    assert.equal((await state(a)).state,'running');
    const deck = page.locator('.deck');
    const before = await deck.boundingBox();
    assert(before && before.height > 400, 'The project is visible before closing');
    const stableDeck = async stage => {
      const at = await deck.boundingBox();
      assert(at && Object.keys(before).every(k => Math.abs(at[k]-before[k])<=.5),
        'Countdown moved the deck '+JSON.stringify({stage,before,at}));
    };
    await menu(page.locator('.srow[data-id="'+a+'"] .row'),'Stop session');
    await ending(a).getByRole('button',{name:'Stop now'}).waitFor();
    await stableDeck('background stop');
    assert.equal(await page.getByRole('dialog').count(),0);
    assert.equal(await second.locator('[role=dialog],.ending-row').count(),0);
    await ending(a).getByRole('button',{name:'Undo'}).click();
    assert.equal((await state(a)).state,'running');
    await stableDeck('background Undo');
    const projectRow = page.locator('section.ws[data-workspace="'+projectId+'"] .row.w');
    await menu(projectRow, 'Close project');
    await ending(projectId).getByText('in 10 s').waitFor();
    assert.equal(await second.locator('[role=dialog],.ending-row').count(),0);
    assert((await ending(projectId).innerText()).includes('1 terminal'));
    assert(((await ending(projectId).getAttribute('aria-label')) || '').includes('rehearsal.log'));
    assert((await deck.boundingBox()).height > 400, 'Closing the project keeps its layout visible');
    await stableDeck('project close');
    await shot('project-start');
    await ending(projectId).getByRole('button',{name:'Undo'}).click();
    await ending(projectId).waitFor({state:'detached'});
    assert.equal((await state(a)).state,'running');
    await stableDeck('project Undo');
    await shot('project-undo');
    await menu(projectRow, 'Close project');
    await ending(projectId).waitFor();
    await page.locator('.bar .newt').focus();
    await page.keyboard.press('Escape');
    await ending(projectId).waitFor({state:'detached'});
    assert.equal((await state(a)).state,'running');
    await page.locator('.srow[data-id="'+a+'"] .row').click();
    await page.keyboard.press('Meta+w');
    await ending(a).waitFor();
    await ending(a).getByRole('timer',{name:'in 1 s',exact:true}).waitFor({timeout:12000});
    assert.equal((await state(a)).state,'running');
    await tab(a).waitFor({state:'detached'});
    assert.equal((await state(a)).state,'ended');
    const c = await launch('Cue log');
    await run(c,'tail -f cues.log');
    await tab(c).click();
    await page.keyboard.press('Meta+Backspace');
    await ending(c).waitFor();
    // The original session still owns Stop now after the person selects another tab.
    await tab(b).click();
    await ending(c).getByRole('button',{name:'Stop now'}).click();
    await page.waitForFunction(id => __ws.records.terminals.get(id).state !== 'running', c);
    assert.equal(await tab(c).count(),1);
    assert.equal(await page.evaluate(()=>__ws.current().id),b);
    const confirm = await launch('Cue log');
    await run(confirm,'tail -f cues.log');
    await page.evaluate(() => __ws.open({kind:'settings',at:'appearance'}));
    await page.getByLabel('Font', {exact:true}).waitFor();
    assert.equal(await page.getByRole('tab', {name:/^Behaviour\b/}).count(), 0);
    assert.equal(await page.getByRole('radiogroup', {name:'Before ending a running session'}).count(), 0);
    assert.equal(await page.locator('.set-pane').getByText(/Count down 10 s|End at once|Before ending/).count(), 0);
    await page.keyboard.press('Escape');
    await tab(confirm).click();
    await page.keyboard.press('Meta+w');
    await ending(confirm).waitFor();
    await page.keyboard.press('Meta+w');
    await tab(confirm).waitFor({state:'detached'});
    const sidebar = await launch('Rehearsal log');
    await run(sidebar,'tail -f rehearsal.log');
    await menu(tab(sidebar),'Move to sidebar');
    const pane = await launch('Cue log');
    await run(pane,'tail -f cues.log');
    await menu(projectRow,'Close project');
    await ending(projectId).getByRole('button',{name:'Close now'}).click();
    await projectRow.waitFor({state:'detached'});
    for (const id of [sidebar,pane]) assert.equal((await state(id)).state,'ended');
    assert.equal(await page.locator('[role=dialog],.ending-row').count(), 0);
    await page.getByRole('button', {name:'Open a folder…',exact:true}).click();
    await projectRow.waitFor();
    const quiet = await idleShell('Idle shell');
    await menu(projectRow, 'Close project');
    await projectRow.waitFor({state:'detached',timeout:3000});
    assert.equal((await state(quiet)).state, 'ended');
    assert.equal(await page.locator('[role=dialog],.ending-row').count(), 0);
    console.log('Idle close, two live deadlines, Undo, focused Esc, second press, expiry, retained history, sidebar shutdown and fixed countdown passed.');
  } finally {
    await context.close();
    if (film) await page.video().saveAs(path.join(root,'output/rebuild/motion/close-countdown.webm'));
    await browser.close();
    await site.close();
    await core.close();
    fs.rmSync(tmp,{recursive:true,force:true});
  }
}
check().catch(e => { console.error(e); process.exitCode = 1; });
