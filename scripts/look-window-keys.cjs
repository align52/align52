// Walk the actual browser tab sequence. Each shortcut starts on a fresh fixture.
const fs = require('node:fs');
const path = require('node:path');
const {chromium,webkit} = require('playwright');
const {serve} = require('./motion-pages.cjs');
const {visit} = require('./state-pictures.cjs');
const {screens} = require('./craft-scenes.cjs');
const [out,dist='ui/dist'] = process.argv.slice(2);
if (!out) throw Error('Pass an output JSONL path');
const save = row => fs.appendFileSync(out,JSON.stringify(row)+'\n');

function focus() {
  const el=document.activeElement;
  const zone=el.closest('.set-nav,.set-pane,.sh-h,.sh-f,.sheet,.side,.pane,.rail,.main,.dashboard');
  const css=getComputedStyle(el);
  return {zone:zone?.classList[0]??el.tagName,name:(el.getAttribute('aria-label')||el.getAttribute('title')||
    el.getAttribute('placeholder')||el.innerText||el.tagName).trim().slice(0,65),visible:el.matches(':focus-visible'),
    ring:css.outlineWidth+' '+css.outlineStyle, id:el.id, tag:el.tagName};
}
async function walk(browser,url,screen) {
  const page=await visit(browser,url,screen,'many');
  try {
    for (const width of [1280,720,360]) {
      await page.setViewportSize({width,height:760});
      await page.evaluate(()=>document.activeElement.blur());
      const stops=[];
      for(let i=0;i<32;i++){
        await page.keyboard.press('Tab');
        const stop=await page.evaluate(focus);
        if(stops.length>1 && JSON.stringify(stop)===JSON.stringify(stops[0])) break;
        stops.push(stop);
      }
      save({engine:browser.browserType().name(),screen,width,stops});
    }
  } finally {await page.context().close();}
}
function state(){
  const w=window.__ws?.ui??{}, f=window.__fake, c=sel=>document.querySelectorAll(sel).length;
  return {view:w.view,sheet:w.sheet?.kind,at:w.sheet?.at,focus:document.activeElement.getAttribute('aria-label')||document.activeElement.className,
    panels:c('.pane'),tabs:c('.tab'),side:c('.side'),pop:c(':popover-open'),pressed:[...document.querySelectorAll('[aria-pressed=true]')].map(el=>el.title),
    calls:f?.calls?.slice(-2).map(v=>v.name),callsN:f?.calls?.length,windows:f?.windows?.length,folders:f?.picked?.length,
    puts:f?.puts?.length,shown:f?.shown,find:c('.terminal-find'),active:document.querySelector('.tab[aria-selected=true]')?.textContent};
}
const chords={
  terminal:['Meta+t','Shift+Meta+n','Meta+w','Meta+d','Shift+Meta+d','Meta+u','Meta+p','Meta+i','Meta+f','Meta+=','Meta+-','Meta+0','Meta+ArrowDown','Meta+Backspace'],
  preview:['Meta+r','Meta+p'],find:['Enter','Shift+Enter','Escape'],capture:['Meta+j','Meta+k','Meta+l','Escape'],
  'settings-general':['Meta+1','Meta+2','Meta+3','Meta+4','Meta+5','Meta+w','Escape'],
  reply:['1','t','Escape'],move:['1','Escape'],session:['f','Enter','Meta+Backspace'],
  settle:['Meta+Backspace','Escape'],board:['v','n','p','i','c','1','2','3','4','5','6','f','Escape']
};
async function chord(browser,url,screen,key){
  const page=await visit(browser,url,screen,'many');
  try {
    if(screen==='terminal') await page.locator('.xterm-helper-textarea').first().focus();
    if(screen==='board') await page.locator('.project-board').first().focus().catch(()=>{});
    if(screen==='settings-general') await page.locator('.set-nav').getByRole('tab',{selected:true}).focus();
    if(screen==='find') await page.getByRole('textbox',{name:'Find',exact:true}).focus();
    if(screen==='session' && key==='Enter') await page.waitForTimeout(650);
    await page.evaluate(()=>{window.lastPress=null;document.addEventListener('keydown',e=>{
      window.lastPress={key:e.key,where:e.target.tagName};
    },{capture:true,once:true});});
    const before=await page.evaluate(state);
    await page.keyboard.press(key);await page.waitForTimeout(70);
    save({engine:browser.browserType().name(),screen,key,before,after:await page.evaluate(state),event:await page.evaluate(()=>window.lastPress)});
  } finally {await page.context().close();}
}
(async()=>{
  const server=await serve(path.resolve(dist));const errors=[];
  try {
    const engines=process.argv.includes('--chromium') ? [chromium] : process.argv.includes('--webkit') ? [webkit] : [chromium,webkit];
    await Promise.all(engines.map(async launcher=>{
      const browser=await launcher.launch();
      try {
        const wanted=s=>!process.env.LOOK_SCREENS || process.env.LOOK_SCREENS.split(',').includes(s);
        const jobs=[...screens.filter(wanted).map(s=>[walk,s]),...Object.entries(chords).filter(([s])=>wanted(s)).flatMap(([s,keys])=>keys.map(key=>[chord,s,key]))];
        await Promise.all(Array.from({length:2},async()=>{
          for(let job;(job=jobs.shift());)try{await job[0](browser,server.url,...job.slice(1));}
          catch(e){errors.push([launcher.name(),...job.slice(1),e.message].join(' '));}
        }));
      } finally {await browser.close();}
    }));
  } finally {await server.close();}
  if(errors.length) throw Error(errors.join('\n'));
})().catch(e=>{console.error(e);process.exitCode=1;});
