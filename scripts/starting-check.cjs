// “Home”. Hold the first snapshot and drive the controls on both sides of startup.
const path = require('node:path');
const { serve, open } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { projects } = require('./projects-fixtures.cjs');

const CLAIMS = /No project yet|saved for later|Save for later|\d of \d done|Nothing running/i;
const failures = [];
let ENGINE = 'chromium';
const expect = (ok, what) => ok || failures.push(`[${ENGINE}] ${what}`);
const until = async (read, ok, ms = 10000) => {
  const end = Date.now() + ms;
  let v = await read();
  while (!ok(v) && Date.now() < end) (await new Promise((r) => setTimeout(r, 50)), (v = await read()));
  return v;
};
const foot = (p) => p.evaluate(() => document.querySelector('.side-foot [role=status]')?.textContent ?? null);
const claims = (p) => p.evaluate((re) => (document.body.innerText.match(new RegExp(re, 'i')) ?? [''])[0], CLAIMS.source);
const captures = (p) => p.evaluate(() => window.__fake.calls.filter((c) => c === 'thought.capture').length);
const welcome = (p) => p.evaluate(() => window.__fake.welcome());

// A visit, a new focus and a folder drag are finite. Finishing the visit
// or removing a motion guard must never start a background clock.
async function tide(page) {
  const snapshot = () => page.evaluate(() => {
    const room = document.querySelector('.tide-room');
    const tracks = node => node.getAnimations({subtree:true}).filter(a => a.playState !== 'finished');
    return { effects: document.documentElement.dataset.effects, reduce: matchMedia('(prefers-reduced-motion: reduce)').matches,
      phases: [...room.querySelectorAll('.wave canvas')].map(e => +getComputedStyle(e).opacity),
      waves: room.querySelectorAll('.wave').length, water: tracks(room.querySelector('.tide')).length,
      letters: tracks(room.querySelector('.wordmark')).length, infinite: tracks(room).some(a => a.effect.getTiming().iterations === Infinity) };
  });
  const settle = () => page.evaluate(() => {
    for (const a of document.querySelector('.tide-room').getAnimations({subtree:true})) a.finish();
  });
  await settle();
  const resting = await snapshot();
  expect(resting.waves === 3 && !resting.water && !resting.letters && !resting.infinite, 'The composed picture comes to rest');
  const refocus = freeze => {
    window.dispatchEvent(new Event('blur'));
    window.dispatchEvent(new Event('focus'));
    if (!freeze) return;
    const tracks = document.querySelector('.tide').getAnimations({subtree:true});
    for (const a of tracks) { a.pause(); a.currentTime = 80; }
    return tracks;
  };
  const focus = () => page.evaluate(refocus, false);
  await focus();
  const wake = await snapshot();
  expect(wake.water && !wake.letters && !wake.infinite, 'Only the waves wake on a fresh focus');
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable:true, value:'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(!(await snapshot()).water, 'Hidden waves come to rest');
  await page.evaluate(() => {
    delete document.visibilityState;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  for (const message of [{do:'where',front:false}, {do:'power',low:true}]) {
    await focus();
    await page.evaluate(payload => __fake.emit(payload), message);
    expect(!(await snapshot()).water, 'Inactive and low-power windows finish motion');
    await page.evaluate(payload => __fake.emit(payload), message.do === 'power'
      ? {do:'power',low:false} : {do:'where',front:true,window:'workspace'});
    if (message.do === 'power') expect(!(await snapshot()).water, 'Removing a power guard is not a new focus');
    else expect((await snapshot()).water, 'A new host focus wakes the field');
  }
  // Media emulation returns before delivery of the matchMedia change. Freeze
  // a live wake so natural completion cannot satisfy the cancellation check.
  const interrupted = await page.evaluateHandle(refocus, true);
  const held = await snapshot();
  expect(held.water === 6 && held.phases[1] > 0, 'Wake is in progress ' + JSON.stringify(held));
  for (const [mode, level, what] of [
    ['reduce','still','Reduced motion settles a wake'],
    ['no-preference','full','Restoring Full leaves the water still'],
  ]) {
    await page.emulateMedia({reducedMotion:mode});
    // Wait only for preference delivery, never for a track to finish.
    await page.waitForFunction(value => document.documentElement.dataset.effects === value, level)
      .catch(async err => { throw Error(what + ' — preference delivery ' + JSON.stringify(await snapshot()) + ' ' + err); });
    const state = await snapshot();
    const previous = await interrupted.evaluate(list => list.map(a => a.playState));
    expect(state.reduce === (mode === 'reduce') && !state.water && state.phases.every((v,i)=>v === 1-i%2) &&
      previous.every(s => s === 'idle'), what + ' ' + JSON.stringify({state,previous}));
  }
  await interrupted.dispose();
  await focus();
  const waves = await page.evaluateHandle(() => document.querySelector('.tide').getAnimations({subtree:true}));
  await page.evaluate(() => __ws.show('statistics'));
  await page.locator('.tide-room').waitFor({state:'detached'});
  expect(await waves.evaluate(list => list.length && list.every(a => a.playState === 'idle')),
    'Leaving the empty room cancels every wave');
  await waves.dispose();
}

async function emptyWindow(browser, url) {
  // The empty folder invitation follows the first complete snapshot.
  let page = await open(browser, { label: 'workspace', records: { ...projects('first-agents'), prefs: [{ id: 'setup_hidden', value: false, rev: 9 }], holdWelcome: true }, url, dpr: 1 });
  await page.waitForSelector('.bar .newt');
  expect((await foot(page)) === 'Starting…', `The window while the core has not answered: the status line says "${await foot(page)}", not "Starting…"`);
  const said = await claims(page);
  expect(!said, `The window while the core has not answered says "${said}", which it does not know yet`);
  expect(!(await page.evaluate(() => !!document.querySelector('.welcome'))), 'The window while the core has not answered: the welcome is there');
  await page.evaluate(() => __fake.emit({do:'where',front:true,window:'workspace'}));
  await welcome(page);
  const after = await until(() => foot(page), (v) => v !== 'Starting…');
  expect(after !== 'Starting…', `The window once the core has answered: the status line says "${after}"`);
  expect(await until(() => page.evaluate(() => !!document.querySelector('.empty-window,.deck')), (v) => v), 'The window once the core has answered shows its heading or project');
  expect(await page.locator('.empty-window .key').isVisible() && await page.locator('.bar-r button').count() === 1 && await page.getByRole('button',{name:'New session',exact:true}).isVisible(), 'The empty window offers Open a folder and the session menu.');
  const named = async name => {
    const region = page.getByRole('region', {name, exact:true});
    expect(await region.getByRole('heading', {name, level:1, exact:true}).count() === 1, `The empty window and its heading say "${name}"`);
  };
  await named('No project open');
  await page.getByRole('button', {name:'Open a folder…', exact:true}).click();
  expect(await page.evaluate(() => __fake.picked.length === 1 && __fake.picked[0].folder), 'The empty key asks for a folder once');
  const folder = scene('normal').projects.find(p => p.open && p.kind === 'folder');
  await page.evaluate(row => __fake.push({t:'change', rev:101, sets:[{c:'projects',put:[row]}]}), folder);
  await page.locator('.empty-window h1').filter({hasText:'No project in this window'}).waitFor({state:'attached'});
  await named('No project in this window');
  await tide(page);
  for (const e of page.errors) failures.push(`[${ENGINE}] Home, a first start: page: ${e}`);
  await page.context().close();

  for (const guard of ['low power', 'reduced motion']) {
    page = await open(browser, {label:'workspace', records:{...projects('first-agents'), holdWelcome:true, lowPower:guard === 'low power'}, url, dpr:1});
    await page.evaluate(() => __fake.emit({do:'where',front:true,window:'workspace'}));
    if (guard === 'reduced motion') await page.emulateMedia({reducedMotion:'reduce'});
    await welcome(page);
    await page.locator('.welcome .wordmark').waitFor();
    expect(await page.locator('.tide-room').evaluate(room => {
      const animations = room.getAnimations({subtree:true});
      return room.querySelectorAll('.wave').length === 3 && animations.length === 0;
    }), `Welcome under ${guard} starts with the finished lettering and still waves`);
    for (const e of page.errors) failures.push(`[${ENGINE}] Welcome under ${guard}: ${e}`);
    await page.context().close();
  }

  // Keyboard and host menu commands share the toolbar's readiness gate.
  page = await open(browser, {label:'workspace',records:{...scene('normal'),sessionStarts:true,holdWelcome:true},url,dpr:1});
  await page.locator('.newt:disabled').waitFor();
  for (const id of ['new-task','settings','open-workspace','find','new-terminal'])
    await page.evaluate(id=>__fake.emit({do:'menu',id}),id);
  await page.keyboard.press('Meta+n');
  expect(await page.locator('button:enabled:not(.wb),.empty-window, [role=dialog]').count()===0,'Startup exposed a command before the snapshot');
  expect(await captures(page)===0,'Startup sent a task before the snapshot');
  await welcome(page);
  await page.locator('.newt:enabled').click();
  await page.locator('.new-composer textarea').waitFor();
  const before = await page.evaluate(() => __ws.current()?.id);
  await page.keyboard.press('Meta+Enter');
  await page.waitForFunction(old => __ws.current()?.id && __ws.current().id !== old && document.activeElement?.closest('.xterm'), before);
  expect(await captures(page) === 1,'Start captures exactly one session in the focused folder');
  await page.context().close();

  // The global shortcut works while the core supplies its first records.
  page = await open(browser, {label:'workspace',records:{...scene('normal'),sessionStarts:true,holdWelcome:true},url,dpr:1});
  await page.evaluate(() => { __fake.emit({do:'focus', at:'capture:new-task'}); });
  await welcome(page);
  await page.locator('.new-composer textarea').waitFor();
  await page.context().close();

  // A refused snapshot keeps the actual failure and its retry in the window.
  page = await open(browser, {label:'workspace',records:{...scene('normal'),sessionStarts:true,holdWelcome:true,subRefuse:'the store is locked'},url,dpr:1});
  await page.locator('.newt:disabled').waitFor();
  await welcome(page);
  await page.getByRole('alert').filter({hasText:'the store is locked'}).waitFor();
  expect((await page.locator('.side-foot .foot-error').innerText()).includes('the store is locked'),'The sidebar foot shows the snapshot error');
  expect(await page.getByRole('button',{name:'Try again'}).isEnabled(),'The refused snapshot has no retry');
  expect(await page.locator('.newt').isDisabled(),'The refused snapshot enabled task capture');
  await page.context().close();

  // 5: the window is shown (host.ready) with the counts when the core answers at once or within the page's 1.5 s,
  // and saying "Starting…" when it is slower.
  for (const [how, extra, starting] of [['at once', {}, false], ['in 1 s', { welcomeMs: 1000 }, false], ['not yet', { holdWelcome: true }, true]]) {
    page = await open(browser, { label: 'workspace', records: { ...scene('normal'), ...extra }, url, dpr: 1 });
    const shown = await until(() => page.evaluate(() => window.__fake.ready ?? null), (v) => !!v, 5000);
    expect(!!shown && (shown.foot === 'Starting…') === starting, `the core answering ${how}: the window was shown ${shown ? `after ${Math.round(shown.at)} ms saying "${shown.foot}"` : 'never'}${starting ? ', not "Starting…"' : ''}`);
    await page.context().close();
  }
}

async function sandboxImageMenu(browser, url) {
  const base = scene('normal');
  const page = await open(browser, { label: 'workspace', records: base, url, dpr: 1 });
  await page.waitForFunction(() => __ws.ui.ready);
  const projectId = await page.evaluate(() => __ws.ui.view);

  // Stub host sandbox calls so we test failed start vs successful start without Docker.
  await page.evaluate(() => {
    window.__sbStarts = [];
    window.__sbFailNext = true;
    window.__remoteHost = (name, args) => {
      if (name === 'host.sandbox_fetch_needed') return { needed: false, image: '' };
      if (name === 'host.sandbox_list') return { sandboxes: [] };
      if (name === 'host.sandbox_runtime') return { runtime: 'docker', running: true };
      // Claude Code has a sign-in for sandboxes: the start goes straight to the workspace.
      if (name === 'host.sandbox_signins') return { kept: [{ agent: 'claude', name: 'Claude Code', runtime: 'docker' }] };
      if (name === 'host.environment_connect') return { attempt: 'a1' };
      if (name === 'host.sandbox_start') {
        window.__sbStarts.push(args);
        if (window.__sbFailNext) throw Object.assign(new Error('Image pull refused in fixture.'), { code: 'failed' });
        const id = '019a8b6c-7d10-7000-8000-000000009999';
        const sandbox = {
          id, name: 'sandbox-999999', project_id: args.project_id, project_name: args.project_name,
          image: args.image, runtime: 'docker', network: args.network, network_label: 'Model providers',
          container: 'align52-sb-999999', agent: args.agent, state: 'running', branch: 'align52/999999',
          destination: 'main', left_out: false, files: 0, insertions: 0, deletions: 0, created: Date.now(),
        };
        const environment = {
          id, name: sandbox.name, hops: [{ kind: 'docker', container: sandbox.container, runtime: 'docker' }],
          state: 'offline', offline: true, sandbox: true, sandbox_image: args.image, sandbox_network: args.network,
        };
        return { environment, sandbox, preparing: null };
      }
      return {};
    };
  });

  // 1. A fresh local Git project can start in a sandbox, made from debian:bookworm, beside the key that starts it.
  await page.evaluate(()=>__ws.openSessionSheet());
  await page.locator('#session-sheet').waitFor();
  const boxKey = page.locator('#session-sheet .sandbox-start');
  const imgChip = page.getByRole('button', { name: 'Sandbox image', exact: true });
  await imgChip.waitFor();
  expect((await imgChip.textContent()).trim() === 'debian:bookworm', 'fresh project preselects debian:bookworm');
  const [startBox, imgBox] = [await boxKey.boundingBox(), await imgChip.boundingBox()];
  expect(imgBox.x + imgBox.width < startBox.x && Math.abs(imgBox.y - startBox.y) < 2, 'the image stands on the line of the key it belongs to');

  // 2. Open menu: four ready images + Other image…, nothing wraps, menu keeps one size when switching to Other image….
  await imgChip.click();
  const menu = page.locator('.sb-image-menu:popover-open');
  await menu.waitFor();
  const items = await menu.locator('[role=menuitemradio]').evaluateAll((els) =>
    els.map((el) => [el.querySelector('.sb-image-name')?.textContent, el.querySelector('.sb-image-note')?.textContent, el.getAttribute('aria-checked')]),
  );
  expect(JSON.stringify(items) === JSON.stringify([
    ['debian:bookworm', 'Shell', 'true'],
    ['node:22-bookworm', 'JavaScript', 'false'],
    ['python:3.12-bookworm', 'Python scripts', 'false'],
    ['rust:bookworm', 'Cargo', 'false'],
  ]), `ready image rows match: ${JSON.stringify(items)}`);
  const noWrapBefore = await menu.locator(':scope > button').evaluateAll((els) => els.every((b) => b.offsetHeight <= 37));
  expect(noWrapBefore, 'no image menu row wraps');
  const layoutSize = () => menu.evaluate((el) => ({ width: el.offsetWidth, height: el.offsetHeight }));
  const sizeBefore = await layoutSize();
  await menu.getByRole('menuitem', { name: 'Other image…', exact: true }).click();
  const imgInput = menu.getByRole('textbox', { name: 'Image', exact: true });
  await imgInput.waitFor();
  const sizeEditing = await layoutSize();
  expect(sizeBefore.width === sizeEditing.width && sizeBefore.height === sizeEditing.height,
    `image menu keeps one size while open (${sizeBefore.width}x${sizeBefore.height} -> ${sizeEditing.width}x${sizeEditing.height})`);

  // 3. Invalid custom image refused in place; valid custom image chosen via Return without saving yet.
  await imgInput.fill('--privileged');
  await imgInput.press('Enter');
  await menu.locator('.sb-image-err').waitFor();
  expect(/dash/i.test(await menu.locator('.sb-image-err').textContent()), 'invalid image explains refusal');
  const sizeInvalid = await layoutSize();
  expect(sizeInvalid.width === sizeBefore.width && sizeInvalid.height === sizeBefore.height,
    `invalid image keeps the picker size (${JSON.stringify(sizeBefore)} -> ${JSON.stringify(sizeInvalid)})`);
  await imgInput.fill('ghcr.io/tidepool/web:2');
  await imgInput.press('Enter');
  await menu.waitFor({ state: 'detached' });
  expect((await imgChip.textContent()).trim() === 'ghcr.io/tidepool/web:2', 'valid custom image updates chip');
  expect(await page.evaluate((id) => (__ws.records.projects.get(id)?.sandbox_images ?? []).length === 0, projectId),
    'typing a custom image does not save it before a successful start');

  // 4. A failed start does not remember the custom image; a successful start does.
  await boxKey.click();
  await page.waitForFunction(() => window.__sbStarts.length === 1);
  expect(await page.evaluate((id) => window.__sbStarts[0].project_id === id && window.__sbStarts[0].image === 'ghcr.io/tidepool/web:2', projectId),
    'start used typed custom image for the active project');
  await page.waitForFunction(() => !document.querySelector('[data-opening]'));
  expect(await page.evaluate((id) => (__ws.records.projects.get(id)?.sandbox_images ?? []).length === 0, projectId),
    'failed start does not remember the custom image');

  await page.evaluate(() => { window.__sbFailNext = false; });
  await page.evaluate(()=>__ws.openSessionSheet());
  await page.locator('#session-sheet').waitFor();
  await imgChip.click();
  await page.locator('.sb-image-menu:popover-open').getByRole('menuitem', { name: 'Other image…', exact: true }).click();
  await page.locator('.sb-image-menu:popover-open').getByRole('textbox', { name: 'Image', exact: true }).fill('ghcr.io/tidepool/web:2');
  await page.locator('.sb-image-menu:popover-open').getByRole('button', { name: 'Use image', exact: true }).click();
  await boxKey.click();
  await page.waitForFunction(() => window.__sbStarts.length === 2);
  await page.waitForFunction((id) => __ws.records.projects.get(id)?.sandbox_images?.[0] === 'ghcr.io/tidepool/web:2', projectId);

  // 5. Next session preselects the last used image and shows it first with "Last used".
  await page.evaluate(()=>__ws.openSessionSheet());
  await page.locator('#session-sheet').waitFor();
  // The tab in focus is the sandbox that still connects: nothing starts there, so the folder here is chosen.
  await page.getByRole('button', { name: 'Machine and folder', exact: true }).click();
  await page.getByRole('menuitemradio', { name: /This computer/ }).click();
  await imgChip.waitFor();
  expect((await imgChip.textContent()).trim() === 'ghcr.io/tidepool/web:2', 'next session preselects last used image');
  await imgChip.click();
  const nextMenu = page.locator('.sb-image-menu:popover-open');
  await nextMenu.waitFor();
  const nextItems = await nextMenu.locator('[role=menuitemradio]').evaluateAll((els) =>
    els.map((el) => [el.querySelector('.sb-image-name')?.textContent, el.querySelector('.sb-image-note')?.textContent, el.getAttribute('aria-checked')]),
  );
  expect(JSON.stringify(nextItems) === JSON.stringify([
    ['ghcr.io/tidepool/web:2', 'Last used', 'true'],
    ['debian:bookworm', 'Shell', 'false'],
    ['node:22-bookworm', 'JavaScript', 'false'],
    ['python:3.12-bookworm', 'Python scripts', 'false'],
    ['rust:bookworm', 'Cargo', 'false'],
  ]), `next session menu puts Last used first: ${JSON.stringify(nextItems)}`);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // 6. Old pins are ignored. A remembered ready image appears once and is preselected.
  await page.evaluate((id) => {
    const p = __ws.records.projects.get(id);
    __fake.push({ t: 'change', rev: 900, sets: [{ c: 'projects', put: [{ ...p, rev: 900, sandbox_images: ['node:22-bookworm', 'ghcr.io/tidepool/web:2'], sandbox_default: 'rust:bookworm' }] }] });
  }, projectId);
  await page.evaluate(()=>__ws.openSessionSheet());
  await page.locator('#session-sheet').waitFor();
  // The tab in focus is the sandbox that still connects: nothing starts there, so the folder here is chosen.
  await page.getByRole('button', { name: 'Machine and folder', exact: true }).click();
  await page.getByRole('menuitemradio', { name: /This computer/ }).click();
  await imgChip.waitFor();
  expect((await imgChip.textContent()).trim() === 'node:22-bookworm', 'last used wins over an obsolete pin');
  await imgChip.click();
  const dedupItems = await page.locator('.sb-image-menu:popover-open [role=menuitemradio]').evaluateAll((els) =>
    els.map((el) => [el.querySelector('.sb-image-name')?.textContent, el.querySelector('.sb-image-note')?.textContent, el.getAttribute('aria-checked')]),
  );
  expect(JSON.stringify(dedupItems) === JSON.stringify([
    ['node:22-bookworm', 'Last used', 'true'],
    ['ghcr.io/tidepool/web:2', 'Saved', 'false'],
    ['debian:bookworm', 'Shell', 'false'],
    ['python:3.12-bookworm', 'Python scripts', 'false'],
    ['rust:bookworm', 'Cargo', 'false'],
  ]), `remembered ready image appears once in remembered place and Last used is checked: ${JSON.stringify(dedupItems)}`);

  for (const e of page.errors) failures.push(`[${ENGINE}] sandbox image menu: page: ${e}`);
  await page.context().close();
}


// The sign-in for sandboxes inside the New session menu (sandbox-proper, section 03), driven by a stand-in host and a
// stand-in sandbox core: every state, what each key asks of the host, what a pasted code reaches, what Cancel leaves,
// a start the agent refuses, and that the menu keeps its width and its prompt origin in place throughout.
const SHOTS = path.join(__dirname, '../output/signin-states');
const SB = '019a8b6c-7d10-7000-8000-00000000a52a';
const PROTOCOL = Number(/export const VERSION = (\d+)/.exec(require('node:fs').readFileSync(path.join(__dirname, '../core/proto/protocol.ts'), 'utf8'))[1]);

function signInStage({ sb, protocol }) {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const fix = window.__sb = { log: [], starts: 0, runtime: 'docker', kept: [], signedIn: false, holdDetect: false, held: [],
    terminals: [], stopped: [], typed: '', links: new Map(), next: 0, paste: null, captured: [], work: null, linked: new Set() };
  const frame = (c) => {
    const bytes = enc.encode(JSON.stringify(c)), f = new Uint8Array(5 + bytes.length);
    new DataView(f.buffer).setUint32(0, bytes.length + 1, true);
    f.set(bytes, 5);
    return f;
  };
  window.__remoteHost = (name, args) => {
    if (name === 'host.environment_signin_code' && fix.agent === 'agy') {
      if (args.target !== sb || args.address !== fix.googlePage) throw new Error('Rejected page');
      fix.log.push({ name, args: { target: sb, open: args.open } });
      return { host: 'accounts.google.com', agent: 'Antigravity' };
    }
    fix.log.push({ name, args: JSON.parse(JSON.stringify(args ?? {})) });
    if (name === 'host.sandbox_runtime') return { runtime: fix.runtime, running: !!fix.runtime };
    if (name === 'host.sandbox_signins') return { kept: fix.kept };
    if (name === 'host.sandbox_fetch_needed') return { needed: false, image: '' };
    if (name === 'host.sandbox_list') return { sandboxes: [] };
    if (name === 'host.sandbox_start') {
      fix.starts++;
      fix.agent = args.agent;
      const sandbox = { id: sb, name: 'Sandbox (cuegrid)', project_id: args.project_id, project_name: args.project_name, image: args.image,
        runtime: 'docker', network: args.network, network_label: 'Model providers', container: 'a52dev-sign-sb', agent: args.agent,
        state: 'running', branch: 'align52/a52a', destination: 'main', left_out: false, files: 0, insertions: 0, deletions: 0, created: Date.now() };
      const environment = { id: sb, name: sandbox.name, hops: [{ kind: 'docker', container: sandbox.container, runtime: 'docker' }],
        state: 'offline', offline: true, sandbox: true, sandbox_image: args.image, sandbox_network: args.network };
      return { environment, sandbox, preparing: null, signin_kept: fix.kept.length ? null : args.agent === 'agy' ? 'Antigravity' : args.agent === 'codex' ? 'Codex' : 'Claude Code', signin_busy: null };
    }
    if (name === 'host.environment_connect') {
      // As the host: a connection already made is joined, and comes back only once.
      if (args.background && !fix.linked.has(args.target)) {
        fix.linked.add(args.target);
        queueMicrotask(() => __fake.emit({ target: args.target, generation: ++fix.next }, 'environment_back'));
      }
      return { attempt: 'attempt-' + fix.log.length };
    }
    if (name === 'host.environment_page_open') return { host: 'claude.ai', paste: fix.paste };
    // The host's rule for the agent's own code page (answer.rs `code_page_of`), as far as this stand-in needs it.
    if (name === 'host.environment_signin_code') {
      if (args.target === sb && fix.agent === 'codex' && args.address === 'https://auth.openai.com/codex/device') return { host: 'auth.openai.com', agent: 'Codex' };
      if (args.target === sb && /^https:\/\/claude\.ai\/oauth\/authorize\?z-[A-Za-z0-9_-]{43}$/.test(args.address)) return { host: 'claude.ai', agent: 'Claude Code' };
      throw Object.assign(new Error('This is not the code page of the sandbox\'s agent.'), { code: 'invalid' });
    }
    if (name === 'host.sandbox_end') return { sandbox: null };
    return {};
  };
  window.__targetFixture = {
    open(target, generation, send) {
      const push = (c) => send(frame(c));
      fix.links.set(target, push);
      fix.raw = send;
      push({ t: 'welcome', v: protocol, as: 'device', core: 'fixture', build: 'test', calls: ['sub', 'agents.detect', 'terminal.open', 'terminal.stop'] });
    },
    send(target, generation, bytes) {
      const push = fix.links.get(target);
      if (!push) return false;
      for (let at = 0; at < bytes.length;) {
        const len = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0, true);
        const kind = bytes[at + 4], body = bytes.subarray(at + 5, at + 4 + len);
        at += 4 + len;
        // Typed into a terminal: what reaches the sign-in command's input.
        if (kind === 1) { fix.typed += dec.decode(body.subarray(4)); continue; }
        const c = JSON.parse(dec.decode(body));
        if (c.t !== 'call') continue;
        const reply = (ok) => push({ t: 'reply', id: c.id, ok });
        const detect = () => reply({ agents: [{ id: fix.agent, installed: true, supported: true, signed_in: fix.signedIn, stale: false }] });
        if (c.name === 'sub') { push({ t: 'change', snap: true, rev: 1, sets: [] }); reply({ rev: 1 }); }
        else if (c.name === 'agents.detect') fix.holdDetect ? fix.held.push(detect) : detect();
        else if (c.name === 'terminal.open') { const s = 100 + fix.terminals.length; fix.terminals.push({ id: c.args.id, s, start: c.args.start }); reply({ s, credit: 65536, from: 0 }); }
        else if (c.name === 'terminal.stop') { fix.stopped.push(c.args.id); reply(null); }
        // The session asked for, as the sidebar package starts every sandbox session: in the sandbox's `/work`.
        else if (c.name === 'project.add') {
          fix.work = c.args.id;
          push({t:'change',rev:2,sets:[{c:'projects',put:[{id:fix.work,folder:'/work',kind:'folder',rev:2,name:'Sandbox',open:true,available:true}]}]});
          reply(c.args.id);
        }
        else if (c.name === 'thought.capture') { fix.captured.push(c.args); reply({ id: c.args.id }); }
      }
      return true;
    },
  };
  // The sign-in command ends, as `claude auth login` does once it signed in or gave up.
  fix.end = (exit) => {
    const t = fix.terminals.at(-1), push = fix.links.get(sb);
    push({ t: 'mark', s: t.s, at: 0, exit });
    push({ t: 'close', s: t.s, why: 'done' });
  };
  fix.release = () => { for (const go of fix.held.splice(0)) go(); };
  // What the sign-in command prints, on its terminal's stream: Claude Code's lines, with its code page as text and as an
  // OSC 8 link (`page`: a made-up key of the right shape, or none).
  fix.say = (page) => {
    const link = page ? `\x1b]8;;${page}\x07${page}\x1b]8;;\x07` : 'https://example.com/elsewhere';
    fix.print(`Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n${link}\r\nPaste code here if prompted > `);
  };
  fix.print = (output) => {
    const t = fix.terminals.at(-1);
    const bytes = enc.encode(output);
    const f = new Uint8Array(9 + bytes.length);
    new DataView(f.buffer).setUint32(0, bytes.length + 5, true);
    f[4] = 1;
    new DataView(f.buffer).setUint32(5, t.s, true);
    f.set(bytes, 9);
    fix.raw(f);
  };
  fix.googlePage = 'https://accounts.google.com/o/oauth2/auth?stand-in';
  fix.codePage = (n) => 'https://claude.ai/oauth/authorize?z-' + String(n).padStart(43, 'k');
  fix.page = (said) => __fake.emit({ target: sb, terminal: fix.terminals.at(-1).id, environment: 'Sandbox (cuegrid)', sandbox: true, ...said }, 'environment_page');
}

async function sandboxSignInMenu(browser, url) {
  const fs = require('node:fs');
  const webkit = ENGINE === 'webkit';
  if (webkit) fs.mkdirSync(SHOTS, { recursive: true });
  const say = (what) => `sandbox sign-in menu: ${what}`;
  const withChoices = () => {
    const records = scene('normal');
    records.agents.push({ ...records.agents[0], id: 'agy', name: 'Antigravity', program: 'agy', version: '1.6.0' });
    require('./session-choices-check.cjs').addChoices(records, records.agents[0].checked);
    return records;
  };
  const opened = async (records = withChoices(), init = '') => {
    const page = await open(browser, { label: 'workspace', records, url, dpr: webkit ? 2 : 1, viewport: { width: 1440, height: 900 }, init });
    await page.waitForFunction(() => __ws.ui.ready);
    await page.evaluate(signInStage, { sb: SB, protocol: PROTOCOL });
    return page;
  };
  const sheet = (page) => page.locator('#session-sheet');
  const phase = (page) => page.evaluate(() => document.querySelector('#session-sheet')?.dataset.signin ?? null);
  const atPhase = (page, want) => page.waitForFunction((want) => document.querySelector('#session-sheet')?.dataset.signin === want, want);
  const where = (page) => page.evaluate(() => {
    const box = (q) => document.querySelector(q)?.getBoundingClientRect();
    const d = box('#session-sheet'), p = box('#session-sheet textarea'), a = box('#session-sheet .kit-destination');
    const detail = box('#session-sheet .session-detail'), deck = box('#session-sheet .sandbox-deck');
    return { width: d.width, height: d.height, left: d.left, prompt: p.top, agentBottom: a.bottom,
      detail: detail && [detail.top,detail.bottom], deck: [deck.top,deck.bottom],
      footRows: [...document.querySelectorAll('#session-sheet footer > *, #session-sheet .draft-answer > *')].every((e) => e.getBoundingClientRect().height <= 30) };
  });
  // Every key and word at the sheet's foot: its own line and, below it, the deck of the sandbox.
  const foot = (page) => page.evaluate(() => [...document.querySelectorAll('#session-sheet footer > *, #session-sheet .draft-answer > *, #session-sheet .sandbox-start')].map((e) => e.innerText.replace(/\s+/g, ' ').trim()));
  const agentSays = (page) => page.evaluate(() => document.querySelector('#session-sheet .session-signin-state')?.innerText.trim() ?? null);
  const hostCalls = (page, name) => page.evaluate((name) => __sb.log.filter((c) => c.name === name).map((c) => c.args), name);
  const picture = async (page, name) => {
    if (webkit) await sheet(page).screenshot({ path: path.join(SHOTS, name + '.png') });
  };
  const choose = async (page) => {
    await page.evaluate(()=>__ws.openSessionSheet());
    await sheet(page).waitFor();
    await page.getByRole('button', { name: 'Sandbox image', exact: true }).waitFor();
    await page.waitForFunction(() => __sb.log.some((c) => c.name === 'host.sandbox_signins'));
    await sheet(page).locator('textarea').fill('Fix the lap count.');
  };
  let page = await opened();
  try {
    // 1. No kept place for Claude Code on the runtime: the menu knows, before anything starts.
    await choose(page);
    await page.locator('#session-sheet .sandbox-start', { hasText: 'Sign in' }).waitFor();
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Close esc', 'Start and send ⌘↩', 'Sign in to Claude Code for sandboxes']), say(`the sandbox's key names the sign-in, Start starts here: ${JSON.stringify(await foot(page))}`));
    expect(await agentSays(page) === null, say('the agent is signed in where Start starts it'));
    const before = await where(page);
    expect(before.deck[0] > before.agentBottom, say(`the sign-in action sits below the choices (${JSON.stringify(before)})`));
    const same = async (state) => {
      const now = await where(page);
      expect(now.width === before.width && now.height === before.height && now.left === before.left && Math.abs(now.prompt - before.prompt) < 0.5,
        say(`${state}: the menu keeps its size and its prompt origin in place (${JSON.stringify(before)} -> ${JSON.stringify(now)})`));
      expect(now.footRows, say(`${state}: nothing in the foot wraps`));
      expect(now.deck[1] === before.deck[1] && now.deck[0] > now.agentBottom && (!now.detail || now.detail[0] >= now.deck[0] && now.detail[1] <= now.deck[1]),
        say(`${state} fits in the deck, which borrows from the paper above (${JSON.stringify(now)})`));
    };
    await picture(page, '01-not-signed-in');

    // 2. The key: the sandbox starts and connects; the menu keeps everything in view, locked, and is getting it ready.
    await page.evaluate(() => { __sb.holdDetect = true; });
    await page.keyboard.press('Shift+Meta+Enter');
    await atPhase(page, 'preparing');
    await page.waitForFunction(() => __sb.held.length === 1);
    expect(await agentSays(page) === 'Signing in', say('the agent row says Signing in'));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Getting sandbox ready']), say(`preparing foot: ${JSON.stringify(await foot(page))}`));
    expect(await page.evaluate(() => !document.querySelector('#session-sheet .sb-image-chip') && [...document.querySelectorAll('#session-sheet .surface-chip')].every((b) => b.disabled) && document.querySelector('#session-sheet textarea').readOnly
      && document.querySelector('#session-sheet textarea').value === 'Fix the lap count.' && document.querySelector('#session-sheet [aria-label=Model]')?.disabled
      && !document.querySelector('#session-sheet [aria-label="Effort"]')), say('the prompt, agent and model stay locked and status replaces effort'));
    const starts = await hostCalls(page, 'host.sandbox_start');
    expect(starts.length === 1 && starts[0].agent === 'claude' && starts[0].image === 'debian:bookworm' && starts[0].signin === true,
      say('one sandbox starts, for Claude Code with the chosen image, marked as the menu\'s sign-in for the host'));
    expect((await hostCalls(page, 'host.environment_connect')).every((a) => a.background === true), say('the sandbox connects in the background: the window stays'));
    await same('Getting sandbox ready');
    await picture(page, '02-getting-sandbox-ready');

    // The agent says there it is not signed in: its own sign-in command starts, with no project.
    await page.evaluate(() => { __sb.holdDetect = false; __sb.release(); });
    await page.waitForFunction(() => __sb.terminals.length === 1);
    const started = await page.evaluate(() => __sb.terminals[0].start);
    expect(started.argv[0] === 'sh' && started.argv.at(-1).includes('exec claude auth login') && !started.project, say(`the agent's own sign-in command runs, in no project: ${JSON.stringify(started)}`));
    expect(await page.evaluate(() => localStorage.getItem('align52.sandboxSignIn.claude')) === 'out', say('what the agent said is noted for the next menu'));

    // 3. Its page asks: what the person allows, and the key that opens the maker's page.
    await page.evaluate(() => __sb.page({ kind: 'asks', why: 'sandbox', ask: 'ask-1', host: 'claude.ai', signin: 'Claude Code', logout: 'in claude.ai Settings › Account' }));
    await atPhase(page, 'asks');
    const rows = await page.evaluate(() => [...document.querySelectorAll('.session-signin-rows > p')].map((p) => [p.firstChild.textContent, p.lastChild.textContent]));
    expect(JSON.stringify(rows) === JSON.stringify([['Request', 'Unverified program in the sandbox'], ['Sign-in', 'Kept for every sandbox'], ['Read or edit', 'Any program in those sandboxes']]), say(`the three rows: ${JSON.stringify(rows)}`));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Open claude.ai in browser ⌘↩']), say(`asks foot: ${JSON.stringify(await foot(page))}`));
    expect(await page.evaluate(() => !document.querySelector('.foot-strip, .strip')), say('no pane strip shows the sign-in’s page'));
    await same('Approve the browser request');
    await picture(page, '03-approve-request');

    // 4. Opened, through the host's one key for a page that waits.
    await page.getByRole('button', { name: 'Open claude.ai in browser', exact: true }).click();
    await atPhase(page, 'opened');
    expect(JSON.stringify(await hostCalls(page, 'host.environment_page_open')) === JSON.stringify([{ ask: 'ask-1' }]), say('the key opens the page that waits, once'));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Browser opened claude.ai']), say(`opened foot: ${JSON.stringify(await foot(page))}`));
    await same('Browser opened');
    await picture(page, '04-browser-opened');

    // 5. Back from the browser, no answer yet.
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await atPhase(page, 'waiting');
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Waiting for approval claude.ai']), say(`waiting foot: ${JSON.stringify(await foot(page))}`));
    await same('Waiting for approval');
    await picture(page, '05-waiting-for-approval');

    // 7. The answer did not reach the sign-in: the reason, Paste code (Claude Code takes a typed code) and Try again.
    await page.evaluate(() => __sb.page({ kind: 'unreached', unreached: 'nothing', host: 'claude.ai', port: 54545 }));
    await atPhase(page, 'failed');
    expect(await page.locator('#session-sheet .session-signin-line').innerText() === 'No program in the sandbox took the answer', say('the failure says why in one line'));
    expect(await agentSays(page) === 'Not signed in', say('a failed sign-in: the agent row says Not signed in'));
    // Its code page not printed yet (or not the agent's own): no Paste code.
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Try again ⌘↩']), say(`failed foot before a code page: ${JSON.stringify(await foot(page))}`));
    await page.evaluate(() => __sb.say(null));
    await page.waitForFunction(() => __sb.log.some((c) => c.name === 'host.environment_signin_code'));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Try again ⌘↩']), say('a page that is not the agent\'s own code page offers no Paste code'));
    await page.evaluate(() => __sb.say(__sb.codePage(1)));
    await page.waitForFunction(() => [...document.querySelectorAll('#session-sheet .draft-answer button')].some((b) => b.innerText.trim() === 'Paste code'));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Paste code', 'Try again ⌘↩']), say(`failed foot: ${JSON.stringify(await foot(page))}`));
    expect(await page.locator('#session-sheet .session-signin-line').evaluate((e) => e.scrollHeight <= 46 && getComputedStyle(e).whiteSpace === 'nowrap'), say('the failure line does not wrap'));
    await same('No answer from the browser');
    await picture(page, '07-no-answer');

    // 8. Paste code: one field, and what is typed reaches the waiting sign-in's input alone.
    await page.getByRole('button', { name: 'Paste code', exact: true }).click();
    await atPhase(page, 'paste');
    expect(await page.evaluate((page) => __sb.log.some((c) => c.name === 'host.environment_signin_code' && c.args.open === true && c.args.address === page), await page.evaluate(() => __sb.codePage(1))),
      say('Paste code opens the code page the waiting sign-in printed'));
    const field = page.getByRole('textbox', { name: 'Browser code', exact: true });
    expect(await field.evaluate((e) => e === document.activeElement && e.classList.contains('kit-field')), say('the kit’s field takes the caret'));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Try again', 'Submit code ⌘↩']), say(`paste foot: ${JSON.stringify(await foot(page))}`));
    await same('Use a browser code');
    await picture(page, '08-paste-code');
    const code = 'madeUpCodeNotAnyMakersCode0123#madeUpState';
    await field.fill(code);
    await page.keyboard.press('Meta+Enter');
    await atPhase(page, 'sending');
    await page.waitForFunction((code) => __sb.typed === code + '\r', code);
    const leaked = await page.evaluate((code) => [JSON.stringify(__sb.log), JSON.stringify(__fake.calls), JSON.stringify(__fake.puts),
      JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage })].some((t) => t.includes(code)), code);
    expect(!leaked, say('the code reaches no host call, core call, record or storage'));
    await picture(page, '08b-sending-code');

    // The command ends without a sign-in: the agent still says it is not signed in.
    await page.evaluate(() => __sb.end(1));
    await page.waitForFunction(() => document.querySelector('#session-sheet .session-signin-line')?.innerText === 'Claude Code did not sign in');
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Cancel sign-in esc', 'Paste code', 'Try again ⌘↩']), say(`Paste code once the sign-in has ended: ${JSON.stringify(await foot(page))}`));
    // Paste code with the sign-in ended: a new one starts, and its code page opens as soon as it prints it.
    await page.getByRole('button', { name: 'Paste code', exact: true }).click();
    await page.waitForFunction(() => __sb.terminals.length === 2);
    await page.evaluate(() => __sb.page({ kind: 'asks', why: 'sandbox', ask: 'ask-p', host: 'claude.ai', signin: 'Claude Code' }));
    await page.evaluate(() => __sb.say(__sb.codePage(2)));
    await atPhase(page, 'paste');
    expect(await page.evaluate(() => __sb.log.some((c) => c.name === 'host.environment_signin_code' && c.args.open === true && c.args.address === __sb.codePage(2))),
      say('the new sign-in\'s own code page opens'));
    await picture(page, '08c-paste-code-new-sign-in');
    await page.evaluate(() => __sb.end(1));
    await page.waitForFunction(() => document.querySelector('#session-sheet .session-signin-line')?.innerText === 'Claude Code did not sign in');

    // Try again: a new sign-in in the same sandbox.
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.waitForFunction(() => __sb.terminals.length === 3);
    expect((await hostCalls(page, 'host.sandbox_start')).length === 1, say('Try again uses the same sandbox'));
    await page.evaluate(() => __sb.page({ kind: 'asks', why: 'sandbox', ask: 'ask-2', host: 'claude.ai', signin: 'Claude Code' }));
    await atPhase(page, 'asks');

    // While it signs in, the sidebar shows the sandbox as getting ready and nothing else: no row, tab or key opens the
    // sign-in's terminal or a shell there.
    const row = page.locator(`.sb-srow[data-sandbox="${SB}"]`);
    expect(await row.count() === 1 && await row.getAttribute('data-sandbox-state') === 'getting_ready', say('the sidebar shows the sandbox getting ready'));
    expect(await page.evaluate(() => __sb.terminals.every((t) => !document.querySelector(`[data-id="${t.id}"]`))), say('the sign-in\'s terminal is listed nowhere'));
    // The open menu covers this window's sidebar; the row's own click is what another window's would do.
    await row.locator('button').first().evaluate((b) => b.click());
    expect(await page.evaluate(() => __sb.terminals.length === 3 && !__sb.work && __sb.terminals.every((t) => !JSON.stringify(__ws.layout(__ws.ui.view)).includes(t.id))),
      say('the getting-ready row opens nothing'));
    await sheet(page).locator('textarea').focus();
    // Cancel sign-in (esc): nothing is left, and the menu is as it was before its key.
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#session-sheet').dataset.signin);
    await page.waitForFunction(() => __sb.log.some((c) => c.name === 'host.sandbox_signin_leave'));
    const ends = await hostCalls(page, 'host.sandbox_signin_leave');
    const stopped = await page.evaluate(() => __sb.stopped);
    const terminals = await page.evaluate(() => __sb.terminals.map((t) => t.id));
    expect(JSON.stringify(ends) === JSON.stringify([{ sandbox: SB }]), say(`Cancel has the host end the sandbox made for it and the kept place it made: ${JSON.stringify(ends)}`));
    expect(stopped.includes(terminals.at(-1)), say('Cancel ends the sign-in command'));
    expect(await row.count() === 0, say('after Cancel the sidebar shows no sandbox'));
    expect(await page.evaluate(() => !__sb.captured.length && !__fake.calls.includes('session.start')
      && !(__ws.records.projects.get(__ws.ui.view)?.sandbox_images ?? []).length), say('Cancel leaves no session and no remembered image'));
    expect(await sheet(page).locator('textarea').inputValue() === 'Fix the lap count.' && await page.evaluate(() => !document.querySelector('#session-sheet textarea').readOnly),
      say('the prompt is kept, and can be written again'));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Close esc', 'Start and send ⌘↩', 'Sign in to Claude Code for sandboxes']), say(`after Cancel the menu is as before: ${JSON.stringify(await foot(page))}`));
    await same('after Cancel');

    // 6. Signed in: the agent row says so, and the foot starts the session (held here before the session starts).
    await page.keyboard.press('Shift+Meta+Enter');
    await page.waitForFunction(() => __sb.terminals.length === 4);
    await page.evaluate(() => { __fake.records.pendingReads = ['put']; __sb.signedIn = true; __sb.end(0); });
    await atPhase(page, 'signed-in');
    expect(await agentSays(page) === 'Signed in', say('the agent row says Signed in'));
    await page.waitForFunction(() => __sb.log.some((c) => c.name === 'host.sandbox_signin_done'));
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Starting Claude Code and sending prompt']), say(`signed-in foot: ${JSON.stringify(await foot(page))}`));
    await same('Signed in');
    await picture(page, '06-signed-in');
    for (const e of page.errors) failures.push(`[${ENGINE}] ${say('page: ' + e)}`);
    await page.context().close();

    // The session asked for starts in that same sandbox with the prompt, and the menu closes. Here the place is kept
    // and Align52 noted the agent was not signed in; in the sandbox it says it is (signed in meanwhile): no sign-in runs.
    page = await opened(withChoices(), "localStorage.setItem('align52.sandboxSignIn.claude', 'out');");
    await page.evaluate(() => { __sb.kept = [{ agent: 'claude', name: 'Claude Code', runtime: 'docker' }]; __sb.signedIn = true; });
    const phases = await page.evaluateHandle(() => { const seen = []; __ws.menuSignIn.listen((s) => seen.at(-1) !== (s?.phase ?? null) && seen.push(s?.phase ?? null)); return seen; });
    await choose(page);
    await page.locator('#session-sheet .sandbox-start', { hasText: 'Sign in' }).waitFor();
    await page.keyboard.press('Shift+Meta+Enter');
    await sheet(page).waitFor({ state: 'detached' });
    const connects = await hostCalls(page, 'host.environment_connect');
    await page.waitForFunction(() => __sb.captured.length === 1);
    const launch = await page.evaluate(() => __sb.captured[0]);
    expect(connects.every((a) => a.target === SB && a.background), say('the window stays on this computer: the sandbox is only linked in the background'));
    expect(launch.agent === 'claude' && launch.text === 'Fix the lap count.' && launch.project_id === await page.evaluate(() => __sb.work),
      say(`the session asked for starts in that same sandbox's /work with the prompt: ${JSON.stringify(launch)}`));
    await page.waitForFunction(target => __ws.placeInFocus().target === target, SB);
    expect(await page.evaluate(() => __ws.records.projects === __ws.records.forTarget('00000000-0000-0000-0000-000000000000').projects),
      say('the sandbox tab is in focus and the project list still belongs to this computer'));
    expect(JSON.stringify(await phases.jsonValue()) === JSON.stringify(['preparing', 'signed-in', null]), say(`the states it walked: ${JSON.stringify(await phases.jsonValue())}`));
    expect(await page.evaluate(() => __sb.terminals.length === 0 && localStorage.getItem('align52.sandboxSignIn.claude') === 'in'), say('an agent already signed in runs no sign-in, and the note follows what it said'));
    await page.waitForFunction(() => __ws.records.projects.get(__ws.ui.view)?.sandbox_images?.[0] === 'debian:bookworm');
    for (const e of page.errors) failures.push(`[${ENGINE}] ${say('page: ' + e)}`);
    await page.context().close();

    // 4. A start that did not know is refused in the sandbox: the menu opens again with the prompt and choices and signs
    // the agent in there; no tab of setup steps stays.
    page = await opened();
    await page.evaluate(() => { __sb.kept = [{ agent: 'claude', name: 'Claude Code', runtime: 'docker' }]; });
    await choose(page);
    await page.locator('#session-sheet .sandbox-start', { hasText: 'Start in new sandbox' }).waitFor();
    expect(JSON.stringify(await foot(page)) === JSON.stringify(['Close esc', 'Start and send ⌘↩', 'Start in new sandbox ⇧⌘↩']), say(`nothing known: both start keys: ${JSON.stringify(await foot(page))}`));
    await page.keyboard.press('Shift+Meta+Enter');
    await page.waitForFunction(() => __sb.terminals.length === 1);
    await atPhase(page, 'preparing');
    expect(await sheet(page).locator('textarea').inputValue() === 'Fix the lap count.'
      && (await page.getByRole('button', { name: 'Agent', exact: true }).innerText()).trim() === 'Claude Code', say('the refused start comes back with its prompt and choices'));
    expect((await hostCalls(page, 'host.sandbox_start')).length === 1 && !(await hostCalls(page, 'host.environment_connect')).some((a) => !a.background),
      say('the same sandbox, and the window never went there'));
    expect(await page.evaluate(() => !document.querySelector('[data-opening], [data-rollout]') && !sessionStorage.getItem('align52.environment.launch')), say('no setup view or tab stays'));
    await page.evaluate(() => __sb.page({ kind: 'asks', why: 'sandbox', ask: 'ask-9', host: 'claude.ai', signin: 'Claude Code' }));
    await atPhase(page, 'asks');
    await picture(page, '09-refused-start-signs-in');
    await page.keyboard.press('Escape');
    expect(JSON.stringify(await hostCalls(page, 'host.sandbox_signin_own')) === JSON.stringify([{ sandbox: SB, made: false }]),
      say('the menu takes the refused start\'s sandbox over, whose start made no kept place'));
    await page.waitForFunction(() => __sb.log.some((c) => c.name === 'host.sandbox_signin_leave'));
    for (const e of page.errors) failures.push(`[${ENGINE}] ${say('page: ' + e)}`);
    await page.context().close();

    // Google prints the page in the terminal. The host checks it before an explicit browser request.
    const selectGoogle = async () => {
      await choose(page);
      await sheet(page).getByRole('button', { name: 'Agent', exact: true }).click();
      await page.getByRole('menuitemradio', { name: 'Antigravity' }).click();
      await page.waitForFunction(() => !document.querySelector('.surface-menu:popover-open'));
    };
    const googleShot = async name => {
      await page.mouse.move(0, 0);
      expect(await sheet(page).evaluate(el => [...el.querySelectorAll('footer, footer button, .draft-answer, .draft-answer button, .session-signin-progress > span, .session-signin-line, .session-signin-rows p, .choice-name, .session-signin-state')]
        .every(n => n.scrollWidth <= n.clientWidth + 1)), say('Antigravity ' + name + ' rows fit'));
      await sheet(page).screenshot({ path: path.join(__dirname, '../output/shots', 'agy-' + name + '-' + ENGINE + '.png'), scale: 'css', animations: 'disabled', caret: 'hide' });
    };
    page = await opened();
    await selectGoogle();
    const signInGoogle = page.getByRole('button', { name: 'Sign in to Antigravity for sandboxes' });
    await signInGoogle.waitFor();
    await googleShot('menu');
    await signInGoogle.click();
    await page.waitForFunction(() => __sb.terminals.length === 1);
    expect(await page.evaluate(() => __sb.agent === 'agy' && __sb.terminals[0].start.argv.at(-1).endsWith('exec agy login --no-browser')), say('headless Google login'));
    const askGoogle = async () => {
      await page.evaluate(() => {
        __sb.print('https://accounts.google.com.example/o/oauth2/auth?ignored\r\n');
        __sb.print('Open this URL in a browser to sign in with Google:\r\n\r\n  ' + __sb.googlePage.slice(0, -2));
      });
      expect(await phase(page) === 'preparing', say('a partial URL never opens'));
      await page.evaluate(() => __sb.print(__sb.googlePage.slice(-2) + '\r\n\r\nPaste the authorization code (or full callback URL) and press Enter:\r\n'));
      await atPhase(page, 'asks');
      await same('Antigravity asks');
      await googleShot('link');
      await page.getByRole('button', { name: 'Open accounts.google.com in browser' }).click();
      await atPhase(page, 'paste');
      await same('Antigravity code');
    };
    await askGoogle();
    expect(JSON.stringify((await hostCalls(page, 'host.environment_signin_code')).map(a => a.open)) === '[false,true]', say('checked first, opened only by the key'));
    await googleShot('code');
    const codeField = sheet(page).locator('.session-signin-code input');
    await codeField.fill('stand-in');
    await page.getByRole('button', { name: 'Submit code' }).click();
    await page.waitForFunction(() => __sb.typed === 'stand-in\r');
    expect(await page.evaluate(() => !JSON.stringify([__sb.log, localStorage, sessionStorage]).includes('stand-in')), say('no Google link or input kept'));
    await page.evaluate(() => __sb.end(1));
    await atPhase(page, 'failed');
    await same('Antigravity failed');
    expect(await sheet(page).locator('.session-signin-line').innerText() === 'Antigravity did not sign in' && !await codeField.count(), say('failure clears the input'));
    await googleShot('failed');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForFunction(() => __sb.terminals.length === 2);
    await askGoogle();
    expect(await codeField.inputValue() === '', say('retry starts with an empty field'));
    await codeField.fill('stand-in');
    await page.keyboard.press('Meta+Enter');
    await page.waitForFunction(() => __sb.typed === 'stand-in\rstand-in\r');
    await page.evaluate(() => { __fake.records.pendingReads = ['put']; __sb.holdDetect = true; __sb.end(0); });
    await atPhase(page, 'checking');
    await page.waitForFunction(() => __sb.held.length === 1);
    expect(await page.evaluate(() => __sb.starts === 1 && !__sb.captured.length), say('retry stays in the sandbox and waits for status'));
    await page.evaluate(() => { __sb.signedIn = true; __sb.release(); });
    await atPhase(page, 'signed-in');
    await same('Antigravity signed in');
    expect(await agentSays(page) === 'Signed in' && (await hostCalls(page, 'host.sandbox_signin_done')).length === 1, say('one confirmed handover'));
    await googleShot('signed-in');
    for (const e of page.errors) failures.push('[' + ENGINE + '] ' + say('page: ' + e));
    await page.context().close();

    // A page on the right host with a rejected query must never reach the browser or a code field.
    page = await opened();
    await selectGoogle();
    await page.getByRole('button', { name: 'Sign in to Antigravity for sandboxes' }).click();
    await page.waitForFunction(() => __sb.terminals.length === 1);
    await page.evaluate(() => __sb.print(__sb.googlePage + '&extra=1\r\n'));
    await atPhase(page, 'failed');
    await page.waitForFunction(() => __sb.stopped.length === 1);
    expect(!await sheet(page).locator('.session-signin-code input').count()
      && !(await hostCalls(page, 'host.environment_signin_code')).some(a => a.open), say('a rejected Google page stops the login'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => __sb.log.some(c => c.name === 'host.sandbox_signin_leave'));
    for (const e of page.errors) failures.push('[' + ENGINE + '] ' + say('page: ' + e));
    await page.context().close();

    // A later sandbox rechecks a kept sign-in and starts the original prompt without another login.
    page = await opened(withChoices(), "localStorage.setItem('align52.sandboxSignIn.agy', 'out');");
    await page.evaluate(() => { __sb.kept = [{agent:'agy', name:'Antigravity', runtime:'docker'}]; __sb.signedIn = true; });
    await selectGoogle();
    await page.keyboard.press('Shift+Meta+Enter');
    await page.waitForFunction(() => __sb.captured.length === 1);
    expect(await page.evaluate(() => !__sb.terminals.length && __sb.captured[0].agent === 'agy' && __sb.captured[0].text === 'Fix the lap count.'
      && __sb.captured[0].project_id === __sb.work && localStorage.getItem('align52.sandboxSignIn.agy') === 'in'), say('kept Google sign-in starts the requested prompt'));
    for (const e of page.errors) failures.push('[' + ENGINE + '] ' + say('page: ' + e));
    await page.context().close();

    // Codex device login. Only the stand-in ever supplies a code or an account here.
    page = await opened();
    await choose(page);
    await sheet(page).getByRole('button', { name: 'Agent', exact: true }).click();
    await page.locator('.surface-menu:popover-open [role=menuitemradio]', { hasText: 'Codex' }).click();
    const shot = name => sheet(page).screenshot({ path: path.join(__dirname, '../output/shots', 'codex-' + name + '-' + ENGINE + '.png'), scale: 'css' });
    await page.getByRole('button', { name: 'Sign in to Codex for sandboxes' }).click();
    await page.waitForFunction(() => __sb.terminals.length === 1);
    expect(await page.evaluate(() => __sb.terminals[0].start.argv.at(-1).endsWith('exec codex login --device-auth')), say('device command'));
    await page.evaluate(() => { __sb.print('Error logging in: error sending request for url (https://auth.openai.com/api/accounts/deviceauth/usercode)\r\n'); __sb.end(1); });
    await atPhase(page, 'failed');
    expect(await sheet(page).locator('.session-signin-line').innerText() === 'Codex could not reach OpenAI from this sandbox', say('network failure explained'));
    await same('Codex failed');
    await shot('failed');
    await page.getByRole('button', { name: 'Try again' }).click();
    await page.waitForFunction(() => __sb.terminals.length === 2);
    await page.evaluate(() => {
      __sb.print('   https://auth.openai.com.example/codex/device\r\n2. Enter this one-time code\r\n   FAKE-XXXXX\r\n');
      __sb.print('   \x1b[94mhttps://auth.openai.com/codex/dev');
      __sb.print('ice\x1b[0m\r\n\r\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\r\n   \x1b[94mTEST-ABCD');
    });
    expect(await phase(page) === 'preparing', say('no partial code or other address'));
    await page.evaluate(() => __sb.print('E\x1b[0m\r\n'));
    await atPhase(page, 'asks');
    await same('Codex device');
    const device = sheet(page).locator('.session-device');
    expect(await device.locator('code').textContent() === 'TEST-ABCDE', say('whole device code'));
    expect(await device.evaluate(e => [e, ...e.querySelectorAll('p, code')].every(n => n.scrollWidth <= n.clientWidth + 1)), say('device rows fit'));
    await shot('device');
    expect(await page.evaluate(() => __fake.clipboard === undefined), say('nothing is copied before the key is pressed'));
    await page.getByRole('button', { name: 'Copy code and open auth.openai.com', exact: true }).click();
    await atPhase(page, 'waiting');
    expect(await page.evaluate(() => __fake.clipboard === 'TEST-ABCDE'), say('copies the code to the clipboard'));
    expect((await foot(page)).join('|').includes('Code copied, waiting for approval'), say(`waiting foot says the code is copied: ${JSON.stringify(await foot(page))}`));
    expect(JSON.stringify(await hostCalls(page, 'host.environment_signin_code')) === JSON.stringify([{target: SB, address:'https://auth.openai.com/codex/device', open:true}]), say('opens only the fixed page'));
    expect(await device.isVisible() && await page.evaluate(() => !__sb.captured.length && !__sb.typed && __sb.starts === 1
      && !JSON.stringify([__sb.log, localStorage, sessionStorage]).includes('TEST-ABCDE')), say('waits in the same sandbox, the code going nowhere but the clipboard'));
    await page.evaluate(() => { __fake.records.pendingReads = ['put']; __sb.holdDetect = true; __sb.end(0); });
    await atPhase(page, 'checking');
    await page.waitForFunction(() => __sb.held.length === 1);
    expect(await page.evaluate(() => !document.querySelector('.session-device') && !__sb.captured.length), say('exit alone never starts the session'));
    await page.evaluate(() => { __sb.signedIn = true; __sb.release(); });
    await atPhase(page, 'signed-in');
    await same('Codex signed in');
    expect(await page.evaluate(() => localStorage.getItem('align52.sandboxSignIn.codex') === 'in' && !document.querySelector('.session-device')), say('account confirmed, code cleared'));
    expect((await hostCalls(page, 'host.sandbox_signin_done')).length === 1, say('hands the signed-in sandbox over once'));
    await shot('signed-in');
    for (const e of page.errors) failures.push('[' + ENGINE + '] ' + say('page: ' + e));
    await page.context().close();

    // A session menu without effort choices has no separate row for sign-in.
    page = await opened(scene('normal'));
    await choose(page);
    await sheet(page).getByRole('button', { name: 'Agent', exact: true }).click();
    await page.locator('.surface-menu:popover-open [role=menuitemradio]', { hasText: 'Codex' }).click();
    const compact = await where(page);
    await page.getByRole('button', { name: 'Sign in to Codex for sandboxes' }).click();
    await page.waitForFunction(() => __sb.terminals.length === 1);
    await page.evaluate(() => __sb.print('https://auth.openai.com/codex/device\r\n2. Enter this one-time code\r\nTEST-ABCDE\r\n'));
    await atPhase(page, 'asks');
    const asking = await where(page);
    expect(asking.width === compact.width && asking.height === compact.height && asking.detail[0] >= asking.deck[0] && asking.deck[1] === compact.deck[1],
      say('fixed size without effort choices ' + JSON.stringify({compact, asking})));
    expect(await sheet(page).locator('.session-device').evaluate(e => [e, ...e.querySelectorAll('p, code')].every(n => n.scrollWidth <= n.clientWidth + 1)),
      say('device rows fit without effort choices'));
    await page.evaluate(() => { __sb.print('Error logging in: access denied\r\n'); __sb.end(1); });
    await atPhase(page, 'failed');
    expect(await sheet(page).locator('.session-signin-line').innerText() === 'OpenAI refused device sign-in for Codex', say('refusal after a code'));
    await page.keyboard.press('Escape');
    for (const e of page.errors) failures.push('[' + ENGINE + '] ' + say('page: ' + e));
    await page.context().close();

    // 5. No runtime on this computer: no Sandbox to choose.
    page = await opened();
    await page.evaluate(() => { __sb.runtime = null; });
    await page.evaluate(()=>__ws.openSessionSheet());
    await sheet(page).waitFor();
    await page.waitForFunction(() => __sb.log.some((c) => c.name === 'host.sandbox_runtime'));
    expect(await sheet(page).getByRole('button',{name:'Machine and folder'}).isDisabled(), say('without a runtime no Environment row offers Sandbox'));
  } finally {
    for (const e of page.errors) failures.push(`[${ENGINE}] ${say('page: ' + e)}`);
    await page.context().close().catch(() => {});
  }
}

async function main() {
  const dist = process.argv.includes('--dist') ? process.argv[process.argv.indexOf('--dist') + 1] : path.join(__dirname, '../ui/dist');
  const server = await serve(path.resolve(dist));
  const checkEngines = require('./check-engines.cjs');
  try {
    for (const engine of checkEngines()) {
      const name = engine.name();
      ENGINE = name;
      const browser = await engine.launch({ headless: true }).catch((e) => {
        if (name !== 'webkit') throw e;
        if (process.env.CI) failures.push('WebKit is not installed for Playwright, so these were not tried in the Mac\'s engine');
        else console.log('NOTE  WebKit is not installed for Playwright: tried in Chromium only');
        return null;
      });
      if (!browser) continue;
      try {
        await emptyWindow(browser, server.url);
        await sandboxImageMenu(browser, server.url);
        await sandboxSignInMenu(browser, server.url);
      } finally {
        await browser.close();
      }
    }
  } finally {
    await server.close();
  }
  for (const f of failures) console.log('FAIL  ' + f);
  console.log(failures.length ? `FAIL  while the core starts: ${failures.length} things wrong` : 'PASS  while the core starts the page says "Starting…" and claims nothing it does not know, enables actions with the first records, and a core that answers in time is never seen starting');
  process.exitCode = failures.length ? 1 : 0;
}
module.exports = {signInStage, SB, PROTOCOL};
if (require.main === module) main().catch((e) => (console.error(e), process.exit(1)));
