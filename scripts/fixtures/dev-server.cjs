// A real Vite project made afresh by each engine. Its own HMR channel reports
// rendering and isolation, including in the native child which has no test IPC.
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { temporaryFolder } = require('../test-folder.cjs');
const { pageService } = require('../page-service.cjs');
const repo = path.resolve(__dirname, '../..');
const project = '01930000-0000-7000-8000-000000000033';
// The core as cargo builds it, in the shared target folder where one is set.
const exe = path.join(process.env.CARGO_TARGET_DIR || path.join(repo, 'core/target'), 'debug/align52');

async function devFixture() {
  const temp = temporaryFolder('/private/tmp/align52-dev-');
  const root = path.join(temp, 'Tidepool'),
    home = path.join(temp, 'home');
  fs.mkdirSync(root);
  const write = (name, text) => fs.writeFileSync(path.join(root, name), text);
  const env = {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8',
    HOME: home,
    USERPROFILE: home,
    CFFIXED_USER_HOME: home,
    TMPDIR: temp,
    TEMP: temp,
    TMP: temp,
    ALIGN52_DEBUG: '1',
    ALIGN52_PASSIVE: '1',
    ALIGN52_PAGE_FIXTURE: '1',
    ALIGN52_DATA: path.join(temp, 'data'),
    ALIGN52_CORE_EXE: exe,
    ALIGN52_CORE_BUILD: '4.0.2+preview-fixture',
  };
  // npm and node in the fake home take precedence over machine-wide packages.
  const bin = path.join(home, '.local/bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  const npm = process.env.PATH.split(path.delimiter)
    .map((p) => path.join(p, 'npm'))
    .find((p) => fs.existsSync(p));
  fs.symlinkSync(fs.realpathSync(npm), path.join(bin, 'npm'));
  write('.npmrc', 'update-notifier=false\noffline=true\nprogress=false\n');
  write(
    'package.json',
    JSON.stringify({ name: 'tidepool', private: true, type: 'module', scripts: { dev: 'node serve.mjs' } }),
  );
  write(
    'index.html',
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tidepool</title><link rel="stylesheet" href="/pool.css"><main><header>Tidepool <span>Training log</span></header>
<section><small>Pool session</small><h1>Even splits</h1><p>6 × 100 m freestyle</p></section>
<figure><figcaption>Lap pace <span>seconds / 100 m</span></figcaption><div id="lanes"></div></figure>
<footer><span>Fastest split</span><strong id="pace"></strong></footer></main><script type="module" src="/app.js"></script>`,
  );
  write(
    'pool.css',
    `*{box-sizing:border-box}body{margin:0;background:#f4f3e9;color:#163f3d;font:16px system-ui}main{max-width:780px;margin:auto;padding:clamp(16px,5vw,44px)}
header,figcaption,footer,.lap{display:flex;align-items:center;justify-content:space-between;gap:12px}
header{font-weight:750;border-bottom:1px solid #aebfb4;padding-bottom:16px}header span,figcaption span{font-size:12px;font-weight:450}
section{margin:44px 0 32px}small{font-size:12px}h1{font:clamp(36px,8vw,64px)/1.1 Georgia,serif;letter-spacing:-.05em;margin:8px 0}p{margin:0}
figure{margin:0}figcaption{font-weight:650;padding-bottom:12px}.lap{padding:10px 0;border-top:1px solid #ccd4c7;font-variant-numeric:tabular-nums;font-size:13px}.lap i{display:block;height:8px;background:#33756b}.lap b{width:3ch}.track{flex:1}
footer{margin-top:24px;padding-top:16px;border-top:1px solid #98ada1}strong{font:32px Georgia,serif}`,
  );
  const app = (fastest) => `const splits=[50,49,48,49,48,${fastest}];
document.querySelector('#lanes').innerHTML=splits.map((s,i)=>'<div class="lap"><b>'+String(i+1).padStart(2,'0')+'</b><div class="track"><i style="width:'+((s-35)*6)+'%"></i></div><span>'+s+' s</span></div>').join('');
document.querySelector('#pace').textContent=Math.min(...splits)+' s';
const hot=import.meta.hot; const instance=window.instance ||= crypto.randomUUID();
const previous=window.previous ??= (localStorage.getItem('fixture-visit') || 'fresh');
localStorage.setItem('fixture-visit',instance);
const report=()=>hot.send('fixture:report',{previous,pace:document.querySelector('#pace').textContent,instance,path:location.pathname,
  bridge:!!(window.__TAURI_INTERNALS__||window.__TAURI__||window.webkit?.messageHandlers?.ipc||window.chrome?.webview?.hostObjects),
  storage:localStorage.getItem('align52-workspace-test')});
import.meta.hot.accept(); hot.on('fixture:ping',report); hot.on('fixture:go',u=>location.assign(u)); hot.on('fixture:link',url=>{const a=document.createElement('a');a.href=url;a.click()}); report();`;
  write('app.js', app(47));
  const vite = pathToFileURL(path.join(repo, 'ui/node_modules/vite/dist/node/index.js')).href;
  write(
    'serve.mjs',
    `import {createServer} from ${JSON.stringify(vite)};
import {execFile} from 'node:child_process';
const reports=[];const waiters=[];
const server=await createServer({configFile:false,server:{host:'127.0.0.1',port:0},plugins:[{name:'fixture',configureServer(v){
  v.ws.on('fixture:report',r=>{if(waiters.length)waiters.shift()(r);else reports.push(r)});
  v.middlewares.use('/__next',(req,res)=>{const send=r=>res.end(JSON.stringify(r));if(reports.length)send(reports.shift());else waiters.push(send)});
  v.middlewares.use('/__ping',(req,res)=>{v.ws.send('fixture:ping');res.end()});
  v.middlewares.use('/__link',(req,res)=>{v.ws.send('fixture:link','http://localhost:'+v.httpServer.address().port+'/outside');res.end()});
  v.middlewares.use('/__go',(req,res)=>{v.ws.send('fixture:go','/leave');res.end()});
  v.middlewares.use('/leave',(req,res)=>{res.writeHead(302,{Location:'http://localhost:'+v.httpServer.address().port+'/outside'}).end()});
  v.middlewares.use('/__read',(req,res)=>execFile(${JSON.stringify(exe)},['read'],(err,out)=>{res.statusCode=err?500:200;res.end(out||String(err))}));
  v.middlewares.use('/__end',(req,res)=>{res.end();setImmediate(()=>v.close())});
}}]});await server.listen();server.printUrls();`,
  );
  const core = await pageService(temp, bin, env, exe);
  const index = () => core.rpc('pages.list', { project_id: project });
  try {
    await core.rpc('project.add', { id: project, folder: root });
    await core.rpc('pages.upload', {
      name: 'pace.html',
      offset: 0,
      bytes: [
        ...Buffer.from(
          `<html><body style="margin:0;background:#f4f3e9;color:#163f3d"><main style="height:600px;background:#f4f3e9;padding:40px 56px;font:28px system-ui"><p>Pool session</p><h1 style="font:72px Georgia,serif;margin:16px 0">Even splits</h1><p>6 × 100 m freestyle</p><svg viewBox="0 0 300 82" width="800" height="210" xmlns="http://www.w3.org/2000/svg"><g fill="#33756b"><rect y="0" width="268" height="7"/><rect y="14" width="246" height="7"/><rect y="28" width="222" height="7"/><rect y="42" width="246" height="7"/><rect y="56" width="222" height="7"/><rect y="70" width="201" height="7"/></g></svg></main></body></html>`,
        ),
      ],
    });
    await core.rpc('pages.edit', {
      project_id: project,
      edit: {
        kind: 'show',
        files: ['pace.html'],
        title: 'Lap pace layout',
        name: 'lap-pace',
        threads: [],
        anchors: [],
        pieces: [],
      },
    });
    await core.rpc('pages.edit', {
      project_id: project,
      edit: { kind: 'place', name: 'lap-pace', place: { x: 72, y: 144 } },
    });
    return {
      project,
      root,
      repo,
      temp,
      env,
      core,
      index,
      change: () => write('app.js', app(46)),
      close: () => core.close(),
    };
  } catch (e) {
    await core.close();
    throw e;
  }
}
async function request(address, route) {
  const response = await fetch(new URL(route, address), { signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw Error(route + ' ' + response.status);
  return response.text();
}
function verify(report, pace) {
  require('node:assert/strict').deepEqual(
    [report.pace, report.path, report.bridge, report.storage],
    [pace, '/', false, null],
  );
}
module.exports = { devFixture, request, verify };
