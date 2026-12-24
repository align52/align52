// Extra scenes run against the same built window and bridge as composer-speed.
const assert = require('node:assert/strict');
const menu = '[data-picker]:popover-open [role^=menuitem]';
const button = (p,name)=>p.getByRole('button',{name,exact:true});
const keys = '.draft-address button,.composer-foot button';
const {agentKey,agentNames} = require('./composer-foot.cjs');
const five = ['Claude Code','Codex','OpenCode','Antigravity','Pi'];
const tabs = '.tabw';
const editor = '.new-composer textarea';

// Ten adjacent entries. Reverse at ends on controls with fewer stops.
// Start at pointerover, before pointermove handlers or the browser's style pass.
// Record actual CSS transitions including those on pseudos and children.
// Reading their definitions after the frame avoids forcing a layout in it.
async function sweep({p,settle,action,check,cdp,controls},name,selector,resume) {
  await settle(p);
  const pts=await p.evaluate(selector=>{
    window.stops=[...document.querySelectorAll(selector)].filter(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    });
    return stops.map(el=>{
      const r=el.getBoundingClientRect();
      return [r.x+r.width/2,r.y+r.height/2];
    });
  },selector);
  assert(pts.length>1,name+' needs neighbours '+selector+' (found '+pts.length+')');
  if (check && cdp) {
    // Match trace backend ids, including pseudo-elements, to the two
    // controls. Descendants supply their ink (marks, dot, label, close key).
    await p.evaluate(()=>stops.forEach((el,i)=>el.dataset.speedIndex=i));
    const {documents,strings}=await cdp.send('DOMSnapshot.captureSnapshot',{computedStyles:[]});
    const {nodes}=documents[0], owner={}, byIndex=[];
    for (let k=0;k<nodes.backendNodeId.length;k++) {
      const attrs=nodes.attributes[k]?.map(i=>strings[i])??[];
      const pos=attrs.indexOf('data-speed-index');
      const index=pos<0 ? byIndex[nodes.parentIndex[k]] : Number(attrs[pos+1]);
      byIndex[k]=index;
      if (index!==undefined) owner[nodes.backendNodeId[k]]=index;
    }
    controls.set(name,owner);
    await p.evaluate(()=>stops.forEach(el=>delete el.dataset.speedIndex));
  }
  let i=0, step=1;
  await p.mouse.move(...pts[i]);
  await settle(p);
  if (resume) await resume();
  for (let n=0;n<10;n++) {
    const [x,y]=pts[i];
    if (!pts[i+step]) step=-step;
    i+=step;
    const [a,b]=pts[i];
    if (n) await p.evaluate(ms=>new Promise(resolve=>setTimeout(resolve,
      Math.max(0,ms+speed.rows.at(-1).at-performance.now()))),Math.hypot(a-x,b-y)/1.5);
    await action(name,'pointerover',()=>p.mouse.move(a,b));
    assert(await p.evaluate(([i,check])=>{
      const row=speed.rows.at(-1), el=stops[i];
      row.enter=i;
      if (check) {
        row.easing=[];
        if (row.name==='records') {
          for (const record of stops) {
            const take=record.querySelector('.pm-take');
            if (!take) continue;
            const visible=record===el || record.matches(':focus-within');
            if (getComputedStyle(take).opacity!==(visible?'1':'0')) throw Error('Wrong Take out action after crossing');
          }
        }
        // Hover paints live on the control, its descendants and their
        // pseudo-elements. Skip the field's focus-only opacity transition.
        for (const node of [el,...el.querySelectorAll('*')]) {
          if (node.closest('.kit-field-remaining')) continue;
          for (const pseudo of [null,'::before','::after']) {
            const style=getComputedStyle(node,pseudo);
            if (pseudo && style.content==='none') continue;
            const durations=style.transitionDuration.split(',').map(parseFloat);
            const delays=style.transitionDelay.split(',').map(parseFloat);
            style.transitionProperty.split(',').forEach((property,k)=>{
              if (property.trim()==='none') return;
              if (durations[k%durations.length]>0 || delays[k%delays.length]>0)
                row.easing.push([node.tagName,pseudo,property,style.transitionDuration,style.transitionDelay]);
            });
          }
        }
      }
      row.transitions=el.getAnimations({subtree:true}).filter(a=>a.transitionProperty)
        .map(a=>[a.transitionProperty,a.effect.getComputedTiming().endTime]);
      row.completeMs=Math.max(row.elapsed,...row.transitions.map(([,ms])=>ms));
      return el.matches(':hover');
    },[i,check]),name+' missed stop '+i);
  }
  await p.mouse.move(0,0);
}

async function hover(ctx) {
  const {p,press,snapshot}=ctx;
  await press('Meta+n');
  await agentKey(p).click();
  await sweep(ctx,'agents',menu);
  await press('Escape');
  await sweep(ctx,'keys',keys);
  await sweep(ctx,'tabs',tabs);
  await sweep(ctx,'sidebar','.side .srow');
  for (const [i,id] of ['claude','codex','opencode','agy','pi'].entries()) {
    await agentKey(p).click();
    await p.locator(menu).nth(i).click();
    const key=button(p,'Model');
    assert(await key.count() && await key.isEnabled(),id+' needs Model');
    await key.click();
    await sweep(ctx,id+' Model',menu);
    if (id==='agy') await snapshot('agy-Model');
    await press('Escape');
    await sweep(ctx,id+' Effort','.effort-cell:not([hidden]),.effort-rider');
    await p.locator('.effort-rider').click();
    await sweep(ctx,id+' levels',menu);
    if (id==='agy') await snapshot('agy-Effort');
    await press('Escape');
  }
  for (const [name,label] of [['rows','Project'],['places','Machine and folder']]) {
    await button(p,label).click();
    await sweep(ctx,name,menu);
    await press('Escape');
  }
}
async function machines(ctx) {
  const {p,press,snapshot}=ctx;
  const {ENV_DEVBOX}=require('./remote-r3-check.cjs');
  await p.locator('.tab[data-id="project"]').click();
  await p.locator('.pb-tile').first().waitFor();
  await sweep(ctx,'tiles','.pb-tile');
  await snapshot('tiles');
  await button(p,'Machines').focus();
  await press('Enter');
  await p.locator('.pm-card').first().waitFor();
  await sweep(ctx,'cards','.pm-card');
  await snapshot('machines');
  await p.locator('.pm-card[data-machine="'+ENV_DEVBOX+'"]').click();
  await p.locator('.pm-record').first().waitFor();
  await sweep(ctx,'records','.pm-record:not(.pm-columns)');
  await snapshot('table');
  await ctx.settle(p);
  for (const label of ['places focus','places interval']) {
    await p.evaluate(async label=>{
      speed.start(label);
      // Include responses and any deferred refresh work.
      if (label.endsWith('interval')) { speed.current.sleep=30000; skipTime(30000); }
      else dispatchEvent(new Event('focus'));
      await new Promise(resolve=>setTimeout(resolve,750));
      speed.stop();
    },label);
  }
}
async function conditions(ctx) {
  const {p,press,settle,action,snapshot}=ctx;
  const {ENV_UBUNTU,ENV_API_DEV,ENV_DEVBOX,PROJ_ID}=require('./remote-r3-check.cjs');
  const prompt=p.locator(editor);
  for (let i=1;i<=10;i++) {
    await action(i===1?'cold':i===10?'tenth':'warm','keydown',()=>press('Meta+n'));
    assert.equal(await agentKey(p).innerText(),'Claude Code');
    await settle(p);
    await p.evaluate(()=>{speed.rows.at(-1).probes={...calls};});
    assert.deepEqual(await agentNames(p),five);
    if (i<10) { await press('Escape'); await prompt.waitFor({state:'detached'}); await settle(p); }
  }
  const away=async ms=>{
    await p.evaluate(()=>{
      dispatchEvent(new Event('blur'));
      Object.defineProperty(document,'hidden',{value:true,configurable:true});
      Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      __fake.emit({do:'where',front:false,window:'workspace'});
    });
    await p.evaluate(ms=>skipTime(ms),ms);
    await settle(p);
    assert.equal(await p.evaluate(()=>document.querySelector('.tide').getAnimations({subtree:true}).length),0);
    await p.evaluate(ms=>speed.sample('return '+ms,()=>{
      const row=speed.current;
      row.listeners=[];
      function measure(key,work) {
        const at=performance.now();
        work();
        row[key]=performance.now()-at;
      }
      delete document.hidden;
      delete document.visibilityState;
      measure('visibility',()=>document.dispatchEvent(new Event('visibilitychange')));
      measure('focus',()=>dispatchEvent(new Event('focus')));
      measure('host',()=>__fake.emit({do:'where',front:true,window:'workspace'}));
    }),ms);
  };
  for (const ms of [30000,600000]) {
    for (const [name,selector] of [['keys',keys],['tabs',tabs],['rows',menu]]) {
      if (name==='rows') await button(p,'Model').click();
      await sweep(ctx,name+' '+ms,selector,()=>away(ms));
      if (name==='rows') await press('Escape');
    }
    await prompt.focus();
    await away(ms);
    await p.evaluate(ms=>speed.type(6,'type '+ms),ms);
    await p.evaluate(()=>speed.rest('deferred',1250));
  }
  await p.evaluate(()=>{
    window.inventory=[...__ws.records.agents.values()];
    __ws.records.agents.clear(); __ws.redraw();
    window.shifts=[];
    if (window.PerformanceObserver?.supportedEntryTypes?.includes('layout-shift'))
      new PerformanceObserver(list=>shifts.push(...list.getEntries().map(e=>e.startTime))).observe({type:'layout-shift'});
    window.arrival=async (name,work)=>{
      const top=()=>document.querySelector('.new-composer textarea').getBoundingClientRect().top;
      const before=top(), n=shifts.length;
      await speed.sample(name,work,3);
      Object.assign(speed.rows.at(-1),{shift:top()-before,shifts:shifts.length-n});
    };
  });
  await settle(p);
  for (const name of ['agents','models','signin']) {
    await p.evaluate(name=>arrival(name,()=>{
      const put=inventory.map(a=>({...a,choices:name==='agents'?undefined:a.choices,signed_in:name==='signin'}));
      __fake.push({t:'change',rev:__fake.nextRev(),sets:[{c:'agents',put}]});
    }),name);
    assert.equal(await agentKey(p).innerText(),'Claude Code');
    await settle(p);
    assert.deepEqual(await agentNames(p),five);
  }
  assert(await p.evaluate(({target,removed,project_id})=>{
    const host=window.__remoteHost;
    window.attempts=[];
    window.removedCalls=0;
    window.__remoteHost=(name,args)=>{
      if (name==='host.environment_connect' && args.target===removed) {
        removedCalls++;
        return Promise.reject(Error('Machine removed'));
      }
      if (name!=='host.environment_connect'||args.target!==target) return host(name,args);
      attempts.push(args.background);
      return new Promise((resolve,reject)=>{
        if (attempts.length===1) setTimeout(()=>resolve({attempt:1}),10000);
        else if (attempts.length===2) setTimeout(()=>reject(Error('Machine unavailable')),250);
        else window.failRetry=()=>reject(Error('Machine unavailable'));
      });
    };
    return __ws.retargetDraft({target:removed,project_id});
  },{target:ENV_API_DEV,removed:ENV_UBUNTU,project_id:PROJ_ID}));
  const back=target=>p.evaluate(place=>__ws.retargetDraft(place),{target,project_id:PROJ_ID});
  await settle(p);
  await snapshot('gone');
  if (ctx.check) assert.equal(await p.evaluate(()=>removedCalls),0,'never dial a removed machine');
  const test=async label=>{
    await prompt.focus();
    await p.evaluate(label=>speed.type(8,'type '+label),label);
    await sweep(ctx,'hover '+label,'.draft-address button');
  };
  await test('removed');
  assert(await back(require('./remote-r3-check.cjs').LOCAL_TARGET));
  await settle(p);
  assert(await back(ENV_API_DEV));
  await p.waitForFunction(()=>attempts.length===1);
  await settle(p);
  await snapshot('pending');
  await test('pending');
  await p.evaluate(()=>arrival('connect reply',()=>{speed.current.sleep=10000; skipTime(10000);}));
  await settle(p);
  await snapshot('connecting');
  // The host ended the first attempt without establishing a page.
  await p.evaluate(t=>__ws.envStore.rollouts.delete(t),ENV_API_DEV);
  assert(await back(require('./remote-r3-check.cjs').LOCAL_TARGET));
  await settle(p);
  assert(await back(ENV_API_DEV));
  await p.waitForFunction(()=>attempts.length===2);
  await p.evaluate(()=>arrival('connect error',()=>{speed.current.sleep=250; skipTime(250);}));
  await settle(p);
  const retry=p.getByRole('button',{name:/^(Check agents again|Connect to api-dev|Read agents on api-dev again)$/});
  await retry.waitFor();
  await snapshot('failed');
  await test('failed');
  await retry.click();
  await p.waitForFunction(()=>attempts.length===3);
  await test('retry');
  await p.evaluate(()=>arrival('retry error',failRetry));
  assert.deepEqual(await p.evaluate(()=>attempts),[true,true,true]);
  await settle(p);
  // Local drafts use the subscription. Visiting an attached machine is
  // where the first explicit detect and its inventory reply occur.
  for (const phase of ['first','repeat']) {
    await p.evaluate(({label,place})=>speed.sample(label,()=>__ws.retargetDraft(place),6),
      {label:'detect '+phase,place:{target:ENV_DEVBOX,project_id:PROJ_ID}});
    await settle(p);
    assert(await back(require('./remote-r3-check.cjs').LOCAL_TARGET));
    await settle(p);
  }
  if (ctx.check) {
    // A different machine can start connecting under an open place menu.
    await p.evaluate(id=>{
      const env=__ws.envStore.environmentById(id);
      Object.assign(env,{state:'offline',offline:true});
      __ws.redraw();
    },ENV_API_DEV);
    await button(p,'Machine and folder').click();
    const status=p.locator('.places-menu [aria-label="api-dev"] .place-heading small');
    await p.waitForFunction(()=>attempts.length===4);
    assert.equal(await status.innerText(),'Connecting');
    await p.evaluate(()=>failRetry());
    await p.locator('.places-menu .machine-reason').waitFor();
    assert.equal(await status.innerText(),'Offline');
    await p.evaluate(id=>__ws.envStore.beginConnect(id,'another-attempt'),ENV_API_DEV);
    assert.equal(await status.innerText(),'Connecting');
    await press('Escape');
    // Without a session title, a late agent name belongs to its tab and
    // sidebar row too. It must not depend on a second records transaction.
    const {TERM_LOCAL}=require('./remote-r3-check.cjs');
    await p.evaluate(t=>{
      const row=[...__ws.records.sessions.values()].find(s=>s.terminal_id===t);
      row.name='';
      __ws.records.agents.delete(row.agent);
      __ws.redraw();
    },TERM_LOCAL);
    const title=p.locator('.tab[data-id="'+TERM_LOCAL+'"]');
    const close=p.locator('.srow[data-id="'+TERM_LOCAL+'"] .x').first();
    assert.match(await title.getAttribute('title'),/^claude\n/);
    await p.evaluate(()=>__fake.push({t:'change',rev:__fake.nextRev(),sets:[
      {c:'agents',put:[inventory.find(a=>a.id==='claude')]}
    ]}));
    assert.match(await title.getAttribute('title'),/^Claude Code\n/);
    assert.equal(await close.getAttribute('aria-label'),'Close Claude Code');
  }
}
module.exports={conditions,hover,machines};
