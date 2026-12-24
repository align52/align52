// Exercise the built workspace and its service. Only terminal streams and native chrome are simulated.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const {temporaryFolder} = require('./test-folder.cjs');
const {pageService} = require('./page-service.cjs');
const {open,serve,boardWindow} = require('./motion-pages.cjs');
const {scene} = require('./instrument-fixtures.cjs');
const {SUPPORTED_AGENTS} = require('../ui/src/pages/person/give.ts');
const {checkStillPictures} = require('./still-pictures.cjs');
const {seedPages, boardUsage, onFixedClock} = require('./fixtures/twelve-pages.cjs');
/** The service keeps the order the person gives a bucket: every client sees it, a card from another bucket is
 *  refused, the pages keep their versions, and the order is taken back like any change. */
async function checkOrdering(core,project) {
  const other=await core.connect();
  const listed=async client=>(await client('pages.list',{project_id:project})).pages.filter(p=>p.area==='interface');
  const order=async client=>(await listed(client)).filter(p=>p.state==='draft')
    .sort((a,b)=>(b.rank??b.time)-(a.rank??a.time)||a.name.localeCompare(b.name)).map(p=>'interface/'+p.name);
  const before=await order(other), versions=(await listed(other)).map(p=>p.version);
  const wanted=[...before].reverse();
  await core.rpc('pages.edit',{project_id:project,edit:{kind:'order',names:wanted}});
  assert.deepEqual(await order(other),wanted);
  assert.deepEqual((await listed(other)).map(p=>p.version),versions);
  await assert.rejects(core.rpc('pages.edit',{project_id:project,edit:{kind:'order',names:[wanted[0],'interface/poolside-timer']}}),
    /own bucket/);
  const {lines}=await other('pages.record',{project_id:project,decisions:false});
  const receipt=lines.find(r=>r.place==='interface' && r.action==='ordered');
  assert.ok(receipt?.blocks?.length);
  await other('pages.take_back',{project_id:project,record:receipt.id});
  assert.deepEqual(await order(core.rpc),before);
}

async function sendSession(dialog) {
  await dialog.getByRole('button',{name:'Destination'}).click();
  await dialog.locator('[role=menuitemradio]').filter({has:dialog.page().locator('[data-maker=codex]')}).filter({hasNotText:'New session'}).first().click();
  await dialog.locator('[data-rank=primary]').click();
}

/** Every tab can go out into a window of its own and back. The tab's menu entry and the menu bar's command ask the host
 *  for a tab window holding the tab, and so does a tab let go outside the window, at the drop point; the host saying
 *  that window closed puts the tab back in its place. The tab window's page shows the tab in a tab bar of its own, with
 *  no sidebar, and its menu takes the tab back, after which the window closes. */
async function tabWindows(browser, page, records, project, url, out) {
  const terminal = records.ids.cues.terminal, tab = page.locator('.tab[data-id="'+terminal+'"]');
  const place = () => page.evaluate(({project,terminal}) => {
    const pane = __ws.L.paneOf(__ws.layout(project), terminal);
    return pane && {pane:pane.id, at:pane.tabs.indexOf(terminal)};
  }, {project,terminal});
  const before = await place();
  assert.ok(before);
  await page.evaluate(() => { __ws.menu.dry = true; __fake.windows = []; });
  const popped = async () => {
    await page.waitForFunction(() => __fake.windows?.some(a => a.do === 'pop'));
    const calls = await page.evaluate(() => { const calls = __fake.windows; __fake.windows = []; return calls; });
    const asked = calls.find(a => a.do === 'pop');
    assert.equal(asked.project, project);
    assert.match(asked.window, /^[A-Za-z0-9-]+$/);
    const now = await page.evaluate(({project,terminal,window}) => {
      const l = __ws.layout(project);
      return {window:__ws.L.tabs(l.windows[window] ?? {tree:null}), main:__ws.L.tabs(l), from:l.from[terminal]};
    }, {project,terminal,window:asked.window});
    assert.deepEqual(now.window, [terminal], 'the tab is in its new window');
    assert.ok(!now.main.includes(terminal), 'the tab left this window');
    assert.equal(now.from.pane, before.pane, 'its place here is kept');
    await tab.waitFor({state:'detached'});
    return {asked, calls};
  };
  const closed = async window => {
    await page.evaluate(back => __fake.emit({do:'windows', out:[], back}), project+'_'+window);
    await tab.waitFor();
    assert.deepEqual(await place(), before, 'the tab is back in its place');
    assert.deepEqual(await page.evaluate(p => __ws.layout(p).windows, project), {});
  };
  // The tab's menu names the tab and its outcome.
  await tab.click({button:'right'});
  const entry = await page.evaluate(() => __ws.menu.items.find(i => i.text && /^Move .+ to new window$/.test(i.text))?.text);
  assert.ok(entry, 'the tab menu moves the tab to a new window');
  await page.evaluate(text => __ws.choose(text), entry);
  let {asked} = await popped();
  assert.ok(asked.w >= 200 && asked.h >= 200 && asked.x === undefined, 'the window takes the pane\'s size, aside from this one');
  // The tab window's own page: the tab in a tab bar of its own, and the way back.
  const root = await page.evaluate(p => JSON.parse(JSON.stringify(__ws.layout(p))), project);
  const copy = JSON.parse(JSON.stringify(records));
  copy.layouts.find(l => l.id === project).tree = root;
  const aside = await open(browser,{label:'workspace',records:copy,url,query:'?project='+project+'&window='+asked.window,inContext:page.context()});
  try {
    aside.setDefaultTimeout(8000);
    await aside.locator('.tab[data-id="'+terminal+'"]').waitFor();
    if (out) await aside.screenshot({path:path.join(out,'tab-window.png')});
    assert.equal(await aside.locator('.tabs').count(), 1);
    assert.equal(await aside.locator('.side, .bar .newt').count(), 0, 'a tab window has no sidebar and no New session');
    await aside.evaluate(() => { __ws.menu.dry = true; });
    await aside.locator('.tab[data-id="'+terminal+'"]').click({button:'right'});
    const items = await aside.evaluate(() => __ws.menu.items.flatMap(i => i.text ? [i.text] : []));
    const back = items.find(t => /^Move .+ back to main window$/.test(t));
    assert.ok(back && !items.some(t => /to new window$/.test(t)), 'a tab alone in its window only goes back');
    await aside.evaluate(text => __ws.choose(text), back);
    await aside.waitForFunction(() => __fake.windows?.some(a => a.do === 'close'));
    assert.deepEqual(await aside.evaluate(p => __ws.layout(p).tree, project), null);
    assert.equal(await aside.evaluate(() => __fake.shown?.at), 'tab:'+project+':'+terminal, 'the main window is asked to show the tab');
  } finally { await aside.close(); }
  await closed(asked.window);
  // The menu bar's command, for the tab in front.
  await tab.click();
  await page.evaluate(() => __ws.command('pop-tab'));
  ({asked} = await popped());
  await closed(asked.window);
  // A tab let go outside the window: the host is asked what is under the pointer, and a new window opens there.
  const grip = await tab.evaluate(el => {
    const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const held = el.closest('.tabw').getBoundingClientRect(), bar = document.querySelector('.main > .bar').getBoundingClientRect().height;
    const at = (type, cx, cy) => el.dispatchEvent(new PointerEvent(type, {bubbles:true, button:0, isPrimary:true, pointerId:7, clientX:cx, clientY:cy, screenX:cx + 500, screenY:cy + 300}));
    at('pointerdown', x, y); at('pointermove', x + 20, y + 4); at('pointermove', -40, y + 60); at('pointerup', -40, y + 60);
    return {x:x - held.left, y:y - held.top + bar};
  });
  let calls;
  ({asked, calls} = await popped());
  const under = calls.find(a => a.do === 'under');
  assert.ok(under && under.x === 460, 'the host is asked which window is under the drop point');
  assert.ok(Math.abs(asked.x - (under.x - grip.x)) <= 1 && Math.abs(asked.y - (under.y - grip.y)) <= 1,
    'the new window opens with its tab, first in its tab bar, under the drop point');
  await closed(asked.window);
  await page.evaluate(() => { __ws.menu.dry = false; });
}

async function detachedGives(browser, to, records, project, core, url) {
  const page=await open(browser,{label:'workspace',records:boardWindow(records, project),url,query:'?project='+project+'&window=w1',
    inContext:to.context(),projectFixture:await core.connect()});
  try {
    page.setDefaultTimeout(8000);
    const address='interface/poolside-timer';
    const tile=page.locator('[data-board-key="'+address+'"] .kit-tile');
    // A real drag in this window must also reorder the cards in the other board: the older built card goes in front.
    await to.getByRole('tab',{name:'Project',exact:true}).first().click();
    await to.getByRole('button',{name:'Board',exact:true}).click();
    const selector='[data-board-key="'+address+'"]';
    const original=await to.locator(selector).evaluate(el=>el.style.left);
    await tile.focus();
    const rect=await tile.locator('.kit-tile-face').boundingBox();
    const aim=await page.locator('[data-board-key="interface/start-a-set"] .kit-tile-face').boundingBox();
    const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(aim.x+aim.width/4,aim.y+aim.height/2,{steps:8}); await page.mouse.up();
    await to.waitForFunction(({selector,original})=>document.querySelector(selector)?.style.left!==original,{selector,original});
    const {lines}=await core.rpc('pages.record',{project_id:project,decisions:false});
    const movement=lines.find(line=>line.place==='interface' && line.action==='ordered');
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

    // Running page in a detached Project window: clicking "Send to agent" while "Return to still" is active
    // hides the native live surface, shows and focuses the composer in front, and Escape restores the surface and board.
    await page.locator('[data-board-key="'+address+'"] .kit-tile').dblclick();
    await page.getByRole('button',{name:'Run page',exact:true}).click();
    await page.getByRole('button',{name:'Return to still',exact:true}).waitFor();
    const liveFrame = page.locator('iframe[title="Closed page view"]');
    await liveFrame.waitFor({state:'visible'});
    await page.getByRole('button',{name:'Send to agent',exact:true}).click();
    await give.waitFor({state:'visible'});
    assert.equal(await give.getByPlaceholder('Note to the agent').evaluate(el => document.activeElement === el), true,
      'Send to agent composer textarea is focused in the detached window');
    await page.waitForFunction(() => document.querySelector('iframe[title="Closed page view"]')?.hidden === true);
    await page.keyboard.press('Escape');
    await give.waitFor({state:'detached'});
    await page.waitForFunction(() => document.querySelector('iframe[title="Closed page view"]')?.hidden === false);
    await page.keyboard.press('Escape');
    await page.locator('.pb-workspace').waitFor({state:'visible'});
  } finally {await page.close();}
}

// A still whose page would make an engine composite it: a fixed bar with a backdrop blur, a sticky line, a code scroller,
// a box raised with will-change and translateZ, and a paused animation.
const raisedStill = '<!doctype html><html lang="en"><head><style>' +
  '.top{position:fixed;top:0;left:0;right:0;padding:18px 32px;background:rgba(10,10,11,.86);backdrop-filter:blur(14px);font:600 30px system-ui;color:#f4f1ea}' +
  'main{padding:100px 32px 32px;font:24px/1.5 system-ui;color:#d8d4cc}h1{font:700 52px/1.1 system-ui;color:#fff;margin:0 0 16px}' +
  '.lift{will-change:transform;transform:translateZ(0)}.stick{position:sticky;top:0}' +
  '.turn{display:inline-block;animation:turn 2s linear infinite}@keyframes turn{to{transform:rotate(1turn)}}' +
  'pre{overflow-x:auto;white-space:pre;font:20px/1.4 ui-monospace,Menlo,monospace;background:#0c0d10;color:#9fd;padding:16px}' +
  '</style></head><body style="margin:0;background:#16181d"><header class="top">Poolside</header><main>' +
  '<h1 class="lift">Every split in view</h1><p class="stick">The wall clock and the lane pads agree on each <span class="turn">length</span>.</p>' +
  '<pre>const splits = [31.2, 30.8, 31.0, 30.6, 30.9, 31.4, 30.7, 31.1, 30.5, 31.3, 30.8, 31.0, 30.6, 30.9, 31.2];</pre>' +
  '<p>Rest intervals count down beside the split.</p><p>Recorded splits stay on the pads until the coach clears them.</p><p>Lane 4, set 2.</p></main></body></html>';

/** The engine's own layer tree: the composited layers inside the board plane, stills included. WKWebView caches a
 *  composited plane at 100 % and resamples it at every other zoom, so at rest there must be none. */
async function compositedInPlane(page) {
  const outside = 'function(){let e=this.nodeType===1?this:this.parentElement;' +
    'while(e&&e.ownerDocument.defaultView.frameElement)e=e.ownerDocument.defaultView.frameElement;' +
    'return e?.closest(".pb-port .board-plane")?(this.nodeName+" "+(this.getAttribute?.("class")??"")).trim():""}';
  if (page.context().browser().browserType().name() === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    try {
      const tree = new Promise(resolve => cdp.on('LayerTree.layerTreeDidChange', e => { if (e.layers) resolve(e.layers); }));
      await cdp.send('DOM.getDocument');
      await cdp.send('LayerTree.enable');
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const inside = [];
      for (const layer of await tree) {
        if (!layer.backendNodeId) continue;
        const {object} = await cdp.send('DOM.resolveNode',{backendNodeId:layer.backendNodeId});
        const {result} = await cdp.send('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:outside,returnByValue:true});
        if (result.value) inside.push(result.value);
      }
      return inside;
    } finally { await cdp.detach(); }
  }
  // WebKit's inspector protocol has the same domain; Playwright reaches it only through its in-process page.
  const own = page._connection?.toImpl?.(page), session = own?.delegate?._session ?? own?._delegate?._session;
  assert.ok(session, "WebKit's layer tree is read through Playwright's in-process page session");
  await session.send('LayerTree.enable');
  const {root} = await session.send('DOM.getDocument');
  const {nodeId} = await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'.pb-port .board-plane'});
  const {layers} = await session.send('LayerTree.layersForNode',{nodeId});
  const inside = [];
  for (const layer of layers) {
    const {object} = await session.send('DOM.resolveNode',{nodeId:layer.nodeId});
    const {result} = await session.send('Runtime.callFunctionOn',{objectId:object.objectId,functionDeclaration:outside,returnByValue:true});
    inside.push(result.value || 'layer ' + layer.layerId);
  }
  return inside;
}

/** “Zooming makes text blurry”: at rest after a zoom the plane is one painted transform, never CSS zoom or a cached
 *  layer, so text, notes, marks and stills are drawn at the final scale. */
async function checkSharpZoom(page, out) {
  const port = page.locator('.pb-port'), raised = page.locator('[data-board-key="interface/raised"]');
  await raised.waitFor();
  await port.focus(); await page.keyboard.press('f');
  for (const z of [.75,1.5,2.5]) {
    await page.locator('.zoom-bar').evaluate((el,z)=>{el.value=String(Math.round(1000*Math.log(z/.1)/Math.log(50)));el.dispatchEvent(new Event('input',{bubbles:true}));},z);
    await raised.evaluate(async el=>{
      // Changing detail can resize the card. Pan from its post-layout centre.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const board=el.closest('.pb-port'), v=board.getBoundingClientRect(), b=el.getBoundingClientRect();
      board.dispatchEvent(new WheelEvent('wheel',{deltaX:b.left+b.width/2-v.left-v.width/2,deltaY:b.top+b.height/2-v.top-v.height/2,bubbles:true,cancelable:true}));
    });
    // Inspect the same set of loaded documents atomically. Zoom can replace
    // an iframe between Playwright calls, even after its predecessor loaded.
    const handle = await page.waitForFunction(() => {
      const v=document.querySelector('.pb-port').getBoundingClientRect();
      const plane=document.querySelector('.pb-port .board-plane'), css=getComputedStyle(plane), m=new DOMMatrixReadOnly(css.transform);
      const stills=[...plane.querySelectorAll('.kit-thumb-page iframe')].filter(f=>{const r=f.getBoundingClientRect();
        return r.right>v.left&&r.left<v.right&&r.bottom>v.top&&r.top<v.bottom;});
      if (!stills.some(f=>f.closest('[data-board-key]')?.dataset.boardKey === 'interface/raised') ||
        stills.some(f=>f.contentDocument?.readyState !== 'complete' || !f.contentDocument.body?.childElementCount)) return false;
      const raised=stills.flatMap(f=>{
        const doc=f.contentDocument, win=doc.defaultView, found=[];
        const root=win.getComputedStyle(doc.documentElement);
        if (!/hidden|clip/.test(root.overflow)) found.push(f.title+' scrolls');
        // No scrollbar, overlay or classic: the frame never scrolls, the root keeps the whole viewport and bars are styled away.
        if (f.getAttribute('scrolling')!=='no'||doc.documentElement.clientWidth!==win.innerWidth||doc.documentElement.clientHeight!==win.innerHeight||
          root.getPropertyValue('scrollbar-width')!=='none') found.push(f.title+' can show a scrollbar');
        if (doc.getAnimations().length) found.push(f.title+' animates');
        for (const el of doc.querySelectorAll('body,body *')) {
          const s=win.getComputedStyle(el), blur=s.getPropertyValue('backdrop-filter')||s.getPropertyValue('-webkit-backdrop-filter')||'none';
          if (/auto|scroll/.test(s.overflowX+s.overflowY)||/fixed|sticky/.test(s.position)||s.willChange!=='auto'||blur!=='none')
            found.push(f.title+': '+el.localName+' '+(el.getAttribute('class')??''));
        }
        return found;
      });
      return {zoom:css.zoom, scale:css.scale, willChange:css.willChange, matrix:[m.a,m.b,m.c,m.d,m.e,m.f], camera:Number(plane.dataset.zoom),
        dpr:devicePixelRatio, stills:stills.map(f=>f.title), raised,
        promoted:[...plane.querySelectorAll('*')].filter(el=>getComputedStyle(el).willChange!=='auto').map(el=>el.getAttribute('class'))};
    });
    const at = await handle.jsonValue();
    await handle.dispose();
    const [a,b,c,d,e,f] = at.matrix, name = 'at ' + z;
    assert.ok(Math.abs(at.camera/z-1) < .01, 'the zoom bar sets the zoom ' + name);
    assert.deepEqual([at.zoom,at.scale,at.willChange],['1','none','auto'],'the plane is laid out at 100 % and promoted by nothing ' + name);
    assert.ok(Math.abs(a-at.camera) < 1e-5 && Math.abs(d-at.camera) < 1e-5 && !b && !c,'the zoom is the plane\'s one transform ' + name);
    for (const v of [e,f]) assert.ok(Math.abs(v*at.dpr-Math.round(v*at.dpr)) < 1e-3,'the plane stands on device pixels ' + name);
    assert.ok(at.stills.includes('Raised still still'),'the raised still is in view ' + name);
    assert.deepEqual(at.raised,[],'stills are flat documents ' + name);
    assert.deepEqual(at.promoted,[],'nothing in the plane asks for a layer ' + name);
    assert.deepEqual(await compositedInPlane(page),[],'nothing in the plane is a composited layer ' + name);
    if (out) await page.screenshot({path:path.join(out,'zoom-'+z+'.png')});
  }
}

async function checkPapers(page, width, core, project, take) {
  const button = name => page.getByRole('button',{name,exact:true});
  const port = page.locator('.pb-port');
  const note = page.getByRole('textbox',{name:'Note',exact:true});
  const pane = page.locator('.pb-side[aria-label="Project notes"]');
  const notesKey = page.getByRole('button',{name:/^Notes \d+$/});
  const card = id => pane.locator('.pb-project-note[data-note-id="'+id+'"]');
  const tool = () => page.locator('.pb-tools button[aria-pressed=true]').getAttribute('aria-label');
  const title = 'Between sets', body = title + '\nKeep the last split visible while the swimmer rests.';
  const tile = name => page.locator('[data-board-key="'+name+'"]');
  const read = async () => (await core.rpc('pages.list',{project_id:project})).pages;
  const notes = async () => (await core.rpc('pages.list',{project_id:project})).notes;
  // Waits for the service to hold what the board already shows.
  const held = async (id, test) => {
    for (let i = 0; ; i++) {
      const found = (await notes()).find(n => n.id === id);
      if (test(found)) return found;
      assert.ok(i < 100, 'the service holds the change to ' + id);
      await page.evaluate(() => new Promise(r => setTimeout(r, 20)));
    }
  };
  // A point of bare board, clear of tiles, notes and keys, for clicking away.
  const bare = () => page.evaluate(() => {
    const port = document.querySelector('.pb-port').getBoundingClientRect();
    for (let y = port.bottom - 32; y > port.top + 32; y -= 24) for (let x = port.right - 32; x > port.left + 120; x -= 24) {
      if (document.elementFromPoint(x, y)?.matches('.pb-port,.board-plane')) return {x, y};
    }
  });
  const ground = await port.boundingBox();
  await tile('last-split').locator('iframe').waitFor();
  await tile('recovery').locator('.kit-note-paper').waitFor();
  const first = await tile('last-split').boundingBox(), second = await tile('recovery').boundingBox();
  const wide = ground.width > 1000;
  const spot = await bare();
  const grid = () => port.locator('.pb-tile').evaluateAll(nodes=>nodes.map(el=>[el.offsetLeft,el.offsetTop]));
  const beforeNotes = await grid();
  assert.equal(await notesKey.count(),0);
  // On bare ground the writer opens in Notes, leaving the plane empty of notes.
  await button('Write').click();
  await page.mouse.click(spot.x,spot.y);
  await note.waitFor();
  assert.ok(await note.evaluate(el => el === document.activeElement));
  const opened = await pane.locator('.pb-note[data-writing]').boundingBox();
  assert.equal(await notesKey.innerText().then(s=>s.replace(/\s/g,'')), 'Notes0');
  assert.equal(await port.locator('.pb-note').count(),0);
  await note.press('Escape');
  await note.waitFor({state:'detached'});
  assert.equal(await page.locator('.pb-note').count(),0);
  assert.equal(await tool(),'Select');
  assert.deepEqual(await notes(),[]);
  assert.equal(await notesKey.count(),0);
  // A project note has no place. Its count and row are independent of the card grid.
  await button('Write').click();
  await page.mouse.click(spot.x,spot.y);
  await note.waitFor();
  await page.keyboard.type(title);
  await page.keyboard.press('Enter');
  await page.keyboard.type('Keep the last split visible while the swimmer rests.');
  await take(page,'note-typing',width);
  const grown = await page.locator('.pb-note[data-writing]').boundingBox();
  assert.ok(grown.height > opened.height && await note.evaluate(el => el.scrollHeight <= el.clientHeight), 'the note grows downward');
  await note.press('Escape');
  const saved = card('between-sets');
  await saved.waitFor();
  assert.equal(await tool(),'Select');
  const made = (await notes()).find(n => n.id === 'between-sets');
  assert.equal(made.text,body);
  assert.equal(made.maker.agent,'you');
  assert.ok(!made.place && !made.on);
  assert.equal(await saved.locator('.pb-preview').textContent(),body);
  assert.equal(await saved.locator('.kit-mark').count(),1);
  assert.equal(await port.locator('[data-note-id]').count(),0);
  assert.deepEqual(await grid(),beforeNotes);
  await notesKey.click();
  await pane.waitFor({state:'detached'});
  await notesKey.click();
  await saved.waitFor();
  await page.keyboard.press('Escape');
  await pane.waitFor({state:'detached'});
  assert.equal((await read()).length,2);
  await take(page,'note-saved',width);
  // Clicking away ends writing too, and the click makes no second note.
  await button('Write').click();
  await page.mouse.click(spot.x,spot.y);
  await note.waitFor();
  await page.keyboard.type('Before the meet');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[ ] Book lanes 1 to 4');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Charge the lane pads');
  // A box ticked while the note is written toggles its line in the text, keeps the writer and its caret, and saves nothing.
  const writing = page.locator('.pb-note[data-writing]');
  const before = (await notes()).length;
  for (const kind of ['done','check']) {
    await writing.locator('.pb-note-box').first().click();
    await writing.locator('.pb-note-line').nth(1).and(page.locator('[data-kind='+kind+']')).waitFor();
    assert.ok(await note.evaluate(el => el === document.activeElement), 'the writer keeps the keyboard');
    assert.deepEqual(await note.evaluate(el => { const s = getSelection(); return [s.anchorNode.textContent, s.anchorOffset, el.contains(s.anchorNode)]; }),
      ['Charge the lane pads',20,true],'the caret stays where it was');
    assert.equal((await notes()).length,before,'a tick in the writer saves nothing');
  }
  await page.keyboard.type('!');
  assert.equal(await writing.locator('.pb-note-line').nth(2).textContent(),'Charge the lane pads!');
  await page.keyboard.press('Backspace');
  await page.locator('.pb-line > span').first().click();
  const meet = card('before-the-meet');
  await meet.waitFor();
  assert.equal(await note.count(),0);
  assert.equal(await tool(),'Select');
  assert.deepEqual((await notes()).map(n => n.text).sort(),['Before the meet\n[ ] Book lanes 1 to 4\n[ ] Charge the lane pads',body]);
  assert.deepEqual(await pane.locator('[data-note-id]').evaluateAll(nodes=>nodes.map(el=>el.dataset.noteId)),['before-the-meet','between-sets']);
  assert.equal(await notesKey.locator('b').textContent(),'2');
  await meet.click();
  // A box ticks in place in the full row.
  await meet.locator('.pb-note-box').first().click();
  await meet.locator('.pb-note-line[data-kind=done]').waitFor();
  await held('before-the-meet', n => n.text.includes('[x] Book lanes 1 to 4'));
  assert.equal(await meet.locator('.pb-note-line[data-kind=check]').count(),1);
  // An existing note emptied and ended with Escape goes to the idea bin, and comes back.
  await button('Edit note').click();
  await note.waitFor();
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  await note.press('Escape');
  await meet.waitFor({state:'detached'});
  await held('before-the-meet', n => n.binned);
  await page.getByRole('button',{name:/^Idea bin,/}).click();
  await pane.waitFor({state:'detached'});
  const binned = page.locator('.pb-bin-entry[aria-label="before-the-meet"]');
  assert.equal(await binned.locator('.pb-bin-note-line').textContent(),'Project note');
  await binned.locator('.kit-bin-pick').click();
  await button('Bring back to Notes').click();
  await binned.waitFor({state:'detached'});
  await notesKey.click();
  await meet.waitFor();
  await held('before-the-meet', n => !n.binned);
  // A long note shows one line at rest and opens in full when selected.
  const long = [body, ...Array.from({length:16}, (_, i) => '- Length ' + (i + 1) + ' at the same pace')].join('\n');
  await core.rpc('pages.edit',{project_id:project,edit:{kind:'save_note',id:'between-sets',version:made.version,text:long}});
  await saved.getByText(/Length 16/).waitFor();
  const capped = await saved.boundingBox();
  assert.equal(capped.height,(await meet.boundingBox()).height);
  await saved.click();
  await saved.locator('.pb-note-line').last().waitFor();
  assert.ok((await saved.boundingBox()).height > capped.height, 'a selected long note opens in full');
  assert.deepEqual(await pane.locator('.kit-bin-actions button').allInnerTexts(),['Edit note','Send to Codex','Move to idea bin']);
  await take(page,'note-long',width);
  // Move to idea bin, then Bring back.
  await button('Move to idea bin').click();
  await saved.waitFor({state:'detached'});
  await held('between-sets', n => n.binned);
  await button('Bring back').click();
  await saved.waitFor();
  await held('between-sets', n => !n.binned && n.text === long);

  await button('Close notes').click();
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
  const seenGround = [];
  for (const value of ['', 'Lap rhythm  ', 'W'.repeat(Math.ceil(field.width)), '', 'Lap rhythm']) {
    await sketchName.fill(value);
    const ground = await sketchName.evaluate(input => {
      const box = input.closest('.kit-field-box');
      const style = getComputedStyle(input);
      const boxRect = box.getBoundingClientRect();
      const text = document.createElement('canvas').getContext('2d');
      const prefix = style.fontStyle && style.fontStyle !== 'normal' ? style.fontStyle + ' ' : '';
      text.font = `${prefix}${style.fontWeight || '400'} ${style.fontSize || '13px'} ${style.fontFamily || 'system-ui, sans-serif'}`;
      const rem = box.querySelector(':scope > .kit-field-remaining');
      const cells = rem.querySelector(':scope > .kit-field-cells');
      const rect = rem.getBoundingClientRect();
      const focused = box.hasAttribute('data-focused');
      const w = box.offsetWidth;
      const gap = w < 128 ? (focused ? 10 : 1) : (focused ? 12 : 4);
      const measured = input.value ? input.value : input.placeholder;
      const cellsStyle = getComputedStyle(cells);
      return {
        boxLeft: boxRect.left,
        snappedRight: Math.floor(boxRect.right),
        padL: parseFloat(style.paddingLeft) || 0,
        textWidth: text.measureText(measured).width,
        gap,
        minRun: Math.min(w >= 64 ? 20 : 16, Math.max(16, Math.floor(w))),
        left: rect.left,
        right: rect.right,
        width: rect.width,
        empty: box.hasAttribute('data-empty'),
        full: box.hasAttribute('data-full'),
        mask: cellsStyle.maskImage || cellsStyle.webkitMaskImage || 'none',
      };
    });
    const contentRight = Math.ceil(ground.boxLeft + ground.padL + ground.textWidth + (ground.textWidth > 0 ? ground.gap : 0));
    const rawFree = ground.snappedRight - contentRight;
    assert.equal(ground.empty, value === '', 'empty state for ' + JSON.stringify(value));
    assert.notEqual(ground.mask, 'none', 'dither cell mask present for ' + JSON.stringify(value));
    assert.ok(Math.abs(ground.right - ground.snappedRight) <= 1, 'ground reaches the far right edge');
    if (value && rawFree <= 28) {
      assert.equal(ground.full, true, 'full field marked data-full');
      assert.ok(ground.width >= ground.minRun - 0.5 && ground.width <= 28.5, 'full field keeps its short far-end run (' + ground.width + ')');
    } else {
      assert.equal(ground.full, false, 'non-full field not marked data-full');
      assert.ok(Math.abs(ground.left - contentRight) <= 1.5, 'ground clears past text/placeholder (' + ground.left + ' vs ' + contentRight + ')');
    }
    seenGround.push({ value, left: ground.left, width: ground.width });
  }
  assert.ok(Math.abs(seenGround[0].left - seenGround[3].left) <= 1 && Math.abs(seenGround[0].width - seenGround[3].width) <= 1, 'clearing back to empty restores the empty ground');
  assert.ok(seenGround[1].left > seenGround[4].left && seenGround[1].width < seenGround[4].width, 'trailing spaces push the ground further right than trimmed text');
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
  // A plain focus transfer also ends writing and keeps the text.
  await notesKey.click();
  await saved.click();
  await button('Edit note').click();
  await note.waitFor();
  await note.evaluate(el => {
    const title = el.querySelector('.pb-note-line').firstChild;
    getSelection().collapse(title,title.length);
  });
  await page.keyboard.type(' at the pool');
  await button('Write').focus();
  await note.waitFor({state:'detached'});
  await held('between-sets', n => n.text.startsWith(title + ' at the pool\n'));
  await button('Close notes').click();
  await button('Draw').click();
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'detached'});
  assert.equal((await read()).filter(p=>p.form==='svg').length,1);

  // Writing on a card, filing from Notes and moving between cards use only the page address.
  await port.press('f');
  await button('Write').click();
  await tile('last-split').locator('.kit-tile-face').click();
  await tile('last-split').getByRole('textbox').waitFor();
  await note.fill('Keep this split');
  await note.press('Escape');
  await held('keep-this-split', n => n?.on === 'last-split' && !n.place);
  const line = tile('last-split').locator('.pb-closed .pb-entry');
  await line.waitFor();
  assert.equal(await notesKey.locator('b').textContent(),'2');
  const drag = async (from, to) => {
    const box = await from.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();
    await page.mouse.move(to.x,to.y,{steps:10});
    await page.mouse.up();
  };
  const centre = async el => {
    const b = await el.boundingBox();
    return {x:b.x+b.width/2,y:b.y+b.height/2};
  };
  const filings = () => core.calls.filter(c=>c.args.edit?.kind==='place_note' && c.args.edit.id==='keep-this-split').length;
  const prior = filings();
  await drag(line, await bare());
  await drag(line, await centre(tile('recovery')));
  await held('keep-this-split', n => n.on === 'recovery' && !n.place);
  await line.waitFor({state:'detached'});
  assert.equal(filings()-prior,1);
  if (width === 1440) {
    await notesKey.click();
    await meet.waitFor();
    await port.press('f');
    await drag(meet, await centre(tile('last-split')));
    await held('before-the-meet', n => n.on === 'last-split' && !n.place);
    await line.waitFor();
    assert.equal(await notesKey.locator('b').textContent(),'1');
    assert.equal(await port.locator('.board-plane > [data-note-id]').count(),0);
  }
  console.log('PASS '+engine.name()+' held notes '+width);

}

async function checkBoardActions(page, width, core, project, take, addPage, folder, now) {
  const button = name=>page.getByRole('button',{name,exact:true});
  const tile = name=>page.locator('[data-board-key="'+name+'"]');
  const port=page.locator('.pb-port'), board=page.locator('.board-plane');
  const first='first-length', second='turn-at-the-wall', third='last-length';
  const position=el=>el.evaluate(n=>[n.offsetLeft,n.offsetTop]);
  const fit=async()=>{await port.focus();await port.press('f');};
  await tile(first).locator('.kit-tile-face').waitFor();
  await fit(); await tile(third).locator('.kit-tile-face').waitFor();
  // Check pointer focus and keyboard focus on the region itself and inside it.
  const plain = async () => {
    const outlines = await port.evaluate(el =>
      [el, el.closest('.pb-canvas'), el.closest('.pb-workspace'), el.querySelector('.board-plane')]
        .map(n => [n.className, getComputedStyle(n).outlineStyle, getComputedStyle(n).boxShadow]));
    for (const [region, outline, shadow] of outlines) {
      assert.deepEqual([outline, shadow], ['none', 'none'], region);
    }
  };
  await port.click({position:{x:12,y:160}}); await plain();
  await page.keyboard.press('Tab'); await port.focus(); await plain();
  await page.keyboard.press('Tab'); const focus=page.locator('.kit-tile:focus-visible');
  await focus.waitFor(); await plain();
  assert.ok(await focus.evaluate(el=>{
    const token=document.body.appendChild(document.createElement('span'));
    token.style.boxShadow='var(--craft-focus)';
    const expected=getComputedStyle(token).boxShadow;token.remove();
    return getComputedStyle(el).boxShadow===expected && getComputedStyle(el).outlineStyle==='none';
  }), 'keyboard focus draws one bright frame');
  await take(page,'keyboard-focus',width);
  await fit();
  await take(page,'three-drafts',width);
  await fit();
  const a=tile(first), b=tile(second);
  const drag=async(el,dx,dy)=>{
    const box=await el.boundingBox(),x=box.x+box.width*.5,y=box.y+box.height*.5;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up();
  };
  const listed=async()=>(await core.rpc('pages.list',{project_id:project})).pages;
  async function waitPlacement(name,old) {
    await page.waitForFunction(({name,old})=>{const el=document.querySelector('[data-board-key="'+name+'"]');return el && (el.offsetTop!==old[1] || el.offsetLeft!==old[0]);},{name,old});
    for (let tries=0;!(await listed()).find(p=>(p.area?p.area+'/':'')+p.name===name)?.place;tries++) {
      assert.ok(tries<100,'the service keeps the place of '+name);await new Promise(r=>setTimeout(r,30));
    }
  }
  // The cards in the board's order, as drawn, and as the service keeps them.
  const shown=()=>board.evaluate(el=>[...el.querySelectorAll(':scope > .pb-tile[data-board-key]')].filter(n=>!n.dataset.boardKey.includes('/'))
    .sort((x,y)=>parseFloat(x.style.top)-parseFloat(y.style.top)||parseFloat(x.style.left)-parseFloat(y.style.left)).map(n=>n.dataset.boardKey));
  const kept=async()=>(await listed()).filter(p=>!p.area).sort((x,y)=>(y.rank??y.time)-(x.rank??x.time)||x.name.localeCompare(y.name)).map(p=>p.name);
  const place=el=>el.evaluate(n=>[parseFloat(n.style.left),parseFloat(n.style.top)]);
  // A real drag: the card lifts and stays under the pointer, the cards of its bucket open a gap where it would land and
  // slide aside, and the drop settles it there; the service keeps that order.
  {
    const start=await shown();
    assert.deepEqual(start,await kept());
    const moving=tile(start[2]), front=tile(start[0]);
    await moving.locator('.kit-tile-face').click({trial:true});
    const frontAt=await place(front), startRect=await moving.boundingBox();
    const from=await moving.locator('.kit-tile-face').boundingBox(), aim=await front.locator('.kit-tile-face').boundingBox();
    const sx=from.x+from.width/2, sy=from.y+from.height/2, tx=aim.x+aim.width/4, ty=aim.y+aim.height/2, steps=8;
    await page.mouse.move(sx,sy);
    await page.mouse.down();
    for (let i=1;i<=steps;i++) {
      await page.mouse.move(sx+(tx-sx)*i/steps,sy+(ty-sy)*i/steps);
      const cur=await moving.boundingBox();
      assert.ok(Math.abs(cur.x-startRect.x-(tx-sx)*i/steps)<2,`the lifted card stays under the pointer at step ${i} at ${width}`);
    }
    assert.notEqual(await moving.getAttribute('data-lifted'),null,'the dragged card lifts');
    await page.waitForFunction(at=>{const slot=document.querySelector('.pb-slot');return slot && parseFloat(slot.style.left)===at[0];},frontAt);
    assert.ok((await place(front))[0]>frontAt[0],'the first card slides aside to open the gap');
    await take(page,'reorder-drag',width);
    await page.mouse.up();
    await page.waitForFunction(()=>!document.querySelector('[data-ordering],.pb-slot'));
    await page.waitForFunction(()=>document.getAnimations().every(a=>a.playState!=='running' || !a.effect?.target?.closest?.('.pb-tile')));
    assert.deepEqual(await place(moving),frontAt,'the dropped card settles in the gap');
    const wanted=[start[2],start[0],start[1]];
    assert.deepEqual(await shown(),wanted);
    for (let tries=0; JSON.stringify(await kept())!==JSON.stringify(wanted); tries++) {
      assert.ok(tries<100,'the service keeps the dropped order');
      await new Promise(r=>setTimeout(r,30));
    }
    assert.ok((await listed()).every(p=>p.place==null),'a card has no place of its own');
  }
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
  await button('Delete sketch').waitFor();
  assert.equal(await target.getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await tileBoxes(), boxes, 'selection preserves tile and neighbour bounds at ' + width);
  assert.notEqual(await shadow(), atRest, 'the selected tile has a glow');
  assert.equal(await target.evaluate(el => el.getAnimations().length), 0, 'selection stays still');
  await take(page,'selected-delete',width);
  const field=page.getByPlaceholder('Note to the agent');
  await button('Send to agent').click();
  await field.fill('Keep');await field.press('Backspace');assert.equal(await field.inputValue(),'Kee'); await field.press('Escape');
  await button('Delete sketch').click();await a.waitFor({state:'detached'});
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
  await page.locator('.pb-bin-entry .kit-bin-pick').first().click();
  await button('Bring back to board').click();await tile(third).locator('.kit-tile[data-state=truth]').waitFor();
  await button('Close idea bin').click();
  await tile(third).locator('.kit-tile').focus();await page.keyboard.press('Space');
  await button('Move to idea bin').click();await tile(third).waitFor({state:'detached'});
  await page.getByRole('button',{name:/^Idea bin, 1/}).click();
  // The entry says when time deletes it. The window reads a fixed clock, so the binned time moves onto that clock; the
  // entry then goes for good, since a moved time no longer matches the record bringing back reads.
  onFixedClock(folder,now);
  const entry=page.locator('.pb-bin-entry').first();
  await entry.locator('.kit-bin-leaves').filter({hasText:'leaves in 30 days'}).waitFor();
  await entry.locator('.kit-bin-pick').click();await button('Bring back to board').waitFor();
  const actions=entry.locator('.kit-bin-actions .kit-key');
  assert.deepEqual(await actions.allInnerTexts(),['Bring back to board','Open page','Delete page for good']);
  assert.deepEqual(await actions.evaluateAll(keys=>keys.map(k=>k.dataset.rank)),['ordinary','quiet','quiet']);
  const lines=await actions.evaluateAll(keys=>keys.map(k=>Math.round(k.getBoundingClientRect().top)));
  assert.equal(new Set(lines).size,1,'the bin entry keys stand on one line at '+width);
  assert.ok(await actions.evaluateAll(keys=>keys.every(k=>k.scrollWidth<=k.clientWidth+1)),'no bin key is cut at '+width);
  const side=page.getByRole('complementary',{name:'Idea bin'});
  assert.match(await side.locator('.kit-pane-head small').innerText(),/^1 item, \d+ (B|KB|MB)$/);
  assert.match(await side.locator('.kit-bin-counts').innerText(),/^1 page(, \d+ version files?)?$/);
  await side.locator('.kit-bin-foot').getByRole('button',{name:'Delete 1 page for good',exact:true}).waitFor();
  await take(page,'bin-actions',width);
  await button('Delete page for good').click();await button('Delete page for good').waitFor({state:'detached'});
  assert.ok(!(await listed()).some(p=>p.name===third));
  await button('Close idea bin').click();
  await addPage('Relay start','Start at the signal.','training');
  await addPage('Relay finish','Touch with both hands.','training');
  await fit();const left=tile('training/relay-start'), right=tile('training/relay-finish');
  await left.locator('.kit-tile-face').waitFor();await fit();
  // An area moves as a whole: its cards move by one offset, the service keeps one place for them, and nothing else moves.
  const fixed=await position(right),old=await position(left),other=await position(a);
  await drag(board.locator('[data-area=training] h2'),32,-32);await waitPlacement('training/relay-start',old);
  const next=await position(left), neighbour=await position(right);
  assert.deepEqual(next.map((v,i)=>v-old[i]),neighbour.map((v,i)=>v-fixed[i]));
  assert.equal(new Set((await listed()).filter(p=>p.area==='training').map(p=>JSON.stringify(p.place))).size,1);
  assert.deepEqual(await position(a),other);
}

/** The board's order: each area sorts itself into Waiting on you, Being built and Built, newest first; a bucket with no
 *  pages is not drawn and a lone bucket has no heading, with no rule anywhere between buckets; Built folds all but its
 *  two newest into one row that opens in place; a card holds its notes and opens them in place; the pages of a topic
 *  (linked by --on) stand side by side under its name; nothing overlaps at any zoom. */
async function checkOrder({core, project, folder, windowAt, out, now}) {
  const index = path.join(folder,'.align52/project/pages/index.json'), notesFile = path.join(folder,'.align52/project/pages/notes.json');
  fs.writeFileSync(index,'{}');
  fs.rmSync(notesFile,{force:true});
  let clock = now - 3600000;
  const edit = e => core.rpc('pages.edit',{project_id:project,edit:e});
  const show = async (area, name, title, hue, {state='draft', threads=[], text}={}) => {
    clock += 60000;
    await core.rpc('fixture.clock',{now:clock});
    const file = name+'.html';
    const html = '<html><body style="margin:0"><svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 400 250"><rect width="400" height="250" fill="'+hue+
      '"/><text x="24" y="44" font-family="sans-serif" font-size="18" fill="#e8ecef">'+title+'</text><rect x="24" y="72" width="220" height="110" rx="6" fill="#ffffff" fill-opacity=".12"/>'+
      '<rect x="264" y="72" width="112" height="50" rx="6" fill="#ffffff" fill-opacity=".2"/></svg></body></html>';
    await core.rpc('pages.upload',{name:file,offset:0,bytes:[...Buffer.from(html)]});
    await edit({kind:'show',files:[file],area,name,title,anchors:[],pieces:[],threads});
    if (state === 'truth') await edit({kind:'built',name:area+'/'+name});
    if (state === 'chosen') await edit({kind:'chosen',name:area+'/'+name,text});
  };
  for (const [name,title,hue] of [['idea-bin','Idea bin: agents clean up, the person empties','#2b3a55'],['update-notice','Update notice','#38305a'],
    ['update-resume','Terminals across an update','#283f4a'],['tab-window','Every tab can become its own window','#3a3448'],['note-editing','Notes','#2f3d34']])
    await show('app',name,title,hue,{state:'truth'});
  await show('app','terminal-find','Terminal search','#1d4a52',{state:'truth'});
  await show('app','session-model','Model and effort for new sessions','#423a2a',{state:'truth'});
  await show('app','statistics-usage','Statistics: exact usage','#24324a',{state:'chosen',text:'API value: chosen B, Total in two halves, tokens left and value right.'});
  await show('app','paid-cloud-ideas','Paid Cloud Ideas','#4a2f3c');
  await show('app','remote-targets','Remote & Container Targets: Free / BYO','#1b4787');
  await show('app','remote-targets-screens','Remote & Container Targets: Screens','#17506a',{threads:['app/remote-targets']});
  await show('app','remote-targets-build','Remote targets: build plan','#164a3c',{threads:['app/remote-targets']});
  // Shown on pages of another area: one being built, one folded away in Built.
  await show('ideas','dither-hero','Dither hero','#3c2f4a',{threads:['app/statistics-usage']});
  await show('ideas','strand-landing','Strand landing','#2f3f4a',{threads:['app/update-notice']});
  await show('ideas','ribbon-mark','Ribbon mark','#4a3f2f');
  await show('site','hero-dissolve-live','Align52 4.0.1: A project board','#101820',{state:'truth'});
  clock += 60000; await core.rpc('fixture.clock',{now:clock});
  await edit({kind:'note',target:'app/terminal-find',text:'Chosen: C, the corner field with a list of every matching line.'});
  for (const text of ['Chosen: A, the effort band, coloured in each agent’s own colour throughout.',
    'Approved as drawn: ⌘N opens the sheet at once, agents only, slider replaces the ladder everywhere, no Weekly in the sheet.',
    'Proven with real pointer clicks on points and on the track, a drag across points and the arrow keys.']) {
    clock += 60000; await core.rpc('fixture.clock',{now:clock});
    await edit({kind:'note',target:'app/session-model',text});
  }
  await core.rpc('fixture.clock',{now});
  // Recorded makers, as the twelve page fixture does: no agent needs to run.
  const pages = JSON.parse(fs.readFileSync(index));
  const makers = {'app/remote-targets':'agy','app/paid-cloud-ideas':'agy','app/remote-targets-screens':'codex'};
  for (const [key,p] of Object.entries(pages)) p.maker = {agent:makers[key] ?? 'claude', session:null};
  fs.writeFileSync(index,JSON.stringify(pages));
  const notes = JSON.parse(fs.readFileSync(notesFile));
  for (const note of Object.values(notes.notes ?? notes)) if (note && typeof note === 'object' && note.maker) note.maker = {agent:'claude', session:null};
  fs.writeFileSync(notesFile,JSON.stringify(notes));

  const page = await windowAt(1600, 1500);
  let reordered;
  try {
    const port = page.locator('.pb-port'), plane = page.locator('.board-plane');
    const tile = name => page.locator('[data-board-key="'+name+'"] > .kit-tile');
    await tile('app/session-model').locator('.kit-tile-face').waitFor();
    const zoom = async value => {
      await page.locator('.zoom-bar').evaluate((el,z)=>{el.value=String(Math.round(1000*Math.log(z/.1)/Math.log(50)));el.dispatchEvent(new Event('input',{bubbles:true}));},value);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    };
    const frame = async area => {
      await page.evaluate(({project,area}) => window.dispatchEvent(new CustomEvent('align52-board-frame',{detail:{project,area}})),{project,area});
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    };
    const heads = area => plane.evaluate((el,area) => [...el.querySelectorAll('.pb-bucket')].filter(h => {
      const region = el.querySelector('[data-area="'+area+'"]').getBoundingClientRect(), r = h.getBoundingClientRect();
      return r.left >= region.left && r.right <= region.right && r.top >= region.top && r.bottom <= region.bottom;
    }).map(h => h.textContent), area);
    // No two things on the board overlap: every card, heading, topic name, small still and fold key.
    const clear = async (label, sets = ['.pb-tile','.pb-bucket','.pb-topic','.pb-mini','.pb-fold-key .kit-key']) => {
      const boxes = await plane.evaluate((el,sets) => sets.flatMap(sel => [...el.querySelectorAll(sel)].map(n => {
        const r = n.getBoundingClientRect();
        return {what:sel+' '+(n.closest('[data-board-key]')?.dataset.boardKey ?? n.dataset.noteId ?? n.textContent.slice(0,24)), x:r.left, y:r.top, w:r.width, h:r.height};
      })).filter(b => b.w && b.h), sets);
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        assert.ok(a.x + a.w <= b.x + .5 || b.x + b.w <= a.x + .5 || a.y + a.h <= b.y + .5 || b.y + b.h <= a.y + .5,
          label+': '+a.what+' overlaps '+b.what);
      }
      return boxes.length;
    };
    const inside = async (inner, outer, label) => {
      const [a, b] = [await inner.boundingBox(), await outer.boundingBox()];
      assert.ok(a.x >= b.x - .5 && a.y >= b.y - .5 && a.x + a.width <= b.x + b.width + .5 && a.y + a.height <= b.y + b.height + .5, label);
    };
    await frame('app'); await zoom(1);
    // Buckets present in order with their counts; a bucket with no pages is not drawn; a lone bucket has no heading.
    assert.deepEqual(await heads('app'), ['Waiting on you4','Being built1','Built7']);
    assert.deepEqual(await heads('ideas'), []);
    assert.deepEqual(await heads('site'), []);
    // Buckets are set apart by space and their heading alone: no rule, line or dot between them.
    const rules = await plane.evaluate(el => [...el.querySelectorAll('*')].filter(n => !n.closest('.kit-tile,.pb-mini,.kit-key')).flatMap(n => {
      const r = n.getBoundingClientRect(), cs = getComputedStyle(n);
      const painted = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none' ||
        ['Top','Bottom','Left','Right'].some(side => cs['border'+side+'Style'] !== 'none' && parseFloat(cs['border'+side+'Width']) > 0);
      const thin = r.width && r.height && (r.height <= 3 && r.width >= 24 || r.width <= 3 && r.height >= 24);
      const ruled = n.matches('.pb-bucket,.pb-topic') && (cs.boxShadow !== 'none' || painted);
      return (thin && painted) || ruled || n.tagName === 'HR' ? [n.className || n.tagName] : [];
    }));
    assert.deepEqual(rules, [], 'no separator lines on the board');
    // Waiting on you: the topic's pages side by side under its name, the page linked to nothing apart.
    const topic = page.locator('.pb-topic');
    assert.deepEqual(await topic.allTextContents(), ['remote-targets']);
    const xs = {};
    for (const name of ['paid-cloud-ideas','remote-targets-build','remote-targets-screens','remote-targets']) xs[name] = await tile('app/'+name).boundingBox();
    const label = await topic.boundingBox();
    assert.ok(Math.abs(label.x - xs['remote-targets-build'].x) < 1, 'the topic name stands over its newest page');
    assert.ok(xs['remote-targets-build'].x < xs['remote-targets-screens'].x && xs['remote-targets-screens'].x < xs['remote-targets'].x);
    assert.ok(xs['paid-cloud-ideas'].x > xs['remote-targets'].x, 'a page linked to nothing stands outside the topic');
    // Built keeps two cards and folds five into one row with a key that says what it does.
    const unfold = page.getByRole('button',{name:'Unfold 5 older'});
    await unfold.waitFor();
    assert.equal(await page.locator('.pb-mini').count(), 5);
    assert.equal(await page.locator('[data-board-key^="app/"] > .kit-tile[data-state=truth]').count(), 2);
    // A folded count hangs below the face, inside the card's place on the board.
    const held = name => page.locator('[data-board-key="'+name+'"]');
    const card = held('app/session-model');
    assert.equal(await card.locator('.pb-closed').count(), 1);
    assert.equal(await card.locator('.pb-note-reading').textContent(), 'Notes 3');
    await inside(card.locator('.pb-closed'), card, 'the preview belongs to its card');
    assert.equal(await held('app/statistics-usage').locator('.pb-closed').count(), 1, 'what was chosen is a note in the card');
    assert.ok(await clear('at rest') > 20);
    if (out) {
      await page.evaluate(() => document.fonts.ready);
      const shoot = async (name, locator, pad = 24) => {
        const b = await locator.boundingBox();
        await page.screenshot({path:path.join(out,name+'.png'), clip:{x:Math.max(0,b.x-pad), y:Math.max(0,b.y-pad), width:b.width+2*pad, height:b.height+2*pad}});
      };
      await shoot('area', page.locator('[data-area=app]'));
      const t = await topic.boundingBox(), last = xs['paid-cloud-ideas'];
      await page.screenshot({path:path.join(out,'topic.png'), clip:{x:t.x-24, y:t.y-72, width:last.x+last.width-t.x+48, height:last.y+last.height-t.y+96}});
      await frame('ideas'); await zoom(1);
      await shoot('drafts', page.locator('[data-area=ideas]'));
      await frame('app'); await zoom(1);
    }
    // The reader overlays the board. An upward reader leaves the face's lower edge bare.
    const closed = await card.boundingBox(), face = await tile('app/session-model').boundingBox();
    const below = await tile('app/statistics-usage').boundingBox();
    await card.getByRole('button',{name:'Read 3 notes'}).click();
    await page.waitForFunction(() => document.querySelectorAll('[data-board-key="app/session-model"] .pb-open .pb-entry').length === 3);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.match(await card.locator('.pb-open .pb-note-text').first().textContent(), /^Proven with real pointer clicks/);
    assert.deepEqual(await tile('app/session-model').boundingBox(), face);
    assert.deepEqual(await card.boundingBox(), await card.locator('.pb-open[data-up]').count() ? face : closed);
    assert.deepEqual(await tile('app/statistics-usage').boundingBox(), below, 'a card beside it keeps its place');
    await clear('notes opened');
    if (out) await page.screenshot({path:path.join(out,'notes.png'), clip:await (async () => {
      const a = await card.locator('.kit-tile').boundingBox(), b = await card.locator('.pb-open').boundingBox();
      return {x:a.x-48, y:Math.min(a.y,b.y)-48, width:a.width+96, height:a.height+b.height+96};
    })()});
    await card.getByRole('button',{name:'Fold notes'}).click();
    // Unfolded in place: seven built cards, and the key says it folds them again.
    await unfold.click();
    await page.getByRole('button',{name:'Fold 5 older'}).waitFor();
    assert.equal(await page.locator('[data-board-key^="app/"] > .kit-tile[data-state=truth]').count(), 7);
    assert.equal(await page.locator('.pb-mini').count(), 0);
    await clear('unfolded');
    // The camera moved with the wheel so that the things given stand in the middle of the board.
    const center = async (...locators) => {
      const boxes = await Promise.all(locators.map(l => l.boundingBox()));
      const v = await port.boundingBox();
      const x = (Math.min(...boxes.map(b => b.x)) + Math.max(...boxes.map(b => b.x + b.width))) / 2;
      const y = (Math.min(...boxes.map(b => b.y)) + Math.max(...boxes.map(b => b.y + b.height))) / 2;
      await port.dispatchEvent('wheel', {deltaX:x - v.x - v.width / 2, deltaY:y - v.y - v.height / 2, bubbles:true, cancelable:true});
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    };
    // The pointer on the board's ground, over no card.
    const away = async () => {
      const at = await port.evaluate(el => {
        const r = el.getBoundingClientRect();
        for (let y = r.bottom - 40; y > r.top + 80; y -= 37) for (let x = r.left + 80; x < r.right - 80; x += 41) {
          const hit = document.elementFromPoint(x, y);
          if (hit && el.contains(hit) && !hit.closest('.pb-tile,.pb-mini,.board-zoom,.pb-tools,.pb-selection,button,h2')) return {x, y};
        }
      });
      await page.mouse.move(at.x, at.y);
    };
    const lit = () => plane.evaluate(el => [...el.querySelectorAll('[data-lit]')].map(n => n.dataset.boardKey ?? n.dataset.miniKey).sort());
    const dimmed = () => plane.evaluate(el => el.querySelectorAll('[data-dim]').length);
    const still = () => page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !Number.isFinite(a.effect?.getTiming().iterations)));
    // A click on the board's ground lets go of what is selected.
    const ground = async () => { await away(); await page.mouse.down(); await page.mouse.up(); };
    const shootAround = async (name, locators, pad = 48) => {
      if (!out) return;
      const boxes = await Promise.all(locators.map(l => l.boundingBox()));
      const x = Math.max(0, Math.min(...boxes.map(b => b.x)) - pad), y = Math.max(0, Math.min(...boxes.map(b => b.y)) - pad);
      const viewport = page.viewportSize();
      const right = Math.min(viewport.width, Math.max(...boxes.map(b => b.x + b.width)) + pad);
      const bottom = Math.min(viewport.height, Math.max(...boxes.map(b => b.y + b.height)) + pad);
      await page.screenshot({path:path.join(out,name+'.png'), clip:{x, y, width:right - x, height:bottom - y}});
    };
    // A card shown on another page names that page in one line under its title, cut short with an ellipsis.
    const build = tile('app/remote-targets-build'), link = build.locator('.pb-link');
    assert.match(await link.textContent(), /^on Remote & Container Targets/);
    await inside(link, build, 'the link line is inside its card');
    assert.deepEqual(await link.evaluate(el => [getComputedStyle(el).whiteSpace, getComputedStyle(el).textOverflow]), ['nowrap','ellipsis']);
    assert.equal(await tile('app/remote-targets').locator('.pb-link').count(), 0, 'the page others are shown on carries no line');
    // With the pointer elsewhere nothing is lit or dimmed; on a card, the cards it is linked with light up wherever they
    // stand, in another area and another bucket, and the rest step back a little.
    await away();
    assert.deepEqual([await lit(), await dimmed()], [[], 0]);
    const usage = tile('app/statistics-usage');
    await center(usage); await usage.hover();
    assert.deepEqual(await lit(), ['ideas/dither-hero']);
    assert.ok(await dimmed() > 10);
    await still();
    assert.equal(await page.locator('[data-board-key="app/paid-cloud-ideas"]').evaluate(n => getComputedStyle(n).opacity), '0.55');
    assert.equal(await page.locator('[data-board-key="app/statistics-usage"]').evaluate(n => getComputedStyle(n).opacity), '1');
    assert.notEqual(await tile('ideas/dither-hero').evaluate(n => getComputedStyle(n).boxShadow),
      await tile('ideas/strand-landing').evaluate(n => getComputedStyle(n).boxShadow), 'a lit card glows');
    await away();
    assert.deepEqual([await lit(), await dimmed()], [[], 0]);
    // Folded away, a linked page lights in the fold; on a small still, its links light too.
    await page.getByRole('button',{name:'Fold 5 older'}).evaluate(key => key.click());
    await unfold.waitFor();
    const strand = tile('ideas/strand-landing'), mini = page.locator('[data-mini-key="app/update-notice"]');
    await center(strand); await strand.hover();
    assert.deepEqual(await lit(), ['app/update-notice']);
    await zoom(.6); await center(strand, mini); await strand.hover(); await still();
    await shootAround('links-fold', [strand, page.locator('.pb-fold-key'), mini]);
    await zoom(1);
    await center(mini); await mini.hover();
    assert.deepEqual(await lit(), ['ideas/strand-landing']);
    // Selected, a card keeps its links lit with the pointer away.
    await center(usage); await usage.click(); await away();
    assert.deepEqual(await lit(), ['ideas/dither-hero']);
    await zoom(.6); await center(usage, tile('ideas/dither-hero')); await usage.hover(); await still();
    await shootAround('links-hover', [usage, tile('ideas/dither-hero')]);
    await zoom(1); await away();
    await page.keyboard.press('Escape');
    await ground();
    // A click on the line goes to the page it names, as Show on board does: framed and selected; a folded page unfolds.
    await center(build); await link.click(); await away();
    await page.waitForFunction(() => document.querySelector('[data-board-key="app/remote-targets"] > .kit-tile')?.getAttribute('aria-pressed') === 'true');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const portBox = await port.boundingBox(), target = await tile('app/remote-targets').boundingBox();
    assert.ok(target.x >= portBox.x && target.y >= portBox.y && target.x + target.width <= portBox.x + portBox.width &&
      target.y + target.height <= portBox.y + portBox.height, 'the page the line names is in view');
    assert.deepEqual(await lit(), ['app/remote-targets-build','app/remote-targets-screens']);
    if (out) await page.screenshot({path:path.join(out,'link-jump.png')});
    await center(strand); await strand.locator('.pb-link').click();
    await page.getByRole('button',{name:'Fold 5 older'}).waitFor();
    await page.waitForFunction(() => document.querySelector('[data-board-key="app/update-notice"] > .kit-tile')?.getAttribute('aria-pressed') === 'true');
    await away();
    await page.keyboard.press('Escape');
    await ground();
    await clear('jumped');
    // A dragged card lifts, its bucket opens a gap where it would land and the others slide aside; the drop settles it
    // and the order is kept. A topic moves as one; its own pages trade places within it; no card leaves its bucket.
    await frame('app'); await zoom(1); await center(tile('app/remote-targets-build'), tile('app/paid-cloud-ideas'));
    const drafts = ['app/remote-targets-build','app/remote-targets-screens','app/remote-targets','app/paid-cloud-ideas'];
    const waiting = () => plane.evaluate((el, names) => names.map(name => el.querySelector('[data-board-key="'+name+'"]'))
      .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top) || parseFloat(a.style.left) - parseFloat(b.style.left)).map(n => n.dataset.boardKey), drafts);
    const kept = async () => (await core.rpc('pages.list',{project_id:project})).pages.filter(p => p.area === 'app' && p.state === 'draft')
      .sort((a, b) => (b.rank ?? b.time) - (a.rank ?? a.time) || a.name.localeCompare(b.name)).map(p => 'app/' + p.name);
    const keeps = async wanted => {
      for (let tries = 0; JSON.stringify(await kept()) !== JSON.stringify(wanted); tries++) {
        assert.ok(tries < 100, 'the service keeps the dropped order'); await new Promise(r => setTimeout(r, 30));
      }
    };
    const place = name => page.locator('[data-board-key="'+name+'"]').evaluate(n => [parseFloat(n.style.left), parseFloat(n.style.top)]);
    const dragOnto = async (name, onto, hold) => {
      const from = await tile(name).locator('.kit-tile-face').boundingBox(), aim = await tile(onto).locator('.kit-tile-face').boundingBox();
      const sx = from.x + from.width / 2, sy = from.y + from.height / 2;
      await page.mouse.move(sx, sy); await page.mouse.down();
      await page.mouse.move(aim.x + aim.width / 4, aim.y + aim.height / 2, {steps:10});
      await hold?.();
      await page.mouse.up();
      await page.waitForFunction(() => !document.querySelector('[data-ordering],.pb-slot'));
      await still();
    };
    assert.deepEqual(await waiting(), drafts);
    assert.deepEqual(await kept(), drafts);
    await shootAround('reorder-rest', [page.locator('.pb-bucket[data-bucket=wait]'), tile('app/paid-cloud-ideas')]);
    const firstAt = await place('app/remote-targets-build');
    await dragOnto('app/paid-cloud-ideas', 'app/remote-targets-build', async () => {
      await page.waitForFunction(at => parseFloat(document.querySelector('.pb-slot')?.style.left) === at[0], firstAt);
      assert.ok((await place('app/remote-targets-build'))[0] > firstAt[0], 'the topic slides aside to open the gap');
      assert.notEqual(await page.locator('[data-board-key="app/paid-cloud-ideas"]').getAttribute('data-lifted'), null, 'the dragged card lifts');
      await still();
      assert.equal(await plane.locator('.pb-slot').evaluate(el=>el.offsetHeight),
        await tile('app/paid-cloud-ideas').evaluate(el=>el.offsetHeight),'the bare drop slot ends at the face');
      await clear('dragging', ['.pb-tile:not([data-lifted])','.pb-bucket','.pb-topic','.pb-slot']);
      await shootAround('reorder-drag', [page.locator('.pb-bucket[data-bucket=wait]'), tile('app/remote-targets')]);
    });
    const front = ['app/paid-cloud-ideas','app/remote-targets-build','app/remote-targets-screens','app/remote-targets'];
    assert.deepEqual(await waiting(), front);
    assert.deepEqual(await place('app/paid-cloud-ideas'), firstAt, 'the dropped card settles in the gap');
    await shootAround('reorder-drop', [page.locator('.pb-bucket[data-bucket=wait]'), tile('app/remote-targets')]);
    await keeps(front);
    // Within its topic a page trades places with the topic's others; the topic's name stands over its first.
    await dragOnto('app/remote-targets', 'app/remote-targets-build');
    const topicFirst = ['app/paid-cloud-ideas','app/remote-targets','app/remote-targets-build','app/remote-targets-screens'];
    assert.deepEqual(await waiting(), topicFirst);
    assert.ok(Math.abs((await topic.boundingBox()).x - (await tile('app/remote-targets').boundingBox()).x) < 1);
    await keeps(topicFirst);
    // Over another bucket, a card goes back to its place and the order stays.
    await dragOnto('app/remote-targets-screens', 'app/terminal-find');
    assert.deepEqual(await waiting(), topicFirst);
    await keeps(topicFirst);
    await clear('reordered');
    reordered = topicFirst;
    await page.getByRole('button',{name:'Fold 5 older'}).evaluate(key => key.click());
    await unfold.waitFor();
    for (const z of [.7, .5]) { await zoom(z); await clear('zoom '+z); }
    // Far out the board reads as drawn: area and bucket names keep their size, cards shrink to their stills.
    await port.focus(); await page.keyboard.press('f'); await zoom(.34);
    await page.locator('[data-overview] .pb-bucket').first().waitFor();
    assert.equal(await page.locator('[data-overview] .pb-tile .kit-tile-words').evaluateAll(ns => ns.every(n => getComputedStyle(n).visibility === 'hidden')), true);
    const sizes = await page.locator('[data-overview] .pb-bucket').evaluateAll(ns => ns.map(n => n.getBoundingClientRect().height));
    assert.ok(sizes.every(h => Math.abs(h - 14) < 1.5), 'bucket names keep their size far out: ' + sizes);
    await clear('zoomed out', ['.pb-tile > .kit-tile','.pb-mini']);
    if (out) await page.screenshot({path:path.join(out,'zoomed-out.png')});
  } finally { await page.close(); }
  // The order survives a reload: a new window draws the bucket as it was left.
  const again = await windowAt(1600, 1500);
  try {
    await again.locator('[data-board-key="app/paid-cloud-ideas"] > .kit-tile').waitFor();
    const order = await again.locator('.board-plane').evaluate(el => [...el.querySelectorAll(':scope > .pb-tile[data-board-key^="app/"]')]
      .filter(n => n.querySelector('.kit-tile[data-state=draft]') && !n.querySelector('.pb-closed'))
      .sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top) || parseFloat(a.style.left) - parseFloat(b.style.left)).map(n => n.dataset.boardKey));
    assert.deepEqual(order, reordered);
  } finally { await again.close(); }
  console.log('PASS '+engine.name()+' board order');
}

/** A deterministic two-row board. Change only the notes, keeping every page and rank fixed. */
function leafFixture(records,project,now) {
  const {emptyBoard} = require('./motion-pages.cjs');
  const pages = ['Poolside timer','Last split','Rest interval','Distance','Stroke count','Best pace','Time in water','Recovery'].map((title,i) => ({
    name:title.toLowerCase().replaceAll(' ','-'), title, form:'html', files:[], maker:{agent:i%2?'codex':'claude'},
    time:now-i*86400000, version:'v'+i, state:'draft', pieces:[], threads:[], anchors:[], described_files_changed:false,
  }));
  const note = (id,text,i,agent='you') => ({id:String(id),text,on:pages[i]?.name,time:now-id*60000,version:'v'+id,maker:{agent}});
  const projectNotes = [note(10,'Bring the watch to the pool on Friday.'),note(11,'Check the lap counter in lane four.',null,'claude')];
  const short = note(1,'Keep the split in sight.',1);
  const long = note(1,'Keep the last split visible while the swimmer rests. Show the difference from the previous length in seconds. When the next length starts, leave both times in place until the first turn. Check the display from the far side of the pool before we settle on the type size. We should be able to read it from the changing rooms.',1);
  const five = [short,note(2,'I moved the rest time below the split so the two numbers stay together.',1,'claude'),
    note(3,'Try it with the clock running at the next training session.',1),note(4,'The last length is saved locally.',1,'codex'),note(5,'Start with lane four.',1)];
  let notes=[],version=1,wake;
  const edits=[], reads=[];
  const publish = next => { notes=next; version++; wake?.(); };
  const projectFixture = Object.assign(async (name,args) => {
    if (name==='pages.list') {
      if(args.since===String(version)) await new Promise(resolve=>wake=resolve);
      return {version:String(version),areas:[],pages,notes:[...projectNotes,...notes],tidy:{free:['poolside-timer'],due:{'poolside-timer':now+2*86400000}}};
    }
    if (name==='pages.content') {
      reads.push([args.name,args.version,args.offset]);
      const card=pages.find(p=>p.name===args.name), i=pages.indexOf(card);
      const value=['01:32','46.9 s','00:30','800 m','18','42.8 s','18:56','02:00'][i];
      const svg='<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 400 225"><rect width="400" height="225" fill="'+
        ['#0e5a64','#1b4787','#17663f','#264665'][i%4]+'"/><text x="24" y="46" font-family="sans-serif" font-size="18" fill="#c6deda">'+
        card.title+'</text><text x="22" y="141" font-family="monospace" font-size="69" fill="#f3f5ea">'+value+
        '</text><path d="M24 173 H376" stroke="#799998"/><text x="24" y="201" font-family="sans-serif" font-size="14" fill="#c6deda">Lane 4　 Set '+(i+1)+'</text></svg>';
      return {...card,file:card.name+'.html',bytes:[...Buffer.from('<html><body>'+svg+'</body></html>')]};
    }
    if (name==='pages.edit') {
      edits.push(args.edit);
      if (args.edit.kind==='remove_from_board') return 'removed';
    }
    if (name==='pages.take_back') edits.push({kind:name,record:args.record});
    return null;
  },{calls:[...emptyBoard.calls,'pages.content','pages.edit','pages.upload','pages.take_back']});
  const copy=boardWindow(records,project);
  copy.projects.find(p=>p.id===project).folder='~/Projects/Tidepool';
  return {copy,projectFixture,publish,edits,pages,note,short,long,five,reads};
}

async function checkLeaves(browser,url,records,project,now,take) {
  for (const width of [1440,720]) {
    const {copy,projectFixture,publish,edits,pages,note,short,long,five}=leafFixture(records,project,now);
    const p=await open(browser,{label:'workspace',url,records:copy,query:'?project='+project+'&window=w1',
      viewport:{width,height:900},dpr:1,fixed:now,projectFixture});
    p.setDefaultTimeout(4500);
    try {
      const port=p.locator('.pb-port'), card=i=>p.locator('[data-board-key="'+pages[i].name+'"]');
      const target=card(1), opened=target.locator('.pb-open'), preview=target.locator('.pb-closed .pb-byline strong');
      const key=name=>p.getByRole('button',{name,exact:true});
      const settle=()=>p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
      const grid=()=>port.locator('.pb-tile').evaluateAll(nodes=>nodes.map(n=>({
        name:n.dataset.boardKey,x:n.offsetLeft,y:n.offsetTop,w:n.offsetWidth,h:n.offsetHeight,face:n.querySelector('.kit-tile').offsetHeight,
      })));
      const trayBelow=async (holder,hasCount) => {
        const measured=await holder.evaluate(el=>{
          const face=el.querySelector('.kit-tile'), card=face.getBoundingClientRect(), tile=el.getBoundingClientRect();
          const count=el.querySelector('.pb-closed:not([aria-hidden])')?.getBoundingClientRect();
          const tray=el.closest('.pb-port').querySelector('.pb-selection[data-card]').getBoundingClientRect();
          const bottom=count?.bottom ?? card.bottom, gap=6*Math.min(1,card.width/face.offsetWidth);
          const hit=document.elementFromPoint(card.left+card.width/2,bottom+gap/2);
          return {name:el.dataset.boardKey,hasCount:!!count,card:card.bottom,bottom,tile:tile.bottom,
            tray:tray.top,gap:tray.top-bottom,expected:gap,hitCard:el.contains(hit)};
        });
        assert.ok(measured.hasCount===hasCount && Math.abs(measured.tile-measured.bottom)<=.5 &&
          Math.abs(measured.gap-measured.expected)<=.5 && !measured.hitCard,JSON.stringify({width,...measured}));
      };
      const picture=async name=>{
        await p.mouse.move(1,1);
        await settle();
        assert.equal(await p.locator('.pb-byline').evaluateAll(rows=>rows.some(r=>r.scrollWidth>r.clientWidth)),false);
        await take(p,'leaf-'+name,width);
      };
      const frame=async (zoom,y,holder=target) => {
        await p.locator('.zoom-bar').evaluate((el,z)=>{
          el.value=String(Math.round(1000*Math.log(z/.1)/Math.log(50)));el.dispatchEvent(new Event('input',{bubbles:true}));
        },zoom);
        await settle();
        await holder.locator('.kit-tile').evaluate((el,y)=>{
          const board=el.closest('.pb-port'), v=board.getBoundingClientRect(), b=el.getBoundingClientRect();
          const step=144*b.width/el.offsetWidth, centre=v.width/2+(v.width<300 ? 0 : v.width>1000 ? -step : step+18);
          board.dispatchEvent(new WheelEvent('wheel',{deltaX:b.left+b.width/2-v.left-centre,deltaY:b.top-v.top-y,bubbles:true,cancelable:true}));
        },y);
        await settle();
      };
      await target.locator('iframe').waitFor();
      await port.press('f'); await settle();
      const bare=await grid();
      assert.ok(bare.every(b=>b.h===b.face),JSON.stringify(bare));
      await target.locator('.kit-tile').click(); await settle();
      await trayBelow(target,false);
      publish([short]);
      await preview.waitFor(); await settle();
      await key('Read note').waitFor();
      await trayBelow(target,true);
      await port.click({position:{x:(await port.boundingBox()).width-12,y:12}});
      assert.equal(await target.locator('.pb-stitches svg').count(),1);
      assert.equal(await card(0).locator('.kit-tile[data-free] .kit-tile-date').innerText(),'to the bin in 2 days');
      const counted=bare.map(b=>b.name===pages[1].name ? {...b,h:b.h+36} : b);
      assert.deepEqual(await grid(),counted,'only the receiving tile extends to the new count');
      const readSingle=async text=>{
        await key('Read note').click();
        await opened.locator('.pb-note-line').filter({hasText:text.split('\n')[0]}).first().waitFor();
        assert.deepEqual(await opened.locator('.pb-note-line').allTextContents(),text.split('\n'));
        await key('Fold notes').click();
        await opened.waitFor({state:'detached'});
        assert.deepEqual(await grid(),counted,'the folded count is independent of text length');
      };
      await readSingle(short.text);
      const lines='One\nTwo\nThree\nFour';
      publish([{...short,text:lines}]);
      await readSingle(lines);
      publish([long]); await settle();
      await port.press('f'); await settle();
      const bounded=await grid();
      await picture('one');
      await key('Read note').click();
      await p.waitForFunction(text=>document.querySelector('.pb-open .pb-note-text')?.textContent===text,long.text);
      assert.equal(await opened.locator('.pb-note-text').textContent(),long.text);
      await key('Fold notes').click();
      publish([...five,note(6,'Start on the next beep.',0,'claude'),note(7,'Give us ten seconds to reset.',2,'codex'),note(8,'Use metres in every lane.',3)]);
      await key('Read 5 notes').waitFor(); await settle();
      await picture('all');
      publish(five);
      await p.locator('.pb-closed').nth(1).waitFor({state:'detached'});
      await frame(1.07,58);
      for(const theme of ['graphite','black','slate','umber']) {
        await p.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
        await picture(theme);
      }
      await p.evaluate(()=>document.documentElement.dataset.theme='graphite');
      await frame(1.07,58);
      const closed=await grid();
      assert.deepEqual(closed,bounded);
      const read=()=>key('Read 5 notes').click();
      await read(); await opened.waitFor(); await settle();
      assert.equal(await opened.locator('.pb-entry').count(),5);
      assert.deepEqual(await grid(),closed);
      const box=await opened.boundingBox(), view=await port.boundingBox();
      assert.ok(box.height<=view.height*.4+1 && box.y+box.height>(await card(5).boundingBox()).y);
      assert.ok(await opened.locator('.pb-leaf-scroll').evaluate(el=>el.scrollHeight>el.clientHeight));
      assert.equal(await opened.locator('.pb-stitches svg').count(),1);
      await picture('open');
      const scroll=opened.locator('.pb-leaf-scroll');
      await scroll.hover();
      await p.mouse.wheel(0,200);
      await p.waitForFunction(()=>document.querySelector('.pb-leaf-scroll').scrollTop>0);
      assert.equal((await opened.boundingBox()).y,box.y,'the wheel scrolls only the leaf');
      assert.ok(Math.abs((await key('Fold notes').boundingBox()).y-box.y)<12,'the fold key stays in reach');
      // Releasing a pan fires a click at the port. It must leave the reader alone.
      await p.mouse.move(view.x+20,view.y+view.height-50);
      await p.mouse.down();
      await p.mouse.move(view.x+34,view.y+view.height-44,{steps:5});
      await p.mouse.up();
      assert.equal(await opened.count(),1);
      await frame(1.07,58);
      await p.keyboard.press('Escape'); await opened.waitFor({state:'detached'});
      await read(); await key('Fold notes').click(); await opened.waitFor({state:'detached'});
      await read(); await card(0).locator('.kit-tile').click(); await opened.waitFor({state:'detached'});
      await target.locator('.kit-tile').click(); await read(); await settle();
      const tray=p.locator('.pb-selection');
      const actions=await tray.boundingBox();
      assert.ok(actions.y+actions.height<=(await target.boundingBox()).y);
      assert.deepEqual(await tray.locator('button').allInnerTexts(),['Send to agent','Copy name','Move to idea bin']);
      await picture('selected');
      await frame(.95,view.height-330);
      await target.locator('.pb-open[data-up]').waitFor();
      const up=await opened.boundingBox();
      assert.ok(Math.abs(up.y+up.height-(await target.boundingBox()).y)<1);
      await p.keyboard.press('Escape');
      publish(five.map(n=>({...n,on:pages[5].name})));
      const last=card(5);
      await last.locator('.pb-closed').waitFor();
      await frame(1.06,view.height-380,last);
      await last.locator('.kit-tile').click();
      await read();
      await last.locator('.pb-open[data-up]').waitFor();
      await trayBelow(last,false);
      await picture('up');
      await p.keyboard.press('Escape');
      publish(five);
      await preview.waitFor();
      await frame(1.07,58);
      await key('Write').click(); await target.locator('.kit-tile').click();
      const writer=p.getByRole('textbox',{name:'Note',exact:true});
      const draft=long.text+' Leave the lane number on screen.';
      await writer.fill(draft); await settle();
      assert.deepEqual(await grid(),closed);
      assert.ok((await opened.boundingBox()).height<=view.height*.4+1);
      assert.equal(await opened.locator('.pb-stitches svg').count(),1);
      await picture('writing');
      await p.keyboard.insertText(' '+long.text);
      await settle();
      assert.ok(await scroll.evaluate(el=>el.scrollTop>0),'writing follows the caret past the height limit');
      assert.ok(await key('Save note').evaluate(el=>el.getBoundingClientRect().top>=el.closest('.pb-open').getBoundingClientRect().top));
      await key('Save note').click(); await writer.waitFor({state:'detached'});
      await settle();
      assert.equal(edits.at(-1)?.text,draft+' '+long.text);
      assert.equal(edits.at(-1)?.on,pages[1].name);
      // A new leaf starts out of flow, even on a bare card. Empty Escape cancels it.
      await key('Write').click(); await card(0).locator('.kit-tile').click();
      await writer.waitFor(); await settle();
      assert.deepEqual(await grid(),closed);
      await writer.press('Escape'); await writer.waitFor({state:'detached'});
      assert.equal(edits.length,1);
      await read();
      await opened.locator('[data-note-id="2"] .pb-note-text').click();
      await key('Edit note').click();
      await writer.waitFor();
      assert.equal(await writer.innerText(),five[1].text);
      await writer.fill('');
      await writer.press('Escape'); await settle();
      assert.equal(edits.at(-1)?.kind,'bin_note');
      assert.equal(edits.at(-1)?.id,'2');
      const file=async (row,onto,id) => {
        await row.dragTo(card(onto).locator('.kit-tile'));
        await settle();
        assert.equal(edits.at(-1)?.kind,'place_note');
        assert.equal(edits.at(-1)?.id,String(id));
        assert.equal(edits.at(-1)?.on,pages[onto].name);
      };
      await file(preview,0,1);
      // A card occupying the full height must still have a reachable writer.
      await frame(4,-70);
      await key('Write').click();
      const fill=await target.locator('.kit-tile').boundingBox();
      const left=Math.max(view.x,fill.x),right=Math.min(view.x+view.width,fill.x+fill.width);
      await p.mouse.click((left+right)/2,view.y+view.height/2);
      await writer.waitFor();
      assert.ok((await opened.boundingBox()).height>40);
      await writer.press('Escape');
      await frame(1.07,58);
      await key('Notes 2').click();
      await p.locator('.pb-project-note .pb-byline').first().waitFor();
      if (width===720) await frame(.53,220);
      else await frame(1.07,58);
      await p.locator('.board-zoom[data-shown]').waitFor({state:'detached'});
      await picture('project');
      const projectRow=p.locator('.pb-project-note').first();
      await projectRow.click();
      await projectRow.locator('.pb-note-text').waitFor();
      await key('Edit note').click();
      await writer.waitFor();
      await writer.press('Escape');
      if (width===1440) {
        await port.press('f'); await settle();
        await file(projectRow,0,10);
      }
      assert.deepEqual(p.errors.filter(e=>!e.startsWith("Blocked script execution in 'about:srcdoc'")),[]);
      console.log('Bounded leaves passed at '+width);
    } finally {await p.close();}
  }
}


/** A leaf belongs to its card. Wherever the card stands (a card left of the board's origin is the hard case: a tile with no
 *  width of its own is as wide as the room to its left), whatever the notes say, at every zoom and in every state the card
 *  takes, the leaf's left and right edges are the card face's, and no leaf reaches sideways over another card. */
async function checkLeafWidth(browser,url,records,project,now) {
  const {emptyBoard} = require('./motion-pages.cjs');
  const word = 'Keep the last split visible while the swimmer rests, and show the difference from the previous length in seconds until the first turn. ';
  const route = '/Users/swimmer/Projects/Tidepool/pool/lanes/lane-four/splits/previous-length/difference-in-seconds/display-until-the-first-turn.tsx'.slice(0,120);
  const spec = [ // name, place of its area, notes (newest first)
    ['wide-notes',[word.repeat(2),'I moved the rest time below the split.','Try it at the next training session.']],
    ['long-path',[route]],
    ['short-note',['Lane four.']],
    ['three-lines',['One\nTwo\nThree\nFour']],
    ['bare-card',[]],
  ];
  const pages = spec.map(([title],i) => ({
    name:title, title, form:'html', files:[], maker:{agent:i%2?'codex':'claude'}, area:i<4 ? 'west' : null,
    place:i<4 ? {x:-1000,y:96} : null, time:now-i*86400000, version:'v'+i, state:'draft', pieces:[], threads:[], anchors:[], described_files_changed:false,
  }));
  const address = title => pages.find(page => page.name===title).area ? 'west/'+title : title;
  const notes = spec.flatMap(([title,texts]) => texts.map((text,k) => ({id:title+k,text,on:address(title),time:now-(k+1)*60000,version:'n'+k,maker:{agent:'claude'}})));
  const pictures = process.argv.indexOf('--leaf-width-pictures'), out = pictures<0 ? null : process.argv[pictures+1];
  if (out) fs.mkdirSync(out,{recursive:true});
  for (const width of out ? [1440] : [1440,720]) {
    const projectFixture = Object.assign(async (name,args) => {
      if (name==='pages.list') {
        if (args.since==='1') await new Promise(() => {});
        return {version:'1',areas:[],pages,notes,tidy:{free:[],due:{}}};
      }
      if (name==='pages.content') {
        const card = pages.find(p => p.name===args.name);
        return {...card,file:card.name+'.html',bytes:[...Buffer.from('<html><body><svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 400 225"><rect width="400" height="225" fill="#1b4787"/></svg></body></html>')]};
      }
      return null;
    },{calls:[...emptyBoard.calls,'pages.content','pages.edit','pages.upload']});
    const copy = boardWindow(records,project);
    copy.projects.find(p => p.id===project).folder='~/Projects/Tidepool';
    const p = await open(browser,{label:'workspace',url,records:copy,query:'?project='+project+'&window=w1',viewport:{width,height:900},dpr:out ? 2 : 1,fixed:now,projectFixture});
    p.setDefaultTimeout(4500);
    let framing;
    try {
      const port = p.locator('.pb-port'), tile = name => p.locator('[data-board-key="'+address(name)+'"]');
      const settle = () => p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
      const setZoom = async zoom => {
        await p.locator('.zoom-bar').evaluate((el,z) => {
          el.value=String(Math.round(1000*Math.log(z/.1)/Math.log(50))); el.dispatchEvent(new Event('input',{bubbles:true}));
        },zoom);
        await settle();
        const actual = Number(await port.locator('.board-plane').getAttribute('data-zoom'));
        assert.ok(Math.abs(Math.log(actual/zoom)) <= Math.log(50)/2000, 'requested zoom '+zoom+', camera '+actual);
      };
      const frame = async (zoom,name,y) => {
        framing = {zoom,name:address(name),y};
        await setZoom(zoom);
        framing.pan = await tile(name).locator('.kit-tile').evaluate((el,y) => {
          const board = el.closest('.pb-port'), v = board.getBoundingClientRect(), b = el.getBoundingClientRect();
          const pan = {deltaX:b.left+b.width/2-v.left-v.width/2,deltaY:b.top-v.top-y};
          board.dispatchEvent(new WheelEvent('wheel',{...pan,bubbles:true,cancelable:true}));
          return pan;
        },y);
        await settle();
      };
      // Every leaf on the board against its own card, and against every other card and leaf.
      const fits = async (label,carried) => {
        const found = await p.evaluate(() => {
          const rect = el => { const b = el.getBoundingClientRect(); return {left:b.left,right:b.right,top:b.top,bottom:b.bottom}; };
          const tiles = [...document.querySelectorAll('.pb-tile[data-board-key]')].map(t => ({
            name:t.dataset.boardKey, tile:rect(t), face:rect(t.querySelector(':scope > .kit-tile')), width:[t.offsetWidth,t.querySelector(':scope > .kit-tile').offsetWidth],
            leaves:[...t.querySelectorAll('.pb-leaf')].map(l => ({kind:l.classList.contains('pb-open') ? 'open' : 'closed', ...rect(l)})),
          }));
          return tiles;
        });
        const near = (a,b) => Math.abs(a-b) <= .5;
        let counted = 0;
        for (const t of found) {
          assert.equal(t.width[0],t.width[1],label+': '+t.name+' is as wide as its card, '+t.width);
          assert.ok(near(t.tile.left,t.face.left) && near(t.tile.right,t.face.right),label+': '+t.name+' tile and card share their sides');
          for (const l of t.leaves) {
            counted++;
            assert.ok(near(l.left,t.face.left) && near(l.right,t.face.right),
              label+': the '+l.kind+' leaf of '+t.name+' stands at '+l.left.toFixed(1)+'..'+l.right.toFixed(1)+', its card at '+t.face.left.toFixed(1)+'..'+t.face.right.toFixed(1));
            for (const o of found) {
              if (o===t || o.name===carried || t.name===carried) continue;
              const column = near(o.face.left,t.face.left) && near(o.face.right,t.face.right);
              const across = Math.min(l.right,o.face.right)-Math.max(l.left,o.face.left) > .5, down = Math.min(l.bottom,o.face.bottom)-Math.max(l.top,o.face.top) > .5;
              assert.ok(column || !(across && down),label+': the '+l.kind+' leaf of '+t.name+' covers the card '+o.name+' sideways');
              for (const m of o.leaves) {
                const over = Math.min(l.right,m.right)-Math.max(l.left,m.left) > .5 && Math.min(l.bottom,m.bottom)-Math.max(l.top,m.top) > .5;
                assert.ok(column || !over,label+': the '+l.kind+' leaf of '+t.name+' covers the leaf of '+o.name+' sideways');
              }
            }
          }
        }
        counted += await trayFits(label,carried,found);
        return counted;
      };
      // The tray of the selected card belongs to the card: centred on it, three whole keys on one line, reaching past a side
      // by no more than 0.75 of the gap between cards (inside the card's own sides once the card is wider than its keys), and
      // touching no other card or leaf.
      const trayFits = async (label,carried,found) => {
        const trays = await p.evaluate(() => [...document.querySelectorAll('.pb-selection[data-card]')].map(el => {
          const b = el.getBoundingClientRect(), view = document.querySelector('.pb-port').getBoundingClientRect();
          return {left:b.left,right:b.right,top:b.top,bottom:b.bottom,view:{left:view.left,right:view.right,top:view.top,bottom:view.bottom},
            keys:[...el.querySelectorAll('.kit-key')].map(k => ({text:k.textContent,scroll:k.scrollWidth,client:k.clientWidth,top:k.offsetTop,height:k.offsetHeight,
              line:k.querySelector('span')?.getBoundingClientRect().height/(k.getBoundingClientRect().height/k.offsetHeight)})),
            of:document.querySelector('.kit-tile[data-selected]')?.closest('.pb-tile')?.dataset.boardKey};
        }));
        const near = (a,b) => Math.abs(a-b) <= .5;
        for (const tray of trays) {
          const own = found.find(t => t.name===tray.of);
          if (!own) continue;
          const zoom = (own.face.right-own.face.left)/264, reach = .75*24*zoom, cut = own.face.left<tray.view.left || own.face.right>tray.view.right;
          const side = label+': the tray of '+own.name+' ('+tray.left.toFixed(1)+'..'+tray.right.toFixed(1)+') on its card ('+own.face.left.toFixed(1)+'..'+own.face.right.toFixed(1)+')';
          if (!cut) {
            assert.ok(near((tray.left+tray.right)/2,(own.face.left+own.face.right)/2),side+' is centred on it');
            assert.ok(tray.left>=own.face.left-reach-.5 && tray.right<=own.face.right+reach+.5,side+' reaches no further than '+reach.toFixed(1)+' past its sides');
            if (zoom>=1.2) assert.ok(tray.left>=own.face.left-.5 && tray.right<=own.face.right+.5,side+' stays within its sides at zoom '+zoom.toFixed(2));
          }
          assert.equal(tray.keys.length,3,side+' has three keys');
          for (const k of tray.keys) {
            assert.ok(k.scroll<=k.client,side+': "'+k.text+'" is cut ('+k.scroll+' of '+k.client+')');
            assert.ok(k.line<=19 && k.height<=28,side+': "'+k.text+'" is one line high ('+k.line+', '+k.height+')');
          }
          assert.equal(new Set(tray.keys.map(k => k.top)).size,1,side+' keeps its keys on one row');
          for (const o of found) {
            if (o.name===own.name || o.name===carried) continue;
            for (const r of [o.face,...o.leaves]) {
              const over = Math.min(tray.right,r.right)-Math.max(tray.left,r.left) > .5 && Math.min(tray.bottom,r.bottom)-Math.max(tray.top,r.top) > .5;
              assert.ok(!over,side+' touches the card or leaf of '+o.name);
            }
          }
          measured.push({label,name:own.name,zoom,card:own.face.right-own.face.left,tray:tray.right-tray.left,reach:Math.max(own.face.left-tray.left,tray.right-own.face.right)});
        }
        return trays.length;
      };
      const measured = [];
      await tile('wide-notes').locator('.kit-tile').waitFor();
      await port.press('f'); await settle();
      const left = await p.evaluate(() => [...document.querySelectorAll('.pb-tile[data-board-key]')].map(t => parseFloat(t.style.left)));
      assert.ok(left.filter(x => x<0).length>=3,'three of the cards stand left of the board\'s origin: '+left);
      const writer = p.getByRole('textbox',{name:'Note',exact:true});
      let seen = 0;
      const shoot = async name => {
        if (!out) return;
        await p.mouse.move(1,1); await settle();
        const box = await p.evaluate(() => {
          const near = [...document.querySelectorAll('.pb-tile,.pb-selection,.pb-leaf')].map(e => e.getBoundingClientRect()).filter(r => r.width && r.height);
          const x = Math.max(0,Math.min(...near.map(r => r.left))-40), y = Math.max(0,Math.min(...near.map(r => r.top))-40);
          return {x,y,width:Math.min(innerWidth,Math.max(...near.map(r => r.right))+40)-x,height:Math.min(innerHeight,Math.max(...near.map(r => r.bottom))+40)-y};
        });
        await p.screenshot({path:path.join(out,name+'.png'),clip:box});
      };
      // Check the minimum at the fitted board's centre. A pan here would be multiplied
      // by a million on the way back to 10%, putting the next target far outside the port.
      await setZoom(1e-7);
      seen += await fits('minimum');
      await frame(.1,'wide-notes',100);
      seen += await fits('ten percent');
      for (const zoom of [.5,1,5]) {
        for (const [name,texts] of spec) {
          if (!texts.length && zoom!==1) continue;
          const label = 'zoom '+zoom+' '+name, card = tile(name), face = card.locator('.kit-tile'), read = card.locator('.pb-notes-key');
          await frame(zoom,name,zoom===5 ? 20 : 120);
          seen += await fits(label+' closed');
          if (zoom===1) await shoot(name+'-closed');
          await face.click(); await settle();
          assert.equal(await card.locator('.kit-tile[data-selected]').count(),1);
          seen += await fits(label+' selected');
          if (zoom===1) await shoot(name+'-selected');
          if (await read.count()) {
            await read.evaluate(el => el.click()); await card.locator('.pb-open').waitFor(); await settle();
            seen += await fits(label+' selected and open');
            if (zoom===1) await shoot(name+'-open');
            await p.keyboard.press('Escape'); await card.locator('.pb-open').waitFor({state:'detached'}); await settle();
          }
          if (zoom===1) {
            await p.getByRole('button',{name:'Write',exact:true}).click(); await face.click();
            await writer.waitFor(); await writer.fill(word.repeat(3)+route); await settle();
            seen += await fits(label+' writing');
            await shoot(name+'-writing');
            await writer.press('Escape'); await writer.waitFor({state:'detached'}); await settle();
          }
          await p.mouse.click(2,2); await settle();
        }
      }
      // Near the foot of the board the opened leaf turns upward, over its own card's place only.
      await frame(1,'wide-notes',(await port.boundingBox()).height-330);
      await tile('wide-notes').locator('.kit-tile').click();
      await tile('wide-notes').locator('.pb-notes-key').click();
      await tile('wide-notes').locator('.pb-open[data-up]').waitFor(); await settle();
      seen += await fits('opening upward');
      await shoot('wide-notes-up');
      await p.keyboard.press('Escape'); await settle();
      // A card carried by the hand lifts with its leaf, and is the one card allowed over the others.
      await frame(1,'long-path',200);
      const grip = await tile('long-path').locator('.kit-tile').boundingBox();
      await p.mouse.move(grip.x+grip.width/2,grip.y+40); await p.mouse.down();
      await p.mouse.move(grip.x+grip.width/2+30,grip.y+70,{steps:6}); await p.mouse.move(grip.x+grip.width/2+60,grip.y+110,{steps:6});
      await tile('long-path').and(p.locator('[data-lifted]')).waitFor(); await settle();
      assert.equal(await port.locator('.pb-slot').evaluate(el=>el.offsetHeight),
        await tile('long-path').evaluate(el=>el.querySelector('.kit-tile').offsetHeight+el.querySelector('.pb-closed').offsetHeight),
        'the lifted card and its count fill the drop slot');
      seen += await fits('lifted','west/long-path');
      await shoot('long-path-lifted');
      await p.mouse.up();
      await p.mouse.click(2,2); await settle();
      // Small, default and large text: the keys keep their words whole and the tray its place on the card.
      for (const text of ['small','large','default']) {
        await p.evaluate(t => { document.documentElement.dataset.text = t; },text); await settle();
        for (const zoom of [.5,1,5]) for (const name of ['wide-notes','bare-card']) {
          const card = tile(name), face = card.locator('.kit-tile'), read = card.locator('.pb-notes-key');
          await frame(zoom,name,zoom===5 ? 20 : 120);
          await face.click(); await settle();
          seen += await fits('text '+text+' zoom '+zoom+' '+name+' selected');
          if (text!=='small') await shoot(name+'-tray-'+text+'-zoom-'+zoom);
          if (await read.count()) {
            await read.evaluate(el => el.click()); await card.locator('.pb-open').waitFor(); await settle();
            seen += await fits('text '+text+' zoom '+zoom+' '+name+' open');
            if (text==='large') await shoot(name+'-tray-open-'+text+'-zoom-'+zoom);
            await p.keyboard.press('Escape'); await card.locator('.pb-open').waitFor({state:'detached'}); await settle();
          }
          await p.mouse.click(2,2); await settle();
        }
      }
      assert.ok(measured.length>=30,'many trays were measured: '+measured.length);
      for (const m of measured.filter(m => m.label.startsWith('text large') || m.label.includes('lifted') || m.label.includes('upward'))) console.log('  '+m.label+': card '+m.card+', tray '+m.tray.toFixed(1)+', reach '+m.reach.toFixed(1));
      assert.ok(out || seen>=40,'many leaves were measured: '+seen);
      assert.deepEqual(p.errors.filter(e => !e.startsWith("Blocked script execution in 'about:srcdoc'")),[]);
      console.log('Leaf width passed at '+width+' on '+seen+' leaves');
    } catch (error) {
      const measured = await p.evaluate(name => {
        const port = document.querySelector('.pb-port'), plane = port?.querySelector('.board-plane');
        const tile = plane?.querySelector('[data-board-key="'+name+'"]');
        const box = el => el?.getBoundingClientRect().toJSON();
        return {text:document.documentElement.dataset.text, zoom:plane?.dataset.zoom, transform:plane?.style.transform,
          viewport:[innerWidth,innerHeight], port:box(port), face:box(tile?.querySelector('.kit-tile')),
          leaf:box(tile?.querySelector('.pb-closed')), column:tile && getComputedStyle(tile).gridTemplateColumns};
      },framing?.name).catch(e => String(e));
      console.error('Leaf width framing', {width,framing,measured});
      throw error;
    } finally { await p.close(); }
  }
}

async function check() {
  const temp=temporaryFolder(), folder=path.join(temp,'Tidepool');
  fs.mkdirSync(folder);
  const records = scene('beside'), project = records.ids.projects.cuegrid;
  records.pageSurfaceFixture = true;
  const longSessionName = 'Review the rehearsal timer on mobile and check how the controls behave at the narrowest split. '.repeat(4).slice(0, 300);
  records.sessions.find(s => s.id === records.ids.timer.session).name = longSessionName;
  const now = new Date(2028, 2, 19, 16, 40).getTime();
  const layout = records.layouts.find(l => l.id === project).tree;
  layout.tree = {...layout.tree.first, tabs:[...layout.tree.first.tabs,...layout.tree.second.tabs]};
  Object.assign(records.projects.find(p => p.id===project),{name:'Tidepool',folder});
  records.agents=SUPPORTED_AGENTS.map(({id,name})=>({...records.agents[0],id,name,program:id}));
  const core = process.argv.includes('--leaves') ? null : await pageService(temp);
  let browser,server;
  try {
    await core?.rpc('fixture.clock',{now});
    await core?.rpc('project.add',{id:project,folder});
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
        'twelve-note':'.pb-side .kit-row[data-selected]','twelve-sketch':'.kit-tile[data-selected],.pb-selection',
        overview:'.pb-region','area-selected':'[data-area=interface],.pb-selection',html:'.page-tab-view .kit-tab-head,.person-still',
        give:'.kit-compose','give-typed':'.kit-compose','give-menu':'.kit-compose,.kit-compose [role=menu]',
        bin:'.pb-side .kit-pane-head,.pb-bin-entry','settings-agents':'.sheet','settings-environments':'.sheet',
        'free-card':'[data-board-key="storage/device-sync"]','bin-actions':'.pb-side',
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
    if (!core) { await checkLeaves(browser,server.url,records,project,now,take); return await checkLeafWidth(browser,server.url,records,project,now); }
    const windowAt = async (width, height = 900) => {
      const page=await open(browser,{label:'workspace',records,url:server.url,viewport:{width,height},dpr:2,fixed:now,query:'?project='+project,projectFixture:await core.connect()});
      page.setDefaultTimeout(8000);
      page.on('pageerror', e=>console.error('workspace:',e.message));
      await page.getByRole('tab',{name:'Project',exact:true}).first().click();
      await page.locator('.pb-port').waitFor();
      await page.evaluate(()=>document.fonts.ready);
      return page;
    };
    async function settingsFromBoard(page, width) {
      await page.evaluate(()=>__ws.open({kind:'settings',at:'agents'}));
      await page.locator('.agent-name, .agent-fold').first().waitFor();

      await take(page,'settings-agents',width);
      await page.getByRole('tab',{name:/^Environments/}).click();
      await page.locator('.env-projects').filter({hasText:'Tidepool'}).first().waitFor();
      await take(page,'settings-environments',width);
      const settings = page.getByRole('tablist',{name:'Settings'});
      const sections = settings.getByRole('tab');
      assert.deepEqual((await sections.allInnerTexts()).map(s=>s.split('\n')[0]), ['General','Agents','Environments','Appearance','Voice']);
      for(const tab of await sections.all()) {
        await tab.click();
        assert.doesNotMatch(await page.getByRole('tabpanel').innerText(), /Draws the plan|Challenges the plan|Builds packages|Checks the result|Behaviour sentences|Fresh.eyes check/i);
      }
    }
    if (process.argv.includes('--settings')) {
      for (const width of [1180,720]) {
        const page = await windowAt(width);
        try { await settingsFromBoard(page, width); }
        finally { await page.close(); }
      }
      console.log('Passed Settings opened from the board at both widths.');
      return;
    }
    for(const width of [1440,720]) {
      const page=await windowAt(width);
      await page.getByRole('button',{name:'Write',exact:true}).waitFor();
      await take(page,'empty',width);
      await page.close();
    }
    await seedPages(core,project,folder,records.ids.cues.session,now);
    if (process.argv.includes('--board-order')) {
      const index = process.argv.indexOf('--board-order-pictures');
      await checkOrder({core,project,folder,windowAt,now,out:index < 0 ? null : process.argv[index+1]});
      return;
    }
    if (process.argv.includes('--session-choices')) {
      const {addChoices, checkChoices} = require('./session-choices-check.cjs');
      addChoices(records,now);
      await core.rpc('fixture.usage',boardUsage(project,now));
      const page = await windowAt(1180);
      try { await checkChoices(page,out,{project,source:records.ids.cues}); } finally { await page.close(); }
      console.log('PASS '+engine.name()+' session choices');
      return;
    }
    await checkLeaves(browser,server.url,records,project,now,take);
    await checkLeafWidth(browser,server.url,records,project,now);
    const fixtureIndex = path.join(folder,'.align52/project/pages/index.json');
    const twelve = fs.readFileSync(fixtureIndex,'utf8');
    // Notes live beside the index; each phase starts without the last one's notes.
    const fixtureNotes = path.join(folder,'.align52/project/pages/notes.json');
    let papers, kept;
    await core.rpc('pages.upload',{name:'raised.html',offset:0,bytes:[...Buffer.from(raisedStill)]});
    await core.rpc('pages.edit',{project_id:project,edit:{kind:'show',files:['raised.html'],area:'interface',name:'raised',title:'Raised still',anchors:[],pieces:[],threads:[]}});
    const zoomed = await windowAt(1440);
    try { await checkSharpZoom(zoomed,out); } finally { await zoomed.close(); }
    const pictured = await windowAt(1180);
    try { await checkStillPictures({core,project,page:pictured,name:'pictures'}); } finally { await pictured.close(); }
    console.log('PASS '+engine.name()+' still pictures');
    fs.writeFileSync(fixtureIndex,twelve);
    for (const width of [1440,720]) {
      fs.rmSync(fixtureNotes,{force:true});
      const fixture = JSON.parse(twelve);
      const truth = {...fixture['interface/poolside-timer'],area:null,name:'last-split',threads:[]};
      const draft = {...fixture['storage/device-sync'],area:null,name:'recovery',threads:['last-split']};
      fs.writeFileSync(fixtureIndex,JSON.stringify({'last-split':truth,recovery:draft}));
      const file = 'recovery.txt';
      await core.rpc('pages.upload',{name:file,offset:0,bytes:[...Buffer.from('Recovery clock\nCount down the rest interval below the last split.')]});
      await core.rpc('pages.edit',{project_id:project,edit:{kind:'show',files:[file],name:'recovery',title:'Recovery clock',threads:['last-split'],anchors:[],pieces:[]}});
      const pair = JSON.parse(fs.readFileSync(fixtureIndex));
      pair.recovery.maker = draft.maker;
      fs.writeFileSync(fixtureIndex,JSON.stringify(pair));
      onFixedClock(folder,now);
      const page = await windowAt(width);
      try {
        await checkPapers(page,width,core,project,take);
        papers = JSON.parse(fs.readFileSync(fixtureIndex));
        kept = (await core.rpc('pages.list',{project_id:project})).notes.find(n=>n.id==='between-sets');
      } finally { await page.close(); }
    }
    for(const width of [1440,720]) {
      fs.writeFileSync(fixtureIndex,'{}');
      fs.rmSync(fixtureNotes,{force:true});
      // The person's own pages are sketches.
      const add=async(title,body,area=null)=>{
        const name=title.toLowerCase().replaceAll(' ','-'),file=name+'.svg';
        const sketch='<svg class="align52-sketch" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400" fill="none"><title>'+title+'</title>'+
          '<g stroke="#dfe4ec"><title>Ink</title><text x="40" y="200" stroke="none" fill="#dfe4ec" font-family="system-ui,sans-serif" font-size="20">'+body+'</text></g></svg>';
        await core.rpc('pages.upload',{name:file,offset:0,bytes:[...Buffer.from(sketch)]});
        await core.rpc('pages.edit',{project_id:project,edit:{kind:'paper',original:null,version:null,
          show:{title,files:[file],area,name,threads:[],anchors:[],pieces:[]}}});
      };
      await add('First length','Settle into the first length. Count four strokes before the first breath.');
      await add('Turn at the wall','Keep the last split in view while the swimmer rests at the wall.');
      await add('Last length','Hold the same pace all the way to the flags. Record the final split.');
      // A nudge that keeps a card in its place in the order settles it back where it stood: no card moves and the
      // service is told nothing.
      const trio=fs.readFileSync(fixtureIndex,'utf8');
      const pair=JSON.parse(trio);
      delete pair['last-length'];
      fs.writeFileSync(fixtureIndex,JSON.stringify(pair));
      const unplaced=await windowAt(width);
      try {
        const first=unplaced.locator('[data-board-key=first-length]'), second=unplaced.locator('[data-board-key=turn-at-the-wall]');
        await unplaced.locator('.pb-port').press('f');
        const origin=await first.locator('.kit-tile-face').boundingBox();
        const coords=()=>Promise.all([first,second].map(el=>el.evaluate(n=>[n.style.left,n.style.top])));
        const before=await coords();
        const x=origin.x+origin.width/2,y=origin.y+origin.height/2;
        await unplaced.mouse.move(x,y);await unplaced.mouse.down();await unplaced.mouse.move(x+18,y+42,{steps:5});
        assert.notEqual(await first.getAttribute('data-lifted'),null,'the dragged card lifts');
        await unplaced.mouse.up();
        await unplaced.waitForFunction(()=>!document.querySelector('[data-ordering]'));
        assert.deepEqual(await coords(),before);
        const watch = await core.rpc('pages.list',{project_id:project});
        assert.ok(watch.pages.every(p=>p.rank==null && p.place==null),'a nudge writes no order and no place');
      } finally {await unplaced.close();}
      fs.writeFileSync(fixtureIndex,trio);
      const page=await windowAt(width);
      try {await checkBoardActions(page,width,core,project,take,add,folder,now);} finally {await page.close();}
    }
    {
      const index = process.argv.indexOf('--board-order-pictures');
      await checkOrder({core,project,folder,windowAt,now,out:index < 0 ? null : process.argv[index+1]});
    }
    fs.writeFileSync(fixtureIndex,twelve);
    fs.rmSync(fixtureNotes,{force:true});
    await checkOrdering(core,project);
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
      assert.deepEqual(await page.evaluate(()=>__ws.menu.items.map(i=>[i.text,i.key])),[['Hide the board tab','⌘U']]);
      assert.equal(await page.locator('.project-tab [aria-label="Move Project to new window"]').count(),1);
      const terminalTab=page.locator('.tab[data-id="'+records.ids.cues.terminal+'"]');
      await terminalTab.click({button:'right'});
      const terminalMenu=await page.evaluate(()=>__ws.menu.items.flatMap(i=>i.text ? [i.text] : []));
      assert.ok(terminalMenu.includes('Find in terminal'));
      assert.doesNotMatch(terminalMenu.join(' '),/plan|challenge|build package/i);
      if (width === 1440) await tabWindows(browser, page, records, project, server.url, out);
      const lastTab = page.locator('.tabw').last().getByRole('tab');
      await lastTab.click();
      await lastTab.hover();
      await lastTab.focus();
      assert.equal(await lastTab.getAttribute('aria-selected'), 'true');
      const bounds = await lastTab.evaluate(tab => {
        const pane = tab.closest('.pane'), add = pane.querySelector('.tab-add'), strip = tab.closest('[role=tablist]');
        const rect = el => el.getBoundingClientRect().toJSON();
        const addBounds = rect(add);
        const hit = document.elementFromPoint(addBounds.x + addBounds.width/2, addBounds.y + addBounds.height/2);
        return {tabBounds:rect(tab), addBounds, paneBounds:rect(pane), strip:rect(strip), scrollLeft:strip.scrollLeft,
          scrollWidth:strip.scrollWidth, pressable:add.contains(hit), hit:hit?.outerHTML.slice(0,160)};
      });
      const {tabBounds,addBounds,paneBounds} = bounds;
      assert.ok(tabBounds.x + tabBounds.width <= addBounds.x + 1 && addBounds.x + addBounds.width <= width + 1 &&
        tabBounds.x >= paneBounds.x - 1 && addBounds.right <= paneBounds.right + 1 && bounds.pressable,
        'Selected tab and New terminal at '+width+' '+JSON.stringify(bounds));
      assert.equal(await page.locator('.name-reveal:visible').count(), 0);
      assert.ok(await lastTab.locator('.lbl').evaluate(el => el.scrollWidth <= el.clientWidth),
        'the selected last tab shows its full fixture title');
      if (out) await page.locator('.tabs').screenshot({path:path.join(out,'selected-tab-'+width+'.png')});
      await page.getByRole('tab',{name:'Project',exact:true}).first().click();
      const zoom = async value => {
        await page.locator('.zoom-bar').evaluate((el,z)=>{el.value=String(Math.round(1000*Math.log(z/.1)/Math.log(50)));el.dispatchEvent(new Event('input',{bubbles:true}));},value);
      };
      // Centre the area overview with the actual Fit key; the three areas stand in one row, which a narrow window
      // shows whole only as Fit leaves it.
      await page.getByText('12 pages',{exact:true}).waitFor();
      await port.locator('.pb-region').nth(2).waitFor();
      await port.focus(); await page.keyboard.press('f'); if (width !== 720) await zoom(.34);
      await page.locator('[data-overview] h2 small').first().waitFor();
      const overviewFits = await port.evaluate(el => {
        const viewport = el.getBoundingClientRect();
        return [...el.querySelectorAll('.pb-region')].every(region => {
          const box = region.getBoundingClientRect();
          return box.left >= viewport.left && box.right <= viewport.right;
        });
      });
      assert.ok(overviewFits, 'all three overview areas fit at ' + width);
      // Far out the cards are their stills: each area shows its pages' pictures.
      await page.waitForFunction(()=>new Set([...document.querySelectorAll('[data-overview] .pb-tile .kit-thumb-page iframe')]
        .map(el=>el.closest('[data-board-key]').dataset.boardKey.split('/')[0])).size >= 3);
      await take(page,'overview',width);
      await zoom(.58);
      const tile = address=>page.locator('[data-board-key="'+address+'"] .kit-tile');
      const pool='interface/poolside-timer';
      await tile(pool).waitFor();
      // A caption can peek into the port while its picture is wholly outside.
      // Use the same intersection as the picture observer and the perf census.
      await page.waitForFunction(()=>{
        const shown = [...document.querySelectorAll('.pb-tile .pb-thumbnail')].filter(el=>{
          const r=el.getBoundingClientRect(), port=el.closest('.pb-port').getBoundingClientRect();
          return r.right>port.left && r.left<port.right && r.bottom>port.top && r.top<port.bottom;
        });
        return shown.length && shown.every(el=>el.querySelector('iframe')?.contentDocument?.body?.childElementCount);
      });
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
      // A draft no session works on any more is free; in its last three days it says when time moves it.
      const sync = tile('storage/device-sync');
      assert.notEqual(await sync.getAttribute('data-free'),null);
      assert.equal(await sync.locator('.kit-tile-by').innerText(),'Free');
      assert.equal(await sync.locator('.kit-tile-date[data-new]').innerText(),'to the bin in 2 days');
      assert.equal(await tile('storage/offline-storage').getAttribute('data-free'),null);
      assert.equal(await tile('storage/offline-storage').locator('.kit-tile-date[data-new]').count(),0);
      await frame(sync,1,width===720 ? .40 : .29);
      await take(page,'free-card',width);
      const areaLabel = port.locator('[data-area=interface] h2 button');
      await frame(areaLabel,1,.3,.2);await areaLabel.click();await take(page,'area-selected',width);
      await button('Write').click();await frame(tile(pool),1);await take(page,'rail-write',width);await button('Select').click();
      await zoom(.58);
      const show = async address => {await tile(address).focus();await page.keyboard.press('Enter');await page.locator('.page-tab-view .page-opened iframe').first().waitFor();};
      const closePageTab = async () => {
        await page.locator('.tabw.page-tab.on > button.x').click({force:true});
        await page.locator('.tab[data-id="project"][aria-selected="true"]').waitFor();
        await port.waitFor();
      };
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
      const thumb = page.frameLocator('[data-board-key="'+plain+'"] iframe');
      assert.deepEqual(await colors(thumb.locator('html')), palette);
      assert.ok(await tile(plain).locator('iframe').evaluate(f => f.clientWidth < 960),
        'a short HTML page reflows to fill the face');
      await show(plain);
      const plainStill = page.frameLocator('.person-still iframe');
      await plainStill.getByText('Swim four lengths at an even pace.').waitFor();
      assert.deepEqual(await colors(plainStill.locator('html')), palette);
      await take(page,'no-background',width);
      assert.equal(await button('Run page').count(),0,'A still page has no run action');
      await closePageTab();
      await show(pool);
      await page.frameLocator('.person-still iframe').locator('section').first().waitFor();
      await take(page,'html',width);
      const part=page.locator('.person-part[data-piece-overlay="reading"] .person-part-focus');
      await part.focus();
      await page.locator('.person-part[data-piece-overlay="reading"][data-pointed]').waitFor();
      await page.locator('.person-part[data-piece-overlay="reading"]').getByRole('button',{name:/Add remark/}).waitFor();
      assert.equal(await page.locator('.page-piece-bar, .kit-piece-outline').count(),0);
      assert.equal(await button('Open piece').count(),0);
      await take(page,'point',width);
      await button('Run page').click();
      const live=page.frameLocator('iframe[title="Closed page view"]').frameLocator('iframe');
      await live.locator('[data-piece="reading"]').waitFor();
      await page.locator('.page-tab-view .kit-tab-head').getByRole('img',{name:'Described files have changed'}).waitFor();
      await core.rpc('pages.edit',{project_id:project,edit:{kind:'still_true',name:pool}});
      await page.locator('.page-tab-view .kit-tab-head').getByRole('img',{name:'Described files have changed'}).waitFor({state:'hidden'});
      await page.locator('iframe[title="Closed page view"]').waitFor({state:'detached'});
      await button('Run page').click();
      await live.locator('[data-piece="reading"]').waitFor();
      await closePageTab();
      await tile(pool).getByRole('img',{name:'Described files have changed'}).waitFor({state:'hidden'});
      await page.locator('iframe[title="Closed page view"]').waitFor({state:'detached'});
      for(const [address,label,selector] of [['interface/training-states','mermaid','svg'],['storage/training-schema','schema','svg']]) {
        await show(address);
        await page.frameLocator('.person-still iframe').locator(selector).first().waitFor();
        await take(page,label,width); await closePageTab();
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
        // The tray spans the part of its card the window shows: centred where there is room, flush with a side at the window's edge.
        assert.ok(Math.abs(gap - 6) <= 1 && keys.x <= Math.max(tile.left, board.x) + 1 &&
          keys.x + keys.width >= Math.min(tile.right, board.x + board.width) - 1,
          JSON.stringify({width,above,gap,keys,tile}));
        assert.ok(keys.x >= board.x && keys.y >= board.y && keys.x + keys.width <= board.x + board.width + 1 &&
          keys.y + keys.height <= board.y + board.height + 1, JSON.stringify({width,above,keys,board,tile}));
        assert.deepEqual(await placement(), before, 'selecting a tile keeps it and the camera still');
      }
      await take(page,'tile-actions',width);
      await button('Send to agent').click();
      assert.deepEqual(await page.locator('.kit-compose textarea').evaluate(el=>[getComputedStyle(el).boxShadow,getComputedStyle(el).backgroundColor]),['none','rgba(0, 0, 0, 0)']);
      await take(page,'give',width);
      const give=page.getByRole('dialog',{name:'Send '+pool+' to agent'});
      await give.getByPlaceholder('Note to the agent').fill('Keep the last split.');
      await take(page,'give-typed',width);
      await give.getByRole('button',{name:'Destination'}).click();await give.getByRole('menu').waitFor();
      // The open list hides the footer keys it lies over: the list is the element at their centres, and its face is whole once its entrance ends.
      const cover=await give.getByRole('menu').evaluate(async menu=>{
        await Promise.all(menu.getAnimations().map(a=>a.finished.catch(()=>{})));
        const box=menu.getBoundingClientRect(),style=getComputedStyle(menu);
        const keys=[...menu.closest('dialog').querySelectorAll('footer button')].map(key=>{const r=key.getBoundingClientRect();return {key:key.textContent,x:r.x+r.width/2,y:r.y+r.height/2};})
          .filter(k=>k.x>box.left && k.x<box.right && k.y>box.top && k.y<box.bottom);
        return {opacity:style.opacity,opaqueFace:style.backgroundImage.startsWith('linear-gradient(rgb(') || /^rgb\(/.test(style.backgroundColor),under:keys.map(k=>k.key),through:keys.filter(k=>!menu.contains(document.elementFromPoint(k.x,k.y))).map(k=>k.key)};
      });
      assert.ok(cover.under.length && !cover.through.length && cover.opacity==='1' && cover.opaqueFace,JSON.stringify({width,cover}));
      const menu = give.getByRole('menu');
      const longRow = menu.getByRole('menuitemradio', { name: longSessionName + ', working', exact: true });
      assert.equal(await longRow.getAttribute('title'), longSessionName);
      assert.ok(await longRow.locator('.kit-destination-entry > span').evaluate(el =>
        el.scrollWidth > el.clientWidth && getComputedStyle(el).textOverflow === 'ellipsis'));
      await menu.evaluate(menu => {
        const box = menu.getBoundingClientRect();
        const key = menu.previousElementSibling.getBoundingClientRect();
        const cap = Math.max(key.width, 34 * parseFloat(getComputedStyle(menu).fontSize));
        const rows = [...menu.querySelectorAll('.kit-destination-entry')];
        const states = rows.map(row => row.querySelector('small').getBoundingClientRect());
        const labels = rows.map(row => row.querySelector('span'));
        if (box.width > cap + 1 || box.width < key.width - 1 || box.left < 0 || box.right > innerWidth ||
            !labels.every(label => getComputedStyle(label).whiteSpace === 'nowrap' &&
              Math.abs(label.offsetHeight - labels[0].offsetHeight) <= 1) ||
            !states.every(state => Math.abs(state.right - states[0].right) <= 1 && state.right <= box.right)) {
          throw Error('Destination rows must fit the capped menu in single lines with aligned states: '+JSON.stringify({cap,key:key.width,width:box.width,right:box.right,states:states.map(s=>s.right),labels:labels.map(s=>[s.offsetHeight,getComputedStyle(s).whiteSpace])}));
        }
      });
      await page.keyboard.press('End');
      assert.equal(await menu.getByRole('menuitemradio').last().evaluate(el => el === document.activeElement), true);
      await take(page,'give-menu',width);
      await page.keyboard.press('Escape');
      assert.equal(await give.getByRole('button',{name:'Destination'}).evaluate(el => el === document.activeElement), true);
      await sendSession(give);
      await page.waitForFunction(({term,text})=>__fake.terminalInput.some(p=>p.term===term && p.text.includes(text)),
        {term:records.ids.cues.terminal,text:pool+': Keep the last split.'}).catch(async e=>{console.error(await page.evaluate(()=>({input:__fake.terminalInput,calls:__fake.calls.slice(-8),alert:document.querySelector('[role=alert]')?.textContent})));throw e;});
      const paste=await page.evaluate(id=>__fake.terminalInput.filter(p=>p.term===id).map(p=>p.text).join(''),records.ids.cues.terminal);
      assert.match(paste.slice(paste.indexOf(pool)),/\r$/);
      await page.getByRole('tab',{name:'Project',exact:true}).first().click();
      await tile(pool).focus();await page.keyboard.press('Space');
      assert.deepEqual(
        await page.locator('.pb-line .kit-view-switch button').allTextContents(),
        ['Board', 'List', 'Machines', 'Statistics'],
        'board head view switch carries Board, List, Machines and Statistics',
      );
      await page.locator('.pb-line .pb-find-key').click();
      await page.locator('.pb-find').waitFor();
      await take(page,'board-find',width);
      await page.keyboard.press('Escape');
      await page.locator('.pb-find').waitFor({state:'detached'});
      await button('List').click();
      await page.locator('.pb-list').waitFor();
      assert.equal(await button('List').getAttribute('aria-pressed'),'true');
      assert.equal(await button('Board').getAttribute('aria-pressed'),'false');
      assert.equal(await button('Statistics').getAttribute('aria-pressed'),'false');
      await take(page,'list',width);
      await button('Board').click();
      await port.waitFor();
      assert.equal(await button('Board').getAttribute('aria-pressed'),'true');
      assert.equal(await button('List').getAttribute('aria-pressed'),'false');
      await button('Statistics').click();
      // The tab opens on the month; the Total's sessions follow the period.
      const sessions = (words) => page.locator('.st-tab .st-total .st-caps').filter({ hasText: words }).waitFor();
      const days = await page.evaluate(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate(); });
      await page.locator('.st-tab .st-stacks[data-columns="' + days + '"]').waitFor();
      await sessions('57 sessions');
      const photographRange = async range => {
        await take(page,'statistics-' + range,width);
        if (!out) return;
        const height = await page.locator('.statistics').evaluate(el => innerHeight + el.scrollHeight - el.clientHeight);
        await page.setViewportSize({width,height:height+1});
        try { await take(page,'statistics-' + range + '-full',width); }
        finally { await page.setViewportSize({width,height:900}); }
      };
      await photographRange('month');
      await page.getByRole('group', { name: 'Period' }).getByRole('button', { name: 'Week', exact: true }).click();
      await page.locator('.st-tab .st-stacks[data-columns="7"]').waitFor();
      await sessions('21 sessions');
      assert.equal(await button('Statistics').getAttribute('aria-pressed'),'true');
      await photographRange('week');
      await page.keyboard.press('Escape');
      await port.waitFor();
      await button('Statistics').click();
      await button('Board').click();
      await port.waitFor();
      await button('Statistics').click();
      await settingsFromBoard(page, width);
      if(width===1440){await page.keyboard.press('Escape');await detachedGives(browser,page,records,project,core,server.url);}
      await page.close();
      if(out) {
        const fixture = JSON.parse(twelve);
        // The sketch from the paper check takes the mermaid page's turn in the interface area; the project note stays in Notes.
        fixture['interface/lap-rhythm']={...papers['lap-rhythm'], area:'interface'};
        delete fixture['interface/training-states'];
        delete fixture['interface/start-a-set'];
        fs.writeFileSync(fixtureIndex,JSON.stringify(fixture));
        fs.writeFileSync(fixtureNotes,JSON.stringify({[kept.id]:kept}));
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
          await photos.locator('.pb-line button').filter({hasText:'Notes'}).click();
          await photos.locator('.pb-project-note[data-note-id=between-sets]').click();
          await photos.getByRole('button',{name:'Move to idea bin',exact:true}).waitFor();
          await take(photos,'twelve-note',width);
          await photos.getByRole('button',{name:'Close notes'}).click();
          const sketch=await focus('lap-rhythm');
          await sketch.frameLocator('iframe').locator('svg path').first().waitFor({state:'attached'});
          await take(photos,'twelve-sketch',width);
          await sketch.press('Enter');
          await photos.getByRole('dialog',{name:'Draw sketch'}).waitFor();
          await take(photos,'twelve-drawing',width);
        } finally {await photos.close();}
      }
      fs.writeFileSync(fixtureIndex,twelve);
      fs.rmSync(fixtureNotes,{force:true});
    }
    const pageShotsIdx = process.argv.indexOf('--page-shots');
    const pageShotsDir = pageShotsIdx >= 0 ? process.argv[pageShotsIdx + 1] : null;
    await checkOpenedPageTabs(browser, server, core, project, folder, records, now, pageShotsDir);
  } finally {await browser?.close();await server?.close();await core?.close();}
}

async function inspectTabHead(page, label) {
  const result = await page.locator('.page-tab-view .kit-tab-head').first().evaluate((head) => {
    const h = head.getBoundingClientRect();
    const crumb = head.querySelector('.kit-crumb');
    const facts = head.querySelector('.kit-head-facts');
    const actions = head.querySelector('.kit-pane-actions');
    const copy = head.querySelector('.kit-crumb-copy');
    const copyIcon = copy?.querySelector('svg');
    const boxes = [crumb, facts, actions].filter(Boolean).map((el) => {
      const r = el.getBoundingClientRect();
      return { cls: el.className, left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    });
    const overlaps = [];
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 1 && oy > 1) overlaps.push([a.cls, b.cls, ox, oy]);
      }
    }
    const titles = [...head.querySelectorAll('.kit-crumb, .kit-crumb *, .kit-head-title')]
      .filter((el) => el.hasAttribute('title'))
      .map((el) => el.tagName + ':' + el.getAttribute('title'));
    const actionLabels = actions ? [...actions.querySelectorAll('button')].map((b) => b.textContent.trim()) : [];
    const actionRects = actions ? [...actions.querySelectorAll('button')].map((b) => b.getBoundingClientRect().toJSON()) : [];
    const hasDot = head.textContent.includes('·');
    const headingsInHead = head.querySelectorAll('h1,h2,h3').length;
    const copyRect = copyIcon?.getBoundingClientRect();
    const outOfBounds = boxes.filter((b) => b.left < h.left - 1 || b.right > h.right + 1);
    const wrappedLeftMismatch = [];
    if (crumb && head.hasAttribute('data-wrap-actions') && actions) {
      const diff = Math.abs(actions.getBoundingClientRect().left - crumb.getBoundingClientRect().left);
      if (diff > 1.5) wrappedLeftMismatch.push(['actions', diff]);
    }
    if (crumb && head.hasAttribute('data-wrap-facts') && facts) {
      const diff = Math.abs(facts.getBoundingClientRect().left - crumb.getBoundingClientRect().left);
      if (diff > 1.5) wrappedLeftMismatch.push(['facts', diff]);
    }
    return {
      overflow: head.scrollWidth > head.clientWidth + 1,
      scrollWidth: head.scrollWidth,
      clientWidth: head.clientWidth,
      overlaps,
      outOfBounds,
      titles,
      hasDot,
      headingsInHead,
      actionLabels,
      actionSameRow: actionRects.length < 2 || actionRects.every((r) => Math.abs(r.top - actionRects[0].top) <= 1),
      actionOrdered: actionRects.length < 2 || actionRects[0].right <= actionRects[1].left + 1,
      copyVisible: !copyRect || (copyRect.width >= 10 && copyRect.right <= h.right + 1 && copyRect.left >= h.left - 1),
      crumbText: crumb?.textContent ?? '',
      wrappedLeftMismatch,
    };
  });
  assert.equal(result.overflow, false, `${label}: head overflows (${result.scrollWidth} > ${result.clientWidth})`);
  assert.deepEqual(result.overlaps, [], `${label}: head overlaps`);
  assert.deepEqual(result.outOfBounds, [], `${label}: head elements outside bounds`);
  assert.deepEqual(result.titles, [], `${label}: head elements must not carry native title tooltips`);
  assert.equal(result.hasDot, false, `${label}: head must not use middot separators`);
  assert.equal(result.headingsInHead, 0, `${label}: page tab head must not repeat the title`);
  assert.equal(result.copyVisible, true, `${label}: copy icon clipped`);
  assert.equal(result.actionSameRow, true, `${label}: action keys must move together as one group`);
  assert.equal(result.actionOrdered, true, `${label}: action keys must keep their order`);
  assert.deepEqual(result.wrappedLeftMismatch, [], `${label}: wrapped head lines must share their left edge`);
  return result;
}

async function inspectStreakDocument(page, paneWidth, label) {
  await page.waitForFunction(() => {
    const f = document.querySelector('.page-tab-view .person-still iframe');
    const d = f?.contentDocument;
    return d?.querySelectorAll('.ft-opts').length === 2 && d?.querySelectorAll('.ft-md-table').length === 3;
  });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
  const frameHasTitleAttr = await page.locator('.page-tab-view .person-still iframe').first().evaluate((f) => f.hasAttribute('title'));
  assert.equal(frameHasTitleAttr, false, `${label}: still iframe must not carry a native title tooltip`);

  const report = await page.locator('.page-tab-view .person-still iframe').first().evaluate((frame) => {
    const doc = frame.contentDocument;
    const win = doc.defaultView;
    const html = doc.documentElement;
    const body = doc.body;
    const article = doc.querySelector('article.ft-md');
    const viewportW = html.clientWidth;
    const wideEls = [];
    for (const el of article.querySelectorAll('*')) {
      if (el.closest('thead') && el.closest('table[data-stacked]')) continue;
      if (el.matches('pre, pre *, code, wbr, col, colgroup, style')) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      if (r.right > viewportW + 1.5 || r.left < -1.5) {
        wideEls.push({ tag: el.tagName, cls: el.className, left: Math.round(r.left), right: Math.round(r.right), viewportW });
      }
    }
    const tableBoxes = [...article.querySelectorAll('.ft-md-table-box')].map((box, i) => {
      const table = box.querySelector('table');
      return {
        index: i,
        stacked: table.hasAttribute('data-stacked'),
        scrollW: box.scrollWidth,
        clientW: box.clientWidth,
        tableScrollW: table.scrollWidth,
      };
    });
    const optionGroups = [...article.querySelectorAll('.ft-opts')].map((group, i) => {
      const cards = [...group.querySelectorAll(':scope > .opt')];
      const rows = new Map();
      for (const c of cards) {
        const top = Math.round(c.getBoundingClientRect().top);
        rows.set(top, (rows.get(top) ?? 0) + 1);
      }
      const dts = [...group.querySelectorAll('.crit > dt')].map((dt) => {
        const r = doc.createRange();
        r.selectNodeContents(dt);
        const rects = [...r.getClientRects()].filter((x) => x.width > 0.5 && x.height > 0.5);
        return { text: dt.textContent.trim(), lines: new Set(rects.map((x) => Math.round(x.top))).size };
      });
      return {
        index: i,
        count: cards.length,
        cols: Number(group.dataset.cols || 0),
        rowCounts: [...rows.values()],
        scrollW: group.scrollWidth,
        clientW: group.clientWidth,
        cardOverflows: cards.filter((c) => c.scrollWidth > c.clientWidth + 1).length,
        critStacked: group.querySelector('.crit')?.hasAttribute('data-crit-stack') ?? false,
        dts,
      };
    });
    const brokenWords = [];
    const range = doc.createRange();
    for (const cell of article.querySelectorAll('.ft-md-table th, .ft-md-table td, .ft-opts h3 > span:first-child, .ft-opts .crit dt, .ft-opts .crit dd')) {
      if (cell.closest('thead') && cell.closest('table[data-stacked]')) continue;
      const cellRect = cell.getBoundingClientRect();
      if (cellRect.width <= 0) continue;
      const walker = doc.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        if (node.parentElement?.closest('.ft-long-token')) continue;
        const text = node.textContent ?? '';
        const re = /\S+/g;
        let m;
        while ((m = re.exec(text)) !== null) {
          const word = m[0];
          if (word.length > 24) continue;
          range.setStart(node, m.index);
          range.setEnd(node, m.index + word.length);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
          const lines = new Set(rects.map((r) => Math.round(r.top)));
          if (lines.size > 1) brokenWords.push({ word, lines: lines.size, cell: cell.textContent.slice(0, 40) });
          const maxW = rects.reduce((acc, r) => Math.max(acc, r.width), 0);
          if (maxW > cellRect.width + 1.5) {
            brokenWords.push({ word, overflow: Math.round(maxW - cellRect.width), cellW: Math.round(cellRect.width) });
          }
        }
      }
    }
    const table1 = article.querySelectorAll('.ft-md-table')[0];
    const rowLabelLines = table1 ? [...table1.querySelectorAll('tbody > tr > td:first-child')].map((td) => {
      range.selectNodeContents(td);
      const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
      return { text: td.textContent.trim(), lines: new Set(rects.map((r) => Math.round(r.top))).size };
    }) : [];
    const h1s = [...article.querySelectorAll('h1')].map((h) => ({
      text: h.textContent.trim(),
      borderBottom: parseFloat(win.getComputedStyle(h).borderBottomWidth),
    }));
    const h2Borders = [...article.querySelectorAll('h2')].map((h) => parseFloat(win.getComputedStyle(h).borderBottomWidth));
    const blocks = [...article.querySelectorAll(':scope > h1, :scope > h2, :scope > p, :scope > .ft-opts, :scope > .ft-md-table-box, :scope > .ft-code, :scope > .ft-quote, :scope > .ft-ul, :scope > .ft-ol, :scope > hr')];
    const lefts = blocks.map((b) => Math.round(b.getBoundingClientRect().left));
    const rights = blocks.map((b) => Math.round(b.getBoundingClientRect().right));
    return {
      docOverflow: html.scrollWidth > html.clientWidth + 1 || body.scrollWidth > body.clientWidth + 1,
      htmlScrollW: html.scrollWidth,
      htmlClientW: html.clientWidth,
      wideEls: wideEls.slice(0, 8),
      tableBoxes,
      optionGroups,
      brokenWords: brokenWords.slice(0, 8),
      rowLabelLines,
      h1s,
      h2Borders,
      leftSpread: Math.max(...lefts) - Math.min(...lefts),
      rightSpread: Math.max(...rights) - Math.min(...rights),
    };
  });

  assert.equal(report.docOverflow, false, `${label}: iframe horizontal overflow (${report.htmlScrollW} > ${report.htmlClientW})`);
  assert.deepEqual(report.wideEls, [], `${label}: elements wider than pane`);
  for (const tb of report.tableBoxes) {
    assert.ok(tb.scrollW <= tb.clientW + 1 && tb.tableScrollW <= tb.clientW + 1,
      `${label}: table ${tb.index} overflows (${tb.tableScrollW}/${tb.scrollW} > ${tb.clientW})`);
  }
  for (const og of report.optionGroups) {
    assert.ok(og.scrollW <= og.clientW + 1 && og.cardOverflows === 0,
      `${label}: option group ${og.index} overflows (${og.scrollW} > ${og.clientW}, cards=${og.cardOverflows})`);
    // Every row in an option card group must be balanced (never a 2+1 orphan).
    assert.ok(og.rowCounts.every((n) => n === og.rowCounts[0]),
      `${label}: option group ${og.index} unbalanced rows ${JSON.stringify(og.rowCounts)}`);
  }
  assert.deepEqual(report.brokenWords, [], `${label}: broken/overflowing ordinary words`);
  assert.equal(report.h1s.length, 1, `${label}: title heading must appear once inside page content`);
  assert.equal(report.h1s[0].text, 'Streak counting rules');
  assert.ok(report.h1s[0].borderBottom >= 1, `${label}: page title heading carries the one bottom rule`);
  assert.ok(report.h2Borders.every((w) => w === 0), `${label}: section headings must not carry bottom rules`);
  assert.ok(report.leftSpread <= 2 && report.rightSpread <= 2,
    `${label}: single column edges drifted (leftSpread=${report.leftSpread}, rightSpread=${report.rightSpread})`);
  assert.equal(report.optionGroups.length, 2, `${label}: chosen comparison tables render as option cards`);
  if (paneWidth <= 480) {
    assert.equal(report.optionGroups[0].cols, 1, `${label}: 2-option cards stack to 1 col at ${paneWidth} px`);
    assert.equal(report.optionGroups[1].cols, 1, `${label}: 3-option cards stack to 1 col at ${paneWidth} px`);
  }
  if (paneWidth >= 660) {
    assert.equal(report.optionGroups[0].cols, 2, `${label}: 2-option cards sit side by side at ${paneWidth} px`);
  }
  if (paneWidth >= 1000) {
    assert.equal(report.optionGroups[1].cols, 3, `${label}: 3-option cards sit 3-up wide`);
    assert.equal(report.optionGroups[0].critStacked, false, `${label}: 2-option card labels sit inline wide`);
    assert.ok(report.optionGroups[0].dts.every((d) => d.lines === 1),
      `${label}: short 2-option card labels stay on one line wide`);
  }
  if (paneWidth <= 360) {
    assert.equal(report.tableBoxes[0].stacked, true, `${label}: 3-col table must stack at 360 px`);
    for (const row of report.rowLabelLines) {
      assert.equal(row.lines, 1, `${label}: stacked row heading "${row.text}" split across ${row.lines} lines`);
    }
  }
  if (paneWidth >= 620) {
    assert.equal(report.tableBoxes[0].stacked, false, `${label}: 3-col table fits at ${paneWidth} px`);
    for (const row of report.rowLabelLines) {
      assert.equal(row.lines, 1, `${label}: short row label "${row.text}" wrapped to ${row.lines} lines`);
    }
  }
  if (paneWidth <= 480) {
    assert.equal(report.tableBoxes[1].stacked, true, `${label}: 7-col table must stack at ${paneWidth} px`);
  }
  if (paneWidth >= 1000) {
    assert.equal(report.tableBoxes[1].stacked, false, `${label}: 7-col table fits wide`);
    assert.equal(report.tableBoxes[2].stacked, false, `${label}: long-token table fits wide`);
  }
  return report;
}

async function checkOpenedPageTabs(browser, server, core, project, folder, baseRecords, now, shotsDir) {
  const { STREAK_FIXTURE } = await import('../ui/src/pages/forms/text/gallery/fixtures.ts');
  const fixtureIndex = path.join(folder, '.align52/project/pages/index.json');
  const savedIndex = fs.readFileSync(fixtureIndex, 'utf8');
  const previewHtml = `<!doctype html><html lang="en"><body style="margin:0;padding:24px 32px;background:#0a0a0b;color:#f5f5f7;font:14px/1.5 system-ui">
    <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:16px">
      <div><div style="font-size:11px;letter-spacing:.08em;color:#afb0b8">TODAY</div><h1 style="margin:4px 0 0;font-size:28px">Monday, December 7</h1></div>
      <span id="count" style="color:#afb0b8">No habits yet</span>
    </div>
    <div style="display:flex;gap:8px;margin-bottom:20px">
      <input id="habit" placeholder="Add a daily habit..." style="flex:1;padding:10px 14px;border-radius:10px;border:1px solid #37383f;background:#111114;color:#f5f5f7;font:inherit">
      <button id="add" type="button" style="padding:10px 18px;border-radius:10px;border:0;background:#37383f;color:#f5f5f7;font:inherit">Add</button>
    </div>
    <div style="padding:48px 24px;border:1px dashed #37383f;border-radius:12px;text-align:center;color:#afb0b8">
      <strong style="display:block;color:#f5f5f7;font-size:16px;margin-bottom:6px">No habits yet</strong>
      Add your first daily habit to check it off today and build a streak.
    </div>
    <script>document.getElementById('count').textContent='No habits yet (live)';</script>
  </body></html>`;
  const habitsMd = '# Data model: habits and check-ins\n\n## Decision: separate check-in map keyed by habit ID\n\nKeep each check-in keyed by habit ID and local calendar date.\n';

  if (shotsDir) fs.mkdirSync(shotsDir, { recursive: true });
  const shot = async (page, name) => {
    if (!shotsDir) return;
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    await page.screenshot({ path: path.join(shotsDir, name + '.png') });
  };

  try {
    fs.writeFileSync(fixtureIndex, '{}');
    for (const [area, name, title, file, text] of [
      ['data-model', 'streaks', 'Streak counting rules', 'streaks.md', STREAK_FIXTURE.source],
      ['data-model', 'habits-and-check-ins', 'Data model: habits and check-ins', 'habits.md', habitsMd],
      ['main-screen', 'main-screen-preview', 'Main screen: built preview (with demo data)', 'main-screen-preview.html', previewHtml],
    ]) {
      await core.rpc('pages.upload', { name: file, offset: 0, bytes: [...Buffer.from(text)] });
      await core.rpc('pages.edit', { project_id: project, edit: { kind: 'show', files: [file], area, name, title, anchors: [], pieces: [], threads: [] } });
    }
    const idx = JSON.parse(fs.readFileSync(fixtureIndex, 'utf8'));
    idx['data-model/streaks'].maker = { agent: 'agy', session: null };
    idx['data-model/streaks'].time = Date.UTC(2026, 11, 6);
    idx['data-model/habits-and-check-ins'].maker = { agent: 'agy', session: null };
    idx['data-model/habits-and-check-ins'].state = 'truth';
    idx['data-model/habits-and-check-ins'].time = Date.UTC(2026, 11, 6);
    idx['main-screen/main-screen-preview'].maker = { agent: 'claude', session: null };
    idx['main-screen/main-screen-preview'].time = Date.UTC(2026, 11, 7);
    fs.writeFileSync(fixtureIndex, JSON.stringify(idx, null, 2) + '\n');

    const records = structuredClone(baseRecords);
    let failNextPlace = false;
    const openWorkspace = async (width, height = 960, layoutOverride = null) => {
      const rec = structuredClone(records);
      if (layoutOverride) {
        const row = rec.layouts.find((l) => l.id === project);
        if (row) row.tree = layoutOverride;
        else rec.layouts.push({ id: project, rev: 1, tree: layoutOverride });
      }
      const conn = await core.connect();
      const wrappedFixture = (name, args) => {
        if (failNextPlace && name === 'pages.edit' && args?.edit?.kind === 'place_area') {
          failNextPlace = false;
          return Promise.reject(new Error('Placement refused by fixture'));
        }
        return conn(name, args);
      };
      wrappedFixture.calls = conn.calls;
      const p = await open(browser, {
        label: 'workspace', records: rec, url: server.url,
        viewport: { width, height }, dpr: 2, fixed: now,
        query: '?project=' + project, projectFixture: wrappedFixture,
      });
      p.on('pageerror', (e) => console.error('page-tab error:', e.message));
      p.setDefaultTimeout(8000);
      await p.evaluate(() => {
        window.__copied = [];
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value: { writeText: (t) => { window.__copied.push(t); return Promise.resolve(); } },
        });
      });
      return p;
    };

    // 1. Open as a tab right after Project, deduplicate reopen, two page tabs, close back to Project, camera preserved.
    const page = await openWorkspace(1440, 960);
    try {
      await page.getByRole('tab', { name: 'Project', exact: true }).first().click();
      await page.locator('[data-board-key="data-model/streaks"] .kit-tile').waitFor();
      await page.locator('.pb-port').dispatchEvent('wheel', { deltaX: 40, deltaY: 20, bubbles: true, cancelable: true });
      const savedCamera = await page.locator('.board-plane').evaluate((el) => el.style.transform);

      // A refused area move returns its cards once to their old place and surfaces the alert.
      {
        const tileWrap = page.locator('[data-board-key="data-model/streaks"]');
        const beforePos = await tileWrap.evaluate((el) => [el.offsetLeft, el.offsetTop]);
        const b = await page.locator('[data-area="data-model"] h2').boundingBox();
        failNextPlace = true;
        const sx = b.x + 12, sy = b.y + b.height / 2;
        await page.mouse.move(sx, sy);
        await page.mouse.down();
        await page.mouse.move(sx + 72, sy + 48, { steps: 4 });
        await page.mouse.up();
        await page.getByRole('alert').filter({ hasText: /Placement refused by fixture/ }).waitFor();
        const revertedPos = await tileWrap.evaluate((el) => [el.offsetLeft, el.offsetTop]);
        assert.deepEqual(revertedPos, beforePos, 'a refused area move returns its cards to their prior place');
        await page.locator('.pb-port').dispatchEvent('wheel', { deltaX: 0, deltaY: 0, bubbles: true, cancelable: true });
      }

      const cameraBeforeOpen = await page.locator('.board-plane').evaluate((el) => el.style.transform);
      assert.equal(cameraBeforeOpen, savedCamera);
      await page.locator('[data-board-key="data-model/streaks"] .kit-tile').focus();
      await page.keyboard.press('Enter');
      const streakTab = page.locator('.tab[data-id="page:data-model/streaks"]');
      await streakTab.waitFor();
      assert.equal(await streakTab.getAttribute('aria-selected'), 'true');
      assert.equal(await streakTab.locator('.kit-mark').count(), 1, 'page tab carries maker mark');
      assert.equal(await streakTab.locator('.kit-state[data-state="draft"]').count(), 1, 'draft page tab carries state sign');
      const tabOrder1 = await page.locator('.pane .tabs .tab').evaluateAll((els) => els.map((e) => e.dataset.id));
      assert.deepEqual(tabOrder1.slice(0, 2), ['project', 'page:data-model/streaks']);
      await inspectTabHead(page, 'streaks-wide-1440');
      await inspectStreakDocument(page, 1440, 'streaks-wide-1440');
      assert.equal(await page.getByRole('button', { name: 'Close page', exact: true }).count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Show beside board', exact: true }).count(), 0);
      assert.equal(await page.getByRole('button', { name: 'Previous page', exact: true }).count(), 0);
      await shot(page, '01-streaks-tab-wide-1440');

      // Scroll to inspect the 7-column and long-token tables in wide mode.
      await page.locator('.page-tab-view .person-still iframe').first().evaluate((f) => {
        f.contentDocument.querySelectorAll('.ft-md-table')[1].scrollIntoView({ block: 'start' });
      });
      await shot(page, '02-streaks-7col-longtoken-wide-1440');

      // Compact section jump list scrolls to section and updates breadcrumb.
      await page.getByRole('button', { name: 'Page sections', exact: true }).click();
      await page.getByRole('menuitemradio', { name: 'Stored identifiers and digests' }).waitFor();
      await shot(page, '02b-streaks-sections-menu-1440');
      await page.getByRole('menuitemradio', { name: 'Stored identifiers and digests' }).click();
      await page.waitForFunction(() => document.querySelector('.kit-crumb-section')?.textContent.toLowerCase().includes('stored'));

      // Copy key copies exact full address; hovering shows no covering tooltip.
      await page.locator('.kit-crumb-copy').hover();
      assert.equal(await page.locator('.name-reveal:visible').count(), 0);
      await page.locator('.kit-crumb-copy').click();
      await page.locator('.kit-crumb-copy[data-copied]').waitFor();
      assert.equal(await page.evaluate(() => __fake.clipboard ?? window.__copied.at(-1)), 'data-model/streaks');

      // Clicking area breadcrumb returns to Project tab framed on data-model.
      await page.getByRole('button', { name: 'Show data-model on board', exact: true }).click();
      await page.locator('.tab[data-id="project"][aria-selected="true"]').waitFor();
      await page.locator('[data-board-key="data-model/streaks"]').waitFor();

      // Reopening data-model/streaks focuses existing tab without creating a duplicate.
      await page.locator('[data-board-key="data-model/streaks"] .kit-tile').dblclick();
      assert.equal(await page.locator('.tab[data-id="page:data-model/streaks"]').count(), 1);
      assert.equal(await streakTab.getAttribute('aria-selected'), 'true');

      // Open a second page tab (long title + long address + runnable HTML).
      await page.locator('.tab[data-id="project"]').click();
      // The board stays mounted while a page is in front. A locator can
      // resolve a parked tile before the tab switch makes it focusable.
      const nextTile = page.locator('[data-board-key="main-screen/main-screen-preview"] .kit-tile');
      await nextTile.waitFor({state:'visible'});
      await page.locator('.tab[data-id="project"][aria-selected="true"]').waitFor();
      await nextTile.focus();
      // Tab activation schedules terminal focus on the next frame. The board
      // must still own the next key after that callback would have run.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
      assert(await nextTile.evaluate(el => el === document.activeElement));
      await page.keyboard.press('Enter');
      await page.locator('.tab[data-id="page:main-screen/main-screen-preview"][aria-selected="true"]').waitFor();
      const tabOrder2 = await page.locator('.pane .tabs .tab').evaluateAll((els) => els.map((e) => e.dataset.id));
      assert.deepEqual(tabOrder2.slice(0, 3), ['project', 'page:main-screen/main-screen-preview', 'page:data-model/streaks']);
      await shot(page, '03-two-page-tabs-1440');

      // Split streaks tab right beside the board using existing split control.
      await streakTab.click();
      await page.evaluate(() => __ws.command('split-right'));
      await page.waitForFunction(() => document.querySelectorAll('.pane:not([hidden])').length === 2);
      await inspectTabHead(page, 'streaks-split-beside-board');
      await inspectStreakDocument(page, 720, 'streaks-split-beside-board');
      await shot(page, '04-streaks-split-beside-board-1440');

      // Save persisted layout tree to verify restart keeps open page tabs.
      const persistedLayout = await page.evaluate((pid) => structuredClone(__ws.layout(pid)), project);

      // Escape on focused page tab closes it and returns focus to Project tab.
      await page.keyboard.press('Escape');
      await page.locator('.tab[data-id="page:data-model/streaks"]').waitFor({ state: 'detached' });
      await page.locator('.tab[data-id="project"][aria-selected="true"]').waitFor();

      // Close second page tab with ⌘W (close-tab) -> returns to Project.
      await page.locator('.tab[data-id="page:main-screen/main-screen-preview"]').click();
      await page.evaluate(() => __ws.command('close-tab'));
      await page.locator('.tab[data-id="page:main-screen/main-screen-preview"]').waitFor({ state: 'detached' });
      await page.locator('.tab[data-id="project"][aria-selected="true"]').waitFor();

      // Verify exact camera restoration after simple open + Escape.
      await page.locator('.pb-port').dispatchEvent('wheel', { deltaX: 55, deltaY: 35, bubbles: true, cancelable: true });
      const cam1 = await page.locator('.board-plane').evaluate((el) => el.style.transform);
      await page.locator('[data-board-key="data-model/streaks"] .kit-tile').focus();
      await page.keyboard.press('Enter');
      await streakTab.waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.tab[data-id="project"][aria-selected="true"]').waitFor();
      const cam2 = await page.locator('.board-plane').evaluate((el) => el.style.transform);
      assert.equal(cam2, cam1, 'returning to Project tab restores board camera position');

      // Verify persisted page tabs survive a fresh restart.
      const restarted = await openWorkspace(1440, 960, persistedLayout);
      try {
        await restarted.locator('.tab[data-id="page:data-model/streaks"]').waitFor();
        await restarted.locator('.tab[data-id="page:main-screen/main-screen-preview"]').waitFor();
        await inspectStreakDocument(restarted, 720, 'restarted-streaks-tab');
      } finally { await restarted.close(); }
    } finally { await page.close(); }

    // 2. Owner's main case: terminal split on the left, page tab on the right (~640-720 px), plus 480 px and 360 px.
    const termId = records.ids.cues.terminal;
    const allTerms = [
      termId,
      ...records.terminals.filter((t) => t.project_id === project && t.state === 'running' && t.id !== termId).map((t) => t.id),
    ];
    const splitTree = (ratio, pageAddr) => ({
      tree: {
        id: 'split-main', axis: 'x', ratio,
        first: { id: 'pane-term', tabs: allTerms, active: termId },
        second: { id: 'pane-page', tabs: ['project', 'page:' + pageAddr], active: 'page:' + pageAddr },
      },
      selected: 'pane-page', focus: false, background: [], sizes: {},
    });

    // Half-window split beside terminal (~660 px board area in 1320 px window with sidebar hidden/query project).
    for (const [winW, ratio, shotName, label] of [
      [1320, 50, '05-streaks-beside-terminal-660', 'streaks-split-660'],
      [1440, 50, '06-streaks-beside-terminal-720', 'streaks-split-720'],
      [960, 50, '07-streaks-beside-terminal-480', 'streaks-split-480'],
    ]) {
      const p = await openWorkspace(winW, 960, splitTree(ratio, 'data-model/streaks'));
      try {
        const paneW = await p.locator('.pane[data-pane="pane-page"]').evaluate((el) => Math.round(el.getBoundingClientRect().width));
        await inspectTabHead(p, label);
        await inspectStreakDocument(p, paneW, label);
        await shot(p, shotName);
      } finally { await p.close(); }
    }

    // Running HTML page with long title & long address split beside terminal at ~660 px, 720 px, and 480 px.
    for (const [winW, shotName, label] of [
      [1320, '08-running-preview-beside-terminal-660', 'running-660'],
      [960, '09-running-preview-beside-terminal-480', 'running-480'],
    ]) {
      const p = await openWorkspace(winW, 960, splitTree(50, 'main-screen/main-screen-preview'));
      try {
        await p.getByRole('button', { name: 'Run page', exact: true }).click();
        const live = p.frameLocator('iframe[title="Closed page view"]').frameLocator('iframe');
        await live.getByText('No habits yet (live)').waitFor();
        const headInfo = await inspectTabHead(p, label);
        assert.deepEqual(headInfo.actionLabels, ['Return to still', 'Send to agent']);
        const liveBox = await p.locator('.page-live-surface').boundingBox();
        const paneBox = await p.locator('.pane[data-pane="pane-page"]').boundingBox();
        assert.ok(liveBox.width >= paneBox.width - 2 && liveBox.height > 700, `${label}: running page fills pane under head`);
        await shot(p, shotName);
        // Full address remains copyable even when shortened in the middle.
        await p.locator('.kit-crumb-copy').click();
        await p.locator('.kit-crumb-copy[data-copied]').waitFor();
        assert.equal(await p.evaluate(() => __fake.clipboard ?? window.__copied.at(-1)), 'main-screen/main-screen-preview');
      } finally { await p.close(); }
    }

    // Single-pane checks at exact widths 360, 480, 720 (plus stacked table close-up at 360).
    const singleTree = {
      tree: { id: 'pane-only', tabs: ['project', 'page:data-model/streaks', ...allTerms], active: 'page:data-model/streaks' },
      selected: 'pane-only', focus: false, background: [], sizes: {},
    };
    for (const w of [360, 480, 720]) {
      const p = await openWorkspace(w, 960, singleTree);
      try {
        await inspectTabHead(p, `streaks-pane-${w}`);
        await inspectStreakDocument(p, w, `streaks-pane-${w}`);
        await shot(p, `10-streaks-pane-${w}`);
        if (w === 360) {
          await p.locator('.page-tab-view .person-still iframe').first().evaluate((f) => {
            f.contentDocument.querySelectorAll('.ft-md-table')[0].scrollIntoView({ block: 'start' });
          });
          await shot(p, '11-streaks-stacked-table-360');
        }
        if (w === 720) {
          await p.locator('.page-tab-view .person-still iframe').first().evaluate((f) => {
            f.contentDocument.querySelectorAll('.ft-md-table')[1].scrollIntoView({ block: 'start' });
          });
          await shot(p, '12-streaks-7col-table-720');
        }
      } finally { await p.close(); }
    }

    // 3. Page tab drag-and-drop works on all four edges and center join over another pane (with still .drop preview).
    for (const [zone, fx, fy, expectAxis, expectFirst] of [
      ['left', 0.12, 0.5, 'x', true],
      ['right', 0.88, 0.5, 'x', false],
      ['top', 0.5, 0.12, 'y', true],
      ['bottom', 0.5, 0.88, 'y', false],
      ['center', 0.5, 0.5, null, null],
    ]) {
      const p = await openWorkspace(1280, 820, splitTree(50, 'data-model/streaks'));
      try {
        const dragTab = p.locator('.tab[data-id="page:data-model/streaks"]');
        const targetPane = p.locator('.pane[data-pane="pane-term"]');
        const tabBox = await dragTab.boundingBox();
        const paneBox = await targetPane.boundingBox();
        const barH = await targetPane.locator('.tabs').evaluate((el) => el.getBoundingClientRect().height);
        const contentTop = paneBox.y + barH;
        const contentH = paneBox.height - barH;
        const dx = paneBox.x + paneBox.width * fx;
        const dy = contentTop + contentH * fy;
        await p.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
        await p.mouse.down();
        await p.mouse.move(dx, dy, { steps: 6 });
        const preview = await p.locator('.drop').evaluate((el) => ({
          hidden: el.hidden,
          zone: el.dataset.zone,
          ghost: document.querySelector('.drag-ghost')?.textContent ?? '',
        }));
        assert.equal(preview.hidden, false, `page tab drag preview visible for ${zone}`);
        assert.equal(preview.zone, zone, `page tab drag preview reports zone ${zone}`);
        assert.equal(preview.ghost, 'Streak counting rules', `drag ghost shows page title`);
        await p.mouse.up();
        const tree = await p.evaluate((pid) => __ws.layout(pid).tree, project);
        if (zone === 'center') {
          assert.ok(tree.first.tabs.includes('page:data-model/streaks'), 'center drop joins page tab into target pane');
        } else {
          const sub = tree.first;
          assert.equal(sub.axis, expectAxis, `${zone} drop splits on axis ${expectAxis}`);
          const landed = expectFirst ? sub.first : sub.second;
          assert.deepEqual(landed.tabs, ['page:data-model/streaks'], `${zone} drop places page tab on expected side`);
        }
      } finally { await p.close(); }
    }
  } finally {
    fs.writeFileSync(fixtureIndex, savedIndex);
  }
}
module.exports={leafFixture};
if(require.main===module) check().catch(e=>{console.error(e);process.exitCode=1;});
