// Initial module fan-out and an HMR update through the built app's private preview.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
function prepare(box) {
  const put = (file, content) => execFileSync('docker',['exec','-i',box,'sh','-ec','cat > "/opt/a52rt-vite/$1"','fixture',file],
    { input:content,timeout:10000 });
  put('vite.config.mjs', `import fs from 'node:fs';
export default { plugins: [{ name: 'bench', configureServer(server) {
  function count(kind) {fs.appendFileSync('/opt/a52rt-vite/requests',kind+'\\n')}
  server.middlewares.use((req, res, next) => {
    if (req.url.startsWith('/fixture-painted?')) {
      fs.appendFileSync('/opt/a52rt-vite/painted',req.url.slice(17)+'\\n');
      res.end(); return;
    }
    count(req.url === '/' ? 'index' : req.url.startsWith('/module-') ? 'module' : req.url.startsWith('/@vite/client') ? 'client' : 'other');next()
  });
  server.httpServer.on('upgrade', () => count('upgrade'));
} }] }`);
  put('index.html',`<title>Align52 preview bench</title><main></main><script>window.addEventListener('error',()=>parent.postMessage({fixture:'a52rt-vite',error:true},'*'))</script><script type="module" src="/main.js"></script>`);
  put('revision.js','export const revision = 1;');
  for (let i=0;i<48;i++) put('module-'+i+'.js','export default '+i);
  put('main.js',`import { revision } from './revision.js';
const values = await Promise.all(Array.from({ length: 48 }, (_,i) => import('/module-'+i+'.js').then(m=>m.default)));
const instance = Math.random().toString(36);
function paint(revision) {
  document.querySelector('main').textContent = '48 modules, revision '+revision;
  void fetch('/fixture-painted?'+encodeURIComponent(JSON.stringify([revision,values.reduce((a,b)=>a+b),instance])));
}
paint(revision);
if (import.meta.hot) import.meta.hot.accept('./revision.js', next => paint(next.revision));`);
}

module.exports = async function viteWindow({ ask, docker, box, terminal }) {
  prepare(box);
  docker('exec','-d',box,'sh','-c','cd /opt/a52rt-vite && exec timeout 240 node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort');
  docker('exec',box,'node','-e',"const deadline=Date.now()+15000;(async()=>{do{try{if((await fetch('http://127.0.0.1:5173/')).ok)return}catch{}await new Promise(r=>setTimeout(r,80))}while(Date.now()<deadline);process.exit(1)})()");
  const refused = await ask(id=>__ws.call('preview.open',{terminal:id,target:'http://192.0.2.1:5173/'}).then(()=>false,e=>/this machine only/.test(e.message)),terminal);
  assert.equal(refused,true,'The remote core must refuse a non-loopback preview');
  await ask(id=>__ws.call('preview.open',{terminal:id,target:'http://127.0.0.1:5173/'}),terminal);
  const receipt = revision => JSON.parse(docker('exec',box,'node','-e',`
    const fs=require('node:fs'), end=Date.now()+20000;
    (async()=>{while(Date.now()<end) {
      if(fs.existsSync('/opt/a52rt-vite/painted')) {
        const rows=fs.readFileSync('/opt/a52rt-vite/painted','utf8').trim().split('\\n').filter(Boolean).map(s=>JSON.parse(decodeURIComponent(s)));
        const row=rows.find(r=>r[0]===${revision});
        if(row){process.stdout.write(JSON.stringify(row)); return;}
      }
      await new Promise(r=>setTimeout(r,80));
    }process.exit(1)})();
  `).trim());
  const first = receipt(1);
  docker('exec',box,'sh','-ec','echo "export const revision = 2;" > /opt/a52rt-vite/revision.js');
  const second = receipt(2);
  assert.equal(first[1],1128);
  assert.deepEqual(second,[2,1128,first[2]]);
  console.log('The same private preview loaded 48 modules and received the HMR edit.');
};
module.exports.prepare = prepare;
