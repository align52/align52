// The real workspace in headless Chromium or WebKit with a fixture laptop and two project members.
const {webkit, chromium} = require('playwright');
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
    if(name==='host.environment_projects')return {v:1,projects:[{...board,owner_project_id:board.members[0].project_id}]};
    if(name==='host.environment_project_boards'){if(window.__fixturePending)board.owner=env.id;return {projects:[board]};}
    if(name==='host.environment_board_transfer'){board.owner=args.owner;board.epoch++;return board;}
    if(name==='host.environment_board_sessions')return [{target:env.id,id:${JSON.stringify(session)},name:'Review the build',state:'idle',agent:'codex'}];
    return {};
  };
}`;
const records = {projects:[{id:project,rev:1,name:'Atlas',folder:'/work/Atlas',kind:'folder',color:'#7aa2f7',git:true,isolate:'busy',open:true,available:true}],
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
    browser=await (process.argv.includes('--chromium') ? chromium : webkit).launch({headless:true});
    for(const width of [720,1180]){
      const page=await open(browser,{label:'workspace',url:http.url,viewport:{width,height:760},dpr:1,init,records,projectFixture:fixture});
      page.setDefaultTimeout(7500);
      await workspaceReady(page);
      await page.waitForFunction(()=>window.__ws.envStore.loaded);
      await page.evaluate(()=>__ws.open({kind:'settings',at:'environments'}));
      await page.locator('.env-projects').filter({hasText:'Atlas'}).last().waitFor();
      await finishMotion(page);
      await page.screenshot({path:path.join(output,`environments-${width}.png`),animations:'disabled'});
      const moved = await page.evaluate(args=>__ws.call('host.environment_board_transfer',args),{project,owner:dev});
      assert.equal(moved.owner,dev);
      await page.context().close();
      const give=await open(browser,{label:'workspace',url:http.url,viewport:{width,height:760},dpr:1,init,records:boardWindow(records,project),projectFixture:fixture,query:'?project='+project+'&window=w1'});
      give.setDefaultTimeout(7500);
      await workspaceReady(give);
      await give.getByRole('button',{name:'Notes 1',exact:true}).click();
      const card=give.locator('[data-note-id="build-note"] .pb-preview').first();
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
        assert.match(receipt,/^Queued board edit [0-9a-f-]{36}\.$/);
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
      const pending = discard => conflict.evaluate(args=>__ws.call('host.environment_board_pending',args),
        {project_id:project,target:dev,discard});
      const [edit] = await pending();
      assert.equal(edit.request,'pending-note');
      assert.deepEqual(await pending(edit.request),[]);
      assert.deepEqual(conflict.errors,[]);
      await conflict.context().close();
    }
  } finally {await browser?.close();await http.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
