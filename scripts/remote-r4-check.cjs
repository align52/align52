// Two independent page-role fixtures, including a held replacement snapshot and late bytes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium, webkit } = require('playwright');
const engine = process.argv.includes('--chromium') ? chromium : webkit;
const { serve, open } = require('./motion-pages.cjs');
const { baseRecords, PROJ_ID, TERM_LOCAL, SESS_LOCAL, ENV_DEVBOX, ENV_UBUNTU, LOCAL_TARGET } = require('./remote-r3-check.cjs');
const shots = path.resolve(process.env.A52RT_SHOTS || 'docs/build/remote-r4-pictures');
const question = '019a8b6c-7d10-7000-8000-000000000401';

function fixture(config) {
  const links = new Map(), channels = new Map(), enc = new TextEncoder(), dec = new TextDecoder();
  const environments = JSON.parse(sessionStorage.getItem('fixture-environments') || 'null') || config.environments;
  let finish;
  const empty = { v: 1, projects: [], separate: [] };
  const membership = () => JSON.parse(localStorage.getItem('fixture-members') || JSON.stringify(empty));
  window.__remoteHost = (name, args) => {
    if (name === 'host.environments_list') return { environments };
    if (name === 'host.environment_project_boards') return membership();
    if (name === 'host.environment_board_pending') return [];
    if (name === 'host.environment_projects') return membership();
    if (name === 'host.environment_project_decide') {
      const m = membership(), [a,b] = args.members;
      if ([a,b].some(m => Object.keys(m).sort().join() !== 'checkout,project_id,target')) throw Error('Invalid member.');
      if (args.link) {
        const g = m.projects.find(g => g.members.some(x => x.target === a.target && x.project_id === a.project_id));
        if (g) g.members.push(b);
        else m.projects.push({project:crypto.randomUUID(),owner:a.target,owner_project_id:a.project_id,epoch:1,members:[a,b]});
      } else m.separate.push([a,b]);
      localStorage.setItem('fixture-members',JSON.stringify(m));
      return m;
    }
    if (name === 'host.environment_connect') {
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
      push({t:'welcome',v:config.version,as:'device',core:'fixture',build:'test',calls:['sub','project.origin','settings.project']});
    },
    send(target,generation,bytes) {
      const push = links.get(target+'/'+generation);
      if (!push) return false;
      const r = config.targets[target];
      for (let at=0; at<bytes.length;) {
        const len = new DataView(bytes.buffer,bytes.byteOffset+at,4).getUint32(0,true);
        const c = JSON.parse(dec.decode(bytes.subarray(at+5,at+4+len)));
        at += 4+len;
        const reply = ok => push({t:'reply',id:c.id,ok});
        if (c.name === 'sub') {
          const sets = c.args.collections.map(k => ({c:k,put:k==='glance'?[r.glance]:r[k]??[]}));
          if (generation === 2) {
            push({t:'change',snap:true,rev:1,more:true,sets:sets.filter(s=>s.c==='sessions')});
            finish = () => { push({t:'change',snap:true,rev:1,sets:sets.filter(s=>s.c!=='sessions')});reply({rev:1}); };
          } else { push({t:'change',snap:true,rev:100,sets});reply({rev:100}); }
        } else if (c.name === 'terminal.open') {
          if (c.args.from != null) throw Error('A replacement terminal reused a retired offset.');
          reply({s:1,credit:65536,from:0});
          const bytes = enc.encode('New checkout screen'), frame = new Uint8Array(9+bytes.length);
          const view = new DataView(frame.buffer);
          view.setUint32(0,bytes.length+5,true);
          frame[4]=1;
          view.setUint32(5,1,true);
          frame.set(bytes,9);
          channels.get(target+'/'+generation)(frame);
          push({t:'mark',s:1,at:bytes.length,live:true});
        } else if (c.name === 'project.origin') reply(r.origins[c.args.id]);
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
      r.sessions[0].name=name;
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
  r.origins = {[PROJ_ID]:'github.com/acme/payments-api'};
  r.screens[TERM_LOCAL]=folder+' ❯ ';
  if (waiting) r.questions=[{id:question,rev:1,session_id:SESS_LOCAL,thought_id:null,state:'open',
    prompt:name+'?',kind:'confirm',reply_via:'core',source:'permission',turn:1,answer:null}];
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
  const settings=async () => { await page.evaluate(()=>__ws.open({kind:'settings',at:'projects'})); };
  const sidebar=async () => {
    if (width===720 && !await page.locator('#sidebar').isVisible()) await page.getByRole('button',{name:'Show sidebar',exact:true}).click();
  };
  const picture=async name => { await page.screenshot({path:path.join(shots,name+'-'+width+'.png'),animations:'disabled',caret:'hide'}); };
  const row=target => page.locator('.srow'+(target?'[data-target="'+target+'"]':':not([data-target])')+' .row');
  try {
    await sidebar();
    await count('.srow',3);
    await page.waitForFunction(()=>document.querySelectorAll('.foot-agent button[title$=", waiting for you"]').length === 2);
    await page.evaluate(({target,question})=>__fake.emit({do:'where',front:true,window:'workspace',place:'line',target,question}),{target:ENV_UBUNTU,question});
    await page.waitForFunction(()=>document.querySelector('.asks-line')?.textContent.includes('Load test?'));
    assert.match(await page.locator('.asks-line').innerText(),/\+1/);
    assert.equal(await row(null).locator('.env-tag').count(),0);
    assert.equal(await row(ENV_UBUNTU).locator('.env-tag').innerText(),'Ubuntu');
    assert.equal(await page.locator('.ws[data-workspace="'+PROJ_ID+'"]').count(),3);
    await settings();
    await page.getByRole('button',{name:'Add devbox to payments-api'}).click();
    await count('.project-environment-section > .project-member',2);
    await page.getByRole('button',{name:'Keep projects separate'}).waitFor();
    await page.locator('.project-summary[aria-expanded=true]').scrollIntoViewIfNeeded();
    await picture('settings');
    await page.getByRole('button',{name:'Keep projects separate'}).click();
    await count('.project-candidate',0);
    await page.evaluate(()=>__ws.dismiss());
    await settings();
    await page.getByRole('button',{name:'Add environment to project'}).click();
    assert.equal(await page.getByText('Matching repository',{exact:true}).count(),0);
    await page.getByRole('button',{name:'Add Ubuntu to payments-api'}).click();
    await count('.project-environment-section > .project-member',3);
    assert.deepEqual(await page.locator('.project-environment-section > .project-member .member-path').allTextContents(),
      ['/work/payments-api','/srv/payments-api','/home/sam/src/payments-api']);
    assert.equal(await page.getByRole('button',{name:'Board owner',exact:true}).count(),1);
    await page.evaluate(()=>__ws.dismiss());
    await sidebar();
    await count('.ws[data-workspace="'+PROJ_ID+'"]',1);
    await page.evaluate(t=>__targetFixture.lose(t),ENV_DEVBOX);
    await page.waitForFunction(()=>document.querySelectorAll('.foot-agent button[title$=", waiting for you"]').length === 1);
    assert.equal(await row(ENV_DEVBOX).isDisabled(),true);
    assert.equal(await row(ENV_UBUNTU).isEnabled(),true);
    assert.equal(await row(null).isEnabled(),true);
    await picture('sidebar-offline');
    await page.evaluate(t=>{__targetFixture.late(t); __targetFixture.reconnect(t);},ENV_DEVBOX);
    await page.waitForFunction(()=>__targetFixture.held());
    assert.match(await row(ENV_DEVBOX).innerText(),/Check retries/);
    await page.evaluate(t=>{__targetFixture.finish();__targetFixture.late(t);},ENV_DEVBOX);
    await page.waitForFunction(()=>document.querySelectorAll('.foot-agent button[title$=", waiting for you"]').length === 2);
    assert.match(await row(ENV_DEVBOX).innerText(),/Retries restored/);
    assert.equal(await row(ENV_DEVBOX).isEnabled(),true);
    await page.evaluate(t=>__targetFixture.lose(t,2),ENV_DEVBOX);
    await page.waitForFunction(()=>document.querySelectorAll('.foot-agent button[title$=", waiting for you"]').length === 1);
    await row(ENV_UBUNTU).click();
    await page.waitForFunction(t=>window.__ws?.records.activeTarget===t && __ws.current()?.id && __ws.text()?.includes('/home/sam/src/payments-api'),ENV_UBUNTU);
    await sidebar();
    await row(ENV_DEVBOX).waitFor();
    assert.match(await row(ENV_DEVBOX).innerText(),/Retries restored/);
    assert.equal(await row(ENV_DEVBOX).isDisabled(),true);
    await page.evaluate(t=>{ __targetFixture.lose(t); __targetFixture.reconnect(t,'Load test restored'); }, ENV_UBUNTU);
    await page.waitForFunction(()=>__targetFixture.held());
    assert.match(await row(ENV_UBUNTU).innerText(),/Load test/);
    assert.equal(await row(ENV_UBUNTU).isDisabled(),true);
    await page.evaluate(()=>__targetFixture.finish());
    await page.waitForFunction(t=>__ws.records.forTarget(t).generation===2 && __ws.records.sessions.values().next().value?.name==='Load test restored', ENV_UBUNTU);
    await page.waitForFunction(()=>__ws.text()?.includes('New checkout screen'));
    assert.equal(await row(ENV_UBUNTU).isEnabled(),true);
    assert.equal(await row(ENV_DEVBOX).isDisabled(),true);
    assert.equal(page.context().pages().length,1);
    assert.deepEqual(page.errors,[]);
  } finally { await page.context().close(); }
}
async function main() {
  fs.mkdirSync(shots,{recursive:true});
  const server=await serve(path.resolve('ui/dist'));
  try {
    const browser=await engine.launch({headless:true});
    try { for (const width of [1180,720]) await check(browser,server.url,width); }
    finally { await browser.close(); }
  } finally { await server.close(); }
  console.log('Passed both ' + engine.name() + ' widths.');
}
main().catch(e=>{ console.error(e);process.exitCode=1; });
