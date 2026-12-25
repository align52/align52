// node scripts/new-tab-check.cjs --chromium | --webkit
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const {serve, open: visitPage, workspaceReady} = require('./motion-pages.cjs');
const {placesFixture, owner, BENCH, LOOM, id} = require('./fixtures/places.cjs');
const {boardFeed, pane, tree} = require('./machine-tabs-check.cjs');
const {PROJ_ID, TERM_LOCAL, ENV_DEVBOX, ENV_TEST_RUN, ENV_UBUNTU} = require('./remote-r3-check.cjs');
const {signInStage, SB, PROTOCOL} = require('./starting-check.cjs');
const {addChoices} = require('./session-choices-check.cjs');
const out = path.resolve('output/shots');
const refs = process.env.ALIGN52_TAB_PICTURES || path.resolve(__dirname, '../output/references/new-tab');
const draft = 'Compare startup times on the two branches.\nReport the slowest step in each run.';
const key = (p,name) => p.getByRole('button',{name,exact:true});
const press = (p,k) => p.keyboard.press(k);
const prompt = p => p.locator('.pane.focus .new-composer textarea');
const menu = p => p.locator('[data-picker]:popover-open');
const where = p => key(p,'Machine and folder');
const {agentKey: agent, chooseAgent: pick} = require('./composer-foot.cjs');
const effort = p => p.getByRole('slider',{name:'Effort'});
const level = p => effort(p).getAttribute('aria-valuetext');
const settled = p => p.waitForFunction(()=>!document.querySelector('.effort-rider').style.transform);
// One level by a press on the rail.
const take = async (p,name) => {
  if (await level(p)===name) return;
  await settled(p);
  await p.locator('.effort-cell:not([hidden])').filter({has:p.locator('b',{hasText:new RegExp('^'+name+'$')})}).click();
  assert.equal(await level(p),name);
};
// The composer's two outcomes, and what is said beside the second.
const boxed = p => p.locator('.pane.focus .sandbox-start');
// It can start one: not native `disabled`, and not dim with a reason.
const lit = p => p.locator('.pane.focus .sandbox-start:enabled:not([aria-disabled])').waitFor();
const inBox = 'Shift+Meta+Enter';
const bench = {target:ENV_DEVBOX,project_id:BENCH};
const retarget = (p,ref) => p.evaluate(ref => __ws.retargetDraft(ref),ref);
// Some scenes alone: --only=work,targets
const only = process.argv.find(a=>a.startsWith('--only='))?.slice(7).split(',');
const pass = label => console.log('PASS',label);

async function shot(p, name, pair=false) {
  if (name==='where') await menu(p).getByRole('menuitemradio',{name:/tapped-bench/}).hover();
  else await p.mouse.move(0,0);
  await p.evaluate(()=>document.fonts.ready);
  const clip = await p.locator('.main').boundingBox();
  const bytes = await p.screenshot({clip,animations:'disabled',caret:'initial'});
  const file = path.join(out,engine.name()+'-tab-'+name);
  fs.writeFileSync(file+'.png',bytes);
  if (!pair) return;
  if (!fs.existsSync(refs)) {
    console.warn('Set ALIGN52_TAB_PICTURES for the reference comparison');
    return;
  }
  const proposal = fs.readFileSync(path.join(refs,'tab-'+name+'.png'));
  const png = await p.evaluate(async data => {
    const [left,right] = await Promise.all(data.map(async s => {
      const i = new Image();
      i.src = 'data:image/png;base64,'+s;
      await i.decode();
      return i;
    }));
    if (left.width !== right.width || left.height !== right.height) throw Error('Expected matching 2x pictures '+right.width+' x '+right.height);
    const c=document.createElement('canvas');
    c.width=left.width*2+16; c.height=left.height;
    const g=c.getContext('2d');
    g.fillStyle='#333'; g.fillRect(0,0,c.width,c.height);
    g.drawImage(left,0,0); g.drawImage(right,left.width+16,0);
    return c.toDataURL().split(',')[1];
  },[proposal,bytes].map(b=>b.toString('base64')));
  fs.writeFileSync(file+'-pair.png',Buffer.from(png,'base64'));
}

async function visit(browser,url,kind,run,saved) {
  const empty = kind==='empty', solo = kind==='solo' || empty, narrow=kind==='long', signin=['signin','device'].includes(kind);
  const fixture = placesFixture(empty ? 'empty' : solo ? 'one' : kind==='path' ? 'long' : ['many','layers'].includes(kind) ? 'many' : 'work',{projectFixture:boardFeed(),configure({local,dev,box,main,config,group}) {
    local.agents.push({...local.agents[0],id:'opencode',name:'OpenCode',program:'opencode'});
    local.sessionStarts=true;
    // A sandbox can start on this computer, and the agents that keep a sign-in for sandboxes have one.
    Object.assign(config,{runtime:kind==='noDocker' ? null : 'docker',kept:kind==='unsigned' ? ['codex'] : ['claude','codex','agy']});
    if (kind==='stopped') config.stopped=true;
    if (kind==='oldGit') Object.assign(config,{git:'2.39.5',farGit:'2.34.1'});
    if (kind==='remoteStopped') config.dockerStopped=true;
    if (kind==='remoteNoDocker') config.noDocker=true;
    if (kind==='localNoGit') main.git=false;
    addChoices(local,local.agents[0].checked);
    for (const agent of local.agents) if(agent.choices.efforts.length) agent.choices.default_effort='high';
    if (kind==='deckAgents') local.agents.push({...structuredClone(local.agents[0]),id:'pi',name:'Pi',program:'pi'});
    dev.agents=structuredClone(local.agents);
    box.agents=structuredClone(local.agents);
    if (signin) for (const agent of box.agents) {agent.signed_in=false;agent.stale=false;}
    if (kind==='failedAgent' || kind==='noneReady') {
      const agy={...dev.agents[0],id:'agy',name:'Antigravity',program:'agy',supported:false,
        installed:true,choices:undefined,version:null,signed_in:null,command_fails:'For Antigravity on this computer, agy --version exited with status 2 (permission denied).'};
      dev.agents=kind==='noneReady' ? [agy] : [...dev.agents,agy];
    }
    if (kind==='scratchPool') Object.assign(config.environments[2],{state:'offline',offline:true});
    if (kind==='missingProgram') {
      for (const [r,outcome] of [[local,'exited with status 127 (pi: command not found)'],[dev,'was not found']])
        r.agents.push({...r.agents[0],id:'pi',name:'Pi',program:'pi',supported:false,installed:true,choices:undefined,
          command_fails:'For Pi on this computer, pi --version '+outcome+'.'});
    }
    if (kind==='agentFailure') box.agents=box.agents.slice(0,1);
    if (kind==='removed') {
      const connection = {name:'lab-dus',hops:[{kind:'ssh',host:'lab-dus'}]};
      group.members.push({target:id(818),project_id:PROJ_ID,checkout:'/home/sam/projects/tapped',connection});
    }
    if (kind==='create' || kind==='noGit') group.members=group.members.filter(m=>m.target!==ENV_TEST_RUN);
    if (kind==='noGit') for (const project of dev.projects) project.git=false;
    if (solo) main.name='loom';
    else {
      config.environments[1].sandbox_image='debian:bookworm';
      if (narrow) {
        config.environments[0].name='build-server';
      }
      if (narrow || kind==='image') {
        config.environments[1].sandbox_source=BENCH;
      }
    }
    const l=tree(pane('p1',solo ? ['project'] : ['project',TERM_LOCAL],solo?'project':TERM_LOCAL));
    if (!solo) l.background=[id(202)];
    local.layouts=[{id:PROJ_ID,rev:1,tree:saved ?? l}];
  }});
  const init='localStorage.setItem("align52.lastSessionAgent","claude");localStorage.setItem("align52.lastSessionTime",Date.now()+1e9);'+fixture.init;
  const p = await visitPage(browser,{...fixture,init,url,viewport:{width:(narrow ? 760:880)+252,height:636},dpr:2,clock:signin});
  p.setDefaultTimeout(5000);
  try {
    await workspaceReady(p);
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
    if (!solo) await p.waitForFunction(t=>__ws.records.forTarget(t).sessions.size,ENV_TEST_RUN);
    if (signin) await p.evaluate(device=>{
      __placesFixture.signin=[];
      __placesFixture.signinText=device?'https://auth.openai.com/codex/device\r\n2. Enter this one-time code\r\nTEST-ABCDE\r\n':'https://claude.ai/fixture';
    },kind==='device');
    if (kind==='local' || kind==='onItsWay') await p.evaluate(signInStage,{sb:SB,protocol:PROTOCOL});
    if (empty) await key(p,'New session').click();
    else if (!saved) await press(p,'Meta+n');
    await prompt(p).waitFor();
    if (!saved) assert.ok(await prompt(p).evaluate(el=>el===document.activeElement));
    await run(p);
    assert.deepEqual(p.errors,[]);
  } catch(e) {
    console.error(kind,p.errors,await p.evaluate(()=>({body:document.body.innerText.slice(-450),focus:document.activeElement?.outerHTML.slice(0,150)})));
    await shot(p,'failure-'+kind);
    throw e;
  } finally {await p.context().close();}
}

async function work(p) {
  await shot(p,'open',true);
  const keys=await p.evaluate(()=>{
    const x=document.querySelector('.main').getBoundingClientRect().left;
    return [...document.querySelectorAll('.draft-address button,.composer-foot button')].map(e=>{
      const r=e.getBoundingClientRect();
      return [e.ariaLabel??e.innerText, Math.round(r.left-x),Math.round(r.width),getComputedStyle(e).fontSize];
    });
  });
  for (const selector of ['.draft-tuning [aria-label=Agent]','.draft-tuning [aria-label=Model]','.effort-rider','.place-key .path']) {
    await p.locator(selector).hover();
    assert.equal(await p.locator(selector).getAttribute('title'),null,selector);
  }
  assert.notEqual(await where(p).getAttribute('title'),await where(p).locator('.path').innerText());
  const expected=[8,94,136,271,666];
  assert.ok(keys.every((k,i)=>Math.abs(k[1]-expected[i])<=3),'key alignment '+JSON.stringify(keys));
  const measures=await p.evaluate(()=>{
    const rect=s=>document.querySelector(s).getBoundingClientRect();
    const main=rect('.main');
    return ['.bar','.composer','.kit-field-box[data-lines]','.composer-foot'].map(s=>{
      const r=rect(s);
      return [r.left-main.left,r.top-main.top,r.width,r.height].map(Math.round);
    });
  });
  // Chromium draws the half-pixel border as a whole one inside, WebKit as it is.
  const inside=engine.name()==='webkit' ? [623,132] : [622,133];
  assert.deepEqual(measures,[[0,0,880,38],[128,210,624,inside[1]],[129,211,inside[0],88],[129,299,inside[0],43]]);
  await agent(p).click();
  assert.deepEqual(await menu(p).getByRole('menuitemradio').allInnerTexts(),['Claude Code','Codex','OpenCode']);
  assert.equal(await menu(p).locator('[title]').count(),0);
  await press(p,'Escape');
  assert.equal(await where(p).textContent(),'This computer~/projects/tapped');
  await prompt(p).fill(draft);
  await agent(p).click();
  await shot(p,'who',true);
  await press(p,'Escape');
  await pick(p,'Codex');
  assert.ok(await retarget(p,{target:ENV_DEVBOX,project_id:PROJ_ID}));
  await where(p).click();
  await menu(p).waitFor();
  await shot(p,'where',true);
  await clearPrompt(p);
  await menu(p).getByRole('menuitemradio',{name:/tapped-bench/}).click();
  await prompt(p).focus();
  await shot(p,'send',true);
  assert.equal(await p.evaluate(()=>starts.length),0);
  assert.equal(await prompt(p).inputValue(),draft);
  await press(p,'Meta+Enter');
  await p.waitForFunction(()=>starts.length===1 && !document.querySelector('.new-tab'));
  assert.deepEqual(await p.evaluate(()=>starts[0]),{target:ENV_DEVBOX,project:BENCH,agent:'codex'});
  assert.equal(await p.evaluate(()=>lastCapture.text),draft);
  assert.equal(await p.locator('.tabw').count(),3);
  pass('open, choose agent and effort, retarget, send once and replace New');
}
// The whole way with one hand each: what was chosen in the foot is what the start asks for.
async function current(p) {
  // The water moves only while it is touched, and not at all for someone who wants no motion.
  const frames=async ms=>p.evaluate(ms=>new Promise(done=>{
    const c=document.querySelector('.effort-water canvas').getContext('2d'), put=c.putImageData; let n=0;
    c.putImageData=function(...a){n++;return put.apply(this,a);};
    setTimeout(()=>{c.putImageData=put;done(n);},ms);
  }),ms);
  const still=await p.locator('.effort-water canvas').evaluate(el=>el.toDataURL());
  await p.locator('.effort-cell:not([hidden])').first().hover();
  assert.equal(await frames(300),0,'no motion wanted, none drawn');
  await p.mouse.move(0,0);
  assert.equal(await p.locator('.effort-water canvas').evaluate(el=>el.toDataURL()),still);
  await take(p,'Low');
  assert.equal(await p.locator('.effort-rider').evaluate(el=>getComputedStyle(el).transform),'none','without motion the key is there at once');
  await p.emulateMedia({reducedMotion:'no-preference'});
  await p.locator('.effort-cell:not([hidden])').last().hover();
  assert.ok(await frames(300)>3,'alive under the pointer');
  await take(p,'Max');
  await p.waitForTimeout(6000);
  assert.equal(await frames(500),0,'a pointer left lying on it lets it calm');
  await p.mouse.move(0,0);
  assert.equal(await frames(500),0,'at rest nothing runs');
  // Closing the tab under a running current leaves nothing behind that could fail.
  await take(p,'Low');
  await prompt(p).focus();
  await press(p,'Escape');
  await prompt(p).waitFor({state:'detached'});
  await p.waitForTimeout(200);
  pass('the current runs only under a hand');
}
async function pointer(p) {
  await pick(p,'Codex');
  await key(p,'Model').click();
  await menu(p).getByRole('menuitemradio',{name:'Fast'}).click();
  await take(p,'Low');
  await p.keyboard.type('Compare startup times.');
  const model=await key(p,'Model').boundingBox();
  await p.mouse.click(model.x+model.width+16,model.y+14);
  assert.ok(await prompt(p).evaluate(el=>el===document.activeElement),'the bare foot belongs to the prompt');
  await key(p,'Start and send').click();
  await p.waitForFunction(()=>__fake.sent && !document.querySelector('.new-tab'));
  const sent=await p.evaluate(()=>__fake.sent);
  assert.deepEqual([sent.agent,sent.model,sent.effort,sent.text],['codex','fast','low','Compare startup times.']);
  pass('pointer only: agent, model, effort, Start');
}
async function keys(p) {
  await press(p,'Tab'); await press(p,'ArrowDown'); await press(p,'ArrowDown'); await press(p,'Enter');
  await press(p,'Tab'); await press(p,'ArrowDown'); await press(p,'ArrowDown'); await press(p,'Enter');
  await press(p,'Tab'); await press(p,'Home');
  await p.keyboard.type('Compare startup times.');
  await press(p,'Meta+Enter');
  await p.waitForFunction(()=>__fake.sent && !document.querySelector('.new-tab'));
  const {agent:who,model,effort:how,text}=await p.evaluate(()=>__fake.sent);
  assert.deepEqual([who,model,how,text],['codex','fast','low','Compare startup times.']);
  pass('keys only: agent, model, effort, prompt, Start');
}
async function box(p,name) {
  await prompt(p).fill(draft);
  assert.ok(await retarget(p,{target:ENV_TEST_RUN,project_id:PROJ_ID}));
  await key(p,'Sandbox image').waitFor();
  await shot(p,name,true);
  if (name==='box') {
    await prompt(p).focus();
    const order=['Agent','Model','Effort','Start and send','Sandbox image','Start in new sandbox and send','Project','Machine and folder'];
    await traverse(p,'Tab',[...order,'Prompt']);
    await traverse(p,'Shift+Tab',[...order.toReversed(),'Prompt']);
  }
  pass(name);
}
const sandbox = {target:ENV_TEST_RUN,project_id:PROJ_ID};
const phase = (p,name) => p.locator('.new-composer[data-signin="'+name+'"]').waitFor();
async function signin(p) {
  await prompt(p).fill(draft);
  assert.ok(await retarget(p,sandbox));
  await press(p,'Meta+Enter');
  await p.waitForFunction(()=>__placesFixture.signin.length===1);
  await p.evaluate(()=>{
    const {target,id:terminal}=__placesFixture.signin[0];
    __fake.emit({target,terminal,kind:'asks',why:'sandbox',ask:'fixture',host:'claude.ai',signin:'Claude Code'},'environment_page');
  });
  await phase(p,'asks');
  await shot(p,'consent');
  assert.ok(await prompt(p).evaluate(el=>el.readOnly));
  await p.clock.fastForward(601000);
  await phase(p,'failed');
  await key(p,'Paste code').waitFor();
  await shot(p,'signin',true);
  await key(p,'Paste code').click();
  await phase(p,'paste');
  await shot(p,'paste');
  await press(p,'Escape');
  assert.equal(await prompt(p).inputValue(),draft);
  assert.equal(await p.evaluate(()=>starts.length),0);
  await press(p,'Meta+Enter');
  await p.waitForFunction(()=>__placesFixture.signin.length===2);
  await p.evaluate(()=>__placesFixture.signin[1].finish(false));
  await phase(p,'failed');
  await key(p,'Try again').click();
  await p.waitForFunction(()=>__placesFixture.signin.length===3);
  await p.evaluate(()=>__placesFixture.signin[2].finish(true));
  await p.waitForFunction(()=>starts.length && !document.querySelector('.new-tab'));
  assert.equal(await p.evaluate(()=>lastCapture.text),draft);
  assert.equal(await p.evaluate(()=>starts[0].target),ENV_TEST_RUN);
  pass('consent, failed sign-in, paste, cancellation, retry and resume in the same sandbox');
}
async function device(p) {
  await prompt(p).fill(draft);
  await retarget(p,sandbox);
  await pick(p,'Codex');
  await press(p,'Meta+Enter');
  await phase(p,'asks');
  assert.equal(await p.locator('.session-device code').textContent(),'TEST-ABCDE');
  await shot(p,'device');
  await press(p,'Escape');
  assert.equal(await prompt(p).inputValue(),draft);
  pass('device code stays in the signing draft');
}
async function clearPrompt(p) {
  const panel = await menu(p).boundingBox(), field = await prompt(p).boundingBox();
  if (await menu(p).evaluate(el=>el.classList.contains('places-menu'))) {
    assert.ok(panel.y+panel.height<=p.viewportSize().height,'The place list stays in the window');
  } else assert.ok(panel.y+panel.height<=field.y,'The menu leaves the draft visible');
  return [panel.width,panel.height];
}
const tab = (p,id) => p.locator('.tab[data-id="'+id+'"]');
const selected = p => p.locator('.tabw.on .tab').first().getAttribute('data-id');
const layout = p => p.evaluate(()=>__ws.layout(__ws.ui.view));

async function drafts(p) {
  const one=await selected(p);
  assert.equal(await retarget(p,{target:ENV_DEVBOX,project_id:'missing'}),false);
  await prompt(p).fill(draft);
  await pick(p,'Codex');
  await take(p,'Low');
  assert.ok(await prompt(p).evaluate(el=>el===document.activeElement),'a level taken with the pointer leaves the caret in the prompt');
  await press(p,'Meta+n');
  const two=await selected(p);
  assert.notEqual(one,two);
  assert.equal(await prompt(p).inputValue(),'');
  assert.equal(await agent(p).innerText(),'Claude Code');
  await prompt(p).fill('Another run');
  await tab(p,one).click();
  assert.equal(await prompt(p).inputValue(),draft);
  assert.equal(await agent(p).innerText(),'Codex');
  assert.equal(await level(p),'Low');
  assert.ok(!JSON.stringify(await layout(p)).includes('Another run'));
  await shot(p,'two-drafts');
  await retarget(p,bench);
  await press(p,'Meta+Enter');
  await p.waitForFunction(()=>starts.length && document.querySelectorAll('.new-tab').length===1);
  assert.equal(await p.evaluate(()=>lastCapture.effort),'low');
  const after=(await layout(p)).tree;
  assert.equal(after.tabs[3],two);
  assert.equal(after.active,after.tabs[2]);
  await tab(p,two).click();
  assert.equal(await prompt(p).inputValue(),'Another run');
  await press(p,'Meta+n');
  await press(p,'Escape');
  assert.equal(await selected(p),two);
  assert.equal(await prompt(p).inputValue(),'Another run');
  pass('draft text and effort, same folder twice, exact middle slot and return focus');
}
async function project(p) {
  const opening=await selected(p);
  await prompt(p).fill(draft);
  await pick(p,'Codex');
  await retarget(p,bench);
  await key(p,'Project').click();
  await menu(p).waitFor();
  await clearPrompt(p);
  await shot(p,'projects');
  await menu(p).getByRole('menuitemradio',{name:'loom'}).click();
  assert.equal(await selected(p),opening);
  assert.equal(await prompt(p).inputValue(),draft);
  assert.equal(await agent(p).innerText(),'Codex');
  assert.equal(await where(p).count(),0);
  assert.equal(await p.evaluate(()=>starts.length),0);
  await tab(p,TERM_LOCAL).click();
  await tab(p,opening).click();
  assert.equal(await key(p,'Project').textContent(),'loom');
  assert.equal(await prompt(p).inputValue(),draft);
  await press(p,'Meta+Enter');
  await p.waitForFunction(id=>__ws.ui.view===id,LOOM);
  assert.ok(!await p.evaluate(({project,id})=>__ws.L.paneOf(__ws.layout(project),id)!=null,{project:PROJ_ID,id:opening}));
  assert.equal(await p.evaluate(()=>__fake.sent.text),draft);
  pass('changing project preserves the draft and opens its destination only after Start');
}
async function refusal(p) {
  await prompt(p).fill(draft);
  await p.evaluate(()=>__fake.records.refuse='The folder is read-only.');
  await press(p,'Meta+Enter');
  await p.locator('.session-error').waitFor();
  assert.match(await p.locator('.session-error').textContent(),/folder is read-only/);
  assert.equal(await prompt(p).inputValue(),draft);
  assert.equal(await prompt(p).isEditable(),true);
  await shot(p,'refused');
  await p.evaluate(()=>__fake.records.refuse=null);
  await press(p,'Meta+Enter');
  await prompt(p).waitFor({state:'detached'});
  assert.equal(await p.locator('.tabw').count(),3);
  pass('service refusal, editability and retry');
}
async function traverse(p,chord,order) {
  for (const name of order) {
    await press(p,chord);
    const active = name==='Prompt' ? prompt(p) : name==='Effort' ? effort(p) : key(p,name);
    assert.ok(await active.evaluate(el=>el===document.activeElement),chord+' to '+name);
  }
}
async function keyboard(p) {
  // A synthetic Tab has no native traversal. WebKit skips buttons by default.
  assert.ok(await prompt(p).evaluate(el=>!el.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}))));
  assert.ok(await agent(p).evaluate(el=>el===document.activeElement));
  await p.keyboard.type('Measure the slowest step');
  assert.equal(await prompt(p).inputValue(),'Measure the slowest step','words typed on a key of the foot reach the prompt');
  const order=['Agent','Model','Effort','Start and send','Sandbox image','Start in new sandbox and send','Project','Machine and folder'];
  await traverse(p,'Tab',[...order,'Prompt']);
  await traverse(p,'Shift+Tab',[...order.toReversed(),'Prompt']);
  await traverse(p,'Tab',order);
  // Escape and move on before the next paint. Closing the menu must not
  // reclaim focus from Project a frame later.
  await press(p,'Enter');
  await menu(p).waitFor();
  const back=await p.evaluate(async()=>{
    const send=(key,shiftKey=false)=>document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown',{key,shiftKey,bubbles:true,cancelable:true}));
    send('Escape');
    await Promise.resolve();
    send('Tab',true);
    const now=document.activeElement.ariaLabel;
    await new Promise(resolve=>requestAnimationFrame(resolve));
    return [now,document.activeElement.ariaLabel];
  });
  assert.deepEqual(back,['Project','Project']);
  await shot(p,'project-focus');
  await traverse(p,'Tab',['Machine and folder']);
  await press(p,'Enter');
  await menu(p).waitFor();
  await press(p,'Escape');
  await p.waitForFunction(()=>document.activeElement.ariaLabel==='Machine and folder');
  await traverse(p,'Shift+Tab',['Project','Start in new sandbox and send','Sandbox image','Start and send','Effort']);
  await press(p,'ArrowLeft');
  assert.equal(await level(p),'Medium');
  await press(p,'ArrowRight');
  assert.equal(await level(p),'High');
  await shot(p,'keyboard');
  await traverse(p,'Shift+Tab',['Model']);
  await press(p,'Enter');
  await menu(p).waitFor();
  const bounds=await wholeModels(p);
  await press(p,'End');
  await press(p,'Enter');
  assert.deepEqual(await wholeModels(p),bounds);
  await shot(p,'models');
  await press(p,'Escape');
  assert.equal(await p.evaluate(()=>document.activeElement.ariaLabel),'Model');
  await traverse(p,'Shift+Tab',['Agent']);
  await press(p,'ArrowDown');
  await menu(p).waitFor();
  await press(p,'End');
  await press(p,'Enter');
  assert.equal(await agent(p).innerText(),'OpenCode');
  assert.ok(await agent(p).evaluate(el=>el===document.activeElement),'opened by a key, the list returns to its key');
  assert.equal(await effort(p).count(),0);
  assert.equal(await p.evaluate(()=>matchMedia('(prefers-reduced-motion: reduce)').matches),true);
  await shot(p,'reduced-motion');
  await press(p,'Escape');
  assert.equal(await selected(p),TERM_LOCAL);
  pass('keyboard only, reduced motion, fixed model menu, no effort support');
}
async function pathCase(p) {
  await p.setViewportSize({width:760,height:636});
  await retarget(p,bench);
  await prompt(p).fill(('Run both branches.\n').repeat(60));
  await prompt(p).press('Control+End');
  assert.ok(await prompt(p).evaluate(e=>e.scrollHeight>e.clientHeight));
  assert.equal(await where(p).locator('.machine').textContent(),'benchmarkbox');
  assert.ok((await where(p).getAttribute('title')).length>200);
  assert.match(await where(p).innerText(),/tapped-bench/);
  await shot(p,'long-path');
  await where(p).click();
  await menu(p).waitFor();
  await clearPrompt(p);
  await shot(p,'long-menu');
  await press(p,'Escape');
  await retarget(p,sandbox);
  await shot(p,'narrow');
  assert.deepEqual(await p.locator('.draft-address .surface-chip').evaluateAll(keys=>keys.filter(k=>k.scrollWidth>k.clientWidth+1).map(k=>k.innerText)),[]);
  pass('760 px window, 12-letter machine, longest folder and scrollable prompt');
}
async function many(p) {
  await retarget(p,bench);
  await prompt(p).fill(draft);
  await where(p).click();
  await menu(p).waitFor();
  await clearPrompt(p);
  assert.equal(await menu(p).locator('.kit-menu-group').count(),4);
  await press(p,'End');
  await shot(p,'many');
  await press(p,'Escape');
  await p.evaluate(()=>__placesFixture.lose());
  await p.locator('.session-status').filter({hasText:/Reconnecting|Offline/}).waitFor();
  assert.equal(await key(p,'Start and send').count(),0);
  assert.match(await where(p).innerText(),/Reconnecting/);
  assert.ok(await agent(p).isDisabled());
  assert.equal(await agent(p).innerText(),'Claude Code');
  assert.equal(await p.locator('.composer-foot :is(button:enabled,[role=slider]:not([inert]))').count(),0);
  await shot(p,'cut-off');
  await key(p,'Use This computer').click();
  assert.equal(await prompt(p).inputValue(),draft);
  await key(p,'Start and send').waitFor();
  pass('four machines, disconnection and safe retarget');
}
const wholeModels = p => wholeList(p,'button');
async function wholeList(p,opener) {
  return menu(p).evaluate((el,opener)=>{
    const rect=el.getBoundingClientRect(), pane=el.closest('.new-composer').getBoundingClientRect();
    const chip=(opener==='button' ? el.previousElementSibling : document.querySelector(opener)).getBoundingClientRect();
    const [one,two]=el.querySelectorAll('button'), row=two&&opener!=='button' ? two.offsetTop-one.offsetTop : one.offsetHeight, apart=row-one.offsetHeight;
    if(rect.top<chip.bottom || rect.bottom>pane.bottom || rect.left<pane.left || rect.right>pane.right ||
      el.clientHeight<one.offsetHeight || (el.clientHeight+apart)%row || el.scrollTop%row)
      throw Error(JSON.stringify({rect,pane,chip,row,scroll:el.scrollTop,inside:el.clientHeight}));
    return [rect.x,rect.y,rect.width,rect.height];
  },opener);
}
async function catalogs(p) {
  // Labels and grouping from core/tests/choices.rs, plus the owner's overflow case.
  const lists={
    claude:['Opus 5.5','Fable 5.2','Sonnet 5.5','Haiku 5.5','Sonnet 4.6','Fable 5.1','Haiku 4.5','Opus 4.6','Mythos 5.2'],
    codex:['GPT-6.2-Sol','GPT-6.1 Terra','GPT-6-Luna'],
    opencode:['iu/claude-opus-4-8','iu/gdpr.deepseek-ai/DeepSeek-V3.2','iu/gpt-4o','opencode/muse-ember-1.1-free','opencode/x-preview-f-free'],
    agy:['Gemini 4 Neon','Gemini 4 Carbon','Gemini 4 Hydrogen','Orchestrator (Neon)','Orchestrator','Orchestrator (Argon)'],
    pi:['deepseek/deepseek-flash','deepseek/deepseek-v4-pro','openai/gpt-plain'],
  };
  await p.evaluate(lists=>{
    const agents=__ws.records.agents;
    for(const [id,labels] of Object.entries(lists)) {
      const base=agents.get(id) ?? agents.get('claude');
      const models=labels.map((label,i)=>({label,id:label,more:id==='claude' && i>=5}));
      agents.set(id,{...base,id,name:({agy:'Antigravity',pi:'Pi'})[id] ?? base.name,
        choices:{...base.choices,models,default_model:labels[0]}});
    }
    __ws.redraw();
  },lists);
  const chrome=636-(await p.locator('.new-composer').boundingBox()).height;
  for(const height of [400,500,510,600,700,800,900,1000]) {
    await p.setViewportSize({width:760,height:height+chrome});
    for(const [i,name] of ['Claude Code','Codex','OpenCode','Antigravity','Pi'].entries()) {
      await pick(p,name);
      const labels=Object.values(lists)[i];
      const chip=key(p,'Model');
      await chip.press('ArrowDown');
      await menu(p).waitFor();
      const bounds=await wholeModels(p);
      if(!i && await menu(p).locator('[aria-expanded=false]').count()) {
        await press(p,'End');
        await press(p,'Enter');
        await menu(p).locator('[aria-expanded=true]').waitFor();
        assert.deepEqual(await wholeModels(p),bounds);
      }
      await press(p,'End');
      assert.deepEqual(await wholeModels(p),bounds);
      assert.equal(await menu(p).locator(':focus').innerText(),labels.at(-1));
      if(height===400 || height===1000) await shot(p,'models-'+height+'-'+Object.keys(lists)[i]);
      await press(p,'Enter');
      assert.equal(await chip.textContent(),labels.at(-1));
      await chip.press('Enter');
      await press(p,'Home');
      await wholeModels(p);
      await press(p,'Enter');
      assert.equal(await chip.textContent(),labels[0]);
    }
  }
  pass('five agent catalogs, whole rows and keyboard selection in 400–1000 px panes');
  // Stretch each recorded list beyond even the tallest pane. IDs stay
  // distinct when two providers expose the same label.
  await p.evaluate(ids=>{
    for(const id of ids) {
      const row=__ws.records.agents.get(id);
      const models=row.choices.models;
      row.choices.models=Array.from({length:48},(_,i)=>({...models[i%models.length],id:String(i),more:id==='claude' && i>=5}));
      row.choices.default_model='0';
    }
    __ws.redraw();
  },Object.keys(lists));
  for (const name of ['Claude Code','Codex','OpenCode','Antigravity','Pi']) {
    await pick(p,name);
    await key(p,'Model').press('Enter');
    await menu(p).waitFor();
    const bounds=await wholeModels(p);
    if(await menu(p).locator('[aria-expanded=false]').count()) {
      await press(p,'End');
      await press(p,'Enter');
      await menu(p).locator('[aria-expanded=true]').waitFor();
    }
    await press(p,'End');
    assert.deepEqual(await wholeModels(p),bounds);
    assert.ok(await menu(p).evaluate(el=>el.scrollTop>0 && el.scrollTop+el.clientHeight===el.scrollHeight));
    await press(p,'Home');
    assert.deepEqual(await wholeModels(p),bounds);
    assert.equal(await menu(p).evaluate(el=>el.scrollTop),0);
    await press(p,'Escape');
  }
  pass('48-row lists reach both ends inside a fixed box for all five agents');
}
async function targets(p) {
  for (const n of [4,5,6,8]) {
    await p.evaluate(n=>{
      const agents=__ws.records.agents;
      const base=agents.get('claude');
      const more=[['agy','Antigravity','Gemini Neon'],['pi','Pi','deepseek/deepseek-flash'],['extra','Extra'],['other','Other'],['custom','Custom']];
      for(const [id,name,label] of more.slice(0,n-3)) agents.set(id,{...base,id,name,choices:label && {
        ...base.choices,models:[{id:'one',label},{id:'two',label:'Next'}],default_model:id==='agy'?null:'one',
      }});
      __ws.redraw();
    },n);
    await pick(p,'Antigravity');
    if(n===4) {
      assert.equal(await key(p,'Model').textContent(),'Antigravity’s own');
      await key(p,'Model').click();
      await menu(p).getByText('Gemini Neon').click();
    }
    assert.equal(await key(p,'Model').textContent(),'Gemini Neon');
    for (const width of [1560,1000,760]) {
      await p.setViewportSize({width,height:720});
      await agent(p).click();
      const rows=menu(p).getByRole('menuitemradio');
      assert.equal(await rows.count(),n);
      assert.equal(await menu(p).locator('[aria-checked=true]').innerText(),'Antigravity');
      await wholeModels(p);
      const bounds=await menu(p).boundingBox();
      for (let i=0;i<n;i++) { await rows.nth(i).hover(); assert.deepEqual(await menu(p).boundingBox(),bounds,'one size whatever is under the pointer');
        assert.equal(await rows.evaluateAll(all=>all.filter(el=>getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)').length),1,'one lit row'); }
      assert.ok((await rows.evaluateAll(els=>els.map(el=>el.scrollWidth<=el.clientWidth+1))).every(Boolean));
      await shot(p,'agents-'+n+'-'+width);
      await press(p,'Escape');
    }
  }
  for(const [name,model] of [['Claude Code','Claude Mythos'],['Codex','GPT Sol'],['Pi','deepseek/deepseek-flash']]) {
    await pick(p,name);
    assert.equal(await key(p,'Model').textContent(),model);
    assert.equal(await level(p),'High');
  }
  // A long name keeps its own part whole and tells the rest on hover. One that fits tells nothing twice.
  const cut=await key(p,'Model').evaluate(el=>{const all=el.getBoundingClientRect();return [...el.querySelectorAll('.choice-name > span')].map(s=>{const r=s.getBoundingClientRect();return [s.textContent,r.top>=all.top&&r.bottom<=all.bottom&&s.scrollWidth<=s.clientWidth];});});
  assert.deepEqual(cut,[['deepseek/',true],['deepseek-flash',true]]);
  await key(p,'Model').hover(); assert.equal(await key(p,'Model').getAttribute('title'),null);
  await p.evaluate(()=>{const row=__ws.records.agents.get('pi');row.choices={...row.choices,models:[{id:'one',label:'opencode/muse-ember-1.1-free'},{id:'two',label:'Next'}]};__ws.redraw();});
  await p.waitForFunction(()=>document.querySelector('.composer-foot [aria-label=Model]').textContent.includes('muse'));
  assert.deepEqual(await key(p,'Model').evaluate(el=>{const all=el.getBoundingClientRect();return [...el.querySelectorAll('.choice-name > span')].map(s=>{const r=s.getBoundingClientRect();return [s.textContent,r.top>=all.top&&r.bottom<=all.bottom&&s.scrollWidth<=s.clientWidth];});}),[['opencode/',false],['muse-ember-1.1-free',true]]);
  await p.mouse.move(0,0); await key(p,'Model').hover(); assert.equal(await key(p,'Model').getAttribute('title'),'opencode/muse-ember-1.1-free');
  for(const name of ['OpenCode','Custom']) {
    await pick(p,name);
    assert.equal(await key(p,'Model').count()+await effort(p).count(),0);
  }
  await p.evaluate(()=>{
    const agent=__ws.records.agents.get('agy');
    Object.assign(agent.choices,{models:[{id:'one',label:'Gemini Neon'}],efforts:['high'],default_model:'one'});
    __ws.redraw();
  });
  await pick(p,'Antigravity');
  assert.equal(await key(p,'Model').count()+await effort(p).count(),0);
  pass('one chosen agent, a list of one size at three widths and the five built-in pickers');
}
async function agents(p) {
  await p.evaluate(()=>{__ws.records.agents.delete('codex');__ws.records.agents.delete('opencode');__ws.redraw();});
  assert.equal(await agent(p).innerText(),'Claude Code');
  assert.ok(await agent(p).isDisabled(),'one agent has nothing to change to');
  await shot(p,'one-agent');
  await p.evaluate(()=>{__ws.records.agents.clear();__ws.redraw();});
  await p.locator('.session-message').waitFor();
  await shot(p,'no-agents');
  assert.equal(await key(p,'Start').count(),0);
  assert.equal(await p.locator('.tab-add:enabled').count(),1);
  pass('one and no agents with the plain terminal available');
}
async function image(p) {
  await retarget(p,sandbox);
  await key(p,'Sandbox image').click();
  // The list opens below the deck: the prompt and both keys stay in sight, whatever its last row turns into.
  const clear=async()=>{
    const list=await menu(p).boundingBox(), deck=await p.locator('.sandbox-deck').boundingBox();
    assert.ok(list.y>=deck.y+deck.height && list.y+list.height<=p.viewportSize().height,'below the deck, inside the window');
    return [list.width,list.height];
  };
  const bounds=await clear();
  assert.equal(await menu(p).locator('.sb-image-reach').innerText().then(t=>t.replace(/\s+/g,' ')),'Sandboxes can reach Only model providers');
  await shot(p,'images');
  await menu(p).getByRole('menuitemradio').nth(1).hover();
  assert.equal(await menu(p).locator('button').evaluateAll(all=>all.filter(el=>getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)').length),1,'one lit row');
  await menu(p).locator('.sb-image-other').click();
  const field=p.locator('.sb-image-input');
  await field.fill('bad image');
  await press(p,'Enter');
  await p.locator('.sb-image-validation').waitFor();
  assert.deepEqual(await clear(),bounds);
  await shot(p,'invalid-image');
  assert.ok(await p.locator('.sb-image-validation').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await field.fill('alpine:latest');
  await press(p,'Enter');
  await focused(prompt(p));
  await p.mouse.move(0,0);
  assert.match(await key(p,'Sandbox image').textContent(),/alpine:latest/);
  assert.equal(await seen(p),'1','an image of one\'s own stays in sight');
  assert.equal(await p.evaluate(()=>starts.length),0);
  await press(p,inBox);
  await p.waitForFunction(()=>starts.length && !document.querySelector('.new-tab'));
  assert.notEqual(await p.evaluate(()=>starts[0].target),ENV_TEST_RUN);
  const made=await p.evaluate(()=>__placesFixture.created.start);
  assert.deepEqual([made.source,made.image],[BENCH,'alpine:latest']);
  pass('image list below the deck, validation and a new sandbox beside the chosen one, from the same folder');
}
async function scratchPool(p) {
  await p.evaluate(()=> {
    const host=window.__remoteHost;
    window.offers=[];
    window.__remoteHost=(name,args)=>{
      if(name!=='host.environment_connect') return host(name,args);
      offers.push(args);
      throw Error('Connection refused.');
    };
  });
  await key(p,'Project').click();
  await menu(p).getByRole('menuitemradio',{name:'Scratch'}).click();
  assert.deepEqual(await p.evaluate(()=>offers),[]);
  await where(p).click();
  await menu(p).getByText(/Connection refused/).waitFor();
  await key(menu(p),'Connect to Ubuntu').waitFor();
  assert.deepEqual(await p.evaluate(()=>offers),[{target:ENV_UBUNTU,background:true}]);
  await shot(p,'scratch-pool');
  await press(p,'Escape');
  pass('Scratch offers a saved machine without a project folder and retries inline');
}
async function empty(p) {
  assert.equal(await key(p,'Project').innerText(),'Scratch');
  assert.equal(await where(p).count(),0);
  await shot(p,'empty');
  await prompt(p).fill(draft);
  await press(p,'Meta+Enter');
  await p.waitForFunction(()=>__ws.current()?.id && !document.querySelector('.new-tab'));
  assert.equal(await p.evaluate(()=>__fake.sent.text),draft);
  pass('empty window starts in Scratch');
}
async function split(p) {
  await prompt(p).fill(draft);
  await key(p,'Split right').click();
  await p.locator('.pane').nth(1).waitFor();
  assert.equal(await prompt(p).inputValue(),draft);
  await shot(p,'split');
  await press(p,'Meta+w');
  await p.locator('.pane').nth(1).waitFor({state:'detached'});
  assert.equal(await selected(p),TERM_LOCAL);
  await press(p,'Meta+n');
  await prompt(p).fill(draft);
  await retarget(p,bench);
  await press(p,'Meta+t');
  await p.waitForFunction(()=>starts.length===1);
  assert.deepEqual(await p.evaluate(()=>starts[0]),{target:ENV_DEVBOX,project:BENCH});
  await p.locator('.new-tab .tab').click();
  assert.equal(await prompt(p).inputValue(),draft);
  pass('close a draft split and keep a filled draft across a plain terminal');
}
async function noGit(p) {
  await retarget(p,bench);
  await where(p).click();
  await menu(p).getByRole('menuitemradio',{name:/devbox, .*tapped-bench/}).waitFor();
  assert.equal(await menu(p).getByRole('menuitemradio',{name:/devbox, Sandbox/}).count(),0);
  await press(p,'Escape');
  await off(p,'No Git repository in tapped-bench');
  pass('a remote folder that cannot be copied offers no sandbox start and says why');
}
async function create(p) {
  await retarget(p,bench);
  await where(p).click();
  // What does not exist yet is no place.
  assert.equal(await menu(p).getByRole('menuitemradio',{name:/Sandbox/}).count(),0);
  await press(p,'Escape');
  assert.equal(await p.evaluate(()=>!!__placesFixture.created),false);
  await shot(p,'create');
  // A double press makes one sandbox.
  await p.mouse.dblclick(...await middle(boxed(p)));
  await p.waitForFunction(()=>starts.length===1 && !document.querySelector('.new-tab'));
  const made=await p.evaluate(()=>__placesFixture.created);
  assert.equal(made.target,ENV_DEVBOX);
  assert.equal(made.start.source,BENCH);
  assert.equal(made.start.agent,'claude');
  assert.equal(made.start.image,'debian:bookworm');
  assert.equal(await p.evaluate(()=>__placesFixture.sandboxes.length),1);
  pass('one press: a new sandbox from the chosen remote folder, and the session in it');
}
async function local(p) {
  await prompt(p).fill(draft);
  // No agent has a sign-in for sandboxes here yet.
  assert.equal(await boxed(p).innerText(),'Sign in to Claude Code for sandboxes');
  await press(p,inBox);
  await p.waitForFunction(()=>__sb.terminals.length===1);
  assert.equal(await p.evaluate(()=>__fake.sent ?? null),null,'nothing starts in the folder itself');
  assert.equal(await p.locator('.sandbox-deck[data-busy]').count(),1);
  assert.equal(await prompt(p).evaluate(el=>el.readOnly),true);
  await p.evaluate(()=>{__sb.signedIn=true;__sb.end(0);});
  await p.waitForFunction(()=>__sb.captured.length===1);
  assert.equal(await p.evaluate(()=>__sb.captured[0].text),draft);
  assert.equal(await p.evaluate(()=>__sb.captured[0].project_id===__sb.work),true);
  assert.equal(await p.locator('.sandbox-deck .session-signin-progress').innerText(),'Starting Claude Code and sending prompt');
  assert.equal(await p.evaluate(()=>__sb.starts),1);
  pass('new local sandbox resumes the prompt on its /work service');
}
// On its way, in every phase and at three widths: nothing of the deck is cut, and the line that says so stays where the
// key was pressed.
async function onItsWay(p) {
  const whole=async at=>{
    const cut=await p.evaluate(()=>{const deck=document.querySelector('.sandbox-deck'),d=deck.getBoundingClientRect();
      return [...deck.querySelectorAll('.draft-answer > *,.rt-stage > *,.session-signin-rows p,button')].filter(e=>{const r=e.getBoundingClientRect();return r.left<d.left||r.right>d.right||r.bottom>d.bottom||e.scrollWidth>e.clientWidth+1&&e.clientWidth;}).map(e=>e.className+' '+e.textContent);});
    assert.deepEqual(cut,[],at);
  };
  await p.evaluate(()=>{
    Object.assign(__sb,{holdDetect:true});
    const host=__remoteHost;
    window.__remoteHost=(name,args)=>name==='host.sandbox_fetch_needed' ? {needed:true,image:'align52/way-out'} : name==='host.sandbox_fetch' ? new Promise(done=>{window.fetched=()=>done({});}) :
      name==='host.sandbox_fetch_progress' ? {progress:{done:12}} : host(name,args);
  });
  await prompt(p).fill(draft);
  const pressed=await boxed(p).boundingBox(), before=(await steady(p)).slice(0,2);
  await p.mouse.click(...await middle(boxed(p)));
  await p.locator('.rt-stage-detail',{hasText:'12 parts'}).waitFor();
  const line=await p.locator('.sandbox-deck .draft-answer').boundingBox();
  assert.ok(Math.abs(line.y-pressed.y)<=.5,'the line stays where the key was pressed '+line.y+' '+pressed.y);
  assert.deepEqual((await steady(p)).slice(0,2),before,'the composer stays where it is');
  for (const width of [1132,700,320]) { await p.setViewportSize({width,height:636}); await whole('download at '+width); await shot(p,'way-download-'+width); }
  assert.deepEqual(await p.locator('.sandbox-deck button').allInnerTexts().then(all=>all.map(t=>t.replace(/\s+/g,' '))),['Cancel sign-in esc']);
  await p.evaluate(()=>fetched());
  await p.waitForFunction(()=>__sb.held.length);
  await p.evaluate(()=>{__sb.holdDetect=false;__sb.release();});
  await p.waitForFunction(()=>__sb.terminals.length===1);
  await p.evaluate(()=>__sb.page({kind:'asks',why:'sandbox',ask:'a',host:'claude.ai',signin:'Claude Code'}));
  await phase(p,'asks');
  for (const width of [320,1132]) { await p.setViewportSize({width,height:636}); await whole('asks at '+width); await shot(p,'way-asks-'+width); }
  await press(p,'Escape');
  await boxed(p).waitFor();
  assert.equal(await prompt(p).inputValue(),draft);
  await focused(prompt(p));
  pass('a sandbox on its way: the line where the key was, its steps below, nothing cut at three widths, Escape back to the draft');
}
// ——— The deck under the composer: the second outcome, in every state it can be in ———
const seen = p => p.locator('.sandbox-deck .sb-image-chip').evaluate(el=>getComputedStyle(el).opacity);
const steady = p => p.evaluate(()=>['.composer','.composer-foot','.start-slot button','.draft-tuning','.effort-rider'].map(s=>{const r=document.querySelector(s)?.getBoundingClientRect();return r&&[r.x,r.y,r.width,r.height];}));
const made = p => p.evaluate(()=>[starts.length,__placesFixture.sandboxes.length,__fake.sent ?? null]);
/** What stands on the deck: its parts' boxes, how much of each is in sight, and the raster at its bottom. */
const storey = p => p.evaluate(()=>{
  const deck=document.querySelector('.pane.focus .sandbox-deck'), parts=[...deck.querySelectorAll('.sandbox-about > *'),deck.querySelector('.sandbox-start')];
  return {boxes:[deck,...parts].map(e=>{const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height];}),
    about:[...new Set(parts.slice(0,-1).map(e=>getComputedStyle(e).opacity))].join(),sand:getComputedStyle(deck.querySelector('.sandbox-sand')).opacity};
});
const nextFrame = p => p.evaluate(()=>new Promise(r=>requestAnimationFrame(r)));
/** No sandbox can start: the key stands where it always stands, dim, and alone. The fact in its way, and the key that
 *  helps, are there in the next frame for a hand or the keyboard, in room that was theirs all along. Its shortcut starts
 *  nothing, least of all in the folder itself: it says why. */
async function off(p,reason,remedy) {
  await p.waitForFunction(reason=>document.querySelector('.pane.focus .sandbox-why')?.textContent===reason,reason);
  const dim=async()=>{
    assert.equal(await boxed(p).getAttribute('aria-disabled'),'true');
    assert.equal(await boxed(p).locator('span').innerText(),'Start in new sandbox',reason);
    // A reader has the reason at all times, whatever is in sight.
    assert.equal(await boxed(p).getAttribute('aria-describedby'),await p.locator('.pane.focus .sandbox-why').getAttribute('id'));
  };
  await prompt(p).focus();
  await p.mouse.move(0,0);
  await nextFrame(p);
  const composer=await steady(p), rest=await storey(p);
  await dim();
  assert.deepEqual([rest.about,rest.sand],['0','0'],'at rest the dim key alone: '+reason);
  const still=async(about,how)=>{
    const now=await storey(p);
    assert.equal(now.about,about,how+': '+reason);
    assert.deepEqual([now.boxes,await steady(p)],[rest.boxes,composer],'nothing moves, '+how+': '+reason);
  };
  // A hand on the key, on the bare deck, and gone again.
  await p.mouse.move(...await middle(boxed(p))); await nextFrame(p); await still('1','pointer on the key');
  assert.ok(await p.locator('.pane.focus .sandbox-why').evaluate(el=>el.scrollWidth<=el.clientWidth),'the whole reason is in sight');
  assert.equal(await boxed(p).getAttribute('title'),null);
  await p.mouse.move(0,0); await nextFrame(p); await still('0','pointer gone');
  const [x,y,width,height]=rest.boxes[0];
  await p.mouse.move(x+width*.55,y+height-4); await nextFrame(p); await still('1','pointer on the bare deck');
  // A press on the dim key starts nothing, and what it says stays when the hand leaves.
  await p.mouse.click(...await middle(boxed(p))); await p.mouse.move(0,0); await nextFrame(p); await still('1','after a press');
  await focused(prompt(p));
  await press(p,'Escape'); await nextFrame(p); await still('0','after Escape');
  await focused(prompt(p));
  // The keyboard, on its way through the composer.
  await p.locator('.pane.focus .start-slot button').focus(); await press(p,'Tab'); await nextFrame(p); await still('1','keyboard');
  await focused(remedy ? key(p,remedy) : boxed(p));
  if (remedy) { await press(p,'Tab'); await focused(boxed(p)); }
  await press(p,'Enter'); await nextFrame(p); await still('1','Enter on the dim key');
  await prompt(p).focus(); await nextFrame(p); await still('0','keyboard gone');
  // The shortcut.
  await press(p,inBox); await nextFrame(p); await still('1','shortcut');
  await focused(remedy ? key(p,remedy) : prompt(p));
  assert.equal(await p.locator('.pane.focus .sandbox-deck [role=status]').textContent(),reason,'a reader hears it');
  await p.waitForTimeout(80);
  assert.deepEqual(await made(p),[0,0,null],reason);
  assert.equal(await p.locator('.session-error').count(),0);
  if (remedy) await press(p,'Escape'); else { await p.keyboard.type('x'); await press(p,'Backspace'); }
  await nextFrame(p); await still('0','the person goes on');
  await focused(prompt(p));
  assert.equal(await prompt(p).count(),1);
  await dim();
}
async function deck(p) {
  const before=await steady(p);
  // Its key ends where Start ends, stands under it and is as easy to hit.
  const [start,box]=await p.evaluate(()=>['.start-slot button','.sandbox-start'].map(s=>{const r=document.querySelector(s).getBoundingClientRect();return {x:r.x,y:r.y,right:r.right,width:r.width,height:r.height};}));
  assert.ok(Math.abs(start.right-box.right)<=.5,'one right edge '+start.right+' '+box.right);
  assert.ok(box.y>=start.y+start.height && box.y<start.y+start.height+24,'directly below Start');
  // At rest one key; under the pointer, in the next frame, what the sandbox is made from.
  assert.equal(await seen(p),'0');
  await p.mouse.move(...await middle(boxed(p)));
  assert.equal(await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(getComputedStyle(document.querySelector('.sb-image-chip')).opacity)))),'1');
  assert.equal(await boxed(p).getAttribute('title'),null);
  const targets=await p.locator('.sandbox-deck button').evaluateAll(all=>all.map(el=>{const r=el.getBoundingClientRect(),hit=(x,y)=>el.contains(document.elementFromPoint(x,y));
    return [r.width,r.height,hit(r.x+2,r.y+r.height/2)&&hit(r.right-2,r.y+r.height/2)&&hit(r.x+r.width/2,r.y+1)&&hit(r.x+r.width/2,r.bottom-1)];}));
  assert.ok(targets.every(([w,h,whole])=>w>=32&&h>=28&&whole),JSON.stringify(targets));
  await shot(p,'deck');
  // The bare deck belongs to the prompt.
  await p.mouse.click(box.x-60,box.y+14);
  await focused(prompt(p));
  await p.keyboard.type('Try it');
  assert.equal(await boxed(p).getAttribute('aria-label'),'Start in new sandbox and send');
  assert.equal(await prompt(p).inputValue(),'Try it');
  // Its list: Escape closes it alone. Opened by the pointer it gives the caret back to the prompt, by a key to its key.
  await key(p,'Sandbox image').click(); assert.deepEqual(await open(p),['Sandbox image']); assert.equal(await whole(p),true);
  await press(p,'Escape'); assert.deepEqual(await open(p),[]); await focused(prompt(p));
  await key(p,'Sandbox image').focus(); await press(p,'ArrowDown'); await press(p,'ArrowDown'); await press(p,'Enter');
  await focused(key(p,'Sandbox image'));
  assert.equal(await key(p,'Sandbox image').innerText(),'node:22-bookworm');
  await press(p,'Enter'); await press(p,'Escape'); await focused(key(p,'Sandbox image'));
  assert.equal(await prompt(p).count(),1);
  // From list to list in one press, over head, foot and deck.
  await where(p).click(); await p.mouse.click(...await middle(key(p,'Sandbox image'))); assert.deepEqual(await open(p),['Sandbox image']);
  await p.mouse.click(...await middle(agent(p))); assert.deepEqual(await open(p),['Agent']); await press(p,'Escape');
  assert.deepEqual(await steady(p),before,'nothing of the composer moved');
  await p.mouse.move(0,0);
  // Scratch has nothing to copy.
  await key(p,'Project').click(); await menu(p).getByRole('menuitemradio',{name:'Scratch'}).click();
  await off(p,'No folder in Scratch');
  assert.deepEqual(await steady(p),before);
  await shot(p,'deck-scratch');
  pass('the second outcome under the first, its image under the pointer, one list at a time');
}
async function deckAgents(p) {
  const before=(await steady(p))[0];
  await agent(p).click(); await menu(p).getByRole('menuitemradio',{name:'Pi'}).click();
  await off(p,'Pi does not run in sandboxes');
  assert.ok(await key(p,'Start').isEnabled(),'it starts in the folder as ever');
  await shot(p,'deck-pi');
  await pick(p,'OpenCode');
  await lit(p);
  assert.deepEqual((await steady(p))[0],before);
  pass('an agent no sandbox can hold');
}
async function localNoGit(p) { await off(p,'No Git repository in tapped'); assert.deepEqual(await p.evaluate(()=>__placesFixture.asked),[],'no question where no sandbox can be'); assert.ok(await key(p,'Start').isEnabled()); await shot(p,'deck-no-git'); pass('a folder without Git'); }
async function remoteNoDocker(p) {
  await retarget(p,bench);
  await off(p,'No Docker on devbox');
  assert.equal(await key(p,'Get Docker').count(),0,'nothing to install from here');
  await shot(p,'deck-remote-no-docker');
  assert.ok(await retarget(p,owner));
  await lit(p);
  pass('a machine without Docker, and back to one with it');
}
async function remoteStopped(p) {
  await retarget(p,bench);
  await off(p,'Docker is not running on devbox');
  await shot(p,'deck-remote-stopped');
  await p.evaluate(()=>{__placesFixture.config.dockerStopped=false;dispatchEvent(new Event('focus'));});
  await lit(p);
  pass('Docker stopped on another machine is not Docker missing there');
}
async function noDocker(p) {
  const before=await steady(p);
  await off(p,'Docker is not installed','Get Docker');
  await shot(p,'deck-no-docker');
  await traverse(p,'Tab',['Agent','Model','Effort','Start','Get Docker','Start in new sandbox','Project','Machine and folder','Prompt']);
  // The next window knows it from its first frame: the key is never lit first.
  assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('align52.sandboxRuntime'))),{runtime:null,running:false});
  await p.reload(); await workspaceReady(p);
  await p.evaluate(()=>{const host=__remoteHost;window.__remoteHost=(name,args)=>name==='host.sandbox_runtime' ? new Promise(done=>{window.answer=()=>{window.__remoteHost=host;done(host(name,args));};}) : host(name,args);
    window.lights=[];new MutationObserver(()=>{const k=document.querySelector('.pane.focus .sandbox-start');if(k)lights.push(!k.ariaDisabled);}).observe(document.body,{subtree:true,childList:true,attributes:true});});
  if (!await prompt(p).count()) await press(p,'Meta+n');
  await prompt(p).waitFor(); await p.waitForFunction(()=>window.answer);
  assert.equal(await boxed(p).getAttribute('aria-disabled'),'true');
  await p.evaluate(()=>answer()); await nextFrame(p); await p.waitForTimeout(60);
  assert.ok(await p.evaluate(()=>lights.length && !lights.includes(true)),'dim from its first frame');
  await key(p,'Get Docker').click();
  assert.equal(await p.evaluate(()=>__fake.opened.at(-1).real),'https://docs.docker.com/get-started/get-docker/');
  // Installed in the meantime: coming back to the window is enough.
  await p.evaluate(()=>{__placesFixture.config.runtime='docker';dispatchEvent(new Event('blur'));dispatchEvent(new Event('focus'));});
  await lit(p);
  assert.equal(await p.locator('.sandbox-why').count(),0);
  assert.deepEqual((await steady(p)).slice(0,2),before.slice(0,2));
  pass('no Docker: the way to it, and the key as soon as it is there');
}
async function stopped(p) {
  // Whatever the key says from here on. A runtime that does not answer knows of no sign-in, which is not to say there is none.
  await p.evaluate(()=>{window.said=new Set();const look=()=>said.add(document.querySelector('.pane.focus .sandbox-start > span')?.textContent);look();
    new MutationObserver(look).observe(document.body,{subtree:true,childList:true,characterData:true});});
  await off(p,'Docker is not running');
  assert.deepEqual(await p.evaluate(()=>__placesFixture.asked),['runtime'],'a stopped runtime is not asked for sign-ins');
  assert.equal(await p.locator('.sandbox-about button').count(),0,'no key for what coming back to the window finds out');
  await shot(p,'deck-stopped');
  await p.evaluate(()=>{__placesFixture.config.stopped=false;dispatchEvent(new Event('focus'));});
  await lit(p);
  // It stops while the tab is open: its state again, though the agent's sign-in was known a moment ago.
  await p.evaluate(()=>{__placesFixture.config.stopped=true;dispatchEvent(new Event('focus'));});
  await off(p,'Docker is not running');
  // It stops between the two questions.
  await p.evaluate(()=>{const host=__remoteHost;__placesFixture.config.stopped=false;
    window.__remoteHost=(name,args)=>{if(name==='host.sandbox_signins')__placesFixture.config.stopped=true;return host(name,args);};dispatchEvent(new Event('focus'));});
  await p.waitForFunction(()=>__placesFixture.asked.at(-1)==='signins');
  await off(p,'Docker is not running');
  assert.deepEqual(await p.evaluate(()=>[...said]),['Start in new sandbox']);
  pass('Docker that does not run is said as that, and never as a missing sign-in');
}
async function oldGit(p) {
  // The machine that would hold the sandbox could not review it: said before one is made, with the version found.
  await off(p,'Git 2.39.5 is older than 2.41');
  await shot(p,'deck-old-git');
  await retarget(p,bench);
  await off(p,'Git 2.34.1 on devbox is older than 2.41');
  await retarget(p,owner);
  await off(p,'Git 2.39.5 is older than 2.41');
  await p.evaluate(()=>{delete __placesFixture.config.git;dispatchEvent(new Event('focus'));});
  await lit(p);
  pass('a Git too old to review a sandbox is said before one is made');
}
// Each question to a container runtime is a process: how many there are, and what brings one about.
async function asking(p) {
  const asked=async(want,what)=>{
    await p.waitForTimeout(250);
    assert.deepEqual(await p.evaluate(()=>__placesFixture.asked.splice(0)),want,what);
  };
  await asked(['runtime','signins'],'a New tab on a folder here');
  await pick(p,'Codex'); await prompt(p).fill(draft); await take(p,'Low'); await p.mouse.move(...await middle(boxed(p)));
  await key(p,'Sandbox image').click(); await press(p,'Escape');
  await asked([],'an agent, the words, a level and the image');
  await p.waitForTimeout(3000);
  await asked([],'no timer');
  await p.evaluate(()=>dispatchEvent(new Event('focus')));
  await asked(['runtime','signins'],'the window comes back');
  await retarget(p,bench);
  await asked([ENV_DEVBOX],'a folder on another machine: that machine alone');
  await p.evaluate(()=>dispatchEvent(new Event('focus')));
  await asked([ENV_DEVBOX],'the window comes back there');
  await retarget(p,owner);
  await asked(['runtime','signins'],'back to the folder here');
  await key(p,'Project').click(); await menu(p).getByRole('menuitemradio',{name:'Scratch'}).click();
  await p.waitForFunction(()=>document.querySelector('.sandbox-why')?.textContent==='No folder in Scratch');
  await asked([],'Scratch chosen');
  await p.evaluate(()=>dispatchEvent(new Event('focus')));
  await asked([],'Scratch cannot hold a sandbox');
  pass('two questions a New tab, none on a timer, none where no sandbox can be');
}
async function unsigned(p) {
  // Here the agent is signed in, for sandboxes it is not: each key says what it does.
  const name='Sign in to Claude Code for sandboxes';
  await p.waitForFunction(name=>document.querySelector('.sandbox-start').textContent===name,name);
  assert.equal(await boxed(p).getAttribute('aria-label'),name);
  assert.equal(await key(p,'Start').innerText().then(t=>t.split('\n')[0]),'Start');
  await shot(p,'deck-unsigned');
  await pick(p,'Codex');
  await p.waitForFunction(()=>document.querySelector('.sandbox-start > span').textContent==='Start in new sandbox');
  pass('an agent not signed in for sandboxes');
}
async function existing(p) {
  // A sandbox that runs is a place, named by what is done in it. Start starts there, the deck makes another.
  const before=await steady(p);
  assert.equal(await key(p,'Start').getAttribute('aria-description'),null);
  await where(p).click();
  const row=menu(p).getByRole('menuitemradio',{name:'devbox, Sandbox, try upgrade'});
  await shot(p,'deck-places');
  await row.click();
  assert.match(await where(p).innerText().then(t=>t.replace(/\s+/g,' ')),/^devbox Sandbox try upgrade$/);
  assert.equal(await where(p).locator('.env-docker').count(),1);
  // Plain Start goes into the sandbox that runs, and its key says so; the deck's key makes another.
  assert.equal(await key(p,'Start').getAttribute('aria-description'),'In the running sandbox, try upgrade');
  // The head's place carries the mark; Start keeps its words and its shortcut.
  assert.equal(await p.locator('.draft-head .place-key .env-docker').count(),1);
  assert.equal(await key(p,'Start').locator('.env-mark').count(),0);
  assert.deepEqual(await key(p,'Start').locator('kbd').evaluate(el=>[el.textContent,getComputedStyle(el).color===getComputedStyle(el.parentElement).color,+getComputedStyle(el).opacity>.5]),['⌘↩',true,true],'the shortcut stays legible');
  assert.equal(await boxed(p).innerText().then(t=>t.split('\n')[0]),'Start in new sandbox');
  assert.deepEqual(await steady(p),before,'nothing in the foot moves for it');
  await shot(p,'deck-existing');
  await key(p,'Start').click();
  await p.waitForFunction(()=>starts.length===1 && !document.querySelector('.new-tab'));
  assert.deepEqual(await p.evaluate(()=>[starts[0].target,__placesFixture.sandboxes.length]),[ENV_TEST_RUN,0]);
  await press(p,'Meta+n'); await prompt(p).waitFor();
  assert.ok(await retarget(p,sandbox));
  await press(p,inBox);
  await p.waitForFunction(()=>starts.length===2 && !document.querySelector('.new-tab'));
  assert.notEqual(await p.evaluate(()=>starts[1].target),ENV_TEST_RUN);
  assert.deepEqual(await p.evaluate(()=>[__placesFixture.sandboxes.length,__placesFixture.created.start.source]),[1,PROJ_ID]);
  // In the sheet the place says it, right above the key, and the key keeps its shortcut.
  await p.evaluate(ref=>__ws.openSessionSheet(ref),sandbox);
  const sheet=p.locator('#session-sheet'), go=sheet.locator('footer button').last();
  await p.waitForFunction(()=>document.querySelector('#session-sheet footer button:last-child')?.ariaDescription?.startsWith('In the running sandbox'));
  assert.equal(await sheet.getByRole('button',{name:'Machine and folder',exact:true}).locator('.env-docker').count(),1);
  assert.equal(await go.locator('kbd').innerText(),'⌘↩');
  pass('in the sandbox that runs, or in a new one beside it');
}
async function deckRoom(p) {
  // Narrow, short, both, and larger text: both keys whole, nothing cut, the list in whole rows below the head.
  for (const text of ['default','large']) {
    await p.evaluate(text=>{const rev=__fake.nextRev();__fake.push({t:'change',rev,sets:[{c:'prefs',put:[{id:'text_size',value:text,rev}]}]});},text);
    for (const [width,height] of [[1560,720],[820,700],[700,560],[572,636],[320,636],[760,368],[320,368]]) {
      await p.setViewportSize({width,height}); await p.mouse.move(0,0);
      await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const at=width+' x '+height+', '+text;
      await boxed(p).scrollIntoViewIfNeeded();
      const cut=await p.evaluate(()=>{const deck=document.querySelector('.sandbox-deck'),d=deck.getBoundingClientRect();
        return [...deck.querySelectorAll('button')].filter(b=>{const r=b.getBoundingClientRect();return r.left<d.left||r.right>d.right||r.width<32||r.height<28||b.scrollWidth>b.clientWidth+1;}).map(b=>b.textContent);});
      assert.deepEqual(cut,[],at);
      assert.ok(await p.locator('.new-composer').evaluate(el=>el.scrollWidth<=el.clientWidth),'no sideways scroll, '+at);
      await key(p,'Sandbox image').click();
      const list=await menu(p).boundingBox(), bar=await p.locator('.bar').boundingBox();
      assert.ok(list.y>=bar.y+bar.height && list.y+list.height<=height && list.x>=0 && list.x+list.width<=width,'the list in the window under the head, '+at+' '+JSON.stringify(list));
      const rows=await menu(p).evaluate(el=>{const all=[...el.querySelectorAll('button')], reach=el.querySelector('.sb-image-reach').offsetHeight;return [(el.clientHeight-reach)%all[0].offsetHeight,el.scrollTop%all[0].offsetHeight,(el.clientHeight-reach)/all[0].offsetHeight];});
      assert.deepEqual(rows.slice(0,2),[0,0],'whole rows, '+at); assert.ok(rows[2]>=3,'at least three rows, '+at);
      await press(p,'Escape'); await focused(prompt(p));
      if (text==='large' || height===368 || width===320) await shot(p,'deck-'+width+'-'+height+'-'+text);
    }
  }
  pass('the deck at seven sizes and two text sizes');
}
async function removed(p) {
  const branch=p.locator('.machine-branch[data-machine="'+id(818)+'"]');
  await branch.getByText('Removed from Environments').waitFor();
  assert.match(await branch.innerText(),/lab-dus/);
  assert.match(await branch.innerText(),/SSH/);
  await branch.locator('.machine-name').click();
  await p.locator('.session-message',{hasText:'lab-dus was removed from Environments.'}).waitFor();
  assert.match(await where(p).innerText(),/lab-dus[\s\S]*Removed from Environments/);
  assert.equal(await key(p,'Start').count(),0);
  assert.equal(await branch.locator('.machine-add').count(),0);
  await p.screenshot({path:path.join(out,'removed-sidebar.png'),animations:'disabled'});
  await key(p,'Open Environments').click();
  await p.locator('#set-tab-environments[aria-selected=true]').waitFor();
  assert.equal(await p.evaluate(()=>starts.length),0);
  pass('removed SSH machine in sidebar and draft goes to Environments');
}
async function failedAgent(p, none=false) {
  await p.setViewportSize({width:760,height:636});
  await retarget(p,bench);
  const why='For Antigravity on devbox, agy --version exited with status 2 (permission denied).';
  if (none) {
    assert.match(await agent(p).innerText(),/^Antigravity\s*Exit status 2$/);
    assert.equal(await agent(p).getAttribute('title'),why);
    assert.ok(await agent(p).isDisabled());
    assert.ok(await agent(p).evaluate(el=>el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth));
    assert.equal(await key(p,'Start').count(),0);
    await press(p,'Meta+Enter');
    assert.equal(await p.evaluate(()=>starts.length),0);
    assert.equal(await key(p,'Model').count()+await effort(p).count(),0);
    await shot(p,'none-ready');
    return pass('no Start when the only installed agent failed');
  }
  await agent(p).press('ArrowDown');
  const agy=menu(p).getByRole('menuitemradio',{name:'Antigravity, Exit status 2'});
  await agy.waitFor();
  assert.ok(await agy.isDisabled());
  assert.equal(await agy.getAttribute('title'),why);
  assert.equal(await agy.getAttribute('aria-checked'),'false');
  assert.ok(await agy.evaluate(el=>el.scrollHeight<=el.clientHeight && el.scrollWidth<=el.clientWidth));
  assert.equal(await menu(p).locator('[aria-checked=true]').count(),1);
  await press(p,'End');
  assert.equal(await agy.evaluate(el=>el===document.activeElement),false);
  await shot(p,'failed-agent');
  pass('a failed version check leaves a quiet agent with its own reason');
}

async function missingProgram(p) {
  for (const machine of ['local','remote']) {
    if (machine==='remote') await retarget(p,bench);
    await agent(p).click();
    const pi=menu(p).getByRole('menuitemradio',{name:'Pi, Not installed'});
    await pi.waitFor();
    assert.ok(await pi.isDisabled());
    assert.equal(await pi.getAttribute('title'),null);
    await shot(p,'missing-'+machine);
    await press(p,'Escape');
  }
  await p.keyboard.press('Meta+,');
  await p.locator('.sheet[data-sheet-state=open] .settings').waitFor();
  await p.keyboard.press('Meta+3');
  await p.locator('.env-missing',{hasText:'Pi'}).getByText('Not installed').waitFor();
  await p.locator('[data-env-id="'+ENV_DEVBOX+'"] .env-details').click();
  await p.locator('[data-env-id="'+ENV_DEVBOX+'"] .env-agent',{hasText:'Pi'}).getByText('Not installed').waitFor();
  pass('missing commands on this computer and a remote machine');
}

async function agentFailure(p) {
  await prompt(p).fill(draft);
  await retarget(p,sandbox);
  await p.locator('.draft-tuning[data-only]').waitFor();
  await p.evaluate(()=>{__placesFixture.agentError='The service is busy.';});
  await retarget(p,bench);
  await p.locator('.session-status',{hasText:'The agent list on devbox could not be read. The service is busy.'}).waitFor();
  assert.match(await where(p).innerText(),/Agent list unavailable/);
  assert.ok(await agent(p).isDisabled());
  assert.equal(await key(p,'Start and send').count(),0);
  await press(p,'Meta+Enter');
  assert.equal(await p.evaluate(()=>starts.length),0);
  await shot(p,'inventory-error');
  await p.evaluate(()=>{delete __placesFixture.agentError;});
  await key(p,'Read agents on devbox again').click();
  await key(p,'Start and send').waitFor();
  await p.evaluate(target=>{
    const row=__ws.records.forTarget(target).agents.get('codex');
    Object.assign(row,{rev:row.rev+1,supported:false,command_fails:'For Codex on this computer, codex --version did not answer within 4 seconds.'});
    __ws.redraw();
  },ENV_DEVBOX);
  await agent(p).click();
  await menu(p).getByRole('menuitemradio',{name:'Codex, Timed out'}).waitFor();
  await press(p,'Escape');
  await p.evaluate(target=>{
    const host=window.__remoteHost;
    window.__remoteHost=(name,args)=>{
      if(name==='host.environment_connect') throw {code:'gone',message:'The connection timed out.'};
      return host(name,args);
    };
    __fake.emit({target,generation:1,code:'disconnected'},'environment_lost');
  },ENV_DEVBOX);
  await key(p,'Connect to devbox').click();
  await p.locator('.session-status',{hasText:'devbox could not be reached. The connection timed out.'}).waitFor();
  assert.match(await where(p).innerText(),/Offline/);
  assert.equal(await prompt(p).inputValue(),draft);
  await shot(p,'connection-error');
  pass('agent and connection failures keep their reason, quiet agents and a draft through retry');
}
async function challenge(p) {
  await retarget(p,bench);
  await prompt(p).fill(draft);
  await p.evaluate(target=>{
    __ws.envStore.prompts.set(target,{target,attempt:'a1',prompt:'p1',kind:'password',label:'Password'});
    __ws.redraw();
  },ENV_DEVBOX);
  await p.locator('.new-composer .rt-prompt').waitFor();
  assert.match(await where(p).innerText(),/Sign-in needed/);
  await shot(p,'challenge');
  assert.equal(await key(p,'Start and send').count(),0);
  await retarget(p,owner);
  assert.equal(await prompt(p).inputValue(),draft);
  pass('connection challenge keeps the prompt and a way back');
}
async function main() {
  fs.mkdirSync(out,{recursive:true});
  const server=await serve(path.resolve('ui/dist'));
  const browser=await engine.launch({headless:true});
  try {
    const solo=async p=>{
      assert.equal(await where(p).count(),0);
      await shot(p,'solo',true);
      pass('solo');
    };
    for (const [kind,test] of Object.entries({work,current,pointer,keys,targets,catalogs,stableEffort,layers,lists,box:p=>box(p,'box'),long:p=>box(p,'long'),solo,signin,device,drafts,project,refusal,keyboard,path:pathCase,many,agents,image,empty,scratchPool,split,panePositions,create,noGit,local,onItsWay,deck,deckAgents,localNoGit,noDocker,stopped,oldGit,remoteNoDocker,remoteStopped,asking,unsigned,existing,deckRoom,removed,missingProgram,failedAgent,noneReady:p=>failedAgent(p,true),agentFailure,challenge})) if (!only || only.includes(kind)) await visit(browser,server.url,kind,test);
    if (only) return;
    let saved;
    await visit(browser,server.url,'save',async p=>{
      await retarget(p,bench);
      await prompt(p).fill(draft);
      await p.waitForFunction(()=>__fake.puts.some(x=>x.c==='layouts' && Object.values(x.patch.tree.places ?? {}).some(p=>p.checkout.endsWith('tapped-bench'))));
      saved=await p.evaluate(()=>__fake.puts.filter(x=>x.c==='layouts').at(-1).patch.tree);
      assert.ok(!JSON.stringify(saved).includes(draft.slice(0,20)));
    });
    await visit(browser,server.url,'restart',async p=>{
      assert.equal(await prompt(p).inputValue(),'');
      assert.match(await where(p).innerText(),/tapped-bench/);
      await shot(p,'restart');
      pass('restart keeps the named tab and address without its text');
    },saved);
  } finally { await browser.close(); await server.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});

async function panePositions(p) {
  fs.mkdirSync('output/add-machine',{recursive:true});
  for (let i=0;i<3;i++) await press(p,'Meta+n');
  const layoutWithDrafts=await p.evaluate(()=>__ws.layout(__ws.ui.view));
  for (const layout of ['below','beside','quarters']) {
    await p.evaluate(([layout,base])=>{
      const {ui,L,setLayout}=__ws;
      const project=ui.view;
      const tabs=L.tabs(base);
      const drafts=tabs.filter(L.isEmptyTab);
      const make=id=>{
        const active=drafts.pop();
        return {id,tabs:[active],active};
      };
      const pair=(axis,first,second)=>({axis,first,second,id:crypto.randomUUID(),ratio:50});
      const branch=layout==='quarters' ? pair('x',pair('y',make('q1'),make('q2')),pair('y',make('q3'),make('q4'))) :
        pair(layout==='below'?'y':'x',make('a'),make('b'));
      const first=layout==='quarters'?branch.first.first:branch.first;
      first.tabs.unshift(...tabs.filter(id=>!L.isEmptyTab(id)),...drafts);
      setLayout(project,{...base,tree:branch,selected:layout==='quarters'?'q4':'b'});
    },[layout,layoutWithDrafts]);
    const count=layout==='quarters'?4:2;
    await p.waitForFunction(count=>document.querySelectorAll('.pane .new-composer').length===count,count);
    for (const [width,height] of [[1560,950],[1000,800],[976,892],[760,708],[1300,1230]]) {
      await p.setViewportSize({width,height});
      await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const offsets=await p.locator('.new-composer').evaluateAll(all=>all.map(el=>{
        const pane=el.closest('.pane').getBoundingClientRect();
        const body=el.querySelector('.draft-body').getBoundingClientRect();
        const field=el.querySelector('textarea').getBoundingClientRect();
        const offset=r=>r.left+r.width/2-pane.left-pane.width/2;
        return [pane.width,el.clientHeight,offset(body),offset(field),!!el.querySelector('.wordmark').offsetHeight];
      }));
      assert.equal(offsets.length,count);
      const bounds=await p.locator('.deck').evaluate(deck=>{
        const area=deck.getBoundingClientRect();
        const panes=[...deck.querySelectorAll('.pane')].map(el=>el.getBoundingClientRect());
        return [Math.min(...panes.map(r=>r.left))-area.left,Math.max(...panes.map(r=>r.right))-area.right];
      });
      assert.ok(bounds.every(x=>Math.abs(x)<=1),JSON.stringify(bounds));
      assert.ok(offsets.every(([,height,x,prompt,mark])=>Math.abs(x)<=0.5 && Math.abs(prompt)<=0.5 && mark===(height>=510)),JSON.stringify(offsets));
      if(layout==='below' && width===976) {
        console.log('Lower pane at 976',offsets[1]);
        await p.locator('.new-composer').last().screenshot({animations:'disabled',path:'output/add-machine/short.png'});
      }
      if(width===1560||width===760) await p.locator('.main').screenshot({animations:'disabled',path:'output/add-machine/'+layout+'-'+width+'.png'});
    }
  }
  pass('draft columns centred below, beside and in quarters with and without lettering');
}

// The place list hangs from the window's head and reaches over the composer, whose own lists open below it. One list is
// open at a time, it lies over everything, and Escape closes it alone and gives the keyboard back to where it came from.
const open = p => p.evaluate(()=>[...document.querySelectorAll('[data-picker]:popover-open')].map(el=>el.getAttribute('aria-label')));
const focused = async at => assert.ok(await at.evaluate(el=>el===document.activeElement),'focus on '+at);
const middle = async at => {const r=await at.boundingBox();return [r.x+r.width/2,r.y+r.height/2];};
// Every point of an open list belongs to it.
const whole = p => menu(p).evaluate(el=>{const r=el.getBoundingClientRect();
  for(let x=r.left+6;x<r.right-6;x+=8)for(let y=r.top+6;y<r.bottom-6;y+=8)if(!el.contains(document.elementFromPoint(x,y)))return [x,y];return true;});
async function layers(p) {
  await p.setViewportSize({width:760,height:720});
  const [x,y]=await middle(p.locator('.effort-rider'));
  await where(p).click();
  assert.deepEqual(await open(p),['Switch places']);
  assert.equal(await whole(p),true);
  const over=await menu(p).boundingBox();
  assert.ok(over.x<x&&x<over.x+over.width&&over.y<y&&y<over.y+over.height,'the place list lies over the effort here');
  await p.mouse.move(x,y);
  assert.equal(await p.locator('.effort-water').evaluate(el=>getComputedStyle(el).visibility),'hidden','nothing opens under a list');
  await press(p,'Escape');
  assert.deepEqual(await open(p),[]); await focused(where(p));
  await p.mouse.move(x+1,y);
  // What the pointer meets is complete in the next frame; the browser may still be taking the list away in this one.
  await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await p.locator('.effort-water').evaluate(el=>getComputedStyle(el).visibility),'visible','the pointer is on it again');
  pass('the place list lies over the composer and lets nothing through');
}
async function lists(p) {
  // From one list to another in one press, both ways, for each key of the foot and of the head.
  await prompt(p).fill(draft);
  await p.setViewportSize({width:1560,height:720});
  const foot=[['Agent',agent(p)],['Model',key(p,'Model')],['Effort',p.locator('.effort-rider')]];
  const head=[['Switch places',where(p)],['Project',key(p,'Project')]];
  for (const [low,below] of foot) for (const [high,above] of head) {
    await above.click(); assert.deepEqual(await open(p),[high]);
    await p.mouse.click(...await middle(below)); assert.deepEqual(await open(p),[low],high+' to '+low);
    assert.equal(await whole(p),true);
    await p.mouse.click(...await middle(above)); assert.deepEqual(await open(p),[high],low+' to '+high);
    await press(p,'Escape'); assert.deepEqual(await open(p),[]); await focused(above);
    await p.mouse.click(...await middle(below)); assert.deepEqual(await open(p),[low]);
    await press(p,'Escape'); assert.deepEqual(await open(p),[]); await focused(prompt(p));
  }
  // A press on the rail while the head's list is open closes that and sets the level.
  await where(p).click(); await take(p,'Low'); assert.deepEqual(await open(p),[]);
  // In a pane too short for its lists they stay below the head.
  await p.setViewportSize({width:760,height:360});
  for (const [name,at] of foot) {
    await p.mouse.click(...await middle(at)); assert.deepEqual(await open(p),[name]);
    const list=await menu(p).boundingBox(), bar=await p.locator('.bar').boundingBox();
    assert.ok(list.y>=bar.y+bar.height&&list.y+list.height<=360,name+' stays under the head');
    await press(p,'Escape');
  }
  assert.equal(await prompt(p).inputValue(),draft);
  pass('one list at a time over head and composer, each Escape to where it came from');
}

// Everything the effort's control does, by a real pointer and by keys, while the rest of the foot stands still.
async function stableEffort(p) {
  const agents=['Claude Code','Codex','OpenCode','Antigravity','Pi'];
  const words={minimal:'Minimal',low:'Low',medium:'Medium',high:'High',xhigh:'XHigh',max:'Max'};
  const levels=[['low','medium','high','xhigh','max'],['low','medium','high','xhigh'],['low','high'],['low','medium','high'],['minimal','low','medium','high','xhigh','max']];
  await p.evaluate(([names,levels])=>{
    const agents=__ws.records.agents;
    const base=agents.get('claude');
    ['claude','codex','opencode','agy','pi'].forEach((id,i)=>{
      const label=['Opus 5.5','GPT Sol','OpenCode Model','Gemini Neon','deepseek/deepseek-flash'][i];
      agents.set(id,{...base,id,name:names[i],choices:{...base.choices,models:[{id:'one',label},{id:'two',label:'Next'}],
        default_model:'one',efforts:levels[i],default_effort:'high'}});
    });
    __ws.redraw();
  },[agents,levels]);
  await p.emulateMedia({reducedMotion:'no-preference'});
  const parts=['.composer','.composer textarea','.composer-foot [aria-label=Agent]','.composer-foot [aria-label=Model]','.effort-place','.start-slot button'];
  const places=()=>p.evaluate(parts=>Object.fromEntries(parts.map(s=>{const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();return [s,[x,y,width,height]];})),parts);
  // What a press reaches, asked of the page point by point: 32 px wide and 32 px high at least, and none touches the next.
  const targets=selector=>p.evaluate(selector=>{
    const boxes=[...document.querySelectorAll(selector)].map(el=>{
      const r=el.getBoundingClientRect(), mine=(x,y)=>{const e=document.elementFromPoint(x,y);return e===el||el.contains(e);};
      const inside=[];for(let x=r.left+1;x<r.right-1;x+=2)inside.push(mine(x,r.top+r.height/2));for(let y=r.top+1;y<r.bottom-1;y+=2)inside.push(mine(r.left+r.width/2,y));
      let top=r.top, bottom=r.bottom;
      while(top>r.top-20&&mine(r.left+r.width/2,top-1))top--; while(bottom<r.bottom+20&&mine(r.left+r.width/2,bottom+1))bottom++;
      return {name:el.textContent,left:r.left,right:r.right,top,bottom,width:r.width,height:bottom-top,whole:inside.every(Boolean)};
    });
    for(const b of boxes) window.smallest=[Math.min(window.smallest?.[0]??1e3,b.width),Math.min(window.smallest?.[1]??1e3,b.height)];
    return boxes.flatMap((b,i)=>[!b.whole && b.name+' is covered',b.width<31.99 && b.name+' '+b.width+' wide',b.height<31.99 && b.name+' '+b.height+' high',
      ...boxes.slice(i+1).filter(o=>b.left<o.right+1&&o.left<b.right+1&&b.top<o.bottom+1&&o.top<b.bottom+1).map(o=>b.name+' touches '+o.name)]).filter(Boolean);
  },selector);
  const rider=async()=>p.locator('.effort-rider').boundingBox();
  const sees=()=>p.evaluate(()=>{const at=s=>getComputedStyle(document.querySelector(s)).visibility==='visible';
    const step=getComputedStyle(document.querySelector('.effort-cell:not([hidden])'),'::after').visibility==='visible';
    return at('.effort-water')&&!step ? 'rail' : !at('.effort-water')&&step ? 'steps' : 'both';});
  const lists=()=>p.locator('.effort-levels:popover-open').count();
  // The page itself looks one frame after the pointer's event: what a hover or a press shows is there at once.
  await p.evaluate(()=>{
    window.late=[];
    const next=(kind,ok)=>requestAnimationFrame(()=>setTimeout(()=>{if(!ok())late.push(kind);}));
    addEventListener('pointerover',e=>{if(e.target.closest?.('.effort-slide:not([data-open])'))next('rail',()=>!document.querySelector('.effort-slide:hover:not([data-open])')||getComputedStyle(document.querySelector('.effort-water')).visibility==='visible');});
    addEventListener('pointerup',()=>{if(window.expectList)next('list',()=>!!document.querySelector('.effort-levels:popover-open'));});
  });
  for(const width of [1560,1000,760,420,320]) {
    await p.setViewportSize({width,height:720});
    let fixed;
    for(const [i,name] of agents.entries()) {
      const has=levels[i].map(l=>words[l]), first=has[0], last=has.at(-1), here=name+' at '+width;
      await pick(p,name);
      const before=await places();
      // The effort's place and Start stand where they stood for the agent before.
      const now=['.composer',parts[4],'.start-slot button'].map(s=>before[s]);
      assert.deepEqual(now,fixed ??= now,here);
      await p.evaluate(parts=>{
        const at=s=>{const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();return [x,y,width,height].join();};
        window.frames_=[];
        const sample=()=>{ frames_.push(parts.map(at).join(' ')); window.sampling=requestAnimationFrame(sample); };
        sample();
      },parts);

      // At rest: the name on its key among the steps, one cell for every other level.
      await p.mouse.move(0,0); await prompt(p).focus();
      assert.equal(await sees(),'steps',here);
      assert.equal(await level(p),'High');
      assert.equal(await p.locator('.effort-cell:not([hidden])').count(),has.length-1);
      // Under the pointer the rail is there and the key has not moved. Away from it the steps are back.
      const rest=await rider(), middle=r=>[r.x+r.width/2,r.y+r.height/2];
      await p.mouse.move(...middle(rest));
      assert.equal(await sees(),'rail',here);
      assert.deepEqual(await rider(),rest,'the key stays under the pointer, '+here);
      await p.mouse.move(0,0);
      assert.equal(await sees(),'steps','leaving brings the rest back, '+here);

      // A press on the key that trembles by 3 px is no drag: the list, the current level checked, every row a target.
      await p.mouse.move(...middle(rest)); await p.mouse.down(); await p.mouse.move(middle(rest)[0]+3,middle(rest)[1]+3);
      await p.evaluate(()=>{window.expectList=true;}); await p.mouse.up(); await p.evaluate(()=>{window.expectList=false;});
      assert.equal(await lists(),1,'a press on the key opens the list, '+here);
      assert.equal(await sees(),'steps','with its list open it is a key, '+here);
      assert.notEqual(await p.locator('.effort-rider').evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)','and looks pressed');
      assert.deepEqual(await rider(),rest);
      assert.deepEqual(await menu(p).getByRole('menuitemradio').allInnerTexts(),has);
      assert.equal(await menu(p).locator('[aria-checked=true]').innerText(),'High');
      assert.deepEqual(await targets('.effort-levels > button'),[],'rows, '+here);
      await wholeList(p,'.effort-rider');
      // Again on the key: closed. Escape: closed. Both leave the caret in the prompt.
      await p.mouse.down(); await p.mouse.up();
      assert.equal(await lists(),0,'a second press closes it');
      await p.mouse.down(); await p.mouse.up(); assert.equal(await lists(),1);
      await press(p,'Escape'); assert.equal(await lists(),0);
      assert.ok(await prompt(p).evaluate(el=>el===document.activeElement),'the caret is in the prompt');
      await p.mouse.down(); await p.mouse.up();
      await menu(p).getByRole('menuitemradio',{name:last,exact:true}).click();
      assert.equal(await level(p),last); assert.equal(await lists(),0);
      await p.mouse.move(0,0); await settled(p);
      assert.equal(await sees(),'steps');

      // Beside the key the landing place reaches over it. One name is read there: every pixel of the key's own is covered.
      for (const side of has.length>3 ? ['lower','higher'] : []) {
        await take(p,has[1]); await settled(p);
        const cell=p.locator('.effort-cell[data-beside][data-side='+side+']');
        await p.mouse.move(...await middle(await cell.boundingBox())); await p.waitForTimeout(40);
        const words=await p.locator('.effort-rider > span').boundingBox(), arrow=await p.locator('.effort-rider > .i').boundingBox(), clip={x:words.x,y:words.y,width:arrow.x+arrow.width-words.x,height:words.height};
        const seen=await p.screenshot({clip}); await p.locator('.effort-rider').evaluate(el=>{for(const c of el.children)c.style.opacity=0;});
        assert.ok(seen.equals(await p.screenshot({clip})),'one name beside the key, '+side+', '+here);
        await p.locator('.effort-rider').evaluate(el=>{for(const c of el.children)c.style.opacity='';});
      }
      // A press on the rail sends the key there. The second press of a double click lands on the key and opens nothing.
      for (const word of [first,...has.toReversed()]) { await take(p,word); await settled(p); assert.deepEqual(await targets('.effort-cell:not([hidden]),.effort-rider'),[],word+', '+here); }
      await p.mouse.move(0,0);
      await p.locator('.effort-cell:not([hidden])').last().dblclick(); await settled(p);
      assert.deepEqual([await level(p),await lists()],[last,0],'a double click places, '+here);
      // With the list open a press beside the key closes it and changes nothing.
      await p.mouse.dblclick(...middle(await rider())); assert.equal(await lists(),1,'a double click on the key opens the list and leaves it, '+here);
      const aside=await p.locator('.effort-cell:not([hidden])').first().boundingBox();
      if (await p.evaluate(([x,y])=>!!document.elementFromPoint(x,y).closest('.effort-cell'),[aside.x+aside.width/2,aside.y+14])) {
        await p.mouse.click(aside.x+aside.width/2,aside.y+14);
        assert.deepEqual([await level(p),await lists()],[last,0],'only closed, '+here);
      } else await press(p,'Escape');

      // A hand on the key takes it through every level, wherever the pointer goes, and never ends in a list.
      const from=middle(await rider()), step=(aside.x+aside.width+2-aside.x), way=[];
      await p.mouse.move(...from); await p.mouse.down();
      for (let n=0;n<=step*(has.length-1);n+=4) { await p.mouse.move(from[0]-n,from[1]+Math.min(60,n)); const at=await level(p); if (way.at(-1)!==at) way.push(at); }
      assert.deepEqual(way,has.toReversed(),'a detent at every level, '+here);
      assert.equal(await sees(),'rail','held, it stays the rail outside itself');
      assert.equal(await effort(p).getAttribute('data-held'),'');
      await p.mouse.up();
      assert.deepEqual([await level(p),await lists()],[first,0],'a drag carries the key and opens nothing, '+here);
      await settled(p); assert.equal(await sees(),'steps');
      // From the rail the press becomes a drag as well, and Escape takes it back.
      await take(p,first); const end=await p.locator('.effort-cell:not([hidden])').last().boundingBox();
      await p.mouse.move(end.x+end.width/2,end.y+14); await p.mouse.down(); assert.equal(await level(p),last);
      await p.mouse.move(end.x+end.width/2-step,end.y+14,{steps:4}); assert.equal(await level(p),has.at(-2));
      await press(p,'Escape'); assert.equal(await level(p),first,'Escape puts the key back, '+here);
      await p.mouse.move(end.x+end.width/2,end.y+14); assert.equal(await level(p),first); await p.mouse.up();
      assert.equal(await prompt(p).count(),1,'and closes nothing else');
      assert.equal(await lists(),0);

      // Keys.
      await p.mouse.move(0,0); await settled(p);
      await prompt(p).focus(); await press(p,'Tab'); await press(p,'Tab'); await press(p,'Tab');
      assert.ok(await effort(p).evaluate(el=>el===document.activeElement));
      assert.equal(await sees(),'rail','with the keyboard on it, too');
      await press(p,'End'); assert.equal(await level(p),last);
      await press(p,'ArrowLeft'); assert.equal(await level(p),has.at(-2));
      await press(p,'Home'); assert.equal(await level(p),first);
      await press(p,'ArrowRight'); assert.equal(await level(p),has[1]);
      assert.deepEqual(await effort(p).evaluate(el=>[el.ariaLabel,el.ariaValueText,el.ariaValueNow,el.ariaValueMin,el.ariaValueMax,el.getAttribute('aria-haspopup')]),['Effort',has[1],'2','1',String(has.length),'menu']);
      for (const open of ['Enter','Space']) {
        await press(p,open); assert.equal(await lists(),1,open);
        assert.equal(await menu(p).locator(':focus').innerText(),has[1]);
        await press(p,'Escape'); assert.equal(await lists(),0);
        assert.ok(await effort(p).evaluate(el=>el===document.activeElement),'Escape gives the keys back to the control');
      }
      await press(p,'Enter'); await press(p,'End'); await press(p,'Enter');
      assert.equal(await level(p),last);
      assert.ok(await effort(p).evaluate(el=>el===document.activeElement));
      const frames=await p.evaluate(async()=>{ await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))); cancelAnimationFrame(sampling); return [frames_.length,new Set(frames_).size]; });
      assert.ok(frames[0]>2);
      assert.equal(frames[1],1,'nothing moved on any frame, '+here);
      assert.ok(await p.locator('.composer-foot').evaluate(el=>el.scrollWidth<=el.clientWidth));
      // Choosing another model moves nothing but the model's own right edge.
      await key(p,'Model').click(); await menu(p).getByRole('menuitemradio',{name:'Next'}).click();
      const after=await places();
      for (const s of parts) if (!s.includes('Model')) assert.deepEqual(after[s],before[s],s);
      await key(p,'Model').click(); await menu(p).getByRole('menuitemradio').first().click();
      if (has.includes('High')) await take(p,'High');
    }
    // An agent without levels leaves the place empty, and Start and the composer where they are.
    await p.evaluate(()=>{const row=__ws.records.agents.get('pi');row.choices={...row.choices,efforts:[]};__ws.redraw();});
    await effort(p).waitFor({state:'detached'});
    const bare=await p.evaluate(all=>all.map(s=>{const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();return [x,y,width,height];}),['.composer','.start-slot button']);
    assert.deepEqual(bare,[fixed[0],fixed[2]],'no levels at '+width);
    await p.evaluate(levels=>{const row=__ws.records.agents.get('pi');row.choices={...row.choices,efforts:levels};__ws.redraw();},levels[4]);
    await effort(p).waitFor();
    await p.mouse.move(0,0);
    if ([1560,420,320].includes(width)) await shot(p,'effort-'+width);
  }
  // An agent that names no level of its own: Default stands first until a level is chosen, and a drag from the rail goes on
  // from the level the press took. A double click there chooses nothing more.
  await p.setViewportSize({width:1560,height:720});
  await p.evaluate(()=>{const row=__ws.records.agents.get('pi');row.choices={...row.choices,default_effort:null};row.id='own';__ws.records.agents.set('own',{...row,name:'Own'});__ws.records.agents.delete('pi');__ws.redraw();});
  await pick(p,'Own');
  assert.equal(await level(p),'Default');
  assert.equal(await p.locator('.effort-cell:not([hidden])').count(),6);
  await p.mouse.click(...await middle(p.locator('.effort-rider')));
  assert.equal(await menu(p).locator('[aria-checked=true]').count(),0);
  await press(p,'Escape');
  const low=await middle(p.locator('.effort-cell:not([hidden])').first());
  await p.mouse.move(...low); await p.mouse.down(); assert.equal(await level(p),'Minimal');
  await p.mouse.move(low[0]+6,low[1]); assert.equal(await level(p),'Minimal','the drag goes on from there');
  await p.mouse.up();
  assert.deepEqual(await p.evaluate(()=>late),[],'the rail and the list are there one frame after the pointer');
  pass('effort at rest, under the pointer, by list, rail, hand and keys, smallest target '+(await p.evaluate(()=>smallest)).map(n=>+n.toFixed(1)).join(' by ')+' px, nothing in the foot moved on any frame, five agents with two to six levels at five widths');
}
