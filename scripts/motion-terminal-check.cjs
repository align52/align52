// NODE_PATH=<folder with playwright>/node_modules node scripts/motion-terminal-check.cjs --chromium | --webkit
// Build ui/dist first. The page clock drives timers and xterm. CSS and Web
// Animations have a separate timeline, which we seek explicitly.
const assert = require('node:assert/strict');
const path = require('node:path');
const engines = require('./check-engines.cjs');
const { open, serve, scene, workspaceReady } = require('./motion-pages.cjs');
const { projects } = require('./projects-fixtures.cjs');
const { workspace } = require('./statistics-flow.cjs');
const { addChoices } = require('./session-choices-check.cjs');
const now = Date.parse('2026-12-19T13:00Z');
const pass = id => console.log('PASS ' + id);
const near = (a,b,what) => assert.ok(Math.abs(a-b) <= .5, what+' '+JSON.stringify({actual:a,expected:b}));
function fixed(a,b,what) {
  assert.ok(a && b, what+' missing '+JSON.stringify({a,b}));
  for (const k of ['x','y','width','height']) near(a[k],b[k],what+' '+k);
}
const box = (p,selector) => p.evaluate(s => document.querySelector(s)?.getBoundingClientRect().toJSON(),selector);
const click = (p,selector,index=0) => p.evaluate(([s,i]) => document.querySelectorAll(s)[i].click(),[selector,index]);
const effect = async (p,still) => {
  await p.evaluate(value => __ws.call('put',{c:'prefs',id:'motion_ambient',patch:value}),still?'still':'breathing');
  assert.equal(await p.evaluate(()=>document.documentElement.dataset.effects),still?'still':'full');
};
const tracks = (p,selector) => p.evaluate(s => document.querySelector(s)?.getAnimations({subtree:true})
  .filter(a=>!['finished','idle'].includes(a.playState)).map(a=>[a.animationName || a.transitionProperty || 'WAAPI',a.effect.getTiming().duration]) ?? [], selector);
async function seek(p,t) {
  await p.evaluate(time => {
    for (const a of document.getAnimations()) {
      if (['finished','idle'].includes(a.playState)) continue;
      const end=a.effect.getComputedTiming().endTime;
      if (!Number.isFinite(end)) continue;
      if (time>=end) a.finish();
      else { a.pause(); a.currentTime=time; }
    }
  },t);
}
async function frames(p, times, measure) {
  let prev=0;
  await seek(p,0);
  for (const t of times) {
    if (t>prev && !p.fixedDate) await p.clock.runFor(t-prev);
    await seek(p,t);
    await measure(t);
    prev=t;
  }
}
async function settle(p) {
  await seek(p,5000);
  if (!p.fixedDate) await p.clock.runFor(450);
  await seek(p,5000);
}
async function withPage(browser,url,kind,run,width=1440) {
  const context=await browser.newContext({viewport:{width,height:width===1440?1050:900},deviceScaleFactor:2,reducedMotion:'no-preference'});
  try {
    let p;
    if (kind==='account') {
      p=await workspace(browser,{url,context,delay:async()=>{}});
      await p.mouse.move(1400,240);
    } else {
      const empty=kind==='arrival';
      const records=empty?{...projects('first-agents'),holdWelcome:true,prefs:[{id:'setup_hidden',value:false,rev:9}]}:scene('beside',{now});
      if (!empty) {
        const {id,tree}=records.layouts[0], {first,second}=tree.tree;
        const tabs=kind==='two'?first.tabs.slice(0,2):[...first.tabs,...second.tabs];
        tree.tree={...first,tabs};
        if(kind==='crowded') {
          const shell=records.terminals.find(t=>t.id===records.ids.zsh.terminal);
          records.runs={[shell.id]:{state:'running',what:['npm run watch'],session:null}};
          records.sessions.find(s=>s.id===records.ids.timer.session).activity=['Prompt waiting'];
          for(let i=0;i<6;i++) {
            const id=shell.id.slice(0,-12)+'fe000000000'+i;
            records.terminals.push({...shell,id,title:'shell '+i});
            tabs.splice(1,0,id);
          }
          if(width===360) {
            const [other]=tabs.splice(tabs.indexOf(records.ids.devsrv.terminal),1);
            tree.tree={axis:'x',ratio:55,id:'pair',first:tree.tree,second:{id:'pb',tabs:[other],active:other}};
          }
        }
        if(kind==='two') {
          records.terminals=records.terminals.filter(x=>x.project_id!==id || tabs.includes(x.id));
          records.sessions=records.sessions.filter(x=>x.project_id!==id || tabs.includes(x.terminal_id));
        }
        if(kind==='settings') {
          records.agents=require('../ui/src/pages/person/give.ts').SUPPORTED_AGENTS
            .map(({id,name})=>({...records.agents[0],id,name,program:id}));
          addChoices(records,now);
        }
      }
      p=await open(browser,{label:'workspace',url,records,inContext:context,clock:true,
        init:empty?undefined:'localStorage.setItem("align52.lastProject",'+JSON.stringify(records.ids.projects.cuegrid)+')'});
      await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
      if (!empty) {
        await workspaceReady(p);
        await p.waitForFunction(()=>__ws.text()?.includes('font-size'));
      }
    }
    await p.evaluate(()=>document.fonts.ready);
    // The limit fixture owns a fixed Date. Only its CSS tracks need seeking.
    p.fixedDate=kind==='account';
    if (!p.fixedDate) await p.clock.pauseAt(new Date(await p.evaluate(()=>Date.now()+1500)));
    await settle(p);
    await run(p);
    assert.deepEqual(p.errors,[],kind+' page errors '+JSON.stringify(p.errors));
  } finally { await context.close(); }
}

function terminal() {
  const id=__ws.current()?.id, engine=__ws.engines.get(id);
  const el=engine.element, rect=e=>e.getBoundingClientRect().toJSON();
  const want=engine.fit.proposeDimensions();
  return {id, surface:rect(el.parentElement), screen:rect(el.querySelector('.xterm-screen')),
    actual:[engine.term.cols,engine.term.rows], want:[want.cols,want.rows],
    focused:document.activeElement===engine.term.textarea,
    requests:__fake.sizes.filter(r=>r.id===id && r.call==='terminal.resize').map(r=>[r.cols,r.rows]),
    typed:__fake.terminalInput.filter(r=>r.term===id).map(r=>r.text).join(''),
    peek:__ws.ui.peek, slide:__ws.ui.slide, side:document.querySelector('.side')?.getBoundingClientRect().right ?? 0};
}
async function prepareTerminal(p) {
  await settle(p);
  await p.evaluate(()=>{
    // This fake host records requests without sending PTY size marks. Establish
    // the acknowledged starting grid once. No test applies a resize in motion.
    const e=__ws.engines.get(__ws.current().id);
    const {cols,rows}=e.fit.proposeDimensions();
    e.term.resize(cols,rows);
    e.term.focus();
  });
  await p.clock.runFor(32);
  await p.evaluate(()=>{
    __fake.terminalInput.length=0;
    __fake.sizes.length=0;
  });
  return p.evaluate(terminal);
}
const toggle='.side-top [aria-label$="sidebar"],.lead [aria-label$="sidebar"]';
async function sidebar(p,opening,narrow=false) {
  const before=await prepareTerminal(p);
  const key=await box(p,toggle);
  await p.mouse.click(key.x+key.width/2,key.y+key.height/2);
  const start=await p.evaluate(terminal);
  assert.equal(start.focused,true,JSON.stringify(start));
  if (!narrow) {
    assert.equal(start.slide,opening?'in':'out');
    assert.ok((await tracks(p,'.side')).some(([name,d])=>name==='WAAPI' && d===160));
    near(start.surface.x,start.side,'reserved sidebar column');
  } else assert.equal(start.peek,true);
  let count=0;
  await frames(p,[0,16,40,80,110,150,159,160,180,200,260,450,1200],async t=>{
    if ([40,110,180,260].includes(t)) {
      // Exercise both physical keys and the direct input used in the review.
      if(t===40 || t===180) await p.keyboard.press('x');
      else await p.evaluate(()=>__ws.engines.get(__ws.current().id).term.input('x',true));
      count++;
    }
    const s=await p.evaluate(terminal);
    assert.deepEqual(s.actual,t>450&&!narrow?s.want:before.actual,'grid at '+t+' '+JSON.stringify(s));
    if (t<160 || narrow) {
      fixed(s.surface,start.surface,'surface at '+t);
      fixed(s.screen,start.screen,'screen at '+t);
    }
    assert.equal(s.typed,'x'.repeat(count),'input at '+t+' '+JSON.stringify(s));
    if (t<=260 || narrow) assert.deepEqual(s.requests,[],'premature fit '+t+' '+JSON.stringify(s));
    if (t===150 && !narrow) assert.equal(s.slide,opening?'in':'out');
    if (t>=40 && narrow) {
      assert.ok(!s.peek && s.focused && s.side===0,'overlay at '+t+' '+JSON.stringify(s));
      fixed(s.surface,before.surface,'uncovered terminal at '+t);
    }
    if(t>=450) {
      assert.equal(s.slide,'');
      near(s.surface.x,opening&&!narrow?224:0,'resting origin');
      if(!narrow) {
        assert.deepEqual(s.requests,[s.want],JSON.stringify(s));
        assert.equal(s.want[1],before.actual[1]);
        assert.equal(s.want[0]<before.actual[0],opening);
        // Model the missing PTY mark only after checking the one final request
        // and the size the fake core actually accepted. Read it back at rest.
        if (t===450) {
          const accepted=await p.evaluate(()=>{
            const id=__ws.current().id, {cols,rows}=__ws.records.terminals.get(id);
            __ws.engines.get(id).term.resize(cols,rows);
            return [cols,rows];
          });
          assert.deepEqual(accepted,s.want,'accepted final grid');
        }
      }
    }
  });
  pass(narrow?'m37':opening?'m17':'m36');
}
async function wide(p) {
  await sidebar(p,false);
  await sidebar(p,true);
  await click(p,toggle);
  await seek(p,45);
  const opacity=()=>p.evaluate(()=>+getComputedStyle(document.querySelector('.side')).opacity);
  const mid=await opacity();
  assert.ok(mid>0 && mid<1,'half hide '+mid);
  await click(p,toggle);
  await seek(p,0);
  assert.ok(Math.abs((await opacity())-mid)<.01,'reversal from '+mid);
  await effect(p,true);
  assert.equal((await p.evaluate(terminal)).slide,'');
  assert.equal(await opacity(),1);
  await click(p,toggle);
  assert.equal(await box(p,'.side'),undefined);
  await click(p,toggle);
  assert.equal((await p.evaluate(terminal)).slide,'');
}

async function find(p, layoutOnly=false) {
  const width=p.viewportSize().width;
  await p.evaluate(()=>__ws.open({kind:'find',id:__ws.current().id}));
  const read=()=>p.evaluate(()=>{
    const one=s=>document.querySelector(s), rect=e=>e?.getBoundingClientRect().toJSON();
    const rows=[...document.querySelectorAll('.find-row')], mark=one('.find-lit');
    const panel=one('.terminal-find'), input=one('#find-text'), status=one('.find-head [role=status]');
    const controls=[input,...(status.textContent?[status]:[]),...panel.querySelectorAll('button')]
      .map(el=>({name:el.getAttribute('aria-label')||el.textContent,box:rect(el),scroll:el.scrollWidth,client:el.clientWidth}));
    return {head:rect(one('.find-head')),field:rect(input),panel:rect(panel),pane:rect(panel.closest('.pane')),
      query:input.value,hint:input.placeholder,status:status.textContent,controls,
      rows:rows.map(e=>[+getComputedStyle(e).opacity,e.textContent]),mark:rect(mark),selected:rect(one('.find-row[aria-selected=true]')),
      light:mark && +getComputedStyle(mark).opacity, remaining:!!one('.find-list,.find-edge,.find-key,.find-lit')};
  });
  const start=await read();
  near(start.panel.width,Math.min(392,width-22),'Find first paint at '+width);
  if(width<=360) near(start.pane.width,width,'narrow pane');
  assert.equal(start.query,'');
  assert.equal(start.hint,'Text');
  const same=(s,t)=>{
    const at=width+'px '+t+' '+JSON.stringify(s.query);
    fixed(s.head,start.head,'head '+at);
    fixed(s.field,start.field,'input '+at);
    const inside=(a,b)=>a.left>=b.left-.5 && a.right<=b.right+.5 && a.top>=b.top-.5 && a.bottom<=b.bottom+.5;
    assert.ok(inside(s.panel,s.pane) && inside(s.head,s.panel),'Find outside pane '+at+' '+JSON.stringify([s.head,s.panel,s.pane]));
    for (const c of s.controls) assert.ok(c.client>0 && c.scroll<=c.client+1 && inside(c.box,s.head),
      'Find control '+at+' '+JSON.stringify({control:c,head:s.head}));
  };
  same(start,'empty');
  await p.keyboard.press('t');
  await frames(p,[0,16,100,200,300,450,1200],async t=>{
    const s=await read();
    same(s,t);
    assert.equal(s.query,'t');
    assert.match(s.status,/^\d+ of \d+$/);
    if(layoutOnly) return;
    assert.ok(s.rows.length>=9 && s.rows.every(([opacity])=>opacity===1),'matches '+t+' '+JSON.stringify(s));
    assert.match(s.rows[8][1],/42.*font-size/);
    assert.equal(s.light,1);
    fixed(s.mark,s.selected,'selected row at '+t);
    assert.ok(!(await tracks(p,'.terminal-find')).some(([name])=>name==='find-unfold'));
  });
  if(layoutOnly) {
    // Exercise Aa and the ten-character miss from terminal-controls on the same grid.
    for (const query of ['T','jitter_max']) {
      await p.locator('#find-text').fill(query);
      await frames(p,[0,150,300],async t=>{
        const s=await read();
        same(s,t);
        assert.equal(s.query,query);
        assert.equal(s.controls.some(c=>c.name==='Match case'),query==='T');
        if(query==='T') assert.match(s.status,/^\d+ of \d+$/);
        else assert.equal(s.status,'No matches');
      });
    }
    return;
  }
  for (const id of ['m07','m33','m34']) pass(id);
  await p.keyboard.press('Backspace');
  await frames(p,[0,16,100,300,450],async t=>{
    const s=await read();
    same(s,t);
    fixed(s.panel,start.panel,'cleared '+t);
    assert.ok(!s.remaining,JSON.stringify(s));
  });
  pass('m35');
  await p.keyboard.press('t');
  await settle(p);
  for(const mode of ['full','interrupt','still']) {
    if(mode==='full') await click(p,'.find-row',8); // the t of font-size in the recorded result
    else await p.keyboard.press('Enter');
    // xterm paints decorations in its renderer frame.
    await p.clock.runFor(32);
    await frames(p,[0,80,160,450],async t=>{
      if(mode==='interrupt' && t===80) await effect(p,true);
      const s=await p.evaluate(()=>{
        const hit=document.querySelector('.find-row b[aria-current]'), ring=document.querySelector('.xterm-decoration.find-ring.lit');
        const light=el=>el?.querySelector('.find-beat');
        const {term,element}=__ws.engines.get(__ws.current().id);
        const width=element.querySelector('.xterm-screen').getBoundingClientRect().width/term.cols;
        const col=Math.round((parseFloat(ring?.style.left)||0)/width);
        const row=term.buffer.active.viewportY+Math.round(parseFloat(ring?.style.top)/parseFloat(ring?.style.height));
        const line=ring && term.buffer.active.getLine(row);
        return {word:hit?.firstChild?.textContent,lit:!!ring,glyph:line?.getCell(col)?.getChars(),
          result:hit?.closest('.find-row').textContent,line:line?.translateToString(true),col,row,
          pair:[hit,ring].map(e=>light(e)?+getComputedStyle(light(e)).opacity:null)};
      });
      assert.ok(s.lit && s.word?.toLowerCase()==='t' && s.word===s.glyph,JSON.stringify(s));
      if(mode==='full') assert.ok([s.result,s.line].every(x=>/42.*font-size/.test(x)),JSON.stringify(s));
      if(t<160 && mode!=='still' && (mode==='full'||!t)) {
        const [a,b]=s.pair;
        assert.ok(a>0 && Math.abs(a-b)<.01 && (t===0?a===1:a<1),'paired glyphs '+t+' '+JSON.stringify(s));
      } else assert.deepEqual(s.pair,[null,null],mode+' '+t);
      same(await read(),t);
    });
  }
  pass('idea-4');
}

async function projectsAndTabs(p) {
  function positions() {
    const rect=e=>e.getBoundingClientRect().toJSON();
    const [first,second]=document.querySelectorAll('.ws');
    const icon=first.querySelector('.fold svg'), transform=getComputedStyle(icon).transform;
    const m=transform==='none'?new DOMMatrixReadOnly():new DOMMatrixReadOnly(transform);
    return {tabs:[...document.querySelectorAll('.tabw')].map(rect),y:rect(second).y,
      angle:Math.atan2(m.b,m.a)*180/Math.PI, height:rect(first.querySelector('.session-fold')).height,
      rows:first.querySelectorAll('.srow').length};
  }
  const state=()=>p.evaluate(positions);
  const a=await state();
  await click(p,'.ws .fold');
  await frames(p,[0,16,70,100,160,450],async t=>{
    const v=await state();
    near(v.y,a.y-a.height+v.height,'following project '+t);
    near(v.height,a.height*v.angle/90,'shared clip and arrow '+t);
    if(!t) near(v.y,a.y,'first frame');
    if(t===70) assert.ok(v.height>0 && v.height<a.height,JSON.stringify(v));
    if(t>=160) near(v.height,0,'folded');
  });
  await click(p,'.ws .fold');
  await seek(p,45);
  const part=await state();
  await click(p,'.ws .fold');
  await seek(p,0);
  near((await state()).height,part.height,'reversing fold');
  await effect(p,true);
  near((await state()).height,0,'Still interrupt');
  await click(p,'.ws .fold');
  near((await state()).y,a.y,'Still open');
  await effect(p,false);
  pass('m14');

  await click(p,'.tab',1);
  await frames(p,[0,16,100,450],async t=>{
    const v=await state();
    a.tabs.forEach((rect,i)=>fixed(v.tabs[i],rect,'switch '+t+' tab '+i));
  });
  await click(p,'.tab',0);
  await settle(p);
  assert.equal(a.tabs.length,4);
  // While tabs fit, New terminal (+) stands directly after the last tab, never stranded at the far right edge.
  const fitState=await p.evaluate(()=>{
    const pane=document.querySelector('.pane'), strip=pane.querySelector('.tab-strip');
    const last=strip.querySelector('.tabw:last-of-type'), add=pane.querySelector('.tab-add');
    return {pane:pane.getBoundingClientRect().toJSON(),strip:strip.getBoundingClientRect().toJSON(),
      last:last.getBoundingClientRect().toJSON(),add:add.getBoundingClientRect().toJSON(),
      overflows:strip.scrollWidth>strip.clientWidth+1};
  });
  assert.equal(fitState.overflows,false,JSON.stringify(fitState));
  near(fitState.add.left,fitState.last.right,'add key directly after last tab when fitting');
  assert.ok(fitState.add.right<fitState.pane.right-40,'add key is not pushed to far right when tabs fit');
  pass('m30');
  await click(p,'.tab-add');
  const heights=[];
  await frames(p,[0,16,50,100,160,450],async t=>{
    const v=await state();
    a.tabs.forEach((rect,i)=>fixed(v.tabs[i],rect,'add '+t+' tab '+i));
    assert.equal(v.tabs.length,5,JSON.stringify(v));
    heights.push(v.y-a.y);
    if (t===0) near(v.y,a.y,'insertion origin');
    if (t>=160) { near(v.y,a.y+28,'added row'); assert.equal(v.rows,a.rows+1); }
  });
  assert.ok(heights[1]>0 && heights[1]<28 && heights[3]>heights[1],JSON.stringify(heights));
  // With room to spare, close the new shell while its neighbour is in front.
  await click(p,'.tab',3);
  const cross=await box(p,'.tabw:last-child > .x');
  await p.mouse.click(cross.x+cross.width/2,cross.y+cross.height/2);
  await frames(p,[0,16,160],async t=>{
    const v=await state();
    assert.equal(v.tabs.length,4,'neighbour closed '+t+' '+JSON.stringify(v));
    a.tabs.forEach((rect,i)=>fixed(v.tabs[i],rect,'after close '+t+' tab '+i));
  });
  pass('m31');
}

// A crowded strip has to reveal the selected tab without moving the add key.
// Click controls at their measured centres so automation cannot scroll them into view.
async function crowdedTabs(p) {
  const width=p.viewportSize().width, pane='.pane[data-pane="pa"]';
  const read=()=>p.evaluate(selector=>{
    const pane=document.querySelector(selector), strip=pane.querySelector('[role=tablist]');
    const active=strip.querySelector('.tabw.on'), row=active.querySelector('.ending-tab');
    const rect=el=>el.getBoundingClientRect().toJSON();
    const key=el=>{
      const box=rect(el), hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
      return {box,name:el.getAttribute('aria-label')||el.textContent,
        hit:el.contains(hit) && !el.disabled ? true : hit?.outerHTML.slice(0,120)};
    };
    const tab=active.querySelector('.tab'), asks=tab.querySelector('.tab-state'), label=tab.querySelector('.lbl');
    return {pane:rect(pane),strip:rect(strip),left:strip.scrollLeft,total:strip.scrollWidth,
      add:key(pane.querySelector('.tab-add')),active:rect(active),id:tab.dataset.id,
      widths:Object.fromEntries([...strip.querySelectorAll('.tab')].map(t=>[t.dataset.id,rect(t.closest('.tabw')).width])),
      titleFits:label.scrollWidth<=label.clientWidth,asks:asks && !row && key(asks),
      close:!row && key(active.querySelector('.x')),
      split:[...document.querySelectorAll('.bar :is([aria-label="Split right"],[aria-label="Split down"])')].map(key),
      dock:row && [...row.querySelectorAll('button,[role=timer]')].map(key),
      surface:rect(pane.querySelector('.surface'))};
  },pane);
  const initial=await read(), ids=Object.keys(initial.widths), last=ids.at(-1);
  const shell=await p.evaluate(()=>__fake.records.ids.zsh.terminal);
  const inside=(a,b)=>a.left>=b.left-.5 && a.right<=b.right+.5 && a.top>=b.top-.5 && a.bottom<=b.bottom+.5;
  const check=async (stage,id)=>{
    const s=await read(), at=width+' '+stage, msg=()=>at+' '+JSON.stringify(s);
    assert.ok(s.total>s.strip.width && inside(s.strip,s.pane) && inside(s.active,s.strip),msg());
    assert.ok(s.strip.right<=s.add.box.left+.5 && inside(s.add.box,s.pane) && s.add.hit===true,msg());
    near(s.add.box.right,s.pane.right,at+' New terminal docked at right end when overflowing');
    fixed(s.add.box,initial.add.box,at+' New terminal');
    fixed(s.surface,initial.surface,at+' surface');
    if(id) assert.equal(s.id,id,msg());
    for (const [tab,w] of Object.entries(initial.widths)) near(s.widths[tab],w,at+' tab '+tab);
    assert.ok(s.split.length===2 && s.split.every(k=>k.hit===true && k.box.left>=0 && k.box.right<=width+.5),msg());
    for (const k of s.dock || [s.close]) assert.ok(inside(k.box,s.active) && k.hit===true,msg());
    return s;
  };
  const press=async ({box:b})=>p.mouse.click(b.x+b.width/2,b.y+b.height/2);
  const first=await check('first',ids[0]);
  assert.ok(first.asks?.name==='Asks' && first.asks.hit===true && inside(first.asks.box,first.active),JSON.stringify(first));
  await p.locator(pane+' .tabw.on .tab').focus();
  await p.keyboard.press('ArrowLeft');
  await frames(p,[0,16,160],async t=>{
    const s=await check('last '+t,last);
    assert.ok(s.left>first.left && (width===360 || s.titleFits),JSON.stringify(s));
  });
  await press(initial.add);
  await frames(p,[0,16,160],async t=>{
    const s=await check('added '+t);
    assert.ok(!ids.includes(s.id) && Object.keys(s.widths).length===ids.length+1,JSON.stringify(s));
  });
  await press((await read()).close);
  await frames(p,[0,16,160],async t=>{
    const s=await check('closed '+t,last);
    assert.equal(Object.keys(s.widths).length,ids.length);
  });
  await click(p,pane+' .tab[data-id="'+shell+'"]');
  const short=await check('short shell',shell);
  near(short.active.width,120,'short tab leaves room for Undo');
  await press(short.close);
  await frames(p,[0,80,160,1100],async t=>{
    const s=await check('countdown '+t,shell);
    fixed(s.active,short.active,'docked tab '+t);
    assert.deepEqual(s.dock.map(k=>k.name),['Close now','Undo',t===1100?'in 9 s':'in 10 s']);
  });
  await press((await read()).dock[1]);
  await frames(p,[0,80,160],async t=>{
    const s=await check('Undo '+t,shell);
    fixed(s.active,short.active,'restored tab '+t);
    assert.equal(s.dock,null);
  });
  await click(p,pane+' .tab');
  await check('back to first',ids[0]);
  // Transition from fitting (one tab) across the overflow boundary without jumping existing tabs.
  if (width===720) {
    await p.evaluate(()=>{
      const project=__ws.ui.view, paneId='pa';
      const firstId=document.querySelector('.pane[data-pane="pa"] .tab').dataset.id;
      __ws.setLayout(project,cur=>({
        ...cur,
        tree:{id:paneId,tabs:[firstId],active:firstId},
        selected:paneId,
      }),true);
    });
    await settle(p);
    const measureAdd=()=>p.evaluate(()=>{
      const pane=document.querySelector('.pane[data-pane="pa"]'), strip=pane.querySelector('.tab-strip');
      const tabs=[...strip.querySelectorAll('.tabw')].map(el=>el.getBoundingClientRect().toJSON());
      const add=pane.querySelector('.tab-add').getBoundingClientRect().toJSON();
      return {pane:pane.getBoundingClientRect().toJSON(),strip:strip.getBoundingClientRect().toJSON(),
        tabs,add,overflows:strip.scrollWidth>strip.clientWidth+1,scrollLeft:strip.scrollLeft};
    });
    const one=await measureAdd();
    assert.equal(one.tabs.length,1,JSON.stringify(one));
    assert.equal(one.overflows,false,JSON.stringify(one));
    near(one.add.left,one.tabs[0].right,'one tab: add key right after last tab');
    assert.ok(one.add.right<one.pane.right-100,'one tab: add key stays left beside tab, not at far right');
    let prev=one;
    for (let step=0;step<8;step++) {
      await press({box:prev.add});
      await settle(p);
      const cur=await measureAdd();
      if (!cur.overflows) {
        prev.tabs.forEach((r,i)=>fixed(cur.tabs[i],r,'fitting add '+step+' tab '+i));
        near(cur.add.left,cur.tabs.at(-1).right,'fitting add '+step+' add follows last tab');
      } else {
        if (!prev.overflows) {
          // Crossing into overflow must not jump tabs' widths or scroll the earlier tabs unexpectedly.
          prev.tabs.forEach((r,i)=>near(cur.tabs[i].width,r.width,'overflow crossing tab width '+i));
        }
        near(cur.add.right,cur.pane.right,'overflow add '+step+' docked at right edge');
        assert.ok(cur.strip.right<=cur.add.left+.5,'overflow strip clips beside add key');
        assert.ok(cur.tabs.at(-1).right<=cur.strip.right+.5,'new last tab scrolled into view');
        break;
      }
      prev=cur;
    }
    assert.equal((await measureAdd()).overflows,true,'reached overflowing state cleanly');
  }
  pass('tab-strip-'+width);
}

async function countdown(p) {
  const id=await p.evaluate(()=>__ws.current().id);
  await click(p,'.tab',1);
  const before=await prepareTerminal(p);
  const bounds=()=>p.evaluate(()=>[...document.querySelectorAll('.tabw')].map(e=>e.getBoundingClientRect().toJSON()));
  const initial=await bounds();
  assert.equal(initial.length,2);
  const check=async t=>{
    const s=await p.evaluate(terminal);
    fixed(s.surface,before.surface,'zsh '+t);
    fixed(s.screen,before.screen,'screen '+t);
    assert.deepEqual(s.actual,before.actual);
    assert.deepEqual(s.requests,[]);
    const current=await bounds();
    initial.forEach((r,i)=>fixed(current[i],r,'countdown tab '+i+' '+t));
  };
  for (const mode of ['full','interrupt','still']) {
    await click(p,'.srow[data-id="'+id+'"] > .x');
    const owner='.tabw > .ending-tab[data-ending="'+id+'"]';
    await frames(p,[0,16,100,450,1100],async t=>{
      await check(t);
      const time=await p.evaluate(s=>document.querySelector(s+' [role=timer]')?.textContent,owner);
      assert.equal(time,t===1100?'9':'10','owner '+owner+' at '+t);
    });
    if(mode==='full') pass('m03');
    await click(p,owner+' .undo-tab');
    await frames(p,[0,80,160,450],async t=>{
      if(mode==='interrupt' && t===80) await effect(p,true);
      await check(t);
      const s=await p.evaluate(()=>{
        const el=document.querySelector('.undo-ink'), title=document.querySelector('.tab .lbl');
        return {undo:!!document.querySelector('[data-ending]'),time:el?.textContent,
          ink:el?+getComputedStyle(el).opacity:0,title:+getComputedStyle(title).opacity,
          selected:document.querySelector('.tabw.on .lbl').textContent};
      });
      assert.ok(!s.undo && s.selected==='zsh',JSON.stringify(s));
      if(mode!=='still' && t===0) assert.ok(s.ink===1 && s.time==='Undo 9',JSON.stringify(s));
      else if(mode==='full' && t===80) assert.ok(s.ink>0 && s.ink<1 && s.title>0 && s.title<1,JSON.stringify(s));
      else assert.ok(s.ink===0 && s.title===1,JSON.stringify(s));
    });
  }
  pass('idea-1');
}

async function split(p,mode) {
  if(mode==='still') await effect(p,true);
  const {id,title}=await p.evaluate(()=>{
    const tab=document.querySelectorAll('.tab')[1];
    const rect=tab.getBoundingClientRect(), surface=document.querySelector('.surface').getBoundingClientRect();
    const x=surface.right-12,y=surface.top+surface.height/2;
    const send=(type,a,b)=>tab.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,pointerId:999,isPrimary:true,clientX:a,clientY:b}));
    send('pointerdown',rect.x+rect.width/2,rect.y+12);
    send('pointermove',x,y);
    if(document.querySelector('.drop')?.dataset.zone!=='right') throw Error('missing right drop feedback');
    const name=tab.querySelector('.lbl').textContent;
    send('pointerup',x,y);
    return {id:tab.dataset.id,title:name};
  });
  let first,grid;
  await frames(p,[0,80,160,450],async t=>{
    if(mode==='interrupt' && t===80) await effect(p,true);
    const v=await p.evaluate(id=>{
      const tab=document.querySelector('.tab[data-id="'+id+'"]'), target=tab.closest('.tabw');
      const echo=target.querySelector('.split-echo');
      const label=tab.querySelector('.lbl'), copy=label.cloneNode(true);
      copy.querySelector('.split-echo')?.remove();
      return {title:copy.textContent,echo:echo?.textContent,
        ink:echo?.getBoundingClientRect().toJSON(),label:label.getBoundingClientRect().toJSON(),alpha:echo && +getComputedStyle(echo).opacity,
        selected:__ws.current().id,focused:document.activeElement===__ws.engines.get(id).term.textarea,
        drop:!!document.querySelector('.drop,.drag-ghost'),
        rects:[...document.querySelectorAll('.pane,.tabs,.tabw,.surface')].map(e=>e.getBoundingClientRect().toJSON()),
        panes:document.querySelectorAll('.pane').length};
    },id);
    assert.ok(v.panes===2 && !v.drop && v.selected===id && v.title===title,JSON.stringify(v));
    const dest=await p.evaluate(terminal);
    grid??=dest;
    assert.deepEqual(dest.actual,grid.actual,'split grid '+t);
    assert.deepEqual(dest.want,grid.want,'split fit '+t);
    fixed(dest.surface,grid.surface,'split destination '+t);
    first??=v.rects;
    assert.equal(v.rects.length,first.length);
    first.forEach((r,i)=>fixed(v.rects[i],r,'split '+t+' box '+i));
    if(t<160 && mode!=='still' && (mode==='full'||!t)) {
      fixed(v.ink,v.label,'split echo '+t);
      assert.ok(v.echo===title && v.alpha>0 && (t?v.alpha<1:v.alpha===1),JSON.stringify(v));
    }
    else {
      assert.equal(v.echo,undefined,JSON.stringify(v));
      assert.ok(!(await tracks(p,'.tabs')).some(([name])=>name==='terminal-receipt'));
    }
    if(t>=160) assert.ok(v.focused,JSON.stringify(v));
  });
}

async function account(p) {
  const hover=async inside=>p.evaluate(inside=>{
    const key=document.querySelector('.foot-limits .foot-key');
    key.dispatchEvent(new PointerEvent(inside?'pointerenter':'pointerleave',{pointerType:'mouse'}));
  },inside);
  const read=()=>p.evaluate(()=>{
    const e=document.querySelector('.foot-card');
    return e && {alpha:+getComputedStyle(e).opacity,hit:getComputedStyle(e).pointerEvents,rect:e.getBoundingClientRect().toJSON()};
  });
  await hover(true);
  await seek(p,0);
  const enter=await read();
  assert.equal(enter.alpha,0,JSON.stringify(enter));
  await seek(p,160);
  const open=await read();
  assert.equal(open.alpha,1);
  await hover(false);
  await frames(p,[0,16,80,160,450],async t=>{
    const s=await read();
    if(t>=160) return assert.equal(s,null);
    assert.ok(s && s.hit==='none' && (t?s.alpha>0 && s.alpha<1:s.alpha===1),JSON.stringify({t,s}));
    fixed(s.rect,open.rect,'account '+t);
  });
  await hover(true);
  await seek(p,160);
  await hover(false);
  await seek(p,32);
  const exit=await read();
  await hover(true);
  await seek(p,0);
  const reverse=await read();
  assert.ok(Math.abs(reverse.alpha-exit.alpha)<.02,JSON.stringify({exit,reverse}));
  await effect(p,true);
  assert.equal((await read()).alpha,1);
  await hover(false);
  assert.equal(await read(),null);
  pass('m47');
}

async function welcome(p) {
  await p.evaluate(()=>__ws.open({kind:'settings',at:'general'}));
  await settle(p);
  await p.getByRole('button',{name:'Show welcome again'}).evaluate(el=>el.click());
  await settle(p);
  const key='.wc-skip', before=await box(p,key);
  const skip=await p.locator(key).elementHandle();
  for (const step of ['agents','voice']) {
    if(step==='voice') await effect(p,true);
    await click(p,key);
    await frames(p,[0,16,80,160,200,450],async t=>{
      fixed(await box(p,'.welcome[data-step='+step+'] '+key),before,step+' '+t);
      assert.ok(await skip.evaluate(el=>el.isConnected));
      assert.deepEqual(await tracks(p,'.wc-f'),[]);
      if (step==='voice') assert.deepEqual(await tracks(p,'.wc-i'),[]);
    });
  }
  pass('m45');
}

async function arrival(p) {
  const key='.bar .newt', before=await box(p,key);
  assert.ok(await box(p,key+'[disabled] kbd'));
  await p.evaluate(()=>__fake.welcome());
  const wave=()=>p.evaluate(()=>{
    const front=document.querySelector('.wave:last-child canvas');
    return [+getComputedStyle(front).opacity,+getComputedStyle(front.nextElementSibling).opacity];
  });
  const active=()=>tracks(p,'.tide');
  await frames(p,[0,200,440,7900,9875,12000],async t=>{
    fixed(await box(p,key+':enabled'),before,'new session '+t);
    const all=await active();
    if(t<440) assert.deepEqual(all,[['WAAPI',440]],'arrival '+t);
    else {
      assert.deepEqual(all,[],'idle '+t);
      assert.deepEqual(await wave(),[1,0]);
      assert.deepEqual(await tracks(p,'.empty-window'),[]);
    }
  });
  pass('m46');
  const focus=()=>p.evaluate(()=>{window.dispatchEvent(new Event('blur'));window.dispatchEvent(new Event('focus'));});
  await focus();
  await frames(p,[0,120,440,800],async t=>{
    const all=await active();
    if (t<440) assert.ok(all.length===6 && all.every(([,ms])=>ms===440),JSON.stringify(all));
    else assert.deepEqual(all,[]);
    const [a,b]=await wave();
    if (t===120) assert.ok(a<1 && b>0 && Math.abs(a+b-1)<.01,JSON.stringify([a,b]));
    else assert.deepEqual([a,b],[1,0]);
  });
  await p.evaluate(()=>window.dispatchEvent(new Event('focus')));
  assert.deepEqual(await active(),[]);
  await focus();
  await seek(p,80);
  await effect(p,true);
  assert.deepEqual(await active(),[]);
  assert.deepEqual(await wave(),[1,0]);
  await focus();
  assert.deepEqual(await active(),[]);
  await effect(p,false);
  assert.deepEqual(await active(),[]);
  pass('m15');
}

async function folder(p,still) {
  await p.evaluate(()=>__fake.welcome());
  await settle(p);
  if(still) await effect(p,true);
  // Real directory metadata and a native path are distinct capabilities.
  const drag=(type,kind='folder')=>p.evaluate(([type,kind])=>{
    const ev=new Event(type,{bubbles:true,cancelable:true});
    const name='cuegrid';
    const item={kind:'file',type:'',
      webkitGetAsEntry:()=>kind==='protected'?null:{name,isDirectory:kind==='folder'||kind==='picker',fullPath:'/'+name},
      getAsFile:()=>kind==='protected'?null:{name,path:kind==='picker'?undefined:'/Users/someone/projects/'+name}};
    Object.defineProperty(ev,'dataTransfer',{value:{types:['Files'],items:[item]}});
    document.querySelector('.tide-room').dispatchEvent(ev);
  },[type,kind]);
  const read=()=>p.evaluate(()=>{
    const e=document.querySelector('.folder-drop');
    if(!e) return null;
    const css=getComputedStyle(e);
    return {alpha:+css.opacity,source:+getComputedStyle(document.querySelector('.empty-window')).opacity,
      dash:css.backgroundImage, sizes:css.backgroundSize,
      text:e.textContent,hit:css.pointerEvents,bounds:e.getBoundingClientRect().toJSON()};
  });
  for (const kind of ['file','protected']) {
    await drag('dragenter',kind);
    assert.equal(await read(),null);
    await drag('drop',kind);
    assert.ok(await box(p,'.empty-window'));
    assert.deepEqual(await tracks(p,'.tide'),[]);
  }
  if(!still) {
    await drag('dragenter','picker');
    await drag('drop','picker');
    assert.equal(await p.evaluate(()=>__fake.picked.length),1,'native panel when the entry only has a virtual path');
    assert.ok(await box(p,'.empty-window'));
    await settle(p);
    await drag('dragenter');
    await drag('dragenter');
    await drag('dragleave');
    await seek(p,80);
    await effect(p,true);
    assert.equal((await read()).alpha,1);
    assert.deepEqual(await tracks(p,'.tide-room'),[]);
    await drag('dragleave');
    assert.equal(await read(),null);
    await effect(p,false);
  }
  await drag('dragenter');
  let first;
  await frames(p,[0,80,160],async t=>{
    await drag('dragover');
    const v=await read();
    assert.ok(v && v.text==='Drop foldercuegrid' && v.hit==='none',JSON.stringify(v));
    first??=v.bounds;
    fixed(v.bounds,first,'folder '+t);
    assert.ok(v.dash.includes('12px') && v.dash.includes('16px') && v.sizes.split('4px').length===5,JSON.stringify(v));
    assert.ok(Math.abs(v.source+v.alpha-1)<.01,'folder handoff '+t+' '+JSON.stringify(v));
    if(still || t===160) assert.equal(v.alpha,1);
    else if(!t) assert.equal(v.alpha,0);
    else assert.ok(v.alpha>0 && v.alpha<1,JSON.stringify(v));
    if(still) assert.deepEqual(await tracks(p,'.tide-room'),[]);
    else assert.equal((await tracks(p,'.tide')).length,6);
  });
  await drag('drop');
  assert.equal(await read(),null);
  assert.equal(await p.evaluate(()=>document.querySelector('.project-label b')?.textContent),'cuegrid');
  assert.equal(await p.evaluate(()=>__ws.records.projects.get(__ws.ui.view)?.folder),'/Users/someone/projects/cuegrid');
  assert.equal(await box(p,'.tide-room'),undefined);
}

async function run(browser,url) {
  const page=(kind,fn,w)=>withPage(browser,url,kind,fn,w);
  await page('main',wide);
  await page('main',p=>sidebar(p,true,true),760);
  for (const width of [320,360,1180]) await page('main',p=>find(p,true),width);
  await page('main',find);
  await page('main',projectsAndTabs);
  for (const width of [360,720,1440]) await page('crowded',crowdedTabs,width);
  await page('two',countdown);
  for(const mode of ['full','interrupt','still']) await page('main',p=>split(p,mode));
  pass('idea-8');
  await page('account',account);
  await page('settings',welcome);
  await page('arrival',arrival);
  for(const still of [false,true]) await page('arrival',p=>folder(p,still));
  pass('idea-11');
}
async function main() {
  const server=await serve(path.resolve(__dirname,'../ui/dist'));
  try {
    for (const engine of engines()) {
      console.log(engine.name());
      const browser=await engine.launch({headless:true,timeout:30000});
      try { await run(browser,server.url); }
      finally { await browser.close(); }
    }
  } finally { await server.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
