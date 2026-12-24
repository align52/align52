// Headless WebKit, two independent window connections and the real core/PTY.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { webkit } = require('playwright');
const { serve } = require('../motion-pages.cjs');
const { chooseAgent } = require('../composer-foot.cjs');
const { temporaryFolder } = require('../test-folder.cjs');
const { pageService, connectPage } = require('../page-service.cjs');
const root = path.resolve(__dirname, '../..');
const word = 'later';
const first = `--"Grüße" '雪'
`.padEnd(20000, 'a');
const target = '019a8b6c-7d10-7000-8000-000000000305';
const project = '019a8b6c-7d10-7000-8000-000000000101';

async function rawPi() {
  const checkout = process.cwd();
  const marker = name => path.join(checkout, name);
  // Load the shipped Pi extension and apply its input handler to the positional
  // message as Pi 0.73 does. The executable receives the actual launch argv.
  let onInput;
  const extension = await import(require('node:url').pathToFileURL(process.argv[process.argv.indexOf('-e')+1]));
  extension.default({on(name, handler) { if (name==='input') onInput=handler; }});
  const input = process.argv.at(-1);
  const decoded = onInput?.({text:input})?.text ?? input;
  fs.writeFileSync(marker('argument'),decoded);
  const bytes = [];
  process.stdin.setRawMode(true);
  process.stdin.on('data', chunk => bytes.push(chunk));
  process.stdout.write('\x1b[2J\x1b[HTrust project folder?\r\n> 1. Yes\r\n  2. No');
  const stop = setTimeout(() => process.exit(1), 90000);
  const watch = fs.watch(checkout, () => {
    if (fs.existsSync(marker('send-ready')) && !fs.existsSync(marker('before-ready'))) {
      execFileSync(process.env.ALIGN52_PAGES_EXE, ['hook','pi'], {
        input: JSON.stringify({event:'session_start', at:'startup', signed:true}),
      });
      fs.writeFileSync(marker('before-ready'), Buffer.concat(bytes));
    } else if (fs.existsSync(marker('next-menu')) && !fs.existsSync(marker('second-question'))) {
      process.stdout.write('\x1b[2J\x1b[HUse /login to log into a provider');
      fs.writeFileSync(marker('second-question'), '');
    } else if (fs.existsSync(marker('close-menu')) && !fs.existsSync(marker('before-close'))) {
      fs.writeFileSync(marker('before-close'), Buffer.concat(bytes));
      process.stdout.write('\x1b[2J\x1b[HReady for a prompt');
      execFileSync(process.env.ALIGN52_PAGES_EXE,['hook','pi'], {
        input: JSON.stringify({event:'before_agent_start',at:'first-turn',prompt:decoded}),
      });
    } else if (fs.existsSync(marker('finish'))) {
      clearTimeout(stop);
      watch.close();
      fs.writeFileSync(marker('received'),Buffer.concat(bytes));
      process.exit(0);
    }
  });
  // An acknowledgement of the PTY read lets the test end on complete delivery.
  process.stdin.on('data', () => {
    if (Buffer.concat(bytes).includes(13)) fs.writeFileSync(marker('read-line'), '');
  });
}

async function observeFile(file) {
  if (fs.existsSync(file)) return;
  await new Promise((ok, no) => {
    const done = () => { watcher.close(); clearTimeout(deadline); ok(); };
    const watcher = fs.watch(path.dirname(file), () => { if (fs.existsSync(file)) done(); });
    const deadline = setTimeout(() => { watcher.close(); no(Error('Missing ' + path.basename(file))); }, 20000);
    if (fs.existsSync(file)) done();
  });
}

async function visit(browser, server, route, shots, executable) {
  const temp = temporaryFolder('/private/tmp/align52-gate-');
  const home = path.join(temp,'home'), bin = path.join(home,'.local/bin'), checkout = path.join(temp,'checkout');
  fs.mkdirSync(bin,{recursive:true}); fs.mkdirSync(checkout);
  for (const other of ['claude','codex','opencode','agy'])
    fs.writeFileSync(path.join(bin,other),'#!/bin/sh\nexit 1\n',{mode:0o700});
  fs.symlinkSync(process.execPath, path.join(home,'node'));
  fs.symlinkSync(__filename, path.join(home,'gate.cjs'));
  fs.writeFileSync(path.join(bin,'pi'), `#!/bin/sh
case "$1" in
--version) echo 0.73.1; exit;;
--offline) printf 'provider model\\nfixture local\\n'; exit;;
esac
exec "$HOME/node" "$HOME/gate.cjs" --fixture-pi "$@"
`, {mode:0o700});
  const env = {HOME:home, PATH:bin+':/usr/bin:/bin', SHELL:'/bin/sh', LANG:'en_US.UTF-8',
    ALIGN52_REMOTE_SERVICE: route === 'remote' ? '1' : '0'};
  const core = await pageService(temp,bin,env,executable);
  const context = await browser.newContext({viewport:{width:1180,height:760}});
  try {
    await core.rpc('project.add',{id:project,folder:checkout});
    await core.rpc('agents.detect',{agents:['pi'],unchecked:false});
    const page = await context.newPage();
    const remote = route === 'remote' && {id:target,name:'Bench',hops:[{kind:'ssh',host:'bench'}],state:'online',offline:false,generation:1};
    await connectPage(page,core,server.url,'',true,remote);
    await page.waitForFunction(id => window.__ws?.records.projects.has(id),project);
    await page.evaluate(id=>__ws.show(id),project);
    let sheetPage = page;
    if (route === 'handoff') {
      sheetPage = await context.newPage();
      await connectPage(sheetPage,core,server.url,'?session-sheet',true);
    } else {
      await page.getByRole('button',{name:'New session',exact:true}).click();
    }
    const sheet = route === 'handoff' ? sheetPage.getByRole('dialog',{name:'New session'}) : sheetPage.locator('.new-composer');
    await sheet.waitFor();
    if (remote) assert.equal(await page.evaluate(()=>__ws.placeInFocus().target),remote.id);
    if (route === 'handoff') {
      await sheet.getByRole('button',{name:/^Agent/}).click();
      await sheetPage.getByRole('menuitemradio',{name:'Pi',exact:true}).click();
    } else await chooseAgent(page,'Pi');
    await sheet.locator('textarea').fill(first);
    await sheet.getByRole('button',{name:'Start and send',exact:true}).click({timeout:8000}).catch(async error => {
      console.error(route, await sheet.innerText(), await page.evaluate(()=>({target:__ws.records.activeTarget, installed:[...__ws.records.agents.values()].map(a=>[a.id,a.installed])})));
      throw error;
    });
    const asks = () => [...__ws.records.questions.values()].some(q=>q.state==='open' && q.prompt==='Pi is asking whether to trust this folder');
    await page.waitForFunction(asks);
    assert.deepEqual(fs.readFileSync(path.join(checkout,'argument')),Buffer.from(first));
    const session = await page.evaluate(()=>[...__ws.records.sessions.values()][0].id);
    const followup = core.rpc('pages.give',{project_id:project,session_id:session,text:word,bracketed:false});
    followup.catch(()=>{});
    await page.getByText('Prompt waiting',{exact:true}).first().waitFor({timeout:8000}).catch(async e=>{
      console.error(route,await page.evaluate(()=>({sessions:[...__ws.records.sessions.values()].map(s=>[s.agent,s.state,s.activity]),text:document.body.innerText.slice(-3400)})));
      throw e;
    });
    if (shots && route==='laptop') {
      for (const width of [1180,720]) {
        await page.setViewportSize({width,height:760});
        const area=page.locator(width===720 ? '.win.solo .strip.attn .meta' : '.win:not(.solo) .side');
        const waiting=area.getByText('Prompt waiting',{exact:true}).first();
        await waiting.waitFor({timeout:8000}).catch(async error=>{
          console.error('Width',width,await page.evaluate(()=>({body:document.body.innerText.slice(-2500),session:[...__ws.records.sessions.values()].map(s=>[s.state,s.activity])})));
          throw error;
        });
        await page.screenshot({path:path.join(shots,'prompt-waiting-'+width+'.png'),animations:'disabled'});
      }
    }
    const marker = name=>path.join(checkout,name);
    fs.writeFileSync(marker('send-ready'),'');
    await observeFile(marker('before-ready'));
    assert.equal(fs.readFileSync(marker('before-ready')).length,0);
    assert.equal(await page.evaluate(asks),true);
    fs.writeFileSync(marker('next-menu'),'');
    await page.waitForFunction(()=>[...__ws.records.questions.values()]
      .some(q=>q.state==='open' && q.prompt==='Pi is asking you to sign in'));
    assert.equal(await page.evaluate(asks),false);
    fs.writeFileSync(marker('close-menu'),'');
    await observeFile(marker('read-line'));
    await followup;
    fs.writeFileSync(marker('finish'),'');
    await observeFile(marker('received'));
    assert.equal(fs.readFileSync(marker('before-close')).length,0);
    assert.equal(fs.readFileSync(marker('received'),'utf8'),word+'\r');
    console.log(route+' 20,000-character first argument; queued follow-up delivered once after both dialogs.');
  } finally { await context.close(); await core.close(); }
}

async function main() {
  const shots=process.argv[2]; if (shots) fs.mkdirSync(shots,{recursive:true});
  // The fixture-feature inventory intentionally excludes installed provider names.
  // Use the production core with private stand-in executables in its own HOME.
  const native = execFileSync('rustc',['-vV'], {encoding:'utf8'}).match(/^host: (.+)$/m)[1];
  const executable=path.join(root, 'host/binaries', 'align52-' + native);
  assert.equal(fs.readFileSync(path.join(root,'host/binaries/build.txt'),'utf8'),
    execFileSync(process.execPath,[path.join(root,'host/scripts/core-build.cjs')],{encoding:'utf8'}), 'Run host/scripts/build-core.sh first.');
  const server=await serve(path.join(root,'ui/dist'));
  const browser=await webkit.launch({headless:true});
  try { for (const route of ['laptop','handoff','remote']) await visit(browser,server,route,shots,executable); }
  finally { await browser.close(); await server.close(); }
}
if (process.argv[2]==='--fixture-pi') rawPi();
else main().catch(e=>{ console.error(e); process.exitCode=1; });
