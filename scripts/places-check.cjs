// Bundle a test entry into the real workspace without a dependency from
// production surfaces to Places. The snapshots are the public wave-two API.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');
const engine = require('./check-browser.cjs');
const { serve, open, workspaceReady } = require('./motion-pages.cjs');
const { placesFixture, owner, BENCH } = require('./fixtures/places.cjs');
const { ENV_DEVBOX, ENV_UBUNTU, ENV_API_DEV } = require('./remote-r3-check.cjs');
const root = path.resolve(__dirname, '..');
const out = path.join(root,'output/shots');
const prefix = path.join(out,engine.name()+'-');
const pictures = process.env.ALIGN52_MACHINES_PICTURES || path.resolve(__dirname, '../output/references/machines');

async function bundle() {
  const dist = path.resolve(root, 'output/places-'+engine.name());
  const { build } = await import(pathToFileURL(path.resolve(root,'ui/node_modules/vite/dist/node/index.js')));
  process.chdir(path.join(root,'ui'));
  try {
    await build({logLevel:'error',build:{outDir:dist,emptyOutDir:true},plugins:[{
      name:'places-fixture',enforce:'pre',transform(code,id) {
        if (id.endsWith('/workspace/main.tsx')) return "import {Places as FixturePlaces} from './places.ts'; window.__openPlaces = FixturePlaces.open;\n"+code;
      },
    }]});
  } finally { process.chdir(root); }
  return dist;
}

async function shot(page,scene) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const a of document.getAnimations()) if (Number.isFinite(a.effect?.getTiming().iterations)) a.finish();
  });
  const image = await page.screenshot({path:prefix+scene+'.png',caret:'hide',animations:'disabled'});
  if (!['work','lost'].includes(scene)) return;
  const file = path.join(pictures,(scene === 'work' ? 'sidebar' : 'lost-pane')+'.png');
  if (!fs.existsSync(file)) return;
  // Both sources at their original 2x resolution, with no scaling or cropping.
  const proposal = fs.readFileSync(file);
  const proof = await page.context().browser().newPage({deviceScaleFactor:1,viewport:{
    width:proposal.readUInt32BE(16)+image.readUInt32BE(16)+16,
    height:Math.max(proposal.readUInt32BE(20),image.readUInt32BE(20))}});
  try {
    await proof.setContent('<body style="display:flex;align-items:flex-start;gap:16px;margin:0;background:#25262a">'+
      [proposal,image].map(b=>'<img src="data:image/png;base64,'+b.toString('base64')+'">').join(''));
    await proof.screenshot({path:prefix+scene+'-pair.png'});
  } finally { await proof.close(); }
}

async function check(browser,url,scene) {
  const width = scene === 'long' ? 760 : 1064;
  const page = await open(browser,{url,...placesFixture(scene),viewport:{width,height:640},dpr:2});
  page.setDefaultTimeout(12000);
  try {
    await workspaceReady(page);
    await page.evaluate(async ref => {
      window.failures = [];
      window.places = await window.__openPlaces(ref, e => window.failures.push(String(e)));
      window.updates = [];
      places.subscribe(v=>updates.push(v.machines.map(m=>m.state)));
    }, owner);
    const solo = ['one','empty'].includes(scene);
    if (!solo) await page.waitForFunction(()=> {
      const view = places.read();
      return view.machines[1]?.places.length === 3 && view.machines[1].places.every(p=>p.live)
        && view.pool.every(m=>m.live);
    });
    await page.evaluate(()=>places.refresh());
    const read = () => page.evaluate(()=>places.read());
    const view = await read();
    assert.equal(view.machines[0].name,'This computer');
    assert.equal(view.machines[0].places.length,scene === 'empty' ? 0 : 1);
    assert.equal(view.machines.length, solo ? 1 : scene === 'many' ? 4 : 2);
    assert.equal(view.pool.length, solo || scene === 'many' ? 0 : 2);
    if (scene !== 'empty') {
      assert.equal(view.name,'tapped');
      assert.deepEqual(view.settings,{board_level:'mention',sandbox_network:'providers'});
    }
    if (!solo) {
      const dev = view.machines[1], [folder,bench,box] = dev.places;
      assert.deepEqual(view.machines[0].places[0].sessions.map(s=>s.name),['Usage rows','Frame reader']);
      assert.deepEqual(dev.places.map(p=>p.sessions.map(s=>s.name)),[['hello'],['bash'],['try upgrade']]);
      assert.equal(box.sandbox,true);
      assert.equal(box.last.thought.status,'done');
      assert.equal(dev.kind,'SSH on Linux');
      assert.equal(dev.state,'Connected');
      assert.equal(folder.info.behind,3);
      assert.equal(folder.info.branch,'main');
      assert.equal(bench.info.branch,'bench');
      assert.equal(bench.info.settings.isolate,'never');
      if (scene !== 'many') {
        assert.deepEqual(view.pool.map(m=>[m.name,m.kind,m.state]),[['Ubuntu','WSL 2','Connected'],['api-dev','Container','Connected']]);
        assert.deepEqual(view.pool.map(m=>m.agents.map(a=>a.id)),[['claude'],['codex']]);
        assert.equal(view.pool.find(m=>m.id===ENV_UBUNTU).sandboxUnavailable,'Docker unavailable');
      }
      if (scene === 'long') {
        assert.equal(dev.name.length,12);
        assert.ok(bench.checkout.length>200);
        await page.keyboard.press('Tab');
        assert.ok(await page.evaluate(()=>document.activeElement !== document.body));
      }
      if (scene === 'lost') {
        assert.equal(dev.pending,2);
        const fold = page.getByRole('button',{ name: 'Hide the sessions of tapped', exact:true });
        await fold.focus();
        await page.keyboard.press('Enter');
        await page.getByRole('button',{name:'Show the sessions of tapped',exact:true}).waitFor();
        await page.evaluate(()=>__placesFixture.lose());
        await page.waitForFunction(()=>updates.some(row=>row[1]==='Reconnecting'));
        const lost = (await read()).machines[1];
        assert.equal(lost.live,false);
        assert.equal(lost.pending,2);
        assert.ok(lost.places.every(p=>!p.live));
        assert.equal(lost.places[0].info.behind,3);
        assert.equal(lost.places[2].last.name,'try upgrade');
        await assert.rejects(page.evaluate(p=>places.startSession(p,'test'),bench),/Connect/);
      }
    }
    await shot(page,scene);
    if (scene === 'one') {
      await page.evaluate(t=>places.add(t,{kind:'new',folder:'/work/sibling'}),owner.target);
      await page.waitForFunction(()=>places.read().machines[0].places[1]?.live);
      const local = (await read()).machines[0];
      assert.deepEqual(local.places.map(p=>p.checkout),['/Users/sam/projects/tapped','/work/sibling']);
      await assert.rejects(page.evaluate(p=>places.remove(p.target,p.project_id),owner),/holds the board/);
      await page.evaluate(p=>places.remove(p.target,p.project_id),local.places[1]);
      await page.waitForFunction(()=>places.read().machines[0].places.length===1);
      assert.equal((await read()).machines[0].places[0].project_id,owner.project_id);
    }
    if (scene === 'work') {
      await page.evaluate(async () => {
        const [p,b] = places.read().machines[1].places;
        places.used(b,b.last);
        await places.startSession(p,'claude','hello');
        await places.startTerminal(b,{cols:90,rows:24});
        await places.setFolder(b,{isolate:'busy'});
        await places.setShared({board_level:'remind',sandbox_network:'none'});
      });
      const now = await read();
      assert.equal(now.machines[1].lastPlace.project_id,BENCH);
      assert.deepEqual(await page.evaluate(()=>__placesFixture.launches),[[ENV_DEVBOX,owner.project_id],[ENV_DEVBOX,BENCH]]);
      assert.equal(now.machines[1].places[1].info.settings.isolate,'busy');
      assert.equal(now.settings.board_level,'remind');
      await assert.rejects(page.evaluate(t=>places.remove(t),ENV_DEVBOX),/Sessions/);
      await page.evaluate(t=>places.add(t,{kind:'new',folder:'/work/new'}),ENV_UBUNTU);
      await page.waitForFunction(()=>places.read().machines[2]?.places[0]?.live);
      assert.equal((await read()).machines[2].id,ENV_UBUNTU);
      await page.evaluate(t=>places.add(t,{kind:'existing',folder:'/work/other'}),ENV_UBUNTU);
      await page.waitForFunction(()=>places.read().machines[2]?.places[1]?.live);
      const added = (await read()).machines[2].places;
      assert.deepEqual(added.map(p=>p.checkout),['/work/new','/work/other']);
      await page.evaluate(p=>places.remove(p.target,p.project_id),added[0]);
      await page.waitForFunction(()=>places.read().machines[2]?.places.length===1);
      await page.evaluate(t=>places.remove(t),ENV_UBUNTU);
      await page.waitForFunction(()=>places.read().machines.length===2);
      assert.equal((await read()).pool.length,2);
      await assert.rejects(page.evaluate(t=>places.add(t,{kind:'sandbox'}),ENV_UBUNTU),/Docker unavailable/);
      const created = await page.evaluate(t=>places.createSandbox(t,{
        kind:'sandbox',source:places.read().machines[1].places[1],image:'rust:bookworm',agent:'codex',
      }),ENV_DEVBOX);
      await page.waitForFunction(t=>places.read().machines[1].places.some(p=>p.target===t && p.live),created.sandbox);
      const child = (await read()).machines[1].places.find(p=>p.target===created.sandbox);
      assert.deepEqual([child.sandbox,child.machine,child.checkout],[true,ENV_DEVBOX,'/work']);
      assert.deepEqual(await page.evaluate(()=>__placesFixture.sandboxes),[{
        target:ENV_DEVBOX,start:{project_id:owner.project_id,source:BENCH,image:'rust:bookworm',agent:'codex'},network:'none',
      }]);
      await page.evaluate(p=>places.remove(p.target,p.project_id),child);
      await page.waitForFunction(()=>places.read().machines[1].places.length===3);
      await page.evaluate(t=>places.add(t,{kind:'sandbox'}),ENV_API_DEV);
      await page.waitForFunction(()=>places.read().machines[2]?.places[0]?.live);
      const machine = (await read()).machines[2];
      assert.equal(machine.id,ENV_API_DEV);
      assert.equal(machine.places[0].sandbox,true);
      assert.equal(machine.places[0].checkout,'/work');
      await page.evaluate(t=>places.remove(t),ENV_API_DEV);
      await page.waitForFunction(()=>places.read().machines.length===2);
      // Start both kinds of work on a newly returned route, alongside the
      // existing sandbox. Neither the parent nor its first child should run it.
      const fresh = await page.evaluate(t=>places.createSandbox(t,{kind:'sandbox',agent:'codex'}),ENV_DEVBOX);
      await page.waitForFunction(t=>places.read().machines[1].places.some(p=>p.target===t && p.live),fresh.sandbox);
      const work = (await read()).machines[1].places.find(p=>p.target===fresh.sandbox);
      assert.equal(await page.evaluate(()=>__placesFixture.sandboxes.at(-1).start.source),owner.project_id);
      await page.evaluate(async ref=>{
        await places.startSession(ref,'codex','try upgrade');
        await places.startTerminal(ref,{cols:90,rows:24});
      },work);
      assert.deepEqual(await page.evaluate(()=>__placesFixture.launches.slice(-2)),
        [[fresh.sandbox,work.project_id],[fresh.sandbox,work.project_id]]);
      await assert.rejects(page.evaluate(p=>places.remove(p.target,p.project_id),work),/Sessions/);
    }
    assert.deepEqual(await page.evaluate(()=>failures),[]);
    assert.deepEqual(page.errors,[]);
    console.log('Passed',scene,width,engine.name());
  } catch (e) {
    console.error(scene,page.errors,await page.evaluate(()=>document.body.innerText.slice(0,400)));
    throw e;
  } finally { await page.context().close(); }
}
async function main() {
  fs.mkdirSync(out,{recursive:true});
  const server = await serve(await bundle());
  try {
    const browser = await engine.launch({headless:true});
    try {
      for (const scene of ['work','lost','long','many','one','empty']) await check(browser,server.url,scene);
    } finally { await browser.close(); }
  } finally { await server.close(); }
}
main().catch(e=>{ console.error(e);process.exitCode=1; });
