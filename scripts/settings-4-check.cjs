// Built workspace, in-memory core and synthetic audio. No Tauri process or OS input.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { chromium, webkit } = require('playwright');
const { serve, open, emptyBoard, boardWindow } = require('./motion-pages.cjs');
const { scene, flow } = require('./instrument-fixtures.cjs');

const board = Object.assign((...args) => emptyBoard(...args), {calls:[...emptyBoard.calls,'pages.content','pages.upload','pages.edit']});
const words = 'retry the payment client';
const output = process.env.A52RT_SHOTS;
async function check(browser, url, width, theme, live) {
  const name = browser.browserType().name();
  const shot = async (page, state) => {
    if (!output) return;
    const prefix = path.join(output,`${name}-${width}-${theme}-${state}`);
    await page.screenshot({path:prefix+'.png'});
    const focus = state === 'external' || state === 'sheet' ? page.locator('#session-sheet') :
      state === 'note' ? page.locator('.pb-note-text[contenteditable=true]') :
      ['terminal','question','ssh','sandbox'].includes(state) ? page.locator('.listening-mark') : page.locator(state === 'update' ? '.side-update' : '.side-foot');
    const box = await focus.boundingBox(), view = page.viewportSize();
    const w = Math.min(view.width,Math.max(300,Math.ceil(box.width)+32));
    const h = Math.min(view.height,Math.max(132,Math.ceil(box.height)+32));
    const x = Math.max(0, Math.min(view.width-w,Math.floor(box.x-(['terminal','ssh','sandbox'].includes(state)?180:24))));
    const y = Math.max(0, Math.min(view.height-h,Math.floor(box.y-42)));
    await page.screenshot({path:prefix+'-detail.png',clip:{x,y,width:w,height:h}});

  };
  const make = async (options = {}) => {
    const records = options.records ?? flow(scene('busy'), 'off');
    records.prefs = (records.prefs || []).filter(p=>p.id!=='theme').concat({id:'theme',value:theme,rev:1});
    records.hears = {text:words, manual:true};
    const p = await open(browser,{label:'workspace',url,dpr:1,viewport:{width,height:720},projectFixture:board,
      ...options,query:(options.query || '?')+'&theme='+theme,records});
    p.setDefaultTimeout(7500);
    await p.waitForFunction(t => __ws.ui.ready && document.documentElement.dataset.theme===t,theme);
    await p.evaluate(() => { __speech.talk.source = 'tone'; });
    return p;
  };
  const down = async p => { await p.keyboard.down('Alt'); await p.keyboard.down('Space'); };
  const up = async p => { await p.keyboard.up('Space'); await p.keyboard.up('Alt'); };
  const recording = async p => {
    await p.locator('.listening-mark:popover-open').waitFor();
    await p.waitForFunction(() => __speech.live());
  };
  const finish = async (p, release = () => up(p)) => {
    await release();
    await p.waitForFunction(() => typeof __fake.finishSpeech === 'function');
    assert(await p.locator('.listening-mark').isVisible(), 'mark stays during transcription');
    await p.evaluate(() => __fake.finishSpeech());
    await p.waitForFunction(() => !__speech.talk.id && !document.querySelector('.listening-mark'));
  };
  const close = async p => { assert.deepEqual(p.errors, []); await p.context().close(); };
  async function terminalInput(kind, liveId) {
    const remote = flow(scene('normal'),'off');
    const target = kind==='ssh'?'019a8b6c-7d10-7000-8000-000000000311':'019a8b6c-7d10-7000-8000-000000000312';
    remote.remoteRoute={target,generation:2};
    remote.environments=[{id:target,name:kind+' fixture',hops:kind==='ssh'?[{kind:'ssh',host:'fixture'}]:[{kind:'docker',container:kind+'-fixture',runtime:'docker'}],
      sandbox:kind==='sandbox',managed:kind==='sandbox',state:'online',offline:false,generation:2}];
    const running = remote.terminals.find(t=>t.state==='running');
    if (liveId) {
      const session = remote.sessions.find(s=>s.terminal_id===running.id);
      if (session) session.terminal_id = liveId;
      running.id = liveId;
    }
    remote.screens[running.id] = (kind==='sandbox' ? 'Sandbox' : kind==='ssh' ? 'SSH' : 'Container')+' fixture\r\n❯ ';
    const page = await make({records:remote});
    try {
      await page.evaluate(id=>__ws.focusSession(id),running.id);
      await page.waitForFunction(id=>__ws.engines.get(id)?.attached && document.activeElement===__ws.engines.get(id).term.textarea,running.id);
      await down(page); await recording(page); await shot(page,kind); await finish(page);
      const received = await page.evaluate(({id,target})=>__ws.placeInFocus().target===target &&
        __fake.terminalInput.filter(input=>input.term===id).map(input=>input.text).join(''),{id:running.id,target});
      assert.equal(received,words);
      return received;
    } finally { await close(page); }
  }
  if (live) return terminalInput(live.kind, live.id);
  const first = flow(scene('busy'),'off');
  const shell = first.terminals.find(t => t.kind === 'shell' && t.state === 'running');
  first.screens[shell.id] = '~/work/cuegrid\r\n❯ git status ';
  let p = await make({records:first});
  const term = await p.evaluate(() => {
    const t = [...__ws.records.terminals.values()].find(t => t.state === 'running' && t.kind === 'shell');
    __ws.focusSession(t.id); return t.id;
  });
  await p.waitForFunction(id => __ws.engines.get(id)?.attached, term);
  await p.waitForFunction(id => __ws.text(id)?.includes('git status'),term);
  await p.evaluate(id => __ws.engines.get(id).term.focus(), term);
  await down(p); await recording(p);
  assert(await p.evaluate(id => {
    const x = __ws.engines.get(id).term, buf = x.buffer.active;
    const screen = x.element.querySelector('.xterm-screen').getBoundingClientRect();
    const m = document.querySelector('.listening-mark').getBoundingClientRect();
    return Math.abs(m.x - (screen.x + buf.cursorX*screen.width/x.cols)) < 1 &&
      Math.abs(m.y+m.height/2 - (screen.y+(buf.baseY+buf.cursorY-buf.viewportY+0.5)*screen.height/x.rows)) < 1;
  },term),'terminal mark at the cursor cell');
  await shot(p,'terminal'); await finish(p);
  await p.waitForFunction(({term,words}) => __fake.terminalInput.some(input => input.term === term && input.text === words),{term,words});
  assert.equal(await p.locator('dialog[open]').count(),0);
  const bytes = await p.evaluate(() => __fake.terminalInput.length);
  await down(p); await recording(p); await p.keyboard.press('Escape'); await up(p);
  await p.waitForFunction(() => !__speech.live() && !__ws.records.dictations.size);
  assert.equal(await p.evaluate(() => __fake.terminalInput.length),bytes,'Escape discards the terminal transcript');
  // Jumping to a waiting question focuses its terminal and draws the attention ring; dictation types into that terminal.
  const waitingTerm = await p.evaluate(() => {
    const q = [...__ws.records.questions.values()].find(q=>q.state==='open');
    const s = __ws.records.sessions.get(q.session_id);
    __fake.emit({do:'focus', at:'question:'+q.id}); return s.terminal_id;
  });
  await p.waitForFunction(tid => __ws.current()?.id === tid && __ws.engines.get(tid)?.attached && document.activeElement === __ws.engines.get(tid)?.term.textarea && !!document.querySelector('.pane.focus .pane-attn'), waitingTerm);
  assert.equal(await p.locator('.strip.attn,[data-question],.reply').count(), 0);
  await down(p); await recording(p); await shot(p,'question'); await finish(p);
  await p.waitForFunction(({term,words}) => __fake.terminalInput.some(input => input.term === term && input.text === words),{term:waitingTerm,words});
  // A board note is the real contenteditable with the board's normal editor.
  await p.evaluate(() => __ws.command('project-tab'));
  await p.getByRole('button',{name:'Write',exact:true}).click();
  await p.locator('.pb-port').click({position:{x:150,y:144}});
  const note = p.locator('.pb-side[aria-label="Project notes"] .pb-note-text[contenteditable=true]');
  await note.waitFor();
  assert.equal(await p.locator('.pb-project-note .pb-byline').getByRole('button',{name:'Save note'}).count(),1);
  await note.fill('Keep today'); await note.focus();
  const caret = await note.evaluate(el => {
    const walker = document.createTreeWalker(el,NodeFilter.SHOW_TEXT), text = walker.nextNode();
    const r = document.createRange(); r.setStart(text,4); r.collapse(true);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    const box=r.getBoundingClientRect();return {x:box.x,y:box.y+box.height/2};
  });
  await down(p); await recording(p);
  const mark = await p.locator('.listening-mark').boundingBox();
  assert(Math.abs(mark.x-caret.x)<1 && Math.abs(mark.y+mark.height/2-caret.y)<1,'note mark at the selected range');
  await shot(p,'note'); await finish(p);
  assert.equal(await note.innerText(),'Keep '+words+' today');
  await p.getByRole('button',{name:'New session',exact:true}).focus();
  await down(p); await recording(p);
  const prompt = p.getByRole('textbox',{name:'Prompt',exact:true});
  assert(await prompt.evaluate(e=>document.activeElement===e));
  assert(await prompt.evaluate(el=>{
    const f=el.getBoundingClientRect(), m=document.querySelector('.listening-mark').getBoundingClientRect(),s=getComputedStyle(el);
    return Math.abs(m.left - f.left - el.clientLeft - parseFloat(s.paddingLeft))<1 && m.top>=f.top && m.bottom<=f.bottom;
  }),'sheet mark at the prompt text inset');
  await shot(p,'sheet'); await finish(p); assert.equal(await prompt.inputValue(),words);
  await p.keyboard.press('Escape');
  if (width<800) await p.getByRole('button',{name:'Show sidebar'}).click();
  const foot = p.locator('.side-foot');
  await foot.waitFor();
  // The session rows say which session waits; the foot says nothing of it: no key there for waiting or working sessions.
  assert.equal(await foot.locator('.foot-key[data-terminal]').count(),0);
  assert(await foot.evaluate(f=>{
    const b=f.getBoundingClientRect(), keys=[...f.querySelectorAll('.foot-key')].map(k=>k.getBoundingClientRect());
    return keys.every(k=>k.right<=b.right+.5 && k.top>=b.top && k.bottom<=b.bottom);
  }),'the foot is one row with nothing cut off');
  assert(await p.locator('.main').evaluate(el=>el.getBoundingClientRect().bottom===innerHeight),'panes use the freed row');
  await shot(p,'mixed');
  await p.evaluate(()=>__fake.emit({do:'update',state:'available',version:'4.1.1',notes:'Fixture release notes'}));
  await p.locator('.side-update').getByRole('button',{name:/^Install( and restart)?\. Installs Align52 4\.1\.1\./}).waitFor();
  // Notes and the key that installs; at the sidebar's one width Notes may give way to the longer "Install and restart".
  assert.equal(await p.locator('.side-update button').count(),2);
  assert.equal(await p.locator('.side-foot .foot-settings button').count(),1,'the foot stays under the update notice');
  assert(await p.locator('.side-update').evaluate(row=>{
    const r=row.getBoundingClientRect(), f=row.nextElementSibling.getBoundingClientRect();
    return Math.round(r.height)===36 && Math.abs(r.bottom-f.top)<1 && [...row.querySelectorAll('button')].every(b=>b.getBoundingClientRect().right<=r.right && b.getBoundingClientRect().top>=r.top && b.getBoundingClientRect().bottom<=r.bottom);
  }),'the update notice is one row of the foot\'s height, just above it, its keys inside it');
  await shot(p,'update');
  await close(p);

  const quiet = flow(scene('quiet'),'off'); quiet.terminals=[]; quiet.sessions=[]; quiet.questions=[]; quiet.thoughts=[];
  p = await make({records:quiet});
  await p.emulateMedia({reducedMotion:'reduce'});
  if (width<800) await p.getByRole('button',{name:'Show sidebar'}).click();
  assert.equal(await p.locator('.side-foot .foot-limits').count(),0,'no rings without a known weekly figure');
  assert.equal(await p.locator('.side-foot .foot-settings button').getAttribute('title'),'Settings ⌘,');
  await p.locator('.foot-settings button').hover();
  await shot(p,'idle');
  assert.equal(await p.locator('.rail').count(),0);
  assert.equal(await p.locator('.side [data-icon=gear]').count(),0,'no gear in the sidebar');
  for (const [key,size] of [[p.locator('.foot-settings button'),28]]) {
    const {width:w,height:h}=await key.boundingBox(); assert.deepEqual([w,h],[size,size]);
  }
  for (const entry of ['gear','shortcut','menu']) {
    if(entry==='gear') await p.locator('.foot-settings button').click();
    if(entry==='shortcut') await p.keyboard.press('Meta+,');
    if(entry==='menu') await p.evaluate(()=>__fake.emit({do:'menu',id:'settings'}));
    const section = entry === 'gear' ? 'general' : 'voice';
    await p.locator(`.sheet[data-sheet-state=open] #set-tab-${section}[aria-selected=true]`).waitFor();
    if (section !== 'general') await p.locator('#set-tab-general').click();
    await p.getByText('Keep closed sessions for',{exact:true}).waitFor();
    await p.locator('.sheet[data-sheet-state=open] #set-tab-general[aria-selected=true]').waitFor();
    if (output && theme==='graphite') await p.screenshot({path:path.join(output,`${name}-${width}-open-${entry}.png`),animations:'disabled'});
    await p.locator('#set-tab-voice').click();
    await p.keyboard.press('Escape');
    await p.locator('.settings').waitFor({state:'detached'});
  }
  if (!(await p.locator('.side-foot').count())) await p.getByRole('button',{name:'Show sidebar'}).click();
  await p.getByRole('button',{name:'Hide sidebar'}).click();
  await p.locator('.side-foot').waitFor({state:'detached'});
  await p.keyboard.press('Meta+,'); await p.locator('.settings').waitFor();
  assert.deepEqual(await p.locator('.set-nav button span:first-child').allTextContents(),
    ['General', 'Agents', 'Environments', 'Appearance', 'Voice']);
  for (const [i,section] of ['general','agents','environments','appearance','voice'].entries()) {
    await p.keyboard.press('Meta+' + (i+1));
    await p.locator('#set-tab-' + section + '[aria-selected=true]:focus').waitFor();
    if (section === 'environments') {
      assert.deepEqual(await p.locator('.env-head span').allTextContents(), ['Connected','Kind','Installed agents','Projects']);
      assert.equal(await p.locator('.env-list button.env-name, .project-entry, .sb-default-row').count(),0);
    }
  }
  await p.keyboard.press('Meta+1');
  await p.locator('#set-tab-general[aria-selected=true]:focus').waitFor();
  await p.keyboard.press('Meta+6');
  assert.equal(await p.locator('.set-nav [aria-selected=true]').getAttribute('id'),'set-tab-general');
  await close(p);

  for (const [state,count] of [['working',2],['waiting',1]]) {
    const rows = flow(scene('busy'),'off');
    const chosen = rows.sessions.filter(s => s.state === 'working' &&
      rows.questions.some(q => q.session_id === s.id && q.state === 'open') === (state === 'waiting')).slice(0,count);
    assert.equal(chosen.length,count);
    rows.sessions = chosen;
    rows.terminals = rows.terminals.filter(t => chosen.some(s => s.terminal_id === t.id));
    rows.thoughts = rows.thoughts.filter(t => chosen.some(s => s.id === t.session_id));
    rows.questions = rows.questions.filter(q => chosen.some(s => s.id === q.session_id));
    p = await make({records:rows});
    if (width<800) await p.getByRole('button',{name:'Show sidebar'}).click();
    // Working or waiting, a session has no key in the foot: its row says it, and a folded project header marks it.
    assert.equal(await p.locator('.side-foot .foot-key[data-terminal]').count(),0);
    if (state==='waiting') assert.equal(await p.locator('.srow .row[data-s="asks"]').count(),1);
    await shot(p,state);
    await close(p);
  }

  const shared = flow(scene('busy'),'off');
  p = await make({query:'?session-sheet',records:shared});
  // The host gives the standalone sheet its own content-sized window.
  await p.setViewportSize({width:520,height:Math.ceil((await p.locator('#session-sheet').boundingBox()).height)});
  await p.evaluate(()=>__fake.emit({do:'talk-down'})); await recording(p);
  assert.equal(await p.locator('.win,.rail,.side').count(),0,'only New session is over the other app');
  await shot(p,'external'); await finish(p,()=>p.evaluate(()=>__fake.emit({do:'talk-up'})));
  assert.equal(await p.locator('#session-sheet textarea').inputValue(),words);
  assert.equal(await p.evaluate(()=>__fake.calls.includes('thought.capture')),false);
  if (width===720) {
    const workspace = await make({inContext:p.context(),records:shared});
    await p.getByRole('button',{name:'Start and send',exact:true}).click();
    await p.waitForFunction(()=>__fake.shown?.at?.startsWith('sheet-start:'));
    const at = await p.evaluate(()=>__fake.shown.at);
    await workspace.evaluate(at=>__fake.emit({do:'focus',at}),at);
    await p.waitForFunction(()=>__fake.windows.some(w=>w.do==='close'));
    await workspace.waitForFunction(()=>__fake.sent?.id);
    assert.equal(await workspace.evaluate(()=>__fake.sent.text),words);
    assert.equal(await workspace.evaluate(()=>__fake.calls.includes('pages.give')),false);
    assert.deepEqual(workspace.errors,[]);
  }
  await close(p);

  for (const kind of ['ssh','sandbox']) await terminalInput(kind);
  if (theme === 'graphite') {
    const rows = flow(scene('normal'),'off'), project = rows.ids.projects.cuegrid;
    for (const tab of [false,true]) {
      const other = await make({records:tab ? boardWindow(rows,project) : rows,query:'?project='+project+(tab?'&window=w1':'')});
      assert.equal(await other.locator('.rail').count(),0);
      assert(await other.locator('.main').evaluate(el=>el.getBoundingClientRect().bottom===innerHeight));
      if (output) await other.screenshot({path:path.join(output,`${name}-${width}-${tab?'popout':'project-window'}.png`)});
      await other.keyboard.press('Meta+,');
      await other.waitForFunction(()=>__fake.windows.some(w=>w.do==='menu' && w.id==='settings'));
      await close(other);
    }
  }
  if(width===720) {
    p=await make({system:'windows',records:quiet});
    await p.getByRole('button',{name:'Show sidebar'}).click();
    assert.equal(await p.locator('.foot-settings button').getAttribute('title'),'Settings Ctrl+,');
    await p.getByRole('button',{name:'Hide sidebar'}).click();
    await p.keyboard.press('Control+,'); await p.locator('.settings').waitFor();
    await close(p);

    for(const [which,message] of [['permission','Align52 needs permission to use the microphone.'],
      ['setup','Speech recognition needs to be set up.'],['service','Align52 could not reach the speech service.']]){
      p=await make({records:flow(scene('normal'),which==='setup'?'no-service':'off')});
      await p.getByRole('button',{name:'New session',exact:true}).click();
      if(which==='permission') await p.evaluate(()=>{
        __speech.talk.source='microphone';
        Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:()=>new Promise((_,no)=>{
          window.denyMic=()=>no(new DOMException('Denied','NotAllowedError'));
        })}});
      });
      if(which==='service') await p.evaluate(()=>{__fake.records.hears.error='The speech service could not be called';});
      await down(p);
      if(which==='permission'){
        await p.waitForFunction(()=>typeof window.denyMic==='function');
        await up(p); await p.evaluate(()=>window.denyMic());
      }
      if(which==='service'){await recording(p);await up(p);await p.waitForFunction(()=>__fake.finishSpeech);await p.evaluate(()=>__fake.finishSpeech());}
      await p.locator('.speech-failure').getByText(message,{exact:true}).waitFor(); await up(p);
      assert.equal(await p.locator('.pane.focus .new-composer textarea').inputValue(),'');
      await p.getByRole('button',{name:'Voice settings',exact:true}).click();
      await p.locator('#set-tab-voice[aria-selected=true]').waitFor();
      await close(p);
    }
  }
  console.log(`PASS ${name} ${width}px ${theme}`);
}
(async()=>{
  if(output)fs.mkdirSync(output,{recursive:true});
  const server=await serve(path.join(__dirname,'../ui/dist'));
  try{
    if (process.argv[2] === '--terminal-input') {
      const [, , , kind, id] = process.argv;
      assert(['container','sandbox'].includes(kind) && /^[a-f0-9-]{36}$/.test(id));
      const browser = await webkit.launch({headless:true});
      try { process.stdout.write(await check(browser,server.url,720,'graphite',{kind,id})); }
      finally { await browser.close(); }
      return;
    }
    for(const engine of process.argv.includes('--chromium') ? [chromium] : process.argv.includes('--webkit') ? [webkit] : [chromium,webkit]){
      // Launch per width: Playwright 1.60 WebKit on macOS stalls on the 64th page opened in one browser process.
      for(const width of [720,1180]){
        const browser=await engine.launch({headless:true,...(engine===chromium?{args:['--autoplay-policy=no-user-gesture-required','--disable-audio-output']}:{})});
        try{for(const theme of ['graphite','black','slate','umber'])await check(browser,server.url,width,theme);}
        finally{await browser.close();}
      }
    }
  }finally{await server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
