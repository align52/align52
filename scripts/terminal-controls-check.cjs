// Close-up review of “The workspace”, “Ending running work” and the Failed sign.
// Exercise the built controls with the state inventory's disposable bridge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {visit} = require('./state-pictures.cjs');
const {serve, open, scene} = require('./motion-pages.cjs');
const engine = require('./check-browser.cjs');

const output = process.env.ALIGN52_TERMINAL_PICTURES;
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function sample(browser, url, width, size) {
  const page = await visit(browser,url,'terminal','many',scene => {
    scene.project.name = 'Tea card';
    scene.project.folder = '/Users/example/projects/'+'rehearsal-project/'.repeat(8)+'Tea card';
    scene.records.prefs = scene.records.prefs.filter(p=>p.id !== 'text_size' && p.id !== 'motion_ambient');
    scene.records.prefs.push({id:'text_size',value:size,rev:102},{id:'motion_ambient',value:'full',rev:103});
    scene.records.questions[0].prompt = 'Which rehearsal cue should the timer follow? '.repeat(25);
  });
  const prefix = [engine.name(),width,size].join('-');
  const photograph = async (name, area) => {
    if (!output) return;
    await frame(page);
    const box = await area.boundingBox();
    assert(box,name);
    const x = Math.max(0,Math.floor(box.x)-4), y = Math.max(0,Math.floor(box.y)-4);
    const right = Math.min(width, Math.ceil(box.x+box.width)+4), bottom = Math.min(760,Math.ceil(box.y+box.height)+4);
    await page.screenshot({path:path.join(output,prefix+'-'+name+'.png'),clip:{x,y,width:right-x,height:bottom-y},caret:'hide'});
  };
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  };
  try {
    await page.setViewportSize({width,height:760});
    await frame(page);
    const bar = page.locator('.bar'), pane = page.locator('.pane').first();
    await bar.locator('.project-label').hover();
    await photograph('title',bar);
    assert(await bar.locator('.crumb>b').evaluate(b=>b.scrollWidth <= b.clientWidth+1),prefix+' project title');
    assert.equal(await bar.locator('.full-path').evaluate(el=>getComputedStyle(el).pointerEvents),'none');
    await page.mouse.move(0,400);

    const toggle = page.locator('.side-top [aria-label$="sidebar"]:visible,.lead [aria-label$="sidebar"]:visible');
    const wasOpen = await toggle.getAttribute('aria-label') === 'Hide sidebar';
    await toggle.evaluate(el=>el.focus({focusVisible:true}));
    // At the end of the slide the title bar replaces the sidebar's button. Read
    // focus in the page so both the element and its keyboard ring are from the same frame.
    const toggleHasFocus = () => page.evaluate(() => {
      const el = document.activeElement;
      return el?.matches(':is(.side-top,.lead) button[aria-label$="sidebar"]:focus-visible') && el.getClientRects().length > 0;
    });
    for (const open of [!wasOpen, wasOpen]) {
      await page.keyboard.press('Enter');
      await frame(page);
      assert(await toggleHasFocus(), prefix+' sidebar toggle keeps keyboard focus');
      await page.waitForFunction(open => !__ws.ui.slide && (__ws.ui.narrow ? __ws.ui.peek : __ws.ui.sidebar) === open, open);
      assert(await toggleHasFocus(), prefix+' sidebar toggle keeps keyboard focus at rest');
    }
    if (width === 1180) {
      // Sample both directions and a reversal, including the last frame at rest.
      for (const reverse of [false,true]) {
        const widths = await page.evaluate(async reverse => {
          const frames = [];
          __ws.command('sidebar');
          let reversed = false;
          for (let i=0;i<160;i++) {
            await new Promise(requestAnimationFrame);
            const edge = document.querySelector('.side')?.getBoundingClientRect().right ?? 0;
            const deck = document.querySelector('.deck').getBoundingClientRect();
            const keys = [...document.querySelectorAll('.side-top [aria-label$="sidebar"],.lead [aria-label$="sidebar"]')].filter(e=>e.getClientRects().length);
            frames.push([edge,deck.x,keys.length]);
            if (reverse && !reversed && edge>20 && edge<205) { __ws.command('sidebar'); reversed=true; }
            if (!__ws.ui.slide) break;
          }
          return frames;
        },reverse);
        assert(widths.every(([side,deck,keys])=>Math.abs(side-deck)<2 && keys===1),prefix+' sidebar edges and toggle '+JSON.stringify(widths));
      }
      if (!await page.evaluate(()=>__ws.ui.sidebar)) {
        await page.evaluate(()=>__ws.command('sidebar'));
        await page.waitForFunction(()=>!__ws.ui.slide);
      }
    }

    const focus = bar.getByRole('button',{name:'Focus pane',exact:true});
    const panesBefore = await page.locator('.pane:visible').count();
    await focus.click();
    await photograph('focused',bar);
    assert(await bar.getByRole('button',{name:'Show all panes'}).evaluate(visible));
    assert(await bar.locator('.newt').evaluate(visible),prefix+' New task while focused');
    assert.equal(await page.locator('.pane:visible').count(),1);
    await bar.getByRole('button',{name:'Show all panes'}).click();
    assert.equal(await page.locator('.pane:visible').count(),panesBefore);

    await page.evaluate(()=>{
      __fake.records.runs = Object.fromEntries([...__ws.records.terminals.keys()].map(id=>[id,{state:'running',what:['tail -f rehearsal-cue-sheet.log'],session:null}]));
    });
    const tab = pane.locator('.tabw.on');
    await tab.hover();
    await tab.locator('.x').click();
    const row = page.locator('.ending-row');
    await row.waitFor();
    await photograph('countdown',row);
    for (const item of await row.locator('.btn,[role=timer]').all()) assert(await item.evaluate(visible),prefix+' ending control');
    assert(await row.locator('.ending-what').evaluate(e=>e.clientWidth>0),prefix+' ending name');
    await row.locator('.ending-what').hover();
    await photograph('description',pane.locator('.tabs').locator('..'));
    if (width === 360 && size === 'large') {
      const divider = page.getByRole('separator',{name:'Pane width balance'}).first();
      await divider.press('Home');
      const windowRow = page.locator('.window-endings .ending-row');
      await windowRow.waitFor();
      for (const item of await windowRow.locator('.btn,[role=timer]').all()) assert(await item.evaluate(visible),prefix+' window ending control');
      await photograph('minimum-split',page.locator('.window-endings'));
      await divider.dblclick();
      // A balanced split of a 360 px window is still under 180 px after the seam.
      await divider.press('ArrowRight');
      await pane.locator('.ending-row').waitFor();
      assert.equal(await page.locator('.ending-row').count(),1);
    }
    await page.evaluate(()=>{__fake.records.faults={'thought.stop':'The running process refused to stop.','terminal.stop':'The running process refused to stop.','terminal.close':'The running process refused to stop.'};});
    await row.getByRole('button',{name:'Close now'}).click();
    await row.getByRole('button',{name:'Close again'}).waitFor();
    await photograph('retry',row);
    assert(await row.locator('.danger').evaluate(visible));
    assert(await row.getByRole('button',{name:'Dismiss'}).evaluate(visible));
    await row.getByRole('button',{name:'Dismiss'}).click();

    const question = page.locator('.strip.attn').first();
    await question.locator('.question-toggle').click();
    await question.locator('.ans').first().focus();
    await photograph('question',question);
    assert(await question.evaluate(el=>el.getBoundingClientRect().bottom<=el.closest('.pane').getBoundingClientRect().bottom+1));
    const reply = question.locator('.reply input');
    await reply.scrollIntoViewIfNeeded();
    assert(await reply.evaluate(visible),prefix+' expanded question reply');
    await question.locator('.question-toggle').click();

    const add = pane.locator('.tab-add');
    await page.keyboard.press('Alt+Tab');
    await add.evaluate(e=>e.focus({focusVisible:true}));
    await photograph('tab-add',pane.locator('.tabs'));
    assert(await add.evaluate(el=>parseFloat(getComputedStyle(el).outlineOffset)<=-1));
    await page.evaluate(()=>__ws.open({kind:'find',id:document.querySelector('.pane .tabw.on .tab').dataset.id}));
    const find = page.locator('.terminal-find');
    await find.locator('input').fill('timer');
    await photograph('find',find);
    assert((await find.locator('input').boundingBox()).height>=24);
    assert(await find.locator('button').last().evaluate(visible));
    assert.equal(await pane.locator('.surface').evaluate(el=>getComputedStyle(el).isolation),'isolate');
    await find.locator('input').press('Escape');

    await page.evaluate(()=>{
      const project=__ws.ui.view, session=[...__ws.records.sessions.values()].find(s=>__ws.records.terminals.get(s.terminal_id)?.project_id===project);
      const thought=[...__ws.records.thoughts.values()].find(t=>t.session_id===session.id);
      const failed={...thought,status:'failed',reason:'turn_failed',workdir:null,read:false,rev:900};
      __fake.push({t:'change',rev:900,sets:[{c:'thoughts',put:[failed]},{c:'sessions',put:[{...session,activity:['Started on the prompt'],rev:900}]}]});
      __fake.emit({do:'focus',at:'result:'+thought.id});
    });
    const result=page.locator('.result-pane');
    await result.waitFor();
    await photograph('failed-result',result);
    assert.match(await result.innerText(),/The agent reported a failure/);
    if (width === 720 && size === 'default') {
      await page.evaluate(()=>{__ws.menu.dry=true;});
      await page.locator('.tab[data-id^="result:"]').last().click({button:'right'});
      assert(await page.evaluate(()=>__ws.menu.items.some(i=>i.text==='Move tab to…') && __ws.menu.items.some(i=>i.text==='Close result tab' && i.key==='⌘W')));
    }
    await result.getByRole('button',{name:'Open terminal'}).click();
    assert(await page.locator('.pane.focus .surface').isVisible());
  } finally { await page.context().close(); }
}

async function main() {
  if (output) fs.mkdirSync(output,{recursive:true});
  const server=await serve(path.resolve(__dirname,'../ui/dist'));
  const browser=await engine.launch();
  try {
    for (const width of [360,720,1180]) for (const size of ['small','default','large']) {
      await sample(browser,server.url,width,size);
      console.log(engine.name(),width,size);
    }
    // “Result”. A narrow file list and its diff share an edge. An empty list
    // has no index border between the task heading and the remaining actions.
    for (const empty of [false,true]) {
      const page = await visit(browser,server.url,'result','many',({records,result})=>{
        if (empty) records.diffs[result.id] = {files:[],text:''};
      });
      try {
        await page.setViewportSize({width:360,height:760});
        const result = page.locator('.result-pane');
        await result.locator('.code').waitFor({state:'attached'});
        if (empty) assert.equal(await result.locator('.files').count(),0);
        else {
          const code = result.locator('.code h4').first();
          await code.waitFor();
          assert(Math.abs((await code.boundingBox()).x-(await result.locator('.file').first().boundingBox()).x)<2);
          assert(await result.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Diff stays inside the Result pane');
        }
      } finally {await page.context().close();}
    }
    // A tab whose terminal has ended offers only the tab's own entries; a running session's tab keeps the terminal's.
    {
      const records = scene('busy');
      const ended = records.sessions.find(s=>s.state==='ended' && records.terminals.find(t=>t.id===s.terminal_id)?.state==='exited');
      const running = records.sessions.find(s=>s.state==='working' && s.project_id===ended.project_id);
      ended.resume = 'resume-of-the-ended-session';
      const page = await open(browser,{label:'workspace',records,url:server.url,viewport:{width:1280,height:760}});
      try {
        await page.waitForFunction(()=>window.__ws?.ui.ready);
        await page.evaluate(p=>{__ws.show(p); __ws.menu.dry=true;},ended.project_id);
        const menu = async s => {
          await page.evaluate(id=>__ws.focusSession(id),s.id);
          const tab = page.locator('.tab[data-id="'+s.terminal_id+'"]').first();
          await tab.waitFor();
          await tab.dispatchEvent('contextmenu');
          return page.evaluate(()=>__ws.menu.items.flatMap(i=>i.text ? [i.text] : []));
        };
        const gone = await menu(ended);
        assert.deepEqual(gone.filter(t=>!t.startsWith('Move ')),['Resume session','Session details','Close tab'],gone.join(', '));
        assert(gone.some(t=>/^Move .* to new window$/.test(t)),gone.join(', '));
        const live = await menu(running);
        for (const t of ['Find in terminal','Copy','Paste','Increase terminal text size','Release mouse capture','Stop session']) assert(live.includes(t),t+': '+live.join(', '));
      } finally {await page.context().close();}
    }
    const scrollback = await visit(browser,server.url,'terminal','one',({records})=>{
      records.screens[records.terminals[0].id] = ['src/timer.css',...Array.from({length:140},(_,i)=>'Cue '+i)].join('\n');
      records.files = {'src/timer.css':'/Users/example/projects/cuegrid/src/timer.css'};
    });
    try {
      await scrollback.setViewportSize({width:360,height:760});
      await scrollback.waitForFunction(()=>{
        const term = __ws.engines.get(__ws.current().id)?.term;
        if (!term || term.buffer.active.baseY<=20) return false;
        term.scrollToTop();
        return document.querySelector('.xterm-rows>div')?.textContent.includes('src/timer.css');
      });
      await scrollback.keyboard.down('Meta');
      // Use the registered file link's hover callback, including on WebKit where
      // xterm can cache the old mouse row across a terminal resize.
      await scrollback.evaluate(async()=>{const [link]=await __ws.engines.get(__ws.current().id).links(1);link.hover();});
      const hint=scrollback.locator('.term-link:visible'), more=scrollback.locator('.term-more:visible');
      await more.waitFor(); await hint.waitFor();
      assert.match(await hint.innerText(),/shows the file/);
      const tip=await hint.boundingBox();
      assert(tip.y+tip.height<=(await more.boundingBox()).y,'The link hint leaves the scrollback key visible');
    } finally {await scrollback.context().close();}
  } finally { await browser.close(); await server.close(); }
}
if (require.main === module) main().catch(e=>{console.error(e);process.exitCode=1});
module.exports = {sample};
