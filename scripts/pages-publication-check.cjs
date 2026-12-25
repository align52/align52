// The four publishing scenes share a single round trip through two isolated checkouts.
// MACHINES_BRIEF optionally supplies the approved pictures and the original tile's page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const engine = require('./check-browser.cjs');
const {pageService} = require('./page-service.cjs');
const {open:workspace,serve} = require('./motion-pages.cjs');
const {placesFixture, owner, id:uid} = require('./fixtures/places.cjs');
const {temporaryFolder} = require('./test-folder.cjs');
const {MARKS} = require('../ui/src/marks.ts');

const brief = process.env.MACHINES_BRIEF;
const out = path.resolve(__dirname, '../output/shots');
fs.mkdirSync(out,{recursive:true});
const save = (name,bytes) => fs.writeFileSync(path.join(out,engine.name()+'-'+name+'.png'),bytes);
const mark = id => `<svg width="16" height="16" viewBox="-3 -3 30 30" fill="${id==='claude'?'#d97757':'white'}"><path d="${MARKS[id]}"/></svg>`;
const graph = counts => `<svg class="graph" width="144" height="25" viewBox="0 0 144 25">${counts.map((h,i) =>
  `<rect x="${i*6}" y="${25-h}" width="4" height="${h}" rx=".6" opacity="${i<19?.6:1}" fill="currentColor"/>`).join('')}</svg>`;
const sheet = `<style>
body{background:#0b0b0d;color:#f5f5f7;margin:0;font:12px/18px ui-monospace,Menlo;-webkit-font-smoothing:antialiased}
main{padding:16px} section{display:grid;grid-template-columns:1fr 1.4fr 1fr 1fr;text-align:right;align-items:center;height:48px;box-shadow:inset 0 1px #222328}
section:first-child{box-shadow:none;height:36px;color:#aeafb8;font:12px system-ui}
section>*:first-child{text-align:left}section:not(:first-child)>:first-child{display:flex;align-items:center;gap:8px;font:500 13px system-ui}
.graph{justify-self:end;color:#aeafb8}.tokens section{grid-template-columns:repeat(4,1fr)}
@media(max-height:610px) and (min-width:880px){
 main{padding:51px 34px} section,section:first-child{height:106px;font-size:24px}
 section:not(:first-child)>:first-child{font-size:24px;gap:18px}svg{width:24px;height:24px}.graph{width:192px;height:40px}
}
</style>`;
const usage = sheet + `<main>
<section><span>Agent</span><span>Past 24 hours</span><span>Sessions</span><span>Requests</span></section>
<section><span>${mark('claude')}Claude Code</span>${graph([8,12,15,7,11,17,20,8,6,9,16,21,24,17,10,16,8,12,18,23,11,9,19,14])}<span>12</span><span>1,042</span></section>
<section><span>${mark('codex')}Codex</span>${graph([6,8,7,10,7,16,5,11,15,12,17,7,8,11,14,9,13,16,22,18,8,12,16,17])}<span>8</span><span>918</span></section></main>`;
const tokens = sheet + `<main class="tokens">
<section><span>Model</span><span>Input tokens</span><span>Output tokens</span><span>Total</span></section>
<section><span>Sonnet</span><span>286,400</span><span>28,808</span><span>315,208</span></section>
<section><span>GPT-5</span><span>215,040</span><span>33,664</span><span>248,704</span></section></main>`;
const frame = `<style>body{-webkit-font-smoothing:antialiased;margin:28px 50px;font:24px/60px system-ui}header{font:500 25px/88px system-ui}span{float:right;color:#aeafb8}
div{box-shadow:inset 0 1px #383840}div::before{content:'✓';margin-right:24px;color:#aeafb8}pre{margin:0;color:#aeafb8;font:22px/60px Menlo}</style>
<header>Split input<span>4 tests passed</span></header>
<div>Header split across two reads</div><div>Partial body</div><div>Back-to-back frames</div><div>Empty read between chunks</div>
<pre>Read 1     04 00 00 00     01 61
Read 2     62 63</pre>`;
const split = `<style>body{-webkit-font-smoothing:antialiased;margin:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));height:100vh}
section{box-shadow:inset -2px 0 #303035}header{display:flex;align-items:center;gap:1.67vw;padding:0 2.08vw;font:500 2.19vw/6.67vw system-ui;box-shadow:inset 0 -2px #222328}
svg{width:2.5vw;height:2.5vw}pre{margin:1.67vw;color:#aeafb8;font:1.45vw/1.98vw ui-monospace,Menlo}</style>
<section><header>${mark('claude')}Working tree</header><pre>$ git status -sb
## main

$ git diff --stat
  ui/src/workspace/deck.tsx    | 8 +++++---
  1 file changed, 5 insertions(+), 3 deletions(-)</pre></section>
<section><header>${mark('codex')}Test run</header><pre>$ npm test -- layout

  ✓ Keep the active pane
  ✓ Restore a closed split
  ✓ Place a new terminal

3 tests passed</pre></section>`;

// Stitch unscaled device pixels. No restyling of the application or its screenshots.
async function join(page, pictures) {
  const url = await page.evaluate(async urls => {
    const images = await Promise.all(urls.map(async src => {
      const img = new Image(); img.src=src; await img.decode(); return img;
    }));
    const canvas = document.createElement('canvas');
    canvas.width = images.reduce((w,i)=>w+i.width,0);
    canvas.height = Math.max(...images.map(i=>i.height));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle='#0b0b0d'; ctx.fillRect(0,0,canvas.width,canvas.height);
    let x=0;
    for(const i of images) { ctx.drawImage(i,x,(canvas.height-i.height)/2); x+=i.width; }
    return canvas.toDataURL();
  },pictures.map(p=>'data:image/png;base64,'+p.toString('base64')));
  return Buffer.from(url.split(',')[1],'base64');
}

async function crop(win,locator,x,y,width,height) {
  await win.mouse.move(0,0);
  await win.evaluate(async()=>{ await document.fonts.ready; document.activeElement?.blur();
    for(const a of document.getAnimations()) if(Number.isFinite(a.effect?.getTiming().iterations)) a.finish();
  });
  const box=await locator.boundingBox();
  const clip={x:Math.round(box.x+x),y:Math.round(box.y+y),width,height};
  assert.ok(clip.x>=0 && clip.y>=0 && clip.x+width<=win.viewportSize().width,JSON.stringify(clip));
  return win.screenshot({clip,animations:'disabled'});
}
const button = (win,name) => win.getByRole('button',{name,exact:true});
const tile = (win,name) => win.locator('[data-board-key="'+name+'"] > .kit-tile');
const pane = win => win.locator('.page-tab-view:visible .kit-tab-head');
// The general resize guard catches changes of size in both engines. Chromium
// can keep the same body size despite a synchronous path rewrite, so also
// check for the write itself during these two observers' deliveries.
function watchPaths() {
  if (window !== top) return;
  const counts = window.pathFits = {folder:0,repository:0,writes:[]};
  window.__resizeGuardInspect = entries=>{
    const targets=entries.map(e=>e.target).filter(el=>el.matches('.path[data-path],.publication-row code'));
    if (!targets.length) return;
    const changes=new MutationObserver(()=>{});
    for (const el of targets) {
      counts[el.matches('code')?'repository':'folder']++;
      changes.observe(el,{subtree:true,childList:true,characterData:true,attributeFilter:['data-short','tabindex']});
    }
    return ()=>{
      for (const change of changes.takeRecords()) counts.writes.push(change.target.nodeName);
      changes.disconnect();
    };
  };
}
async function widthOf(win,locator,width) {
  const view=win.viewportSize();
  await win.setViewportSize({...view,width:Math.round(view.width+width-(await locator.boundingBox()).width)});
  await win.waitForFunction(([selector,width])=>[...document.querySelectorAll(selector)].some(e=>Math.abs(e.getBoundingClientRect().width-width)<1),[await locator.evaluate(e=>'.'+e.classList[0]),width]);
}
async function openTile(win,card) {
  await card.press('Enter');
  // openPageTab transfers focus on the next frame. Wait for the selected tab
  // to receive it before sending the next keystroke to a page action.
  await win.locator('.tabw.page-tab.on .tab:focus').waitFor();
}
async function board(win) {
  await win.getByRole('tab',{name:'Project',exact:true}).first().click();
  await win.locator('.pb-port').waitFor();
}
async function show(core,project,name,title,html,area=null) {
  const file=name+'.html', bytes=Buffer.from(html);
  for(let offset=0;offset<bytes.length;offset+=49152) {
    await core.rpc('pages.upload',{name:file,offset,bytes:[...bytes.subarray(offset,offset+49152)]});
  }
  await core.rpc('pages.edit',{project_id:project,edit:{kind:'show',files:[file],area,name,title,anchors:[],pieces:[],threads:[]}});
}
async function check() {
  const temp=temporaryFolder(), core=await pageService(temp);
  const server=await serve(path.resolve(__dirname,'../ui/dist'));
  const browser=await engine.launch({headless:true});
  const comparison=await browser.newPage();
  const picture=async (name,bytes)=>{
    save(name,bytes);
    if(brief) save(name+'-2x',await join(comparison,[fs.readFileSync(path.join(brief,'pictures',name+'.png')),bytes]));
  };
  const makeRepo = name=>{
    const folder=path.join(temp,name,'projects','tapped');
    fs.mkdirSync(folder,{recursive:true});
    const options={cwd:folder,timeout:6000,encoding:'utf8',env:{...process.env,HOME:path.join(temp,'home'),GIT_CONFIG_NOSYSTEM:'1'}};
    const git=(...args)=>execFileSync('git',args,options);
    git('init','-q');
    git('config','user.name','Mira');
    git('config','user.email','private@example.test');
    const read=(...args)=>execFileSync(core.exe,['read',...args],options);
    const original=()=>execFileSync(core.exe,['show',path.join(brief,'page.html'),'--in','app','--as','project-machines','--title','Project machines'],
      {...options,env:{...options.env,CODEX_THREAD_ID:'fixture',CLAUDECODE:'0',OPENCODE:'0'}});
    return {folder,git,read,original};
  };
  let win;
  const launch=async(folder,other=false)=>{
    const id = other ? uid(119) : owner.project_id;
    await core.rpc('project.add',{id,folder});
    // The simulated shell has no native byte stream. Use the same paged reads as the CLI.
    const rpc=await core.connect();
    const projectFixture=async (name,args)=>{
      if(name!=='pages.content') return rpc(name,args);
      const {transfer,...request}=args;
      const read=async request=>{
        const part=await rpc(name,request);
        while(part.next!=null) {
          const more=await rpc(name,{...request,offset:part.next,version:part.version});
          part.bytes=part.bytes.concat(more.bytes);
          part.next=more.next;
        }
        return part;
      };
      const part=await read(request);
      if(!transfer) return part;
      const files=[part.bytes];
      for(const file of transfer.companions) files.push((await read({...request,file,version:part.version})).bytes);
      return {...part,bytes:[],fixtureFiles:files};
    };
    projectFixture.calls=rpc.calls;
    const fixture = placesFixture('work', {projectFixture,configure({local,group,main,config}) {
      // Only the two laptop checkouts and their boards are real.
      local.pageSurfaceFixture = true;
      Object.assign(main,{id,folder});
      group.owner_project_id = id;
      Object.assign(group.members[0],{project_id:id,checkout:folder});
      for (const row of [...local.sessions,...local.terminals]) {
        if (row.project_id === owner.project_id) Object.assign(row,{project_id:id,cwd:folder});
      }
      local.layouts[0].id = id;
      local.startup = id;
      local.environments = config.environments;
    }});
    if (!other) fixture.init += '('+watchPaths.toString()+')();';
    win=await workspace(browser,{...fixture,url:server.url,viewport:{width:1440,height:884},dpr:2,query:'?project='+id});
    win.setDefaultTimeout(9000);
    win.on('pageerror',e=>console.error(e.message));
    await win.emulateMedia({reducedMotion:'reduce'});
    await board(win);
    return id;
  };
  const name='app/usage-rows', relative='docs/align52/usage-rows.html';
  const publish='Publish to docs/align52/';
  try {
    const {folder,git,read}=makeRepo('author');
    const project=await launch(folder);
    const write=html=>show(core,project,'usage-rows','Usage rows',html,'app');
    const publishFolder=set=>win.evaluate(set=>__ws.workspacePlaces().publishFolder(set),set);
    const file=path.join(folder,relative);
    assert.equal(await publishFolder(null),'docs/align52/');
    await assert.rejects(publishFolder('../escape'));
    assert.equal(await win.locator('.pb-public-group').count(),0);
    await write(usage);
    await openTile(win,tile(win,name));
    await button(win,publish).waitFor();
    await widthOf(win,pane(win),1056);
    await win.frameLocator('.page-tab-view:visible .page-document iframe').getByText('1,042').waitFor();
    await picture('open-page',await crop(win,pane(win),0,0,1056,216));
    console.log('PASS opened page');
    await button(win,publish).press('Enter');
    const receipt=win.locator('.publication-receipt');
    await receipt.getByText('Uncommitted',{exact:true}).waitFor();
    await receipt.getByLabel(relative,{exact:true}).waitFor();
    await picture('written',await crop(win,receipt,0,0,1056,112));
    const first=fs.readFileSync(file,'utf8');
    assert.match(first,/"publisher":"Mira"/);
    assert.match(first,/"version":"[^"]+"/);
    assert.doesNotMatch(first,/private@example|\.align52\/|<script|<link/i);
    assert.match(git('status','--porcelain','-uall'),/\?\? docs\/align52\/usage-rows.html/);
    assert.doesNotMatch(git('status','--porcelain','-uall'),/\.align52\//);
    const standalone=await browser.newPage();
    await standalone.setContent(first);
    await standalone.getByText('1,042').waitFor();
    assert.equal(await standalone.title(),'Usage rows');
    await standalone.close();
    assert.match(read(),/published by Mira/i);
    git('add','--',relative);
    git('commit','-qm','Show the usage totals.');
    await receipt.getByText('Committed',{exact:true}).waitFor();
    save('committed',await crop(win,receipt,0,0,1056,112));
    assert.equal(await receipt.getByText(/You or an agent/).count(),0);
    console.log('PASS written file and Git states');
    await board(win);
    const own=tile(win,name);
    await own.getByText('Published',{exact:true}).waitFor();
    await own.frameLocator('iframe').getByText('1,042').waitFor();
    // History shows a loose card, without the app area frame.
    await show(core,project,'usage-summary','Usage rows',usage);
    const loose=tile(win,'usage-summary');
    await openTile(win,loose);
    await button(win,publish).press('Enter');
    await win.locator('.publication-receipt').getByLabel('docs/align52/usage-summary.html').waitFor();
    await board(win);
    await loose.getByText('Published').waitFor();
    await loose.frameLocator('iframe').getByText('1,042').waitFor();
    const left=await crop(win,loose,-36,-41,336,288);
    await openTile(win,own);
    await write(tokens);
    const history=win.locator('.publication-history');
    await history.getByText('Changed since published').waitFor();
    await widthOf(win,history,720);
    await win.frameLocator('.page-tab-view:visible .page-document iframe').getByText('Sonnet').waitFor();
    const right=await crop(win,history,0,0,720,288);
    await picture('history',await join(comparison,[left,right]));
    assert.equal(fs.readFileSync(file,'utf8'),first);
    assert.match(read(name),/changed since published by Mira/);
    assert.match(read('published:usage-rows'),/1,042/);
    await button(win,'Publish again').press('Enter');
    await receipt.getByText('Uncommitted',{exact:true}).waitFor();
    assert.match(fs.readFileSync(file,'utf8'),/315,208/);
    await button(win,'Withdraw').press('Enter');
    await button(win,publish).waitFor();
    assert.ok(!fs.existsSync(file));
    assert.match(read(name),/315,208/);
    const long='references/'+('session-history-and-page-design/').repeat(4);
    await publishFolder(long);
    await win.setViewportSize({width:760,height:840});
    await button(win,'Publish page').waitFor();
    await win.locator('.publication-row').getByLabel(long).waitFor();
    await button(win,'Publish page').press('Enter');
    await receipt.getByLabel(long+'usage-rows.html',{exact:true}).waitFor();
    assert.equal(await receipt.locator('code').textContent(),long+'usage-rows.html');
    assert.ok(await receipt.locator('code').evaluate(e=>e.scrollWidth<=e.clientWidth));
    assert.ok(fs.existsSync(path.join(folder,long,'usage-rows.html')));
    const code=receipt.locator('code');
    assert.equal(await code.evaluate(e=>e.parentElement.getBoundingClientRect().height),48);
    assert.ok((await code.getAttribute('data-short')).endsWith('/usage-rows.html'));
    save('narrow',await win.screenshot());
    await code.focus();
    await code.locator('span').waitFor();
    assert.equal(await code.locator('span').innerText(),long+'usage-rows.html');
    save('narrow-path',await win.screenshot());
    const observed=await win.evaluate(()=>window.__resizeGuard && window.pathFits);
    assert.ok(observed?.folder && observed.repository,'both path observers reached under the resize guard');
    assert.deepEqual(observed.writes,[],'path writes during resize delivery');
    await button(win,'Withdraw').press('Enter');
    await button(win,'Publish page').waitFor();
    await board(win);
    await own.waitFor();
    assert.equal(await own.getByText('Published').count(),0);
    console.log('PASS history, replacement, withdrawal, custom folder at 760');
    assert.deepEqual(win.errors.filter(e=>!e.startsWith("Blocked script execution in 'about:srcdoc'")),[]);
    await win.close();
    const second=makeRepo('reader');
    const dir=path.join(second.folder,'docs/align52');
    fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'usage-rows.html'),first);
    assert.match(second.read(),/published by Mira/i);
    assert.match(second.read('usage-rows'),/1,042/);
    const header=first.split(' -->')[0].replace('Mira','Jules').replace('Usage rows','Session layout').replace(/"time":(\d+)/,(_,n)=>'"time":'+(Number(n)-1));
    fs.writeFileSync(path.join(dir,'layout.html'),header+' -->\n<html><body>'+split+'</body></html>');
    const reader=await launch(second.folder,true);
    const foreign=tile(win,'published:usage-rows');
    await foreign.waitFor();
    assert.equal(await win.locator('.pb-public-group').count(),1);
    await show(core,reader,'frame-reader','Frame reader',frame);
    const group=win.locator('.pb-public-group').filter({hasText:'My pages'});
    await group.waitFor();
    await foreign.getByText('Mira').waitFor();
    await foreign.getByText(relative).waitFor();
    await tile(win,'published:layout').getByText('Jules').waitFor();
    await win.locator('.pb-port').focus();
    await win.keyboard.press('f');
    await foreign.frameLocator('iframe').getByText('1,042').waitFor();
    await tile(win,'published:layout').frameLocator('iframe').getByText('Working tree').waitFor();
    await tile(win,'frame-reader').frameLocator('iframe').getByText('Partial body').waitFor();
    const columns=tile(win,'published:layout').frameLocator('iframe').locator('section');
    assert.deepEqual(await columns.evaluateAll(cols=>cols.map(c=>c.scrollWidth<=c.clientWidth)),[true,true]);
    await picture('team',await crop(win,group,-74,-24,1056,352));
    await button(win,'List').press('Enter');
    await win.locator('.pb-list-area').getByText('Published in tapped').waitFor();
    const listed=win.locator('[data-list-key="published:usage-rows"]');
    await listed.getByText('Mira').waitFor();
    await listed.getByText(relative).waitFor();
    const wide=win.viewportSize();
    await win.setViewportSize({...wide,width:760});
    await listed.getByText('Mira').waitFor();
    assert.ok(await listed.locator('.pb-list-addr').evaluate(e=>e.scrollWidth<=e.clientWidth));
    await win.setViewportSize(wide);
    await button(win,'Board').press('Enter');
    await win.evaluate(()=>{
      const devbox=window.__fake.records.environments.find(e=>e.name==='devbox');
      devbox.offline=true; devbox.state='offline';
      window.__fake.emit({target:devbox.id,generation:devbox.generation,code:'disconnected'},'environment_lost');
    });
    // Losing an unrelated machine cannot take the local repository's pages away.
    await win.locator('.pb-line .pb-find-key').press('Enter');
    await win.locator('.pb-find input').fill('Mira');
    await win.locator('.pb-find-hit').filter({hasText:'Usage rows'}).first().waitFor();
    await win.keyboard.press('Escape');
    await foreign.press('Enter');
    await win.locator('.publication-row').getByText('Mira').waitFor();
    await win.locator('.publication-row').getByLabel(relative).waitFor();
    await win.frameLocator('.page-tab-view:visible .page-document iframe').getByText('1,042').waitFor();
    assert.doesNotMatch(await pane(win).innerText(),/Send to agent|Withdraw|Publish to|Add remark|Draw|Run page/);
    save('reader',await win.screenshot());
    await board(win);
    fs.unlinkSync(path.join(dir,'usage-rows.html'));
    fs.unlinkSync(path.join(dir,'layout.html'));
    await win.locator('.pb-public-group').first().waitFor({state:'detached'});
    assert.deepEqual(win.errors.filter(e=>!e.startsWith("Blocked script execution in 'about:srcdoc'")),[]);
    console.log('PASS teammate group, search, read-only view, fresh clone CLI, removal');
    if(brief) {
      second.original();
      const original=tile(win,'app/project-machines');
      await original.frameLocator('iframe').getByText('One project on several machines',{exact:true}).first().waitFor();
      await picture('tile',await original.screenshot({animations:'disabled'}));
      await openTile(win,original);
      await button(win,publish).press('Enter');
      await win.locator('.publication-receipt').waitFor();
      const whole=fs.readFileSync(path.join(dir,'project-machines.html'),'utf8');
      assert.ok(whole.includes('One project on several machines'));
      assert.doesNotMatch(whole,/<link[^>]*\.align52|<script|href="\.align52\//i);
      console.log('PASS real tile and multi-chunk page with inline kit');
    }
  } catch(e) {
    if(win && !win.isClosed()) {
      console.log((await win.locator('body').innerText()).slice(-900),win.errors);
      save('debug',await win.screenshot());
    }
    throw e;
  } finally {await browser.close(); await server.close(); await core.close();}
}
check().catch(e=>{console.error(e);process.exitCode=1;});
