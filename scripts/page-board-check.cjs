// Exercise the built workspace and its service. Only terminal streams and native chrome are simulated.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const {temporaryFolder} = require('./test-folder.cjs');
const {pageService} = require('./page-service.cjs');
const {open,serve} = require('./motion-pages.cjs');
const {scene} = require('./instrument-fixtures.cjs');
const {SUPPORTED_AGENTS} = require('../ui/src/pages/person/give.ts');
const {seedPages, boardUsage} = require('./fixtures/twelve-pages.cjs');
async function checkPlacement(core,project) {
  const name='interface/poolside-timer', other=await core.connect();
  const read=async client=>(await client('pages.list',{project_id:project})).pages.find(p=>p.name==='poolside-timer');
  const before=await read(other);
  const place={x:before.place.x+24,y:before.place.y+24};
  await core.rpc('pages.edit',{project_id:project,edit:{kind:'place',name,place}});
  const moved=await read(other);
  assert.deepEqual(moved.place,place);
  assert.equal(moved.version,before.version);
  const {lines}=await other('pages.record',{project_id:project,decisions:false});
  const receipt=lines.find(r=>r.place===name && r.action==='placed');
  assert.ok(receipt?.blocks?.length);
  await other('pages.take_back',{project_id:project,record:receipt.id});
  assert.deepEqual((await read(core.rpc)).place,before.place);
}

async function sendSession(dialog) {
  await dialog.getByRole('button',{name:'Destination'}).click();
  await dialog.locator('[role=menuitemradio]').filter({has:dialog.page().locator('[data-maker=codex]')}).filter({hasNotText:'New session'}).first().click();
  await dialog.locator('[data-rank=primary]').click();
}

async function detachedGives(browser, to, records, project, core, url) {
  const page=await open(browser,{label:'workspace',records,url,query:'?project='+project+'&tab=project',
    inContext:to.context(),projectFixture:await core.connect()});
  try {
    page.setDefaultTimeout(8000);
    const address='interface/poolside-timer';
    const tile=page.locator('[data-board-key="'+address+'"] .kit-tile');
    // A real drag in this window must also move the tile in the other board.
    await to.getByRole('tab',{name:'Project',exact:true}).first().click();
    await to.getByRole('button',{name:'Board',exact:true}).click();
    const selector='[data-board-key="'+address+'"]';
    const original=await to.locator(selector).evaluate(el=>el.style.left);
    await tile.focus();
    const word=tile.locator('.kit-tile-title, .kit-name, h3, strong').first();
    const handle=await word.count() ? word : tile;
    const rect=await handle.boundingBox();
    const x=rect.x+Math.min(18,rect.width/2), y=rect.y+Math.min(12,rect.height/2);
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(x+72,y+24,{steps:5}); await page.mouse.up();
    await to.waitForFunction(({selector,original})=>document.querySelector(selector)?.style.left!==original,{selector,original});
    const {lines}=await core.rpc('pages.record',{project_id:project,decisions:false});
    const movement=lines.find(line=>line.place===address && line.action==='placed');
    assert.ok(movement);
    await core.rpc('pages.take_back',{project_id:project,record:movement.id});
    await to.waitForFunction(({selector,original})=>document.querySelector(selector)?.style.left===original,{selector,original});
    await tile.focus(); await page.keyboard.press('Space');
    await page.getByRole('button',{name:'Send to agent',exact:true}).click();
    const give=page.getByRole('dialog',{name:'Send '+address+' to agent'});
    const transfer=async () => {
      await page.waitForFunction(()=>__fake.shown?.at?.startsWith('person-give:'));
      const key=await page.evaluate(()=>{const key=__fake.shown.at;delete __fake.shown;return key;});
      await to.evaluate(at=>__fake.emit({do:'focus',at}),key);
    };
    const draft=async (term,words) => {
      await to.waitForFunction(({term,words})=>__fake.terminalInput.some(x=>x.term===term && x.text.includes(words)),{term,words});
      const sent=await to.evaluate(({term,words})=>__fake.terminalInput.find(x=>x.term===term && x.text.includes(words)).text,{term,words});
      assert.match(sent,/\r$/);
    };
    await give.getByPlaceholder('Note to the agent').fill('Read this split.');
    await sendSession(give);
    await transfer();
    await draft(records.ids.cues.terminal,address+': Read this split.');
    const newDestination = async (control, sentence, handoff, revision) => {
      await to.evaluate(()=>{delete __fake.sent;});
      await control.getByPlaceholder('Note to the agent').fill(sentence);
      await control.getByRole('button',{name:'Destination'}).click();
      await control.getByRole('menuitemradio',{name:/Codex.*New session/}).click();
      await control.getByRole('button',{name:'Start Codex and send'}).click();
      if(handoff) await handoff();
      await to.waitForFunction(()=>__fake.sent?.text==='' && __fake.sent?.agent==='codex');
      const term=await to.evaluate(({project,source,revision})=>{
        const r=__fake.records, receipt=__fake.sent.id, session=__ws.uuid7(), terminal=__ws.uuid7();
        const sets=[
          ['thoughts',source.thought,{id:receipt,text:'',session_id:session}],
          ['sessions',source.session,{id:session,project_id:project,thought_id:receipt,terminal_id:terminal,state:'idle'}],
          ['terminals',source.terminal,{id:terminal,project_id:project,state:'running'}],
        ].map(([c,id,patch])=>({c,put:[{...r[c].find(row=>row.id===id),...patch,rev:revision}]}));
        __fake.push({t:'change',rev:revision,sets});return terminal;
      },{project,source:records.ids.cues,revision});
      await draft(term,address+': '+sentence);
    };
    await page.getByRole('button',{name:'Send to agent',exact:true}).click();
    await newDestination(give,'Start with this split.',transfer,100001);
    await to.getByRole('tab',{name:'Project',exact:true}).first().click();
    await to.locator(selector+' .kit-tile').focus();
    await to.keyboard.press('Space');
    await to.getByRole('button',{name:'Send to agent',exact:true}).click();
    const local=to.getByRole('dialog',{name:'Send '+address+' to agent'});
    await newDestination(local,'Start here in this window.',null,100002);
  } finally {await page.close();}
}

async function checkPapers(page, width, core, project, take) {
  const button = name => page.getByRole('button',{name,exact:true});
  const port = page.locator('.pb-port'), board = page.locator('.board-plane');
  const paper = page.locator('.person-paper');
  const note = page.getByRole('textbox',{name:'Note',exact:true});
  const title = 'Between sets', body = title + '\nKeep the last split visible while the swimmer rests.';
  const tile = name => page.locator('[data-board-key="'+name+'"]');
  const ground = await port.boundingBox();
  await tile('last-split').locator('iframe').waitFor();
  await tile('recovery').locator('.kit-note-paper').waitFor();
  const first = await tile('last-split').boundingBox(), second = await tile('recovery').boundingBox();
  const wide = ground.width > 1000;
  const spot = wide ? {x:second.x+second.width+64, y:first.y+16} :
    {x:first.x+16, y:first.y+first.height+88};
  await button('Write').click();
  await page.mouse.click(spot.x,spot.y);
  await note.waitFor();
  assert.ok(await note.evaluate(el => el === document.activeElement));
  await note.press('Escape');
  await paper.waitFor({state:'detached'});
  await page.mouse.click(spot.x,spot.y);
  await note.pressSequentially(title);
  await note.press('Enter');
  await note.pressSequentially('Keep the last split visible while the swimmer rests.');
  assert.equal(await note.inputValue(),body);
  const position = await paper.locator('..').evaluate(el => ({x:el.offsetLeft,y:el.offsetTop}));
  assert.equal(await paper.getByLabel('Page name').inputValue(),'between-sets');
  await take(page,'note-typing',width);
  await note.press('Meta+Enter');
  const saved = tile('between-sets');
  await saved.locator('.kit-note-paper').waitFor();
  assert.equal(await saved.locator('.kit-note-paper').textContent(),body);
  assert.equal(await saved.locator('.kit-mark').count(),0);
  assert.equal(await saved.locator('.kit-tile-by').textContent(),'You');
  const read = async () => (await core.rpc('pages.list',{project_id:project})).pages;
  assert.deepEqual((await read()).find(p=>p.name==='between-sets').place,position);
  await take(page,'note-saved',width);
  await saved.locator('.kit-note-paper').click();
  const long = body + '\n\n' + [
    'At the wall, the coach needs one number: the split from the length just finished.',
    'Leave it in view until the next push-off. Keep the rest clock below it.',
    'On the next length, bring the live timer back to the same place.',
  ].join('\n\n');
  await note.fill(long);
  await note.press('Escape');
  await saved.locator('.kit-note-paper[data-overflow]').waitFor();
  await take(page,'note-long',width);
  await button('Select').click();
  await button('Edit name between-sets').click();
  const name = paper.getByLabel('Page name');
  await name.fill('recovery');
  await name.press('Enter');
  await paper.getByRole('alert').waitFor();
  assert.equal(await note.inputValue(),long);
  await name.fill('interval-notes');
  await button('Select').click();
  await tile('interval-notes').locator('.kit-note-paper').waitFor();
  assert.equal(await saved.count(),0);
  assert.equal((await read()).length,3);
  assert.deepEqual((await read()).find(p=>p.name==='interval-notes').place,position);

  await page.mouse.click(wide ? first.x+32 : second.x+16,first.y+first.height+60);
  await button('Draw').click();
  const dialog = page.getByRole('dialog',{name:'Draw sketch'});
  await dialog.waitFor();
  const sketchName = dialog.getByLabel('Sketch name');
  const field = await sketchName.boundingBox();
  for (const label of ['Close without saving', 'Save sketch']) {
    const key = await button(label).boundingBox();
    assert.equal(field.height, key.height, label + ' height at ' + width);
    assert.equal(field.y + field.height / 2, key.y + key.height / 2, label + ' centre at ' + width);
  }
  for (const value of ['', 'Lap rhythm  ', 'W'.repeat(Math.ceil(field.width)), '', 'Lap rhythm']) {
    await sketchName.fill(value);
    const ground = await sketchName.evaluate(input => {
      const style = getComputedStyle(input);
      const box = input.getBoundingClientRect();
      const text = document.createElement('canvas').getContext('2d');
      text.font = style.font;
      const raster = input.parentElement.querySelector('.kit-raster');
      const rect = raster.getBoundingClientRect();
      return {
        start: box.left + parseFloat(style.paddingLeft), end: box.right - parseFloat(style.paddingRight),
        textWidth: text.measureText(input.value).width, left: rect.left, right: rect.right, width: rect.width,
        cell: parseFloat(style.getPropertyValue('--kit-cell')), mask: getComputedStyle(raster).maskImage,
      };
    });
    const afterText = ground.start + ground.textWidth + (value ? ground.cell : 0);
    if (afterText >= ground.end) assert.equal(ground.width, 0);
    else {
      assert.ok(Math.abs(ground.left - afterText) < 1, 'weave follows the text');
      assert.ok(Math.abs(ground.right - ground.end) < 1, 'weave fills the remaining space');
      assert.notEqual(ground.mask, 'none');
    }
  }
  const ink = dialog.getByLabel('Drawing canvas');
  const box = await ink.boundingBox();
  assert.ok(box.width > width*.90 && box.height > 700);
  const point=async (x,y)=>page.mouse.move(box.x+x*box.width,box.y+y*box.height,{steps:5});
  await point(.08,.55);await page.mouse.down();
  for (const [px,py] of [[.18,.52],[.26,.50],[.35,.20],[.39,.18],[.46,.60],[.52,.62],[.58,.51],[.67,.50],[.76,.22],[.80,.21],[.88,.59],[.94,.56]]) await point(px,py);
  await page.mouse.up();
  await take(page,'drawing-surface',width);
  await button('Save sketch').click();
  const sketch = tile('lap-rhythm');
  const path = sketch.frameLocator('iframe').locator('svg.align52-sketch path');
  await path.waitFor();
  const firstPath=await path.getAttribute('d');
  assert.match(firstPath,/Q/);
  const firstRevision=(await read()).find(p=>p.name==='lap-rhythm').version;
  await sketch.locator('.kit-tile').focus(); await page.keyboard.press('Enter');
  assert.equal(await dialog.locator('svg [data-mark]').first().getAttribute('d'),firstPath);
  const hit = await ink.locator('path').evaluate(path=>{
    const point=path.getPointAtLength(path.getTotalLength()/2).matrixTransform(path.getScreenCTM());
    return {x:point.x,y:point.y};
  });
  await button('Eraser').click();await page.mouse.click(hit.x,hit.y);
  assert.equal(await ink.locator('path').count(),0);
  await button('Undo').click();await button('Free line').click();
  await button('Clear').click();
  assert.equal(await ink.locator('path').count(),0);
  await button('Undo').click();
  assert.equal(await ink.locator('path').count(),1);
  await point(.12,.70);await page.mouse.down();await point(.89,.70);await page.mouse.up();
  await button('Save sketch').click();await dialog.waitFor({state:'detached'});
  await sketch.frameLocator('iframe').locator('path').nth(1).waitFor({state:'attached'});
  assert.notEqual((await read()).find(p=>p.name==='lap-rhythm').version,firstRevision);
  await take(page,'saved-drawing',width);
  await sketch.locator('.kit-tile').focus();await page.keyboard.press('Space');
  await button('Delete sketch').waitFor();
  // A plain focus transfer also commits the on-board note.
  await button('Write').click();
  await tile('interval-notes').locator('.kit-note-paper').click();
  await note.fill(body + '\nSaved on blur.');
  await button('Write').focus();
  await tile('interval-notes').getByText(/Saved on blur/).waitFor();
  await button('Draw').click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal((await read()).filter(p=>p.form==='svg').length,1);

}

async function checkBoardActions(page, width, core, project, take, addPage) {
  const button = name=>page.getByRole('button',{name,exact:true});
  const tile = name=>page.locator('[data-board-key="'+name+'"]');
  const port=page.locator('.pb-port'), board=page.locator('.board-plane');
  const first='first-length', second='turn-at-the-wall', third='last-length';
  const position=el=>el.evaluate(n=>[n.offsetLeft,n.offsetTop]);
  const fit=async()=>{await port.focus();await port.press('f');};
  await tile(first).locator('.kit-note-paper').waitFor();
  await fit(); await tile(third).locator('.kit-note-paper').waitFor();
  // Check pointer focus and keyboard focus on the region itself and inside it.
  const plain=()=>port.evaluate(el=>[el,el.closest('.pb-canvas'),el.closest('.pb-workspace'),el.querySelector('.board-plane')]
    .every(n=>getComputedStyle(n).outlineStyle==='none' && getComputedStyle(n).boxShadow==='none'));
  await port.click({position:{x:12,y:160}}); assert.ok(await plain());
  await page.keyboard.press('Tab'); await port.focus();assert.ok(await plain());
  await page.keyboard.press('Tab');const focus=page.locator('.kit-tile:focus-visible');
  await focus.waitFor();assert.ok(await plain());
  assert.ok(await focus.evaluate(el=>{
    const token=document.body.appendChild(document.createElement('span'));
    token.style.boxShadow='var(--craft-focus)';
    const expected=getComputedStyle(token).boxShadow;token.remove();
    return getComputedStyle(el).boxShadow===expected && getComputedStyle(el).outlineStyle==='none';
  }), 'keyboard focus draws one bright frame');
  await take(page,'keyboard-focus',width);
  await fit();
  await take(page,'three-drafts',width);
  const a=tile(first), b=tile(second);
  const drag=async(el,dx,dy)=>{
    const box=await el.boundingBox(),x=box.x+box.width*.5,y=box.y+box.height*.5;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up();
  };
  const stationary=await position(b), before=await position(a);
  await drag(a.locator('.kit-note-paper'),16,48);
  const listed=async()=>(await core.rpc('pages.list',{project_id:project})).pages;
  async function waitPlacement(name,old) {
    await page.waitForFunction(({name,old})=>{const el=document.querySelector('[data-board-key="'+name+'"]');return el && (el.offsetTop!==old[1] || el.offsetLeft!==old[0]);},{name,old});
    const rows=await listed();assert.ok(rows.find(p=>(p.area?p.area+'/':'')+p.name===name)?.place);
  }
  await waitPlacement(first,before);
  assert.deepEqual(await position(b),stationary);
  await fit();
  const target = a.locator('.kit-tile');
  await target.focus();
  assert.equal(await target.getAttribute('aria-pressed'), 'false');
  const tileBoxes = () => board.evaluate(async (plane, names) => {
    // Let the Give pane resize the board and its camera observer finish drawing.
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return names.map(name => {
      const tile = plane.querySelector('[data-board-key="' + name + '"] .kit-tile');
      return [tile, tile.querySelector('.kit-tile-face')].map(el => {
        const {x, y, width, height} = el.getBoundingClientRect();
        return {x, y, width, height};
      });
    });
  }, [first, second]);
  const boxes = await tileBoxes();
  const shadow = () => target.evaluate(el => getComputedStyle(el).boxShadow);
  const atRest = await shadow();
  await page.keyboard.press('Space');
  await button('Delete note').waitFor();
  assert.equal(await target.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await tileBoxes(), boxes, 'selection preserves tile and neighbour bounds at ' + width);
  assert.notEqual(await shadow(), atRest, 'the selected tile has a glow');
  assert.equal(await target.evaluate(el => el.getAnimations().length), 0, 'selection stays still');
  await take(page,'selected-delete',width);
  const field=page.getByPlaceholder('Note to the agent');
  await button('Send to agent').click();
  await field.fill('Keep');await field.press('Backspace');assert.equal(await field.inputValue(),'Kee'); await field.press('Escape');
  await button('Delete note').click();await a.waitFor({state:'detached'});
  await button('Bring back').waitFor();await take(page,'deletion-reading',width);
  await port.click({position:{x:12,y:160}});await button('Bring back').waitFor({state:'detached'});
  await port.press('Meta+z');await a.waitFor();
  await a.locator('.kit-tile').focus();await page.keyboard.press('Space');await page.keyboard.press('Delete');
  await a.waitFor({state:'detached'});await page.evaluate(()=>__ws.command('undo'));await a.waitFor();
  await a.locator('.kit-tile').focus();await page.keyboard.press('Space');await page.keyboard.press('Backspace');
  await a.waitFor({state:'detached'});await button('Bring back').click();await a.waitFor();
  await core.rpc('pages.edit',{project_id:project,edit:{kind:'built',name:third}});
  await tile(third).locator('.kit-tile[data-state=truth]').focus();await page.keyboard.press('Space');
  await button('Move to idea bin').waitFor();await page.keyboard.press('Delete');
  await tile(third).waitFor({state:'detached'});
  await page.getByRole('button',{name:/^Idea bin, 1/}).click();
  await page.locator('.pb-bin-entry .kit-bin-pick').first().click();await button('Bring back to board').waitFor();await take(page,'bin-actions',width);
  await button('Bring back to board').click();await tile(third).locator('.kit-tile[data-state=truth]').waitFor();
  await button('Close idea bin').click();
  await tile(third).locator('.kit-tile').focus();await page.keyboard.press('Space');
  await button('Move to idea bin').click();await tile(third).waitFor({state:'detached'});
  await page.getByRole('button',{name:/^Idea bin, 1/}).click();await page.locator('.pb-bin-entry .kit-bin-pick').first().click();await button('Delete for good').click();
  await page.getByText('Last length (last-length) cannot be brought back.').waitFor();
  assert.ok((await listed()).some(p=>p.name===third));
  await button('Delete for good').click();await button('Delete for good').waitFor({state:'detached'});
  assert.ok(!(await listed()).some(p=>p.name===third));
  await button('Close idea bin').click();
  await addPage('Relay start','Start at the signal.',0,390,'training');
  await addPage('Relay finish','Touch with both hands.',312,390,'training');
  await fit();const left=tile('training/relay-start'), right=tile('training/relay-finish');
  await left.locator('.kit-note-paper').waitFor();await fit();
  const fixed=await position(right),start=await position(left);
  await drag(left.locator('.kit-note-paper'),16,42);await waitPlacement('training/relay-start',start);
  assert.deepEqual(await position(right),fixed);
  const old=await position(left),other=await position(a);
  await drag(board.locator('[data-area=training] h2'),32,-32);await waitPlacement('training/relay-start',old);
  const next=await position(left), neighbour=await position(right);
  assert.deepEqual(next.map((v,i)=>v-old[i]),neighbour.map((v,i)=>v-fixed[i]));
  assert.deepEqual(await position(a),other);
}

async function check() {
  const temp=temporaryFolder(), folder=path.join(temp,'Tidepool');
  fs.mkdirSync(folder);
  const records = scene('beside'), project = records.ids.projects.cuegrid;
  records.pageSurfaceFixture = true;
  const now = new Date(2028, 2, 19, 16, 40).getTime();
  const layout = records.layouts.find(l => l.id === project).tree;
  layout.tree = {...layout.tree.first, tabs:[...layout.tree.first.tabs,...layout.tree.second.tabs]};
  Object.assign(records.projects.find(p => p.id===project),{name:'Tidepool',folder});
  records.agents=SUPPORTED_AGENTS.map(({id,name})=>({...records.agents[0],id,name,program:id}));
  const core = await pageService(temp);
  let browser,server;
  try {
    await core.rpc('fixture.clock',{now});
    await core.rpc('project.add',{id:project,folder});
    server=await serve(path.resolve(__dirname,'../ui/dist'));
    browser=await engine.launch();
    const outIndex=process.argv.indexOf('--pictures'), out=outIndex<0 ? null : process.argv[outIndex+1];
    if(out)fs.mkdirSync(out,{recursive:true});
    const take = async (p,name,width) => {
      await require('./flat-check.cjs').checkpoint(p,name);
      if(!out)return;
      await p.evaluate(async()=>{await document.fonts.ready; for(const a of document.getAnimations()) {
        if(Number.isFinite(a.effect?.getTiming().iterations)) a.finish();
      }});
      const subjects = {
        board:'[data-area=interface]', 'tile-actions':'.kit-tile[data-selected],.pb-selection',
        'twelve-note':'.kit-tile[data-selected],.pb-selection','twelve-sketch':'.kit-tile[data-selected],.pb-selection',
        overview:'.pb-region','area-selected':'[data-area=interface],.pb-selection',html:'.pb-side .kit-head,.person-still',
        give:'.kit-compose','give-typed':'.kit-compose','give-menu':'.kit-compose,.kit-compose [role=menu]',
        bin:'.pb-side .kit-pane-head,.pb-bin-entry','settings-agents':'.sheet','settings-projects':'.sheet',
      };
      if (subjects[name]) {
        const rect = await p.locator(subjects[name]).evaluateAll(nodes => {
          const boxes=nodes.map(n=>n.getBoundingClientRect()).filter(r=>r.width && r.height);
          if (!boxes.length) return;
          const x=Math.max(0,Math.floor(Math.min(...boxes.map(b=>b.left))-32));
          const y=Math.max(0,Math.floor(Math.min(...boxes.map(b=>b.top))-32));
          const right=Math.min(innerWidth,Math.ceil(Math.max(...boxes.map(b=>b.right))+32));
          const bottom=Math.min(innerHeight,Math.ceil(Math.max(...boxes.map(b=>b.bottom))+32));
          return right>x && bottom>y ? {x,y,width:right-x,height:bottom-y} : undefined;
        });
        if (rect) fs.writeFileSync(path.join(out,name+'-'+width+'.frame.json'),JSON.stringify(rect));
      }
      await p.screenshot({caret:'initial',path:path.join(out,name+'-'+width+'.png')}); };
    const windowAt = async width => {
      const page=await open(browser,{label:'workspace',records,url:server.url,viewport:{width,height:900},dpr:2,fixed:now,query:'?project='+project,projectFixture:await core.connect()});
      page.setDefaultTimeout(8000);
      page.on('pageerror', e=>console.error('workspace:',e.message));
      await page.getByRole('tab',{name:'Project',exact:true}).first().click();
      await page.locator('.pb-port').waitFor();
      await page.evaluate(()=>document.fonts.ready);
      return page;
    };
    for(const width of [1440,720]) {
      const page=await windowAt(width);
      await page.getByRole('button',{name:'Write',exact:true}).waitFor();
      await take(page,'empty',width);
      await page.close();
    }
    await seedPages(core,project,folder,records.ids.cues.session);
    const fixtureIndex = path.join(folder,'.align52/project/pages/index.json');
    const twelve = fs.readFileSync(fixtureIndex,'utf8');
    let papers;
    for (const width of [1440,720]) {
      const fixture = JSON.parse(twelve);
      const truth = {...fixture['interface/poolside-timer'],area:null,name:'last-split',place:{x:0,y:0},threads:[]};
      const draft = {...fixture['storage/device-sync'],area:null,name:'recovery',place:{x:312,y:0},threads:['last-split']};
      fs.writeFileSync(fixtureIndex,JSON.stringify({'last-split':truth,recovery:draft}));
      const file = 'recovery.txt';
      await core.rpc('pages.upload',{name:file,offset:0,bytes:[...Buffer.from('Recovery clock\nCount down the rest interval below the last split.')]});
      await core.rpc('pages.edit',{project_id:project,edit:{kind:'show',files:[file],name:'recovery',title:'Recovery clock',threads:['last-split'],anchors:[],pieces:[]}});
      const pair = JSON.parse(fs.readFileSync(fixtureIndex));
      pair.recovery.maker = draft.maker;
      fs.writeFileSync(fixtureIndex,JSON.stringify(pair));
      const page = await windowAt(width);
      try { await checkPapers(page,width,core,project,take); papers = JSON.parse(fs.readFileSync(fixtureIndex)); } finally { await page.close(); }
    }
    for(const width of [1440,720]) {
      fs.writeFileSync(fixtureIndex,'{}');
      const add=async(title,body,x,y,area=null)=>{
        const name=title.toLowerCase().replaceAll(' ','-'),file=name+'.txt';
        await core.rpc('pages.upload',{name:file,offset:0,bytes:[...Buffer.from(body)]});
        await core.rpc('pages.edit',{project_id:project,edit:{kind:'paper',original:null,version:null,place:{x,y},
          show:{title,files:[file],area,name,threads:[],anchors:[],pieces:[]}}});
      };
      await add('First length','Settle into the first length. Count four strokes before the first breath.',0,0);
      await add('Turn at the wall','Keep the last split in view while the swimmer rests at the wall.',312,0);
      await add('Last length','Hold the same pace all the way to the flags. Record the final split.',624,0);
      // Older pages can have no stored position. The service must not write a
      // second page, and the watch response must not reflow it around the first.
      const trio=fs.readFileSync(fixtureIndex,'utf8');
      const pair=JSON.parse(trio);
      delete pair['last-length'];pair['turn-at-the-wall'].place=null;
      fs.writeFileSync(fixtureIndex,JSON.stringify(pair));
      const unplaced=await windowAt(width);
      try {
        const first=unplaced.locator('[data-board-key=first-length]'), second=unplaced.locator('[data-board-key=turn-at-the-wall]');
        await unplaced.locator('.pb-port').press('f');
        const origin=await first.locator('.kit-note-paper').boundingBox();
        const coords=()=>second.evaluate(el=>[el.offsetLeft,el.offsetTop]);
        const before=await coords();
        const x=origin.x+origin.width/2,y=origin.y+origin.height/2;
        await unplaced.mouse.move(x,y);await unplaced.mouse.down();await unplaced.mouse.move(x+18,y+42,{steps:5});await unplaced.mouse.up();
        const watch = await core.rpc('pages.list',{project_id:project});
        assert.equal(watch.pages.find(p=>p.name==='turn-at-the-wall').place ?? null,null);
        await unplaced.waitForFunction(()=>document.querySelector('[data-board-key=first-length]').offsetTop!==0);
        assert.deepEqual(await coords(),before);
      } finally {await unplaced.close();}
      fs.writeFileSync(fixtureIndex,trio);
      const page=await windowAt(width);
      try {await checkBoardActions(page,width,core,project,take,add);} finally {await page.close();}
    }
    fs.writeFileSync(fixtureIndex,twelve);
    await checkPlacement(core,project);
    await core.rpc('fixture.usage',boardUsage(project,now));
    // Page facts are indexed asynchronously. Wait for the seed's three areas
    // before comparing the same range in two independently opened windows.
    for (let attempt=0; ; attempt++) {
      const reading = await core.rpc('usage.read',{project,zone:-new Date(now).getTimezoneOffset()});
      const areas = reading.instrument?.areas.filter(area => area.name && Object.values(area.by_agent).some(n => n > 0));
      if (areas?.length === 3) break;
      if (attempt === 200) throw Error('The board fixture did not index its three usage areas');
      await new Promise(resolve => setTimeout(resolve,50));
    }
    for(const width of [1440,720]) {
      const page=await windowAt(width);
      const button = name=>page.getByRole('button',{name,exact:true});
      const port=page.locator('.pb-port');
      await page.getByText('12 pages',{exact:true}).waitFor();
      await page.evaluate(()=>{__ws.menu.dry=true;});
      await page.getByRole('tab',{name:'Project',exact:true}).first().click({button:'right'});
      assert.deepEqual(await page.evaluate(()=>__ws.menu.items.map(i=>i.text)),['Open Project tab in new window']);
      const terminalTab=page.locator('.tab[data-id="'+records.ids.cues.terminal+'"]');
      await terminalTab.click({button:'right'});
      const terminalMenu=await page.evaluate(()=>__ws.menu.items.flatMap(i=>i.text ? [i.text] : []));
      assert.ok(terminalMenu.includes('Find in terminal'));
      assert.doesNotMatch(terminalMenu.join(' '),/plan|challenge|build package/i);
      const lastTab = page.locator('.tabw').last().getByRole('tab');
      await lastTab.click();
      await lastTab.hover();
      await lastTab.focus();
      assert.equal(await lastTab.getAttribute('aria-selected'), 'true');
      const tabBounds = await lastTab.boundingBox(), addBounds = await page.locator('.tab-add').boundingBox();
      assert.ok(tabBounds.x + tabBounds.width <= addBounds.x + 1 && addBounds.x + addBounds.width <= width + 1);
      assert.equal(await page.locator('.name-reveal:visible').count(), 0);
      assert.ok(await lastTab.locator('.lbl').evaluate(el => el.scrollWidth <= el.clientWidth),
        'the selected last tab shows its full fixture title');
      if (out) await page.locator('.tabs').screenshot({path:path.join(out,'selected-tab-'+width+'.png')});
      await page.getByRole('tab',{name:'Project',exact:true}).first().click();
      const zoom = async value => {
        await page.locator('.zoom-bar').evaluate((el,z)=>{el.value=String(Math.round(1000*Math.log(z/.1)/Math.log(50)));el.dispatchEvent(new Event('input',{bubbles:true}));},value);
      };
      // Centre the area overview with the actual Fit key.
      await page.getByText('12 pages',{exact:true}).waitFor();
      await port.locator('.pb-region').nth(2).waitFor();
      await port.focus(); await page.keyboard.press('f'); await zoom(width === 720 ? .25 : .34);
      await page.locator('[data-overview] h2 small').first().waitFor();
      const overviewFits = await port.evaluate(el => {
        const viewport = el.getBoundingClientRect();
        return [...el.querySelectorAll('.pb-region')].every(region => {
          const box = region.getBoundingClientRect();
          return box.left >= viewport.left && box.right <= viewport.right;
        });
      });
      assert.ok(overviewFits, 'all three overview areas fit at ' + width);
      await page.waitForFunction(()=>new Set([...document.querySelectorAll('.pb-mini-ink')].map(el=>el.style.getPropertyValue('--page-ink')).filter(Boolean)).size >= 3);
      await take(page,'overview',width);
      await zoom(.58);
      const tile = address=>page.locator('[data-board-key="'+address+'"] .kit-tile');
      const pool='interface/poolside-timer';
      await tile(pool).waitFor();
      await page.waitForFunction(()=>[...document.querySelectorAll('.pb-tile')].filter(el=>{
        const r=el.getBoundingClientRect(), port=el.closest('.pb-port').getBoundingClientRect();
        return r.right>port.left && r.left<port.right && r.bottom>port.top && r.top<port.bottom;
      }).every(el=>el.querySelector('iframe')?.contentDocument?.body?.childElementCount));
      // Frame one part of the twelve-page workspace at reading size with the real pan and zoom controls.
      const frame = async (target, scale, horizontal = .46, vertical = .46) => {
        await zoom(scale);
        await target.waitFor();
        await target.evaluate((el,[x,y])=>{
          const board=el.closest('.pb-port'), viewport=board.getBoundingClientRect(), box=el.getBoundingClientRect();
          board.dispatchEvent(new WheelEvent('wheel',{deltaX:box.left+box.width/2-viewport.left-viewport.width*x,
            deltaY:box.top+box.height/2-viewport.top-viewport.height*y,bubbles:true,cancelable:true}));
        },[horizontal,vertical]);
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      };
      await frame(tile(pool),1,width===720 ? .40 : .29);
      await take(page,'board',width);
      const areaLabel = port.locator('[data-area=interface] h2 button');
      await areaLabel.click();await take(page,'area-selected',width);
      await button('Write').click();await frame(tile(pool),1);await take(page,'rail-write',width);await button('Select').click();
      await zoom(.58);
      const show = async address => {await tile(address).focus();await page.keyboard.press('Enter');await page.locator('.page-opened iframe').first().waitFor();};
      await tile(pool).focus();await page.keyboard.press('Space');await button('Move to idea bin').waitFor();
      await page.keyboard.press('Delete');await tile(pool).waitFor({state:'detached'});
      await page.getByRole('button',{name:/^Idea bin,/}).click();
      await page.locator('.pb-bin-entry[aria-label="'+pool+'"] .kit-bin-pick').click();
      await page.locator('.pb-bin-entry[aria-label="'+pool+'"]').getByRole('button',{name:'Bring back to board'}).click();
      await button('Close idea bin').click();await tile(pool).waitFor();
      assert.equal(await tile(pool).getAttribute('data-state'),'truth');
      const plain = 'interface/start-a-set';
      const colors = async root => root.evaluate(el => {
        const win = el.ownerDocument.defaultView;
        const css = win.getComputedStyle(el);
        return [css.backgroundColor, css.color];
      });
      const palette = await page.evaluate(() => {
        const sample = document.body.appendChild(document.createElement('span'));
        sample.style.cssText = 'background:var(--bg);color:var(--fg)';
        const css = getComputedStyle(sample), colors = [css.backgroundColor, css.color];
        sample.remove();
        return colors;
      });
      await show(plain);
      const plainStill = page.frameLocator('.person-still iframe');
      await plainStill.getByText('Swim four lengths at an even pace.').waitFor();
      assert.deepEqual(await colors(plainStill.locator('html')), palette);
      const thumb = page.frameLocator('[data-board-key="'+plain+'"] iframe');
      assert.deepEqual(await colors(thumb.locator('html')), palette);
      assert.ok(await tile(plain).locator('iframe').evaluate(f => f.clientWidth < 960),
        'a short HTML page reflows to fill the face');
      await take(page,'no-background',width);
      await button('Run page').click();
      const plainLive = page.frameLocator('iframe[title="Closed page view"]').frameLocator('iframe');
      await plainLive.getByText('Swim four lengths at an even pace.').waitFor();
      assert.deepEqual(await colors(plainLive.locator('html')), palette);
      await button('Close page').click();
      await show(pool);
      await page.frameLocator('.person-still iframe').locator('section').first().waitFor();
      await take(page,'html',width);
      const point=button('Point at '+pool+'/reading');
      await point.focus(); await page.keyboard.press('Enter');
      await page.waitForFunction(()=>document.querySelector('.kit-piece-outline[aria-pressed=true]'));
      await take(page,'point',width);
      await button('Open piece').click();
      await page.locator('.person-still iframe, .page-opened iframe').first().waitFor();
      await button('Close page').click();
      await show(pool);
      await button('Run page').click();
      const live=page.frameLocator('iframe[title="Closed page view"]').frameLocator('iframe');
      await live.locator('[data-piece="reading"]').waitFor();
      await tile(pool).getByRole('img',{name:'Described files have changed'}).waitFor();
      await core.rpc('pages.edit',{project_id:project,edit:{kind:'still_true',name:pool}});
      await tile(pool).getByRole('img',{name:'Described files have changed'}).waitFor({state:'hidden'});
      await page.locator('iframe[title="Closed page view"]').waitFor({state:'detached'});
      await button('Run page').click();
      await live.locator('[data-piece="reading"]').waitFor();
      await button('Close page').click();
      await page.locator('iframe[title="Closed page view"]').waitFor({state:'detached'});
      for(const [address,label,selector] of [['interface/training-states','mermaid','svg'],['storage/training-schema','schema','svg']]) {
        await show(address);
        await page.frameLocator('.person-still iframe').locator(selector).first().waitFor();
        await take(page,label,width); await button('Close page').click();
      }
      await page.getByRole('button',{name:/^Idea bin,/}).click();
      await page.getByRole('complementary',{name:'Idea bin'}).waitFor();
      await page.getByRole('complementary',{name:'Idea bin'}).getByRole('img',{name:'Idea bin',exact:true}).first().waitFor();
      await page.locator('.kit-bin-pick').first().click();await take(page,'bin',width); await button('Close idea bin').click();
      const selectedTile = tile(pool);
      const tray = port.getByRole('group',{name:'Selection actions'});
      const placement = () => selectedTile.evaluate(el => ({
        tile:el.getBoundingClientRect().toJSON(),
        camera:el.closest('.board-plane').style.transform,
      }));
      for (const above of [true,false]) {
        await frame(selectedTile,1,above ? .94 : .46,above ? .85 : .46);
        const before = await placement();
        if (above) await selectedTile.click();
        else { await selectedTile.focus(); await selectedTile.press('Space'); }
        await tray.waitFor();
        const keys = await tray.boundingBox(), board = await port.boundingBox(), tile = before.tile;
        const gap = above ? tile.top - keys.y - keys.height : keys.y - tile.bottom;
        assert.ok(Math.abs(gap - 6) <= 1 && Math.abs(tile.left - keys.x) <= 1,
          JSON.stringify({width,above,gap,keys,tile}));
        assert.ok(keys.x >= board.x && keys.y >= board.y && keys.x + keys.width <= board.x + board.width + 1 &&
          keys.y + keys.height <= board.y + board.height + 1);
        assert.deepEqual(await placement(), before, 'selecting a tile keeps it and the camera still');
      }
      await take(page,'tile-actions',width);
      await button('Send to agent').click();
      assert.deepEqual(await page.locator('.kit-compose textarea').evaluate(el=>[getComputedStyle(el).boxShadow,getComputedStyle(el).backgroundColor]),['none','rgba(0, 0, 0, 0)']);
      await take(page,'give',width);
      const give=page.getByRole('dialog',{name:'Send '+pool+' to agent'});
      await give.getByPlaceholder('Note to the agent').fill('Keep the last split.');
      await take(page,'give-typed',width);
      await give.getByRole('button',{name:'Destination'}).click();await give.getByRole('menu').waitFor();await take(page,'give-menu',width);await page.keyboard.press('Escape');
      await sendSession(give);
      await page.waitForFunction(({term,text})=>__fake.terminalInput.some(p=>p.term===term && p.text.includes(text)),
        {term:records.ids.cues.terminal,text:pool+': Keep the last split.'}).catch(async e=>{console.error(await page.evaluate(()=>({input:__fake.terminalInput,calls:__fake.calls.slice(-8),alert:document.querySelector('[role=alert]')?.textContent})));throw e;});
      const paste=await page.evaluate(id=>__fake.terminalInput.filter(p=>p.term===id).map(p=>p.text).join(''),records.ids.cues.terminal);
      assert.match(paste.slice(paste.indexOf(pool)),/\r$/);
      const terminalRow = page.locator('[data-puts="'+records.ids.cues.terminal+'"]');
      await terminalRow.getByRole('button',{name:'Open board beside'}).waitFor();
      assert.match(await terminalRow.innerText(), /storage\/device-sync/);
      await page.getByRole('tab',{name:'Project',exact:true}).first().click();
      await tile(pool).focus();await page.keyboard.press('Space');
      await button('Statistics').click();
      await page.locator('.stat-page').waitFor();
      await page.locator('[data-buckets="168"]').waitFor();
      const facts = () => page.locator('.stat-facts .stat-row b').allTextContents();
      const week = await facts();
      const photographRange = async range => {
        await take(page,'statistics-' + range,width);
        if (!out) return;
        const height = await page.locator('.statistics').evaluate(el => innerHeight + el.scrollHeight - el.clientHeight);
        await page.setViewportSize({width,height:height+1});
        try { await take(page,'statistics-' + range + '-full',width); }
        finally { await page.setViewportSize({width,height:900}); }
      };
      await photographRange('week');
      await button('Show month').click();
      await page.locator('[data-buckets="31"]').waitFor();
      const month = await facts();
      for (const i of [1,3,5]) assert.notEqual(week[i],month[i], 'Change, Sessions and Page writes follow the range');
      assert.equal(week[3],'21');
      assert.equal(month[3],'57');
      assert.equal(await button('Statistics').getAttribute('aria-pressed'),'true');
      await photographRange('month');
      await page.keyboard.press('Escape');
      await port.waitFor();
      await button('Statistics').click();
      await button('Board').click();
      await port.waitFor();
      await button('Statistics').click();
      await page.evaluate(()=>__ws.open({kind:'settings',at:'agents'}));
      await page.locator('.ag-n .t').first().waitFor();

      await take(page,'settings-agents',width);
      await page.getByRole('tab',{name:/^Projects/}).click();
      await page.getByLabel('Dev server command',{exact:true}).waitFor();
      const clipped = await page.locator('.set-pane .set > .t').evaluateAll(labels =>
        labels.filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.textContent));
      assert.deepEqual(clipped, [], 'project setting names fit at ' + width);
      await take(page,'settings-projects',width);
      const settings = page.getByRole('tablist',{name:'Settings'});
      const sections = settings.getByRole('tab');
      assert.deepEqual((await sections.allInnerTexts()).map(s=>s.split('\n')[0]), ['Tasks','Agents','Models','Projects','Voice','Appearance','Terminal','About']);
      for(const tab of await sections.all()) {
        await tab.click();
        assert.doesNotMatch(await page.getByRole('tabpanel').innerText(), /Draws the plan|Challenges the plan|Builds packages|Checks the result|Behaviour sentences|Fresh.eyes check/i);
      }
      if(width===1440){await page.keyboard.press('Escape');await detachedGives(browser,page,records,project,core,server.url);}
      await page.close();
      if(out) {
        const fixture = JSON.parse(twelve);
        for (const [source, replaced] of [['interval-notes','start-a-set'],['lap-rhythm','training-states']]) {
          const slot='interface/'+replaced;
          fixture['interface/'+source]={...papers[source], area:'interface',place:fixture[slot].place};
          delete fixture[slot];
        }
        fs.writeFileSync(fixtureIndex,JSON.stringify(fixture));
        const photos=await windowAt(width);
        try {
          const focus=async(name)=>{
            const tile=photos.locator('[data-board-key="interface/'+name+'"] .kit-tile');
            await tile.waitFor();
            await tile.evaluate(el=>{
              const port=el.closest('.pb-port'), b=port.getBoundingClientRect(), r=el.getBoundingClientRect();
              port.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaX:r.left+r.width/2-b.left-b.width*.47,deltaY:r.top+r.height/2-b.top-b.height*.43}));
            });
            await tile.focus();await tile.press('Space');return tile;
          };
          await focus('interval-notes');
          await photos.getByRole('button',{name:'Copy text',exact:true}).waitFor();
          await take(photos,'twelve-note',width);
          const sketch=await focus('lap-rhythm');
          await sketch.frameLocator('iframe').locator('svg path').first().waitFor({state:'attached'});
          await take(photos,'twelve-sketch',width);
          await sketch.press('Enter');
          await photos.getByRole('dialog',{name:'Draw sketch'}).waitFor();
          await take(photos,'twelve-drawing',width);
        } finally {await photos.close();}
      }
      fs.writeFileSync(fixtureIndex,twelve);
    }
  } finally {await browser?.close();await server?.close();await core.close();}
}
check().catch(e=>{console.error(e);process.exitCode=1;});
