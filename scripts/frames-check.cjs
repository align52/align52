// Package 23. Drive the controls in the built window. The host picker and
// microphone use the same disposable fixtures as the other surface checks.
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const { serve, open, workspaceReady, settingsRowsReady } = require('./motion-pages.cjs');
const { fixture } = require('./craft-scenes.cjs');
const { durations, observeSheet } = require('./certain.cjs');
const root = path.resolve(__dirname,'..');
async function check(browser, url, record) {
  const { records, id, ids, result } = fixture('one','find');
  if (!records.thoughts.some(thought => thought.id === result.id)) records.thoughts.push(result);
  records.prefs = records.prefs.filter(p => p.id !== 'motion_ambient');
  records.prefs.push({id:'motion_ambient',value:'full',rev:2});
  records.screens[ids.id] = 'cue one\r\ncue two\r\ncue three';
  const context = await browser.newContext({ viewport:{width:960,height:700},
    ...(record ? {recordVideo:{dir:require('./test-folder.cjs').temporaryFolder(),size:{width:960,height:700}}} : {}) });
  const page = await open(browser,{label:'workspace',records,url,inContext:context,dpr:1});
  page.setDefaultTimeout(0);
  try {
    await page.locator('.side').hover();
    await page.locator('.side-top .side-add').click();
    await page.locator('.side-add-menu:popover-open [role=menuitem]', { hasText: 'Open a folder' }).click();
    assert.equal(await page.evaluate(() => __fake.picked.length),1);
    assert.equal(await page.getByRole('dialog').count(),0);
    const eng = browser.browserType().name();
    const T = await durations(page, ['--t-settle-short']);
    const sample = () => page.locator('.sheet').evaluate(el => el.getAnimations().map(a => ({
      frames:a.effect.getKeyframes().map(f=>f.transform),time:a.effect.getTiming().duration
    })));
    const captureSheetAnims = () => page.evaluate(() => {
      window.__sheetAnims = [];
      const read = () => {
        for (const el of document.querySelectorAll('.sheet')) {
          for (const a of el.getAnimations()) {
            window.__sheetAnims.push({ frames: a.effect.getKeyframes().map((f) => Number(f.opacity)), scaled: a.effect.getKeyframes().some(f => f.transform), time: a.effect.getTiming().duration });
          }
        }
      };
      const obs = new MutationObserver(read);
      obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-sheet-state'] });
      window.__stopSheetAnims = () => { read(); obs.disconnect(); return window.__sheetAnims; };
    });
    const settingsKey = page.getByRole('button',{name:'Settings',exact:true});
    await settingsKey.focus();
    await captureSheetAnims();
    const openRes = await observeSheet(page, '.sheet', 'opens', () => settingsKey.press('Enter'),
      { check: 'frames', engine: eng, movement: 'settings sheet opens' });
    const openAnims = await page.evaluate(() => window.__stopSheetAnims());
    const sheet = page.getByRole('dialog');
    // The sheet and its text keep their final bounds throughout the fade.
    assert.deepEqual(openRes.states.map((s) => s.state), ['closed', 'opening', 'open'], 'popup open state sequence');
    assert(openAnims.some((a) => a.time === T['--t-settle-short'] && !a.scaled && a.frames[0] === 0 && a.frames[1] === 1), 'popup fades in at final scale: ' + JSON.stringify(openAnims));
    const pos = await sheet.boundingBox();
    const size = await page.evaluate(()=>({w:innerWidth,h:innerHeight}));
    assert(Math.abs(pos.x+pos.width/2-size.w/2)<1);
    assert(Math.abs(pos.y-(16+(size.h-32-pos.height)/3))<1);
    // Observe the sheet closing (open -> closing -> closed) and capture its leaving animation by MutationObserver.
    await captureSheetAnims();
    const closeRes = await observeSheet(page, '.sheet', 'closes', async () => {
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('.sheet[role=dialog]').count(), 0, 'A dismissed popup immediately releases dialog focus.');
    }, { check: 'frames', engine: eng, movement: 'settings sheet closes' });
    const leaveAnims = await page.evaluate(() => window.__stopSheetAnims());
    assert.deepEqual(closeRes.states.map((s) => s.state), ['open', 'closing', 'closed'], 'popup close state sequence');
    assert(leaveAnims.some((a) => a.time === T['--t-settle-short'] && !a.scaled && a.frames[0] === 1 && a.frames[1] === 0), 'popup fades out at final scale: ' + JSON.stringify(leaveAnims));
    assert(await settingsKey.evaluate(el=>document.activeElement===el), 'Escape returns keyboard focus to Settings');
    if (record) {
      const clip = page.video();
      await page.close();
      await clip.saveAs(path.join(root,'output/rebuild/motion/popup.webm'));
      await clip.delete();
      return;
    }
    await page.emulateMedia({reducedMotion:'reduce'});
    await settingsKey.click();
    assert.deepEqual(await sample(),[]);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.sheet').count(),0);
    await page.evaluate(id=>__ws.focusSession(id),ids.id);
    await page.waitForFunction(id=>__ws.text(id)?.includes('cue three'),ids.id);
    await page.evaluate(()=>__ws.command('find'));
    const field = page.getByRole('textbox',{name:'Find in terminal',exact:true});
    await field.fill('cue');
    await page.locator('.terminal-find [role=status]').getByText('1 of 3').waitFor();
    await field.press('Enter');
    assert.equal(await page.locator('.terminal-find [role=status]').textContent(),'2 of 3');
    await field.press('Shift+Enter');
    assert.equal(await page.locator('.terminal-find [role=status]').textContent(),'1 of 3');
    await field.fill('missing');
    assert.equal(await page.locator('.terminal-find [role=status]').textContent(),'No matches');
    assert.equal(await page.locator('.scrim').count(),0);
    await field.press('Escape');
    await page.waitForFunction(()=>document.activeElement.closest('.xterm'));
    await page.evaluate(id => __ws.open({kind:'review',thought:id}), ids.thought);
    const reportPane = page.locator('.pane').filter({has:page.locator('.result-pane')});
    await reportPane.locator('.result-pane').waitFor();
    assert.equal(await reportPane.locator('.strip').count(),0, 'Opening the result keeps one copy of its content.');
    assert.deepEqual(page.errors,[]);
  } finally { await context.close(); }
  records.prefs.push({id:'speech_by',value:{server:'https://service.test',model:'fixture'},rev:3});
  const background = await open(browser,{label:'workspace',records,url,dpr:1});
  try {
    await background.evaluate(()=>__fake.emit({do:'focus',at:'capture:new-task'}));
    await background.locator('.pane.focus .new-composer textarea').waitFor();
    assert.equal(await background.evaluate(()=>__speech.live()), false);
    assert.deepEqual(background.errors,[]);
  } finally {await background.context().close();}
}
(async()=>{
  const server=await serve(path.join(root,'ui/dist'));
  try {
    for(const engine of require('./check-engines.cjs')(process.argv.includes('--record') ? [chromium,webkit] : [webkit])){
      const browser=await engine.launch(engine===chromium ? {args:['--autoplay-policy=no-user-gesture-required','--disable-audio-output']} : {});
      try {
        const blank = await browser.newPage();
        try {
          await assert.rejects(workspaceReady(blank, 100), /Timeout/, 'A missing snapshot must fail the check before it takes pictures.');
          await blank.evaluate(() => { window.__ws = {ui: {ready: true}}; });
          await workspaceReady(blank);
          await assert.rejects(settingsRowsReady(blank, 50), /Settings never finished/);
          await blank.setContent('<div class="set-pane"><div class="set">Saved settings</div></div>');
          await settingsRowsReady(blank);
        } finally { await blank.close(); }
        await check(browser,server.url,false);
        if(engine===chromium && process.argv.includes('--record')) await check(browser,server.url,true);
      } finally {await browser.close();}
      console.log(engine.name()+' passed the frame, navigation, scrollback, board and background capture checks.');
    }
  } finally {await server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
