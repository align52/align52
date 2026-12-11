// Follow the published board, terminal, feedback and statistics examples at both picture sizes.
const assert = require('node:assert/strict');
const {installClock,settle,step} = require('./site-motion-clock.cjs');
const { exercise } = require('./verify-pages.cjs');

async function story(browser, url) {
  const page = await browser.newPage({ reducedMotion: 'reduce', deviceScaleFactor: 2 });
  try {
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(url);
      assert.deepEqual(await page.locator('section.chapter').evaluateAll(nodes => nodes.map(n => n.id)),
        ['board', 'terminals', 'feedback', 'stats']);

      for (const [label, id] of [['Live preview', 'server-example'], ['Saved page', 'page-example']]) {
        const button = page.getByRole('button', { name: label, exact: true });
        await button.click();
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#' + id).isVisible(), true);
        assert.equal(await page.locator('#terminals .split:visible').count(), 1);
      }
      const commands = await page.locator('#page-example pre').innerText();
      assert.deepEqual(Array.from(commands.matchAll(/\$ align52 (\S+)/g), m => m[1]), ['show', 'read', 'built', 'still-true']);

      const pictures = await page.locator('main .chapter img').evaluateAll(async images =>
        Promise.all(images.map(async img => {
          img.loading = 'eager';
          await img.decode();
          const source = img.closest('picture')?.querySelector('source');
          const narrow = source && matchMedia(source.media).matches;
          const declared = narrow ? source : img;
          return [new URL(img.currentSrc).pathname.split('/').pop(), img.naturalWidth, img.naturalHeight,
            Number(declared.getAttribute('width')), Number(declared.getAttribute('height'))];
        })));
      const names = ['board', 'page', 'preview', 'sketch', 'note', 'send', 'stats'];
      assert.deepEqual(pictures.map(p => p[0]), names.map(name =>
        name + (width === 390 && name !== 'note' ? '-narrow' : '') + (name === 'board' ? '-built' : '') + '.webp'));
      for (const [name, w, h, declaredW, declaredH] of pictures) {
        assert.deepEqual([w, h], [declaredW, declaredH], name);
      }
    }
  } finally {
    await page.close();
  }
}

function near(actual,expected,tolerance=.001) {
  assert.ok(Math.abs(actual-expected)<=tolerance, `${actual} differs from ${expected}`);
}
function smooth(a,b,x) {
  const u=Math.max(0,Math.min(1,(x-a)/(b-a)));
  return u*u*(3-2*u);
}

// 351c95dc pins the canvas for 420vh. The first section overlaps the departing
// stage by 34vh (22vh on phones), with its heading another 10vh down.
async function passage(page,width,height) {
  const pin = await page.locator('#passage').evaluate(el=>el.offsetHeight-innerHeight);
  near(pin,4.2*height,.51);
  const mark = await page.locator('#stage').boundingBox();
  assert.deepEqual([mark.x,mark.y,mark.width],[0,0,width]);
  near(mark.height,height,.03);
  // A scroll jump also follows the reference easing before it reaches its target.
  await page.evaluate(y=>scrollTo(0,y),Math.round(pin/2)); await settle(page);
  let progress=0;
  for(const ms of [17,33,130,17]) {
    await step(page,ms);
    progress+=(Math.round(pin/2)/pin-progress)*(1-Math.exp(-Math.min(.05,ms/1000)*11));
    near(await page.evaluate(()=>poses.gl.p),1.2*progress);
  }
  for (const fraction of [0,.16,.38,.48,.52,.62,.70,.74,.85,.90,.925,.95,.975,1,1.08,1.18,1.24,.38,0]) {
    const y = Math.round(pin*fraction);
    await page.evaluate(y=>scrollTo({top:y,behavior:'instant'}),y);
    await settle(page);
    await page.evaluate(()=>{for(let i=0;i<60;i++) motionClock.step(17);});
    const {canvas,stage,board,title,exhibit,band,pixels,pose} = await page.evaluate(()=>{
      const box = s => document.querySelector(s).getBoundingClientRect().toJSON();
      return {canvas:box('#gl'),stage:box('#stage'),board:box('#board'),title:box('#board h2'),
        exhibit:box('#board figure'),band:box('.band'),pixels:[gl.width,gl.height],pose:poses.gl};
    });
    near(stage.y,Math.min(0,4.2*height-y),.12);
    assert.deepEqual(canvas,stage);
    near(board.y,(width>860?4.86:4.98)*height-y,.12);
    near(title.y,board.y+.1*height,.05);
    const titleLines = width===390 ? 3 : 2;
    const typeSize = Math.max(22,Math.min(31,width*.0215));
    near(exhibit.y,title.y+titleLines*typeSize*1.22+height*.06,.15);
    assert.ok(band.top>=height,'the separate woven horizon stays outside the intro');
    assert.deepEqual(pixels,[width*2,height*2]);
    if (fraction<=1) {
      const t=Math.min(1,y/pin);
      near(pose.p,t<.7?1.2*t:.84+(t-.7)*.3);
      near(pose.dith,.45*smooth(.48,.62,t)+.55*smooth(.62,.74,t));
      near(pose.pix,smooth(.85,.875,t)+smooth(.90,.925,t)+smooth(.95,.975,t));
      near(pose.cut,.8*smooth(.935,1,t));
      near(pose.layout.size0,width>860?.56:Math.min(.42,.66*width/height/.914));
      assert.equal(pose.layout.sizeHero,pose.layout.size0);
      assert.deepEqual(pose.layout.shiftHero,width>860?[.38,-.01]:[0,-.34]);
    }
  }
}

async function headerMark(page,width) {
  const brand=page.locator('#brand'), mark=page.locator('#markfx');
  const box=await brand.boundingBox();
  near(box.x,Math.max(20,width*.042),.03);
  near(box.y,width===390?23.5:21.5,.03);
  const opacity = () => brand.evaluate(el => {
    const faces=[el.querySelector('.wm-a'),el.querySelector('#markfx')];
    for(const face of faces) face.getAnimations().forEach(a=>a.finish());
    return faces.map(face=>[getComputedStyle(face).opacity,getComputedStyle(face).transitionDuration]);
  });
  for (const trigger of ['focus','pointerenter']) {
    if (trigger==='focus') await brand.focus(); else await brand.dispatchEvent(trigger);
    await settle(page); await step(page,950);
    const mid=await page.evaluate(()=>poses.markfx);
    near(mid.p,.47); near(mid.dith,1); near(mid.pix,1.3);
    near(mid.t,await page.evaluate(()=>performance.now()/1000));
    near(mid.layout.size0,.3966);
    assert.deepEqual(await opacity(),[['0','0.12s'],['1','0.12s']]);
    await brand.dispatchEvent('pointerenter'); await step(page,949);
    assert.equal(await brand.locator('.play').count(),1);
    await step(page,1);
    assert.equal(await brand.locator('.play').count(),0);
    assert.equal(await page.evaluate(()=>poses.markfx.still),true);
    assert.deepEqual(await brand.boundingBox(),box);
    assert.deepEqual(await opacity(),[['1','0.12s'],['0','0.12s']]);
    assert.equal(await mark.evaluate(el=>el.width),width===390?80:100);
  }
  await brand.blur();
}

async function footerLetters(page) {
  const ident=page.locator('#ident');
  // Approach from above. A single intersection below half must leave the face hidden.
  async function reveal(part) {
    await ident.evaluate((el,p)=>{
      const r=el.getBoundingClientRect();
      scrollTo({top:Math.ceil(scrollY+r.y-innerHeight+r.height*p),behavior:'instant'});
    },part);
    await settle(page);
  }
  await reveal(.42);
  assert.equal(await ident.evaluate(el=>el.classList.contains('pre')),true);
  await reveal(.52);
  async function pose(ms) {
    const state=await ident.evaluate(el=>({
      landing:el.querySelector('.gl').style.transform,
      faces:[...el.querySelectorAll('.gl')].flatMap((g,i)=>[...g.querySelectorAll('.fc')].map((face,j)=>{
        const strand=el.querySelectorAll('.st[data-g="'+i+'"]')[j];
        const cut=document.querySelector(strand.getAttribute('mask').slice(4,-1)+' .cut');
        return {i,tone:Number(face.dataset.tone),opacity:Number(face.style.opacity),
          strands:strand.style.display,width:Number(cut.getAttribute('stroke-width')),k:Number(cut.dataset.k)};
      }))
    }));
    near(parseFloat(state.landing.slice(11)),(1-smooth(0,700,ms))*-26,.002);
    assert.equal(state.faces.length,18);
    for(const f of state.faces) {
      const u=(ms-f.i*150-(f.tone?90+f.tone*45:0))/620;
      near(f.opacity,smooth(.76,1,u));
      assert.equal(f.strands,u>0 && u<1?'inline':'none');
      if(u>0 && u<1) near(f.width,Math.max(0,2*(f.k*9-.9-8.9*Math.pow(smooth(0,1,u),1.25))),.006);
    }
  }
  let elapsed=0;
  for(const ms of [0,150,540,700,1200,2299]) {
    await step(page,ms-elapsed); elapsed=ms; await pose(ms);
  }
  await ident.dispatchEvent('pointerenter'); await step(page,1); await pose(2300);
  await ident.dispatchEvent('pointerenter'); await pose(0);
  await step(page,540); await pose(540);
  await reveal(-.5); await step(page,1760); await reveal(.52); await pose(0);
  await step(page,2300); await pose(2300);
}

// The shader implementation is exercised by the photographic comparison. Record its
// inputs here so software-GPU speed cannot change an assertion or the quality tier.
async function motion(browser,url) {
  const page = await browser.newPage({deviceScaleFactor:2});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(installClock);
  await page.route('**/engine.js',route=>route.fulfill({contentType:'text/javascript',body:`
    window.poses = {};
    window.A52Engine = (canvas,options) => ({layout:{...options},resize(w,h){canvas.width=w;canvas.height=h;},setPalette(){},
      palettes(){return [{name:'verdant',css:['rgb(0,200,130)','rgb(10,100,240)','rgb(100,10,250)']}]},
      render(p,env){poses[canvas.id]={p,...env,layout:this.layout}; return {ui:p>.6?0:1};}});
  `}));
  async function center(selector) {
    await page.locator(selector).first().evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    await settle(page);
  }
  try {
    for (const [width,height] of [[1440,900],[1024,768],[390,844]]) {
      await page.setViewportSize({width,height}); await page.goto(url); await settle(page);
      const geometry = () => page.locator('.chapter,.chapter header,.chapter figure,#page-example pre,#ident')
        .evaluateAll(nodes=>nodes.map(el=>[el.offsetTop,el.offsetWidth,el.offsetHeight]));
      const initialGeometry = await geometry();
      await passage(page,width,height);
      await headerMark(page,width);
      await footerLetters(page);
      // The reference scroll sweep already crossed the board’s once-only entrance.
      await page.goto(url); await settle(page);

      await center('.makers');
      const hold = page.locator('.hold');
      await hold.click(); assert.equal(await hold.getAttribute('aria-pressed'),'true');
      assert.equal(await page.locator('.agents').first().evaluate(el=>getComputedStyle(el).animationPlayState),'paused');
      await hold.click(); assert.equal(await hold.getAttribute('aria-pressed'),'false');
      await center('#board picture');
      await step(page,380);
      assert.ok(await page.locator('#board .plate').evaluateAll(nodes=>nodes.some(n=>n.style.maskImage.includes('url'))));
      await center('.board-command'); await step(page,2400);
      assert.equal(await page.locator('.board-command').getAttribute('data-state'),'truth');
      assert.equal(await page.locator('.board-command code span').first().textContent(),'$ align52 built poolside');

      const terminal = page.locator('#page-example pre'), bounds = await terminal.boundingBox();
      for (const [p,state] of [[.45,'draft'],[.69,'truth'],[.84,'changed'],[1,'truth'],[.3,'draft']]) {
        await terminal.evaluate((el,p)=>{
          const r=el.getBoundingClientRect();
          scrollTo(0,scrollY+r.top-innerHeight*.82+p*Math.min(innerHeight*.58,r.height*.65));
        },p);
        await settle(page);
        assert.equal(await page.locator('#page-example').getAttribute('data-state'),state);
        assert.ok(Math.abs((await terminal.boundingBox()).height-bounds.height)<.1,'terminal keeps its height');
        if (p===1) assert.match(await terminal.locator('.command').last().innerText(),/still-true poolside/);
      }
      await center('.drawing picture'); await step(page,500);
      const path=page.locator('.drawing .motion-layers path').first();
      const ink = () => path.evaluate(el=>parseFloat(el.style.strokeDashoffset));
      const drawn = await ink(); assert.ok(drawn>0 && drawn<1);
      await center('#ident'); await step(page,1000); assert.equal(await ink(),drawn);
      await center('.drawing picture'); await step(page,2000); assert.equal(await ink(),0);
      await center('.handoff figure'); await step(page,2600);
      assert.equal(await page.locator('.receipt samp').innerText(),'poolside: Keep the last split visible between sets.');
      assert.equal(await page.locator('.receipt samp').evaluate(el=>el.style.opacity),'1');
      assert.equal(await page.locator('.flight').evaluate(el=>el.style.opacity),'0');
      assert.equal(await page.locator('.handoff .plate').evaluate(el=>el.style.opacity),'0');

      await center('#stats picture');
      for (const kind of ['stacks','lane']) {
        const covers = page.locator('[data-fill="'+kind+'"]');
        assert.equal(await covers.count(),kind==='stacks'?1:6,'one cover for the stacks and one for each of the six running sessions');
        // Each cover's following marker has its own responsive chart bounds.
        for (const cover of await covers.all()) {
          await cover.evaluate(el=>el.nextElementSibling.scrollIntoView({block:'center',behavior:'instant'}));
          await settle(page); await step(page,2000);
          assert.equal(await cover.evaluate(el=>el.hidden),true);
        }
      }
      await center('#ident'); await step(page,2400);
      await page.locator('#ident').dispatchEvent('pointerenter'); await settle(page); await step(page,540);
      assert.ok(await page.locator('#ident .st').evaluateAll(nodes=>nodes.some(n=>n.style.display==='inline')));
      await step(page,2000);
      assert.ok(await page.locator('#ident .fc').evaluateAll(nodes=>nodes.every(n=>n.style.opacity==='1')));
      assert.equal(await page.evaluate(()=>motionClock.pending()),0,'offscreen hero and finished scenes sleep');
      assert.deepEqual(await geometry(),initialGeometry,'scene layout stays fixed throughout the story');
      await page.emulateMedia({reducedMotion:'reduce'}); await settle(page);
      assert.equal(await page.locator('.motion-layers,.flight').count(),0);
      assert.equal(await page.locator('#gl').isVisible(),false);
      await page.emulateMedia({reducedMotion:'no-preference'});
    }
    assert.deepEqual(errors,[]);
  } finally { await page.close(); }
}

exercise(async function siteStory(browser,url) { await story(browser,url); await motion(browser,url); })
  .catch(error => { console.error(error); process.exitCode = 1; });
