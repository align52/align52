// node scripts/site-identity-sheets.cjs <directory> after scripts/build-site.py
// Both controllers receive the same scroll offsets, input events and frame times.
const { chromium } = require('playwright');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {installClock,settle,step} = require('./site-motion-clock.cjs');

const repo = path.resolve(__dirname,'..');
const reference = '351c95dc';
const viewports = [[1440,900],[1024,768],[390,844]];
const positions = [0,.16,.38,.52,.62,.7,.85,.925,.975,1,1.08,1.18,1.24];
const letterRows = [
  ['First screen','h1','h1'], ['Board','#plan h2','#board h2'],
  ['Agents','#agents h2','#terminals h2'], ['Feedback','#yours h2','#feedback h2'],
  ['Note in context','.s-yours .edit','.receipt'],
  ['Statistics','#stats h2','#stats h2'], ['Foot','#ident','footer .local'],
];
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.webp':'image/webp','.png':'image/png'};
const magick = args => execFileSync('magick',args,{stdio:'pipe',timeout:30000});
const font = ['-font','/System/Library/Fonts/Supplemental/Arial.ttf'];
const file = (temp,version,width,scene,index) => path.join(temp,[version,width,scene,index].join('-')+'.png');

// Snapshot camera and colour parameters from the actual shader render.
function instrumentEngine() {
  const create = window.A52Engine;
  window.A52Engine = (canvas,options) => {
    const engine = create(canvas,options);
    if (!engine) throw Error('A WebGL2 renderer is required for the identity photographs');
    const render = engine.render;
    engine.render = (p,env) => {
      // Only intermediate, unphotographed frames skip GPU submission.
      const state = window.seeking ? engine.timeline(p,env) : render(p,env);
      if (canvas.id==='gl') window.camera = {p,shift:state.shift,dist:state.dist,
        tanHalfFov:state.th,strands:state.strands,solid:state.solid,cut:env.cut,pix:env.pix};
      if (canvas.id==='gl' && window.sampleInk) {
        // The A and the fibres share a canvas. Measure visible ink before the
        // browser composites the separate heading, cue and header on top.
        const gl=engine.gl, w=canvas.width, h=canvas.height;
        const pixels=new Uint8Array(w*h*4);
        gl.readPixels(0,0,w,h,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        const box=[w,h,-1,-1], face=[w,h,-1,-1];
        for(let y=0;y<h;y+=2) for(let x=0;x<w;x+=2) {
          const i=4*(y*w+x), r=pixels[i], g=pixels[i+1], b=pixels[i+2];
          if (Math.max(r,g,b)<105) continue;
          box[0]=Math.min(box[0],x); box[1]=Math.min(box[1],h-1-y);
          box[2]=Math.max(box[2],x); box[3]=Math.max(box[3],h-1-y);
          if(Math.min(r,g,b)>150 && Math.max(r,g,b)-Math.min(r,g,b)<32) {
            face[0]=Math.min(face[0],x); face[1]=Math.min(face[1],h-1-y);
            face[2]=Math.max(face[2],x); face[3]=Math.max(face[3],h-1-y);
          }
        }
        const css=b=>b[2]<0?null:b.map(n=>n*canvas.clientWidth/w);
        window.ink={light:css(box),neutral:css(face)};
      }
      return state;
    };
    return engine;
  };
}

// Crop the painted viewport without changing the layout viewport for a screenshot.
async function crop(page,output,clip,scale) {
  const shot=path.join(path.dirname(output),'viewport.png');
  await page.screenshot({path:shot,scale:scale===2?'device':'css'});
  const rect=Math.round(clip.width*scale)+'x'+Math.round(clip.height*scale)+'+'+
    Math.round(clip.x*scale)+'+'+Math.round(clip.y*scale);
  magick([shot,'-crop',rect,'+repage',output]);
}

async function capture(browser,temp,version,width,height) {
  const old=version==='old', page=await browser.newPage({viewport:{width,height},deviceScaleFactor:2});
  page.setDefaultTimeout(15000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  try {
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url()), name=url.pathname.slice(1)||'index.html';
      if(url.origin!=='https://align52.test') return route.abort();
      let body=old ? execFileSync('git',['show',reference+':site/'+name],{cwd:repo,maxBuffer:16000000})
        : await fs.readFile(path.join(repo,'build/pages',name));
      if(name==='engine.js') body=body+'\n;('+instrumentEngine.toString()+')();';
      await route.fulfill({body,contentType:types[path.extname(name)]});
    });
    await page.addInitScript(installClock);
    await page.goto('https://align52.test/');
    await page.evaluate(async()=>{
      document.documentElement.style.scrollBehavior='auto';
      for(const img of document.images) img.loading='eager';
      await Promise.all([...document.images].map(img=>img.decode()));
    });
    await settle(page);
    const pin=await page.locator('#passage').evaluate(el=>el.offsetHeight-innerHeight);
    const readings=[];
    for (const [i,fraction] of positions.entries()) {
      await page.evaluate(y=>scrollTo(0,y),Math.round(pin*fraction)); await settle(page);
      await page.evaluate(()=>{
        window.seeking=true;
        for(let i=0;i<60;i++) motionClock.step(17);
        window.seeking=false; window.sampleInk=true; motionClock.step(0); window.sampleInk=false;
        // Freeze unrelated CSS entrances at their resting state.
        for(const a of document.getAnimations()) { a.pause(); a.currentTime=3000; }
      });
      readings.push(await page.evaluate(()=>{
        const bounds=s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height];};
        return {y:scrollY,stage:bounds('#stage'),canvas:bounds('#gl'),title:bounds('#plan h2,#board h2'),
          section:bounds('#plan,#board'),exhibit:bounds('.s-plan,#board figure'),band:bounds('[data-band="1"]'),buffer:[gl.width,gl.height],camera,ink};
      }));
      await page.screenshot({path:file(temp,version,width,'passage',i),scale:'css'});
    }
    await page.evaluate(()=>scrollTo(0,0)); await settle(page);
    const mark=page.locator('#brand'), ident=page.locator('#ident');
    for(const [scene,el,times] of [['header',mark,[0,420,950,1450,1900]],['footer',ident,[0,150,540,1000,1500,2300]]]) {
      if(scene==='header') await mark.dispatchEvent('pointerenter');
      else await ident.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
      await settle(page);
      let elapsed=0;
      for(const [i,t] of times.entries()) {
        await step(page,t-elapsed); elapsed=t;
        await page.evaluate(t=>{
          for(const a of document.getAnimations()) {
            if(a.effect?.target?.closest('#brand')) { a.pause(); a.currentTime=t; }
          }
        },t);
        const box=await el.boundingBox(), pad=scene==='header'?12:5;
        const clip={x:box.x-pad,y:box.y-pad,width:box.width+2*pad,height:box.height+2*pad};
        await crop(page,file(temp,version,width,scene,i),clip,2);
      }
    }
    for(const [i,[label,prev,current]] of letterRows.entries()) {
      const el=page.locator(old?prev:current);
      if(label==='First screen') await page.evaluate(()=>scrollTo(0,0));
      else await el.evaluate(el=>scrollTo(0,scrollY+el.getBoundingClientRect().top-105));
      await settle(page);
      await page.evaluate(()=>{
        window.seeking=true;
        for(let i=0;i<60;i++) motionClock.step(17);
        window.seeking=false; motionClock.step(3000);
        for(const a of document.getAnimations()) { a.pause(); a.currentTime=3000; }
      });
      const b=await el.boundingBox();
      const x=Math.max(0,Math.floor(b.x)-8), y=Math.max(0,Math.floor(b.y)-10);
      await crop(page,file(temp,version,width,'lettering',i),
        {x,y,width:Math.min(756,width-x),height:Math.min(194,height-y)},1);
      if(!old && label!=='Note in context') {
        const lines=await el.evaluate(el=>{
          const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT), byLine=new Map();
          while(walker.nextNode()) {
            const node=walker.currentNode;
            for(const word of node.textContent.matchAll(/\S+/g)){
              const r=document.createRange(); r.setStart(node,word.index); r.setEnd(node,word.index+word[0].length);
              const top=r.getBoundingClientRect().top;
              byLine.set(top,[...(byLine.get(top)||[]),word[0]]);
            }
          }
          return [...byLine.values()].map(words=>words.join(' '));
        });
        console.log(width,label,lines.join(' / '));
        assert.ok(lines.every(line=>line.includes(' ')),label+' has an orphan at '+width);
      }
    }
    assert.deepEqual(errors,[]);
    return readings;
  } finally { await page.close(); }
}

function sheets(temp,output,scene,labels,cellWidth,cellHeight) {
  const all=[];
  for(const [width,height] of viewports) {
    for(const [i,label] of labels.entries()) {
      const row=path.join(temp,'row-'+scene+'-'+width+'-'+i+'.png');
      const pair=['old','new'].flatMap(version=>['(',file(temp,version,width,scene,i),'-resize',cellWidth+'x'+cellHeight,
        '-background','#0a0a0b','-gravity',scene==='lettering'?'NorthWest':'center','-extent',cellWidth+'x'+cellHeight,')']);
      magick([...pair,'+append','-gravity','NorthWest','-background','#22262b','-splice','0x29',
        ...font,'-pointsize','16','-fill','white','-annotate','+8+4',width+' × '+height+'    '+label+'     |     '+reference,
        '-annotate','+'+(cellWidth+8)+'+4','4.0',row]);
      all.push(row);
    }
  }
  magick([...all,'-append','-quality','94',path.join(output,(scene==='lettering'?'lettering':'motion-'+scene)+'.jpg')]);
}

async function main(output) {
  if(!output) throw Error('Supply the contact sheet directory');
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'align52-identity-'));
  let browser;
  try {
    browser=await chromium.launch({args:['--use-gl=angle','--use-angle=metal']});
    await fs.mkdir(output,{recursive:true});
    for(const [width,height] of viewports) {
      const old=await capture(browser,temp,'old',width,height), current=await capture(browser,temp,'new',width,height);
      for(const [i,a] of old.entries()) {
        const b=current[i];
        for(const field of ['y','stage','canvas','buffer']) assert.deepEqual(b[field],a[field]);
        for(const field of ['p','dist','tanHalfFov','solid','strands','cut','pix'])
          assert.ok(Math.abs(a.camera[field]-b.camera[field])<1e-8,'camera '+field+' at '+a.y);
        assert.deepEqual(a.camera.shift,b.camera.shift);
        assert.deepEqual(b.ink.neutral,a.ink.neutral);
        if(i>0) assert.deepEqual(b.ink.light,a.ink.light);
        for(const n of [0,1,2]) assert.ok(Math.abs(a.section[n]-b.section[n])<.05);
        assert.ok(Math.abs(a.exhibit[1]-b.exhibit[1])<.05,'board exhibit entry at '+a.y);
        assert.ok(Math.abs(a.title[1]-b.title[1])<.05);
        assert.ok(Math.abs(a.title[0]-b.title[0])<.05);
        assert.ok(a.band[1]>=height && b.band[1]>=height);
      }
      console.log(width,'old/new ink bounds at rest, tilt, zoom, dither and cut',
        JSON.stringify([0,2,5,7,9].map(i=>[positions[i],old[i].ink,current[i].ink])));
      console.log(width,'release',JSON.stringify(current[9]));
    }
    sheets(temp,output,'passage',positions.map(s=>Math.round(s*100)+'% of pinned travel'),520,252);
    sheets(temp,output,'header',[0,420,950,1450,1900].map(t=>t+' ms'),320,88);
    sheets(temp,output,'footer',[0,150,540,1000,1500,2300].map(t=>t+' ms'),520,110);
    sheets(temp,output,'lettering',letterRows.map(row=>row[0]),756,194);
  } finally { await browser?.close(); await fs.rm(temp,{recursive:true,force:true}); }
}
main(process.argv[2]).catch(e=>{console.error(e);process.exitCode=1;});
