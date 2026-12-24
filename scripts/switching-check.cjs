// node scripts/switching-check.cjs --chromium
const assert=require('node:assert/strict');
const {suite,pass,shot,at,tab,TERM_LOCAL,ENV_DEVBOX}=require('./fixtures/machine-window.cjs');
const {ENV_TEST_RUN,LOCAL_TARGET,ENV_UBUNTU,ENV_API_DEV}=require('./remote-r3-check.cjs');
const {id,BENCH,owner}=require('./fixtures/places.cjs');
const key='.place-key', menu='.places-menu';
const hello=id(204), frame=id(202), bash=id(205), upgrade=id(206);
const machine=p=>p.locator(key+' .machine').innerText();
const go=(p,name)=>p.keyboard.press(name);
const focusKey=p=>p.waitForFunction(()=>document.activeElement?.matches('.place-key'));
const head=(p,name)=>shot(p,name,'.main',{width:336,height:38});
const checkTarget=async(p,target)=>p.waitForFunction(t=>__ws.placeInFocus().target===t,target);
const noLaunch=async p=>assert.deepEqual(await p.evaluate(()=>[...starts,...__fake.sizes.filter(s=>s.start)]),[]);

async function overlap(p,selector,draft,width,how) {
  const button=p.locator(selector), list=p.locator('[data-picker]:popover-open');
  await button.focus();
  await p.evaluate(draft=>{
    const nodes=['.bar','.pane.focus .tab-strip','.pane.focus',...(draft?['.pane.focus .new-composer','.pane.focus .draft-body','.pane.focus textarea']:[])];
    window.menuFrames=[];
    const frame=()=>{
      menuFrames.push(nodes.map(s=>{
        const {x,y,width,height}=document.querySelector(s).getBoundingClientRect();
        return [s,x,y,width,height];
      }));
      window.watchingMenu=requestAnimationFrame(frame);
    };
    frame();
  },draft);
  await go(p,'Enter');
  await list.waitFor();
  const box=await list.boundingBox(), pane=await p.locator('.pane.focus').boundingBox();
  assert.ok(box.y<pane.y+pane.height && box.y+box.height>pane.y && box.x<pane.x+pane.width && box.x+box.width>pane.x,JSON.stringify({box,pane}));
  assert.ok(box.x>=0 && box.x+box.width<=width && box.y>=0 && box.y+box.height<=p.viewportSize().height,JSON.stringify(box));
  if (selector===key) {
    await go(p,'u');
    await list.locator('[aria-label^="Ubuntu,"]:focus').waitFor();
    await go(p,'End');
    if (width===760) assert.ok(await list.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollTop>0));
  }
  if (how==='outside') await p.mouse.click(pane.x+pane.width-10,pane.y+pane.height-15);
  else {
    if (draft && selector===key) {
      require('node:fs').mkdirSync('output/add-machine',{recursive:true});
      await p.locator('.main').screenshot({animations:'disabled',path:'output/add-machine/overlay-'+width+'.png'});
    }
    await go(p,'Escape');
  }
  await list.waitFor({state:'detached'});
  await p.waitForFunction(s=>document.activeElement?.matches(s),selector);
  const frames=await p.evaluate(async()=>{
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
    cancelAnimationFrame(watchingMenu);
    return menuFrames;
  });
  assert.ok(frames.length>2);
  for (const rects of frames) assert.deepEqual(rects,frames[0],selector+' '+how+' '+width);
}
suite(async visit=>{
  await visit('many',async p=>{
    await p.locator(tab(TERM_LOCAL)).click();
    // The terminal takes the keyboard a moment after its tab, in WebKit later than the next step here.
    await p.waitForFunction(()=>document.activeElement?.closest('.xterm'));
    await overlap(p,key,false,1180,'escape');
    await go(p,'Meta+n');
    await p.locator('.new-composer textarea').waitFor();
    for(const width of [1560,1000,760,420,360,320]) {
      await p.setViewportSize({width,height:width===760?320:640});
      await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      assert.ok(await p.locator(key).evaluate(key=>{
        const bounds=key.getBoundingClientRect(), machine=key.querySelector('.machine').getBoundingClientRect();
        return machine.left>=bounds.left && machine.right<=bounds.right &&
          bounds.right<=document.querySelector('.bar-r').getBoundingClientRect().left;
      }),'the machine stays inside its key at '+width);
      for(const selector of [key,'.draft-address [aria-label=Project]'])
        for(const how of ['escape','outside']) await overlap(p,selector,true,width,how);
    }
    pass('head menus overlay a fixed strip, pane and draft and restore focus');
  });
  await visit('work',async p=>{
    await p.locator(tab(TERM_LOCAL)).click();
    await p.mouse.move(0,0);
    await p.evaluate(([target,hello,frame])=>{
      const {ui,layout,setLayout,L,envStore}=__ws;
      const l=structuredClone(layout(ui.view));
      envStore.tabTarget.set(hello,target);
      l.tree.tabs=l.tree.tabs.map(t=>t===frame?hello:t);
      l.background.push(frame);
      setLayout(ui.view,L.normalize(l));
    },[ENV_DEVBOX,hello,frame]);
    await head(p,'prior');
    await p.locator(key).hover();
    await shot(p,'route','.main',{width:608,height:232});
    await p.locator(key).click();
    const list=p.locator(menu);
    await list.waitFor();
    assert.deepEqual(await list.locator('.place-heading').allTextContents(),['This computer','devbox']);
    assert.deepEqual(await list.locator('.path').allInnerTexts(),['~/projects/tapped','~/projects/tapped','~/experiments/tapped-bench','Sandbox']);
    assert.deepEqual(await list.locator('.place-marks').evaluateAll(rows=>rows.map(r=>r.childElementCount)),[2,1,0,1]);
    assert.deepEqual(await list.locator('.place-steps button').allTextContents(),['Next machine⌘J','Previous⇧⌘J']);
    assert.equal(await list.locator('button[aria-checked=true]:focus').count(),1);
    const size=await list.boundingBox();
    await shot(p,'choices',menu);
    await go(p,'ArrowDown');
    await go(p,'ArrowDown');
    assert.deepEqual(await list.boundingBox(),size);
    await go(p,'Enter');
    await p.locator('.tabw.on.new-tab').waitFor();
    assert.equal(await p.evaluate(()=>__ws.placeInFocus().project_id),BENCH);
    await focusKey(p);
    await go(p,'Space');
    await go(p,'ArrowUp');
    await go(p,'Escape');
    await focusKey(p);
    const prompt=p.locator('.pane.focus .new-composer textarea');
    await prompt.fill('Keep this draft');
    await p.locator(key).click();
    await go(p,'ArrowUp');
    await go(p,'Enter');
    await focusKey(p);
    await p.waitForFunction(id=>__ws.placeInFocus().project_id===id,owner.project_id);
    await go(p,'Meta+j');
    await checkTarget(p,LOCAL_TARGET);
    await go(p,'Meta+Shift+j');
    await checkTarget(p,ENV_DEVBOX);
    assert.equal(await prompt.inputValue(),'Keep this draft');
    await prompt.press('Escape');
    await prompt.waitFor({state:'detached'});
    await p.locator(tab(TERM_LOCAL)).click();
    await p.locator(key).click();
    await go(p,'ArrowDown');
    await go(p,'Enter');
    await at(p,hello);
    await focusKey(p);
    await go(p,'Enter');
    await p.locator('.place-steps button').first().click();
    await at(p,TERM_LOCAL);
    await focusKey(p);
    await go(p,'Enter');
    await list.locator('button[aria-checked=true]:focus').waitFor();
    await go(p,'End');
    await list.locator('.place-steps button:last-child:focus').waitFor();
    await go(p,'Enter');
    await at(p,hello);
    await focusKey(p);
    await noLaunch(p);
    pass('grouped list, current check, fixed size, arrow keys, Escape, return focus and empty choice');
  },{width:880,configure({local,dev}){
    dev.terminals=dev.terminals.filter(t=>t.id!==bash);
    dev.layouts=dev.layouts.filter(l=>l.id!==BENCH);
    local.screens[TERM_LOCAL]=local.screens[TERM_LOCAL].split('\n').filter((_,i)=>i>=2 && (i<7 || i>9)).join('\n');
  }});
  await visit('work',async p=>{
    await p.locator(tab(TERM_LOCAL)).click();
    await p.mouse.move(0,0);
    // Pause from the definition, set a still explicitly and let the actual end event retire it.
    await p.addStyleTag({content:'.place-key [data-work=shimmer],.place-key [data-work=shimmer]::before{animation-play-state:paused!important}'});
    await p.evaluate(()=>{
      window.passes=0;
      document.addEventListener('animationstart',e=>{
        if(e.animationName==='craft-glint' && e.target.closest('.place-key')) window.passes++;
      });
    });
    await go(p,'Meta+j');
    await at(p,hello);
    const light=p.locator('.place-key .craft-shimmer');
    await light.waitFor();
    const definitions=await light.evaluate(el=>el.getAnimations({subtree:true}).map(a=>{
      const {duration,iterations}=a.effect.getTiming();
      a.currentTime=duration/2;
      return [a.animationName,iterations,duration];
    }));
    assert.deepEqual(definitions,[['craft-glint',1,420],['craft-glint-text',1,420]]);
    await head(p,'glint');
    await light.evaluate(el=>el.getAnimations({subtree:true}).forEach(a=>a.finish()));
    await light.waitFor({state:'detached'});
    await head(p,'rest');
    assert.equal(await p.evaluate(()=>passes),1);
    await p.locator(key).click();
    await p.locator(menu+' button[aria-label$="/tapped-bench"]').click();
    await at(p,bash);
    await p.locator(key).click();
    await p.locator(menu+' button[aria-label="devbox, Sandbox, try upgrade"]').click();
    await at(p,upgrade);
    await checkTarget(p,ENV_TEST_RUN);
    assert.equal(await machine(p),'devbox');
    assert.equal(await p.locator(key+' .path').innerText(),'Sandbox');
    assert.equal(await light.count(),0);
    assert.equal(await p.evaluate(()=>passes),1);
    await p.locator(tab(TERM_LOCAL)).click();
    await light.waitFor();
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.locator(tab(frame)).click();
    await go(p,'Meta+Shift+j');
    await at(p,upgrade);
    await go(p,'Meta+j');
    await at(p,frame);
    assert.equal(await light.count(),0);
    await noLaunch(p);
    pass('one finite text sweep for shortcut or tab, none within a machine or under reduced motion, restores last sandbox');
  });
  await visit('work',async p=>{
    await p.locator(key).click();
    await p.locator(menu+' button[aria-label$="/tapped-bench"]').click();
    await at(p,bash);
    await go(p,'Meta+d');
    await p.waitForFunction(()=>starts.length===1);
    assert.deepEqual(await p.evaluate(()=>starts[0]),{target:ENV_DEVBOX,project:BENCH});
    assert.equal(await p.locator('.pane').count(),2);
    pass('a split beside the selected session keeps its machine and folder');
  });
  for (const windows of [false,true]) await visit('many',async p=>{
    const next=windows?'Control+Shift+j':'Meta+j', back=windows?'Control+Shift+h':'Meta+Shift+j';
    await p.locator(tab(TERM_LOCAL)).click();
    await p.locator(key).click();
    assert.deepEqual(await p.locator('.place-steps kbd').allTextContents(),windows?['Ctrl+Shift+J','Ctrl+Shift+H']:['⌘J','⇧⌘J']);
    await go(p,'Escape');
    for (const target of [ENV_API_DEV,ENV_UBUNTU,ENV_DEVBOX,LOCAL_TARGET]) {
      await go(p,back);
      await checkTarget(p,target);
    }
    for (const target of [ENV_DEVBOX,ENV_UBUNTU,ENV_API_DEV,LOCAL_TARGET]) {
      await go(p,next);
      await checkTarget(p,target);
    }
    await noLaunch(p);
    pass((windows?'Windows/Linux':'Mac')+' step order, empty machines, wrap both ways');
  },{system:windows?'windows':undefined});
  await visit('long',async p=>{
    await p.locator(key).click();
    await p.locator(menu+' button[aria-label$="/tapped-bench"]').click();
    await at(p,bash);
    assert.equal(await machine(p),'benchmarkbox');
    assert.match(await p.locator(key+' .path').innerText(),/tapped-bench$/);
    await p.locator(key).click();
    assert.match(await p.locator(menu+' button[aria-checked=true] .path').innerText(),/tapped-bench$/);
    await p.evaluate(()=>__placesFixture.lose());
    await p.locator('.place-heading small').waitFor();
    assert.equal(await p.locator('.place-heading small').innerText(),'Reconnecting');
    assert(await p.locator('.place-key,.places-menu,.places-menu button').evaluateAll(els=>els.every(e=>e.scrollWidth<=e.clientWidth+1)));
    await shot(p,'switching-long','.main',{height:320},null);
    await go(p,'Escape');
    await noLaunch(p);
    pass('760px, long folder, full machine name, outage while open');
  },{width:760});
  for (const scene of ['empty','one']) await visit(scene,async p=>{
    assert.equal(await p.locator(key).count(),0);
    await go(p,'Meta+j');
    await noLaunch(p);
  });
  pass('one or zero places, no switcher or accidental starts');
}).catch(e=>{console.error(e);process.exitCode=1;});
