// npm run build in ui/, then node scripts/composer-speed.cjs --chromium [--trace] [--6x]
// or node scripts/composer-speed.cjs --webkit. Add --conditions or --hover
// for the extra scenes, --all --repeat=3 for a single median table. No network,
// agents or real projects. Elapsed times include browser scheduling.
// Launch before loading the check helpers: ro-guard deliberately forces layout
// around every callback. Keep those diagnostics in the functional page checks.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = process.argv.includes('--webkit') ? 'webkit' : 'chromium';
const suite = process.argv.includes('--hover') ? 'hover' : process.argv.includes('--conditions') ? 'conditions' : 'composer';
const browserType = require('playwright')[engine];
const launch = browserType.launch.bind(browserType);
const trace = process.argv.includes('--trace');
const rate = process.argv.includes('--6x') ? 6 : Number(process.env.CPU_THROTTLE || 1);
const tag = engine + '-' + rate + 'x';
const out = path.resolve('output');
if (engine !== 'chromium' && (trace || rate !== 1)) throw Error('Tracing and CPU emulation require Chromium');

// Runs before the workspace. Separate frame latency (includes waiting for vsync)
// from handler + microtask time and observer deliveries. The post-frame task
// closes the sample after the browser has had the opportunity to paint.
function instrument(simulateSleep,portable) {
  // Advance wall and monotonic time only while hidden. Deliver each overdue
  // timer once as on wakeup. Keep native rAF, performance marks and profiling
  // resolution for the first visible frame (including on WebKit).
  if (simulateSleep) {
    const wall=Date.now, clock=performance.now.bind(performance);
    let elapsed=0;
    Date.now=()=>wall()+elapsed;
    performance.now=()=>clock()+elapsed;
    const pending=new Map();
    for (const kind of ['Timeout','Interval']) {
      const schedule=window['set'+kind].bind(window), cancel=window['clear'+kind].bind(window);
      window['set'+kind]=(fn,delay=0,...args)=>{
        const timer={due:performance.now()+delay,run:()=>{
          if (kind==='Timeout') { pending.delete(id); cancel(id); }
          else timer.due=performance.now()+delay;
          fn(...args);
        }};
        const id=schedule(timer.run,delay);
        pending.set(id,timer);
        return id;
      };
      window['clear'+kind]=id=>{pending.delete(id); cancel(id);};
    }
    window.skipTime=ms=>{
      elapsed+=ms;
      for (const [id,timer] of [...pending]) if (pending.has(id) && timer.due<=performance.now()) timer.run();
    };
  }
  const raf = window.requestAnimationFrame.bind(window);
  const later = window.setTimeout.bind(window);
  const rows = [], now = () => performance.now();
  let active, armed, done;
  // WebKit exposes no CDP lifecycle trace. Count the app's synchronous
  // style/geometry queries, separately from actual observer deliveries.
  if (portable) {
    const read=window.getComputedStyle, bounds=Element.prototype.getBoundingClientRect;
    window.getComputedStyle=function(...args) {
      if (active) active.styleReads++;
      return read.apply(this,args);
    };
    Element.prototype.getBoundingClientRect=function() {
      if (active) active.geometryReads++;
      return bounds.call(this);
    };
    for (const [proto,keys] of [[Element.prototype,['clientWidth','clientHeight','scrollWidth','scrollHeight']],
      [HTMLElement.prototype,['offsetWidth','offsetHeight']]]) for (const key of keys) {
      const desc=Object.getOwnPropertyDescriptor(proto,key);
      if (desc?.get && desc.configurable) Object.defineProperty(proto,key,{...desc,get(){
        if (active) active.geometryReads++;
        return desc.get.call(this);
      }});
    }
  }
  const observed = [];
  if (window.PerformanceObserver && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) observed.push([e.startTime,e.duration]);
    }).observe({type:'longtask'});
  }
  window.__measureRenders = options => {
    const before = options.__r;
    options.__r = v => {
      if (active) {
        const name = v.type.displayName || v.type.name || '?';
        active.render[name] = (active.render[name] || 0) + 1;
      }
      before?.(v);
    };
  };
  // A native event can drain microtasks between listeners. Measure through
  // the last app listener and its pending state updates, even on stopPropagation.
  const wrappers = new WeakMap(), events = EventTarget.prototype;
  const add = events.addEventListener, remove = events.removeEventListener;
  const measured = new Set(['click','keydown','pointermove','input','resize','visibilitychange','focus','pointerover','pointerout','pointerenter','pointerleave']);
  events.addEventListener = function(type,fn,opts) {
    if (!measured.has(type) || typeof fn !== 'function') return add.call(this,type,fn,opts);
    if (!wrappers.has(fn)) wrappers.set(fn,function(e) {
      const row = active;
      const start = row?.listeners && now();
      try { return fn.call(this,e); }
      finally {
        if (row?.listeners && e.target === this) row.listeners.push([type,fn.name,now()-start]);
        if (row && row.event === e) queueMicrotask(()=>queueMicrotask(()=>{ row.handler=now()-row.at; }));
      }
    });
    return add.call(this,type,wrappers.get(fn),opts);
  };
  events.removeEventListener = function(type,fn,opts) {
    return remove.call(this,type,measured.has(type) && wrappers.get(fn) || fn,opts);
  };
  const Base = window.ResizeObserver;
  window.ResizeObserver = class extends Base {
    constructor(run) {
      super((entries, observer) => {
        if (!active) return run(entries, observer);
        const row = active, begin = now();
        run(entries, observer);
        const cost = now() - begin;
        row.ro += cost;
        for (const {target} of entries) {
          if (target.matches('.tide')) { row.tide += cost; row.fields++; }
          if (target.closest('.tide-room,.draft-address')) row.draftRO++;
        }
      });
    }
  };
  const watch = (run, key) => function(...args) {
    const row = active;
    if (row) row[key]++;
    return run.apply(this,args);
  };
  window.requestAnimationFrame = run => raf(watch(run,'raf'));
  window.setTimeout = (run,ms,...args) => later(typeof run === 'function' ? watch(run,'timer') : run,ms,...args);
  const interval = window.setInterval.bind(window);
  window.setInterval = (run,ms,...args) => interval(watch(run,'timer'),ms,...args);
  const get = Storage.prototype.getItem;
  Storage.prototype.getItem = watch(get,'storage');
  function start(name) {
    assertIdle();
    const id = rows.length;
    if (name!=='resize') performance.mark('composer.begin.'+id);
    const row = active = {id,name,at:now(),render:{},styleReads:0,geometryReads:0,ro:0,tide:0,draftRO:0,fields:0,raf:0,timer:0,storage:0};
    rows.push(row);
    return row;
  }
  function assertIdle() { if (active) throw Error('Overlapping '+active.name); }
  function stop() {
    const row = active;
    delete row.event;
    active = null;
    row.end = now();
    row.elapsed = row.end - (row.enterAt ?? row.at) - (row.sleep ?? 0);
    row.components = Object.values(row.render).reduce((a,b)=>a+b,0);
    performance.mark('composer.end.'+row.id);
  }
  const frame = () => new Promise(resolve=>raf(resolve));
  async function frames(n) { while (n--) await frame(); }
  function sample(name,work,count=1) {
    const row = start(name);
    work?.();
    // Event listeners may themselves enqueue Preact's microtask.
    queueMicrotask(()=>queueMicrotask(()=>queueMicrotask(()=>{ row.handler = now()-row.at-(row.sleep??0); })));
    return new Promise(resolve=>{
      const end = stamp => {
        row.frame = stamp;
        if (--count) return raf(end);
        later(()=>{ stop(); resolve(); },0);
      };
      raf(end);
    });
  }
  // pointerover includes delegated reveal work. Also stamp the first actual
  // pointerenter so the hover latency starts at the boundary crossing.
  addEventListener('pointerenter',()=>{
    if (active?.event?.type==='pointerover') active.enterAt??=now();
  },true);
  for (const type of ['keydown','input','pointermove','pointerover','pointerdown','click','resize']) {
    addEventListener(type, e=>{
      if (armed?.type !== type || e.key === 'Meta') return;
      const {name,count,resolve} = armed;
      armed = null;
      resolve(sample(name,null,count));
      active.event = e;
    },true);
  }
  const arm = (name,type,count=1) => {
    if (type==='pointerover') performance.mark('composer.cross.'+rows.length);
    if (name==='resize') performance.mark('composer.begin.'+rows.length);
    done = new Promise(resolve=>{ armed = {name,type,count,resolve}; });
  };
  async function rest(name,ms) {
    start(name);
    if (ms) await new Promise(resolve=>later(resolve,ms));
    else await frames(4);
    stop();
  }
  async function type(n,name='type') {
    const origin = now();
    for (let i=0;i<n;++i) {
      if (i) await new Promise(resolve=>later(resolve, Math.max(0,origin+50*i-now())));
      arm(name,'input');
      if (!document.execCommand('insertText',false,'test text '[i%10])) throw Error('Typing failed');
      if (armed) throw Error('No input event from the composer');
      await done;
    }
  }
  window.speed = {get current(){return active;},rows,observed,frame,frames,arm,done:()=>new Promise((resolve,reject)=>{
    const timer=later(()=>reject(Error('No event for '+armed?.name)),3000);
    done.then(()=>{clearTimeout(timer);resolve();},reject);
  }),sample,type,rest,start,stop};
}

async function beginTrace(cdp,part) {
  // A decoded SVG is itself a document. Keep the aggregate, but also
  // count just layouts of the actual window (including forced passes).
  const {frameTree}=await cdp.send('Page.getFrameTree');
  const chunks = [];
  cdp.on('Tracing.dataCollected', ({value})=>chunks.push(...value));
  await cdp.send('Tracing.start',{categories:'toplevel,devtools.timeline,blink.user_timing,disabled-by-default-devtools.timeline'+
    (trace || part!=='composer' ? ',disabled-by-default-devtools.timeline.invalidationTracking' : '')+
    (trace ? ',disabled-by-default-devtools.timeline.stack,disabled-by-default-v8.cpu_profiler' : '')});
  return async rows=>{
    const complete = new Promise(resolve=>cdp.once('Tracing.tracingComplete',resolve));
    await cdp.send('Tracing.end');
    await complete;
    if (trace) fs.writeFileSync(path.join(out,part+'-'+tag+'.trace.json'),JSON.stringify({traceEvents:chunks}));
    const first = chunks.find(e=>e.name==='composer.begin.0');
    assert(first,'No page markers in Chromium trace');
    const events = chunks.filter(e=>e.pid===first.pid && e.tid===first.tid).sort((a,b)=>a.ts-b.ts);
    const marks = new Map(events.filter(e=>e.name.startsWith('composer.')).map(e=>[e.name,e.ts]));
    let i=0;
    for (const row of rows) {
      const a = marks.get('composer.begin.'+row.id), b = marks.get('composer.end.'+row.id);
      assert(b>=a,'Incomplete trace, sample '+row.id);
      const cross = marks.get('composer.cross.'+row.id) ?? a;
      while (i<events.length && events[i].ts < cross && events[i].ts+(events[i].dur||0) <= cross) i++;
      const stats = {work:0,cpu:0,maxTask:0,layout:0,windowLayouts:0,style:0,layoutMs:0,styleMs:0,paint:0};
      for (let j=i;j<events.length && events[j].ts<b;j++) {
        const {name,ts,dur,ph} = events[j];
        if (name==='StyleRecalcInvalidationTracking' && ts>=cross) (row.invalidated??=[]).push(events[j].args.data);
        if (name==='LayoutInvalidationTracking' && ts>=a) (row.layoutNodes??=[]).push(events[j].args.data.nodeName);
        if (ph!=='X') continue;
        const ms = (Math.min(ts+dur,b)-Math.max(ts,a))/1000;
        if (ms<=0) continue;
        if (name==='RunTask') {
          stats.work+=ms;
          // The renderer may wait for a compositor commit inside a task.
          // Keep the entire wait in work, and CPU separately when available.
          stats.cpu+=dur ? ms*(events[j].tdur??dur)/dur : 0;
          stats.maxTask=Math.max(ms,stats.maxTask);
        }
        if (name==='Layout') {
          stats.layout++; stats.layoutMs+=ms;
          if (events[j].args.beginData?.frame===frameTree.frame.id) stats.windowLayouts++;
        }
        if (name==='UpdateLayoutTree') { row.elements=(row.elements||0)+(events[j].args.elementCount||0); stats.style++; stats.styleMs+=ms; }
        if (name==='Paint') stats.paint+=ms;
      }
      Object.assign(row,stats);
    }
    assert(rows[0].work>0,'Missing main thread tasks');
  };
}

const frames = (p,n=3) => p.evaluate(n=>speed.frames(n),n);
async function settle(p) {
  await p.evaluate(async()=>{
    await document.fonts.ready;
    await speed.frames(3);
    for (const a of document.getAnimations()) if (a.effect?.getTiming().iterations !== Infinity) a.finish();
    await speed.frames(4);
  });
}
async function run(check=false,part=suite,series=false) {
  fs.mkdirSync(path.join(out,'shots'),{recursive:true});
  const browser = await launch({headless:true});
  const deadline=setTimeout(()=>void browser.close(),180000);
  let server, p;
  try {
    const {serve,open,workspaceReady} = require('./motion-pages.cjs');
    const {placesFixture,id} = require('./fixtures/places.cjs');
    const {boardFeed,pane,tree} = require('./machine-tabs-check.cjs');
    const {PROJ_ID,TERM_LOCAL,ENV_TEST_RUN} = require('./remote-r3-check.cjs');
    const {addChoices} = require('./session-choices-check.cjs');
    server = await serve(path.resolve(process.env.COMPOSER_DIST || 'ui/dist'));
    let fixture = placesFixture('work',{projectFixture:boardFeed(),configure({local,dev,box,group,config}) {
      // A sandbox can start, as for most: the deck then holds its image. SPEED_RUNTIME=none for the other case.
      if (process.env.SPEED_RUNTIME!=='none') Object.assign(config,{runtime:'docker',kept:['claude','codex','agy']});
      for (const [id,name] of [['opencode','OpenCode'],['agy','Antigravity'],['pi','Pi']])
        local.agents.push({...local.agents[0],id,name,program:id});
      addChoices(local,local.agents[0].checked);
      for (const a of local.agents) if (a.choices?.efforts?.length) a.choices.default_effort='high';
      if (part==='conditions') {
        const {ENV_UBUNTU,ENV_API_DEV}=require('./remote-r3-check.cjs');
        Object.assign(config.environments.find(e=>e.id===ENV_API_DEV),{offline:true,state:'offline',generation:undefined});
        group.members.push({target:ENV_API_DEV,project_id:PROJ_ID,checkout:'/home/sam/projects/offline'});
        config.environments=config.environments.filter(e=>e.id!==ENV_UBUNTU);
        group.members.push({target:ENV_UBUNTU,project_id:PROJ_ID,checkout:'/home/sam/projects/gone'});
      }
      if (part==='hover') {
        for (const a of local.agents) {
          a.choices ??= {models:[],efforts:[],read:local.agents[0].checked};
          // Some inventories have no effort stops. Supply them for every
          // agent in the sweep only, so no chip can silently drop out.
          if (!a.choices.efforts?.length) {
            a.choices.efforts=['low','medium','high','xhigh'];
            a.choices.default_effort='high';
          }
          while (a.choices.models.length<10) {
            const id='extra-'+a.choices.models.length;
            a.choices.models.push({id,label:id,efforts:[]});
          }
        }
      }
      dev.agents=structuredClone(local.agents);
      box.agents=structuredClone(local.agents);
      const layout=tree(pane('p1',['project',TERM_LOCAL],TERM_LOCAL));
      layout.background=[id(202)];
      local.layouts=[{id:PROJ_ID,rev:1,tree:layout}];
    }});
    if (part==='machines') fixture = require('./machines-view-check.cjs').scene('10');
    const init = '('+instrument+')('+(['conditions','machines'].includes(part))+','+(engine==='webkit')+');localStorage.setItem("align52.lastSessionAgent","claude");'+
      'localStorage.setItem("align52.lastSessionTime",Date.now()+1e9);'+fixture.init;
    p = await open(browser,{...fixture,init,url:server.url,viewport:{width:1812,height:900},dpr:2});
    p.setDefaultTimeout(6000);
    await workspaceReady(p);
    await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
    if (part!=='machines') {
      await p.waitForFunction(t=>__ws.records.forTarget(t).sessions.size,ENV_TEST_RUN);
      await p.waitForFunction(()=>document.activeElement?.closest('.xterm'));
    }
    await settle(p);
    const cdp = engine==='chromium' && await p.context().newCDPSession(p);
    if (cdp) await cdp.send('Emulation.setCPUThrottlingRate',{rate});
    const heap = async()=>{
      if (!cdp) return;
      await cdp.send('HeapProfiler.collectGarbage');
      return (await cdp.send('Runtime.getHeapUsage')).usedSize;
    };
    await p.evaluate(()=>{
      const api = window.__TAURI_INTERNALS__, invoke = api.invoke;
      const decoder=new TextDecoder();
      window.calls = {};
      window.answers = [];
      api.invoke = function(cmd,args,...rest) {
        let name;
        if (cmd==='bridge_host') name=JSON.parse(args.frame).name;
        if (cmd==='bridge_send' && args instanceof Uint8Array && args[5]===123) {
          // A service call may be split across frames. Count only complete
          // agents.detect requests and leave bulk terminal bytes alone.
          const payload=decoder.decode(args.subarray(5,160));
          if (payload.includes('"agents.detect"')) name='agents.detect';
        }
        if (name) {
          calls[name]=(calls[name]??0)+1;
          if (speed.current) (speed.current.calls??=[]).push(name);
        }
        const probe=['host.sandbox_runtime','host.sandbox_signins','agents.detect'].includes(name);
        const start=probe && performance.now();
        let result=invoke.call(this,cmd,args,...rest);
        // An answer that comes while a sample runs would count to it, or not, by the machine's speed.
        if (probe && window.held) { const answer=result; result=new Promise(done=>held.push(()=>{ done(answer); return answer.catch(()=>{}); })); }
        // Bridge round trips on the in-memory fixture, not real SSH time.
        if (probe) result.then(()=>answers.push([name,performance.now()-start]),()=>{});
        return result;
      };
    });
    const before = await heap();
    const finish = cdp && await beginTrace(cdp,part);
    const action = async(name,type,work,count=1)=>{
      if (process.env.SPEED_DEBUG) console.log(name,type);
      await p.evaluate(args=>speed.arm(...args),[name,type,count]);
      await work();
      await p.evaluate(()=>speed.done());
    };
    const press = k=>p.keyboard.press(k);
    const prompt = p.locator('.new-composer textarea');
    const snapshot = async name=>{
      const prefix = process.argv.find(a=>a.startsWith('--shots='))?.slice(8);
      if (!prefix) return;
      await settle(p);
      await p.screenshot({path:path.join(out,'shots',prefix+'-'+name+'.png'),animations:'disabled',clip:await p.locator('.main').boundingBox()});
    };
    const selected = ()=>p.locator('.tabw.on .tab').getAttribute('data-id');
    if (part!=='composer') {
      if (process.env.SPEED_DEBUG) console.log(part);
      const controls=new Map();
      await require('./composer-scenes.cjs')[part]({p,press,settle,action,snapshot,check,cdp,controls});
      const stats=await p.evaluate(()=>({rows:speed.rows,observed:speed.observed,calls,answers}));
      if (finish) await finish(stats.rows);
      if (check && cdp) for (const [name,nodes] of controls) {
        let left=0;
        for (const row of stats.rows.filter(r=>r.name===name)) {
          row.outside=(row.invalidated??[]).filter(e=>e.reason!=='Animation' &&
            nodes[e.nodeId]!==left && nodes[e.nodeId]!==row.enter);
          left=row.enter;
        }
      }
      // Chromium rejects the test runner's injection inside sandboxed
      // thumbnail srcdocs. They intentionally have no script permission.
      const blocked="Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.";
      assert.deepEqual(p.errors.filter(e=>part!=='machines'||e!==blocked),[]);
      if (!check && !series) {
        fs.writeFileSync(path.join(out,part+'-'+tag+'.json'),JSON.stringify(stats));
        report(stats);
      }
      return stats;
    }
    assert.equal(await selected(),TERM_LOCAL);
    if (check) await p.evaluate(()=>{ window.held=[]; });
    await action('open','keydown',()=>press('Meta+n'));
    assert.equal(await p.locator('.composer-foot [aria-label=Agent]').innerText(),'Claude Code');
    if (check) await p.evaluate(async()=>{
      // One answer can lead to the next question.
      if (!held.length) throw Error('Opening a New tab asked no machine anything');
      while (held.length) {
        speed.start('answers');
        await Promise.all(held.splice(0).map(answer=>answer())); await speed.frames(4);
        speed.stop();
      }
      window.held=undefined;
    });
    assert(await prompt.evaluate(e=>document.activeElement===e));
    assert.equal(await p.locator('.draft-head .place-key').count(),1);
    const draft = await selected();
    await p.evaluate(async()=>{ speed.start('arrival'); await Promise.all(document.querySelector('.tide').getAnimations({subtree:true}).map(a=>a.finished)); await speed.frames(2); speed.stop(); });
    await settle(p);
    await snapshot('open');
    const n = check ? 5 : 400;
    await p.evaluate(n=>speed.type(n),n);
    assert.equal((await prompt.inputValue()).length,n);
    await action('paste','input',()=>p.keyboard.insertText('abc '.repeat(1000)));
    assert.equal((await prompt.inputValue()).length,n+4000);
    await prompt.fill('Compare startup times on the two branches.\nReport the slowest step in each run.');
    await settle(p);
    const coords = async loc=>{
      const r=await loc.boundingBox();
      assert(r,'Missing '+loc);
      return [r.x+r.width/2,r.y+r.height/2];
    };
    const menu = '[data-picker]:popover-open';
    // Choosing an agent is two presses: its key, then one of the five rows.
    const agent = p.getByRole('button',{name:'Agent',exact:true}), listed = p.locator(menu+' [role=menuitemradio]');
    const choose = async (n,measured)=>{
      const [x,y] = await coords(agent);
      if (measured) await action('agents+','click',()=>p.mouse.click(x,y)); else await p.mouse.click(x,y);
      await listed.nth(n).waitFor();
      assert.equal(await listed.count(),5);
      const to = await coords(listed.nth(n));
      if (measured) await action('hover','pointermove',()=>p.mouse.move(...to));
      if (measured) await action('press','click',()=>p.mouse.click(...to)); else await p.mouse.click(...to);
      await listed.first().waitFor({state:'hidden'});
      await frames(p);
    };
    for (let i=0;i<(check?1:10);i++) for (const n of [1,2,3,4,0]) await choose(n,true);
    await choose(1);
    await p.mouse.move(0,0);
    await settle(p);
    await snapshot('agent');
    // One press on the rail sends the key to a level. Nothing opens.
    for (let i=0;i<(check?1:10);i++) for (const [name,at] of [['effort+','last'],['effort-','first']]) {
      const [x,y] = await coords(p.locator('.effort-cell:not([hidden])')[at]());
      await p.mouse.move(x,y);
      await action(name,'pointerdown',()=>p.mouse.click(x,y));
      await p.waitForFunction(()=>!document.querySelector('.effort-slide[data-moving]'));
      if (!i) await snapshot(name);
      await frames(p);
    }
    await p.mouse.move(0,0);
    // A press on the key itself opens the levels as a list.
    for (const [name,label,shown] of [['model','Model',menu],['levels','.effort-rider',menu],['places','Machine and folder',menu]]) {
      for (let i=0;i<(check?1:10);i++) {
        const button = label[0]==='.' ? p.locator(label) : p.getByRole('button',{name:label,exact:true});
        const [x,y] = await coords(button);
        await action(name+'+','click',()=>p.mouse.click(x,y));
        await p.locator(shown).waitFor();
        if (!i) await snapshot(name);
        await action(name+'-','keydown',()=>press('Escape'));
        await p.locator(shown).waitFor({state:'hidden'});
        await frames(p);
      }
    }
    await p.mouse.move(0,0);
    await settle(p);
    const rest = name=>p.evaluate(([name,ms])=>speed.rest(name,ms),[name,check?0:5000]);
    assert.equal(await p.evaluate(()=>document.querySelector('.tide').getAnimations({subtree:true}).length),0);
    await rest('rest');
    const switchTabs = async (count,id)=>{
      for (let i=0;i<(check?4:20);i++) {
        const tab=i%2?id:TERM_LOCAL;
        await p.evaluate(({count,tab,draft})=>speed.sample('switch'+count,()=>{
          speed.current.toDraft=draft;
          document.querySelector('.tab[data-id="'+tab+'"]').click();
        }),{count,tab,draft:tab===id});
        assert.equal(await selected(),tab);
        await frames(p,2);
      }
    };
    await switchTabs(1,draft);
    for (let i=1;i<20;i++) {
      await press('Meta+n');
      await prompt.fill('Draft '+i+' '+ 'text '.repeat(80));
    }
    assert.equal(await p.locator('.new-tab').count(),20);
    const last=await selected();
    await switchTabs(20,last);
    const tab = id=>p.locator('.tab[data-id="'+id+'"]');
    await tab(TERM_LOCAL).click();
    await settle(p);
    assert.equal(await p.locator('.tide-room,.new-composer').count(),0);
    const after = await heap();
    await rest('background');
    await tab(last).click();
    await p.mouse.move(0,0); // Keep the moving tab strip from crossing a stationary pointer.
    await settle(p);
    const paneWidth = ()=>p.locator('.pane.focus').evaluate(e=>e.clientWidth);
    const offset=1812-await paneWidth();
    for (let w=1560;w>=760;w-=40) {
      if (w===await paneWidth()) continue;
      await action('resize','resize',()=>p.setViewportSize({width:offset+w,height:900}),4);
      assert.equal(await paneWidth(),w);
    }
    await snapshot('narrow');
    if (check) {
      await p.evaluate(()=>dispatchEvent(new Event('blur')));
      const tracks=()=>p.evaluate(()=>document.querySelector('.tide').getAnimations({subtree:true}).length);
      assert.equal(await tracks(),0);
      await p.emulateMedia({reducedMotion:'reduce'});
      await p.evaluate(()=>dispatchEvent(new Event('focus')));
      await frames(p);
      assert.equal(await tracks(),0);
      // The strip can retain the same key across two local tabs. Its
      // address must still follow a subsequent change of machine.
      const {ENV_DEVBOX}=require('./remote-r3-check.cjs');
      const add=p.locator('.pane.focus .tab-add');
      assert(await p.evaluate(place=>__ws.retargetDraft(place),{target:ENV_DEVBOX,project_id:PROJ_ID}));
      await frames(p);
      assert.equal(await add.getAttribute('aria-label'),'New terminal on devbox');
      await tab(TERM_LOCAL).click();
      assert.equal(await add.getAttribute('aria-label'),'New terminal on This computer');
      await tab(last).click();
      assert.equal(await add.getAttribute('aria-label'),'New terminal on devbox');
      // Scripted selection has no native focus scroll. The active end of
      // the strip must be visible before the first resize delivery.
      for (const id of [TERM_LOCAL,last]) {
        const visible=await p.evaluate(id=>{
          document.querySelector('.tab[data-id="'+id+'"]').click();
          return new Promise(resolve=>requestAnimationFrame(()=>{
            const strip=document.querySelector('.pane.focus .tab-strip');
            const view=strip.getBoundingClientRect(), selected=strip.querySelector('.tabw.on');
            const box=selected.getBoundingClientRect();
            resolve(selected.querySelector('.tab').dataset.id===id &&
              box.left>=view.left-1 && box.right<=view.right+1);
          }));
        },id);
        assert(visible,'Selected tab revealed before the first paint');
      }
      // A route received through layout must update the composer as
      // well as the strip, without stealing the draft text.
      const text=await prompt.inputValue();
      const {LOCAL_TARGET}=require('./remote-r3-check.cjs');
      await p.evaluate(({project,id,target})=>{
        const checkout=__ws.records.projects.get(project).folder;
        __ws.setLayout(project,l=>({...l,places:{...l.places,[id]:{target,project_id:project,checkout}}}));
      },{project:PROJ_ID,id:last,target:LOCAL_TARGET});
      assert.equal(await add.getAttribute('aria-label'),'New terminal on This computer');
      assert.equal(await p.locator('.draft-head .machine-name').innerText(),'This computer');
      assert.equal(await prompt.inputValue(),text);

      // An inactive title must relinquish its notice even when neither
      // the title's text nor the terminal's own selection changes.
      const dock=tab(TERM_LOCAL).locator('..').locator('.tab-dock');
      await p.evaluate(id=>{ __ws.ui.full.set(id,'limit'); __ws.redraw(); },TERM_LOCAL);
      assert.equal(await dock.count(),1);
      await p.evaluate(([terminal,id])=>{
        __ws.ui.full.delete(terminal);
        document.querySelector('.tab[data-id="'+id+'"]').click();
      },[TERM_LOCAL,draft]);
      assert.equal(await dock.count(),0,'Removed notice left in a reused title');
      // Selection plus another layout edit must not take the tab-only path.
      await p.evaluate(([project,id,terminal])=>{
        __ws.setLayout(project,l=>({...__ws.L.open(l,id),sizes:{...l.sizes,[terminal]:21}}));
      },[PROJ_ID,last,TERM_LOCAL]);
      assert.equal(await p.evaluate(t=>__ws.engines.get(t).size,TERM_LOCAL),21);
      assert.equal(await prompt.inputValue(),text);
      // A settings change has to fit the new font in the same commit.
      // An unrelated subsequent redraw must leave its bearings untouched.
      for (const size of ['large','small','default']) {
        const [first,again]=await p.evaluate(async patch=>{
          const ink=()=>document.querySelector('.draft-address .choice-name').style.cssText;
          await __ws.call('put',{c:'prefs',id:'text_size',patch});
          await new Promise(requestAnimationFrame);
          const first=ink();
          __ws.redraw();
          await new Promise(requestAnimationFrame);
          return [first,ink()];
        },size);
        assert.match(first,/--ink-before/);
        assert.equal(first,again,'First '+size+' key fit');
      }
    }
    const {rows,observed}=await p.evaluate(()=>({rows:speed.rows,observed:speed.observed}));
    if (finish) await finish(rows);
    assert.deepEqual(p.errors,[]);
    const stats={rows,observed,...await p.evaluate(()=>({calls,answers})),heap:cdp?(after-before)/20:undefined};
    if (!check && !series) {
      fs.writeFileSync(path.join(out,suite+'-'+tag+'.json'),JSON.stringify(stats));
      report(stats);
    }
    return stats;
  } catch(e) {
    if (p) console.error(p.errors,await p.evaluate(()=>[document.body.innerText.slice(-340),speed.rows.at(-1)]).catch(()=>null));
    throw e;
  } finally { clearTimeout(deadline); await browser.close(); await server?.close(); }
}

function report(first,others=[]) {
  const {rows}=first;
  const samples=[first,...others];
  const median=values=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const groups = new Map();
  for (const row of rows) {
    if (!groups.has(row.name)) groups.set(row.name,[]);
    groups.get(row.name).push(row);
  }
  const table = [];
  for (const [scene,group] of groups) {
    const q=(fn,p=1)=>median(samples.map(sample=>{
      const g=sample.rows.filter(r=>r.name===scene);
      return g.map(fn).sort((a,b)=>a-b)[Math.ceil(g.length*p)-1];
    }));
    const col=(key,p)=>q(r=>r[key],p)?.toFixed(2) ?? '-';
    table.push({scene,n:group.length,'work p50':col('work',.5),'work p99':col('work',.99),
      'handler p99':col('handler',.99),'frame ms':q(r=>r.completeMs??r.elapsed,.99).toFixed(1),task:col('maxTask'),
      ...(group[0].layout===undefined ? {'geometry reads':q(r=>r.geometryReads),'style reads':q(r=>r.styleReads)} :
        {layout:q(r=>r.layout),window:q(r=>r.windowLayouts),style:q(r=>r.style)}),
      renders:q(r=>r.components),shifts:q(r=>r.shifts??0),enter:q(r=>Math.max(0,...(r.transitions??[]).map(t=>t[1]))),reads:q(r=>r.storage),tide:col('tide'),sizes:q(r=>r.fields),rAF:q(r=>r.raf),timers:q(r=>r.timer)});
  }
  console.log(tag,'median of',samples.length,'runs, ms, p99 and maxima. Frame includes vsync. Work = renderer tasks in sample, including instrumentation.');
  console.table(table);
  for (const name of ['host.sandbox_runtime','host.sandbox_signins','agents.detect']) {
    const probes=samples.map(s=>s.answers.filter(a=>a[0]===name));
    console.log(name,median(probes.map(g=>g.length)),'replies, first fixture bridge ms',median(probes.map(g=>g[0]?.[1]))?.toFixed(2)??'-');
  }
  console.log('Heap bytes/draft:',median(samples.map(r=>r.heap)) ?? 'unsupported',
    'Long tasks observed:',median(samples.map(r=>r.observed.length)));
}
module.exports={run};
if (require.main===module) (async()=>{
  const all=process.argv.includes('--all');
  const count=Number(process.argv.find(arg=>arg.startsWith('--repeat='))?.split('=')[1]??1);
  assert(Number.isInteger(count) && count>0,'Expected a positive repetition count');
  if (!all && count===1) {
    await run();
    if (suite==='hover') await run(false,'machines');
    return;
  }
  const parts=all?['composer','conditions','hover','machines']:suite==='hover'?['hover','machines']:[suite];
  const samples=[];
  for (let i=0;i<count;i++) {
    const sample={rows:[],observed:[],answers:[]};
    for (const part of parts) {
      const data=await run(false,part,true);
      fs.writeFileSync(path.join(out,part+'-'+tag+'-'+(i+1)+'.json'),JSON.stringify(data));
      for (const r of data.rows) {
        r.name=part+'/'+r.name;
        sample.rows.push(r);
      }
      sample.observed.push(...data.observed);
      sample.answers.push(...data.answers);
      if (data.heap!==undefined) sample.heap=data.heap;
    }
    samples.push(sample);
  }
  report(samples[0],samples.slice(1));
})().catch(e=>{console.error(e);process.exitCode=1;});
