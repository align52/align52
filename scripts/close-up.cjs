// “Twelve rules of craft”, rule 8. Open one inventory route for photography.
// Keep the live window interactive. A still or film is written only on request.
const fs = require('node:fs');
const path = require('node:path');
const {once} = require('node:events');
const {chromium, webkit} = require('playwright');
const {visit} = require('./state-pictures.cjs');
const {serve,open} = require('./motion-pages.cjs');
const {screens, states, fixture} = require('./craft-scenes.cjs');

async function main() {
  const [screen, state = 'many', ...args] = process.argv.slice(2);
  const option = name => args.includes(name) ? args[args.indexOf(name)+1] : undefined;
  const width = Number(option('--width') || 720), size = option('--text') || 'default';
  const startup = screen === 'startup';
  const supported = startup ? ['waiting','incompatible','draining','restarting'].includes(state)
    : screens.includes(screen) && states.includes(state);
  if (!supported || !['small','default','large'].includes(size) || !Number.isInteger(width) || width <= 0)
    throw Error('Use a screen (' + screens.join(', ') + ') and state (' + states.join(', ') + '), a positive width and small, default or large text.');
  const still = option('--still'), film = option('--film');
  for (const file of [still,film].filter(Boolean)) fs.mkdirSync(path.dirname(path.resolve(file)),{recursive:true});
  const engine = args.includes('--webkit') ? webkit : chromium;
  const server = await serve(path.resolve(__dirname,'../ui/dist'));
  let browser;
  try {
    browser = await engine.launch({headless:!!still});
    const video = film && {dir:path.dirname(path.resolve(film)),size:{width,height:760}};
    const prepare = scene=>{
      scene.records.prefs = scene.records.prefs.filter(p=>p.id!=='text_size');
      scene.records.prefs.push({id:'text_size',value:size,rev:100});
      if (film || args.includes('--motion')) {
        scene.records.prefs = scene.records.prefs.filter(p=>p.id!=='motion_ambient');
        scene.records.prefs.push({id:'motion_ambient',value:'breathing',rev:101});
      }
    };
    let page;
    if (startup) {
      const scene=fixture('many','startup');
      prepare(scene);
      Object.assign(scene.records,state==='waiting' ? {holdWelcome:true} : {protocolVersion:0,coreStatus:{v:[0,0],build:'earlier build',terminals:2}});
      page=await open(browser,{label:'workspace',records:scene.records,url:server.url,viewport:{width,height:760},dpr:1,video});
      if (state==='waiting') await page.locator('.bar .newt').waitFor();
      else {
        await page.locator('.core-update').waitFor();
        if (state==='draining') await page.getByRole('button',{name:'Wait for sessions to end'}).click();
        if (state==='restarting') await page.getByRole('button',{name:'Restart now (ends 2 sessions)'}).click();
      }
    } else page=await visit(browser,server.url,screen,state,prepare,video);
    await page.setViewportSize({width,height:760});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const recording = page.video();
    console.log(engine.name(),screen,state,width,size);
    if (still) await page.screenshot({path:still,animations:'disabled',caret:'hide'});
    else {
      console.log('Press Return here or close the fixture tab to finish.');
      process.stdin.resume();
      try {
        await Promise.race([new Promise(resolve=>page.once('close',resolve)),once(process.stdin,'data')]);
      } finally {process.stdin.pause();}
    }
    if (!page.isClosed()) await page.context().close();
    if (recording) { await recording.saveAs(film); await recording.delete(); }
  } finally {
    await browser?.close();
    await server.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
