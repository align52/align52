// node scripts/settings-pool-check.cjs --chromium | --webkit
// Set ALIGN52_MACHINES_PICTURES to the proposal's pictures folder for the 2x pair.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { serve, open, workspaceReady } = require('./motion-pages.cjs');
const { placesFixture } = require('./fixtures/places.cjs');
const { ENV_DEVBOX, LOCAL_TARGET } = require('./remote-r3-check.cjs');
const shots = path.resolve('output/shots');
const refs = process.env.ALIGN52_MACHINES_PICTURES;

async function compare(browser, built) {
  const proposal = fs.readFileSync(path.join(refs, 'pool.png'));
  assert.deepEqual([built.readUInt32BE(16),built.readUInt32BE(20)],
    [proposal.readUInt32BE(16),proposal.readUInt32BE(20)], 'same 2x frame as the proposal');
  const proof = await browser.newPage({ viewport: {
    width: proposal.readUInt32BE(16) + built.readUInt32BE(16) + 16,
    height: Math.max(proposal.readUInt32BE(20), built.readUInt32BE(20)),
  }});
  try {
    await proof.setContent('<body style="display:flex;align-items:flex-start;gap:16px;margin:0;background:#25262a">' +
      [proposal, built].map(b => '<img src="data:image/png;base64,' + b.toString('base64') + '">').join(''));
    await proof.screenshot({path:path.join(shots,'pool-pair.png')});
  } finally { await proof.close(); }
}

async function check(browser, url, scene) {
  const failed = scene === 'failed';
  const diagnostic='agy --version exited with status 2 (This build was compiled with pclmul enabled, but this feature is unavailable on the current processor. The command could not start on this machine).';
  const width = failed || scene === 'long' ? 760 : 1180;
  const height = scene === 'work' ? 397 : 720;
  const noAgents = scene === 'no-agents';
  const fixture = placesFixture(noAgents || failed || scene==='owner' ? 'work' : scene, {configure({dev,config,group}) {
    if (scene==='owner') group.owner=ENV_DEVBOX;
    if (scene==='long') {
      group.members=group.members.filter(m=>!config.environments.find(e=>e.id===m.target)?.sandbox);
      config.environments=config.environments.filter(e=>!e.sandbox);
    }
    if (failed) {
      config.environments[0].hops[0].host='devbox';
      dev.sessions=[];
      dev.agents.push({...dev.agents[0],id:'agy',name:'Antigravity',program:'agy',supported:false,
        installed:true,choices:undefined,version:null,signed_in:null,command_fails:'\nFor Antigravity on this computer, '+diagnostic+'\nsecond line'});
    }
    if (noAgents) dev.agents = dev.agents.map(agent => ({...agent,installed:false}));
  }});
  const page = await open(browser,{url,...fixture,viewport:{width,height},dpr:2});
  page.setDefaultTimeout(10000);
  const shot = async name => {
    const {x,y,width,height} = await page.locator('.sheet').boundingBox();
    return page.screenshot({path:path.join(shots,'pool-'+name+'.png'), animations:'disabled',caret:'hide',
      clip:{x:x-4,y:y-4,width:width+8,height:height+8}});
  };
  try {
    await workspaceReady(page);
    const solo = ['empty','one'].includes(scene);
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.keyboard.press('Meta+,');
    await page.locator('.sheet[data-sheet-state=open] .settings').waitFor();
    await page.keyboard.press('Meta+3');
    await page.locator('#set-tab-environments:focus[aria-selected=true]').waitFor();
    await page.waitForFunction(count => document.querySelectorAll('.env-list .amark').length === count,
      solo ? 2 : noAgents ? 4 : failed ? 7 : 6);
    await page.evaluate(()=>document.fonts.ready);
    if (scene === 'lost') {
      await page.evaluate(()=>__placesFixture.lose());
      await page.locator('.env-state',{hasText:'Reconnecting'}).waitFor();
    }
    const rows = await page.locator('.env-item').evaluateAll(all => all.map(row => [
      row.querySelector('.env-name').textContent,row.querySelector('.env-kind').textContent,
      [...row.querySelectorAll('.env-installed [role=img]')].map(a=>a.ariaLabel).join(', '),
      row.querySelector('.env-projects').textContent,
    ]));
    const both = 'Claude Code, Codex';
    const used = scene === 'many' ? 'tapped' : '';
    assert.deepEqual(rows,[
      ['This computer','Local',both,solo ? scene === 'one' ? 'tapped' : '' : 'tapped, loom'],
      ...solo ? [] : [
        [scene === 'long' ? 'benchmarkbox' : 'devbox','SSH',noAgents ? '' : failed ? both+', Antigravity' : both,'tapped'],
        ['Ubuntu','WSL 2','Claude Code',used],
        ['api-dev','Container','Codex',used],
      ],
    ]);
    assert.deepEqual(await page.locator('.env-head span').allTextContents(),['Connected','Kind','Installed agents','Projects']);
    assert.equal(await page.locator('.env-name:is(button),#set-tab-projects').count(),0);
    const bounds = await page.locator('.env-list').evaluate(list=>({
      overflow:list.scrollWidth-list.clientWidth,
      heights:[...list.querySelectorAll('.env-item .env-row')].map(el=>el.offsetHeight),
      clipped:[...list.querySelectorAll('.env-row span')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.outerHTML),
    }));
    assert.deepEqual(bounds,{overflow:0,heights:rows.map(()=>36),clipped:[]});
    if (scene === 'work') {
      await page.locator('#set-tab-environments').click();
      await page.mouse.move(0,0);
    }
    const built = await shot(scene);
    const dev = page.locator('[data-env-id="'+ENV_DEVBOX+'"]');
    if (failed) {
      await dev.locator('.env-details').click();
      const reason=dev.getByText(diagnostic,{exact:true});
      await reason.waitFor();
      await dev.getByText(/No sessions running/).waitFor();
      // The destructive key still identifies its target.
      assert.equal((await dev.locator('.env-name,.env-address,.env-life-core,.ag-note').allTextContents()).join(' ').match(/devbox/g)?.length,1);
      assert.equal(await dev.locator('.env-address').count(),0);
      assert.equal(await dev.locator('.env-row').getAttribute('title'),null);
      fs.mkdirSync('output/add-machine',{recursive:true});
      for (const width of [1560,1000,760,520]) {
        await page.setViewportSize({width,height:810});
        await reason.scrollIntoViewIfNeeded();
        await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
        const result=await reason.evaluate(el=>{
          const range=document.createRange();
          range.selectNodeContents(el);
          const box=el.closest('.env-list').getBoundingClientRect();
          return [el.scrollWidth<=el.clientWidth+1,el.scrollHeight<=el.clientHeight+1,
            getComputedStyle(el).userSelect==='text'||getComputedStyle(el).webkitUserSelect==='text',
            [...range.getClientRects()].every(r=>r.left>=Math.max(0,box.left)-1 && r.right<=Math.min(innerWidth,box.right)+1)];
        });
        assert.deepEqual(result,[true,true,true,true],'whole selectable diagnostic at '+width);
        await page.locator('.sheet').screenshot({animations:'disabled',path:'output/add-machine/settings-'+width+'.png'});
      }
      await shot('failed-agent');
    }
    if (scene==='owner') {
      await dev.locator('.env-row').hover();
      await dev.locator('.env-rm').click();
      await dev.locator('.env-removal',{hasText:'The tapped board is kept on devbox.'}).waitFor();
      const keys = () => dev.locator('.env-removal button').allTextContents();
      assert.deepEqual(await keys(),['Keep connection','Move the tapped board to This computer']);
      await shot('owner-guard');
      await dev.getByRole('button',{name:'Move the tapped board to This computer'}).click();
      await dev.locator('.env-removal',{hasText:'The tapped board is kept on devbox.'}).waitFor({state:'detached'});
      assert.ok((await keys()).includes('Keep connection') && !(await keys()).some(k=>k.startsWith('Move ')),'the board has left devbox');
      assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('fixture-members')).projects[0].owner),LOCAL_TARGET);
      assert.ok(await dev.locator('.env-removal').evaluate(el=>el.contains(document.activeElement)),'the keyboard stays in the row');
    }
    if (noAgents) {
      await dev.locator('.env-details').click();
      await dev.getByText('No agents found on devbox.',{exact:true}).waitFor();
      assert.equal(await dev.locator('.env-agent').count(),0);
    }
    if (scene === 'work' || scene === 'long') {
      if (refs && scene === 'work') await compare(browser,built);
      await page.keyboard.press('Tab');
      await page.locator('[data-env-id="'+LOCAL_TARGET+'"] .env-details:focus').waitFor();
      await page.keyboard.press('Tab');
      await dev.locator('.env-details:focus').waitFor();
      await page.keyboard.press('Enter');
      await dev.locator('.env-agent').first().waitFor();
      assert.equal(await dev.locator('.env-agent').count(),2);
      await page.setViewportSize({width,height:720});
      await dev.locator('.env-life-core',{hasText:'One session runs'}).waitFor();
      assert.equal(await dev.locator('.env-address').textContent(),'sam@devbox');
      if (scene === 'work') await shot('details');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
      await dev.locator('.env-rm:focus').waitFor();
      await page.keyboard.press('Enter');
      await dev.getByRole('button',{name:'Keep connection'}).waitFor();
      await dev.locator('.env-removal button:focus').waitFor();
      assert.ok(await dev.locator('.env-removal').evaluate(e=>{
        const list = e.closest('.env-list');
        const rect = list.getBoundingClientRect();
        return list.scrollWidth <= list.clientWidth && e.scrollWidth <= e.clientWidth &&
          [...e.querySelectorAll('button,span')].every(item => {
            const box = item.getBoundingClientRect();
            return box.left >= rect.left && box.right <= rect.right;
          });
      }), 'the removal text and both keys fit inside the visible list');
      assert.match(await dev.locator('.env-removal').textContent(),scene==='long' ? /tapped will keep .* as removed/ : /End the sandboxes/);
      assert.equal(await dev.locator('.env-removal button').count(),scene==='long'?2:1);
      await shot(scene === 'work' ? 'remove' : 'remove-long');
      await page.keyboard.press('Enter');
      await dev.locator('.env-rm:focus').waitFor();
    }
    assert.deepEqual(page.errors,[]);
    console.log('PASS',scene);
  } catch (e) {
    console.error(await page.locator('.settings').innerText({timeout:500}).catch(()=>''),page.errors);
    throw e;
  } finally { await page.context().close(); }
}
(async()=>{
  fs.mkdirSync(shots,{recursive:true});
  const server = await serve(path.resolve('ui/dist'));
  try {
    const browser = await engine.launch({headless:true});
    try {
      for (const scene of ['work','long','empty','one','many','lost','no-agents','failed','owner']) await check(browser,server.url,scene);
    } finally { await browser.close(); }
  } finally { await server.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
