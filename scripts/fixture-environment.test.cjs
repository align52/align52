const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const keys = ['ALIGN52_DATA','ALIGN52_SOCKET','ALIGN52_TOKEN','ALIGN52_SHIMS','ALIGN52_PAGES_EXE'];
const inherited = {...process.env, FIXTURE_WITNESS:'kept', ...Object.fromEntries(keys.map(k=>[k,'installed']))};
const inspect = 'JSON.stringify('+JSON.stringify([...keys,'FIXTURE_WITNESS'])+'.map(k=>process.env[k]))';
const clean = [...keys.map(()=>null),'kept'];

test('the page server starts children without installed session variables', () => {
  const script = `
    const {serve} = require('./motion-pages.cjs');
    serve(__dirname + '/../ui/src').then(async server => {
      try {
        process.stdout.write(require('node:child_process').execFileSync(process.execPath,
          ['-p',${JSON.stringify(inspect)}],{timeout:5000}));
      } finally { await server.close(); }
    });
  `;
  const result = execFileSync(process.execPath,['-e',script],{cwd:__dirname,env:inherited,timeout:10000});
  assert.deepEqual(JSON.parse(result),clean);
});

test('the fixture core drops even an explicit copy of the installed environment', async t => {
  const {pageService} = require('./page-service.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'fixture-env-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  // A probe in place of the core exits before the handshake.
  const probe = path.join(dir,'probe.cjs');
  fs.writeFileSync(probe,`require('node:fs').writeFileSync(__dirname+'/seen',${inspect});process.exit(42);`);
  await assert.rejects(pageService(dir,null,{...inherited,NODE_OPTIONS:'--require='+JSON.stringify(probe)},process.execPath),
    err=>err.actual==='42' && err.expected==='ready');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,'seen'))),clean);
  assert.equal(inherited.ALIGN52_DATA,'installed');
});

test('the remote bench clears the session before spawning any tool', () => {
  const script = `import bench, sys
bench.run([sys.executable, "-c", 'import os,json; print(json.dumps([os.getenv(k) for k in ${JSON.stringify([...keys,'FIXTURE_WITNESS'])}]))'],timeout=5)`;
  const result = execFileSync('python3',['-B','-c',script],{
    cwd:path.join(__dirname,'remote-bench'),env:inherited,timeout:10000,
  });
  assert.deepEqual(JSON.parse(result),clean);
});
