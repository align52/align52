// node scripts/machines-view-check.cjs --chromium
// ALIGN52_MACHINES_PICTURES points to the approved 2x proposal crops.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open, workspaceReady, emptyBoard } = require('./motion-pages.cjs');
const { placesFixture, id, BENCH } = require('./fixtures/places.cjs');
const { LOCAL_TARGET, PROJ_ID, ENV_DEVBOX, ENV_UBUNTU, ENV_API_DEV } = require('./remote-r3-check.cjs');
const out = path.resolve('output/shots');
const refs = process.env.ALIGN52_MACHINES_PICTURES || path.resolve(__dirname, '../output/references/machines');
const filename = name => path.join(out, engine.name() + '-machines-' + name + '.png');
const button = (p,name) => p.getByRole('button',{name,exact:true});
const card = (p,id) => p.locator(`.pm-card[data-machine="${id}"]`);
const focused = (p,selector) => p.waitForFunction(s=>document.activeElement?.matches(s),selector);
async function step(p,key,selector) {
  await p.keyboard.press(key);
  await focused(p,selector);
}
const enter = p => p.keyboard.press('Enter');
const escape = p => p.keyboard.press('Escape');
const hello = id(204);

function scene(kind,core) {
  const count = Number(kind) || 0;

  const pages = ['Usage rows','Frame reader','Benchmarks','New session','Release','Layout'].map((title,i)=>({
    name:'page-'+i,title,form:'html',files:[],maker:{agent:i%2?'codex':'claude'},time:12-i,
    version:'v'+i,generation:'g'+i,state:'draft',pieces:[],threads:[],anchors:[],
  }));
  const projectFixture = Object.assign(async (name,args) => {
    if (core && (name === 'device.publication' || name === 'settings.folder')) {
      try { return await core.rpc(name,args); }
      catch (e) { throw JSON.parse(e.message).message; }
    }
    if (name === 'pages.list') {
      if (args.since) return new Promise(()=>{});
      return {version:'v',areas:[],notes:[],pages:kind==='one' ? [] : pages,
        preview:kind==='detect' ? {command:['pnpm','dev'],servers:[{address:'http://localhost:3000'}]} : null};
    }
    if (name === 'pages.content') {
      const row = pages.find(p=>p.name===args.name);
      const data = [
        '<table><tr><th>Agent</th><th>Sessions</th><th>Requests</th></tr><tr><td>Claude Code</td><td>12</td><td>1,042</td></tr><tr><td>Codex</td><td>8</td><td>918</td></tr></table>',
        '<pre>Header split across two reads\nPartial body\nBack-to-back frames\nEmpty read between chunks</pre>',
        '<svg width="840" height="340">'+[2,4,3,6,5,4,7,9,7,6,8,7].map((n,i)=>`<rect fill="#a3a4ac" width="46" height="${n*32}" x="${i*58}" y="${340-n*32}"/>`).join('')+'</svg>',
        '<div style="padding:48px;background:#23242b">Prompt<br>Review this release</div>',
        '<pre>Build workspace\nCheck terminal rendering\nReview published pages\nRun tests\nVerify fixtures</pre>',
        '<svg width="800" height="340"><path stroke="#aaa" stroke-width="8" d="M400 80v80H160v100m240-100h240v100"/>'+[360,120,600].map((x,i)=>`<rect fill="#7e808a" width="120" height="64" x="${x}" y="${i?244:24}"/>`).join('')+'</svg>',
      ][pages.indexOf(row)];
      const html = `<body style="margin:0;width:880px;background:#101014;color:#ccc;font:40px sans-serif;padding:32px"><b>${row.title}</b><br><br>${data}</body>`;
      return {...row,file:row.name+'.html',bytes:[...Buffer.from(html)]};
    }
    return null;
  },{calls:[...emptyBoard.calls,'pages.content','settings.folder','device.publication']});
  const sceneName = count || kind==='member' ? 'many' : kind === 'primary' ? 'lost'
    : ['detect','empty-local','unavailable','last','choices','removed','legacy'].includes(kind) ? 'work' : kind;
  const fixture = placesFixture(sceneName,{
    projectFixture, configure({local,dev,group,config,remote}) {
      if (kind==='removed' || kind==='legacy') {
        group.members=group.members.slice(0,2);
        if (kind==='removed') group.members[1].connection={name:'benchmarkbox',hops:config.environments[0].hops};
        config.environments=config.environments.slice(2);
      }
      if (kind==='last') config.environments = config.environments.slice(0,3);
      if (kind==='choices') {
        config.environments = config.environments.slice(0,3);
        Object.assign(config.environments[2],{name:'buildbox',state:'offline',offline:true,hops:[{kind:'ssh',host:'buildbox'}]});
        for (const removal of ['removing','unknown']) config.environments.push({
          ...config.environments[2],id:id(removal==='removing'?871:872),name:removal==='removing'?'staging':'archive',removal,
        });
      }
      if (kind==='unavailable' || kind==='member') {
        const ubuntu = config.environments.find(m=>m.id===ENV_UBUNTU);
        Object.assign(ubuntu,{state:'offline',offline:true});
      }
      const primary = kind==='empty-local' || kind==='primary' ? dev : local;
      config.resumeAfterSleep = kind === 'lost';
      const tabs = sceneName === 'lost' ? ['project',hello] : ['project'];
      primary.layouts = [{id:PROJ_ID,rev:1,tree:{tree:{id:'p1',tabs,active:'project'},selected:'p1',background:[],sizes:{}}}];
      if (kind === 'lost') primary.layouts[0].tree.places = {
        [hello]:{target:ENV_DEVBOX,project_id:PROJ_ID,checkout:remote.folder},
      };
      if (kind === 'empty-local') {
        group.members = group.members.filter(m=>m.target!==LOCAL_TARGET);
        group.owner = ENV_DEVBOX;
      }
      for (let n=4;n<count;n++) {
        const target = id(810+n);
        config.environments.push({...config.environments[0],id:target,name:'benchmark'+(100+n)});
        config.targets[target] = {...config.targets[ENV_API_DEV]};
        group.members.push({target,project_id:PROJ_ID,checkout:remote.folder});
      }
    },
  });
  fixture.records.pick = '/Users/sam/projects/bench-local';
  fixture.init += `;(() => {
    const host = window.__remoteHost;
    window.changes = [];
    const discarded = new Set();
    window.__remoteHost = (name,args) => {
      if(name==='host.environment_answer' && ${kind==='choices'}) {
        window.answer=[args.target,args.prompt,args.answer];
        return {};
      }
      if(name==='host.environment_connect' && ${['choices','unavailable','member'].includes(kind)}) {
        changes.push([name,args]);
        if (${kind==='unavailable'}) throw Error('Connection refused.');
        return {attempt:'offer-'+changes.length};
      }
      if (name==='host.environment_connect' && ${kind==='last'}) {
        changes.push([name,args]);
        return {attempt:'new'};
      }
      if(name==='host.environment_add') {
        changes.push([name,args]);
        const environment={...args,id:'${kind==='last'?ENV_API_DEV:ENV_DEVBOX}',offline:true,state:'offline'};
        const environments = [...host('host.environments_list',{}).environments,environment];
        __fake.emit({environments},'environments_changed');
        return {environment};
      }
      if (name === 'host.environment_board_pending') {
        if (${kind==='unavailable'}) throw Error('Read unavailable');
        if (args.discard_waiting) {
          changes.push([name,args]);
          if (window.refuseDiscard) throw Error('Could not save board changes.');
          args.discard_waiting.forEach(id=>discarded.add(id));
        }
        return host(name,args).filter(edit=>!discarded.has(edit.request));
      }
      if (name === 'host.environment_folders') {
        changes.push([name,args.target]);
        const path = args.path || '/home/sam/projects';
        return {path,entries:args.path ? [] : [{name:'tapped',path:path+'/tapped'}]};
      }
      if (name.includes('place_') && (args.folder || args.start || args.project)) changes.push([name,args]);
      return host(name,args);
    };
  })();`;
  if (kind==='choices') fixture.init += `;window.__measureRenders=options=>{
    const before=options.__r;
    options.__r=v=>{
      if (window.rowPaints && v.props.machine?.id) rowPaints.push(v.props.machine.id);
      before?.(v);
    };
  };`;
  if (kind==='lost') fixture.init += "sessionStorage.removeItem('fixture-primary'); __placesFixture.primary='"+LOCAL_TARGET+"';";
  if (kind==='empty-local') fixture.init += "sessionStorage.setItem('fixture-primary','"+ENV_DEVBOX+"');";
  if (core) fixture.init += `;(() => {
    const read = window.__placesFixture.folder;
    window.__placesFixture.folder = (target,args) => {
      if (target !== '${ENV_DEVBOX}' || args.project_id !== '${BENCH}') return read(target,args);
      return __projectFixture('settings.folder',args).then(info=>({...info,branch:'bench'}));
    };
  })();`;
  return fixture;
}

async function shot(p,name,selector='.pm',height,reference=false) {
  await p.evaluate(()=>document.fonts.ready);
  await p.mouse.move(0,0);
  const clip = await p.locator(selector).first().boundingBox();
  if (height) clip.height = height;
  const png = await p.screenshot({clip,animations:'disabled',caret:'hide',path:filename(name)});
  if (!reference || !fs.existsSync(path.join(refs,name+'.png'))) return;
  const ref = fs.readFileSync(path.join(refs,name+'.png'));
  const pair = await p.evaluate(async ([left,right,offset])=>{
    async function read(data) {
      const img = new Image();
      img.src = 'data:image/png;base64,'+data;
      await img.decode();
      return img;
    }
    const [a,b] = await Promise.all([read(left),read(right)]);
    const canvas = document.createElement('canvas');
    const width = a.width-offset-8;
    // The proposal fits its 1280px window in a 1056px frame. Expand only
    // that reference crop. The right half stays at native 2x throughout.
    const height = Math.round((a.height-16)*b.width/width);
    canvas.width = b.width*2+16;
    canvas.height = Math.max(height,b.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#0b0b0d';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(a,offset,8,width,a.height-16,0,0,b.width,height);
    ctx.drawImage(b,b.width+16,0);
    return canvas.toDataURL().split(',')[1];
  },[ref.toString('base64'),png.toString('base64'),['manage','lost-map','lost-pane'].includes(name)?332:8]);
  fs.writeFileSync(filename(name+'-2x'),Buffer.from(pair,'base64'));
}

async function visit(browser,url,kind,run,width=1336,core) {
  const p = await open(browser,{url,...scene(kind,core),viewport:{width,height:width===760?690:542},dpr:2});
  p.setDefaultTimeout(6000);
  try {
    await workspaceReady(p);
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
    await p.locator('.tab[data-id="project"]').click();
    await button(p,'Machines').focus();
    await enter(p);
    await card(p,LOCAL_TARGET).waitFor();
    await focused(p,'.kit-view-switch [aria-pressed=true]');
    if (kind !== 'one') await p.waitForFunction(()=>document.querySelectorAll('.pm-picture iframe').length===6);
    await run(p);
    assert.deepEqual(p.errors,[]);
    console.log('PASS',kind,width);
  } catch (e) {
    console.error(kind,p.errors,await p.evaluate(()=>[document.body.innerText.slice(0,950),document.activeElement.outerHTML.slice(0,170)]));
    await p.screenshot({path:path.resolve('output/machines-failure.png')});
    throw e;
  } finally { await p.context().close(); }
}

async function work(p) {
  await fits(p,2);
  assert.deepEqual(await p.locator('.pm-switch .kit-view-switch button').allTextContents(),['Board','List','Machines']);
  assert.equal(await p.locator('.pm-folder').count(),4);
  assert.equal(await p.locator('.pm-card .pm-sessions > span').count(),5);
  await p.waitForFunction(()=>[...document.querySelectorAll('.pm-picture iframe')].every(f=>f.contentDocument?.body.innerText.trim()));
  await p.keyboard.press('/');
  assert.equal(await p.locator('.pb-find').count(),0);
  const localCard = '[data-machine="'+LOCAL_TARGET+'"]';
  const devCard = '[data-machine="'+ENV_DEVBOX+'"]';
  await step(p,'Tab',localCard);
  await step(p,'ArrowRight','.pm-board');
  await step(p,'ArrowRight',devCard);
  await step(p,'Shift+Tab',localCard);
  await step(p,'Shift+Tab','.kit-view-switch [aria-pressed=true]');
  await p.locator('.pm-map').click({position:{x:10,y:10}});
  await shot(p,'manage','.pm',null,true);
  const target = card(p,ENV_DEVBOX);
  const material = () => target.evaluate(el=>{
    const css = getComputedStyle(el);
    return [css.backgroundImage,css.boxShadow];
  });
  const flat = await material();
  await target.hover();
  const raised = await material();
  assert.ok(raised.every((value,i)=>value!==flat[i]));
  await p.mouse.move(0,0);
  await button(p,'Machines').click();
  await focused(p,'.kit-view-switch [aria-pressed=true]');
  await step(p,'Tab',localCard);
  await step(p,'Tab',devCard);
  assert.deepEqual(await material(),raised);
  assert.equal(await target.locator('button,input,[role=button]').count(),0);
  assert.equal(await p.locator('.pm-board [inert] .kit-tile').count(),6);
  await shot(p,'focused');
  await p.setViewportSize({width:1308,height:542});
  await step(p,'Enter','.pm-back');
  await step(p,'Tab','.pm-actions [data-rank="quiet"]');
  await step(p,'Tab','.pm-add-folder');
  await step(p,'Tab','.pm-record:nth-child(2) .pm-take');
  await step(p,'Tab','.pm-record:nth-child(2) .surface-chip');
  await step(p,'Tab','.pm-record:nth-child(2) [aria-label="Start server with"]');
  await step(p,'Tab','.pm-record:nth-child(2) [aria-label="Preview at"]');
  await step(p,'Tab','.pm-record:nth-child(3) .pm-take');
  await step(p,'Tab','.pm-record:nth-child(3) .surface-chip');
  await shot(p,'keyboard-detail','.pm-detail',264);
  await escape(p);
  await focused(p,'[data-machine="'+ENV_DEVBOX+'"]');
  await card(p,ENV_DEVBOX).click();
  await p.locator('.pm-head').click({position:{x:482,y:28}});
  await shot(p,'machine','.pm-detail',264,true);
  await fits(p);
  assert.deepEqual(await p.locator('.pm-columns span').allTextContents(),
    ['Folder','Branch','Sessions','Agents use a Git copy','Start server with','Preview at']);
  assert.equal(await p.locator('[data-sandbox] input, [data-sandbox] .surface-chip').count(),0);
  const bench = p.locator('.pm-record').nth(2);
  await bench.locator('.surface-chip').focus();
  await p.keyboard.press('ArrowDown');
  const menu = p.getByRole('menu');
  const size = await menu.boundingBox();
  await step(p,'Home','[role=menu] button:first-child');
  assert.deepEqual(await menu.boundingBox(),size);
  await step(p,'Enter','.pm-record:nth-child(3) .surface-chip');
  await bench.locator('.surface-chip[title="If work is active or pending"]').waitFor();
  await fits(p);
  await folderColumns(p);
  const [cmd,url] = [bench.locator('input').first(),bench.locator('input').last()];
  await cmd.fill('  npm run bench  ');
  await p.keyboard.press('Tab');
  await p.waitForFunction(()=>document.querySelectorAll('.pm-record input')[2].value==='npm run bench');
  await url.fill('invalid');
  await enter(p);
  await bench.getByText('Enter a local HTTP or HTTPS address with a port.').waitFor();
  await shot(p,'folder-refused','.pm-detail',300);
  await url.fill('http://localhost:9000');
  await enter(p);
  await p.waitForFunction(()=>!document.querySelector('.pm-record input[readonly]'));
  await button(p,'Take devbox out of tapped').click();
  await p.locator('.pm-head [role=alert]').waitFor();
  await shot(p,'machine-refused','.pm-detail',300);
  await escape(p);
  await focused(p,'[data-machine="'+ENV_DEVBOX+'"]');
  await enter(p);
  await bench.locator('.pm-take').focus();
  await enter(p);
  await bench.getByText('Sessions are still running here.').waitFor();
  await shot(p,'running','.pm-detail',300);
  await escape(p);
  await focused(p,'[data-machine="'+ENV_DEVBOX+'"]');
  await enter(p);
  await bench.locator('.surface-chip[title="If work is active or pending"]').waitFor();
  assert.equal(await cmd.inputValue(),'npm run bench');
  assert.match(await url.inputValue(),/^http:\/\/localhost:9000/);
  assert.equal(await p.locator('.pm-record input').first().inputValue(),'npm run dev');
  await escape(p);
  await card(p,'project').click();
  await p.waitForFunction(()=>document.querySelector('.pm-setting input')?.value==='docs/align52/');
  await shot(p,'project','.pm-detail',224,true);
  await fits(p);
  assert.equal(await p.locator('.pm-setting').count(),3);
  const radios = p.locator('[role=radio][aria-checked=true]');
  assert.deepEqual(await radios.allTextContents(),['At launch','Only model providers']);
  await step(p,'Tab','.pm-setting:nth-child(2) [role=radio][aria-checked=true]');
  await step(p,'ArrowRight','.pm-setting:nth-child(2) [role=radio]:last-child[aria-checked=true]');
  await step(p,'Tab','.pm-setting:nth-child(3) [role=radio][aria-checked=true]');
  await step(p,'ArrowLeft','.pm-setting:nth-child(3) [role=radio]:first-child[aria-checked=true]');
  await step(p,'Tab','.pm-setting input');
  const field = p.getByRole('textbox',{name:'Write published pages to'});
  await field.fill('.align52/test');
  await enter(p);
  await p.locator('.pm-setting [role=alert]').waitFor();
  await shot(p,'publish-refused','.pm-detail',234);
  await field.fill('docs/reviews');
  await enter(p);
  await p.waitForFunction(()=>document.querySelector('.pm-setting input').value==='docs/reviews/');
  await escape(p);
  await focused(p,'.pm-board');
  await enter(p);
  await p.waitForFunction(()=>document.querySelector('.pm-setting input')?.value==='docs/reviews/');
  assert.deepEqual(await radios.allTextContents(),['At launch and once after edits','Nothing']);
  await step(p,'Enter','.pm-board');
  await step(p,'ArrowLeft',localCard);
  await step(p,'Shift+Tab','.kit-view-switch [aria-label=Machines]');
  await step(p,'Shift+Tab','.kit-view-switch [aria-label=List]');
  await step(p,'Shift+Tab','.kit-view-switch [aria-label=Board]');
  await step(p,'Shift+Tab','[data-machine=add]');
  await step(p,'Enter','.pm-back');
  assert.ok(await p.locator('.pm-finish button').isDisabled());
  assert.deepEqual(await p.locator('.pm-pick > span:nth-child(2)').allTextContents(),
    ['WSL 2','Container','','','Docker unavailable']);
  assert.ok(await p.locator('.pm-pick').last().isDisabled());
  await step(p,'Tab','.pm-pick[aria-pressed=true]');
  await step(p,'ArrowDown','.pm-pick[aria-pressed=false]');
  await step(p,'ArrowUp','.pm-pick[aria-pressed=true]');
  await enter(p);
  await step(p,'Tab','.pm-pick[aria-pressed=false]');
  await step(p,'Tab','.pm-step + .pm-pick[aria-pressed=true]');
  await enter(p);
  await p.locator('.rf-row').first().waitFor();
  // The folder sheet owns focus and its own Tab order.
  for (let i=0;i<12 && !(await p.locator('.rf-filter:focus').count());i++) await p.keyboard.press('Tab');
  await focused(p,'.rf-filter');
  await p.keyboard.press('ArrowDown');
  await p.locator('.rf-row.sel').waitFor();
  await enter(p);
  await p.locator('.rf-empty').waitFor();
  await p.getByRole('button',{name:/^Open tapped/}).waitFor();
  await step(p,'Enter','.pm-finish button');
  await button(p,'Add this machine with ~/projects/tapped').waitFor();
  await shot(p,'add','.pm-detail',404,true);
  await fits(p);
  await step(p,'Enter','[data-machine="'+ENV_UBUNTU+'"]');
  await step(p,'Enter','.pm-back');
  await p.locator('.pm-crumb').getByText('Ubuntu',{exact:true}).waitFor();
  assert.deepEqual(await p.evaluate(()=>changes[0]),['host.environment_folders',ENV_UBUNTU]);
  const first = await p.evaluate(()=>changes.find(([name])=>name==='host.environment_place_add')[1]);
  assert.deepEqual([first.target,first.folder,first.create],[ENV_UBUNTU,'/home/sam/projects/tapped',false]);
  await button(p,'Add folder').click();
  await button(p,'New folder').click();
  await p.getByRole('textbox',{name:'New folder path'}).fill('~/projects/second');
  await button(p,'Add ~/projects/second to Ubuntu').click();
  await p.locator('.pm-record').nth(2).waitFor();
  assert.equal(await p.evaluate(()=>changes.some(([,a])=>a.create && a.folder==='~/projects/second')),true);
  await p.locator('.pm-record').nth(2).hover();
  await p.locator('.pm-take').last().click();
  await p.locator('.pm-record').nth(2).waitFor({state:'detached'});
  await button(p,'Take Ubuntu out of tapped').click();
  await card(p,LOCAL_TARGET).waitFor();
  assert.equal(await card(p,ENV_UBUNTU).count(),0);
  await button(p,'Add machine').click();
  await p.locator('.pm-pick').filter({hasText:'api-dev'}).click();
  await focused(p,'.pm-pick[aria-pressed=true]');
  await step(p,'End','.pm-pick:enabled');
  await enter(p);
  await step(p,'Tab','.pm-finish button');
  await step(p,'Enter','[data-machine="'+ENV_API_DEV+'"]');
  await enter(p);
  await p.locator('.pm-record[data-sandbox]').waitFor();
  assert.equal(await p.evaluate(()=>__placesFixture.created.target), ENV_API_DEV);
  await escape(p);
  await focused(p,'[data-machine="'+ENV_API_DEV+'"]');
  // The same option must also work from an already linked machine.
  await card(p,ENV_DEVBOX).click();
  await button(p,'Add folder').click();
  const sandbox = p.locator('.pm-pick:enabled').filter({hasText:'Sandbox on this machine'});
  await sandbox.click();
  await shot(p,'sandbox-add','.pm-detail');
  await button(p,'Add Sandbox to devbox').click();
  await p.locator('.pm-record[data-sandbox]').nth(1).waitFor();
  const made = await p.evaluate(()=>__placesFixture.created);
  assert.deepEqual([made.target,made.start.source],[ENV_DEVBOX,PROJ_ID]);
  await escape(p);
  await button(p,'List').click();
  await p.locator('.pb-list').waitFor();
  await button(p,'Board').click();
  await p.locator('.pb-port').waitFor();
}

async function main() {
  fs.mkdirSync(out,{recursive:true});
  const server = await serve(path.resolve('ui/dist'));
  try {
    const browser = await engine.launch({headless:true,timeout:15000});
    try {
      const temp = require('./test-folder.cjs').temporaryFolder();
      const core = await require('./page-service.cjs').pageService(temp);
      try {
        for (const id of [PROJ_ID,BENCH]) {
          const folder = path.join(temp,id);
          fs.mkdirSync(folder);
          await core.rpc('project.add',{id,folder});
        }
        await core.rpc('settings.folder',{project_id:BENCH,set:{isolate:'never'}});
        await visit(browser,server.url,'long',p=>narrow(p,'long'),760,core);
        await visit(browser,server.url,'work',work,1336,core);
      } finally { await core.close(); }
      await visit(browser,server.url,'lost',lost);
      await visit(browser,server.url,'primary',primary);
      await visit(browser,server.url,'one',one);
      await visit(browser,server.url,'empty-local',emptyLocal);
      await visit(browser,server.url,'detect',detect);
      await visit(browser,server.url,'unavailable',unavailable,760);
      await visit(browser,server.url,'choices',choices,760);
      await visit(browser,server.url,'member',member,760);
      for (const width of [1560,1000,760]) await visit(browser,server.url,'last',last,width);
      for(const kind of ['removed','legacy']) await visit(browser,server.url,kind,p=>removed(p,kind),760);
      for (const kind of ['5','8']) await visit(browser,server.url,kind,p=>narrow(p,kind),760);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}

async function folderColumns(p) {
  const original = p.viewportSize();
  const rows = p.locator('.pm-record:not(.pm-columns,[data-sandbox])');
  assert.equal(await rows.count(),2);
  const busy = 'If work is active or pending';
  const choose = async (row,value) => {
    const chip = row.locator('.surface-chip');
    await chip.click();
    await p.getByRole('menuitemradio',{name:value,exact:true}).click();
    await row.locator(`.surface-chip[title="${value}"]:focus`).waitFor();
  };
  // Include the original 1056px pane as well as both sides of the sidebar fold.
  for (const width of [original.width,1560,1000,760]) {
    await p.setViewportSize({width,height:690});
    let columns;
    for (const value of ['Never','Always',busy]) {
      for (const row of await rows.all()) {
        await choose(row,value);
        const data = await rows.evaluateAll(rows=>rows.map(row=>{
          const box = e=>e.getBoundingClientRect();
          const ink = e=>{
            const range = document.createRange();
            range.selectNodeContents(e);
            return range.getBoundingClientRect().width;
          };
          const path = row.querySelector('.pm-path .pm-fit');
          const chip = row.querySelector('.surface-chip');
          const label = chip.querySelector('.choice-name');
          return {
            edges:[...row.children].map(cell=>[box(cell).left,box(cell).right]),
            path:path.innerText, full:path.dataset.text, need:ink(path.firstElementChild), room:box(path).width,
            key:ink(label), space:box(chip.parentElement).width - (box(chip).width - box(label).width),
          };
        }));
        const margin = engine.name()==='chromium' ? 1.05 : 1;
        columns ??= data[0].edges;
        for (const cell of data) {
          assert.deepEqual(cell.edges,columns,'fixed shared columns at '+width);
          assert.equal(cell.path,cell.full,'room for the full folder at '+width);
          assert.ok(cell.need*margin<=cell.room && cell.key*margin<=cell.space,
            'folder and Git choice at '+width+' '+JSON.stringify(cell));
        }
        await fits(p);
      }
    }
    await shot(p,'columns-'+width,'.pm-detail',width>=1308 ? 264 : 406);
  }
  await p.setViewportSize(original);
  await choose(rows.first(),'Always');
  console.log('PASS both folder rows, all Git choices and stable columns at 1308, 1560, 1000 and 760');
}

async function fits(p,count,expectedErrors=[]) {
  const issues = await p.locator('.pm').evaluate((root,count)=>{
    const issues = [];
    const nodes = s=>[...root.querySelectorAll(s)];
    const rect = n=>n.getBoundingClientRect();

    if (count) {
      const area = rect(root.querySelector('.pm-map'));
      const cards = nodes('.pm-card, .pm-waiting').map(rect);
      if (nodes('.pm-card').length!==count+1 || nodes('.pm-plane > svg path').length!==count) issues.push('nodes');
      cards.forEach((a,i)=>{
        if (a.x<area.x || a.y<area.y || a.right>area.right || a.bottom>area.bottom) issues.push('map bounds');
        for (const b of cards.slice(i+1)) {
          if (a.left<b.right && a.right>b.left && a.top<b.bottom && a.bottom>b.top) issues.push('cards overlap');
        }
      });
    }
    for (const el of nodes('.pm-detail,.pm-record,.pm-identity,.pm-setting,.pm-pick,.pm-folder,.pm-head,.pm-option,.kit-key,.pm-fit>span,.choice-name')) {
      if (el.clientWidth && el.scrollWidth>el.clientWidth+1) issues.push([el.className,el.innerText,el.scrollWidth,el.clientWidth]);
    }
    return issues;
  },count);
  assert.deepEqual(await p.locator('.pm [role=alert]').allTextContents(),expectedErrors);
  assert.deepEqual(issues,[]);
}

async function benchRow(p,expected) {
  const row = card(p,ENV_DEVBOX).locator('.pm-folder').nth(1);
  await row.locator('.pm-path .pm-fit').getByText(expected,{exact:true}).waitFor();
  assert.match(await row.locator('.pm-path .pm-fit').getAttribute('title'),/experiments\/tapped-bench$/);
  assert.equal(await row.locator('.pm-branch').innerText(),'bench');
  assert.equal(await row.locator('.pm-sessions [role=img]').count(),1);
  assert.ok(await row.evaluate(el=>{
    const rect = selector=>el.querySelector(selector).getBoundingClientRect();
    const path = rect('.pm-path .pm-fit > span'), branch = rect('.pm-branch'), mark = rect('[role=img]');
    return path.right<branch.left && branch.right<mark.left && mark.right<=el.getBoundingClientRect().right;
  }));
}

async function lost(p) {
  await p.setViewportSize({width:1336,height:502});
  const widths = () => p.locator('.pm-card').evaluateAll(cards=>cards.map(c=>c.offsetWidth));
  const connected = await widths();
  await card(p,ENV_DEVBOX).click();
  await focused(p,'.pm-back');
  assert.equal(await p.locator('.pm-discard').count(),0);
  await step(p,'Escape','[data-machine="'+ENV_DEVBOX+'"]');
  await p.evaluate(()=>__placesFixture.lose());
  await card(p,ENV_DEVBOX).getByText('Reconnecting').waitFor();
  await p.getByText('2 board changes waiting').waitFor();
  assert.deepEqual(await widths(),connected);
  await benchRow(p,'~/experiments/tapped-bench');
  assert.equal(await p.locator('.pm-plane > svg path[stroke-dasharray]').count(),1);
  await fits(p,2);
  await p.locator('.pm-map').click({position:{x:10,y:10}});
  await shot(p,'lost-map','.pm',null,true);
  await p.setViewportSize({width:760,height:690});
  await benchRow(p,'~/…/tapped-bench');
  await fits(p,2);
  await shot(p,'lost-map-760');
  await p.setViewportSize({width:1336,height:502});
  await benchRow(p,'~/experiments/tapped-bench');
  await card(p,ENV_DEVBOX).click();
  await p.locator('.pm-head').getByText('Reconnecting').waitFor();
  const discard = button(p,'Discard 2 waiting board changes');
  const armed = button(p,'Permanently discard 2 waiting board changes');
  await discard.waitFor();
  assert.equal(await p.locator('.pm-detail input:enabled, .pm-table button:enabled').count(),0);
  assert.equal(await p.locator('.pm-actions button').count(),1);
  assert.equal(await discard.getAttribute('data-rank'),'quiet');
  assert.equal(await p.locator('.pm-record input').first().inputValue(),'npm run dev');
  await fits(p);
  await shot(p,'lost-detail','.pm-detail',264);
  await p.setViewportSize({width:760,height:690});
  await step(p,'Tab','.pm-discard button');
  await enter(p);
  await armed.waitFor();
  await fits(p);
  await shot(p,'discard-760');
  await escape(p);
  await discard.waitFor();
  await discard.click();
  await armed.waitFor();
  await step(p,'Shift+Tab','.pm-back');
  await discard.waitFor();
  assert.deepEqual(await p.evaluate(()=>changes),[]);
  await p.evaluate(()=>window.refuseDiscard=true);
  await discard.click();
  await armed.click();
  await p.locator('.pm-discard [role=alert]').waitFor();
  await discard.waitFor();
  await shot(p,'discard-refused');
  await p.evaluate(()=>window.refuseDiscard=false);
  await p.setViewportSize({width:1336,height:502});
  await discard.click();
  await armed.waitFor();
  await shot(p,'discard-armed','.pm-detail',264);
  await armed.click();
  await p.locator('.pm-discard').waitFor({state:'detached'});
  await focused(p,'.pm-back');
  const request = ['host.environment_board_pending',{target:ENV_DEVBOX,project_id:PROJ_ID,
    project:id(700),epoch:1,discard_waiting:['change-1','change-2']}];
  assert.deepEqual(await p.evaluate(()=>changes),[request,request]);
  await step(p,'Escape','[data-machine="'+ENV_DEVBOX+'"]');
  await card(p,ENV_DEVBOX).getByText('Reconnecting').waitFor();
  assert.equal(await p.locator('.pm-waiting').count(),0);
  assert.equal(await p.locator('.pm-plane > svg path[stroke-dasharray]').count(),1);
  await fits(p,2);
  await shot(p,'discarded-map');
  await p.locator(`.tab[data-id="${hello}"]`).click({position:{x:40,y:14}});
  await p.locator('.rt-reconnecting .loading-skeleton').waitFor();
  await p.evaluate(({project,hello})=>{
    const current = structuredClone(__ws.layout(project));
    current.background = current.tree.tabs.filter(t=>t!=='project' && t!==hello);
    current.tree.tabs = [hello];
    current.boardHidden = true;
    __ws.setLayout(project,current);
  },{project:PROJ_ID,hello});
  await p.locator('.board-key').waitFor();
  await shot(p,'lost-pane','.pane.focus',216,true);
  await p.keyboard.press('Meta+u');
  await card(p,ENV_DEVBOX).waitFor();
  await p.evaluate(target=>__fake.emit({target,generation:2},'environment_back'),ENV_DEVBOX);
  await p.locator('.rt-reconnecting').waitFor({state:'detached'});
  await p.locator('.tab[data-id="project"]').click();
  await card(p,ENV_DEVBOX).getByText('Connected').waitFor();
  assert.equal(await p.locator('.pm-waiting').count(),0);
}

async function primary(p) {
  await p.locator(`.tab[data-id="${hello}"]`).click({position:{x:40,y:14}});
  await p.locator('.tabw.on .lbl:text-is("hello")').waitFor();
  await p.evaluate(()=>__placesFixture.lose());
  await p.locator('.rt-reconnecting .loading-skeleton').waitFor();
  assert.equal(await p.locator('.pane.focus .surface:visible').count(),0);
  await p.locator('.tab[data-id="project"]').click();
  await p.locator('.project-tab.on').waitFor();
  await shot(p,'offline-primary');
  await p.evaluate(target=>__fake.emit({target,generation:2},'environment_back'),ENV_DEVBOX);
  await p.waitForFunction(()=>__placesFixture.layoutWrites?.some(w=>w.generation===2 && w.patch.tree.tree.active==='project'));
  assert.equal(await p.locator('.project-tab.on').count(),1);
  await p.locator('.rt-reconnecting').waitFor({state:'detached'});
}

async function one(p) {
  await fits(p,1);
  await p.getByText('0 pages',{exact:false}).waitFor();
  await shot(p,'one');
  await p.reload();
  await card(p,LOCAL_TARGET).waitFor();
  await card(p,LOCAL_TARGET).click();
  assert.equal(await p.locator('.pm-actions button').count(),1);
  assert.equal(await p.locator('.pm-take').count(),0);
  await button(p,'Add folder').focus();
  await enter(p);
  await focused(p,'.pm-back');
  await escape(p);
  await focused(p,'.pm-add-folder');
  await enter(p);
  await button(p,'Open a folder').focus();
  await enter(p);
  const local = button(p,'Add ~/projects/bench-local to This computer');
  await local.waitFor();
  assert.deepEqual(await p.evaluate(()=>__fake.picked),[{folder:true}]);
  await focused(p,'.pm-finish button');
  await enter(p);
  await p.locator('.pm-record').nth(2).waitFor();
  assert.equal(await p.evaluate(()=>changes.some(([,a])=>a.folder==='/Users/sam/projects/bench-local')),true);
  await escape(p);
  await button(p,'Add machine').click();
  await shot(p,'empty-pool','.pm-detail',136);
  await p.getByText('No environments',{exact:true}).waitFor();
  await proof(p,'empty-pool');
  await button(p,'Add environment').click();
  await button(p,'Enter SSH address').waitFor();
  await escape(p);
  await focused(p,'.pm-empty button');
  await button(p,'Machines').click();
  await focused(p,'[data-machine=add]');
}

async function emptyLocal(p) {
  assert.equal(await card(p,LOCAL_TARGET).locator('.pm-folder').count(),0);
  await shot(p,'no-folder');
  await card(p,LOCAL_TARGET).click();
  assert.ok(await button(p,'Add folder').isEnabled());
  assert.equal(await p.locator('.pm-record:not(.pm-columns)').count(),0);
}

async function detect(p) {
  await card(p,ENV_DEVBOX).click();
  await p.getByPlaceholder('pnpm dev').waitFor();
  await p.getByPlaceholder('http://localhost:3000').waitFor();
  await shot(p,'detected','.pm-detail',264);
}

async function narrow(p,kind) {
  await fits(p,Number(kind)||2);
  await shot(p,kind+'-760');
  if (kind!=='long') {
    await p.setViewportSize({width:1336,height:786});
    await p.waitForFunction(()=>document.querySelector('.pm-plane').offsetWidth>=940);
    await fits(p,Number(kind));
    await shot(p,kind);
    return;
  }
  await card(p,ENV_DEVBOX).getByText('benchmarkbox').waitFor();
  await card(p,ENV_DEVBOX).focus();
  await enter(p);
  await focused(p,'.pm-back');
  await fits(p);
  await shot(p,'detail-760');
  assert.match(await p.locator('.pm-path .pm-fit').last().getAttribute('title'),/measurements\/.*tapped-bench/);
  assert.match(await p.locator('.pm-path .pm-fit').last().innerText(),/^~\/…\/(measurements\/)*tapped-bench$/);
  await escape(p);
  await focused(p,'[data-machine="'+ENV_DEVBOX+'"]');
  await p.keyboard.press('Tab');
  await focused(p,'.pm-board');
  await enter(p);
  await fits(p);
  await p.waitForFunction(()=>document.querySelector('.pm-setting input')?.value==='docs/align52/');
  await shot(p,'project-760');
  await escape(p);
  await button(p,'Add machine').focus();
  await enter(p);
  await focused(p,'.pm-back');
  await fits(p);
  await shot(p,'add-760');
  await step(p,'Tab','.pm-pick[aria-pressed=true]');
  await step(p,'End','.pm-pick:enabled');
  await enter(p);
  await focused(p,'.pm-setting input');
  const folder='~/experiments/'+'measurements/'.repeat(15)+'tapped-bench';
  await p.keyboard.insertText(folder);
  await p.locator('.pm-finish button:enabled').waitFor();
  await enter(p);
  await focused(p,'.pm-finish button');
  assert.equal(await p.locator('.pm-finish button').getAttribute('aria-label'),'Add this machine with '+folder);
  await fits(p);
  await p.locator('.pm-rest .pm-fit[data-short]').waitFor();
  assert.match(await p.locator('.pm-rest .pm-fit').innerText(),/tapped-bench$/);
  assert.equal(await p.locator('.pm-field input').inputValue(),folder);
  assert.match(await p.locator('.pm-outcome .pm-fit').innerText(),/^~\/…\/.*tapped-bench$/);
  await shot(p,'new-760');
  await escape(p);
  await focused(p,'[data-machine="add"]');
}

async function removed(p,kind) {
  const name=kind==='removed'?'benchmarkbox':'tapped '+ENV_DEVBOX.slice(-6);
  const remote=card(p,ENV_DEVBOX);
  await remote.getByText('Removed from Environments').waitFor();
  assert.ok((await remote.innerText()).includes(name));
  await fits(p,2);
  await shot(p,kind+'-map');
  await remote.focus();
  await enter(p);
  await focused(p,'.pm-back');
  await fits(p);
  await shot(p,kind+'-detail');
  const take=button(p,'Take '+name+' out of tapped');
  await take.waitFor();
  if(kind==='removed') {
    await button(p,'Add benchmarkbox again').press('Enter');
    await p.locator('.pm-head').getByText('Connecting').waitFor();
    assert.deepEqual(await p.evaluate(()=>changes.at(-1)),['host.environment_add',{name,hops:[{kind:'ssh',host:'sam@devbox'}]}]);
  } else {
    await take.press('Enter');
    await card(p,LOCAL_TARGET).waitFor();
    await remote.waitFor({state:'detached'});
    assert.equal(await p.evaluate(()=>changes.at(-1)[1].target),ENV_DEVBOX);
  }
}
async function unavailable(p) {
  await card(p,ENV_DEVBOX).click();
  const chip = p.locator('.pm-record .surface-chip').first();
  await chip.focus();
  await p.keyboard.press('ArrowDown');
  await p.getByRole('menu').waitFor();
  await escape(p);
  await focused(p,'.surface-chip');
  await p.keyboard.press('ArrowDown');
  await p.getByRole('menu').waitFor();
  await p.evaluate(()=>__placesFixture.lose());
  await p.locator('.pm-head').getByText('Reconnecting').waitFor();
  await p.getByRole('menu').waitFor({state:'detached'});
  assert.equal(await p.locator('.pm-detail :enabled').count(),1);
  await escape(p);
  await focused(p,'[data-machine="'+ENV_DEVBOX+'"]');
  assert.equal(await p.locator('.pm-waiting').count(),0);
  assert.equal(await p.locator('.pm-plane > svg path[stroke-dasharray]').count(),1);
  await button(p,'Add machine').click();
  const pool = p.locator('.pm-pick');
  assert.equal(await pool.first().isDisabled(),true);
  await p.getByText('Connection refused.').waitFor();
  assert.match(await pool.first().innerText(),/Offline/);
  assert.equal(await pool.nth(1).getAttribute('aria-pressed'),'true');
  await fits(p,undefined,['Connection refused.']);
  await shot(p,'offline-pool','.pm-detail',404);
}

module.exports = {scene};
if (require.main===module) main().catch(e=>{ console.error(e); process.exitCode=1; });

async function proof(p,name) {
  fs.mkdirSync('output/add-machine',{recursive:true});
  await p.mouse.move(0,0);
  await p.evaluate(()=>document.fonts.ready);
  await p.locator('.pm').screenshot({animations:'disabled',path:'output/add-machine/'+name+'.png'});
}
async function member(p) {
  const calls=()=>p.evaluate(()=>changes.filter(([n])=>n==='host.environment_connect').map(([,args])=>args));
  await card(p,ENV_UBUNTU).getByText('Connecting').waitFor();
  await card(p,ENV_UBUNTU).click();
  await p.locator('.pm-head').getByText('Connecting').waitFor();
  assert.deepEqual(await calls(),[{target:ENV_UBUNTU,background:true}]);
  await p.evaluate(target=>__fake.emit({target,generation:1,attempt:'offer-1',phase:'failed',code:'denied'},'environment_progress'),ENV_UBUNTU);
  await p.getByText('Sign-in to Ubuntu was refused.').waitFor();
  await button(p,'Connect to Ubuntu').click();
  await escape(p);
  await card(p,ENV_UBUNTU).getByText('Connecting').waitFor();
  assert.deepEqual((await calls()).map(a=>a.asked),[undefined,true]);
}
async function choices(p) {
  const connect = () => p.evaluate(()=>changes.filter(([name])=>name==='host.environment_connect').map(([,args])=>args));
  const row = p.locator('.pm-pick').first();
  const emit = (event,data) => p.evaluate(([event,payload])=>__fake.emit({...payload,attempt:'offer-'+changes.length},event),
    [event,{target:ENV_UBUNTU,generation:1,...data}]);
  assert.deepEqual(await connect(),[]);
  await button(p,'Add machine').click();
  await focused(p,'.pm-back');
  await row.getByText(/Connecting/).waitFor();
  await p.getByText(/Removing Align52 from staging/).waitFor();
  await p.getByText(/what was removed is not known/).waitFor();
  await button(p,'Connect to archive').waitFor();
  assert.deepEqual(await connect(),[{target:ENV_UBUNTU,background:true}]);
  await proof(p,'connecting');
  await p.evaluate(()=>{window.rowPaints=[];});
  await emit('environment_prompt',{prompt:'host',kind:'host_key',label:'SHA256:example'});
  await button(p,'Trust buildbox and connect').waitFor();
  await focused(p,'.pm-back');
  await proof(p,'host-key');
  await button(p,'Trust buildbox and connect').click();
  await p.waitForFunction(()=>!!window.answer);
  assert.deepEqual(await p.evaluate(()=>window.answer),[ENV_UBUNTU,'host','yes']);
  await emit('environment_progress',{phase:'failed',code:'denied'});
  await p.getByText('Sign-in to buildbox was refused.').waitFor();
  const paints=await p.evaluate(()=>[...new Set(rowPaints)]);
  assert.deepEqual(paints,[ENV_UBUNTU],'only the row with the challenge or refusal renders');
  assert.equal((await connect()).length,1);
  await proof(p,'refused');
  await button(p,'Connect to buildbox').click();
  await row.getByText(/Connecting/).waitFor();
  assert.deepEqual((await connect())[1],{target:ENV_UBUNTU,asked:true,background:true});
  await emit('environment_prompt',{prompt:'pw',kind:'password',label:'Password'});
  await p.locator('.rt-prompt input').waitFor();
  assert.ok(!await p.locator('.rt-prompt input:focus').count());
  await proof(p,'password');
  await emit('environment_progress',{phase:'failed',code:'timeout'});
  await button(p,'Connect to buildbox').waitFor();
  await escape(p);
  await button(p,'Add machine').click();
  await row.getByText(/Connecting/).waitFor();
  await emit('environment_progress',{phase:'ready'});
  await emit('environment_back',{});
  await p.locator('.pm-pick:enabled[aria-pressed=true]').first().waitFor();
  assert.ok(await row.isEnabled());
  assert.equal((await connect()).length,3);
  assert.ok((await connect()).every(r=>r.target===ENV_UBUNTU));
  await proof(p,'connected');
}

async function last(p) {
  const width = p.viewportSize().width;
  await button(p,'Add machine').click();
  await button(p,'New folder').click();
  const field = p.getByRole('textbox',{name:'New folder path'});
  await field.fill('~/projects/demo');
  await field.press('Enter');
  await focused(p,'.pm-finish button');
  await step(p,'Enter','[data-machine="'+ENV_UBUNTU+'"]');
  await proof(p,'added-'+width);
  await step(p,'Enter','.pm-back');
  await p.locator('.pm-crumb').getByText('Ubuntu',{exact:true}).waitFor();
  await escape(p);
  await focused(p,'[data-machine="'+ENV_UBUNTU+'"]');
  await button(p,'Add machine').click();
  await p.locator('.pm-empty',{hasText:'All environments in this project'}).waitFor();
  assert.equal(await p.locator('.pm-empty button').count(),1);
  await fits(p);
  await proof(p,'all-in-project-'+width);
  await button(p,'Add environment').click();
  await button(p,'Cancel').click();
  await focused(p,'.pm-empty button');
  await enter(p);
  await button(p,'Enter SSH address').click();
  await p.locator('.env-ssh-input').fill('sam@newbox');
  await proof(p,'add-environment-'+width);
  await button(p,'Add SSH host').click();
  await p.locator('.pm-pick',{hasText:'newbox'}).getByText(/Connecting/).waitFor();
  assert.deepEqual(await p.evaluate(()=>changes.at(-1)),['host.environment_connect',{target:ENV_API_DEV,background:true}]);
  await proof(p,'new-environment-'+width);
  await escape(p);
  await focused(p,'[data-machine=add]');
}
