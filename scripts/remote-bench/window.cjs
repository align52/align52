// Drive the built macOS window over its debug channel inside bench.py's private network and home.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { launch, DEBUG, root, sleep } = require('../app-driver.cjs');

const e = process.env;
const home = e.HOME;
assert.ok(e.A52RT_SSH_CONFIG && path.dirname(e.A52RT_SSH_CONFIG) === home && path.basename(home).startsWith('a52rt-'));
const scratch = fs.mkdtempSync(path.join(root, 'build/a52rt-window-'));
const shots = path.join(root, 'docs/build/remote-join-1-pictures');
const bin = path.join(scratch, 'bin');
const contents = path.join(scratch, 'Bench.app/Contents');
const executable = path.join(contents, 'MacOS/align52-app');
const env = Object.fromEntries(Object.keys(e).map(k => [k, undefined]));
const docker = (...args) => execFileSync('docker', args, { timeout: 20000, encoding: 'utf8' });
const appEnv = () => ({
  ...env, ALIGN52_DATA: undefined, ALIGN52_SOCKET: undefined, ALIGN52_PICK: undefined, HOME: home, USER: 'bench', LOGNAME: 'bench', CFFIXED_USER_HOME: home,
  XDG_CONFIG_HOME: path.join(home, '.config'), SHELL: '/bin/zsh', PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin',
  DOCKER_HOST: e.DOCKER_HOST || docker('context','inspect','--format','{{.Endpoints.docker.Host}}').trim(),
  A52RT_SANDBOX_PREFIX: e.A52RT_SANDBOX_PREFIX,
  DOCKER_CONFIG: path.join(home,'.docker'), TMPDIR: home, ALIGN52_DEBUG: '1', ALIGN52_PASSIVE: '1',
});
let app;
const ask = (expr,arg) => app.ask('workspace',expr,arg,6000);
async function wait(expr, what, seconds=25) {
  const end = Date.now() + seconds*1000;
  let last;
  do {
    try { if (await ask(expr)) return; } catch (error) { last = error; }
    await sleep(100);
  } while (Date.now() < end);
  const state = await ask("({target:window.__ws?.records.activeTarget,view:window.__ws?.ui.view,sheet:window.__ws?.ui.sheet?.kind,rollouts:[...window.__ws?.envStore.rollouts.values()||[]].map(v=>[v.phase,v.code]),ready:window.__ws?.ui.ready})").catch(()=>null);
  throw Error(what + ' ' + JSON.stringify(state) + (last ? ' ' + last.message : ''));
}
async function click(sel) {
  await wait('!!document.querySelector('+JSON.stringify(sel)+')','Missing '+sel);
  await ask(s => {document.querySelector(s).click(); return true},sel);
}
// The fixture machines have this one agent, so it is chosen as soon as it is found.
const agentShown = () => wait(`document.querySelector('.composer-foot [aria-label="Agent"]')?.textContent==='Claude Code'`,'Claude Code in New session');
async function photograph(name) {
  for (const width of [720,1180]) {
    console.log('Capturing '+name+' '+width);
    app.send('resize workspace '+width+' 760');
    await wait('innerWidth === '+width, 'Window width '+width);
    if (name.startsWith('session-')) {
      await wait('__ws.ui.narrow === (innerWidth < 800)','Finish the workspace resize');
      if (width === 720 && !await ask('__ws.ui.peek')) await click('.lead button[aria-label="Show sidebar"]');
      await wait("!!document.querySelector('.side .srow[data-target]') && document.querySelector('.side').getBoundingClientRect().right > 150",'Reveal the tagged sidebar row');
    }
    if (name.startsWith('sign-in-') && name !== 'sign-in-host_key') {
      assert.ok(await ask("((el,s)=>!!el?.closest('.kit-field-box') && s.boxShadow==='none' && s.outlineStyle==='none' && ['Top','Right','Bottom','Left'].every(k=>s['border'+k+'Width']==='0px'))(document.querySelector('.rt-prompt-input'), getComputedStyle(document.querySelector('.rt-prompt-input')))"),'The sign-in field uses the borderless kit field family');
    }
    await ask('document.getAnimations().filter(a=>a.effect?.getTiming().iterations !== Infinity).forEach(a=>a.finish())');
    await ask('document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))))');
    const file = path.join(shots, name+'-'+width+'.png');
    await app.snapshot('workspace',file);
    assert.ok(app.events.at(-1)?.ok !== false && fs.statSync(file).size > 4000, file);
  }
  console.log('Photographed '+name);
}
async function boot() {
  app = await launch({exe:executable,fixtureWindowOnly:true,env:appEnv()});
  app.send('front');
  await wait('window.__ws?.ui.ready','The native workspace did not start');
}
async function settings() {
  await ask("(__ws.open({kind:'settings',at:'environments'}),true)");
  await wait("!!document.querySelector('[data-env-pane]') && __ws.envStore.loaded",'Read environments');
}
async function add(name) {
  if (!await ask("!!document.querySelector('[data-env-discover]')")) await click('.env-add-btn');
  const sel = '.env-found .env-name';
  await wait('[...document.querySelectorAll('+JSON.stringify(sel)+')].some(n=>n.textContent==='+JSON.stringify(name)+')','Discover '+name);
  await ask(name => { [...document.querySelectorAll('.env-found .env-name')].find(n=>n.textContent===name).click(); return true },name);
  await wait('__ws.envStore.environments.some(e=>e.name==='+JSON.stringify(name)+')','Save '+name);
  return ask(name=>__ws.envStore.environments.find(e=>e.name===name).id,name);
}
async function prompt(kind, take) {
  const sel = '[data-signin="'+kind+'"]';
  await wait('!!document.querySelector('+JSON.stringify(sel)+')','Receive '+kind+' challenge');
  if (take) await photograph('sign-in-'+kind);
  if (kind==='host_key') await click(sel+' .key');
  else await ask(({sel,answer})=>{
    const f=document.querySelector(sel+' form'); f.querySelector('input').value=answer; f.requestSubmit(); return true;
  },{sel,answer:fs.readFileSync(e.A52RT_PASSWORD_FILE,'utf8').trim()});
}
async function route(id, auth, take=false) {
  if (auth) await prompt(auth,take);
  await wait('window.__ws?.ui.ready && __ws.records.activeTarget === '+JSON.stringify(id),'Bind destination '+id,45);
}
const nested = 'a52rt-child';
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
function inBox(box, args, input) {
  const cmd = ['exec', ...(input ? ['-i'] : []), box, ...args];
  const options = { input, encoding:'utf8', timeout:20000 };
  if (box === nested) return execFileSync('ssh',['-F',e.A52RT_SSH_CONFIG,'a52rt-guest',['docker',...cmd].map(quote).join(' ')],options);
  return execFileSync('docker',cmd,options);
}
function put(box, file, content, executable=false) {
  const data = Buffer.from(content);
  const digest = crypto.createHash('sha256').update(data).digest('hex');
  inBox(box,['sh','-ec','cat > "$1"; test "$(sha256sum < "$1" | cut -d" " -f1)" = "$2"; chmod "$3" "$1"','fixture',file,digest,executable?'755':'644'],data);
}
function installAgent(box, command = '/usr/local/bin/claude') {
  put(box,'/opt/a52rt-question.json',fs.readFileSync(path.join(root,'core/tests/fixtures/agents/claude/permission-request-bash.json')));
  put(box,command,fs.readFileSync(path.join(__dirname,'question-agent.sh')),true);
}
function countUploads(box) {
  put(box,'/usr/local/bin/gzip',`#!/bin/sh
set -eu
echo push >> "$HOME/a52rt-uploads"
if [ -e "$HOME/a52rt-hold-upload" ]; then
  timeout 45 sh -c 'while test -e "$HOME/a52rt-hold-upload"; do sleep .1; done'
fi
exec /bin/gzip "$@"
`,true);
}
const uploads = box => Number(inBox(box,['sh','-c','cat /home/bench/a52rt-uploads /root/a52rt-uploads 2>/dev/null | wc -l']));
async function projectAndAgent(box) {
  inBox(box,['sh','-ec','mkdir -p /opt/bench-project; chmod 777 /opt/bench-project']);
  const project = await ask("__ws.call('project.add',{id:__ws.uuid7(),folder:'/opt/bench-project'})");
  await ask(id=>{__ws.dismiss();__ws.show(id);return true},project);
  const detected=await ask("__ws.call('agents.detect',{agents:['claude'],unchecked:false}).then(r=>r.agents.map(a=>[a.id,a.installed,a.supported]))");
  assert.deepEqual(detected,[['claude',true,true]], 'Remote fixture detection');
  await click('.bar .newt');
  await agentShown();
  await click('.new-composer [aria-label="Start"]');
  await wait("!!document.querySelector('.strip [data-question] .ans')",'Receive the fixture question',30);
  const term=await ask("__ws.records.sessions.get([...__ws.records.questions.values()].find(q=>q.state==='open')?.session_id)?.terminal_id");
  await click('.strip [data-question] .ans');
  await wait("[...__ws.records.questions.values()].some(q=>q.state==='answered')",'Record the answer');
  const end=Date.now()+10000;
  while (inBox(box,['sh','-c','if test -e /home/bench/a52rt-answered || test -e /root/a52rt-answered; then echo received; fi']).trim()!=='received') {
    if (Date.now()>=end) throw Error('The agent did not receive the decision');
    await sleep(100);
  }
  return term || await ask("[...__ws.records.terminals.keys()].at(-1)");
}
async function dropAndReturn(id,term) {
  const generation=await ask(id=>__ws.records.forTarget(id).generation,id);
  const pid=Number(fs.readFileSync(path.join(home,'bench-ssh.pid'),'utf8'));
  assert.ok(Number.isInteger(pid) && pid>1);
  assert.match(execFileSync('ps',['-p',String(pid),'-o','comm='],{encoding:'utf8'}).trim(),/(^|\/)ssh$/);
  const gate=path.join(home,'reconnect');
  execFileSync('mkfifo',[gate]);
  process.kill(pid,'SIGTERM');
  await wait('__ws.envStore.isTargetOffline('+JSON.stringify(id)+')','Mark the lost link offline');
  await photograph('session-offline');
  // Join the named pipe only after the new SSH process has opened it.
  execFileSync('perl',['-e','alarm 15; open my $f, ">", $ARGV[0] or die; print $f "ok\n"',gate],{timeout:17000});
  fs.unlinkSync(gate);
  await wait("!!document.querySelector('[data-signin=password]')",'Ask for the reconnect sign-in');
  await wait('__ws.envStore.isTargetReconnecting('+JSON.stringify(id)+')','Show the reconnecting row');
  await photograph('session-reconnecting');
  await prompt('password',false);
  await wait('__ws.records.forTarget('+JSON.stringify(id)+').generation > '+generation+' && __ws.records.terminals.get('+JSON.stringify(term)+')?.state === "running" && !__ws.envStore.lost.has('+JSON.stringify(id)+')','Resume the same terminal on the new link');
  console.log('The native window recovered the same live terminal after its SSH adapter was dropped');
}
async function restart(id,auth,term) {
  await app.closeHost(); await app.quit(); await boot();
  await route(id,auth);
  await wait('__ws.records.terminals.get('+JSON.stringify(term)+')?.state === "running"','Reattach to the original live terminal');
}
// Hand the prepared bench to the owner. Opening and quitting the app are explicit shell commands.
async function ownerShell() {
  const shell = spawn('/bin/bash', ['--noprofile', '--norc'], {
    stdio: 'inherit',
    env: { ...appEnv(), ALIGN52_DEBUG: undefined, HISTFILE: '/dev/null', PS1: 'a52rt> ',
      A52RT_APP: executable, A52RT_SSH: e.A52RT_SSH, A52RT_DEBIAN: e.A52RT_DEBIAN, A52RT_CHECKOUT: e.A52RT_CHECKOUT },
  });
  const stop = () => shell.kill('SIGKILL');
  const timer = setTimeout(stop, 15 * 60 * 1000);
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGHUP', stop);
  try {
    console.log('The private bench is ready for 15 minutes. Start the window with "$A52RT_APP" </dev/null >/dev/null 2>&1 &');
    const code = await new Promise((resolve, reject) => {
      shell.once('error', reject);
      shell.once('exit', resolve);
    });
    if (code !== 0) throw Error('The bench shell ended early.');
  } finally {
    clearTimeout(timer);
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
    process.off('SIGHUP', stop);
  }
}
async function run() {
  fs.mkdirSync(bin,{recursive:true});
  fs.mkdirSync(path.dirname(executable),{recursive:true});
  fs.mkdirSync(path.join(contents,'Resources'),{recursive:true});
  fs.mkdirSync(shots,{recursive:true});
  fs.mkdirSync(path.join(home,'.ssh'),{recursive:true,mode:0o700});
  fs.mkdirSync(path.join(home,'.align52'),{recursive:true});
  fs.mkdirSync(path.join(scratch,'installs'));
  fs.symlinkSync(path.join(scratch,'installs'),path.join(home,'.align52/installs'));
  const config = fs.readFileSync(e.A52RT_SSH_CONFIG,'utf8');
  const endpoint = config.match(/^Host a52rt-ssh\n((?:  .*\n)+)/m)[1];
  const encrypted = path.join(home,'encrypted');
  fs.copyFileSync(path.join(home,'identity'),encrypted); fs.chmodSync(encrypted,0o600);
  execFileSync('ssh-keygen',['-q','-p','-P','','-f',encrypted],{stdio:['ignore','ignore','pipe'],timeout:10000});
  const known = path.join(home,'new-hosts');
  fs.writeFileSync(known,'',{mode:0o600});
  fs.writeFileSync(path.join(home,'.ssh/config'),
    'Host a52rt-ssh\n  PreferredAuthentications password\n  UserKnownHostsFile "'+known+'"\n'+
    'Host a52rt-locked\n  IdentityFile "'+encrypted+'"\n'+endpoint+
    'Host a52rt-code\n'+endpoint+config,{mode:0o600});
  fs.writeFileSync(path.join(bin,'ssh'),'#!/bin/sh\ncase " $* " in *" a52rt-ssh "*) echo $$ > "$HOME/bench-ssh.pid"; if test -p "$HOME/reconnect"; then /usr/bin/perl -e \'alarm 50; open my $gate, "<", $ARGV[0] or die; <$gate>\' "$HOME/reconnect" || exit 1; fi ;; esac\ncase " $* " in *" a52rt-code "*) "$SSH_ASKPASS" "Verification code for the bench" >/dev/null || exit 1 ;; esac\nexec /usr/bin/ssh "$@"\n',{mode:0o755});
  fs.linkSync(DEBUG,executable);
  fs.linkSync(path.join(path.dirname(DEBUG),'align52'),path.join(contents,'MacOS/align52'));
  fs.cpSync(path.join(root,'host/binaries/remote-linux'),path.join(contents,'Resources/remote-linux'),{recursive:true});
  fs.writeFileSync(path.join(contents,'Info.plist'),'<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>org.align52.bench.'+crypto.randomUUID()+'</string><key>CFBundleExecutable</key><string>align52-app</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  const cli=execFileSync('/usr/bin/which',['docker'],{encoding:'utf8'}).trim();
  assert.match(cli,/^\/[\w/.-]+$/);
  const prefix=e.A52RT_DEBIAN.slice(0,-'debian'.length);
  assert.match(prefix,/^a52rt-[a-f0-9]+-$/);
  fs.writeFileSync(path.join(bin,'docker'),'#!/bin/sh\ncase "$1" in\nps) shift; exec '+cli+' ps --filter name=^/'+prefix+' "$@";;\nexec) exec '+cli+' "$@";;\nesac\nexit 1\n',{mode:0o755});
  if (e.A52RT_CHECKOUT) {
    // The local Docker CLI serves the sandbox manager. Discovery and cleanup stay within this bench.
    const sandboxPrefix = e.A52RT_SANDBOX_PREFIX;
    assert.equal(sandboxPrefix, prefix+'sb-');
    fs.writeFileSync(path.join(bin,'docker'), `#!/bin/sh
case "$1" in
  ps) shift; exec ${cli} ps --filter name=^/${prefix} "$@" ;;
  exec) exec ${cli} "$@" ;;
  image) [ "$2" = inspect ] && exec ${cli} "$@" ;;
  run) case " $* " in *" --name ${sandboxPrefix}"*" --label com.align52.sandbox=1 "*) exec ${cli} "$@" ;; esac ;;
  inspect|rm) for last do :; done; case "$last" in ${sandboxPrefix}*) exec ${cli} "$@" ;; esac ;;
  network) case "$2" in
    ls) shift 2; exec ${cli} network ls --filter name=${sandboxPrefix} "$@" ;;
    create|connect|inspect|rm) for last do :; done; case "$last" in ${sandboxPrefix}*) exec ${cli} "$@" ;; esac ;;
  esac ;;
esac
exit 1
`, {mode:0o755});
  }
  for (const name of [e.A52RT_DEBIAN,e.A52RT_SSH,e.A52RT_JUMP,e.A52RT_INSIDE]) {
    const installed=docker('exec',name,'sh','-c','for p in claude codex pi opencode agy; do command -v "$p" || :; done').trim();
    console.log(path.basename(name)+': '+(installed || 'no installed agent command'));
  }
  const boxes = [e.A52RT_SSH,e.A52RT_JUMP,e.A52RT_INSIDE,e.A52RT_DEBIAN];
  if (e.A52RT_GUEST) boxes.push(nested);
  for (const box of boxes) {
    countUploads(box);
    if (box !== e.A52RT_DEBIAN) installAgent(box);
  }
  inBox(e.A52RT_SSH,['touch','/home/bench/a52rt-hold-upload']);
  for (const [command,version] of [['claude','2.1.326 (Claude Code)'],['codex','codex-cli 0.125.0']]) {
    fs.writeFileSync(path.join(bin,command),'#!/bin/sh\ncase "$1" in --version) echo "'+version+'";; *) exit 1 ;; esac\n',{mode:0o755});
  }
  if (process.argv.includes('--owner-shell')) {
    fs.mkdirSync(path.join(home,'bench-project'));
    for (const box of boxes) inBox(box,['sh','-ec','mkdir -p /opt/bench-project && chmod 777 /opt/bench-project']);
    if (e.A52RT_CHECKOUT) {
      const folder = path.join(home,'bench-project');
      const origin = 'https://example.invalid/align52/bench.git';
      const git = (...args) => execFileSync('git',['-C',folder,...args],{env:{HOME:home,PATH:'/usr/bin:/bin',GIT_CONFIG_NOSYSTEM:'1'},timeout:10000});
      git('init','-q','-b','main');
      git('remote','add','origin',origin);
      fs.writeFileSync(path.join(folder,'decision.md'),'# Review the checkout\n');
      git('add','decision.md');
      git('-c','user.name=Bench','-c','user.email=bench@example.invalid','commit','-qm','Seed the visual pass.');
      inBox(e.A52RT_CHECKOUT,['mkdir','-p','/opt/bench-project']);
      docker('cp',folder+'/.',e.A52RT_CHECKOUT+':/opt/bench-project');
      inBox(e.A52RT_CHECKOUT,['chown','-R','root:root','/opt/bench-project']);
      assert.equal(inBox(e.A52RT_CHECKOUT,['git','-C','/opt/bench-project','remote','get-url','origin']).trim(),origin);
      installAgent(e.A52RT_CHECKOUT, '/opt/a52rt-question-agent');
      put(e.A52RT_CHECKOUT, '/usr/local/bin/claude', `#!/bin/sh
set -eu
case "\${1:-}" in --version|-v|auth|-p|--print) exec /opt/a52rt-question-agent "$@" ;; esac
/opt/a52rt-question-agent "$@"
echo 'Board bench ready. Type show, note or quit.'
while IFS= read -r action; do
  case "$action" in
    show) align52 show decision.md --as bench-decision ;;
    note) align52 note bench-decision 'A note from the checkout.' ;;
    quit) exit ;;
    *) echo 'The card reached the checkout session.' ;;
  esac
done
`,true);
    }
    installAgent(e.A52RT_DEBIAN, '/opt/a52rt-question-agent');
    if (e.A52RT_WINDOW_VITE) require('./vite-window.cjs').prepare(e.A52RT_DEBIAN);
    return ownerShell();
  }
  await boot();
  const folder=path.join(home,'bench-project');fs.mkdirSync(folder,{recursive:true});
  const project=await ask(folder=>__ws.call('project.add',{id:__ws.uuid7(),folder}),folder);
  await ask(id=>{__ws.dismiss();__ws.show(id);return true},project);
  await ask("__ws.call('agents.detect',{agents:['claude','codex'],unchecked:false}).then(()=>true)");
  if (e.A52RT_WINDOW_CASE === 'historical') {
    const box=e.A52RT_DEBIAN;
    put(box,'/opt/a52rt-legacy',fs.readFileSync(e.A52RT_LEGACY_CORE),true);
    await settings();const id=await add(box);await click('.env-add-btn');
    docker('exec','-d',box,'sh','-ec','echo $$ > /opt/a52rt-legacy.pid; exec /opt/a52rt-legacy serve --data /root/.local/share/align52');
    inBox(box,['timeout','20','sh','-ec','until test -S /root/.local/share/align52/core.sock; do sleep .1; done']);
    await click('[data-env-id="'+id+'"] button.env-name');await route(id);
    installAgent(box);
    const term=await projectAndAgent(box);
    assert.ok(term);
    assert.equal(inBox(box,['sh','-ec','read pid < /opt/a52rt-legacy.pid; readlink /proc/$pid/exe']).trim(),'/opt/a52rt-legacy');
    assert.equal(await ask("__ws.call('core.status',{}).then(s=>s.terminals > 0)"),true);
    console.log('The joined native window answered the question through the current proxy on the still-running v4.0.1 executable.');return;
  }
  if (['preview','folder'].includes(e.A52RT_WINDOW_CASE)) {
    await settings(); const id = await add(e.A52RT_DEBIAN); await click('.env-add-btn');
    await click('[data-env-id="'+id+'"] button.env-name'); await route(id);
    const requested = '/opt/a52rt-open-folder';
    inBox(e.A52RT_DEBIAN,['mkdir','-p',requested]);
    inBox(e.A52RT_DEBIAN,['/root/.local/bin/align52','open',requested]);
    await wait("__ws.records.projects.get(__ws.ui.view)?.folder === '/opt/a52rt-open-folder'",'Show the project opened from the remote shell');
    console.log('The real reverse folder request selected the remote project in its own window');
    if (e.A52RT_WINDOW_CASE === 'folder') return;
    installAgent(e.A52RT_DEBIAN);
    const terminal = await projectAndAgent(e.A52RT_DEBIAN);
    await require('./vite-window.cjs')({ask,wait,docker,box:e.A52RT_DEBIAN,terminal}); return;
  }
  await settings(); await photograph('environments-empty');
  await ask('(__ws.dismiss(),true)'); await click('.bar .newt'); await photograph('new-session-local'); await click('.pane.focus .new-tab.on .x'); await settings();
  await wait("!!document.querySelector('.env-found')",'Show discovery');
  await photograph('environments-discovery'); await click('.env-add-btn');
  const ids = [];
  for (const name of ['a52rt-ssh','a52rt-jump','a52rt-inside',e.A52RT_DEBIAN]) ids.push(await add(name));
  await click('.env-add-btn'); await photograph('environments-four');
  await click('.env-rm'); await photograph('environments-remove'); await click('.env-removal .btn');
  await ask('(__ws.dismiss(),true)'); await click('.bar .newt'); await click('.draft-head [aria-label="Project"]');
  // Newly added machines have no project folder yet, so choose Scratch.
  await click('.draft-head [role=menuitemradio][title="Scratch"]');
  await click('.draft-head [aria-label="Machine and folder"]');
  await photograph('new-session-several'); await click('.draft-head .session-folders button[aria-label^="a52rt-ssh,"]');
  await agentShown();
  await photograph('new-session-agents'); await click('.pane.focus .new-tab.on .x');
  if (e.A52RT_GUEST) {
    await settings(); const guest = await add('a52rt-guest'); await click('.env-add-btn');
    await click('[data-env-id="'+guest+'"] button.env-name'); await route(guest);
    await settings(); ids.push(await add(nested)); await click('.env-add-btn');
  }
  for (const [i,box] of boxes.entries()) {
    await settings(); await click('[data-env-id="'+ids[i]+'"] button.env-name');
    if (i===0) {
      await prompt('host_key',true); await prompt('password',true);
      await wait("!!document.querySelector('[data-phase=push]')",'Reach the real cold transfer');
      await photograph('first-rollout');
      inBox(box,['rm','/home/bench/a52rt-hold-upload']);
    }
    await route(ids[i]);
    assert.equal(uploads(box),1,'Exactly one verified upload on the first connection');
    if (i===3) {
      await ask(id=>__ws.startRemoteSession(undefined,'claude',id),ids[i]);
      await wait("!!document.querySelector('[data-remote-folder] .rf-crumb.current')",'Choose the container folder');
      await ask("([...document.querySelectorAll('button')].find(b=>/^Open root$/.test(b.textContent.trim()) || b.textContent.trim()==='Open root↩' || b.textContent.includes('Open root'))?.click(),true)");
      await wait("!!document.querySelector('[data-missing-agent]')",'Name the missing agent on Debian');
      await photograph('container-without-agent');
      await click('[data-missing-agent] .key');
      installAgent(box);
    }
    console.log('Bound environment '+i);
    const term = await projectAndAgent(box);
    console.log('Window answered the fixture in environment '+i);
    if (i===0) await photograph('session-tag');
    if (i===3 && e.A52RT_WINDOW_VITE) {
      await require('./vite-window.cjs')({ask, wait, docker, box, terminal:term});
    }
    await restart(ids[i],i===0?'password':null,term);
    if (i===0) await dropAndReturn(ids[i],term);
    assert.equal(uploads(box),1,'A second connection must reuse the installed image');
    console.log('Window restored the same running terminal without uploading in environment '+i);
  }
  for (const [alias,kind] of [['a52rt-locked','passphrase'],['a52rt-code','challenge']]) {
    await settings(); const id = await add(alias); await click('.env-add-btn');
    await click('[data-env-id="'+id+'"] button.env-name'); await route(id,kind,true);
  }
}
run().catch(error=>{ console.error(error.message);process.exitCode=1; }).finally(async()=>{
  try { if(app) await app.quit(); } finally {
    spawnSync('pkill',['-TERM','-f',scratch+'/'],{stdio:'ignore'});
    spawnSync('pkill',['-TERM','-f',home+'/.align52/installs/'],{stdio:'ignore'});
    spawnSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister',['-u',path.join(scratch,'Bench.app')],{stdio:'ignore'});
    fs.rmSync(scratch,{recursive:true,force:true});
  }
});
