// Capture this review with the same fixture and routes as state-pictures.cjs.
// Browser engines get independent pages. Text sizes go through the preference.
const fs = require('node:fs');
const path = require('node:path');
const {chromium, webkit} = require('playwright');
const {serve} = require('./motion-pages.cjs');
const {extra,special,usage} = require('./look-settings-states.cjs');
const {visit} = require('./state-pictures.cjs');
const {screens, states} = require('./craft-scenes.cjs');

const [mode = 'settings', dist = 'ui/dist', output = 'output/rebuild/states'] = process.argv.slice(2);
const windowReview = mode === 'window';
const sizes = ['small', 'default', 'large'];
const widths = [1280, 720, 360];

async function capture(browser, url, screen, state) {
  const engine = browser.browserType().name();
  const page = await (screen === 'usage' ? usage : extra[screen.slice(9)]?.includes(state) ? special : visit)(browser, url, screen, state);
  try {
    for (const size of sizes) {
      await page.evaluate(size => __fake.push({t:'change',rev:800,sets:[{c:'prefs',put:[{id:'text_size',value:size,rev:800}]}]}),size);
      for (const width of widths) {
        await page.setViewportSize({width,height:760});
        await page.evaluate(() => new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        if(process.env.LOOK_MEASURES && state==='many') {
          const fonts=await page.evaluate(()=>{
            const root=document.querySelector('.sheet,.welcome,.dashboard') ?? document.body;
            const tree=document.createTreeWalker(root,NodeFilter.SHOW_TEXT), sizes=new Set();
            for(let n; (n=tree.nextNode());) {
              if(!n.textContent.trim() || n.parentElement.closest('style,script,.sr-only,.visually-hidden')) continue;
              const range=document.createRange();range.selectNodeContents(n);const r=range.getBoundingClientRect();
              if(r.width && r.height && r.top<innerHeight && r.bottom>0 && r.left<innerWidth && r.right>0)
                sizes.add(parseFloat(getComputedStyle(n.parentElement).fontSize));
            }
            return [...sizes].sort((a,b)=>a-b);
          });
          fs.appendFileSync(process.env.LOOK_MEASURES,JSON.stringify({screen,engine,width,size,fonts})+'\n');
        }
        const dir = path.join(output,screen,engine,size);
        fs.mkdirSync(dir,{recursive:true});
        await page.screenshot({path:path.join(dir,state+'-'+width+'.jpg'),quality:95,animations:'disabled',caret:'hide'});
      }
    }
  } finally { await page.context().close(); }
}
async function main() {
  const server = await serve(path.resolve(dist));
  const errors = [];
  try {
    await Promise.all((windowReview ? [chromium] : [chromium,webkit]).map(async launcher=>{
      const browser = await launcher.launch();
      try {
        const selection = mode === 'usage' ? ['usage'] : screens.filter(s=>s.startsWith('settings-') !== windowReview && (!process.env.LOOK_SCREENS || process.env.LOOK_SCREENS.split(',').includes(s)));
        const jobs = selection.flatMap(screen=>(windowReview ? ['many'] : mode==='extra' ? extra[screen.slice(9)] : states).filter(state=>!process.env.LOOK_STATES || process.env.LOOK_STATES.split(',').includes(state)).map(state=>[screen,state]));
        await Promise.all(Array.from({length:2},async()=>{
          for(let job; (job=jobs.shift());) {
            try { await capture(browser,server.url,...job); }
            catch(e) { errors.push([launcher.name(),...job,e.message].join(' ')); }
          }
        }));
      } finally { await browser.close(); }
    }));
  } finally { await server.close(); }
  if(errors.length) throw Error(errors.join('\n'));
}
main().catch(e=>{console.error(e);process.exitCode=1});
