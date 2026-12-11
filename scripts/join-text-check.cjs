// Device writes, renderer selection and the Settings roster in the built workspace.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const {temporaryFolder} = require('./test-folder.cjs');
const {pageService} = require('./page-service.cjs');
const {open, serve} = require('./motion-pages.cjs');
const {scene} = require('./instrument-fixtures.cjs');

async function main() {
  const {fixtures, asInput} = await import('../ui/src/pages/forms/text/gallery/fixtures.ts');
  const {forms} = await import('../ui/src/pages/forms/text/index.ts');
  const {saveSketchPage} = await import('../ui/src/pages/person/store.ts');
  const {blankSketch} = await import('../ui/src/pages/person/sketch.ts');
  const {SUPPORTED_AGENTS} = await import('../ui/src/pages/person/give.ts');
  const temp = temporaryFolder(), folder = path.join(temp, 'Tidepool');
  fs.mkdirSync(folder);
  const records = scene('beside'), project = records.ids.projects.cuegrid;
  const core = await pageService(temp);
  let browser, server;
  try {
    await core.rpc('project.add', {id: project, folder});
    const caller = {upload: args => core.rpc('pages.upload', args), edit: args => core.rpc('pages.edit', args)};
    // A Markdown page the person shows from the window.
    const markdown = '# During a set\n\nKeep the lap counter visible from the far end of the lane.\n\n- Show the current lap first.\n- Leave the split underneath.';
    await caller.upload({name:'during-a-set.md',offset:0,bytes:[...Buffer.from(markdown)]});
    await caller.edit({project_id:project,edit:{kind:'show',files:['during-a-set.md'],area:'poolside',name:'during-a-set',title:'During a set',pieces:[],anchors:[],threads:[]}});
    const note = {name:'during-a-set', address:'poolside/during-a-set'};
    const draft = blankSketch();
    draft.shapes.push({kind:'box', color:0, x:94,y:54,w:400,h:250,text:''});
    draft.labels.push({color:0,x:126,y:110,text:'Poolside timer'}, {color:0,x:126,y:175,text:'Lap 4'}, {color:0,x:126,y:225,text:'46.9 seconds'});
    draft.strokes.push({color:1,points:[[123,251],[190,253],[260,250],[305,251]]});
    const palette = ['#a394fb','#78c5ae'];
    const sketch = await saveSketchPage({projectId:project, caller, draft, area:'poolside',palette,textColor:palette[0],background:'#0a0a0b'});
    const empty = blankSketch();
    empty.strokes.push({color:0,points:[[12,12],[32,24]]});
    const ink = {projectId:project, caller, draft:empty, palette};
    assert.equal((await saveSketchPage(ink)).address,'sketch');
    assert.equal((await saveSketchPage(ink)).address,'sketch-option');
    const chosen = ['Markdown','Mermaid state diagram','Invalid formula'];
    for (const fixture of fixtures) {
      await caller.upload({name:fixture.file,offset:0,bytes:[...Buffer.from(fixture.source)]});
      await caller.edit({project_id:project,edit:{kind:'show',files:[fixture.file],name:fixture.file,title:fixture.label,pieces:[],anchors:[],threads:[]}});
    }
    const index = await core.rpc('pages.list',{project_id:project});
    for (const f of fixtures) {
      const row = index.pages.find(p => p.files[0].name === f.file);
      assert.equal(row.form, f.form, f.file);
      if (['mermaid','dot'].includes(f.form)) {
        const {pieces} = await forms[f.form].render(asInput(f));
        assert.deepEqual(row.pieces.map(p=>({name:p.name,selector:p.source.selector})), pieces, f.label);
      }
    }
    for (const saved of [note, sketch]) assert.deepEqual(index.pages.find(p=>p.name===saved.name).maker,{agent:'you',session:null});
    Object.assign(records.projects.find(p=>p.id===project),{name:'Tidepool',folder});
    records.agents = SUPPORTED_AGENTS.map(({id,name})=>({...records.agents[0],id,name,program:id,identity:null,version:null}));
    server = await serve(path.resolve(__dirname,'../ui/dist'));
    browser = await engine.launch();
    const page = await open(browser,{label:'workspace',records,url:server.url,viewport:{width:1280,height:960},
      dpr:2,query:'?project='+project,projectFixture:await core.connect()});
    const captureAt = process.argv.indexOf('--pictures');
    const photo = async (target,name) => {
      if (captureAt === -1) return;
      const out = process.argv[captureAt+1]; fs.mkdirSync(out,{recursive:true});
      await target.screenshot({path:path.join(out,name+'.png')});
    };
    // A page opens from its tile on the Project board into a page tab; a piece opens from the page by pointing at it.
    const projectTab = page.getByRole('tab',{name:'Project',exact:true}).first();
    const pane = page.locator('.page-tab-view');
    const frame = page.frameLocator('.page-tab-view .page-opened iframe').first();
    async function close() {
      await page.locator('.tabw.page-tab.on > button.x').click({force:true});
      await page.locator('.tab[data-id="project"][aria-selected="true"]').waitFor();
    }
    async function board() {
      await projectTab.click();
      await page.locator('.pb-port').waitFor();
      // Tiles show from 49 % up; open at reading size.
      await page.locator('.zoom-bar').evaluate(el=>{el.value=String(Math.round(1000*Math.log(1/.1)/Math.log(50)));el.dispatchEvent(new Event('input',{bubbles:true}));});
    }
    async function show(base, selector, part) {
      const piece = part && base + '/' + part;
      await board();
      const tile = page.locator('[data-board-key="'+base+'"] .kit-tile');
      await tile.evaluate(el => {
        const port = el.closest('.pb-port'), viewport = port.getBoundingClientRect(), box = el.getBoundingClientRect();
        port.dispatchEvent(new WheelEvent('wheel', { bubbles:true, cancelable:true,
          deltaX:box.left + box.width/2 - viewport.left - viewport.width/2,
          deltaY:box.top + box.height/2 - viewport.top - viewport.height/2 }));
      });
      await tile.focus();
      await tile.press('Enter');
      await page.locator('.tab[data-id="page:'+base+'"][aria-selected="true"]').waitFor();
      if (piece) {
        await page.getByRole('button',{name:'Point at '+piece,exact:true}).focus();
        await page.keyboard.press('Enter');
        await page.getByRole('button',{name:'Open piece',exact:true}).click();
        await page.locator('.tab[data-id="page:'+piece+'"][aria-selected="true"]').waitFor();
      }
      await pane.locator('.kit-tab-head').filter({hasText:(part ?? base).split('/').at(-1)}).waitFor();
      await frame.locator(selector).first().waitFor({state:'attached'});
    }
    await show(note.address,'.ft-md');
    await photo(pane,'note');
    // The person's sketch opens into the Draw pad; its tile shows the drawn words.
    await board();
    const drawn = page.locator('[data-board-key="'+sketch.address+'"]');
    await drawn.evaluate(el=>{
      const port=el.closest('.pb-port'), b=port.getBoundingClientRect(), r=el.getBoundingClientRect();
      port.dispatchEvent(new WheelEvent('wheel',{bubbles:true,cancelable:true,deltaX:r.left+r.width/2-b.left-b.width/2,deltaY:r.top+r.height/2-b.top-b.height/2}));
    });
    await page.frameLocator('[data-board-key="'+sketch.address+'"] iframe').locator('svg text').first().waitFor({state:'attached'});
    await photo(drawn,'sketch');
    const shots = ['markdown','mermaid-state','failed-formula'];
    for (const [i,label] of chosen.entries()) {
      const row = index.pages.find(p=>p.title===label);
      await show(row.name,['.ft-md','.ft-mermaid','.ft-error'][i]);
      if (label==='Invalid formula') {
        assert.equal(await frame.locator('.ft-error p').count(),1);
        assert.match(await frame.locator('.ft-error p').innerText(),/broken\.tex, line 1/);
        assert.equal(await frame.locator('.ft-source').innerText(),fixtures.find(f=>f.label===label).source);
      }
      await photo(pane,shots[i]);
    }
    for (const [label, element] of [
      ['Graphviz DOT', '.ft-vector-box svg'],
      ['CSV table', '.ft-data-table td'],
      ['JSON table', '.ft-data-table td'],
      ['Vega-Lite chart', '.ft-chart svg'],
      ['LaTeX formula', '.ft-latex svg path'],
    ]) {
      await show(index.pages.find(row => row.title === label).name, element);
    }
    const diagram = index.pages.find(p=>p.title==='Mermaid state diagram');
    await show(diagram.name,'.ft-node-selected','resting');
    await close();
    await page.evaluate(()=>__ws.open({kind:'settings',at:'agents'}));
    const settings = page.locator('.settings');
    await settings.locator('.agent-fold, .agent-name').first().waitFor();
    const missing = settings.locator('.agent-fold');
    if (await missing.count()) await missing.click();
    assert.deepEqual((await settings.locator('.agent-name b').allTextContents()).sort(),SUPPORTED_AGENTS.map(a=>a.name).sort());
    await photo(settings,'settings-agents');
    console.log(engine.name()+': person writes, fresh addresses, text form and diagram selectors, diagnostics and the five Settings rows passed.');
  } finally { await browser?.close(); await server?.close(); await core.close(); }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
