// Settings states reached by using a control or by waiting for one host call.
const {open} = require('./motion-pages.cjs');
const {fixture} = require('./craft-scenes.cjs');
const extra = {
  about:['release-notes','licence','checking','downloading','installing','restart-failed'],
  agents:['details','agent-edit','loading','command-failure'],
  models:['editing','loading','model-menu','sign-in-pending'],
  projects:['menu','editing','thousand'],
  terminal:['editing'],
  thoughts:['recording','refused','login-approval','windows-failure'],
  voice:['language-menu','downloading','service','service-edit']
};

async function special(browser, url, screen, state) {
  const section = screen.slice(9);
  const {records,fixtureCall} = fixture(section==='agents' && state==='details' ? 'failing' : 'many',screen);
  if (state==='command-failure') {
    records.agents[0].command_fails='The command could not start Claude Code';
    records.prefs.push({id:'agent_commands',value:[{agent:'claude',command:'missing-claude {prompt}'}],rev:4});
  }
  if (state==='loading') records.pendingReads=[section==='agents' ? 'agents.detect' : 'settings.'+section];
  if (state==='loading' && section==='agents') records.agents=[];
  if (state==='restart-failed') records.update={state:'restart_failed',operation:'restart',version:'2.2.0',details:'fixture',why:'The update was installed, but Align52 could not restart.'};
  if (state==='checking') records.update={state:'looking'};
  if (state==='installing' || section==='about' && state==='downloading')
    records.update={state,version:'2.1.326',percent:42};
  if (state==='login-approval') records.login={state:'approve'};
  if (state==='windows-failure') records.faults={'host.login':'Offline'};
  if (state==='sign-in-pending') records.prefs = records.prefs.filter(p=>p.id!=='chatgpt').concat({id:'chatgpt',rev:4,value:{state:'waiting'}});
  if (state==='downloading' && section==='voice') records.speech={supported:true,model:'fetching',have:410000000,of:1000000000,error:null};
  if (state==='service') records.prefs.push({id:'speech_by',rev:3,value:{server:'https://speech.example',model:'Dictation'}});
  if (state==='thousand') {
    const label=i=>'京都 🎼 Rehearsal '+String(i+1).padStart(4,'0');
    records.projectChoices=Array.from({length:1000},(_,i)=>({...records.projects[0],id:i ? 'project-'+i : records.projects[0].id,name:label(i)}));
  }
  const page = await open(browser,{label:'workspace',url,records,projectFixture:fixtureCall,dpr:1,
    system:state==='windows-failure'?'windows':'mac'});
  try {
    page.setDefaultTimeout(45000);
    await page.waitForFunction(()=>window.__ws?.ui.ready);
    await page.evaluate(at=>__ws.open({kind:'settings',at}),section);
    await page.locator('.set-pane').waitFor();
    const pane=page.locator('.set-pane'), button=name=>pane.getByRole('button',{name,exact:true});
    if(state==='details' || state==='command-failure') await button('Claude Code details').click();
    if(state==='agent-edit') {await button('Add your own agent').click();await page.locator('#own-name').fill('京都 🎼 Rehearsal');}
    if(state==='editing' && section==='models') await button('Change').click();
    if(state==='model-menu') await button('Agent model').click();
    if(state==='menu') await button('Project').click();
    if(state==='editing' && section==='projects') await pane.getByRole('textbox').first().fill('京都, Répétition 🎼');
    if(state==='editing' && section==='terminal') await pane.locator('input[list]').fill('Iosevka');
    if(state==='adding') {await button('Add a sentence').click();await page.getByLabel('New start sentence').fill('Keep the conductor’s cue.');}
    if(state==='thousand') {
      if(section==='projects') {await button('Project').click();await page.evaluate(()=>__fake.push({t:'change',rev:700,sets:[{c:'projects',put:__fake.records.projectChoices}]}));await page.getByRole('menuitemradio').last().waitFor({state:'attached'});await page.keyboard.press('End');}
      else await pane.getByRole('textbox').last().focus();
    }
    if(state==='loading') await page.waitForTimeout(1200);
    if(state==='recording' || state==='refused') {
      await pane.locator('.rec').first().click();
      if(state==='refused') await page.keyboard.press('Meta+n');
    }
    if(state==='release-notes') {
      const notes=pane.getByRole('button',{name:/Release notes for/});
      if(await notes.count()) await notes.click(); else await pane.getByText(/Version .* is ready/).hover();
    }
    if(state==='licence') await button('The licence').first().click();
    if(state==='language-menu') await button('Languages you speak').click();
    if(state==='service-edit') await pane.getByRole('radio',{name:'At a speech service'}).click();
    return page;
  } catch(e) { await page.context().close(); throw e; }
}
async function usage(browser,url,screen,state) {
  const {records,fixtureCall}=fixture(state,'settings-agents');
  if (state==='longest') Object.assign(records.usage[0],{
    used:9007199254740990,limit:9007199254740991,unit:'tokens',plan:'京都 🎼 '+records.usage[0].plan});
  if (state==='one') Object.assign(records.usage[0],{used:1,limit:null,unit:'tokens'});
  const page=await open(browser,{label:'workspace',url,records,projectFixture:fixtureCall,dpr:1});
  try {
    await page.waitForFunction(()=>window.__ws?.ui.ready);
    await page.evaluate(()=>__ws.open({kind:'settings',at:'agents'}));
    if (state!=='empty') {
      await page.getByRole('button',{name:'Claude Code details',exact:true}).click();
      const target=state==='failing' ? page.getByRole('button',{name:'Read usage again'}).first() : page.locator('.ag-d .usage-detail').first();
      await target.scrollIntoViewIfNeeded();
      if (state==='longest') await target.hover();
    }
    return page;
  } catch(e) {await page.context().close();throw e;}
}
module.exports={extra,special,usage};
