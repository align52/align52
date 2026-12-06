// node scripts/site-motion-sheets.cjs OUTPUT_DIRECTORY
// Compare the published 4.0 fixture with the old page, using real shader frames at driven times.
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { installClock, settle, step } = require('./site-motion-clock.cjs');
const reference = '351c95dc';
const repo = path.resolve(__dirname,'..');
const output = process.argv[2];
const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png'};
const rows = [
  ['Passage', '#stage', '#stage'],
  ['Header A', '#brand', '#brand'],
  ['Woven horizon', '#agents .band', '.horizon .band'],
  ['Board', '.s-plan', '#board figure'],
  ['Terminal', '.s-plan .term', '#page-example'],
  ['Sketch', '.s-holds', '.drawing figure'],
  ['Compose', '.s-yours', '.handoff'],
  ['Token stacks', '.s-stats', '#stats picture'],
  ['Session lanes', '.s-stats', '#stats picture'],
  ['Agent names', '.marquee', '.makers'],
  ['Footer', '#ident', '#ident'],
];
function magick(args) { execFileSync('magick',args,{stdio:'pipe'}); }
async function capture(browser,width,height,temp,old) {
  const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:2});
  const errors = [];
  page.on('pageerror',e=>errors.push(e.message));
  const prefix = 'https://site.test/';
  const source = old?'old':'new';
  try {
    await page.route('**/*',async route=>{
      const url = new URL(route.request().url());
      if (url.origin!=='https://site.test') return route.abort();
      const name = url.pathname.slice(1)||'index.html';
      try {
        const body = old ? execFileSync('git',['show',reference+':site/'+name],{cwd:repo,maxBuffer:16000000})
          : await fs.readFile(path.join(repo,'build/pages',name));
        await route.fulfill({body,contentType:mime[path.extname(name)]});
      } catch { await route.fulfill({status:404}); }
    });
    await page.addInitScript(installClock);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Animation.enable');
    await cdp.send('Animation.setPlaybackRate',{playbackRate:0});
    async function go() {
      await page.goto(prefix);
      await page.evaluate(async () => {
        document.documentElement.style.scrollBehavior='auto';
        for(const img of document.images) img.loading='eager';
        await Promise.all([...document.images].map(img=>img.decode()));
      });
      await settle(page);
    }
    await go();
    await page.waitForFunction(()=>window.A52Engine,undefined,{polling:100});
    if (await page.locator('html.nogl').count()) throw Error('A WebGL2 context is required for the identity comparison');
    for (const [i,[name,prev,current]] of rows.entries()) {
      // Reset the once-on-arrival state for each independent sequence.
      if (i>0) await go();
      const selector = old?prev:current;
      const element = page.locator(selector).first();
      let focus = element;
      if (!old && name==='Board' && width<700) focus = page.locator('#board picture');
      if (!old && name==='Compose') focus = page.locator('.handoff picture');
      if (!old && name.includes('lanes')) {
        await element.evaluate(el=>el.scrollIntoView({block:'end'})); await settle(page);
        focus = page.locator('[data-fill="lane"] + span').nth(2);
      }
      if (!old && name==='Token stacks') {
        await element.evaluate(el=>el.scrollIntoView({block:'center'})); await settle(page);
        focus = page.locator('[data-fill="stacks"] + span');
      }
      if (name!=='Passage' && name!=='Header A') await focus.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      if (name==='Header A') {
        await page.evaluate(()=>scrollTo(0,0)); await settle(page);
        await element.dispatchEvent('pointerenter');
      }
      await settle(page);
      if (name==='Woven horizon') await page.evaluate(()=>{for(let n=0;n<21;n++) motionClock.step(40);});
      let elapsed=0;
      for (let k=0;k<3;k++) {
        const ms = [0,name==='Footer'?680:name==='Header A'?950:name==='Board'?520:1050,2600][k];
        if (name==='Passage' || name==='Header A' && !k) {
          const s = name==='Passage'?[0,.54,.93][k]:0;
          await page.evaluate(s=>scrollTo(0,s*(document.querySelector('#passage').offsetHeight-innerHeight)),s);
          await settle(page);
          if (name==='Passage') await page.evaluate(()=>{for(let n=0;n<21;n++) motionClock.step(40);});
        } else if (!old && name==='Terminal') {
          await page.locator('#page-example pre').evaluate((el,p)=>{
            const r=el.getBoundingClientRect();
            scrollTo(0,scrollY+r.top-innerHeight*.82+p*Math.min(innerHeight*.58,r.height*.65));
          },[.09,.52,1.02][k]);
          await settle(page);
        } else {
          if (!old && name==='Board' && k===2) {
            await page.locator('.board-command').evaluate(el=>el.scrollIntoView({block:'center'})); await settle(page);
          }
          await step(page,ms-elapsed); elapsed=ms;
        }
        // CSS entrances in the reference are independent of its RAF clock.
        await page.evaluate(({ms,marquee})=>{
          document.getAnimations().forEach(a=>{
            a.pause(); a.currentTime=marquee?ms*12:ms;
          });
        },{ms,marquee:name==='Agent names'});
        await page.evaluate(()=>motionClock.flush());
        const rect = await element.evaluate((el,{name,old})=>{
          const r=el.getBoundingClientRect();
          let x=r.left+scrollX,y=r.top+scrollY,w=r.width,h=r.height;
          if (!old && (name==='Token stacks'||name==='Session lanes')) {
            const g=motionGeometry[innerWidth<=700?'stats-narrow':'stats'];
            const first=name==='Token stacks'?g.stacks:g.lanes[0];
            const last=name==='Token stacks'?g.stacks:g.lanes.at(-1);
            y += (first[1]-64)*r.height/g.height;
            h=(last[1]+last[3]-first[1]+98)*r.height/g.height;
          }
          if(name==='Header A'){ x-=8;y-=10;w+=16;h+=20; }
          if(name==='Footer'){ y-=8;h+=16; }
          return {x:Math.max(0,x),y:Math.max(0,y),width:Math.min(w,innerWidth),height:h,scale:1};
        },{name,old});
        // A CDP clip with captureBeyondViewport changes the layout viewport in
        // Chromium. Capture full real viewports and crop their pixels afterward.
        const origin = await page.evaluate(()=>scrollY);
        const chunks = [];
        const file = path.join(temp,source+'-'+i+'-'+k+'.png');
        for (let offset=0;offset<Math.round(rect.height);) {
          const y = Math.round(rect.y) + offset;
          const scroll = await page.evaluate(({y,name})=>{
            if (!['Passage','Header A'].includes(name)) scrollTo({top:y-66,behavior:'instant'});
            return scrollY;
          },{y,name});
          await page.evaluate(()=>motionClock.flush());
          const heightHere = Math.min(Math.round(rect.height)-offset,height-(y-scroll));
          if (heightHere<1) throw Error('Cannot capture '+name+' at '+y);
          const shot = await page.screenshot({scale:'device'});
          if (shot.readUInt32BE(16)!==width*2) throw Error('Expected a 2x viewport');
          const full = path.join(temp,'viewport.png'), chunk=path.join(temp,'slice-'+chunks.length+'.png');
          await fs.writeFile(full,shot);
          magick([full,'-crop',Math.round(rect.width)*2+'x'+heightHere*2+'+'+Math.round(rect.x)*2+'+'+Math.round(y-scroll)*2,
            '+repage',chunk]);
          chunks.push(chunk); offset+=heightHere;
        }
        magick([...chunks,'-append',file]);
        await page.evaluate(y=>scrollTo({top:y,behavior:'instant'}),origin);
        await settle(page);
      }
    }
    if(errors.length) throw Error(errors.join('\n'));
  } finally { await page.close(); }
}
async function main() {
  if (!output) throw Error('Supply the contact sheet directory');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'align52-motion-'));
  let browser;
  try {
    await fs.mkdir(output,{recursive:true});
    browser=await chromium.launch({args:['--use-gl=angle','--use-angle=metal']});
    for(const [w,h] of [[1440,900],[1024,768],[390,844]]) {
      for (const old of [true,false]) await capture(browser,w,h,temp,old);
      const strips=[];
      for (const [i,[name]] of rows.entries()) {
        const files=[];
        for(const version of ['old','new']) for(let k=0;k<3;k++) {
          const f=path.join(temp,version+'-'+i+'-'+k+'.png');
          files.push('(',f,'-resize','470x285','-background','#08090a','-gravity','center','-extent','482x299',')');
        }
        const file=path.join(temp,'row-'+i+'.png');
        magick([...files,'+append','-gravity','NorthWest','-background','#24262a','-splice','0x34','-fill','white',
          '-font','/System/Library/Fonts/Supplemental/Arial.ttf','-pointsize','19','-annotate','+14+5',name,file]);
        strips.push(file);
      }
      const title=reference+'     start  /  middle  /  end';
      magick([...strips,'-append','-background','#101113','-gravity','NorthWest','-splice','0x54',
        '-font','/System/Library/Fonts/Supplemental/Arial.ttf','-pointsize','24','-fill','white','-annotate','+14+12',title,
        '-annotate','+1460+12','Align52 4.0     start  /  middle  /  end     '+w+' px',
        path.join(output,'motion-comparison-'+w+'.jpg')]);
      console.log('Recorded '+w+' px');
    }
  } finally { await browser?.close(); await fs.rm(temp,{recursive:true,force:true}); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
