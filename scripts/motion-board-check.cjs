// NODE_PATH=<folder with playwright>/node_modules node scripts/motion-board-check.cjs --chromium  (or --webkit)
// The page-board fixture drives the production UI. Only the host, page clock and animation time are simulated.
const assert = require('node:assert/strict');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const {open,scene} = require('./motion-pages.cjs');
const {leafFixture} = require('./page-board-check.cjs');
const {cellsPath} = require('../ui/src/kit/dither.ts');
const now = Date.parse('2026-12-19T13:00Z');
const first = '[data-board-key="poolside-timer"]', target = '[data-board-key="last-split"]';
const leaf = target+' .pb-open', read = target+' .pb-closed .pb-notes-key', fold = leaf+' .pb-notes-key';
const rest = 3100;
const eq = (a,b,label) => assert.ok(Math.abs(a-b)<=.5, label+' measured '+a+' expected '+b);
const check = (ok,label,data) => assert.ok(ok,label+' '+JSON.stringify(data));
const click = (p,selector) => p.evaluate(s=>document.querySelector(s).click(),selector);
const run = (p,ms) => p.clock.runFor(ms);

async function board(browser,id) {
  const c = await browser.newContext({viewport:{width:1440,height:1050}, deviceScaleFactor:2,
    colorScheme:'dark',reducedMotion:'no-preference',serviceWorkers:'block'});
  try {
    const url = 'https://fixture.invalid', dist = path.resolve(__dirname,'../ui/dist');
    await c.route('**/*',route=>{
      const u = new URL(route.request().url()), file = path.resolve(dist,'.'+u.pathname);
      if (u.origin!==url || !file.startsWith(dist+path.sep)) return route.abort();
      if (u.pathname==='/favicon.ico') return route.fulfill({status:204});
      return route.fulfill({path:file});
    });
    await c.clock.install({time:now});
    const records=scene('beside',{now}), project=records.ids.projects.cuegrid;
    records.pageSurfaceFixture=true;
    const f=leafFixture(records,project,now);
    if (id==='saved') {
      const fixture=f.projectFixture, card=f.pages[0];
      Object.assign(card,{form:'cell',files:[{name:'score.py'}]});
      let output='First result';
      f.projectFixture=Object.assign(async (name,args) => {
        if (name==='pages.cell') {
          if (args.action.kind==='run') output='New result';
          return {run:'fixture',sequence:1,state:'finished',text:output};
        }
        const reply=await fixture(name,args);
        if (name==='pages.content' && args.name===card.name)
          return {...reply,file:'score.py',bytes:[...Buffer.from('print(score)')]};
        return reply;
      },{calls:[...fixture.calls,'pages.cell']});
    }
    if (id==='m12') {
      Object.assign(f.pages[0],{name:'timeline',title:'Retry timeline',runnable:true,run_reason:'The retry timeline plays when run'});
      f.projectFixture.calls.push('device.page_run');
    }
    f.publish(id==='m38' ? [] : id==='idea-3' ? f.five.slice(0,4) : f.five);
    const p=await open(browser,{label:'workspace',url,inContext:c,records:f.copy,
      query:'?project='+project+'&window=w1',projectFixture:f.projectFixture});
    p.setDefaultTimeout(5000);
    await p.locator('.pb-tile').nth(7).waitFor();
    await p.evaluate(()=>document.fonts.ready);
    if (id==='m12') await p.locator('.run-mark[data-asks-run]').waitFor();
    await c.clock.pauseAt(new Date(now+60000));
    await run(p,80);
    assert.equal(await p.evaluate(()=>document.documentElement.dataset.effects),'full');
    await scenarios[id](p,f);
    assert.deepEqual(p.errors.filter(e=>!e.includes('Blocked script execution in')),[]);
    console.log('PASS '+id);
  } finally { await c.close(); }
}

async function grid(p,omit='') {
  return p.evaluate(skip=>Object.fromEntries([...document.querySelectorAll('.pb-tile')].filter(el=>el.dataset.boardKey!==skip).map(el=>{
    const a=el.getBoundingClientRect(), b=el.querySelector('.kit-tile').getBoundingClientRect();
    return [el.dataset.boardKey,[a.x,a.y,a.width,a.height,b.x,b.y,b.width,b.height]];
  })),omit);
}
async function fixed(p,before,label,omit='') {
  const after=await grid(p,omit);
  assert.deepEqual(Object.keys(after).sort(),Object.keys(before).sort(),label);
  for (const [key,box] of Object.entries(before)) box.forEach((v,i)=>eq(after[key][i],v,label+' '+key+' edge '+i));
  const leaves=await p.evaluate(()=>[...document.querySelectorAll('.pb-leaf')].map(e=>{
    const a=e.getBoundingClientRect(), b=e.closest('.pb-tile').querySelector('.kit-tile').getBoundingClientRect();
    return [a.left,b.left,a.right,b.right];
  }));
  for (const [l,x,r,y] of leaves) { eq(l,x,label+' leaf left'); eq(r,y,label+' leaf right'); }
}
async function fit(p) {
  await p.locator('.pb-port').press('f');
  await run(p,64);
}
async function zoom(p,z) {
  await p.evaluate(to=>{
    const port=document.querySelector('.pb-port'), current=Number(port.querySelector('.board-plane').dataset.zoom);
    port.dispatchEvent(new WheelEvent('wheel',{clientX:innerWidth/2,clientY:innerHeight/2,ctrlKey:true,
      deltaY:-Math.log(to/current)/.009,bubbles:true,cancelable:true}));
  },z);
}
async function camera(p) {
  return p.evaluate(()=>{
    const plane=document.querySelector('.board-plane'), m=new DOMMatrixReadOnly(getComputedStyle(plane).transform);
    const grid=getComputedStyle(document.querySelector('.pb-grid')), bar=document.querySelector('.zoom-bar');
    return {z:Number(plane.dataset.zoom),origin:[m.e,m.f],pos:[parseFloat(grid.backgroundPositionX),parseFloat(grid.backgroundPositionY)],
      pitch:parseFloat(grid.backgroundSize),blend:+grid.getPropertyValue('--grid-blend'),image:grid.backgroundImage,
      min:+bar.min,max:+bar.max,value:+bar.value,stop:parseFloat(bar.style.getPropertyValue('--stop')),
      text:bar.getAttribute('aria-valuetext'),label:document.querySelector('.board-zoom output').value};
  });
}
async function still(p) {
  await p.evaluate(()=>__fake.push({t:'change',rev:330,sets:[{c:'prefs',put:[{id:'motion_ambient',value:'still',rev:330}]}]}));
  assert.equal(await p.evaluate(()=>document.documentElement.dataset.effects),'still');
}
async function publishNotes(p,f,notes) {
  f.publish(notes);
  const label=notes.length===1 ? 'Read note' : 'Read '+notes.length+' notes';
  await p.locator(read+'[aria-label="'+label+'"]').waitFor({state:'attached'});
}
async function noteValue(p) {
  return p.locator(target+' .pb-note-reading').evaluate(el=>({
    text:el.textContent,step:Number(el.dataset.mask||0),path:el.querySelector('path')?.getAttribute('d')??null,
    shape:el.querySelector('svg')?.getAttribute('shape-rendering')??null,
  }));
}
function settledNotes(n) { return {text:'Notes '+n,step:0,path:null,shape:null}; }

async function crispCluster(p,scope) {
  const cells=await p.locator(scope+' .pb-cluster path').evaluate(path=>{
    const b=path.getBoundingClientRect(), grid=path.getBBox();
    return [b.x,b.y,4*b.width/grid.width,4*b.height/grid.height];
  });
  check(cells.every(n=>Math.abs(n-Math.round(n))<.01) && cells[2]>=1 && Math.abs(cells[2]-cells[3])<.01,
    'cluster origin and cell size',cells);
}

async function binValue(p) {
  return p.evaluate(first=>{
    const tile=document.querySelector(first+' .kit-tile'), b=document.querySelector('.pb-bin-reading');
    return {present:!!tile,mask:tile?.style.getPropertyValue('mask-image')||tile?.style.getPropertyValue('-webkit-mask-image')||'',
      step:Number(tile?.dataset.step||0),number:b.textContent,counterStep:Number(b.dataset.mask||0),
      path:b.querySelector('path')?.getAttribute('d')??null,
      undo:getComputedStyle(document.querySelector('.pb-undo')).visibility==='visible',effects:document.documentElement.dataset.effects};
  },first);
}
function binDone(state,mode) {
  assert.deepEqual(state,{present:false,mask:'',step:0,number:'1',counterStep:0,path:null,undo:true,effects:mode});
}
async function remove(p,f) {
  const old=f.pages[0];
  f.pages[0]={...old,version:'removed',state:'idea_bin',binned:{by:{agent:'you',session:null},at:now}};
  f.publish(f.five);
  await p.locator('.pb-line .kit-bin[aria-label^="Idea bin, 1"]').waitFor({state:'attached'});
  return old;
}

// Pause the leaf in the same rendering turn as the key. Its timeline runs independently
// of the simulated page timers in both engines.
async function turn(p,key) {
  await p.evaluate(async selector=>{
    document.querySelector(selector).click();
    await Promise.resolve();
    for (const a of document.getAnimations().filter(a=>a.id.startsWith('board-leaf'))) { a.pause(); a.currentTime=0; }
  },key);
}
async function seek(p,time) {
  return p.evaluate(async time=>{
    const a=document.getAnimations().find(a=>a.id==='board-leaf');
    if (!a) throw Error('missing leaf fold at '+time+' ms: '+document.getAnimations().map(a=>a.id||a.animationName));
    const duration=a.effect.getTiming().duration;
    const arrow=document.getAnimations().find(a=>a.id==='board-leaf-arrow');
    if (!arrow || arrow.effect.getTiming().duration!==duration) throw Error('leaf arrow lost its clock');
    arrow.currentTime=Math.min(duration,time);
    if (time>=duration) { const finished=a.finished; a.finish(); await finished; }
    else a.currentTime=time;
    return duration;
  },time);
}
async function reader(p) {
  return p.evaluate(({leaf,target})=>{
    const el=document.querySelector(leaf), card=document.querySelector(target+' .kit-tile').getBoundingClientRect();
    const closed=document.querySelector(target+' .pb-closed').getBoundingClientRect();
    const board=document.querySelector('.pb-port').getBoundingClientRect();
    const tracks=document.getAnimations().filter(a=>a.id==='board-leaf').length;
    if (!el) return {tracks,closed:closed.height};
    const b=el.getBoundingClientRect(), clip=getComputedStyle(el).clipPath;
    const cut=clip==='none'?0:parseFloat(clip.slice(6).split(/\s+/)[2]);
    return {top:b.top,bottom:b.bottom,cardBottom:card.bottom,limit:board.height*.4,height:b.height,closed:closed.height,
      shown:b.height-cut*(b.width/el.offsetWidth),clip,tracks,lines:el.querySelectorAll('.pb-entry').length};
  },{leaf,target});
}
const scenarios = {
  async saved(p,f) {
    const body = () => p.locator(first+' iframe').evaluate(frame=>frame.contentDocument?.body.innerText);
    await run(p,128);
    assert.match(await body(),/First result/);
    const original = await p.locator(first+' iframe').evaluateHandle(frame=>frame.contentDocument);
    for (const change of [false,true]) {
      await p.locator(first+' .kit-tile').dblclick({force:true});
      await p.locator('.tabw.page-tab.on').waitFor();
      await run(p,128);
      await p.frameLocator('.page-run-form iframe').getByText('First result',{exact:false}).first().waitFor();
      if (change) {
        await p.locator('.page-run-form').getByRole('button',{name:/^Run this cell/}).click({force:true});
        await run(p,80);
        await p.frameLocator('.page-run-form iframe').getByText('New result',{exact:false}).first().waitFor();
      }
      await click(p,'.tabw.page-tab.on > button.x');
      await run(p,192);
      if (change) {
        await p.frameLocator(first+' iframe').getByText('New result',{exact:false}).first().waitFor();
        assert.doesNotMatch(await body(),/First result/);
      } else {
        assert.ok(await p.locator(first+' iframe').evaluate((frame,doc)=>frame.contentDocument===doc,original));
      }
    }
    assert.equal(f.reads.filter(([name])=>name===f.pages[0].name).length,1,'saved results reuse the source');
  },
  async retained(p,f) {
    const ready = async selector => p.locator(selector+' iframe').evaluate(frame => !!frame.contentDocument?.querySelector('svg'));
    assert.ok(await ready(first) && await ready(target));
    const keep = await p.locator(target+' iframe').evaluateHandle(frame => frame.contentDocument);
    const opened = await p.locator(first+' iframe').evaluateHandle(frame => frame.contentDocument);
    const opens = () => f.reads.filter(([name]) => name === f.pages[0].name);
    assert.deepEqual(opens(), [[f.pages[0].name,'v0',0]]);
    await p.locator(first+' .kit-tile').dblclick({force:true});
    await p.locator('.tabw.page-tab.on').waitFor();
    await run(p,128);
    await p.locator('.page-tab-view iframe').waitFor();
    await run(p,80);
    assert.equal(opens().length,1,'opening reuses the loaded primary');
    await click(p,'.tabw.page-tab.on > button.x');
    await run(p,80);
    assert.ok(await p.locator(first+' iframe').evaluate((frame,doc)=>frame.contentDocument===doc, opened));
    await p.locator(first+' .kit-tile').dblclick({force:true});
    await p.locator('.tabw.page-tab.on').waitFor();
    await run(p,128);
    await p.locator('.page-tab-view iframe').waitFor();
    f.pages[0]={...f.pages[0],title:'New version',version:'revised'};
    f.publish(f.five);
    await run(p,128);
    await p.locator('.pb-tile').filter({hasText:'New version'}).first().waitFor({state:'attached'});
    await click(p,'.tabw.page-tab.on > button.x');
    await run(p,128);
    await p.locator(first+' iframe').waitFor();
    await run(p,80);
    assert.ok(await p.locator(first+' iframe').evaluate(frame=>frame.contentDocument?.body.textContent.includes('New version')));
    assert.ok(await p.locator(target+' iframe').evaluate((frame,doc)=>frame.contentDocument===doc, keep));
    assert.deepEqual(opens(), [[f.pages[0].name,'v0',0],[f.pages[0].name,'revised',0]]);
  },
  async m12(p) {
    const sample=()=>p.locator('.run-mark').evaluate(e=>{
      const edge=getComputedStyle(e,'::after');
      return {opacity:+edge.opacity,animation:edge.animationName,lit:edge.boxShadow!=='none',
        asks:e.hasAttribute('data-asks-run'),running:document.getAnimations().filter(a=>a.animationName==='asks-run').length};
    });
    for (const delta of [0,1200,1200,rest-2400]) {
      if (delta) await run(p,delta);
      assert.deepEqual(await sample(),{opacity:1,animation:'none',lit:true,asks:true,running:0});
    }
    // A receipt for this generation in another viewer extinguishes the invitation.
    await p.evaluate(generation=>{
      const channel=new BroadcastChannel('align52-page-runs');
      channel.postMessage(generation); channel.close();
    },'v0');
    await p.locator('.run-mark:not([data-asks-run])').waitFor();
    assert.equal((await sample()).lit,false);
  },
  async m13(p) {
    const ground=(s,z)=>{
      check(Math.abs(s.z-z)<1e-6 && Math.abs(s.pitch-z*24)<.01 && Math.abs(s.blend-(z-1))<.001,'pitch/blend',s);
      assert.equal(s.image.match(/radial-gradient/g)?.length,4,s.image);
      s.pos.forEach((v,i)=>eq(v+s.pitch/4,s.origin[i],'world origin'));
    };
    await zoom(p,1.414);
    const a=await camera(p); ground(a,1.414);
    await zoom(p,1.415);
    for (const dt of [0,200,rest-200]) {
      if (dt) await run(p,dt);
      const b=await camera(p); ground(b,1.415);
      check(Math.abs(b.pitch-a.pitch)<.03 && Math.abs(b.blend-a.blend)<.002,'neighbouring dots',{a,b});
    }
    await zoom(p,1.414); ground(await camera(p),1.414);
    // P07: only the rich preview can leave the plane. Returning to the same camera
    // must find every card and leaf at the very same coordinates.
    const preview=p.locator(target+' iframe'), before=await grid(p);
    const pan=dx=>p.locator('.pb-port').evaluate((el,deltaX)=>
      el.dispatchEvent(new WheelEvent('wheel',{deltaX,cancelable:true,bubbles:true})),dx);
    await preview.waitFor({state:'attached'});
    await pan(4000);
    await run(p,64); // advance the paused camera through its two settling frames
    await preview.waitFor({state:'detached'});
    assert.equal(await p.locator('.pb-tile').count(),Object.keys(before).length);
    await pan(-4000);
    await run(p,64);
    await preview.waitFor({state:'attached'});
    await fixed(p,before,'preview remount');
  },
  async m20(p) {
    const aligned=(s,z)=>{
      const stop=100*(s.value-s.min)/(s.max-s.min);
      check(Math.abs(s.z-z)<1e-6 && Math.abs(.1*50**(s.value/1000)/s.z-1)<.0021 &&
        Math.abs(stop-s.stop)<.01 && s.text===s.label && s.label===Math.round(s.z*100)+'%','slider and zoom',s);
    };
    await zoom(p,.1);
    const a=await camera(p); aligned(a,.1);
    await zoom(p,.055);
    for (const dt of [0,200,rest-200]) {
      if (dt) await run(p,dt);
      const b=await camera(p); aligned(b,.055);
      check(b.value>b.min && b.value<a.value && b.stop<a.stop,'thumb did not follow',{a,b});
    }
    await p.locator('.zoom-bar').evaluate((bar,v)=>{bar.value=v;bar.dispatchEvent(new Event('input',{bubbles:true}));},a.value);
    aligned(await camera(p),.1);
  },
  async m21(p,f) {
    const before=await grid(p,'poolside-timer');
    await remove(p,f);
    await run(p,98);
    const part=await binValue(p);
    check(part.effects==='full' && part.step===3 && part.counterStep===3 && part.mask,'before Still',part);
    await still(p);
    binDone(await binValue(p),'still');
    for (const dt of [1,111,rest-210]) {
      await run(p,dt);
      binDone(await binValue(p),'still');
      await fixed(p,before,'Still during removal','poolside-timer');
    }
  },
  async m32(p) {
    const tab=()=>p.locator('.tabw.project-tab').evaluate(t=>{
      const box=el=>{const b=el.getBoundingClientRect();return [b.x,b.y,b.width,b.height];};
      const key=t.querySelector('kbd');
      return {bounds:[...box(t),...box(t.querySelector('.lbl')),...box(key)],hint:getComputedStyle(key).visibility};
    });
    const a=await tab();
    assert.equal(a.hint,'hidden');
    await p.locator(first+' .kit-tile').dblclick({force:true});
    await p.locator('.tabw.page-tab.on').waitFor();
    for (const dt of [0,150,rest-150]) {
      if (dt) await run(p,dt);
      const b=await tab();
      assert.equal(b.hint,'visible');
      b.bounds.forEach((x,i)=>eq(x,a.bounds[i],'Project tab/title/shortcut '+i));
    }
  },
  async m38(p,f) {
    const before=await grid(p);
    assert.ok(before['stroke-count']);
    const tile=before['last-split'];
    eq(tile[3],tile[7],'bare tile ends at the card face');
    await publishNotes(p,f,f.five);
    // The receiving tile gains exactly one count. Its face and every neighbour
    // keep all four edges, including the first card in the row below.
    const byline=await p.locator(target+' .pb-closed').evaluate(el=>el.getBoundingClientRect().height);
    eq(byline,36*(await camera(p)).z,'one count line');
    const expected={...before,'last-split':[...tile]};
    expected['last-split'][3]+=byline;
    for (const dt of [0,16,144,rest-160]) {
      if (dt) await run(p,dt);
      await fixed(p,expected,'five notes above Stroke count');
    }
    assert.deepEqual(await noteValue(p),settledNotes(5));
    assert.equal(await p.locator(target+' .pb-note-text').count(),0);
  },
  async m39(p) {
    await fit(p);
    const before=await grid(p), closed=await reader(p);
    await turn(p,read);
    let s=await reader(p);
    eq(s.shown,closed.closed,'opening origin');
    const height=s.height;
    check(s.tracks===1 && height<=s.limit+.5 && height>closed.closed,'bounded reader',s);
    for (const t of [16,80,160]) {
      assert.equal(await seek(p,t),160);
      s=await reader(p);
      eq(s.top,s.cardBottom,'lower edge '+t);
      eq(s.height,height,'reader layout '+t);
      if (t<160) check(s.shown>closed.closed && s.shown<height && s.tracks===1,'opening clip '+t,s);
      else { eq(s.shown,height,'fully open'); assert.equal(s.tracks,0); }
      await fixed(p,before,'unfold '+t);
    }
    await run(p,rest);
    eq((await reader(p)).shown,height,'open at rest');
    await turn(p,fold);
    await seek(p,16);
    const part=await reader(p);
    check(part.shown>closed.closed && part.shown<height,'closing clip',part);
    await turn(p,read);
    eq((await reader(p)).shown,part.shown,'reversal at the visible cut');
    const duration=await seek(p,160);
    eq(duration,160*(height-part.shown)/(height-closed.closed),'distance on reversal');
    await turn(p,fold);
    await seek(p,80); await fixed(p,before,'fold 80');
    await seek(p,160); await run(p,rest-160);
    assert.deepEqual(await reader(p),closed);
    await turn(p,read); await seek(p,16); await still(p);
    const done=await reader(p);
    check(done.tracks===0 && done.clip==='none','Still mid-fold',done);
    eq(done.shown,height,'Still finishes the fold');
    await turn(p,fold); assert.deepEqual(await reader(p),closed);
    await fixed(p,before,'fold at rest');
  },
  async m40(p,f) {
    await fit(p);
    const before=await grid(p);
    await turn(p,read); await seek(p,160);
    const a=await reader(p);
    check(a.lines===5 && a.height<=a.limit+.5 && a.height>a.closed,'five entries',a);
    await publishNotes(p,f,[f.short]);
    for (const dt of [0,100,rest-100]) {
      if (dt) await run(p,dt);
      const b=await reader(p);
      check(b.lines===1 && !b.tracks,'one entry',b);
      for (const dim of ['top','bottom','height']) eq(a[dim],b[dim],'reader '+dim);
      await fixed(p,before,'one remaining note');
    }
    // A surviving line keeps its position when another note is prepended above the viewport.
    await publishNotes(p,f,[...f.five,f.note(6,f.long.text,1)]);
    const line=leaf+' [data-note-id="2"] .pb-note-text';
    await p.locator(leaf+' .pb-leaf-scroll').evaluate(el=>{el.scrollTop=42;el.dispatchEvent(new Event('scroll'));});
    const y=await p.locator(line).evaluate(el=>el.getBoundingClientRect().top);
    await publishNotes(p,f,[f.note(0,'Fresh note',1),...f.five,f.note(6,f.long.text,1)]);
    await run(p,100);
    eq(await p.locator(line).evaluate(el=>el.getBoundingClientRect().top),y,'scrolled line');
    eq((await reader(p)).bottom,a.bottom,'reader after insertion');
    await turn(p,fold); await seek(p,160);
    await publishNotes(p,f,[f.short]);
    await turn(p,read); await seek(p,160);
    const next=await reader(p);
    check(next.height<a.height && next.height>next.closed,'new visit resets height',next);
  },
  async 'idea-3'(p,f) {
    await zoom(p,1.415);
    const before=await grid(p);
    assert.deepEqual(await noteValue(p),settledNotes(4));
    await publishNotes(p,f,f.five);
    assert.deepEqual(await noteValue(p),{...settledNotes(4),step:1});
    await fixed(p,before,'note 0');
    await run(p,80);
    assert.deepEqual(await noteValue(p),{text:'+1 note',step:3,path:cellsPath('leaving',3,4,3),shape:'crispEdges'});
    await crispCluster(p,target);
    await fixed(p,before,'note 80');
    await run(p,80);
    assert.deepEqual(await noteValue(p),settledNotes(5));
    await fixed(p,before,'note 160');
    f.publish(f.five); await run(p,rest-160);
    assert.deepEqual(await noteValue(p),settledNotes(5));
    const six=[...f.five,f.note(6,'Next',1)];
    await publishNotes(p,f,six); await run(p,80);
    assert.equal((await noteValue(p)).step,3);
    await still(p);
    assert.deepEqual(await noteValue(p),settledNotes(6));
    await publishNotes(p,f,[...six,f.note(7,'Final',1)]);
    for (const dt of [0,80,80,rest-160]) {
      if (dt) await run(p,dt);
      assert.deepEqual(await noteValue(p),settledNotes(7));
      await fixed(p,before,'Still notes');
    }
  },
  async 'idea-7'(p,f) {
    await zoom(p,1.415);
    const before=await grid(p,'poolside-timer');
    await click(p,first+' .kit-tile');
    await p.getByRole('button',{name:'Move to idea bin',exact:true}).evaluate(el=>el.click());
    await p.locator('.pb-selection').waitFor({state:'detached'});
    assert.deepEqual(f.edits.at(-1),{kind:'remove_from_board',name:'poolside-timer',version:'v0'});
    const unconfirmed=await binValue(p);
    check(unconfirmed.present && !unconfirmed.step && unconfirmed.number==='0' && !unconfirmed.undo,'before confirmation',unconfirmed);
    const old=await remove(p,f);
    const start=await binValue(p);
    check(start.present && start.step===1 && start.counterStep===1 && start.number==='0','bin 0',start);
    await fixed(p,before,'bin 0','poolside-timer');
    await run(p,80);
    const mid=await binValue(p);
    const pixels=await p.locator(first+' .kit-tile').evaluate(el=>{
      const b=el.getBoundingClientRect(), z=b.width/el.offsetWidth, s=getComputedStyle(el);
      const [x,y]=s.maskPosition.split(' ').map(parseFloat), [w,h]=s.maskSize.split(' ').map(parseFloat);
      return [b.x+x*z,b.y+y*z,w*z,h*z];
    });
    check(pixels.every(n=>Math.abs(n-Math.round(n))<.01),'whole pixels at fractional zoom',pixels);
    check(mid.present && mid.step===3 && mid.counterStep===3 && mid.mask && mid.mask!==start.mask &&
      mid.path===cellsPath('leaving',3,5,3),'bin 80',mid);
    await crispCluster(p,'.pb-bin-reading');
    await fixed(p,before,'bin 80','poolside-timer');
    await run(p,80);
    binDone(await binValue(p),'full');
    await fixed(p,before,'bin 160','poolside-timer');
    await run(p,rest-160);
    binDone(await binValue(p),'full');
    await fixed(p,before,'bin rest','poolside-timer');
    await click(p,'.pb-undo button');
    await p.locator('.pb-undo').waitFor({state:'hidden'});
    assert.deepEqual(f.edits.at(-1),{kind:'pages.take_back',record:'removed'});
    f.pages[0]=old; f.publish(f.five);
    await p.locator(first).waitFor();
    await fixed(p,before,'Undo','poolside-timer');
    await still(p); await remove(p,f);
    for (const dt of [0,80,80,rest-160]) {
      if (dt) await run(p,dt);
      binDone(await binValue(p),'still');
      await fixed(p,before,'Still bin','poolside-timer');
    }
    await click(p,'.pb-undo button');
    await p.locator('.pb-undo').waitFor({state:'hidden'});
    assert.deepEqual(f.edits.at(-1),{kind:'restore_page',name:'poolside-timer',version:'removed'});
  },
};

async function main() {
  const browser=await engine.launch({headless:true,timeout:15000});
  try {
    for (const id of Object.keys(scenarios)) {
      try { await board(browser,id); }
      catch (error) { throw new Error(id+' '+error.stack); }
    }
  } finally { await browser.close(); }
}
const deadline=setTimeout(()=>{console.error('Board check timed out'); process.exit(1);},150000);
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>clearTimeout(deadline));
