// node scripts/agent-update-check.cjs --chromium | --webkit   (some scenes alone: --only=older,ends)
// An agent that is older than on another machine, and its update from the New tab, the New session sheet and Settings ›
// Environments, against the page's bridge: no machine is contacted and no command runs. What the service does with the
// command is proven in core/tests/agent_update.rs.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const {serve, open: visitPage, workspaceReady} = require('./motion-pages.cjs');
const {placesFixture, BENCH} = require('./fixtures/places.cjs');
const {PROJ_ID, LOCAL_TARGET, ENV_DEVBOX, ENV_TEST_RUN, ENV_UBUNTU} = require('./remote-r3-check.cjs');
const {addChoices} = require('./session-choices-check.cjs');
const {agentKey, chooseAgent} = require('./composer-foot.cjs');
const out = path.resolve('output/shots');
const only = process.argv.find(a=>a.startsWith('--only='))?.slice(7).split(',');
const words = 'Compare startup times on the two branches.';
const key = (p,name) => p.getByRole('button',{name,exact:true});
const prompt = p => p.locator('.pane.focus .new-composer textarea');
const line = p => p.locator('.pane.focus .agent-update');
const menu = p => p.locator('[data-picker]:popover-open');
const pass = label => console.log('PASS',label);
const claudeKey = 'Update Claude Code on devbox', again = 'Try the update again', terminal = 'Run claude update in a terminal';
const COMMANDS = {claude:'claude update',codex:'codex update',opencode:'opencode upgrade'};
/** The service on a machine says something new of an agent there. */
const says = (p,target,id,to) => p.evaluate(([target,id,to])=>__placesFixture.agent(target,id,row=>({...to,
  update:to.update === undefined ? row.update : to.update && {...row.update,...to.update}})),[target,id,to]);
const ended = (p,state,why) => says(p,ENV_DEVBOX,'claude',{update:{run:{state,from:'2.1.80',why}}});
const updates = p => p.evaluate(()=>__placesFixture.updates.map(([target,agent])=>[target,agent]));
const shot = async (p,name,clip) => fs.writeFileSync(path.join(out,`${engine.name()}-update-${name}.png`),
  await p.screenshot({animations:'disabled',caret:'initial',clip:clip && await p.locator(clip).boundingBox()}));

async function visit(browser,url,configure,run,width=1132) {
  const fixture = placesFixture('work',{configure(all) {
    const {local,dev,box} = all;
    local.agents.push({...local.agents[0],id:'opencode',name:'OpenCode',program:'opencode'});
    local.sessionStarts=true;
    addChoices(local,local.agents[0].checked);
    const versions={claude:'2.1.80',codex:'0.179.0',opencode:'2.5.0'};
    for (const row of local.agents) Object.assign(row,{version:versions[row.id],update:{command:COMMANDS[row.id],keeps_sessions:false}});
    dev.agents=structuredClone(local.agents);
    box.agents=structuredClone(local.agents);
    // In a sandbox nothing is updated: its agents are Align52's shared installs.
    for (const row of box.agents) delete row.update;
    // No session of Claude Code runs on devbox, unless a scene has one.
    dev.sessions=dev.sessions.filter(s=>s.agent!=='claude');
    configure?.(all);
  }});
  const init='localStorage.setItem("align52.lastSessionAgent","claude");localStorage.setItem("align52.lastSessionTime",Date.now()+1e9);'+fixture.init;
  // Every component drawn from now on, as composer-speed.cjs counts them.
  const counts='if(window===top)window.__measureRenders=options=>{window.drawn=0;const before=options.__r;options.__r=v=>{drawn++;before?.(v);};};';
  const p = await visitPage(browser,{...fixture,init:counts+init,url,viewport:{width,height:720},dpr:2});
  p.setDefaultTimeout(10000);
  try {
    await workspaceReady(p);
    await p.emulateMedia({reducedMotion:'reduce'});
    await p.evaluate(()=>__fake.emit({do:'where',front:true,window:'workspace'}));
    await p.waitForFunction(t=>__ws.records.forTarget(t).agents.size,ENV_TEST_RUN);
    await run(p);
    assert.deepEqual(p.errors,[]);
  } catch (e) {
    console.error(p.errors,await p.evaluate(()=>({said:document.querySelector('.agent-update')?.outerHTML,body:document.body.innerText.slice(-600)})));
    await shot(p,'failure');
    throw e;
  } finally { await p.context().close(); }
}
/** A New tab aimed at devbox, with words in its prompt. */
async function newTab(p, place={target:ENV_DEVBOX,project_id:PROJ_ID}) {
  await p.keyboard.press('Meta+n');
  await prompt(p).waitFor();
  assert.ok(await p.evaluate(ref=>__ws.retargetDraft(ref),place));
  await p.locator('.start-slot button:enabled').waitFor();
  await prompt(p).fill(words);
}
/** The states the agent list gives, by name. */
async function marks(p) {
  await agentKey(p).click();
  const rows = await menu(p).locator('.draft-agent').evaluateAll(all=>all.map(el=>[el.querySelector('span').textContent,el.querySelector('small')?.textContent ?? '']));
  await p.keyboard.press('Escape');
  return Object.fromEntries(rows);
}
const newer = p => says(p,LOCAL_TARGET,'claude',{version:'2.1.201'});
/** A property as it is painted two frames after what came before: there is no transition to wait for. */
const painted = (loc,name) => loc.evaluate((el,name)=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(getComputedStyle(el)[name])))),name);

/** A real press where the key is, also on one that is dim: the engine's own click waits for such a one to be enabled. */
async function press(p,loc) {
  const box = await loc.boundingBox();
  await p.mouse.click(box.x+box.width/2,box.y+box.height/2);
}

const scenes = {
  // Older only by comparison, the key's words, the update, and the newer models after it.
  async older(browser,url) {
    await visit(browser,url,({dev})=>{
      // Installed so that a session keeps its program while another version is put beside it.
      dev.agents[0].update.keeps_sessions=true;
      // A version no one can read is unknown, and never older.
      dev.agents.find(a=>a.id==='opencode').version='nightly';
    },async p=>{
      await newTab(p);
      assert.equal(await line(p).count(),0,'the same version everywhere says nothing');
      assert.deepEqual(await marks(p),{'Claude Code':'','Codex':'','OpenCode':''});
      const parts = ['.composer','.composer-foot [aria-label=Agent]','.composer-foot [aria-label=Model]','.start-slot button','.sandbox-start'];
      const places = () => p.evaluate(all=>all.map(s=>{const r=document.querySelector(s).getBoundingClientRect();return [r.x,r.y,r.width,r.height];}),parts);
      const before = await places();
      await newer(p);
      await key(p,claudeKey).waitFor();
      assert.deepEqual(await places(),before,'it arrives under the composer and moves nothing');
      assert.equal(await line(p).locator('.agent-update-mark').innerText(),'Older version');
      const fact = line(p).locator('.agent-update-why');
      assert.equal(await fact.innerText(),'2.1.80, on This computer 2.1.201');
      // Another machine's agents draw nothing here, unless they change what is said.
      const quiet = () => p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(()=>r(drawn))))));
      await quiet();
      await p.evaluate(()=>{ drawn=0; });
      await says(p,ENV_UBUNTU,'claude',{version:'2.1.90'});
      assert.equal(await p.evaluate(t=>__ws.records.forTarget(t).agents.get('claude').version,ENV_UBUNTU),'2.1.90');
      assert.equal(await quiet(),0,'an older version elsewhere draws nothing');
      await says(p,ENV_UBUNTU,'claude',{version:'2.1.300'});
      await line(p).getByText('2.1.80, on Ubuntu 2.1.300').waitFor({state:'attached'});
      assert.ok(await quiet()>0);
      await says(p,ENV_UBUNTU,'claude',{version:'2.1.90'});
      await line(p).getByText('2.1.80, on This computer 2.1.201').waitFor({state:'attached'});
      await p.mouse.move(2,2);
      assert.equal(await painted(fact,'opacity'),'0','no explanation stands there');
      await shot(p,'older','.main');
      await key(p,claudeKey).hover();
      assert.equal(await painted(fact,'opacity'),'1');
      await shot(p,'older-hover','.main');
      await p.mouse.move(2,2);
      await key(p,claudeKey).focus();
      assert.equal(await painted(fact,'opacity'),'1','the keyboard is told as well');
      const ends = await p.evaluate(()=>['.agent-update .kit-key','.start-slot button'].map(s=>document.querySelector(s).getBoundingClientRect().right));
      assert.ok(Math.abs(ends[0]-ends[1])<1.5,'its key ends where Start does '+ends);
      assert.ok((await key(p,claudeKey).boundingBox()).height>=28);
      assert.deepEqual(await marks(p),{'Claude Code':'Older version','Codex':'','OpenCode':''});
      await agentKey(p).click();
      await shot(p,'older-list','.main');
      await p.keyboard.press('Escape');
      // Only the agent at hand is spoken of.
      await chooseAgent(p,'Codex');
      assert.equal(await line(p).count(),0);
      await chooseAgent(p,'Claude Code');
      // The other machines were asked for this one agent, and only to look at what may have changed.
      const looks = await p.evaluate(()=>__placesFixture.looks);
      const asked = target => looks.some(([t,agents,unchecked])=>t===target && unchecked && agents?.join()==='claude');
      for (const target of [LOCAL_TARGET,ENV_UBUNTU]) assert.ok(asked(target),'asked '+target);
      assert.ok(!asked(ENV_TEST_RUN),'a sandbox is not asked: no program there is ever replaced');
      assert.ok(looks.some(([t])=>t===ENV_DEVBOX),'the tab reads devbox itself');
      assert.ok(looks.every(([,,unchecked])=>unchecked),'no command is forced to run');

      assert.deepEqual(await updates(p),[],'nothing is updated before its key');
      await key(p,claudeKey).click();
      await p.locator('.agent-update[data-state=running]').waitFor();
      assert.deepEqual(await updates(p),[[ENV_DEVBOX,'claude']]);
      assert.equal(await line(p).locator('.agent-update-line').innerText(),'Updating Claude Code on devbox');
      assert.equal(await line(p).locator('code').innerText(),'claude update');
      assert.equal(await line(p).locator('button').count(),0);
      assert.ok(await prompt(p).evaluate(el=>el===document.activeElement),'the caret stays in the prompt');
      assert.equal((await marks(p))['Claude Code'],'Updating');
      assert.ok(await p.locator('.start-slot button').isEnabled(),'its sessions keep their program');
      await shot(p,'running','.main');
      assert.equal(await key(p,'Model').innerText(),'Claude Mythos');
      const choices = await p.evaluate(t=>structuredClone(__ws.records.forTarget(t).agents.get('claude').choices),ENV_DEVBOX);
      choices.models.unshift({id:'opus',label:'Opus 5.6',efforts:[]});
      choices.default_model='opus';
      await says(p,ENV_DEVBOX,'claude',{version:'2.1.201',choices,update:{run:undefined}});
      await line(p).waitFor({state:'detached'});
      assert.equal(await key(p,'Model').innerText(),'Opus 5.6','the newer model is there');
      assert.equal((await marks(p))['Claude Code'],'');
      assert.equal(await prompt(p).inputValue(),words,'the tab keeps its prompt');
      await shot(p,'after','.main');
      // This computer can be the older one.
      await says(p,ENV_DEVBOX,'claude',{version:'2.1.300'});
      assert.equal(await line(p).count(),0);
      assert.ok(await p.evaluate(ref=>__ws.retargetDraft(ref),{target:LOCAL_TARGET,project_id:PROJ_ID}));
      await key(p,'Update Claude Code on This computer').waitFor();
      assert.equal(await line(p).locator('.agent-update-why').innerText(),'End the running Claude Code session first');
    });
    pass('older only by comparison, the key, the update and the models after it');
  },
  // What went wrong is one line and a retry; a question goes to a terminal on the machine.
  async ends(browser,url) {
    await visit(browser,url,({local})=>{ local.agents[0].version='2.1.201'; },async p=>{
      await newTab(p);
      await key(p,claudeKey).focus();
      await p.keyboard.press('Enter');
      await p.locator('.agent-update[data-state=running]').waitFor();
      assert.ok(await prompt(p).evaluate(el=>el===document.activeElement),'the keyboard goes on in the prompt');
      assert.ok(await p.locator('.start-slot button').isDisabled(),'nothing starts a program that is replaced');
      await p.keyboard.press('Meta+Enter');
      assert.equal(await p.evaluate(()=>starts.length),0);

      await ended(p,'failed','npm error code EACCES');
      const failed = p.locator('.agent-update[data-state=failed]');
      await failed.waitFor();
      assert.equal(await failed.getByRole('alert').innerText(),'Claude Code was not updated on devbox: npm error code EACCES');
      assert.deepEqual(await failed.locator('button').allInnerTexts(),[again,terminal]);
      assert.ok(await p.locator('.start-slot button').isEnabled());
      assert.equal((await marks(p))['Claude Code'],'Older version');
      await shot(p,'failed','.main');
      await key(p,again).click();
      await p.locator('.agent-update[data-state=running]').waitFor();
      assert.equal((await updates(p)).length,2);

      // A line longer than the composer is cut there, and whole under the pointer.
      const long='Error: '+'the download of the newest version could not be finished '.repeat(4).trim();
      await ended(p,'failed',long);
      await failed.waitFor();
      assert.deepEqual(await failed.locator('p').evaluate(el=>[el.getClientRects().length,el.scrollWidth>el.clientWidth,el.title.endsWith('finished')]),[1,true,true]);

      // The maker's command found nothing newer: said, not silent.
      await ended(p,'unchanged','Claude Code is up to date (2.1.80)');
      await p.locator('.agent-update[data-state=unchanged]').waitFor();
      assert.equal(await line(p).getByRole('alert').innerText(),'Claude Code is still 2.1.80 on devbox: Claude Code is up to date (2.1.80)');

      // The machine refuses, as when a session began there a moment ago.
      await p.evaluate(()=>{ __placesFixture.refuses='One Claude Code session runs. End it before the update.'; });
      await key(p,again).click();
      await failed.waitFor();
      assert.equal(await failed.getByRole('alert').innerText(),'Claude Code was not updated on devbox: One Claude Code session runs. End it before the update.');
      await p.evaluate(()=>{ __placesFixture.refuses=undefined; });
      await key(p,again).click();
      await p.locator('.agent-update[data-state=running]').waitFor();

      await ended(p,'asks','[sudo] password for sam:');
      const asks = p.locator('.agent-update[data-state=asks]');
      await asks.waitFor();
      assert.equal(await asks.getByRole('alert').innerText(),'claude update needs an answer: [sudo] password for sam:');
      assert.deepEqual(await asks.locator('button').allInnerTexts(),[terminal],'asked once more here it would ask again');
      await shot(p,'asks','.main');
      const tabs = await p.locator('.tabw').count();
      await key(p,terminal).click();
      await p.waitForFunction(()=>__placesFixture.typed.length);
      assert.deepEqual(await p.evaluate(()=>[__placesFixture.typed.at(-1),__placesFixture.launches.at(-1)]),
        [[ENV_DEVBOX,'claude update\r'],[ENV_DEVBOX,PROJ_ID]],'typed into a shell on devbox, in the folder at hand');
      assert.equal(await p.locator('.tabw').count(),tabs+1,'the New tab stays beside it');
      assert.equal(await p.evaluate(()=>starts.filter(s=>s.agent).length),0);
      await shot(p,'terminal','.main');
      // Back in the New tab the version is read, whatever the machine looked at before.
      await says(p,ENV_DEVBOX,'claude',{version:'2.1.201',update:{run:undefined}});
      await p.evaluate(()=>{ __placesFixture.looks.length=0; });
      await p.locator('.tabw',{hasText:'New'}).locator('.tab').click();
      await prompt(p).waitFor();
      assert.equal(await prompt(p).inputValue(),words);
      await p.waitForFunction(t=>__placesFixture.looks.some(([target,agents,unchecked])=>target===t && !unchecked && agents.join()==='claude'),ENV_DEVBOX);
      assert.equal(await line(p).count(),0);
    });
    pass('failure with its line and retry, no silent end, a question to a terminal on the machine');
  },
  // Running sessions, an agent Align52 cannot update there, a sandbox, and a narrow pane.
  async held(browser,url) {
    await visit(browser,url,({local,dev,config})=>{
      local.agents[0].version='2.1.201';
      dev.sessions.push({...config.session,id:'019a8b6c-7d10-7000-8000-000000000930',agent:'claude',state:'idle',terminal_id:null,project_id:BENCH});
      const codex=dev.agents.find(a=>a.id==='codex');
      codex.version='0.169.0';
      delete codex.update;
    },async p=>{
      await newTab(p);
      const held = key(p,claudeKey);
      await held.waitFor();
      assert.equal(await held.getAttribute('aria-disabled'),'true');
      const why = line(p).locator('.agent-update-why');
      assert.equal(await why.innerText(),'End the running Claude Code session first');
      assert.equal(await held.getAttribute('aria-describedby'),await why.getAttribute('id'));
      await held.hover();
      assert.equal(await painted(why,'opacity'),'1');
      await shot(p,'held','.main');
      await press(p,held);
      assert.deepEqual(await updates(p),[]);
      // The terminal is no way around it: the command there would end the session as well.
      await ended(p,'failed','npm error code EACCES');
      await key(p,terminal).waitFor();
      for (const name of [again,terminal]) {
        assert.equal(await key(p,name).getAttribute('aria-disabled'),'true');
        await press(p,key(p,name));
      }
      assert.deepEqual([await updates(p),await p.evaluate(()=>__placesFixture.typed)],[[],[]]);
      await says(p,ENV_DEVBOX,'claude',{update:{run:undefined}});
      await held.waitFor();
      // An install that keeps a file per version leaves the session what it runs.
      await says(p,ENV_DEVBOX,'claude',{update:{keeps_sessions:true}});
      await p.locator('.agent-update .kit-key:not([aria-disabled])').waitFor();
      assert.equal(await why.innerText(),'The running session keeps 2.1.80');
      // Older, and no command of Align52's: told, with no key.
      await chooseAgent(p,'Codex');
      await line(p).waitFor();
      assert.match(await line(p).innerText(),/^Older version\s*0\.169\.0, on This computer 0\.179\.0$/);
      assert.equal(await line(p).locator('button').count(),0);
      await chooseAgent(p,'Claude Code');
      for (const width of [760,560,470]) {
        await p.setViewportSize({width,height:720});
        await key(p,claudeKey).waitFor();
        const fits = await p.evaluate(()=>{
          const body=document.querySelector('.draft-body').getBoundingClientRect();
          return [...document.querySelectorAll('.agent-update-mark,.agent-update .kit-key,.agent-update .kit-key > span')].map(el=>{
            const r=el.getBoundingClientRect();
            return el.getClientRects().length===1 && r.left>=body.left-1 && r.right<=body.right+1 && el.scrollWidth<=el.clientWidth+1;
          });
        });
        assert.deepEqual(fits,fits.map(()=>true),'whole at '+width);
        await shot(p,'narrow-'+width,'.main');
      }
    });
    await visit(browser,url,({local})=>{ local.agents[0].version='2.1.201'; },async p=>{
      await newTab(p,{target:ENV_TEST_RUN,project_id:PROJ_ID});
      await line(p).waitFor();
      assert.equal(await line(p).locator('.agent-update-mark').innerText(),'Older version');
      assert.equal(await line(p).locator('button').count(),0,'a sandbox has no key');
    });
    pass('sessions hold the key or are told of, no key without a command, whole in a narrow pane');
  },
  // The New session sheet says the same.
  async sheet(browser,url) {
    await visit(browser,url,({local})=>{ local.agents[0].version='2.1.201'; },async p=>{
      await p.evaluate(place=>__ws.openSessionSheet(place),{target:ENV_DEVBOX,project_id:PROJ_ID});
      const sheet = p.locator('#session-sheet');
      await sheet.waitFor();
      await sheet.getByRole('button',{name:claudeKey,exact:true}).waitFor();
      await shot(p,'sheet');
      await sheet.getByRole('button',{name:claudeKey,exact:true}).click();
      await sheet.getByText('Updating Claude Code on devbox',{exact:true}).waitFor();
      assert.deepEqual(await updates(p),[[ENV_DEVBOX,'claude']]);
      await ended(p,'asks','Go on? [y/N]');
      await sheet.getByRole('button',{name:terminal,exact:true}).click();
      await p.waitForFunction(()=>__placesFixture.typed.length);
      assert.deepEqual(await p.evaluate(()=>__placesFixture.typed.at(-1)),[ENV_DEVBOX,'claude update\r']);
      assert.equal(await sheet.count(),0);
    });
    pass('the New session sheet');
  },
  // Every agent of every machine, with the key at all times.
  async settings(browser,url) {
    await visit(browser,url,({local,dev,config})=>{
      local.agents[0].version='2.1.201';
      dev.agents.find(a=>a.id==='codex').version='0.180.0';
      dev.agents.find(a=>a.id==='codex').update.keeps_sessions=true;
      dev.agents.push({...dev.agents[0],id:'pi',name:'Pi',program:'pi',version:'1.4.0',update:undefined});
      dev.sessions.push({...config.session,id:'019a8b6c-7d10-7000-8000-000000000931',agent:'opencode',state:'working',terminal_id:null,project_id:BENCH});
    },async p=>{
      await p.keyboard.press('Meta+,');
      await p.locator('.sheet[data-sheet-state=open] .settings').waitFor();
      await p.locator('#set-tab-environments').click();
      const machine = id => p.locator(`[data-env-id="${id}"]`);
      const rows = id => machine(id).locator('.env-agents > .env-agent').evaluateAll(all=>all.map(el=>[
        el.querySelector('.agent-name').textContent,el.querySelector('.env-agent-version').textContent,
        el.querySelector('.env-agent-state > [role=status]').textContent,el.querySelector('.env-agent-key').textContent]));
      const row = (id,agent) => machine(id).locator(`.env-agent[data-agent=${agent}]`);
      await key(p,'Agents on devbox').click();
      await row(ENV_DEVBOX,'claude').getByText('Older than on This computer').waitFor();
      assert.deepEqual(await rows(ENV_DEVBOX),[
        ['Claude Code','2.1.80','Older than on This computer','Update Claude Code'],
        ['Codex','0.180.0','','Update Codex'],
        ['OpenCode','2.5.0','','Update OpenCode'],
        ['Pi','1.4.0','',''],
      ]);
      await p.mouse.move(2,2);
      await shot(p,'settings','.sheet');
      // One set of columns, nothing wrapped or cut.
      const columns = await machine(ENV_DEVBOX).locator('.env-agents').evaluate(el=>[...el.children].map(row=>[...row.children].slice(0,4)
        .filter(c=>c.textContent).map(c=>[c.className.split(' ')[0],Math.round(c.getBoundingClientRect().left),c.scrollWidth<=c.clientWidth+1 && c.getBoundingClientRect().height<36])));
      for (const name of ['agent-name','env-agent-version']) assert.equal(new Set(columns.flat().filter(c=>c[0]===name).map(c=>c[1])).size,1,name);
      assert.ok(columns.flat().every(c=>c[2]),JSON.stringify(columns));
      const button = (id,agent,label) => row(id,agent).getByRole('button',{name:label,exact:true});
      // A session runs of OpenCode, whose update may end it.
      const held = button(ENV_DEVBOX,'opencode','Update OpenCode on devbox');
      assert.equal(await held.getAttribute('aria-disabled'),'true');
      const why = row(ENV_DEVBOX,'opencode').locator('.env-agent-why');
      assert.equal(await painted(why,'opacity'),'0');
      await held.hover();
      assert.deepEqual([await why.innerText(),await painted(why,'opacity')],['End the running OpenCode session first','1']);
      await press(p,held);
      assert.deepEqual(await updates(p),[]);
      // No newer version known: the maker's command says whether there is one.
      await button(ENV_DEVBOX,'codex','Update Codex on devbox').click();
      await row(ENV_DEVBOX,'codex').getByText('Updating',{exact:true}).waitFor();
      assert.deepEqual(await updates(p),[[ENV_DEVBOX,'codex']]);
      assert.equal(await row(ENV_DEVBOX,'codex').locator('.env-agent-key button').count(),0);
      await says(p,ENV_DEVBOX,'codex',{update:{run:{state:'unchanged',from:'0.180.0',why:'Codex is up to date'}}});
      await row(ENV_DEVBOX,'codex').getByText('No newer version',{exact:true}).waitFor();
      assert.equal(await row(ENV_DEVBOX,'codex').locator('.env-agent-end').count(),0);
      await button(ENV_DEVBOX,'codex','Update Codex on devbox').waitFor();
      // A failure has its own row, with the terminal beside it.
      await button(ENV_DEVBOX,'claude',claudeKey).click();
      await row(ENV_DEVBOX,'claude').getByText('Updating',{exact:true}).waitFor();
      await ended(p,'failed','npm error code EACCES');
      await row(ENV_DEVBOX,'claude').getByText('Not updated',{exact:true}).waitFor();
      const end = row(ENV_DEVBOX,'claude').locator('.env-agent-end');
      assert.equal(await end.getByRole('alert').innerText(),'npm error code EACCES');
      await p.mouse.move(2,2);
      await shot(p,'settings-failed','.sheet');
      for (const width of [1000,640,480]) {
        await p.setViewportSize({width,height:720});
        assert.ok(await machine(ENV_DEVBOX).locator('.env-agent').evaluateAll(all=>all.every(row=>{
          const box=row.getBoundingClientRect();
          return [...row.querySelectorAll('.kit-key,.agent-name,.env-agent-version')].every(el=>{const r=el.getBoundingClientRect();return r.left>=box.left && r.right<=box.right+1;});
        })),'every key inside its row at '+width);
        await shot(p,'settings-'+width,'.sheet');
      }
      await p.setViewportSize({width:1132,height:720});
      await end.getByRole('button',{name:terminal,exact:true}).click();
      await p.waitForFunction(()=>__placesFixture.typed.length);
      assert.deepEqual(await p.evaluate(()=>__placesFixture.typed.at(-1)),[ENV_DEVBOX,'claude update\r']);
      await p.locator('.settings').waitFor({state:'detached'});
      // This computer's own agents, one of them older than on devbox.
      await p.keyboard.press('Meta+,');
      await p.locator('.sheet[data-sheet-state=open] .settings').waitFor();
      await key(p,'Agents on This computer').click();
      await row(LOCAL_TARGET,'codex').getByText('Older than on devbox',{exact:true}).waitFor();
      assert.deepEqual(await rows(LOCAL_TARGET),[
        ['Claude Code','2.1.201','','Update Claude Code'],
        ['Codex','0.179.0','Older than on devbox','Update Codex'],
        ['OpenCode','2.5.0','','Update OpenCode'],
      ]);
      await p.mouse.move(2,2);
      await shot(p,'settings-own','.sheet');
    });
    pass('Settings › Environments: versions, the comparison, and the key at all times');
  },
};

(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const server = await serve(path.resolve('ui/dist'));
  const browser = await engine.launch();
  try {
    for (const [name,scene] of Object.entries(scenes)) if (!only || only.includes(name)) await scene(browser,server.url);
  } finally { await browser.close(); await server.close(); }
})().catch(e=>{ console.error(e); process.exitCode=1; });
