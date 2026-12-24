// Settings states reached by using a control or by waiting for one host call.
const {open} = require('./motion-pages.cjs');
const {fixture} = require('./craft-scenes.cjs');
const extra = {
  general:['recording','refused','login-approval','windows-failure','release-notes','licence','checking','downloading','installing','restart-failed'],
  agents:['details','loading','command-failure'],
  environments:[],
  appearance:['editing'],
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
  if (state==='installing' || section==='general' && state==='downloading')
    records.update={state,version:'2.1.326',percent:42};
  if (state==='login-approval') records.login={state:'approve'};
  if (state==='windows-failure') records.faults={'host.login':'Offline'};
  if (state==='downloading' && section==='voice') records.speech={supported:true,model:'fetching',have:410000000,of:1000000000,error:null};
  if (state==='service') records.prefs.push({id:'speech_by',rev:3,value:{server:'https://speech.example',model:'Dictation'}});
  const page = await open(browser,{label:'workspace',url,records,projectFixture:fixtureCall,dpr:1,
    system:state==='windows-failure'?'windows':'mac'});
  try {
    page.setDefaultTimeout(45000);
    await page.waitForFunction(()=>window.__ws?.ui.ready);
    await page.evaluate(at=>__ws.open({kind:'settings',at}),section);
    await page.locator('.set-pane').waitFor();
    const pane=page.locator('.set-pane'), button=name=>pane.getByRole('button',{name,exact:true});
    if(section==='agents' && (state==='details' || state==='command-failure')) await button('Claude Code details').click();
    if(state==='editing' && section==='appearance') await pane.getByLabel('Font',{exact:true}).fill('Iosevka');
    if(state==='thousand') {
      await pane.getByRole('textbox').last().focus();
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
    if(state==='licence') {await button('Read licences').click();await button('Read Hack licence').click();}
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
      const target=state==='failing' ? page.getByRole('button',{name:'Read usage again'}).first() : page.locator('.agent-details .usage-detail').first();
      await target.scrollIntoViewIfNeeded();
      if (state==='longest') await target.hover();
    }
    return page;
  } catch(e) {await page.context().close();throw e;}
}
module.exports={extra,special,usage};
