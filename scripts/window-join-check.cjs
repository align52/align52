// Final window join. Exercise the controls that a static state picture cannot prove.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { open, serve } = require('./motion-pages.cjs');
const { fixture, now } = require('./craft-scenes.cjs');
const { visit } = require('./state-pictures.cjs');
const viewport = {width:360,height:760};
const button = (page, name) => page.getByRole('button',{name,exact:true});
async function picture(page, name) {
  const dir = process.env.ALIGN52_JOIN_PICTURES;
  if (!dir) return;
  fs.mkdirSync(dir,{recursive:true});
  await page.screenshot({path:path.join(dir,engine.name()+'-'+name+'.jpg'),animations:'disabled'});
}
async function insideWindow(locator) {
  const box = await locator.boundingBox();
  assert(box && box.width >= 24 && box.x >= 0 && box.x + box.width <= viewport.width + 1, 'Control fits in the window');
  return box;
}
async function run(browser, url) {
  async function screen(name, state, exercise, prepare) {
    const page = await visit(browser,url,name,state,prepare);
    try {
      await page.setViewportSize(viewport);
      await page.emulateMedia({reducedMotion:'reduce'});
      // The deck lays out its panes on the frame following the observed window resize.
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      await exercise(page);
      assert.deepEqual(page.errors,[]);
      console.log('passed',name,state);
    } finally {await page.context().close();}
  }
  await require('./popup-check.cjs').popupChecks(browser,url);
  const records = fixture('many','startup').records;
  const ground = async page => assert(await page.evaluate(() => {
    const style = getComputedStyle(document.documentElement);
    const token = document.createElement('span');
    token.style.backgroundColor = 'var(--bg)';
    document.body.append(token);
    const expected = getComputedStyle(token).backgroundColor;
    token.remove();
    return expected !== 'rgba(0, 0, 0, 0)' && style.backgroundColor === expected;
  }), 'The workspace paints the token ground while waiting and connected');
  const boot = async options => {
    const page = await open(browser,{url, label:'workspace',dpr:1, viewport, ...options});
    await ground(page);
    return page;
  };
  let p = await boot({records:{...records,protocolVersion:0,coreStatus:{v:[0,0],build:'earlier build',terminals:2}}});
  try {
    await p.getByText('Running core earlier build',{exact:true}).waitFor();
    const build = await p.getByText('Running core earlier build',{exact:true}).boundingBox();
    const count = await p.getByText('2 live sessions',{exact:true}).boundingBox();
    assert(count.y >= build.y+build.height,'The core build and session count occupy separate lines');
    const banner=await p.locator('.core-update').boundingBox();
    const inset=await p.locator('.waiting-core').evaluate(el=>parseFloat(getComputedStyle(el).paddingTop));
    assert(Math.abs(banner.y-inset-(viewport.height-2*inset-banner.height)/3)<1);
    const end=button(p,'Restart now (ends 2 sessions)'), wait=button(p,'Wait for sessions to end');
    const restartBox=await end.boundingBox();
    const color=key=>key.evaluate(el=>getComputedStyle(el).color);
    const fill=key=>key.evaluate(el=>getComputedStyle(el).backgroundImage);
    const red=await color(end);
    assert.notEqual(red,await color(wait));
    assert.equal(Math.round((await end.boundingBox()).y),Math.round((await wait.boundingBox()).y));
    await end.hover();
    assert.equal(await color(end),red);
    const hover=await fill(end);
    await p.mouse.down();
    assert.equal(await color(end),red);
    assert.notEqual(await fill(end),hover,'Press deepens the destructive key');
    await p.mouse.move(0,0);
    await p.mouse.up();
    assert.deepEqual(await p.evaluate(()=>__fake.retirements ?? []),[]);
    assert(!await p.evaluate(()=>__fake.calls.includes('sub')));
    await button(p,'Wait for sessions to end').click();
    await p.getByText('Waiting for sessions to end').waitFor();
    const after=await p.locator('.core-update').boundingBox();
    assert.deepEqual(after,banner,'Waiting leaves the restart panel in place');
    assert.deepEqual(await end.boundingBox(),restartBox,'Waiting leaves the restart key in place');
    await p.evaluate(()=>__fake.records.coreStatus.terminals=1);
    await button(p,'Restart now (ends 2 sessions)').click();
    assert.deepEqual(await p.evaluate(()=>__fake.retirements),['idle']);
    const finalRestart=button(p,'Restart now (ends 1 session)');
    assert.equal(await color(finalRestart),red);
    await finalRestart.click();
    await p.getByText('Restarting the core…').waitFor();
    assert(await finalRestart.isDisabled());
    await p.mouse.move(0,0);
    await p.waitForFunction(()=>!document.querySelector('.core-actions button:hover'));
    assert.equal(await color(finalRestart),await color(wait));
    assert.deepEqual(await p.evaluate(()=>__fake.retirements),['idle','now']);
    console.log('passed incompatible welcome, wait, changed count and explicit restart');
  } finally {await p.context().close();}
  // A compatible core that waits to take over is the sidebar's update notice (update.tsx), never a banner over the deck.
  p=await boot({records:{...records,glance:{...records.glance,retiring:true},coreStatus:{v:[1,1],build:'compatible build',terminals:2}}});
  try {
    await p.locator('.deck').waitFor();
    assert.equal(await p.locator('.core-update').count(),0,'No banner stands over the deck');
    assert((await p.locator('.deck').boundingBox()).height>400);
    assert.deepEqual(await p.evaluate(()=>__fake.retirements ?? []),[]);
  } finally {await p.context().close();}
  await updateNotice(browser,url);
  p=await boot({records:{...records,protocolVersion:0,coreStatus:{v:[4,5],build:'newer build',terminals:2}}});
  try {
    await p.getByText('The running core needs a newer version of Align52').waitFor();
    assert.equal(await p.locator('.core-update button').count(),0);
  } finally {await p.context().close();}
  await screen('startup','many',async p => {
    await p.setViewportSize({width:1100,height:760});
    assert.equal(await p.locator('.ws.scratch.dock .name .lbl').innerText(),'My loose sessions');
    assert.equal(await p.getByRole('button',{name:'For later',exact:true}).count(),0);
  },({records})=>{
    const scratch=records.projects.find(r=>r.kind==='scratch');
    scratch.name='My loose sessions';
    records.terminals.push({id:'019a8b6c-7d10-7000-8000-000000009876',rev:1,project_id:scratch.id,title:'zsh',kind:'shell',agent:null,state:'running',cols:80,rows:24,exit:null});
  });
  await screen('terminal','longest',async page=>{
    const ring=page.locator('.pane-attn').first();
    await ring.waitFor();
    assert.equal(await ring.locator('.pane-attn-c').count(),4,'An asking pane draws all four pixel corners');
    assert.equal(await page.locator('.strip.attn,[data-question],.question-toggle,.reply').count(),0,'No question strip renders for an agent request');
    const boxes=await ring.evaluate(el=>{
      const r=el.getBoundingClientRect(), s=el.closest('.pane').querySelector('.surface').getBoundingClientRect();
      return {ring:{x:r.x,y:r.y,w:r.width,h:r.height},surface:{x:s.x,y:s.y,w:s.width,h:s.height}};
    });
    assert.deepEqual(boxes.ring,boxes.surface,'The attention ring sits directly on the surface edge without moving it');
    assert.equal(await page.locator('.tab-state').first().innerText(),'Asks');
  });
  for (const [route,state,selector] of [['session','longest','.tn-t']]) {
    await screen(route,state,async page=>{
      const paragraphs=page.locator(selector);
      await paragraphs.first().waitFor();
      for (const paragraph of await paragraphs.all()) {
        assert(await paragraph.evaluate(el=>{
          const height=el.offsetHeight;
          el.style.textWrapStyle='auto';
          const wrapped=el.offsetHeight;
          el.style.removeProperty('text-wrap-style');
          return height===wrapped;
        }),'Long dialog prose fits the usual number of lines at large text');
      }
    },({records})=>{
      records.prefs=records.prefs.filter(p=>p.id!=='text_size').concat({id:'text_size',value:'large',rev:100});
    });
  }
  await screen('settings-general','one',async p=>{
    await p.getByText('Align52 could not check for updates.').waitFor();
    await p.evaluate(()=>{delete __fake.records.faults['host.update'];__fake.records.checked={state:'current',version:'4.1'};});
    await button(p,'Check again').click();
    await p.getByText('Up to date').waitFor();
    // The host finished checking but the page missed its completion event.
    await p.evaluate(()=>{
      __fake.emit({do:'update',state:'looking'});
      __fake.records.update={state:'current',version:'4.2'};
    });
    await p.getByText('Checking…').waitFor();
    await p.getByText('Up to date').waitFor();
    await p.evaluate(()=>{
      __fake.records.faults['host.restart']='This host has no restart operation';
      __fake.emit({do:'update',state:'restart_failed',operation:'restart',version:'4.2',details:'Could not start the installed app.',why:'The update was installed, but Align52 could not restart.'});
    });
    // General says what the sidebar says: its key opens the same restart window, whose key restarts the core with its
    // terminals remembered and then asks the host again; a host that cannot start the new version says so in General.
    await button(p,'Restart Align52 4.2').click();
    const restart=p.getByRole('dialog',{name:'Align52 4.2'});
    await restart.getByRole('button',{name:'Restart Align52 4.2'}).click();
    await restart.waitFor({state:'detached'});
    assert.deepEqual(await p.evaluate(()=>__fake.retireArgs.at(-1)),{when:'now',relaunch:true});
    assert.equal(await p.evaluate(()=>__fake.updates.filter(a=>a.install).length),0);
  },({records})=>{records.faults={'host.update':'Update service unavailable'};});
  await screen('capture','empty',async p=>{
    const sheet=p.getByRole('dialog',{name:'New session'});
    assert.equal(await sheet.locator('.session-message').innerText(),'No agent command found on this machine');
    assert.deepEqual(await sheet.getByRole('button').evaluateAll(bs=>bs.map(b=>b.ariaLabel || b.textContent)),['Project','Machine and folder','Closeesc','Start in new sandbox']);
    assert.equal(await sheet.getByRole('button',{name:'Project'}).innerText(),'Cuegrid');
    await picture(p,'session-sheet');
  });
  // With a container runtime, Sandbox is a second environment: the menu still says this computer has no agent.
  await screen('capture','empty',async p=>{
    const sheet=p.getByRole('dialog',{name:'New session'});
    await sheet.getByRole('button',{name:'Machine and folder',exact:true}).waitFor();
    assert.equal(await sheet.locator('.session-message').innerText(),'No agent command found on this machine');
    assert.deepEqual(await sheet.getByRole('button').evaluateAll(bs=>bs.map(b=>b.ariaLabel || b.textContent)),['Project','Machine and folder','Closeesc','Start in new sandbox']);
    assert.equal(await sheet.getByRole('button',{name:'Project'}).innerText(),'Cuegrid');
  },({records})=>{records.sandboxRuntime='docker';});
  await screen('preview','longest',async p=>{
    await p.evaluate(()=>__ws.menu.dry=true);
    await p.locator('.tab[data-id="cue-preview"]').click();
    const more=button(p,'Preview actions');
    await insideWindow(more);
    const header=await p.locator('.pv-h').boundingBox(), trigger=await more.boundingBox();
    assert(trigger.x+trigger.width<=header.x+header.width+1,'Preview actions fit their own header');
    await more.click();
    if (!await p.evaluate(()=>__ws.choose('Reload preview'))) {
      await p.keyboard.press('Escape');
      await p.getByRole('button',{name:/Reload preview/}).first().click();
    }
    await picture(p,'preview');
  });
  await screen('speech','longest',async p=>{
    await p.getByRole('radio',{name:'Another server'}).click();
    const field = p.getByRole('textbox',{name:'Address',exact:true});
    await field.fill('https://speech.example.test');
    const address=await insideWindow(field);
    assert(address.width>=160);
    await p.getByRole('textbox',{name:'Model',exact:true}).fill('rehearsal');
    await picture(p,'speech');
  });
  await screen('settle','empty',async p=>{
    await p.getByText('No changes to discard').waitFor();
    await picture(p,'settle');
    await p.getByRole('button',{name:/Cancel/}).last().click();
    await p.getByRole('dialog').waitFor({state:'detached'});
  });
  p=await boot({records:{...records,holdWelcome:true}});
  try {
    const key=p.locator('.bar .newt');
    await key.waitFor();
    await picture(p,'startup');
    assert(await key.isDisabled());
    assert.equal(await p.locator('.empty-window,.side-top .side-add').count(),0);
    await p.keyboard.press('Meta+n');
    assert.equal(await p.locator('#session-sheet,.new-composer').count(),0);
    await p.evaluate(()=>__fake.welcome());
    await p.waitForFunction(()=>__ws.ui.ready);
    await ground(p);
    await key.click();
    await p.locator('.new-composer textarea').waitFor();
    console.log('passed delayed startup and first connected New tab');

  } finally {await p.context().close();}
  await screen('welcome-projects','empty',async p=>{
    await button(p,'Open a folder…').click();
    await p.getByRole('heading',{name:'Open a project'}).waitFor();
    assert.equal(await p.evaluate(()=>__fake.picked.length),1);
  });
  await screen('welcome-agents','many',async p=>{
    const name=p.locator('.wc-r .t').first();
    await name.click();
    assert.equal(await p.locator('.wc-agent-detail').innerText(),await name.getAttribute('title'));
  });
  // Crossing the sidebar breakpoint must fit all panes before the first
  // paint, even if the Result diff or the next terminal update is still due.
  await screen('result','many',async p=>{
    for (const width of [1100,360]) {
      await p.evaluate(w=>{
        window.firstSplit = new Promise(resolve=>{
          const resized = () => {
            if (innerWidth !== w) return;
            removeEventListener('resize',resized);
            requestAnimationFrame(()=>{
              const deck=document.querySelector('.deck').getBoundingClientRect();
              const panes=[...document.querySelectorAll('.pane:not([hidden])')].map(e=>e.getBoundingClientRect());
              resolve({width:deck.width,span:Math.max(...panes.map(r=>r.right))-deck.left,count:panes.length});
            });
          };
          addEventListener('resize',resized);
        });
      },width);
      await p.setViewportSize({width,height:760});
      const split=await p.evaluate(()=>window.firstSplit);
      assert(split.count>1 && Math.abs(split.width-split.span)<=1,'First split frame '+JSON.stringify(split));
    }
  });
  // A refused Stop must retain both the terminal and its original place.
  for (const background of [false,true]) await screen('terminal','many',async p=>{
    await p.setViewportSize({width:1100,height:760});
    const id=await p.evaluate(()=>{
      __ws.menu.dry=true;
      return [...__ws.records.sessions.values()].find(s=>s.project_id===__ws.ui.view && s.state==='working' && s.terminal_id).terminal_id;
    });
    await p.evaluate(id=>__ws.focusSession(id),id);
    const tab=p.locator('.tab[data-id="'+id+'"]');
    const side=p.locator('.srow[data-id="'+id+'"] .row');
    await tab.click();
    if (background) {
      await tab.click({button:'right'}); assert(await p.evaluate(()=>__ws.choose('Move to sidebar')));
      await tab.waitFor({state:'detached'});
    }
    const boxes = () => p.evaluate(() => [...document.querySelectorAll('.deck,.term-view')]
      .filter(el=>el.getClientRects().length).map(el=>{
        const {x,y,width,height}=el.getBoundingClientRect();
        return [x,y,width,height];
      }));
    const before = await boxes();
    assert(before.length > 1, 'Expected a deck with visible terminal views '+JSON.stringify(before));
    const unchanged = async stage => {
      const now = await boxes();
      assert(now.length===before.length && now.every((r,i)=>r.every((v,k)=>Math.abs(v-before[i][k])<=.5)),
        'Terminal geometry '+JSON.stringify({background,stage,before,now}));
    };
    if (background) {
      await side.click({button:'right'}); assert(await p.evaluate(()=>__ws.choose('Stop session')));
    } else await tab.locator('..').locator('.x').click();
    const row=p.locator('[data-ending="'+id+'"]');
    await row.waitFor();
    await unchanged('countdown');
    const readOrder=()=>p.locator(background?'.srow':'.tab').evaluateAll(all=>all.map(el=>el.dataset.id));
    const order=await readOrder();
    const controls=await row.locator('[role=timer],button').all();
    assert.equal(controls.length,3,'Expected both ending keys and the timer');
    for (const key of controls) {
      const miss=await key.evaluate(el=>{
        const r=el.getBoundingClientRect();
        const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        return el.contains(hit) ? null : {key:el.outerHTML.slice(0,160),rect:r.toJSON(),hit:hit?.outerHTML.slice(0,160)};
      });
      assert.equal(miss,null,'The split leaves the timer and both ending keys uncovered '+JSON.stringify({background,miss}));
    }
    await p.evaluate(()=>__fake.records.faults={'terminal.stop':'Stop refused','thought.stop':'Stop refused'});
    await row.getByRole('button',{name:background?'Stop now':'Close now'}).click();
    await row.getByText(/Stop refused/).waitFor();
    await unchanged('refusal');
    assert.deepEqual(await readOrder(),order);
    assert.equal(await p.getByRole('dialog').count(),0);
    const retry=row.getByRole('button',{name:background?'Stop again':'Close again'});
    assert(await retry.evaluate(el=>el===document.activeElement),'Retry should keep focus; active element: '+await p.evaluate(()=>document.activeElement?.outerHTML.slice(0,160)));
    if (!background) assert(await retry.evaluate((el,id)=>{
      document.querySelector('.tab[data-id="'+id+'"]').click();
      el.focus();
      return new Promise(done=>requestAnimationFrame(()=>done(el===document.activeElement)));
    },id),'A pending tab activation respects the newly focused retry key');
    await p.evaluate(()=>__fake.records.faults={});
    await retry.click(); await row.waitFor({state:'detached'});
    if (!background) await tab.waitFor({state:'detached'});
    else await unchanged('background session stopped');
  });
}
/** The update notice at the sidebar's foot (update.tsx) and the restart window behind its key (restart.tsx), in a
 *  window wide enough for the sidebar: each state of a new version, what
 *  stops and what comes back, Escape, and the restart's calls. `ALIGN52_JOIN_PICTURES` keeps a picture of each. */
async function updateNotice(browser, url) {
  const scene=fixture('many','startup'), r=scene.records;
  // The drawing's window: two agents with a resume handle, one without, a shell running a dev server and a quiet one.
  const keep=new Set(['Fix the flaky export test','Add search to the notes list','Bump the logging library','zsh','dev server']);
  for (const t of r.terminals) if (t.state==='running' && !keep.has(t.title)) {
    t.state='exited';
    for (const s of r.sessions) if (s.terminal_id===t.id) s.state='ended';
  }
  const terminal=title=>r.terminals.find(t=>t.title===title);
  const session=title=>r.sessions.find(s=>s.terminal_id===terminal(title).id);
  Object.assign(session('Fix the flaky export test'),{resume:'fixture-claude-1'});
  Object.assign(session('Add search to the notes list'),{resume:'fixture-codex-1',activity:['Read: src/notes.ts','exec_command: npm test']});
  r.runs={[terminal('dev server').id]:{state:'running',what:['npm run dev'],session:null}};
  r.coreStatus={v:[1,1],build:'fixture build',terminals:5,terminal_set:'fixture-set-5'};
  r.update={state:'available',version:'4.0.2',notes:'Statistics for every agent\n\nUsage and tokens of every agent in one view.'};
  const shots=process.env.ALIGN52_JOIN_PICTURES;
  const page=await open(browser,{label:'workspace',records:r,url,dpr:2,fixed:new Date(now),viewport:{width:1100,height:760}});
  /** The sidebar's lower part with its foot. */
  const foot=async name=>{
    if (!shots) return;
    fs.mkdirSync(shots,{recursive:true});
    const side=await page.locator('.side').boundingBox(), notice=await page.locator('.side-update').boundingBox();
    const top=Math.max(side.y,notice.y-160);
    await page.screenshot({path:path.join(shots,engine.name()+'-notice-'+name+'.png'),animations:'disabled',clip:{x:0,y:top,width:side.x+side.width+40,height:760-top}});
  };
  /** Every word in it stands on one line: nothing in a column wraps. */
  const oneLine=async locator=>assert(await locator.evaluate(root=>[...root.querySelectorAll('*')]
    .filter(el=>[...el.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()))
    .every(el=>getComputedStyle(el).whiteSpace==='nowrap')),'Text in the notice and its window never wraps');
  try {
    await page.emulateMedia({reducedMotion:'reduce'});
    const notice=page.locator('.side-update');
    // Ready: one row the foot's height above the foot, the version, and the key whose word says what pressing does
    // (on Windows installing closes Align52 and opens it again: "Install and restart"); its name says the whole of it.
    const installKey=notice.getByRole('button',{name:/^Install( and restart)?\. Installs Align52 4\.0\.2\. .*Your sessions keep running\.$/});
    await installKey.waitFor();
    assert.equal(await notice.locator('.un-v').innerText(),'4.0.2');
    // Notes stands in the row where it fits; at the sidebar's one width "Install and restart" leaves it to Settings › General.
    assert.equal(await notice.getByRole('button',{name:/^Notes\. Release notes for 4\.0\.2/}).count(),1);
    const side=await page.locator('.side').boundingBox(), box=await notice.boundingBox(), footBox=await page.locator('.side-foot').boundingBox();
    assert(Math.abs(box.height-36)<1 && Math.abs(box.y+box.height-footBox.y)<1 && Math.abs(box.x-side.x)<1,'The notice is one row of the foot\'s height, just above the foot');
    assert(await page.evaluate(()=>{
      const u=document.querySelector('.side-update'), f=document.querySelector('.side-foot'), su=getComputedStyle(u), sf=getComputedStyle(f);
      return su.paddingLeft===sf.paddingLeft && su.paddingRight===sf.paddingRight && [...u.querySelectorAll('button')].filter(b=>getComputedStyle(b).visibility!=='hidden').every(b=>b.scrollWidth<=b.clientWidth+1);
    }),'The notice and the foot share their insets, and no key is cut');
    assert.equal(await page.locator('.rail').count(),0,'The rail keeps no line of its own about a new version');
    await oneLine(notice);
    await foot('ready');
    await installKey.click();
    assert.deepEqual(await page.evaluate(()=>__fake.updates.filter(a=>a.install)),[{install:true}]);
    // Downloading, then installing: the same row says how far, the hairline above it fills, and no key stands there
    // (the host has no way to stop a download once begun).
    await page.evaluate(()=>__fake.emit({do:'update',state:'downloading',version:'4.0.2',percent:62}));
    await notice.getByText('62%',{exact:true}).waitFor();
    assert.equal((await notice.locator('.un-say').innerText()).replace(/\s+/g,' '),'Downloading 62%');
    assert.equal(await notice.locator('.un-mt>.this').evaluate(el=>Math.round(el.offsetWidth/el.parentElement.offsetWidth*100)),62);
    assert.equal(await notice.locator('button').count(),0);
    await foot('installing');
    await page.evaluate(()=>__fake.emit({do:'update',state:'installing',version:'4.0.2'}));
    await notice.getByText('Installing…',{exact:true}).waitFor();
    // Installed: the version row and one key, "Restart", that first shows what stops and what comes back.
    await page.evaluate(()=>__fake.emit({do:'update',state:'installed',version:'4.0.2'}));
    const restartKey=notice.getByRole('button',{name:/^Restart\. Shows what stops and what comes back first\./});
    await restartKey.waitFor();
    await page.mouse.move(0,0);
    assert.equal((await notice.innerText()).replace(/\s+/g,' ').trim(),'Align52 4.0.2 Restart');
    await foot('restart');
    // Failed: one plain sentence in the version's place, its cause in the hint and the key's name, and "Try again".
    await page.evaluate(()=>__fake.emit({do:'update',state:'failed',operation:'download',kind:'GitHub not reached',why:'Align52 could not reach GitHub, where new versions are published',details:'timeout',version:'4.0.2'}));
    await notice.getByText('Download failed.',{exact:true}).waitFor();
    assert.match(await notice.locator('.un-fail').getAttribute('aria-label'),/^Download failed\. Align52 could not reach GitHub/);
    assert(await notice.getByRole('button',{name:/^Try again\. Installs Align52 4\.0\.2\./}).isVisible());
    await oneLine(notice);
    await foot('failed');
    // The restart window: what stops, the agents that resume in their panes, the shells that reopen in their folder.
    await page.evaluate(()=>__fake.emit({do:'update',state:'installed',version:'4.0.2'}));
    await restartKey.click();
    const dialog=page.getByRole('dialog',{name:'Align52 4.0.2'});
    await dialog.waitFor();
    const group=name=>dialog.getByRole('region',{name}).locator('.rs-row').evaluateAll(rows=>rows.map(r=>[...r.children].map(c=>c.innerText.trim())));
    // What runs in a shell comes from the core (terminal.runs) a moment after the window opens.
    await dialog.locator('.rs-row code',{hasText:'npm run dev'}).waitFor();
    const stops=await group('Commands that stop');
    assert(stops.some(s=>s[0]==='npm test' && /^\d+ (s|min|h)$/.test(s[2])),'A working agent’s command stops, with its running time');
    assert(stops.some(s=>s[0]==='npm run dev' && s[1]==='dev server'),'A shell’s command stops, named by its terminal');
    assert(stops.some(s=>s.join(' ').includes('Bump the logging library')),'An agent without a resume handle stops: '+JSON.stringify(stops));
    assert.equal(await dialog.locator('.rs-row code',{hasText:'npm test'}).count(),1);
    const resumed=await group('Agents that resume in their panes');
    assert.equal(resumed.length,2);
    assert.equal(await dialog.getByRole('region',{name:'Agents that resume in their panes'}).locator('.amark').count(),2,'Each agent by its own mark');
    assert.deepEqual((await group('Shells that reopen in their folder')).map(s=>s[0]).sort(),['dev server','zsh']);
    await oneLine(dialog);
    if (shots) await page.screenshot({path:path.join(shots,engine.name()+'-restart-window.png'),animations:'disabled'});
    // Not now, and Escape, end nothing.
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(()=>__fake.retirements ?? []),[]);
    await restartKey.click();
    await dialog.getByRole('button',{name:'Not now'}).click();
    await dialog.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(()=>__fake.retirements ?? []),[]);
    // Restart: the core remembers the terminals shown and ends, then the host starts the installed version.
    await restartKey.click();
    await dialog.getByRole('button',{name:'Restart Align52 4.0.2'}).click();
    await dialog.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(()=>__fake.retireArgs),[{when:'now',relaunch:true,expected_terminal_set:'fixture-set-5'}]);
    assert.deepEqual(await page.evaluate(()=>__fake.restarts),[{}]);
    assert.deepEqual(page.errors,[]);
    console.log('passed update notice states and restart window');
  } finally {await page.context().close();}
}
module.exports={updateNotice};
if (require.main===module) (async()=>{
  const site=await serve(path.resolve('ui/dist'));
  let browser;
  // Home went with the realignment of 2026-11-28 (docs/rebuild-plan.md, "Terminals first"), and its layout check with it.
  try {browser=await engine.launch();await run(browser,site.url);} finally {await browser?.close();await site.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
