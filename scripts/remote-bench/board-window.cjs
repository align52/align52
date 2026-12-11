// The real workspace in headless WebKit with a fixture laptop and two project members.
const {webkit} = require('playwright');
const {finishMotion} = require('../certain.cjs');
const {serve,open,workspaceReady,emptyBoard,boardWindow} = require('../motion-pages.cjs');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = path.resolve(__dirname,'../..');
const output = process.env.A52RT_SHOTS || path.join(root,'docs/build/remote-r5-pictures');
const local = '00000000-0000-0000-0000-000000000000';
const dev = '019a8b6c-7d10-7000-8000-000000000305';
const project = '019a8b6c-7d10-7000-8000-000000000101';
const session = '019a8b6c-7d10-7000-8000-000000000301';
const env = {id:dev,name:'Devbox',hops:[{kind:'ssh',host:'devbox'}],state:'online',offline:false};
const board = {project,epoch:1,owner:local,members:[{target:local,project_id:project,checkout:'/work/Atlas'},{target:dev,project_id:project,checkout:'/repo/Atlas'}]};
const init = `{
  const board=${JSON.stringify(board)},env=${JSON.stringify(env)};
  window.__remoteHost=(name,args)=>{
    if(name==='host.environments_list')return {environments:[env]};
    if(name==='host.environment_board_pending'){
      if(args.discard) window.__fixturePending=[];
      return window.__fixturePending || [];
    }
    if(name==='host.environment_projects')return {v:1,projects:[board],separate:[]};
    if(name==='host.environment_project_boards'){if(window.__fixturePending)board.owner=env.id;return {projects:[board]};}
    if(name==='host.environment_board_transfer'){board.owner=args.owner;board.epoch++;return board;}
    if(name==='host.environment_board_sessions')return [{target:env.id,id:${JSON.stringify(session)},name:'Review the build',state:'idle',agent:'codex'}];
    return {};
  };
}`;
const records = {projects:[{id:project,rev:1,name:'Atlas',folder:'/work/Atlas',kind:'folder',color:'#7aa2f7',aliases:[],git:true,isolate:'busy',open:true,available:true}],
  prefs:[{id:'setup_hidden',rev:1,value:true}],sessions:[],terminals:[],agents:[],thoughts:[],questions:[],results:[],layouts:[]};
const note = {id:'build-note',text:'Build notes\nCheck the release candidate.',version:'one',maker:{agent:'you',session:null},time:1};
let sent;
const fixture = Object.assign(async (name,args)=>{
  if(name==='pages.give'){sent=args;return null;}
  if(name==='settings.project')return {agents_md:true,board_level:'mention'};
  if(name==='pages.list')return args.since ? new Promise(()=>{}) : {project,epoch:1,version:'one',areas:[],pages:[],notes:[note]};
  return null;
},{calls:[...new Set([...emptyBoard.calls,'settings.project','pages.list','pages.edit','pages.upload','pages.content','pages.give'])]});
(async()=>{
  fs.mkdirSync(output,{recursive:true});
  const http=await serve(path.join(root,'ui/dist'));
  let browser;
  try {
    browser=await webkit.launch({headless:true});
    for(const width of [720,1180]){
      const page=await open(browser,{label:'workspace',url:http.url,viewport:{width,height:760},dpr:1,init,records,projectFixture:fixture});
      page.setDefaultTimeout(7500);
      await workspaceReady(page);
      await page.waitForFunction(()=>window.__ws.envStore.loaded);
      await page.evaluate(()=>__ws.open({kind:'settings',at:'projects'}));
      const owner=page.getByRole('button',{name:/Board owner/i}).first();
      await owner.click();
      await page.getByRole('menuitemradio',{name:'Devbox',exact:true}).click();
      const transfer=page.getByRole('button',{name:'Transfer board to Devbox',exact:true});
      await transfer.waitFor();
      await page.getByRole('menu').waitFor({state:'hidden'});
      await transfer.focus();
      await finishMotion(page);
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:path.join(output,`owner-${width}.png`),animations:'disabled'});
      await transfer.click();
      await transfer.waitFor({state:'hidden'});
      assert.match(await owner.textContent(),/Devbox/);
      await page.context().close();
      const give=await open(browser,{label:'workspace',url:http.url,viewport:{width,height:760},dpr:1,init,records:boardWindow(records,project),projectFixture:fixture,query:'?project='+project+'&window=w1'});
      give.setDefaultTimeout(7500);
      await workspaceReady(give);
      const card=give.locator('.pb-note[data-note-id="build-note"] .pb-note-line').first();
      await card.click().catch(async e=>{console.error(await give.locator("body").innerText(),give.errors);throw e;});
      await give.getByRole('button',{name:/send/i}).last().click();
      const dialog=give.getByRole('dialog',{name:/Send Build notes/});
      await dialog.getByText(/Review the build/).first().waitFor();
      await give.screenshot({path:path.join(output,`give-${width}.png`),animations:'disabled'});
      sent=undefined;
      await dialog.getByRole('button',{name:'Send to Codex'}).click();
      await dialog.waitFor({state:'hidden'});
      assert.equal(sent.target,dev);
      assert.equal(sent.session_id,session);
      assert.equal(sent.page,'build-note');
      assert.equal(sent.version,'one');
      assert.deepEqual(give.errors,[]);
      await give.context().close();
      if (process.env.A52RT_QUEUED_RECEIPT) {
        const {baseRecords,TERM_LOCAL}=require('../remote-r3-check.cjs');
        const fixture=baseRecords();
        const receipt=fs.readFileSync(process.env.A52RT_QUEUED_RECEIPT,'utf8');
        assert.match(receipt,/^The board’s machine is away\. Queued board edit [0-9a-f-]{36}\.$/);
        fixture.screens[TERM_LOCAL]='devbox ~/work/payments-api\r\n❯ align52 note session-page "Session note"\r\n'+receipt+'\r\n❯ ';
        const sessionPage=await open(browser,{label:'workspace',url:http.url,viewport:{width,height:760},dpr:1,records:fixture});
        await workspaceReady(sessionPage);
        await sessionPage.waitForFunction(()=>__ws.text()?.includes('Queued board edit'));
        await sessionPage.screenshot({path:path.join(output,`queued-edit-${width}.png`),animations:'disabled',caret:'hide'});
        await sessionPage.context().close();
      }
      const conflictInit = init + `window.__fixturePending=[{request:'pending-note',conflict:'The page changed. Read it again.'}];`;
      const conflict=await open(browser,{label:'workspace',url:http.url,viewport:{width,height:760},dpr:1,init:conflictInit,records,projectFixture:fixture});
      conflict.setDefaultTimeout(7500);
      await workspaceReady(conflict);
      await conflict.waitForFunction(()=>window.__ws.envStore.loaded);
      await conflict.evaluate(()=>__ws.open({kind:'settings',at:'projects'}));
      const discard=conflict.getByRole('button',{name:'Discard pending edit'});
      await discard.waitFor();
      await conflict.evaluate(()=>document.fonts.ready);
      await conflict.screenshot({path:path.join(output,`conflict-${width}.png`),animations:'disabled'});
      await discard.click();
      await discard.waitFor({state:'hidden'});
      assert.deepEqual(conflict.errors,[]);
      await conflict.context().close();
    }
  } finally {await browser?.close();await http.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
