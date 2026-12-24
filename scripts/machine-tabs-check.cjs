// node scripts/machine-tabs-check.cjs --chromium | --webkit
// Set ALIGN52_MACHINES_PICTURES to the proposal's pictures directory for the 2x pairs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { agentKey, agentNames, chooseAgent } = require('./composer-foot.cjs');
const { serve, open, workspaceReady, emptyBoard } = require('./motion-pages.cjs');
const { LOCAL_TARGET, PROJ_ID, TERM_LOCAL, ENV_DEVBOX, ENV_TEST_RUN } = require('./remote-r3-check.cjs');
const { placesFixture, BENCH:benchId, LOOM, example, id:uid } = require('./fixtures/places.cjs');
const shots = path.resolve('output/shots');
const refs = process.env.ALIGN52_MACHINES_PICTURES;
const folder = '/Users/sam/projects/tapped', bench = '/home/sam/experiments/tapped-bench';
const remoteFolder = '/home/sam/projects/tapped', remoteId = PROJ_ID;
const hello = uid(204), frame = uid(202), shell = uid(205);
const benchRef = {target:ENV_DEVBOX,project_id:benchId};
const pass = label => console.log('PASS', label);
const tab = id => '.tab[data-id="' + id + '"]';
const front = p => p.locator('.pane.focus .tabw.on .lbl').first().textContent();
const focused = (p, s) => p.waitForFunction(s => document.activeElement.matches(s), s);
const key = (p, k) => p.keyboard.press('Meta+' + k);
const point = (p, s) => p.locator(s).first().click({position:{x:42,y:16}});
const pane = (id, tabs, active = tabs[0]) => ({id,tabs,active});
const tree = (tree,selected = tree.id,boardHidden = false) => ({tree, selected,boardHidden,background:[],sizes:{}});
function scene(kind, feed, saved) {
  return placesFixture(kind === 'local' ? 'one' : 'work', {projectFixture:feed, configure({local,dev,group,main,config}) {
    if (kind === 'work') local.prefs.push({id:'terminal_size',value:12,rev:1});
    if (kind !== 'work') {
      dev.screens[hello] = '';
      local.terminals = local.terminals.filter(t=>t.id!==frame);
      local.sessions = local.sessions.filter(s=>s.terminal_id!==frame);
      local.screens[TERM_LOCAL] = example + '\n> ';
    }
    if (['empty','starting'].includes(kind)) {
      local.terminals = []; local.sessions = [];
    }
    if (kind === 'empty') dev.terminals = dev.terminals.filter(t=>t.id!==shell);
    if (kind === 'checkout') {
      group.members = group.members.filter(m=>m.target===LOCAL_TARGET);
      config.environments = [];
      const checkout = '/Users/sam/experiments/tapped-bench';
      local.projects.push({...main,id:uid(118),name:'tapped-bench',folder:checkout});
      group.members.push({target:LOCAL_TARGET,project_id:uid(118),checkout});
    }
    const ids = local.terminals.filter(t=>t.project_id===PROJ_ID).map(t=>t.id);
    const layout = tree(pane('p1',['project',...ids],ids[0] ?? 'project'));
    if (kind === 'resume') {
      layout.tree = pane('p1',['project',TERM_LOCAL,shell],shell);
      layout.places = {[shell]:{...benchRef,checkout:bench}};
    }
    local.layouts = [{id:PROJ_ID,rev:1,tree:saved ?? layout}];
  }});
}

function boardFeed() {
  let index = {version:'1',areas:[],pages:[],notes:[]};
  const parked = new Set();
  async function rpc(name,args) {
    if (name !== 'pages.list') return null;
    if (args.since !== index.version) return index;
    return new Promise(resolve => parked.add(resolve));
  }
  rpc.calls = [...emptyBoard.calls, 'pages.content'];
  rpc.update = (...names) => {
    const pages = names.map(name => ({name,title:name,form:'html',files:[],maker:{agent:'claude'},
      time:20,generation:name+index.version,version:index.version,state:'draft',pieces:[],threads:[],anchors:[]}));
    index = {...index,pages,version:String(Number(index.version)+1)};
    for (const resolve of parked) resolve(index);
    parked.clear();
  };
  return rpc;
}

async function shot(p, name, height, width) {
  await p.evaluate(()=>document.fonts.ready);
  const main = await p.locator('.main').boundingBox();
  if (['hide','hidden','arrival'].includes(name)) {
    const split = await p.getByRole('button',{name:'Split right',exact:true}).boundingBox();
    width = Math.ceil(split.x + split.width - main.x + 4);
  }
  const clip = {...main,width:width ?? main.width,height:height ?? main.height};
  const actual = await p.screenshot({clip,animations:'disabled',caret:'hide'});
  const file = path.join(shots,engine.name()+'-'+name+'-2x.png');
  fs.writeFileSync(path.join(shots,engine.name()+'-tabs-'+name+'.png'),actual);
  const reference = name === 'sandbox' ? 'bench' : name;
  if (!refs || !fs.existsSync(path.join(refs,reference+'.png'))) return;
  const ref = fs.readFileSync(path.join(refs,reference+'.png'));
  const result = await p.evaluate(async ([a,b])=>{
    async function read(data) {
      const img = new Image();
      img.src = 'data:image/png;base64,' + data;
      await img.decode();
      return img;
    }
    const [left,right] = await Promise.all([read(a),read(b)]);
    const canvas = document.createElement('canvas');
    const w = left.width;
    canvas.width = w+24+right.width;
    canvas.height = Math.max(left.height,right.height+16);
    const c = canvas.getContext('2d');
    c.fillStyle='#26272b';
    c.fillRect(0,0,canvas.width,canvas.height);
    c.drawImage(left,0,0);
    c.drawImage(right,w+16,8);
    return canvas.toDataURL().split(',')[1];
  },[ref.toString('base64'),actual.toString('base64')]);
  fs.writeFileSync(file,Buffer.from(result,'base64'));
}

async function visit(browser,url,kind,run,saved) {
  const feed=boardFeed();
  const width = kind === 'work' ? 1045 : ['local','starting'].includes(kind) ? 1220 : kind === 'hiding' ? 890 : 870;
  const p = await open(browser,{url,...scene(kind,feed,saved),viewport:{width,height:498},dpr:2,
    system:kind === 'windows' ? 'windows' : undefined});
  p.setDefaultTimeout(7500);
  try {
    await workspaceReady(p);
    await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.locator(saved ? '.board-key' : tab('project')).waitFor();
    if (!['local','checkout'].includes(kind)) await p.waitForFunction(id=>__ws.records.forTarget(id).terminals.size>0,ENV_DEVBOX);
    const result = await run(p,feed);
    assert.deepEqual(p.errors,[]);
    return result;
  } catch(e) {
    console.error(kind,p.errors,await p.evaluate(()=>({head:document.querySelector('.bar')?.innerText,
      tabs:document.querySelector('.tabs')?.innerText, focus:document.activeElement?.outerHTML.slice(0,130),starts})));
    throw e;
  } finally { await p.context().close(); }
}

async function set(p,l) {
  await p.evaluate(({project,l,hello,target})=>{
    __ws.envStore.tabTarget.set(hello,target);
    __ws.setLayout(project,__ws.L.normalize(l));
  },{project:PROJ_ID,l,hello,target:ENV_DEVBOX});
  await p.evaluate(()=>document.fonts.ready);
}

async function working(p) {
  const first = pane('p1',['project',TERM_LOCAL,frame],TERM_LOCAL), second = pane('p2',[hello]);
  await set(p,tree({id:'s',axis:'x',ratio:50,first,second},'p2'));
  await p.waitForFunction(()=>document.querySelector('.project-label .machine')?.textContent==='devbox');
  assert.equal(await p.locator(tab(hello)+' .machine').innerText(),'devbox');
  assert.equal(await p.locator(tab(TERM_LOCAL)+' .machine').count(),0);
  assert.equal(await p.locator('.project-label .path').innerText(),'~/projects/tapped');
  await p.waitForFunction(id=>__ws.text(id)?.includes('working tree is clean'),hello);
  await shot(p,'work',292);
  await point(p,tab(frame));
  assert.equal(await p.locator('.project-label .machine').innerText(),'This computer');
  await point(p,tab(hello));
  assert.deepEqual(await p.evaluate(()=>__ws.placeInFocus()),{target:ENV_DEVBOX,project_id:remoteId,checkout:remoteFolder});
  await p.evaluate(({target,hello})=>{
    const rows = __ws.records.forTarget(target);
    rows.terminals.get(hello).cwd = '/tmp/not-a-checkout';
    rows.sessions.values().next().value.cwd = '/tmp/not-a-checkout';
  },{target:ENV_DEVBOX,hello});
  assert.equal(await p.evaluate(()=>__ws.placeInFocus().checkout),remoteFolder);
  await point(p,tab('project'));
  assert.deepEqual(await p.evaluate(()=>__ws.placeInFocus()),{target:LOCAL_TARGET,project_id:PROJ_ID,checkout:folder});
  pass('work, session marks, pane focus and Project');
  await p.setViewportSize({width:760,height:560});
  await p.evaluate(({project,target,hello})=>{
    const env=__ws.envStore.environmentById(target);
    env.name='abcdefghijkl';
    const slice=__ws.records.forTarget(target);
    const tabs=[];
    const cwd='/home/sam/'+'very-long-folder/'.repeat(10)+'tapped-bench';
    const projectRow=[...slice.projects.values()][0];
    slice.projects.set(projectRow.id,{...projectRow,folder:cwd});

    for (let i=0;i<8;i++) {
      const id=crypto.randomUUID();
      __ws.envStore.tabTarget.set(id,target);
      slice.terminals.set(id,{...slice.terminals.get(hello),id,title:'bash '+i,cwd});
      tabs.push(id);
    }
    const l=structuredClone(__ws.layout(project));
    for(const id of tabs) l.tree.second.tabs.push(id);
    __ws.setLayout(project,__ws.L.open(l,tabs.at(-1)));
    window.nextHeadPath = () => new Promise(resolve=>requestAnimationFrame(()=>{
      const row=document.querySelector('.project-label .path');
      resolve({text:row.innerText,fits:row.clientWidth>0 && row.scrollWidth<=row.clientWidth+1});
    }));
    window.firstTabPath = window.nextHeadPath();
  },{project:PROJ_ID,hello,target:ENV_DEVBOX});
  const checkStrip = async () => {
    const data=await p.evaluate(()=>{
      const pane=document.querySelector('.pane.focus'), strip=pane.querySelector('.tab-strip'), box=strip.getBoundingClientRect();
      const active=strip.querySelector('.tabw.on'), r=active.getBoundingClientRect(), name=active.querySelector('.machine');
      const add=pane.querySelector('.tab-add').getBoundingClientRect();
      return {within:r.left>=box.left-1 && r.right<=box.right+1 && Math.abs(add.left-box.right)<1,
        full:name.scrollWidth<=name.clientWidth+1,word:name.innerText,over:strip.scrollWidth>strip.clientWidth};
    });
    assert.deepEqual(data,{within:true,full:true,word:'abcdefghijkl',over:true});
  };
  await checkStrip();
  const path = p.locator('.project-label .path');
  const suffix = /^…(\/very-long-folder)*\/tapped-bench$/;
  assert.match(await path.innerText(),suffix);
  const firstTab=await p.evaluate(()=>window.firstTabPath);
  assert.match(firstTab.text,suffix,'first frame of the selected tab');
  assert(firstTab.fits);
  for (const selector of ['.project-label','.project-label .machine','.project-label .path','.bar-r']) {
    assert(await p.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth+1),selector);
  }
  await p.mouse.move(0,0);
  await shot(p,'crowded',172);
  // Allow for WebKit's wider text in Chromium. With the sidebar at its
  // widest, first leave room for just the leaf, then take that room away.
  const wider = engine.name()==='chromium' && await p.addStyleTag({content:await p.evaluate(()=>
    ['.project-label .machine-name','.project-label .path'].map(selector=>
      selector+'{font-size:'+parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)*1.05+'px}'
    ).join('\n'))});
  await p.setViewportSize({width:1000,height:560});
  await p.locator('.side-edge').press('End');
  await p.waitForFunction(()=>document.querySelector('.project-label .path').innerText==='…/tapped-bench');
  await shot(p,'crowded-leaf',100);
  await p.setViewportSize({width:800,height:560});
  await p.waitForFunction(()=>document.querySelector('.project-label .path').innerText==='');
  assert(await p.locator('.project-label .machine-name').isVisible());
  assert.equal(await p.locator('.project-label .machine-name').innerText(),'abcdefghijkl');
  // Folding the sidebar restores the space without changing the address.
  // Sample before paint, not after a second frame from ResizeObserver.
  await p.evaluate(()=>{
    window.firstFoldPath = new Promise(resolve=>
      addEventListener('resize',()=>resolve(window.nextHeadPath()),{once:true}));
  });
  await p.setViewportSize({width:760,height:560});
  const firstFrame=await p.evaluate(()=>window.firstFoldPath);
  assert.match(firstFrame.text,suffix,'first frame after the sidebar folds');
  assert(firstFrame.fits);
  await shot(p,'crowded-fold',100);
  if (wider) await wider.evaluate(el=>el.remove());
  await p.locator('.pane.focus .tabw.on .tab').focus();
  await p.keyboard.press('ArrowLeft');
  await checkStrip();
  await p.locator('.place-key').focus();
  assert.match(await p.locator('.place-key').getAttribute('title'),/tapped-bench$/);
  await p.evaluate(target=>{ __ws.envStore.onLost({target,generation:1,code:'disconnected'}); __ws.redraw(); },ENV_DEVBOX);
  await p.waitForFunction(()=>!document.querySelector('.pane.focus .tab-add'));
  await key(p,'t');
  assert.deepEqual(await p.evaluate(()=>starts),[]);
  pass('760px, 12 letters, long path, crowded strip, keyboard reveal and cut-off machine');
}

async function starting(p) {
  const l = tree(pane('p1',[hello]));
  l.windows = { board: { tree:pane('board',['project']),selected:'board' } };
  await set(p,l);
  const add=p.locator('.tab-add');
  await add.hover();
  const tip=p.locator('.quick-hint:popover-open');
  await tip.waitFor();
  assert.equal(await tip.textContent(),'New terminal on devbox⌘TRight click for agents');
  await shot(p,'hover',140,516);
  await add.click();
  await p.waitForFunction(()=>starts.length===1 && document.querySelector('.tabw.on .lbl')?.textContent==='bash');
  assert.equal(await p.locator('.command-menu').count(),0);
  await p.mouse.move(0,0);
  await shot(p,'click',140,516);
  await key(p,'t');
  await p.waitForFunction(()=>starts.length===2);
  assert.deepEqual(await p.evaluate(()=>starts),Array(2).fill({target:ENV_DEVBOX,project:remoteId}));
  pass('hover, click and ⌘T start in devbox');
  await p.evaluate(target=>__ws.records.forTarget(target).agents.delete('claude'),ENV_DEVBOX);
  await add.focus();
  await p.keyboard.press('Shift+F10');
  const menu=p.locator('.command-menu');
  assert.deepEqual(await menu.locator('button>span').allTextContents(),['New terminal','New Codex session']);
  await p.keyboard.press('End');
  await p.keyboard.press('Enter');
  await agentKey(p).waitFor();
  assert.equal(await agentKey(p).textContent(),'Codex');
  assert.equal(await p.evaluate(()=>starts.length),2);
  await key(p,'Enter');
  await p.waitForFunction(()=>starts.length===3);
  assert.deepEqual(await p.evaluate(()=>starts.at(-1)),{target:ENV_DEVBOX,project:remoteId,agent:'codex'});
  assert.equal(await front(p),'Bench task');
  const routed = await p.evaluate(()=>__ws.layout(__ws.ui.view).places);
  assert.deepEqual(Object.values(routed),Array(3).fill({target:ENV_DEVBOX,project_id:remoteId,checkout:remoteFolder}));
  pass('filtered secondary agent inventory and launch destination');
}

async function local(p) {
  assert.equal(await p.locator('.place-key,.project-label .path').count(),0);
  const add=p.locator('.tab-add'), menu=p.locator('.command-menu');
  await add.hover();
  assert.equal(await p.locator('.quick-hint:popover-open b').textContent(),'New terminal on This computer');
  await add.click({button:'right'});
  await menu.waitFor();
  assert.deepEqual(await menu.locator('button>span').allTextContents(),['New terminal','New Claude Code session','New Codex session']);
  assert.equal(await menu.locator('button>span svg').count(),3);
  assert.equal(await menu.locator('kbd').textContent(),'⌘T');
  await shot(p,'context',176,432);
  const bounds = await menu.boundingBox();
  await p.keyboard.press('ArrowDown');
  assert.deepEqual(await menu.boundingBox(),bounds);
  await p.keyboard.press('Escape');
  for (const k of ['Shift+F10','ContextMenu']) {
    await add.focus();
    await p.keyboard.press(k);
    await menu.waitFor();
    await p.keyboard.press('Escape');
    await focused(p,'.tab-add');
  }
  await key(p,'t');
  await p.waitForFunction(()=>__fake.sizes.some(s=>s.call==='terminal.open'));
  assert.equal(await p.locator('.command-menu').count(),0);
  pass('one computer, marked stable menu, right click, menu key, Shift F10, return focus and ⌘T');
}

async function windows(p) {
  const view = async text => {
    await p.locator('#menu-button').click();
    await p.getByRole('menuitem',{name:'View',exact:true}).click();
    const item = p.getByRole('menuitem',{name:new RegExp('^'+text)});
    assert.equal(await item.locator('kbd').textContent(),'Ctrl+Shift+U');
    await item.click();
  };
  await view('Show the board tab');
  assert.equal(await front(p),'Project');
  await view('Hide the board tab');
  await p.locator('.board-key').waitFor();
  assert.equal(await front(p),'Usage rows');
  await view('Show the board tab');
  assert.equal(await front(p),'Project');
  pass('Windows View names the available board action with its own shortcut');
}

async function hiding(p,feed) {
  const board=p.locator(tab('project')), restore=p.locator('.board-key');
  await board.click({button:'right',position:{x:52,y:16}});
  const menu = p.locator('.command-menu');
  assert.deepEqual(await menu.locator('button').allTextContents(),['Hide the board tab⌘U']);
  await shot(p,'hide',126);
  await p.keyboard.press('Enter');
  await restore.waitFor();
  await p.mouse.move(0,0);
  await shot(p,'hidden',126);
  assert.equal(await front(p),'Usage rows');
  await p.waitForFunction(()=>localStorage.getItem('align52.boardSeen.'+__ws.ui.view)!==null);
  feed.update('usage');
  await p.waitForFunction(()=>document.querySelector('.board-key b')?.textContent==='1');
  feed.update('usage','frames');
  await p.waitForFunction(()=>document.querySelector('.board-key b')?.textContent==='2');
  await shot(p,'arrival',126);
  assert.equal(await restore.locator('svg.pane-attn-c').count(),4);
  assert.equal(await board.count(),0);
  assert.equal(await front(p),'Usage rows');
  const saved = await p.evaluate(()=>__fake.puts.filter(x=>x.c==='layouts').at(-1).patch.tree);
  assert.equal(saved.boardHidden,true);
  await restore.click();
  await board.waitFor();
  assert.equal(await front(p),'Project');
  await p.waitForFunction(()=>Object.keys(JSON.parse(localStorage.getItem('align52.boardSeen.'+__ws.ui.view))).length===2);
  await key(p,'u');
  await restore.waitFor();
  assert.equal(await restore.locator('b').count(),0);
  await p.locator('[data-workspace="'+PROJ_ID+'"] .name').click();
  assert.equal(await front(p),'Project');
  await point(p,tab(TERM_LOCAL));
  await key(p,'u');
  assert.equal(await front(p),'Project');
  await key(p,'u');
  await restore.waitFor();
  await key(p,'u');
  assert.equal(await front(p),'Project');
  pass('hide, new and renewed pages, clear on sight, Board, project name, ⌘U');
  return saved;
}

async function restart(p) {
  assert.equal(await p.locator(tab('project')).count(),0);
  assert.equal(await front(p),'Usage rows');
  await p.locator('[data-workspace="'+LOOM+'"] .name').click();
  await p.locator(tab('project')).waitFor();
  assert.equal(await p.locator('.board-key').count(),0);
  await point(p,tab('project'));
  assert.equal(await p.locator('.project-label b').innerText(),'loom');
  await p.locator('[data-workspace="'+PROJ_ID+'"] .name').click();
  assert.equal(await front(p),'Project');
  pass('reopen the saved layout, isolate loom and return through the sidebar');
}

async function empty(p) {
  await set(p,tree(pane('p1',['project',hello],hello)));
  await p.evaluate(ref=>__ws.openEmptyTab(ref),benchRef);
  await agentKey(p).hover();
  assert.equal(await front(p),'New');
  assert.equal(await p.locator('.new-tab .machine').count(),0);
  assert.equal(await p.locator('.draft-head .place-key .path').innerText(),'~/experiments/tapped-bench');
  assert.deepEqual(await agentNames(p),['Claude Code','Codex']);
  assert.equal(await p.locator('.tide-room').evaluate(e=>e.getAnimations({subtree:true}).length),0);
  await shot(p,'bench');
  await key(p,'w');
  assert.equal(await front(p),'hello');
  await p.evaluate(ref=>__ws.openEmptyTab(ref),benchRef);
  await p.evaluate(target=>__ws.envStore.onLost({target,generation:1,code:'disconnected'}),ENV_DEVBOX);
  await p.locator('.draft-head .place-key').getByText('Offline',{exact:true}).waitFor();
  await p.locator('.session-status').getByText('devbox could not be reached.',{exact:true}).waitFor();
  await p.getByRole('button',{name:'Connect to devbox',exact:true}).waitFor();
  // The last choice stays in sight and nothing in the foot can be used: no other agent, no effort, no Start.
  assert.equal(await agentKey(p).textContent(),'Claude Code');
  assert.equal(await p.locator('.composer-foot :is(button:enabled,[role=slider]:not([inert]),.start-slot button)').count(),0);
  await shot(p,'bench-offline');
  await key(p,'t');
  assert.deepEqual(await p.evaluate(()=>starts),[]);
  await p.evaluate(target=>__ws.envStore.onBack({target,generation:2}),ENV_DEVBOX);
  await p.waitForFunction(()=>document.querySelector('.composer-foot [aria-label=Agent]:enabled'));
  assert.deepEqual(await agentNames(p),['Claude Code','Codex']);
  await agentKey(p).focus();
  await p.keyboard.press('Enter');
  await p.locator('.draft-agents [aria-checked=true]:focus').waitFor();
  await p.keyboard.press('Enter');
  await key(p,'Enter');
  await p.waitForFunction(()=>starts.length>0);
  assert.deepEqual(await p.evaluate(()=>starts[0]),{target:ENV_DEVBOX,project:benchId,agent:'claude'});
  assert.equal(await p.locator('.new-tab').count(),0);
  assert.equal(await front(p),'Bench task');
  pass('empty bench, reduced motion, close, outage, return, remote Claude Code and New replacement');
  await key(p,'t');
  await p.waitForFunction(()=>starts.length===2);
  assert.deepEqual(await p.evaluate(()=>starts[1]),{target:ENV_DEVBOX,project:benchId});
  assert.equal(await p.locator('.project-label .path').innerText(),'~/experiments/tapped-bench');
  pass('⌘T follows the new session to its own folder on the same machine');
}

async function sandbox(p) {
  const box = {target:ENV_TEST_RUN, project_id:PROJ_ID};
  await p.waitForFunction(ref=>__ws.workspacePlaces().find(ref)?.live,box);
  // A running sandbox can be rediscovered from its service before it has a saved tab.
  const upgrade = uid(206);
  await set(p,tree(pane('p1',['project',TERM_LOCAL,upgrade],upgrade)));
  assert.deepEqual(await p.evaluate(()=>__ws.placeInFocus()),{...box,checkout:'/work'});
  // A sandbox notice can take the label's place in the tab.
  const sandboxTab = p.locator('.tabw').filter({has:p.locator(tab(upgrade))});
  assert.match(await sandboxTab.innerText(),/try upgrade\s+devbox/);
  await point(p,tab(TERM_LOCAL));
  await p.evaluate(ref=>__ws.openEmptyTab(ref),box);
  assert.deepEqual(await p.evaluate(()=>__ws.placeInFocus()),{...box,checkout:'/work'});
  assert.equal(await p.locator('.bar .machine').innerText(),'devbox');
  await p.locator('.sb-image-chip').waitFor();
  assert.equal(await p.locator('.new-tab .machine').count(),0);
  await agentKey(p).hover();
  assert.ok(await sandboxTab.locator('.tab-dock .lbl').evaluate(e=>e.scrollWidth<=e.clientWidth+1),
    'the complete session title fits beside the sandbox key');
  await shot(p,'sandbox');
  await chooseAgent(p,'Codex');
  await key(p,'Enter');
  await p.waitForFunction(()=>starts.length===1 && !document.querySelector('.new-tab'));
  assert.deepEqual(await p.evaluate(()=>starts[0]),{target:ENV_TEST_RUN,project:PROJ_ID,agent:'codex'});
  assert.equal(await p.evaluate(()=>__ws.workspacePlaces().read().machines[1].lastPlace.sandbox),true);
  await p.locator('.tab-add').click();
  await p.waitForFunction(()=>starts.length===2);
  assert.deepEqual(await p.evaluate(()=>starts[1]),{target:ENV_TEST_RUN,project:PROJ_ID});
  await key(p,'t');
  await p.waitForFunction(()=>starts.length===3);
  assert.deepEqual(await p.evaluate(()=>starts[2]),{target:ENV_TEST_RUN,project:PROJ_ID});
  await p.locator('.tab-add').click({button:'right'});
  await p.getByRole('menuitem',{name:'New Claude Code session'}).click();
  await agentKey(p).waitFor();
  assert.equal(await agentKey(p).textContent(),'Claude Code');
  await key(p,'Enter');
  await p.waitForFunction(()=>starts.length===4);
  assert.deepEqual(await p.evaluate(()=>starts[3]),{target:ENV_TEST_RUN,project:PROJ_ID,agent:'claude'});
  await p.evaluate(target=>{ __ws.envStore.onLost({target,generation:1,code:'sleep'}); __ws.redraw(); },ENV_DEVBOX);
  await p.waitForFunction(()=>!document.querySelector('.tab-add'));
  await key(p,'t');
  assert.equal(await p.evaluate(()=>starts.length),4);
  pass('sandbox service, separate launch identities, empty Codex, plus, shortcut, menu and parent outage');
}

async function last(p) {
  const board = p.locator(tab('project'));
  await board.focus();
  await p.keyboard.press('Shift+F10');
  await p.keyboard.press('Escape');
  await focused(p,tab('project'));
  await p.keyboard.press('ContextMenu');
  await p.keyboard.press('Enter');
  await p.locator('.board-key').waitFor();
  await p.evaluate(id=>{
    __ws.records.agents.clear();
    __fake.push({t:'change',rev:__fake.nextRev(),sets:[{c:'terminals',del:[id]}]});
  },TERM_LOCAL);
  await p.locator('.new-tab').waitFor();
  assert.equal(await agentKey(p).count(),0);
  await p.locator('.tab-add').waitFor();
  await key(p,'t');
  await p.waitForFunction(()=>!document.querySelector('.new-tab'));
  assert.equal(await p.locator('.tabw').count(),1);
  pass('board keyboard menu, last session with board hidden, no agents and keyboard terminal');
}

async function resume(p) {
  await p.waitForFunction(()=>document.querySelector('.pane.focus .tabw.on .lbl')?.textContent==='bash');
  assert.deepEqual(await p.evaluate(()=>__ws.placeInFocus()),{...benchRef,checkout:bench});
  assert.equal(await p.evaluate(id=>__fake.sizes.some(s=>s.id===id),shell),false);
  await key(p,'t');
  await p.waitForFunction(()=>starts.length===1);
  assert.deepEqual(await p.evaluate(()=>starts[0]),{target:ENV_DEVBOX,project:benchId});
  pass('saved remote tab waits for its own records and starts on its own machine');
}

async function checkout(p) {
  const localBench = '/Users/sam/experiments/tapped-bench';
  await p.locator('.place-key').click();
  assert.equal(await p.locator('.machine-line,.place-steps').count(),0);
  assert.deepEqual(await p.locator('.places-menu .path').allInnerTexts(),['~/projects/tapped','~/experiments/tapped-bench']);
  await p.keyboard.press('Escape');
  await p.evaluate(ref=>__ws.openEmptyTab(ref),{target:LOCAL_TARGET,project_id:benchId});
  assert.equal(await p.locator('.new-tab').count(),0);
  await p.evaluate(ref=>__ws.openEmptyTab(ref),{target:LOCAL_TARGET,project_id:uid(118)});
  await key(p,'t');
  await p.waitForFunction(()=>__fake.sizes.some(s=>s.id===__ws.current()?.id && s.start));
  assert.equal(await p.evaluate(()=>__fake.sizes.find(s=>s.id===__ws.current().id).start.project),uid(118));
  await p.evaluate(({project,cwd})=>{
    const id=__ws.current().id, rev=__fake.nextRev();
    __fake.push({t:'change',rev,sets:[{c:'terminals',put:[{...__fake.records.terminals[0],project_id:project,cwd,rev,id,agent:null,title:'bash'}]}]});
  },{project:uid(118),cwd:localBench});
  assert.equal(await front(p),'bash');
  assert.deepEqual(await p.evaluate(()=>__ws.placeInFocus()),{target:LOCAL_TARGET,project_id:uid(118),checkout:localBench});
  assert.equal(await p.evaluate(id=>__ws.L.tabs(__ws.layout(id)).includes(__ws.current().id),uid(118)),false);
  assert.equal(await p.locator('.new-tab').count(),0);
  assert.deepEqual(await p.locator('.folder-word').allTextContents(),['tapped','tapped-bench']);
  pass('a second laptop folder starts in this project and has one tab');
}

async function vacant(p) {
  await p.evaluate(ref=>__ws.openEmptyTab(ref),benchRef);
  await point(p,tab(TERM_LOCAL));
  await p.evaluate(id=>__fake.push({t:'change',rev:__fake.nextRev(),sets:[{c:'terminals',del:[id]}]}),TERM_LOCAL);
  await p.locator('.tabw.on.project-tab').waitFor();
  await p.locator('.new-tab .x').click();
  await p.locator('.tabw.on.project-tab').waitFor();
  await key(p,'u');
  await agentKey(p).hover();
  await shot(p,'vacant');
  assert.equal(await front(p),'New');
  assert.equal(await p.locator('.board-key').count(),1);
  assert.equal(await p.locator('.tab-add').count(),1);
  await p.locator('.new-tab .x').click();
  assert.equal(await front(p),'Project');
  await key(p,'u');
  await p.locator('.tab-add').click();
  await p.waitForFunction(()=>!document.querySelector('.new-tab'));
  assert.equal(await p.locator('.tabw').count(),1);
  pass('last session, local vacant tab, close and terminal replacement');
}

async function main() {
  fs.mkdirSync(shots,{recursive:true});
  const server=await serve(path.resolve('ui/dist'));
  const browser=await engine.launch({headless:true});
  try {
    const failures=[];
    for (const [kind,test] of Object.entries({work:working,starting,local,hiding,empty,vacant,sandbox,last,resume,checkout,windows})) {
      try {
        const saved = await visit(browser,server.url,kind,test);
        if (saved) await visit(browser,server.url,'restart',restart,saved);
      }
      catch(e) { failures.push(kind); console.error(kind,e); }
    }
    assert.deepEqual(failures,[]);
  } finally { await browser.close(); await server.close(); }
}
module.exports = {boardFeed,set,tree,pane,hello,remoteId,benchId,bench,remoteFolder,sandbox:ENV_TEST_RUN};
if (require.main === module) main().catch(e=>{console.error(e);process.exitCode=1;});
