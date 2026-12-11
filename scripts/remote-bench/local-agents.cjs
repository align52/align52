// Exercise the shipped New session sheet with the installed, signed-in CLIs.
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const {execFileSync} = require('node:child_process');
const {webkit} = require('playwright');
const {pageService,connectPage} = require('../page-service.cjs');
const {serve} = require('../motion-pages.cjs');
const {temporaryFolder} = require('../test-folder.cjs');
const assert = require('node:assert/strict');
const {confirmTrust, trustQuestion, quotedPrompt} = require('./folder-trust.cjs');
const root = path.resolve(__dirname,'../..');
async function visit(browser,server,agent) {
  const temp=temporaryFolder('/private/tmp/align52-first-'), home=path.join(temp,'home');
  const checkout=path.join(temp,'project'), bin=path.join(home,'.local','bin');
  fs.mkdirSync(bin,{recursive:true});
  fs.mkdirSync(checkout); execFileSync('git',['init','-q',checkout]);
  const real=agent==='codex' ? process.env.ALIGN52_CODEX || 'codex' : 'claude';
  const program=path.isAbsolute(real) ? real : execFileSync('which',[real],{encoding:'utf8'}).trim();
  const owner=os.homedir();
  const clean={HOME:home,USER:os.userInfo().username,PATH:[bin,path.dirname(process.execPath),'/opt/homebrew/bin','/usr/bin','/bin','/usr/sbin','/sbin'].join(':'),SHELL:'/bin/sh',LANG:'en_US.UTF-8',DISABLE_AUTOUPDATER:'1'};
  const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
  const quoted = process.argv.includes('--argument-check');
  const board = process.argv.includes('--board-commands');
  const prompt = quoted ? quotedPrompt : board ? 'List the seven project board commands from your instructions. Reply on one line with only the seven command names separated by commas.' : 'Hello';
  const receipt = path.join(temp,'received');
  // Record only the selected final argument of a managed launch in this private checkout.
  const witness = quoted ? 'for last do :; done\ncase "$last" in --*Grüße*) printf %s "$last" > '+quote(receipt)+';; esac\n' : '';
  if (agent==='codex') {
    fs.writeFileSync(path.join(bin,agent),'#!/bin/sh\n'+witness+'exec '+quote(program)+' "$@"\n',{mode:0o700});
    fs.mkdirSync(path.join(home,'.codex'),{mode:0o700});
    if (process.argv.includes('--compact')) {
      fs.writeFileSync(path.join(home,'.codex','config.toml'),'check_for_update_on_startup = false\n[tui]\nstatus_line = []\n');
    }
    fs.copyFileSync(path.join(process.env.CODEX_HOME || path.join(owner,'.codex'),'auth.json'),path.join(home,'.codex','auth.json'));
  } else {
    // Use the CLI's normal macOS credential lookup. The core and checkout
    // are disposable. Claude manages its ordinary provider-side history.
    fs.writeFileSync(path.join(bin,agent), '#!/bin/sh\n'+witness+'export HOME='+quote(owner)+' USER='+quote(clean.USER)+'\nexec '+quote(program)+' "$@"\n',{mode:0o700});
  }
  const core=await pageService(temp,bin,clean,process.env.ALIGN52_LOCAL_CORE || path.join(root,'host/binaries/align52-aarch64-apple-darwin'),true);
  const context=await browser.newContext({viewport:{width:1180,height:760}});
  const page=await context.newPage();
  const project='019a8b6c-7d10-7000-8000-000000000101';
  try {
    await core.rpc('project.add',{id:project,folder:checkout});
    if (board) await core.rpc('settings.project',{project_id:project,set:{agents_md:true,board_level:'mention'}});
    const result=await core.rpc('agents.detect',{agents:[agent],unchecked:false});
    const health=result.agents.find(a=>a.id===agent);
    console.log(agent,health.version,'installed',health.installed,'supported',health.supported,'signed in',health.signed_in);
    await connectPage(page,core,server.url,'',true);
    await page.waitForFunction(id=>window.__ws?.records.projects.has(id),project);
    await page.evaluate(id=>__ws.show(id),project);
    await page.getByRole('button',{name:'New session',exact:true}).click();
    const sheet=page.getByRole('dialog',{name:'New session'}), name=agent==='claude'?'Claude Code':'Codex';
    await sheet.getByRole('button',{name:/^Agent/}).click();
    await page.getByRole('menuitemradio',{name,exact:true}).click();
    await sheet.locator('textarea').fill(prompt);
    await page.evaluate(()=>{
      new MutationObserver(()=>{
        const s=[...__ws.records.sessions.values()][0];
        if(s?.state==='working') window.sawWorking=true;
      }).observe(document.body,{childList:true,subtree:true,attributes:true});
    });
    await sheet.getByRole('button',{name:'Start '+name+' and send'}).click();
    if (quoted) {
      await trustQuestion(page,agent,project);
      assert.deepEqual(fs.readFileSync(receipt),Buffer.from(prompt));
      console.log(agent+' exact quoted, multiline UTF-8 argument at executable entry; turn zero');
      return;
    }
    await confirmTrust(page,agent,project);
    await page.waitForFunction(prompt=>{
      const s=[...__ws.records.sessions.values()][0];
      return window.sawWorking && s?.state==='idle' && s.turn===1 &&
        [...__ws.records.thoughts.values()].filter(t=>t.session_id===s.id && t.text===prompt).length===1 &&
        [...__ws.records.results.values()].filter(r=>r.session_id===s.id && r.kind==='answer' && r.summary.trim()).length===1;
    },prompt,{timeout:85000});
    if (board) {
      const answer=await page.evaluate(()=>[...__ws.records.results.values()].find(r=>r.kind==='answer').summary);
      for (const command of ['show','chosen','built','read','still-true','bin','note']) {
        assert.ok(new RegExp('\\b'+command+'\\b').test(answer), agent+' omitted '+command);
      }
      console.log(agent+' named all seven project board commands');
    }
    console.log(agent+' one prompt, one reply, working then idle');
  } catch(e) {
    const status=await page.evaluate(()=>{
      const s=[...(window.__ws?.records.sessions.values() || [])][0];
      return {state:s?.state,turn:s?.turn,waiting:s?.activity?.includes('Prompt waiting'),
        openQuestions:[...(window.__ws?.records.questions.values() || [])].filter(q=>q.state==='open').length};
    }).catch(()=>({}));
    console.error(agent,status);
    throw e;
  } finally {await context.close();await core.close();}
}
(async()=>{
  const agents=process.argv.slice(2).filter(arg=>!['--compact','--argument-check','--board-commands'].includes(arg));
  if (!agents.length || agents.some(agent=>!['codex','claude'].includes(agent))) {
    throw Error('Usage: node scripts/remote-bench/local-agents.cjs [--compact] codex|claude ...');
  }
  const browser=await webkit.launch(), server=await serve(path.join(root,'ui/dist'));
  try {
    for(const agent of agents) await visit(browser,server,agent).catch(e=>{console.error(e.message);process.exitCode=1;});
  } finally {await server.close();await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
