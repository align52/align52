// “Frames” and “Twelve rules of craft”. Exercise the keyboard and geometry of live popups.
const assert = require('node:assert/strict');
const {visit} = require('./state-pictures.cjs');
const {agentKey, chooseAgent} = require('./composer-foot.cjs');
const live = '[data-picker]:popover-open:not([inert])';
async function cycle(page, root) {
  const path = root.locator('button:visible:enabled:not([aria-disabled=true]),input:visible:enabled,textarea:visible:enabled,a[href]:visible');
  const count = await path.count();
  assert(count > 0);
  await path.first().focus();
  let index = 0;
  for (const step of [1,-1]) for (let n=0;n<count;n++) {
    index=(index+step+count)%count;
    await page.keyboard.press(step===1?'Tab':'Shift+Tab');
    assert(await path.nth(index).evaluate(el=>el===document.activeElement),
      'Expected focus on '+await path.nth(index).evaluate(el=>el.outerHTML.slice(0,180)));
  }
}

async function popupChecks(browser,url) {
  const {open, scene} = require('./motion-pages.cjs');
  for (const system of ['mac','windows']) {
    const records = {...scene('normal'), sessionStarts:true};
    const page = await open(browser,{label:'workspace',url,records,system});
    const shortcut = system === 'windows' ? 'Control+n' : 'Meta+n';
    const key = page.getByRole('button',{name:'New session',exact:true});
    const sheet = page.locator('.new-composer');
    const project = page.locator('.draft-head').getByRole('button',{name:'Project',exact:true});
    const prompt = () => page.waitForFunction(() => document.activeElement?.matches('.new-composer textarea'));
    try {
      const first = records.projects.find(p => p.kind === 'folder');
      const other = records.projects.find(p => p.kind === 'folder' && p.id !== first.id);
      await page.evaluate(id=>__ws.show(id),first.id);
      await page.waitForFunction(()=>document.activeElement?.closest('.xterm'));
      const opener = page.getByRole('button',{name:'Split right',exact:true});
      await opener.focus();
      // The shortcut opens New on the project in view with the prompt taking the keyboard; Escape gives it back.
      await page.keyboard.press(shortcut);
      await prompt();
      assert.equal(await page.locator('#session-menu, [role=menu]').count(),0);
      assert.equal((await project.innerText()).split(/\s+/)[0],first.name);
      await page.keyboard.press('Escape');
      await sheet.waitFor({state:'detached'});
      await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='Split right',null,{timeout:2400});
      assert(await opener.evaluate(el=>document.activeElement===el),'Escape restores the control where the shortcut was pressed');
      await key.click();
      await prompt();
      await page.locator('.new-tab .x').click();
      await sheet.waitFor({state:'detached'});
      // Another project from the quiet key on top; the empty draft starts the agent in a terminal there.
      await page.keyboard.press(shortcut);
      await project.click();
      await page.getByRole('menuitemradio',{name:other.name,exact:true}).click();
      assert((await project.innerText()).includes(other.name));
      await chooseAgent(page,'Claude Code');
      const start = sheet.getByRole('button',{name:'Start',exact:true});
      await start.waitFor();
      const pane = await page.evaluate(id=>__ws.L.selectedPane(__ws.layout(id))?.id,other.id);
      const previous = await page.evaluate(id=>__ws.L.tabs(__ws.layout(id)),other.id);
      await page.keyboard.press(system === 'windows' ? 'Control+Enter' : 'Meta+Enter');
      await page.waitForFunction(()=>document.activeElement?.closest('.xterm'));
      if (process.env.ALIGN52_JOIN_PICTURES) {
        const name = browser.browserType().name()+'-start-'+system+'.png';
        await page.screenshot({path:require('node:path').join(process.env.ALIGN52_JOIN_PICTURES,name)});
      }
      const started = await page.evaluate(()=>__ws.current());
      assert.equal(started.project,other.id);
      if (pane) assert.equal(started.pane,pane);
      assert(started.id && !previous.includes(started.id));
      assert.equal(await page.evaluate(()=>__fake.calls.filter(c=>c==='thought.capture').length),1);
      // The agent started last comes first next time.
      await page.keyboard.press(shortcut);
      await prompt();
      assert.equal(await agentKey(page).textContent(),'Claude Code');
      await start.click();
      await page.waitForFunction(old=>__ws.current()?.id && __ws.current().id !== old && document.activeElement?.closest('.xterm'),started.id);
      assert.deepEqual(page.errors,[]);
    } finally {await page.context().close();}
  }

  const empty = await open(browser,{label:'workspace',url,records:{...scene('normal'),agents:[]}});
  try {
    await empty.keyboard.press('Meta+n');
    const sheet = empty.locator('.new-composer');
    await sheet.waitFor();
    assert.equal(await sheet.locator('.session-message').innerText(),'No agent command found on this machine');
    assert.equal(await sheet.getByRole('button',{name:/^Start(?: and send)?$/}).count(),0);
    await empty.locator('.new-tab .x').waitFor();
    await empty.keyboard.press('Escape');
    await sheet.waitFor({state:'detached'});
  } finally {await empty.context().close();}

  const settings = await visit(browser,url,'settings-agents','many');
  try {
    const trigger=settings.locator('.surface-chip:visible:enabled').first();
    await trigger.click();
    const choices=settings.locator(live);
    await choices.evaluate(el=>el.getAnimations().forEach(a=>a.finish()));
    const key=await trigger.boundingBox(), list=await choices.boundingBox();
    assert(Math.abs(Math.max(list.y-key.y-key.height,key.y-list.y-list.height)-4)<1,'The menu clears its key by one spacing unit');
    await cycle(settings,choices);
    await settings.keyboard.press('Escape');
    assert(await trigger.evaluate(el=>el===document.activeElement),'Escape from a Settings choice restores its key');
  } finally {await settings.context().close();}

  for (const screen of ['session','move','speech','settle']) {
    const page = await visit(browser,url,screen,'many',({records:r})=>{
      if(screen==='session'){
        const turn=r.thoughts.find(t=>t.session_id===r.sessions[0].id);
        turn.workdir={...r.thoughts.find(t=>t.workdir).workdir,branch:'align52/rehearsal-timer',destination:'main'};
      }
    });
    try {
      await page.setViewportSize({width:360,height:760});
      const dialog=page.getByRole('dialog');
      await cycle(page,dialog);
      if(screen==='session'){
        const stat=dialog.locator('.sx-d .diff');
        assert(await stat.evaluate(el=>el.getBoundingClientRect().right<=el.parentElement.getBoundingClientRect().right+1),'The entire diffstat fits at 360 px');
      }
      if(screen==='move'){
        await page.evaluate(()=>document.activeElement.blur());
        assert(await page.evaluate(()=>document.activeElement===document.body));
      }
      await page.keyboard.press('Escape');
      if(screen==='speech')await page.getByRole('tab',{name:/Voice/}).waitFor();
      else await dialog.waitFor({state:'detached'});
    } finally {await page.context().close();}
  }
  await tabMarkChecks(browser, url);
  console.log('passed popup focus cycles, scroll bounds, entry, exit and shortcut faces');
}

async function tabMarkChecks(browser, url) {
  if (process.platform === 'win32') return;
  const fs = require('node:fs'), net = require('node:net'), os = require('node:os'), path = require('node:path');
  const { once } = require('node:events'), { randomUUID } = require('node:crypto');
  const { temporaryFolder } = require('./test-folder.cjs');
  const { open, scene } = require('./motion-pages.cjs');
  const {pageService: planService} = require('./page-service.cjs');
  const uuid7 = () => {
    const hex = Date.now().toString(16).padStart(12, '0') + randomUUID().replace(/-/g, '').slice(12);
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
  };
  const built = path.resolve(__dirname, '../core/target/debug/align52');
  if (!process.env.ALIGN52_FIXTURE_CORE && fs.existsSync(built)) process.env.ALIGN52_FIXTURE_CORE = built;
  const temp = temporaryFolder(path.join(os.tmpdir(), 'align52-tab-'));
  const programs = path.join(temp, 'bin'), projectRoot = path.join(temp, 'proj'), hold = path.join(temp, 'hold');
  fs.mkdirSync(programs, { recursive: true });
  fs.mkdirSync(projectRoot, { recursive: true });
  fs.writeFileSync(hold, '1');
  // Stand-in agent that never reports hooks and exits once the hold file is removed.
  fs.writeFileSync(path.join(programs, 'fixture'), `#!/bin/sh\nwhile [ -f "${hold}" ]; do sleep 0.05; done\nexit 0\n`, { mode: 0o755 });
  const core = await planService(temp, programs, { ...process.env, SHELL: '/bin/sh' });
  let streamSocket, page;
  try {
    const base = scene('normal');
    const proj = base.projects.find(p => p.kind === 'folder');
    proj.folder = projectRoot;
    base.terminals = [];
    base.sessions = [];
    base.layouts = [];
    await core.rpc('project.add', { id: proj.id, folder: projectRoot });
    const queued = [];
    let pushToPage = (change) => queued.push(change);
    const sub = await core.connect((change) => { if (!change.snap) pushToPage(change); });
    await sub('sub', { collections: ['terminals', 'sessions'] });

    // Dedicated socket for terminal.open so binary stream frames do not disturb JSON RPC.
    streamSocket = net.createConnection(core.address);
    await once(streamSocket, 'connect');
    const pending = new Map();
    let rest = Buffer.alloc(0), nextId = 1;
    const sendControl = (frame) => new Promise((resolve, reject) => {
      pending.set(frame.id ?? 0, { resolve, reject });
      const json = Buffer.from(JSON.stringify(frame)), header = Buffer.alloc(5);
      header.writeUInt32LE(json.length + 1);
      streamSocket.write(Buffer.concat([header, json]));
    });
    const sendBytes = (s, text) => {
      const payload = Buffer.from(text, 'utf8'), header = Buffer.alloc(9);
      header.writeUInt32LE(5 + payload.length, 0);
      header.writeUInt8(1, 4);
      header.writeUInt32LE(s, 5);
      streamSocket.write(Buffer.concat([header, payload]));
    };
    streamSocket.on('data', (bytes) => {
      rest = Buffer.concat([rest, bytes]);
      while (rest.length >= 5 && rest.length >= 4 + rest.readUInt32LE()) {
        const len = rest.readUInt32LE(), kind = rest.readUInt8(4), end = len + 4;
        if (kind === 0) {
          const frame = JSON.parse(rest.toString('utf8', 5, end));
          const reply = pending.get(frame.id ?? 0);
          if (reply) {
            pending.delete(frame.id ?? 0);
            if (frame.err || frame.t === 'refuse') reply.reject(new Error(JSON.stringify(frame.err ?? frame)));
            else reply.resolve(frame.t === 'welcome' ? frame : frame.ok);
          }
        }
        rest = rest.subarray(end);
      }
    });
    await sendControl(core.hello);

    page = await open(browser, { label: 'workspace', url, records: base, init: `localStorage.setItem('align52.lastProject',${JSON.stringify(proj.id)})` });
    await page.waitForFunction(id => window.__ws?.ui.ready && __ws.ui.view === id, proj.id);
    let pageRev = 7000;
    const forward = (change) => page.evaluate(c => window.__fake.push(c), { ...change, rev: ++pageRev }).catch(() => {});
    pushToPage = forward;
    for (const c of queued.splice(0)) await forward(c);

    // 1. Plain shell terminal: shows the plain-shell sign and no agent mark.
    const shellId = uuid7();
    await sendControl({ t: 'call', id: nextId++, name: 'terminal.open', args: {
      id: shellId, start: { project: proj.id, argv: [], title: 'zsh' }, cols: 80, rows: 24, credit: 1 << 20,
    } });
    const shellTab = page.locator(`.tab[data-id="${shellId}"]`);
    await shellTab.waitFor();
    assert.equal(await shellTab.locator('.st[data-s="shell"] svg.i').count(), 1, 'plain shell shows shell sign');
    assert.equal(await shellTab.locator('.amark').count(), 0, 'plain shell has no agent mark');

    // 2. Registered agent just started with no session yet: shows its maker mark, without animation.
    const agyId = uuid7();
    await sendControl({ t: 'call', id: nextId++, name: 'terminal.open', args: {
      id: agyId, start: { project: proj.id, argv: [], title: 'Antigravity', agent: 'agy' }, cols: 80, rows: 24, credit: 1 << 20,
    } });
    const agyTab = page.locator(`.tab[data-id="${agyId}"]`);
    const agyMark = agyTab.locator('.st.of .amark image[data-mark="marks/antigravity.svg"]');
    await agyMark.waitFor();
    assert.ok((await agyMark.getAttribute('href') || '').startsWith('data:image/svg+xml;base64,'), 'antigravity mark is inlined as a data URI');
    assert.equal(await agyTab.locator('.amark[data-working]').count(), 0, 'started agent mark does not animate before a session reports');
    assert.equal(await agyTab.locator('.st[data-s="shell"] svg.i').count(), 0, 'started agent tab does not show plain-shell sign');

    // 3. Stand-in agent that never reports hooks: mark is present right after start, stays while running, and is gone once its process ends.
    const agentId = uuid7();
    const opened = await sendControl({ t: 'call', id: nextId++, name: 'terminal.open', args: {
      id: agentId, start: { project: proj.id, argv: [], title: 'Fixture', agent: 'fixture' }, cols: 80, rows: 24, credit: 1 << 20,
    } });
    const agentTab = page.locator(`.tab[data-id="${agentId}"]`);
    await agentTab.locator('.st.of .amark').waitFor();
    assert.equal(await page.evaluate(id => [...__ws.records.sessions.values()].filter(s => s.terminal_id === id).length, agentId), 0);

    // Run the stand-in agent in the shell so Align52's shim adopts it; it never sends hooks.
    sendBytes(opened.s, 'fixture\n');
    await page.waitForFunction(id => [...__ws.records.sessions.values()].some(s =>
      s.terminal_id === id && s.agent === 'fixture' && s.state === 'starting'
    ), agentId, { timeout: 10000 });
    await agentTab.locator('.st.of[data-s="working"] .amark').waitFor();
    assert.equal(await agentTab.locator('.st').getAttribute('aria-label'), 'Starting');
    const agentRow = page.locator(`.row.s[data-id="${agentId}"]`);
    await agentRow.locator('.st[aria-label="Starting"]').waitFor();

    // End the stand-in agent process: the terminal returns to a plain shell and the mark is gone.
    fs.unlinkSync(hold);
    await page.waitForFunction(id => {
      const t = __ws.records.terminals.get(id);
      const s = [...__ws.records.sessions.values()].find(x => x.terminal_id === id);
      return t && !t.agent && (!s || s.state === 'ended');
    }, agentId, { timeout: 10000 });
    await agentTab.locator('.st[data-s="shell"] svg.i').waitFor();
    assert.equal(await agentTab.locator('.amark').count(), 0, 'agent mark is gone once its process ends');
    assert.deepEqual(page.errors, []);
  } finally {
    if (fs.existsSync(hold)) fs.unlinkSync(hold);
    streamSocket?.destroy();
    if (page) await page.context().close();
    await core.close();
  }
}
module.exports = {popupChecks, tabMarkChecks};

if (require.main === module) (async () => {
  const server = await require('./motion-pages.cjs').serve(require('node:path').resolve('ui/dist'));
  let browser;
  try {browser = await require('./check-browser.cjs').launch();await popupChecks(browser,server.url);} finally {await browser?.close();await server.close();}
})().catch(error => {console.error(error);process.exitCode=1;});
