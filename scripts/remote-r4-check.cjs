// Two independent page-role fixtures, including a held replacement snapshot and late bytes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const engine = process.argv.includes('--chromium') ? chromium : webkit;
const { assertRevealed } = require('./certain.cjs');
const { serve, open, emptyBoard } = require('./motion-pages.cjs');
const { baseRecords, PROJ_ID, TERM_LOCAL, SESS_LOCAL, ENV_DEVBOX, ENV_UBUNTU, LOCAL_TARGET } = require('./remote-r3-check.cjs');
const shots = path.resolve(process.env.A52RT_SHOTS || 'docs/build/remote-r4-pictures');
const question = '019a8b6c-7d10-7000-8000-000000000401';

function fixture(config) {
  let stream = 0;
  const links = new Map(), channels = new Map(), enc = new TextEncoder(), dec = new TextDecoder();
  const environments = JSON.parse(sessionStorage.getItem('fixture-environments') || 'null') || config.environments;
  let finish;
  const empty = { v: 1, projects: [] };
  const membership = () => JSON.parse(localStorage.getItem('fixture-members') || JSON.stringify(empty));
  window.__remoteHost = (name, args) => {
    if (name === 'host.environments_list') return { environments };
    if (name === 'host.environment_project_boards') return membership();
    if (name === 'host.environment_board_pending') return [];
    if (name === 'host.environment_projects') return membership();
    if (name === 'host.environment_commands') return {commands:{}};
    if (name === 'host.environment_sessions') {
      const records = config.targets[args.target];
      const running = new Set((records?.terminals ?? []).filter(t=>t.state==='running').map(t=>t.id));
      return {sessions:(records?.sessions ?? []).filter(s=>running.has(s.terminal_id))
        .map(s=>({id:s.id,terminal:s.terminal_id,name:s.name,agent:s.agent,state:s.state}))};
    }
    if (name === 'host.environments_discover') return {discovered:[]};
    if (name === 'host.environment_connect') {
      if (args.background) return {attempt:crypto.randomUUID()};
      sessionStorage.setItem('fixture-primary',args.target);
      setTimeout(() => location.reload());
      return { attempt:crypto.randomUUID() };
    }
    return {};
  };
  window.__targetFixture = {
    open(target,generation,send) {
      function push(c) {
        const bytes = enc.encode(JSON.stringify(c)), frame = new Uint8Array(5 + bytes.length);
        new DataView(frame.buffer).setUint32(0,bytes.length+1,true);
        frame.set(bytes,5);
        send(frame);
      }
      links.set(target+'/'+generation,push);
      channels.set(target+'/'+generation,send);
      window.__placesFixture?.attach(target,push);
      push({t:'welcome',v:config.version,as:'device',core:'fixture',build:'test',calls:config.calls ?? ['sub','agents.detect','settings.project']});
    },
    send(target,generation,bytes) {
      const push = links.get(target+'/'+generation);
      if (!push) return false;
      const r = config.targets[target];
      for (let at=0; at<bytes.length;) {
        const len = new DataView(bytes.buffer,bytes.byteOffset+at,4).getUint32(0,true);
        // What is typed into a terminal there.
        if (bytes[at+4] === 1) {
          window.__placesFixture?.typed.push([target,dec.decode(bytes.subarray(at+9,at+4+len))]);
          at += 4+len;
          continue;
        }
        const c = JSON.parse(dec.decode(bytes.subarray(at+5,at+4+len)));
        at += 4+len;
        const reply = ok => push({t:'reply',id:c.id,ok});
        if (window.__placesFixture && c.name === 'agents.detect' && window.__placesFixture.agentError)
          push({t:'reply',id:c.id,err:{code:'busy',message:window.__placesFixture.agentError}});
        else if (window.__placesFixture && c.name === 'agents.detect') reply({agents:window.__placesFixture.look(target,c.args)});
        else if (window.__placesFixture && c.name === 'agents.update') {
          const refused = window.__placesFixture.update(target,c.args);
          if (refused) push({t:'reply',id:c.id,err:{code:'conflict',message:refused}}); else reply(null);
        }
        else if (window.__placesFixture && c.name === 'settings.folder') {
          Promise.resolve(window.__placesFixture.folder(target, c.args)).then(reply,
            e=>push({t:'reply',id:c.id,err:{code:'invalid',message:String(e)}}));
        } else if (window.__placesFixture && c.name === 'thought.capture') {
          window.__placesFixture.launch(target,c.args);
          reply(c.args.id);
        } else if (c.name?.startsWith('pages.') && window.__projectFixture) {
          window.__projectFixture(c.name,c.args).then(reply, e=>push({t:'reply',id:c.id,err:{code:'failed',message:String(e)}}));
        } else if (window.__placesFixture && c.name === 'put' && c.args.c === 'layouts') {
          (window.__placesFixture.layoutWrites ??= []).push({generation,...c.args});
          reply({rev:101});
        } else if (c.name === 'sub') {
          if (window.__placesFixture?.primary === target && generation > 1) {
            for (const write of __fake.puts.filter(w=>w.c==='layouts')) {
              const row=r.layouts.find(l=>l.id===write.id);
              if (row) Object.assign(row,write.patch,{rev:row.rev+1});
            }
          }
          const sets = c.args.collections.map(k => ({c:k,put:k==='glance'?[r.glance]:r[k]??[]}));
          if (generation === 2 && !window.__placesFixture) {
            push({t:'change',snap:true,rev:1,more:true,sets:sets.filter(s=>s.c==='sessions')});
            finish = () => { push({t:'change',snap:true,rev:1,sets:sets.filter(s=>s.c!=='sessions')});reply({rev:1}); };
          } else { push({t:'change',snap:true,rev:100,sets});reply({rev:100}); }
        } else if (c.name === 'terminal.open') {
          if (c.args.start?.project) window.__placesFixture?.launch(target,c.args);
          if (c.args.from != null && !config.resumeAfterSleep) throw Error('A replacement terminal reused a retired offset.');
          const s = ++stream;
          const from = c.args.from ?? 0;
          reply({s,credit:65536,from});
          const signin = c.args.start && !c.args.start.project && window.__placesFixture?.signin;
          if (signin) {
            signin.push({target, id:c.args.id, finish(signedIn) {
              for (const agent of r.agents) agent.signed_in = signedIn;
              push({t:'mark',s,at:0,exit:0});
            }});
          }
          const text = signin ? window.__placesFixture.signinText : window.__placesFixture || generation === 1 ? (r.screens[c.args.id] ?? '$ ').replaceAll('\n','\r\n') : 'New checkout screen';
          const bytes = enc.encode(text).subarray(from), frame = new Uint8Array(9+bytes.length);
          const view = new DataView(frame.buffer);
          view.setUint32(0,bytes.length+5,true);
          frame[4]=1;
          view.setUint32(5,s,true);
          frame.set(bytes,9);
          channels.get(target+'/'+generation)(frame);
          push({t:'mark',s,at:from+bytes.length,live:true});
        } else if (c.name === 'terminal.resize') reply(null);
        else if (c.name === 'agents.detect') reply({agents:r.agents});
        else if (c.name === 'settings.project') reply({agents_md:true,board_level:'mention'});
      }
      return true;
    },
    lose(target,generation=1) {
      const e = environments.find(e=>e.id===target);
      Object.assign(e,{state:'offline',offline:true,generation});
      sessionStorage.setItem('fixture-environments',JSON.stringify(environments));
      __fake.emit({target,generation,code:'disconnected'},'environment_lost');
    },
    reconnect(target,name='Retries restored') {
      const r = config.targets[target];
      if (config.calls) {
        r.sessions=[]; r.terminals=[]; r.layouts[0].tree.tree={id:'p1',tabs:['project'],active:'project'};
      } else r.sessions[0].name=name;
      __fake.emit({target,generation:2},'environment_back');
    },
    held() { return !!finish; },
    finish() { finish(); finish=undefined; },
    late(target) { links.get(target+'/1')({t:'change',rev:999,sets:[{c:'sessions',del:[config.session]}]}); },
  };
}

function checkout(name,folder,waiting) {
  const r = baseRecords();
  r.projects[0].folder=folder;
  r.sessions[0].name=name;
  r.terminals[0].cwd=folder;
  r.screens[TERM_LOCAL]=folder+' ❯ ';
  if (waiting) r.questions=[{id:question,rev:1,session_id:SESS_LOCAL,thought_id:null,state:'open',
    prompt:name+'?',source:'permission',turn:1}];
  return r;
}

async function check(browser,url,width) {
  const local=checkout('Refactor auth','/work/payments-api',false);
  const dev=checkout('Check retries','/srv/payments-api',true);
  const ubuntu=checkout('Load test','/home/sam/src/payments-api',true);
  const targets={[LOCAL_TARGET]:local,[ENV_DEVBOX]:dev,[ENV_UBUNTU]:ubuntu};
  const environments=[{id:ENV_DEVBOX,name:'devbox',hops:[{kind:'ssh',host:'devbox'}]},
    {id:ENV_UBUNTU,name:'Ubuntu',hops:[{kind:'wsl',distro:'Ubuntu'}]}]
    .map(e=>({...e,state:'online',offline:false,generation:1}));
  dev.remoteRoute={target:ENV_DEVBOX,generation:1}; ubuntu.remoteRoute={target:ENV_UBUNTU,generation:1};
  const version=Number(/export const VERSION = (\d+)/.exec(fs.readFileSync('core/proto/protocol.ts','utf8'))[1]);
  const init='('+fixture.toString()+')('+JSON.stringify({targets,environments,version,session:SESS_LOCAL})+')';
  const page=await open(browser,{url,label:'workspace',records:{...local,fixtureTargets:targets},viewport:{width,height:760},dpr:1,init});
  page.setDefaultTimeout(9000);
  const count=async (selector,n) => page.waitForFunction(([s,n])=>document.querySelectorAll(s).length===n,[selector,n]);
  const settings=async () => { await page.evaluate(()=>__ws.open({kind:'settings',at:'environments'})); };
  const sidebar=async () => {
    if (width===720 && !await page.locator('#sidebar').isVisible()) await page.getByRole('button',{name:'Show sidebar',exact:true}).click();
  };
  const picture=async name => { await page.screenshot({path:path.join(shots,name+'-'+width+'.png'),animations:'disabled',caret:'hide'}); };
  const row=target => page.locator('.srow'+(target?'[data-target="'+target+'"]':':not([data-target])')+' .row');
  // How many open session rows wait (sidebar.tsx .srow .row[data-s="asks"]): the foot no longer counts them.
  const waitsShown=n => page.waitForFunction(n=>document.querySelectorAll('.srow .row[data-s="asks"]:not([data-offline])').length===n,n);
  try {
    await sidebar();
    await count('.srow',3);
    await waitsShown(2);
    await page.evaluate(({target,question})=>__fake.emit({do:'where',front:true,window:'workspace',place:'line',target,question}),{target:ENV_UBUNTU,question});
    await page.locator('.asks-line[aria-label$="Load test?"]').waitFor();
    // In a narrow head the visible question ends at a whole word. The full
    // question must stay on the key and its hint at both widths.
    const words=page.locator('.asks-line .what');
    assert.equal(await words.getAttribute('title'),'Load test?');
    assert.match(await words.textContent(),width===720 ? /^(?:Load test\?|Load…)$/ : /^Load test\?$/);
    assert.ok(await page.locator('.asks-line').evaluate(el =>
      [el, ...el.children].every(child => child.scrollWidth <= child.clientWidth + 1)), 'The question and its count fit');
    if (width===720) {
      await page.keyboard.press('Escape');
      await page.locator('#sidebar').waitFor({state:'hidden'});
    }
    await picture('prompt');
    await sidebar();
    assert.match(await page.locator('.asks-line').innerText(),/\+1/);
    assert.equal(await row(null).locator('.env-tag').count(),0);
    assert.equal(await row(ENV_UBUNTU).locator('.env-tag').innerText(),'Ubuntu');
    assert.equal(await page.locator('.ws[data-workspace="'+PROJ_ID+'"]').count(),3);
    await settings();
    await count('.env-projects',3);
    assert.deepEqual(await page.locator('.env-projects').allTextContents(), Array(3).fill('payments-api'));
    await picture('settings');
    // Machines adds the folders. Its membership event regroups the existing sessions in place.
    await page.evaluate(({targets,owner,project_id})=>{
      const members = Object.entries(targets).map(([target,r]) => ({target,project_id,checkout:r.projects[0].folder}));
      const group = {project:crypto.randomUUID(),owner,owner_project_id:project_id,epoch:1,members};
      localStorage.setItem('fixture-members',JSON.stringify({v:1,projects:[group]}));
      __fake.emit({},'project_environments_changed');
    },{targets,owner:LOCAL_TARGET,project_id:PROJ_ID});
    await page.evaluate(()=>__ws.dismiss());
    await sidebar();
    await count('.ws[data-workspace="'+PROJ_ID+'"]',1);
    await page.evaluate(t=>__targetFixture.lose(t),ENV_DEVBOX);
    await waitsShown(1);
    assert.deepEqual(await page.locator('.machine-line .machine-state').allTextContents(),['Offline']);
    assert.equal(await row(ENV_DEVBOX).isDisabled(),true);
    assert.equal(await row(ENV_UBUNTU).isEnabled(),true);
    assert.equal(await row(null).isEnabled(),true);
    await picture('sidebar-offline');
    await page.evaluate(t=>{__targetFixture.late(t); __targetFixture.reconnect(t);},ENV_DEVBOX);
    await page.waitForFunction(()=>__targetFixture.held());
    await assertRevealed(row(ENV_DEVBOX),/Check retries/);
    await page.evaluate(t=>{__targetFixture.finish();__targetFixture.late(t);},ENV_DEVBOX);
    await waitsShown(2);
    await assertRevealed(row(ENV_DEVBOX),/Retries restored/);
    assert.equal(await row(ENV_DEVBOX).isEnabled(),true);
    await page.evaluate(t=>__targetFixture.lose(t,2),ENV_DEVBOX);
    await waitsShown(1);
    await row(ENV_UBUNTU).click();
    await page.waitForFunction(t=>window.__ws?.placeInFocus().target===t && __ws.current()?.id && __ws.text()?.includes('/home/sam/src/payments-api'),ENV_UBUNTU);
    await sidebar();
    await row(ENV_DEVBOX).waitFor();
    await assertRevealed(row(ENV_DEVBOX),/Retries restored/);
    assert.equal(await row(ENV_DEVBOX).isDisabled(),true);
    await page.evaluate(t=>{ __targetFixture.lose(t); __targetFixture.reconnect(t,'Load test restored'); }, ENV_UBUNTU);
    await page.waitForFunction(()=>__targetFixture.held());
    await assertRevealed(row(ENV_UBUNTU),/Load test/);
    assert.equal(await row(ENV_UBUNTU).isDisabled(),true);
    await page.evaluate(()=>__targetFixture.finish());
    await page.waitForFunction(t=>__ws.records.forTarget(t).generation===2 && __ws.records.forTarget(t).sessions.values().next().value?.name==='Load test restored', ENV_UBUNTU);
    await page.waitForFunction(()=>__ws.text()?.includes('New checkout screen'));
    assert.equal(await row(ENV_UBUNTU).isEnabled(),true);
    assert.equal(await row(ENV_DEVBOX).isDisabled(),true);
    assert.equal(page.context().pages().length,1);
    assert.deepEqual(page.errors,[]);
  } finally { await page.context().close(); }
}
async function checkBoard(browser, url, target) {
  const local = checkout('Local', '/work/tapped', false);
  const dev = checkout('Review checkout', '/srv/tapped-test', false);
  const targets = {[LOCAL_TARGET]:local,[ENV_DEVBOX]:dev};
  const primary = targets[target];
  dev.remoteRoute = {target:ENV_DEVBOX,generation:1};
  for (const r of [local, dev]) {
    r.projects[0].name = path.basename(r.projects[0].folder);
    r.layouts[0].tree.tree = {id:'p1',tabs:['project',TERM_LOCAL],active:'project'};
    if (r !== primary) {
      r.sessions = [];
      r.terminals = [];
      r.layouts = [];
    }
  }
  const project = '019a8b6c-7d10-7000-8000-000000000402';
  const members = Object.entries(targets).map(([target,r]) => ({target,project_id:PROJ_ID,checkout:r.projects[0].folder}));
  const map = {v:1, projects:[{project, owner:LOCAL_TARGET, owner_project_id:PROJ_ID, epoch:1, members}]};
  const environments = [{id:ENV_DEVBOX,name:'devbox',hops:[{kind:'ssh',host:'devbox'}],state:'online',offline:false,generation:1}];
  const version = Number(/export const VERSION = (\d+)/.exec(fs.readFileSync('core/proto/protocol.ts','utf8'))[1]);
  const calls = [...emptyBoard.calls, 'pages.content','pages.edit','pages.upload'];
  const init = 'localStorage.setItem("fixture-members",'+JSON.stringify(JSON.stringify(map))+');('+
    fixture.toString()+')('+JSON.stringify({targets,environments,version,calls})+')';
  const card = {name:'decision',title:'Checkout notes',form:'markdown',files:[],maker:{agent:'you'},
    time:1733756400000,version:'1',state:'draft',pieces:[],threads:[],anchors:[],described_files_changed:false};
  const index = {project,epoch:1,version:'one',areas:[],notes:[],pages:[card]};
  const reads = [], writes = [];
  let next = Promise.withResolvers();
  const projectFixture = Object.assign(async (name,args) => {
    if (name === 'settings.project') return {agents_md:true,board_level:'mention'};
    if (name === 'pages.content') return {bytes:[...Buffer.from('# Checkout notes\n\nReview the new checkout.')],
      file:'notes.md',form:'markdown',version:'1',next:null};
    if (name !== 'pages.list') { writes.push(name); return null; }
    assert.equal(args.project_id, PROJ_ID);
    const response = Promise.withResolvers();
    reads.push({args,...response});
    next.resolve();
    next = Promise.withResolvers();
    if (reads.length === 1) response.resolve(index);
    return response.promise;
  }, {calls});
  const page = await open(browser,{url,label:'workspace',records:{...primary,fixtureTargets:targets},
    viewport:{width:1180,height:760},dpr:1,init,projectFixture});
  page.setDefaultTimeout(7500);
  const read = async n => {
    if (reads.length < n) {
      let timer;
      try {
        await Promise.race([next.promise,new Promise((_,no)=>{timer=setTimeout(()=>no(Error('Missing list call '+n)),7500);})]);
      } finally { clearTimeout(timer); }
    }
    assert.equal(reads.length,n);
    return reads[n-1];
  };
  const tile = page.locator('[data-board-key="decision"]');
  const foot = page.locator('.foot-error');
  const reload = page.getByRole('button',{name:'Reload board',exact:true});
  const clean = async () => {
    await tile.getByText('Review the new checkout.').waitFor();
    await page.waitForFunction(()=>!document.querySelector('.pb-line[role="alert"],.foot-error'));
    assert.equal(await tile.count(),1);
  };
  const picture = async name => {
    await tile.getByText('Review the new checkout.').waitFor();
    assert.ok(await foot.evaluateAll(els=>els.every(el=>el.scrollWidth<=el.clientWidth)),name+' sidebar error fits');
    await page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled',caret:'hide'});
  };
  try {
    await clean();
    const held = await read(2);
    assert.equal(held.args.since,'one');
    await page.evaluate(({term, session}) => {
      const rev = __fake.nextRev();
      __fake.push({t:'change',rev,sets:[{c:'sessions',del:[session]},
        {c:'terminals',del:[term]},
        {c:'glance',put:[{...__fake.records.glance,rev,working:0}]},
        {c:'layouts',put:[{...__fake.records.layouts[0],rev,tree:{...__fake.records.layouts[0].tree,
          tree:{id:'p1',tabs:['project'],active:'project'}}}]}]});
    },{term:TERM_LOCAL,session:SESS_LOCAL});
    await page.waitForFunction(()=>!__ws.records.sessions.size && !document.querySelector('.srow') && __ws.current()?.projectTab);
    await clean();
    assert.equal(reads.length,2);
    if (target === ENV_DEVBOX) await picture('runner-last-session');
    held.reject('Board unavailable.');
    await reload.waitFor();
    await foot.waitFor();
    if (target === ENV_DEVBOX) await picture('runner-retry');
    await reload.click();
    const retry = await read(3);
    assert.equal(retry.args.since,undefined);
    assert.equal(await foot.count(),1);
    retry.reject('Read refused.');
    await page.waitForFunction(()=>document.querySelector('.foot-error')?.textContent.includes('Read refused.'));
    await tile.waitFor();
    await reload.click();
    // A malformed answer, an empty board or a different set of tiles can
    // change what the reader shows. None may ever be sent back as edits.
    (await read(4)).resolve({version:'malformed'});
    await page.waitForFunction(()=>!document.querySelector('.foot-error')?.textContent.includes('Read refused.'));
    await reload.click();
    (await read(5)).resolve({...index,version:'empty',pages:[]});
    assert.equal((await read(6)).args.since,'empty');
    await tile.waitFor({state:'detached'});
    reads[5].reject('Try again.');
    await reload.click();
    (await read(7)).resolve({...index,version:'different',pages:[{...card,name:'other'}]});
    assert.equal((await read(8)).args.since,'different');
    await page.locator('[data-board-key="other"]').waitFor();
    reads[7].reject('Try again.');
    await reload.click();
    (await read(9)).resolve(index);
    const parked = await read(10);
    await clean();
    assert.equal(parked.args.since,'one');
    await picture(target === LOCAL_TARGET ? 'owner-reloaded' : 'runner-reloaded');
    if (target === ENV_DEVBOX) {
      // A returning owner rebinds the runner while the SSH generation remains live.
      parked.reject('Board unavailable.');
      await foot.waitFor();
      const ready = t => page.evaluate(({target,project_id})=>
        __fake.emit({target,project_id},'project_board_ready'),{target:t,project_id:PROJ_ID});
      await ready(LOCAL_TARGET);
      await ready(target);
      (await read(11)).resolve(index);
      const live = await read(12);
      await clean();
      await ready(target);
      await page.evaluate(t=>__targetFixture.lose(t),target);
      await page.waitForFunction(()=>['.pb-line[role="status"]','.foot-error'].every(s=>
        document.querySelector(s)?.textContent.includes('devbox is offline.')));
      assert.equal(await reload.count(),0);
      assert.equal(await tile.count(),1);
      await tile.locator('.kit-tile').click();
      await page.getByRole('button',{name:'Copy name',exact:true}).waitFor();
      assert.equal(await page.getByRole('button',{name:/Send to agent|Delete page|Move to idea bin/}).count(),0);
      await picture('runner-offline');
      await page.evaluate(t=>__targetFixture.reconnect(t),target);
      await page.waitForFunction(()=>__targetFixture.held());
      live.resolve({...index,version:'stale',pages:[]});
      assert.equal(await tile.count(),1);
      await page.evaluate(()=>__targetFixture.finish());
      const renewed = await read(13);
      assert.equal(renewed.args.since,undefined);
      renewed.resolve({...index,version:'two'});
      assert.equal((await read(14)).args.since,'two');
      await clean();
      assert.equal(await page.locator('.pb-line[role="status"]').count(),0);
      await picture('runner-reconnected');
      await page.evaluate(target=>__fake.emit({target,generation:2,code:'sleep'},'environment_lost'),target);
      await page.waitForFunction(()=>['.pb-line[role="status"]','.foot-error'].every(s=>
        document.querySelector(s)?.textContent.includes('devbox is reconnecting.')));
      assert.equal(await reload.count(),0);
      assert.equal(await page.locator('.pb-tools').count(),0);
      await picture('runner-reconnecting');
      await page.evaluate(target=>__fake.emit({target,generation:3},'environment_back'),target);
      (await read(15)).resolve({...index,version:'three'});
      assert.equal((await read(16)).args.since,'three');
      await clean();
      assert.equal(await page.locator('.pb-tools').count(),1);
      await page.locator('.tab[data-id="project"]').click();
      const face = tile.locator('.kit-tile');
      await face.focus();
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
      assert.ok(await face.evaluate(el=>document.activeElement===el));
      await page.keyboard.press('Space');
      await page.getByRole('button',{name:'Send to agent',exact:true}).waitFor();
      await picture('runner-tile-focus');
    }
    assert.equal(reads.length,target===LOCAL_TARGET?10:16);
    assert.deepEqual(writes,[]);
    assert.deepEqual(page.errors,[]);
    console.log(target===LOCAL_TARGET?'Owner':'Runner',reads.length,'list calls, zero writes, one tile, no errors.');
  } catch (error) {
    console.error(await page.evaluate(()=>[__ws.current(),__ws.records.sessions.size,document.body.innerText.slice(0,800)]),page.errors);
    throw error;
  } finally { await page.context().close(); }
}

async function main() {
  fs.mkdirSync(shots,{recursive:true});
  const server=await serve(path.resolve('ui/dist'));
  try {
    const browser=await engine.launch({headless:true});
    try {
      for (const target of [LOCAL_TARGET,ENV_DEVBOX]) await checkBoard(browser,server.url,target);
      for (const width of [1180,720]) await check(browser,server.url,width);
    }
    finally { await browser.close(); }
  } finally { await server.close(); }
  console.log('Passed both ' + engine.name() + ' widths.');
}
module.exports = { fixture };
if (require.main === module) main().catch(e=>{ console.error(e);process.exitCode=1; });
