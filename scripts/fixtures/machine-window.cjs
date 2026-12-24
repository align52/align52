// The proposal is external to the checkout. Set ALIGN52_MACHINES_PICTURES for paired 2x crops.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const engine = require('../check-browser.cjs');
const {serve, open, workspaceReady, emptyBoard} = require('../motion-pages.cjs');
const {placesFixture} = require('./places.cjs');
const {PROJ_ID, TERM_LOCAL, ENV_DEVBOX, ENV_TEST_RUN} = require('../remote-r3-check.cjs');
const shots = path.resolve('output/shots');
const refs = process.env.ALIGN52_MACHINES_PICTURES;
const pass = name => console.log('PASS', name);

async function shot(p, name, locator, crop, ref = name, referenceCrop) {
  await p.evaluate(()=>document.fonts.ready);
  const clip = {...await p.locator(locator).first().boundingBox(), ...crop};
  const image = await p.screenshot({clip, caret:'hide'});
  const out = path.join(shots,engine.name()+'-'+name);
  fs.writeFileSync(out+'.png',image);
  if (!refs || !ref) return;
  const proposal = fs.readFileSync(path.join(refs,ref+'.png'));
  const pair = await p.evaluate(async ([images,crop])=>{
    const [left,right] = await Promise.all(images.map(async data=>{
      const img = new Image();
      img.src = 'data:image/png;base64,'+data;
      await img.decode();
      return img;
    }));
    const canvas = document.createElement('canvas');
    const w=crop?.width ?? left.width, h=crop?.height ?? left.height;
    canvas.width=w+24+right.width;
    canvas.height=Math.max(h,right.height+16);
    const c=canvas.getContext('2d');
    c.fillStyle='#26272b';
    c.fillRect(0,0,canvas.width,canvas.height);
    c.drawImage(left,0,0,w,h,0,0,w,h);
    c.drawImage(right,w+16,8);
    return canvas.toDataURL().split(',')[1];
  },[[proposal,image].map(b=>b.toString('base64')),referenceCrop]);
  fs.writeFileSync(out+'-2x.png',Buffer.from(pair,'base64'));
}

async function suite(run) {
  fs.mkdirSync(shots,{recursive:true});
  const server=await serve(path.resolve('ui/dist'));
  const browser=await engine.launch({headless:true});
  const visit = async (scene,fn,{width=1180,height=600,system,configure,sideWidth=272}={})=>{
    const projectFixture=Object.assign((...args)=>emptyBoard(...args),{calls:[...emptyBoard.calls,'pages.content']});
    const fixture=placesFixture(scene,{configure,projectFixture});
    fixture.init += ';localStorage.setItem("align52.sideWidth","'+sideWidth+'");';
    const p=await open(browser,{url:server.url,...fixture,viewport:{width,height},dpr:2,system});
    p.setDefaultTimeout(6000);
    try {
      await workspaceReady(p);
      await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
      if (!['empty','one'].includes(scene)) {
        await p.waitForFunction(([dev,box])=>__ws.workspacePlaces().read().machines.length>1 &&
          __ws.records.forTarget(dev).projects.size && __ws.records.forTarget(box).projects.size,[ENV_DEVBOX,ENV_TEST_RUN]);
      }
      await p.evaluate(()=>document.fonts.ready);
      await fn(p);
      assert.deepEqual(p.errors,[]);
    } catch (e) {
      console.error(scene,p.errors,await p.evaluate(()=>({head:document.querySelector('.bar')?.innerText,
        tree:document.querySelector('.tree')?.innerText,focus:document.activeElement?.outerHTML.slice(0,160),starts})));
      throw e;
    } finally { await p.context().close(); }
  };
  try { await run(visit); } finally { await browser.close(); await server.close(); }
}
const at = (p,id)=>p.waitForFunction(id=>__ws.current()?.id===id,id);
const tab = id=>'.tab[data-id="'+id+'"]';
module.exports={suite,pass,shot,at,tab,PROJ_ID,TERM_LOCAL,ENV_DEVBOX};
