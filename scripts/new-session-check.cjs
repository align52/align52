// node scripts/new-session-check.cjs --chromium | --webkit
// Set ALIGN52_SESSION_PICTURES to the proposal's pictures folder for the 2x pairs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const {serve, open, workspaceReady} = require('./motion-pages.cjs');
const {placesFixture} = require('./fixtures/places.cjs');
const {boardFeed, set, tree, pane, hello, remoteId, benchId, bench, remoteFolder, sandbox} = require('./machine-tabs-check.cjs');
const {PROJ_ID, LOCAL_TARGET, ENV_DEVBOX} = require('./remote-r3-check.cjs');
const {signInStage, SB, PROTOCOL} = require('./starting-check.cjs');
const {addChoices} = require('./session-choices-check.cjs');
const output = path.resolve('output/shots');
const draft = 'Compare startup times on the two branches.\nReport the slowest step in each run.';
const button = (p,name) => p.locator('#session-sheet').getByRole('button',{name,exact:true});
const where = p => button(p,'Machine and folder');
const prompt = p => p.locator('#session-sheet textarea');
const menu = p => p.locator('#session-sheet [data-picker]:popover-open');
const pass = name => console.log('PASS', name);
const press = (p,key) => p.keyboard.press(key);
const focused = loc => loc.evaluate(el => document.activeElement === el);
const near = (a,b) => assert.ok(Math.abs(a-b) <= .51, a+' vs '+b);

async function shot(p,name,pair=true) {
  await p.mouse.move(0,0);
  await p.evaluate(()=>document.fonts.ready);
  let clip;
  if (name === 'signin') {
    const box = await p.locator('.session-strip').boundingBox();
    clip = {x:0,y:Math.round(box.y)-20,width:760,height:224};
  }
  const bytes = await p.screenshot({clip,animations:'disabled',caret:'initial'});
  const file = path.join(output,engine.name()+'-session-'+name);
  fs.writeFileSync(file+'.png',bytes);
  if (!pair || !process.env.ALIGN52_SESSION_PICTURES) return;
  const proposal = fs.readFileSync(path.join(process.env.ALIGN52_SESSION_PICTURES,name+'.png'));
  const png = await p.evaluate(async data => {
    const images = await Promise.all(data.map(async s => {
      const i = new Image();
      i.src = 'data:image/png;base64,'+s;
      await i.decode();
      return i;
    }));
    const canvas = document.createElement('canvas');
    const [left,right] = images;
    if (left.width !== 1520 || right.width !== 1520 || left.height !== right.height) throw Error('Expected matching 2x pictures');
    canvas.width = 3056; canvas.height = left.height;
    const c = canvas.getContext('2d');
    c.fillStyle='#38383c'; c.fillRect(0,0,canvas.width,canvas.height);
    c.drawImage(left,0,0); c.drawImage(right,1536,0);
    return canvas.toDataURL().split(',')[1];
  },[proposal,bytes].map(b=>b.toString('base64')));
  fs.writeFileSync(file+'-pair.png',Buffer.from(png,'base64'));
}

async function geometry(p) {
  const g = await p.locator('#session-sheet').evaluate(sheet=>{
    const rect = el => el.getBoundingClientRect().toJSON();
    const rows = ['.session-where','.kit-destination, footer'].map(selector =>
      [...sheet.querySelectorAll(selector)].flatMap(row => [...row.querySelectorAll(':scope > button')].map(rect)));
    return {box:rect(sheet),paper:rect(sheet.querySelector('textarea')),rows,
      overflow:[...sheet.querySelectorAll('.session-strip,.kit-key,.choice-name,.session-folder > span')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.textContent)};
  });
  const {box,paper,rows} = g;
  assert.deepEqual(g.overflow,[]);
  near(box.width,600); near(box.height,438+box.width-paper.width);
  near(paper.height,300); near(paper.y,box.y+(box.width-paper.width)/2);
  for (const [i,row] of rows.entries()) {
    near(row[0].x,paper.x+16);
    near(row.at(-1).right,paper.right-16);
    for (const [j,key] of row.entries()) {
      near(key.height,28); near(key.y,paper.bottom+16+36*i);
      if (j) {
        const gap = key.x-row[j-1].right;
        if (i===1 && j===row.length-2) assert.ok(gap>=8);
        else near(gap,8);
      }
    }
  }
  return rows;
}

async function visit(browser,url,kind,run) {
  const one = kind==='one' || kind==='signin';
  const fixture = placesFixture('work',{projectFixture:boardFeed(),configure({local,config,group,dev}) {
    addChoices(local,local.agents[0].checked);
    dev.agents=structuredClone(local.agents);
    dev.prefs=[{id:'session_defaults',rev:1,value:[{agent:'claude',effort:'high'}]}];
    local.screens = {};
    dev.screens[hello]='';
    config.runtime = kind==='one' ? null : 'docker';
    if (kind==='long') {
      config.environments[0].name='build-server';
      local.projects[0].folder='/Users/sam/experiments/tapped-bench';
    }
    // Exercise creation of a fresh local sandbox, without a running remote one.
    config.environments=config.environments.filter(e=>!one && e.id!==sandbox);
    group.members=group.members.filter(m=>m.target===LOCAL_TARGET || !one && m.target===ENV_DEVBOX);
  }});
  const init='localStorage.setItem("align52.lastSessionAgent","claude");localStorage.setItem("align52.lastSessionTime",Date.now()+1e9);'+fixture.init;
  const p = await open(browser,{...fixture,url,viewport:{width:760,height:549},dpr:2,init,clock:kind==='signin'});
  p.setDefaultTimeout(5000);
  try {
    await workspaceReady(p);
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
    if (!one) {
      await p.waitForFunction(target => __ws.records.forTarget(target).projects.size>=2,ENV_DEVBOX);
      const l = tree(pane('p1',['project',hello],hello));
      l.background = fixture.records.terminals.map(t=>t.id);
      l.places = {[hello]:{target:ENV_DEVBOX,project_id:remoteId,checkout:remoteFolder}};
      await set(p,l);
      await p.waitForFunction(target=>__ws.placeInFocus().target===target,ENV_DEVBOX);
    }
    await run(p);
    assert.deepEqual(p.errors,[]);
  } catch(e) {
    console.error(kind,p.errors,await p.evaluate(()=>({body:document.body.innerText.slice(-650),focus:document.activeElement?.outerHTML.slice(0,140)})));
    await shot(p,'failure-'+kind,false);
    throw e;
  } finally { await p.context().close(); }
}

async function choices(p) {
  await button(p,'Model').click();
  await menu(p).getByRole('menuitemradio',{name:'Claude Mythos'}).click();
  await button(p,'Effort').click();
  await menu(p).getByText('High',{exact:true}).click();
  await menu(p).waitFor({state:'detached'});
  await prompt(p).focus();
}

async function mainScene(p) {
  await p.evaluate(()=>__ws.openSessionSheet());
  await button(p,'Agent').waitFor();
  assert.ok(await focused(prompt(p)));
  assert.equal(await where(p).textContent(),'devbox~/projects/tapped');
  assert.equal(await button(p,'Model').innerText(),'Claude Mythos');
  assert.equal(await button(p,'Effort').innerText(),'High');
  assert.equal(await button(p,'Start').count(),1);
  await shot(p,'opening'); const empty = await geometry(p);
  await prompt(p).fill(draft);
  assert.equal(await button(p,'Start and send').count(),1);
  await shot(p,'ready'); const ready = await geometry(p);
  near(empty[1][1].width,ready[1][1].width);
  pass('prompt, focused machine, two rows and content-sized chips');
  for (const [label,picture] of [['Machine and folder','place'],['Effort','effort']]) {
    await button(p,label).click();
    await menu(p).waitFor();
    await shot(p,picture);
    await press(p,'Escape');
  }
  await prompt(p).focus();
  // A synthetic Tab has no browser traversal. The sheet must move focus itself.
  assert.ok(await prompt(p).evaluate(el=>!el.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}))));
  assert.ok(await focused(button(p,'Project')));
  await press(p,'Shift+Tab');
  assert.ok(await focused(prompt(p)));
  const keys=['Project','Machine and folder','Agent','Model','Effort'];
  for (const name of keys) {
    await press(p,'Tab');
    const chip=button(p,name);
    assert.ok(await focused(chip),name);
    if (name==='Project') await shot(p,'focus',false);
    const value=await chip.innerText();
    await press(p,'ArrowUp');
    await menu(p).waitFor();
    const box=await menu(p).boundingBox(), first=await where(p).boundingBox();
    near(box.y+box.height,first.y-12);
    if (name==='Machine and folder') {
      near(box.x,first.x); near(box.width,424); const inset = engine.name()==='chromium' ? 5.5 : 5;
      near(box.height,160+2*inset);
      const rows = await menu(p).locator(':scope > *').evaluateAll(items=>items.map(r=>r.getBoundingClientRect().toJSON()));
      assert.equal(rows.length,5);
      rows.forEach((r,i)=>{ near(r.height,32); near(r.y,box.y+inset+32*i); });
      assert.deepEqual(await menu(p).locator('.kit-menu-group').allTextContents(),['This computer','devbox']);
      assert.deepEqual(await menu(p).locator('.session-running').evaluateAll(rows=>rows.map(r=>r.childElementCount)),[2,1,1]);
      assert.equal(await menu(p).getByRole('menuitemradio',{checked:true}).count(),1);
    }
    if (name==='Effort') {
      const key = await chip.boundingBox();
      near(box.width,320); near(box.height,72); near(box.x+160,key.x+key.width/2);
      await press(p,'ArrowLeft');
      assert.equal(await chip.innerText(),'Medium');
      await geometry(p);
      await press(p,'ArrowRight');
    } else await press(p,'ArrowDown');
    assert.equal(await chip.innerText(),value);
    const after=await menu(p).boundingBox();
    near(box.width,after.width); near(box.height,after.height);
    await press(p,'Escape');
    assert.ok(await focused(chip),name+' restored');
    assert.equal(await prompt(p).inputValue(),draft);
  }
  for (const name of [/^Close/,/^Start and send/,/^Sandbox image/,/^Start in new sandbox and send/]) {
    await press(p,'Tab');
    assert.ok(await focused(button(p,name)));
  }
  await press(p,'Tab');
  assert.ok(await focused(prompt(p)),'Tab wraps to the draft');
  for (const name of [/^Start in new sandbox and send/,/^Sandbox image/,/^Start and send/,/^Close/,...keys.slice().reverse()]) {
    await press(p,'Shift+Tab');
    assert.ok(await focused(button(p,name)),'Shift+Tab to '+name);
  }
  await press(p,'Shift+Tab');
  assert.ok(await focused(prompt(p)),'Shift+Tab returns to the draft');
  pass('Tab and Shift+Tab cycle through both rows, upward menus and restored focus');
  // A sandbox that does not exist yet is no place here either: the deck starts it, by the rule of the New tab.
  await where(p).click();
  assert.equal(await menu(p).getByRole('menuitemradio',{name:/Sandbox/}).count(),0);
  await press(p,'Escape');
  const [start,box]=[await button(p,'Start and send').boundingBox(),await p.locator('#session-sheet .sandbox-start').boundingBox()];
  near(start.x+start.width,box.x+box.width);
  assert.ok(box.y>start.y+start.height && Math.min(box.width,box.height)>=28);
  const image=p.locator('#session-sheet .sb-image-chip'), seen=()=>image.evaluate(el=>getComputedStyle(el).opacity);
  await p.mouse.move(0,0); await prompt(p).focus();
  assert.equal(await seen(),'0');
  await p.mouse.move(box.x+box.width/2,box.y+14);
  assert.equal(await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(getComputedStyle(document.querySelector('#session-sheet .sb-image-chip')).opacity)))),'1');
  await choices(p);
  await shot(p,'sandbox'); await geometry(p);
  await button(p,'Sandbox image').click();
  const imageBox=await menu(p).boundingBox();
  await menu(p).getByText('Other image…').click();
  assert.deepEqual(await menu(p).boundingBox(),imageBox);
  assert.equal(await button(p,'Sandbox image').innerText(),'debian:bookworm');
  await press(p,'Escape');
  assert.ok(await focused(prompt(p)),'opened by the pointer, the list gives the caret back');
  await press(p,'Escape');
  await prompt(p).waitFor({state:'detached'});
  pass('sandbox image, editor and two Escapes');
  await p.evaluate(place=>__ws.openSessionSheet(place),{target:ENV_DEVBOX,project_id:benchId,checkout:bench});
  await button(p,'Agent').waitFor();
  assert.equal(await where(p).textContent(),'devbox~/experiments/tapped-bench');
  await prompt(p).fill(draft);
  await press(p,'Meta+Enter');
  await p.waitForFunction(()=>window.lastCapture);
  const sent=await p.evaluate(()=>lastCapture);
  assert.deepEqual([sent.project_id,sent.agent,sent.text,sent.effort],[benchId,'claude',draft,'high']);
  await p.waitForFunction(()=>document.querySelector('.pane.focus .tabw.on .lbl')?.textContent==='Bench task');
  assert.deepEqual(await p.evaluate(()=>__ws.placeInFocus()),{target:ENV_DEVBOX,project_id:benchId,checkout:bench});
  assert.equal(await p.evaluate(()=>__ws.ui.view),PROJ_ID);
  pass('context key, exact checkout and focused new tab in the original project');
}
async function longScene(p) {
  await p.evaluate(place=>__ws.openSessionSheet(place),{target:ENV_DEVBOX,project_id:benchId,checkout:bench});
  await button(p,'Agent').waitFor(); await prompt(p).fill(draft);
  assert.equal(await where(p).textContent(),'build-server~/experiments/tapped-bench');
  await geometry(p); await shot(p,'long-machine',false);
  await choices(p);
  await shot(p,'long'); await geometry(p);
  await press(p,'Shift+Meta+Enter');
  await p.waitForFunction(()=>__placesFixture.created && !document.querySelector('#session-sheet'));
  const made = await p.evaluate(()=>__placesFixture.created);
  assert.deepEqual([made.target,made.start.source,made.start.agent],[ENV_DEVBOX,benchId,'claude']);
  await p.waitForFunction(()=>__ws.placeInFocus().checkout==='/work');
  pass('12-letter machine, long path and sandbox image at 760 px');
}
async function lost(p) {
  await p.evaluate(()=>__ws.openSessionSheet());
  await button(p,'Agent').waitFor();
  await prompt(p).fill(draft);
  await p.evaluate(target=>{ __ws.envStore.onLost({target,generation:1,code:'disconnected'}); __ws.redraw(); },ENV_DEVBOX);
  await p.locator('#session-sheet .session-status').waitFor();
  assert.equal(await button(p,'Start and send').count(),0);
  await press(p,'Meta+Enter');
  assert.equal(await prompt(p).inputValue(),draft);
  assert.equal(await p.evaluate(()=>!!window.lastCapture),false);
  await shot(p,'offline',false);
  await where(p).click();
  await menu(p).getByRole('menuitemradio',{name:/This computer, ~[/]projects/}).click();
  await button(p,'Start and send').waitFor();
  assert.equal(await prompt(p).inputValue(),draft);
  pass('disconnection keeps the draft and blocks a launch until a live place is selected');
}
async function one(p) {
  await p.evaluate(()=>__ws.openSessionSheet());
  await prompt(p).waitFor();
  assert.ok(await where(p).isDisabled());
  await prompt(p).focus();
  await press(p,'Tab');
  await press(p,'Tab');
  assert.ok(await focused(button(p,'Agent')),'Tab skips the disabled machine');
  await button(p,'Project').click();
  await menu(p).getByRole('menuitemradio',{name:'loom'}).click();
  assert.match(await where(p).textContent(),/projects\/loom/);
  await p.evaluate(()=>{__ws.records.agents.clear();__ws.redraw();});
  await p.locator('.session-message').waitFor();
  assert.equal(await button(p,'Start').count(),0);
  await shot(p,'no-agents',false);
  pass('one machine, project switching and empty inventory');
}
async function signin(p) {
  await p.evaluate(signInStage,{sb:SB,protocol:PROTOCOL});
  await p.evaluate(()=>__ws.openSessionSheet());
  await choices(p);
  await p.locator('#session-sheet .sandbox-start',{hasText:'Sign in to Claude Code for sandboxes'}).waitFor();
  await press(p,'Shift+Meta+Enter');
  await p.waitForFunction(()=>__sb.terminals.length===1);
  await p.clock.fastForward(601000);
  await p.locator('#session-sheet[data-signin=failed]').waitFor();
  assert.equal(await p.locator('.session-signin-line').innerText(),'No answer from the browser');
  assert.ok(await p.locator('.session-signin-line').evaluate(el=>el.scrollHeight<=el.clientHeight+1 && el.closest('.sandbox-deck')!==null));
  await shot(p,'signin');
  await press(p,'Escape');
  await button(p,'Effort').waitFor();
  assert.equal(await button(p,'Effort').innerText(),'High');
  pass('failed sign-in and cancellation preserve the chosen effort');
}

async function main() {
  fs.mkdirSync(output,{recursive:true});
  const site=await serve(path.resolve('ui/dist'));
  const browser=await engine.launch({headless:true});
  try {
    for (const [name,check] of Object.entries({sheet:mainScene,long:longScene,lost,one,signin})) await visit(browser,site.url,name,check);
  } finally { await browser.close(); await site.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
