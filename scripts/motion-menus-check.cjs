// NODE_PATH=<folder with playwright>/node_modules node scripts/motion-menus-check.cjs --chromium (or --webkit)
// The recorded workspace, fake host and real built UI. Serve only files from this worktree.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engines = require('./check-engines.cjs');
const { open, scene, workspaceReady } = require('./motion-pages.cjs');
const { addChoices } = require('./session-choices-check.cjs');
const { SUPPORTED_AGENTS } = require('../ui/src/pages/person/give.ts');
const dist = path.resolve(__dirname, '../ui/dist');
const now = Date.parse('2026-12-19T13:00Z');
const url = 'https://fixture.invalid';
const windows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0';
const tests = new Map();
const test = (id, run) => tests.set(id, run);

async function fixture(browser, id, still, run) {
  const records = scene('beside', {now}), layout = records.layouts[0].tree;
  layout.tree = {...layout.tree.first, tabs:[...layout.tree.first.tabs, ...layout.tree.second.tabs]};
  records.agents = SUPPORTED_AGENTS.map(({id,name}) => ({...records.agents[0], id, name, program:id}));
  addChoices(records, now);
  records.sandboxRuntime = 'docker';
  if (still) records.prefs.push({id:'motion_ambient', value:'still', rev:9});
  if (id === 'm24') records.update = {state:'available', version:'4.1.1', notes:'Fixture release notes'};
  const ctx = await browser.newContext({viewport:{width:1440,height:1050}, deviceScaleFactor:2,
    ...(id === 'm19' ? {userAgent:windows} : {}), reducedMotion:'no-preference', serviceWorkers:'block'});
  try {
    await ctx.route('**/*', route => {
      const u = new URL(route.request().url()), file = path.resolve(dist, '.' + u.pathname);
      if (u.origin !== url || !file.startsWith(dist + '/') || !fs.existsSync(file)) return route.abort();
      return route.fulfill({path:file});
    });
    await ctx.clock.install({time:now});
    const p = await open(browser, {label:'workspace', records, url, inContext:ctx,
      query:id === 'm05' ? '?session-sheet' : '',
      init:'localStorage.setItem("align52.lastProject",' + JSON.stringify(records.ids.projects.cuegrid) + ')'});
    p.setDefaultTimeout(5000);
    await workspaceReady(p);
    await p.evaluate(() => document.fonts.ready);
    await ctx.clock.pauseAt(new Date(now + Math.ceil(await p.evaluate(() => performance.now())) + 1000));
    await p.evaluate(instrument);
    await run(p, still);
    assert.deepEqual(p.errors, []);
  } finally { await ctx.close(); }
}

// Playwright drives host timers. The document timeline is separate in both engines.
// Catch transitions in the commit that creates them, then seek their own local times.
function instrument() {
  const tracked = '.sheet,.scrim,.settings-light,.settings-fold,.settings button>.i,.rt-transfer,.surface-menu,#session-sheet *';
  const tracks = () => document.getAnimations().filter(a =>
    a.effect?.target?.matches?.(tracked) &&
    !['finished','idle'].includes(a.playState));
  const held = new WeakSet();
  const hold = () => {
    for (const a of tracks()) if (!held.has(a)) {
      held.add(a);
      a.pause();
      a.currentTime = 0;
    }
  };
  new MutationObserver(hold).observe(document.body, {subtree:true, childList:true, attributes:true});
  window.readFrame = ({ms, selectors}) => {
    hold();
    for (const a of tracks()) {
      if (ms >= a.effect.getComputedTiming().endTime) a.finish();
      else a.currentTime = ms;
    }
    const box = el => {
      if (!el) return null;
      const {x,y,width,height} = el.getBoundingClientRect(), s = getComputedStyle(el);
      const text = el.matches('input,textarea') ? el.value : el.textContent;
      return {x,y,width,height,opacity:+s.opacity,transform:s.transform, text:text.trim().slice(0,90)};
    };
    const f = {ms, root:document.documentElement.dataset.effects,
      terminals:[...__ws.engines].map(([id,e]) => [id, e.term?.cols, e.term?.rows]),
      tracks:tracks().map(a => ({name:a.animationName || a.transitionProperty || 'opacity',
        target:a.effect.target.getAttribute('class') || a.effect.target.parentElement?.getAttribute('class') || '',
        duration:a.effect.getTiming().duration})),
      options:[...document.querySelectorAll('.surface-menu:popover-open button')].map(box)};
    for (const [k,selector] of Object.entries(selectors)) f[k] = box(document.querySelector(selector));
    return f;
  };
}

const check = (ok, data) => assert.ok(ok, JSON.stringify(data));
const click = (p, selector) => p.locator(selector).first().evaluate(el => el.click());
const chip = (p, name) => click(p, '#session-sheet button[aria-label="' + name + '"]');
const press = (p, key) => p.keyboard.press(key);
const read = (p, ms, selectors) => p.evaluate(args => readFrame(args), {ms, selectors});
const base = {sheet:'#session-sheet', prompt:'#session-sheet textarea', agent:'#session-sheet .kit-destination', foot:'#session-sheet footer'};
const face = {sheet:'.sheet', scrim:'.scrim', title:'.sheet .sh-h h2', light:'.settings-light', tab:'.set-nav [aria-selected=true]'};
const menu = {menu:'.surface-menu:popover-open'};
const still = p => p.evaluate(() => __fake.push({t:'change',rev:305,sets:[{c:'prefs',put:[{id:'motion_ambient',value:'still',rev:305}]}]}));
const close = (x,y) => Math.abs(x-y) <= .5;
function fixed(a,b,keys) {
  for (const k of keys) check(a[k] && b[k] && ['x','y','width','height'].every(n => close(a[k][n],b[k][n])),
    {ms:b.ms, key:k, before:a[k], after:b[k], tracks:b.tracks});
  assert.deepEqual(b.terminals,a.terminals);
}
function held(a,b) {
  fixed(a,b,['sheet','prompt','foot']);
  check(a.agent.y === b.agent.y && a.agent.height === b.agent.height && a.agent.x === b.agent.x,b);
  assert.equal(b.prompt.text,a.prompt.text);
}
function exactMenu(a,b) {
  fixed(a,b,['menu']);
  check(b.menu.opacity === 1 && b.menu.transform === 'none' && b.menu.width > 0 && b.menu.height > 0 &&
    !b.tracks.some(t => t.target.includes('surface-menu')), b);
}
// The prompt and both rows occupy the same space with or without effort.
async function ordinary(p) {
  const f = await read(p,0,{...base,project:'#session-sheet [aria-label=Project]',
    environment:'#session-sheet [aria-label="Machine and folder"]', effort:'.session-effort'});
  const edge = (f.sheet.width - f.prompt.width) / 2;
  check(close(f.sheet.height,438 + 2 * edge) &&
    close(f.prompt.y - f.sheet.y,edge) && close(f.prompt.height,300) &&
    close(f.project.y - f.prompt.y,316) && close(f.environment.y,f.project.y) &&
    close(f.agent.y - f.prompt.y,352) && close(f.agent.height,28) && close(f.foot.y,f.agent.y), f);
  return f;
}
async function session(p, detached=false) {
  if (!detached) await p.evaluate(()=>__ws.openSessionSheet());
  await p.locator('#session-sheet textarea').fill('Keep the lap count.');
  const f = await ordinary(p);
  check(f.agent?.text.includes('Claude Code') && f.prompt.text === 'Keep the lap count.', f);
  return f;
}

test('m05',async p => {
  const start = await session(p,true);
  await chip(p,'Project');
  const first = await read(p,0,menu);
  for (const ms of [0,37,450]) {
    const f = await read(p,ms,{...base,...menu});
    check(f.root === 'still' && f.menu?.width >= 128 && !f.tracks.length, f);
    exactMenu(first,f);
    held(start,f);
  }
});
for (const id of ['m53','m48']) test(id,async p => {
  const start = await session(p);
  await chip(p,'Model');
  const first = await read(p,0,menu);
  check(first.options.length === 3,first);
  for (const ms of [0,50,69,100,150,450]) {
    if (ms === 100 && id === 'm48') await still(p);
    const f = await read(p,ms,{...base,...menu});
    if (id === 'm48' && ms > 69) check(f.root === 'still' && !f.tracks.length,f);
    held(start,f);
    exactMenu(first,f);
    assert.equal(f.options.length,first.options.length);
    fixed({...first,...first.options},{...f,...f.options},Object.keys(f.options));
  }
  await press(p,'Escape');
  assert.equal(await p.locator('.surface-menu').count(),0);
});
test('m09',async p => {
  const start = await session(p);
  await chip(p,'Model');
  const before = await read(p,0,menu);
  for (const count of [5,3]) {
    assert.equal(await p.locator('.surface-menu button[aria-expanded]').getAttribute('title'),null);
    await click(p,'.surface-menu button[aria-expanded]');
    for (const ms of [0,200,450]) {
      const f = await read(p,ms,{...menu,...base});
      exactMenu(before,f);
      held(start,f);
      check(f.options.length === count && f.options.every(o => close(o.height,before.options[0].height)), f);
      check(await p.locator('.surface-menu').evaluate(el => el.scrollHeight > el.clientHeight) === (count === 5), f);
      if (count === 5) check(f.options.at(-1).text.includes('Sonnet'),f);
    }
    assert.equal(await p.locator('.surface-menu').evaluate(el => getComputedStyle(el).overflowY),'auto');
  }
});
for (const id of ['m08','idea-5']) test(id,async (p,quiet) => {
  const start = await session(p);
  await chip(p,'Effort');
  await p.locator('.effort-slider').focus();
  await press(p,'End');
  await press(p,'ArrowLeft');
  await press(p,'ArrowLeft');
  await press(p,'Escape');
  await chip(p,'Agent');
  const initial = await read(p,0,{...base,level:'.session-effort'});
  held(start,initial);
  check(initial.agent.text.includes('Claude Code') && initial.level.text === 'High',initial);
  await click(p,'.surface-menu button[title="Pi"]');
  for (const ms of [0,80,160,300,450]) {
    const f = await read(p,ms,{...base, effort:'.session-effort',
      slider:'#session-sheet .effort-slider',model:'#session-sheet button[aria-label=Model]',...menu});
    held(start,f);
    check(f.agent.text === 'Pi' && !f.slider && !f.model && !f.menu && !f.effort,f);
    const changing = !quiet && ms < 160;
    check(f.tracks.some(t => t.name === 'session-agent' && t.duration === 160) === changing,f);
    if (quiet) check(f.root === 'still' && !f.tracks.length,f);
  }
  await chip(p,'Agent');
  await click(p,'.surface-menu button[title="Claude Code"]');
  if (id === 'm08') {
    const mid = await read(p,80,base);
    held(start,mid);
    check(mid.tracks.some(t => t.name === 'session-effort'),mid);
    await still(p);
    const stopped = await read(p,80,base);
    held(start,stopped);
    check(stopped.root === 'still' && !stopped.tracks.length,stopped);
  }
  const back = await read(p,160,{...base, level:'.session-effort'});
  held(start,back);
  check(back.level?.text === 'High' && back.agent.text.includes('Claude Code'),back);
  if (id === 'm08') {
    // The opposite direction starts with no slider row to borrow.
    await press(p,'Escape');
    await p.locator('#session-sheet').waitFor({state:'detached'});
    await p.evaluate(() => {
      localStorage.setItem('align52.lastSessionAgent','pi');
      localStorage.setItem('align52.lastSessionTime',String(Date.now()));
    });
    await p.evaluate(()=>__ws.openSessionSheet());
    const compact = await ordinary(p);
    check(compact.agent.text === 'Pi' && !compact.effort,compact);
    await chip(p,'Agent');
    await click(p,'.surface-menu button[title="Claude Code"]');
    const withEffort = await ordinary(p);
    held(compact,withEffort);
    check(withEffort.effort?.width > 0 && withEffort.effort.y >= compact.agent.y &&
      withEffort.effort.y + withEffort.effort.height <= compact.foot.y + compact.foot.height,withEffort);
  }
});
test('m28',async p => {
  const start = await session(p);
  const effort = {thumb:'.effort-thumb',point:'.effort-point[data-chosen][data-lit] i',label:'.effort-point[data-chosen] b'};
  await chip(p,'Effort');
  await p.locator('.effort-slider').focus();
  await press(p,'End');
  for (const ms of [0,50,220,450]) {
    const f = await read(p,ms,{...base,...effort});
    held(start,f);
    check(f.label?.text === 'Max' && close(f.thumb.x+f.thumb.width/2,f.point.x+f.point.width/2) &&
      !f.tracks.some(t => t.name === 'left' || t.name === 'color' && t.target.includes('effort-point')),f);
  }
  const b = await p.locator('.effort-slider').boundingBox(), x = Math.round(b.x + b.width * .42);
  await p.mouse.move(b.x+5,b.y+10);
  await p.mouse.down();
  await p.mouse.move(x,b.y+10);
  const drag = await read(p,0,effort);
  check(close(drag.thumb.x+drag.thumb.width/2,x),drag);
  await p.mouse.up();
});

async function sandbox(p) {
  const start = await session(p);
  // Let the menu's runtime and kept-sign-in queries resolve on the page clock.
  await p.clock.runFor(64);
  const f = await read(p,0,base);
  fixed(start,f,['sheet']);
  check(start.prompt.text === f.prompt.text && start.prompt.y === f.prompt.y,f);
  return f;
}
for (const id of ['m27','m18']) test(id,async p => {
  const start = await sandbox(p);
  await chip(p,'Sandbox image');
  const keys = {...base,...menu, trigger:'.sb-image-chip', field:'.sb-image-menu input', error:'.sb-image-err', reach:'.sb-image-reach'};
  const before = await read(p,0,keys);
  check(before.options.length >= 5 && close(before.menu.y + before.menu.height -
    (before.options.at(-1).y + before.options.at(-1).height) - before.reach.height,before.options[0].y - before.menu.y),before);
  await click(p,'.sb-image-other');
  const editing = await read(p,0,keys);
  check(editing.field && editing.trigger.text === before.trigger.text, editing);
  exactMenu(before,editing);
  fixed(before,editing,['trigger']);
  if (id === 'm18') {
    await p.locator('.sb-image-menu input').fill('--privileged');
    await press(p,'Enter');
  }
  for (const ms of [0,100,450]) {
    const f = await read(p,ms,keys);
    held(start,f);
    exactMenu(before,f);
    fixed(before,f,['trigger']);
    fixed(editing,f,['field']);
    if (id === 'm18') check(f.error?.text.includes('dash') && f.error.y >= f.menu.y &&
      f.error.y+f.error.height <= f.field.y && f.error.y+f.error.height <= f.menu.y+f.menu.height+.5 &&
      !f.tracks.some(t => t.name === 'refused'),f);
  }
  if (id === 'm18') {
    await p.locator('.sb-image-menu input').fill('bad image');
    await press(p,'Enter');
    const f = await read(p,0,keys);
    held(start,f);
    exactMenu(before,f);
    fixed(editing,f,['trigger','field']);
    const {line, fits} = await p.locator('.sb-image-err').evaluate(el => ({
      line: parseFloat(getComputedStyle(el).lineHeight), fits: el.scrollWidth <= el.clientWidth,
    }));
    check(f.error?.text.includes('without spaces') && fits && close(f.error.height,line) &&
      f.error.y >= f.menu.y && f.error.y+f.error.height <= f.field.y,{line,fits,f});
  }
});

// Hold the two actual host replies. The UI's own poll supplies a measured part
// count. No percentage can be inferred from this protocol.
function downloads(signIn) {
  const bridge = window.__TAURI_INTERNALS__, invoke = bridge.invoke;
  window.replies = {};
  bridge.invoke = async function(cmd,args,opts) {
    if (cmd === 'bridge_host') {
      const {id,name} = JSON.parse(args.frame);
      const reply = ok => JSON.stringify({t:'reply',id,ok});
      if (name === 'host.sandbox_signins') return reply({kept:signIn ? [] : [{agent:'claude',runtime:'docker',name:'Claude Code'}]});
      if (name === 'host.sandbox_fetch_progress') return reply({progress:{done:3}});
      if (['host.sandbox_fetch_needed','host.sandbox_fetch','host.sandbox_start'].includes(name)) {
        return new Promise(resolve => { replies[name] = value => resolve(reply(value)); });
      }
    }
    return invoke.call(this,cmd,args,opts);
  };
}
async function transfer(p,quiet,signIn) {
  await p.evaluate(downloads,signIn);
  const start = await sandbox(p);
  const action = p.locator('#session-sheet .sandbox-start');
  assert.equal(await action.getAttribute('aria-label'),signIn ? 'Sign in to Claude Code for sandboxes' : 'Start in new sandbox and send');
  await action.evaluate(el => el.click());
  const root = signIn ? '#session-sheet[data-signin=preparing]' : '[data-opening]';
  const r = root+' .rt-stages > .rt-stage';
  // While it is made, the deck's line stands above its steps.
  const keys = {...(signIn ? {...base,foot:'#session-sheet .draft-answer'} : {}), first:r+':first-child', detail:r+':first-child .rt-stage-detail',
    prepare:r+':first-child .rt-stage-name',one:r+':first-child .rt-num',
    second:r+':nth-child(2)', number:r+':nth-child(2) .rt-num', cells:r+' .rt-transfer'};
  await p.locator(keys.second).waitFor();
  const before = await read(p,0,keys);
  const stable = f => {
    fixed(before,f,['first','second','number','detail','prepare','one']);
    if (signIn) {
      fixed(before,f,Object.keys(base));
      check(f.prompt.text === start.prompt.text && f.prompt.y === start.prompt.y,f);
      check(f.foot.y >= f.agent.y+f.agent.height && f.first.y >= f.foot.y+f.foot.height && f.second.y+f.second.height <= f.sheet.y+f.sheet.height &&
        close(f.first.y+f.first.height,f.second.y),f);
    }
    check(f.one.text === '01' && f.prepare.text === 'Prepare' && f.number.text === '02' && f.second.text.includes('Start sandbox'),f);
    if (quiet) check(f.root === 'still' && !f.tracks.length,f);
  };
  stable(before);
  check(before.detail.text === 'Checking' && before.cells.width === 0,before);
  await p.evaluate(() => replies['host.sandbox_fetch_needed']({needed:true,image:'docker.io/library/buildpack-deps:bookworm-curl'}));
  for (const ms of [0,80,160,200,450]) {
    const f = await read(p,ms,keys);
    stable(f);
    check(f.detail.text === 'Downloading',f);
  }
  await p.clock.runFor(1000);
  for (const ms of [0,80,160]) {
    const f = await read(p,ms,keys);
    stable(f);
    check(f.detail.text === 'Downloading: 3 parts so far' && f.cells.width === 12,f);
    if (quiet || ms === 160) check(f.cells.opacity === 1,f);
    else check(f.tracks.some(t => t.name === 'transfer-cells' && t.duration === 160) &&
      (ms ? f.cells.opacity > 0 && f.cells.opacity < 1 : f.cells.opacity === 0), f);
  }
  await p.evaluate(() => replies['host.sandbox_fetch']({stopped:false}));
  for (const ms of [0,80,160,450]) {
    const f = await read(p,ms,keys);
    stable(f);
    check(f.detail.text === 'Image ready' && close(f.cells.width,f.detail.width),f);
    if (quiet || ms >= 160) check(f.cells.opacity === 1 && !f.tracks.some(t => t.name === 'transfer-cells'), f);
    else check(ms ? f.cells.opacity > 0 && f.cells.opacity < 1 : f.cells.opacity === 0, f);
  }
  assert.equal(await p.locator(keys.second).getAttribute('data-active'),'true');
  if (signIn) {
    await press(p,'Escape');
    held(start,await read(p,0,base));
    assert.equal(await p.locator('#session-sheet').getAttribute('data-signin'),null);
  }
}
test('m10',(p,q) => transfer(p,q,false));
test('idea-6',(p,q) => transfer(p,q,true));

test('m19',async p => {
  await click(p,'#menu-button');
  const keys = {...menu, first:'.command-menu .command-group > button', trigger:'#menu-button'};
  const start = await read(p,0,keys);
  check(start.first.text === 'File' && close(start.trigger.x,start.menu.x) &&
    close(start.trigger.y+start.trigger.height+2,start.menu.y),start);
  for (const label of ['Back','File']) {
    await click(p,keys.first);
    for (const ms of [0,100,450]) {
      const f = await read(p,ms,keys);
      exactMenu(start,f);
      fixed(start,f,['first','trigger']);
      check(f.first.text === label && (label !== 'Back' || f.menu.text.includes('New terminal')),f);
    }
    check(await p.locator(keys.first).first().evaluate(el => el === document.activeElement),label);
  }
});

const settings = (p,at='general') => p.evaluate(at => __ws.open({kind:'settings',at}),at);
async function settled(p,at) {
  await settings(p,at);
  await p.clock.runFor(300);
  const f = await read(p,450,face);
  await p.locator('.sheet[data-sheet-state=open]').waitFor();
  return f;
}
function steady(a,b) {
  fixed(a,b,['sheet','title','scrim']);
  check(b.sheet.transform === 'none' && Math.abs(b.sheet.opacity-b.scrim.opacity) < .001,b);
}
function atRest(f) {
  check(f.sheet.opacity === 1 && f.scrim.opacity === 1 && f.light.opacity === 0 && !f.tracks.length,f);
}
test('m26',async p => {
  await settings(p);
  const start = await read(p,0,face);
  check(start.sheet.width === 1056 && close(start.sheet.x,192) && start.sheet.opacity === 0,start);
  for (const ms of [0,80,150,160,300,450]) {
    const f = await read(p,ms,face);
    steady(start,f);
    if (ms >= 160) atRest(f);
    else check(f.tracks.filter(t => t.duration === 160).length >= 2 && f.sheet.opacity < 1,f);
  }
});
test('m25',async p => {
  await settings(p);
  const start = await read(p,98,face);
  check(start.sheet.opacity > 0 && start.sheet.opacity < 1,start);
  await still(p);
  for (const ms of [98,100,150,450]) {
    const f = await read(p,ms,face);
    steady(start,f);
    check(f.root === 'still',f);
    atRest(f);
  }
  await press(p,'Escape');
  assert.equal(await p.locator('.popup-layer').count(),0);
});
test('m16',async p => {
  const start = await settled(p);
  await p.evaluate(() => __ws.dismiss());
  const a = await read(p,69,face), out = await read(p,70,face);
  steady(start,a);
  check(a.sheet.opacity > 0 && a.sheet.opacity < 1,a);
  await settings(p);
  const b = await read(p,0,face);
  steady(start,b);
  check(Math.abs(b.sheet.opacity-out.sheet.opacity) < .002 && Math.abs(a.sheet.opacity-b.sheet.opacity) < .03,{a,out,b});
  const mid = await read(p,35,face);
  check(mid.sheet.opacity > b.sheet.opacity && mid.sheet.opacity < 1,mid);
  const end = await read(p,450,face);
  steady(start,end);
  atRest(end);
  assert.equal(await p.locator('.sheet').count(),1);
  // Still must also retire an already departing inert face.
  await press(p,'Escape');
  await read(p,69,face);
  await still(p);
  assert.equal(await p.locator('.popup-layer').count(),0);
});
test('idea-10',async (p,quiet) => {
  const key = '.foot-settings button';
  await click(p,key);
  const first = await read(p,0,face);
  for (const ms of [0,80,160]) {
    const f = await read(p,ms,face);
    steady(first,f);
    if (quiet || ms === 160) atRest(f);
    else check((ms ? f.light.opacity > 0 && f.light.opacity < 1 : f.light.opacity === 1) &&
      f.tracks.some(t => t.target === 'settings-light' && t.duration === 160),f);
  }
  if (!quiet) {
    const origin = await p.locator('.settings-light').evaluate(el => el.style.getPropertyValue('--from-key').split(' ').map(parseFloat));
    const button = await p.locator(key).boundingBox();
    check(close(first.light.x+origin[0],button.x+button.width/2) && close(first.light.y+origin[1],button.y+button.height/2),
      {light:first.light,origin,button});
  }
  await click(p,'#set-tab-agents');
  const start = await read(p,0,face);
  check(start.tab.text.startsWith('Agents'),start);
  await press(p,'Escape');
  let mid;
  if (quiet) {
    assert.equal(start.root,'still');
    assert.equal(await p.locator('.sheet,.scrim').count(),0);
  } else {
    const zero = await read(p,0,face);
    steady(start,zero);
    check(zero.sheet.opacity === 1,zero);
    mid = await read(p,80,face);
    steady(start,mid);
    check(Math.abs(mid.sheet.opacity-.5) < .01,mid);
  }
  await click(p,key);
  const reopen = await read(p,0,face);
  steady(start,reopen);
  if (mid) check(Math.abs(mid.sheet.opacity-reopen.sheet.opacity) < .002,{mid,reopen});
  else atRest(reopen);
  const end = await read(p,80,face); // 160 ms from Escape
  steady(start,end);
  atRest(end);
  check(reopen.tab.text === start.tab.text && end.tab.text === start.tab.text,end);
  assert.equal(await p.evaluate(() => document.activeElement.id),'set-tab-agents');
});

// Compare the actual following row (or the SSH group's bottom edge) to both
// the clipped height and the arrow angle, including the first layout.
const folds = {
  m23:['agents','.agent-entry[data-agent=claude] .fold-detail','.agent-entry[data-agent=claude] > .settings-fold','.agent-entry[data-agent=agy]'],
  m24:['general','.disc','.disc + .settings-fold','.set:has(.disc) + .set'],
  m49:['environments','.env-manual-toggle','.env-manual > .settings-fold','.env-pane'],
};
function turn(box) {
  if (box.transform === 'none') return 0;
  const [cos,sin] = box.transform.slice(7,-1).split(',').map(Number);
  return Math.atan2(sin,cos)*2/Math.PI;
}
for (const [id,[section,key,clip,next]] of Object.entries(folds)) test(id,async p => {
  await settled(p,section);
  await p.locator(key).first().waitFor();
  const keys = {...face,key,clip,next,arrow:key+' > svg'};
  const before = await read(p,0,keys);
  const position = f => id === 'm49' ? f.next.y + f.next.height : f.next.y;
  check(before.key && before.next && before.arrow && before.clip,before);
  if (id === 'm24') check(before.next.text.includes('Check for new versions'),before);
  await click(p,key);
  const frames = [];
  for (const ms of [0,16,80,100,160,450]) frames.push(await read(p,ms,keys));
  const end = frames.at(-1), distance = position(end)-position(before);
  check(distance > 10,{before,end});
  const full = Math.max(end.clip.height,before.clip.height);
  for (const f of frames) {
    steady(before,f);
    fixed(before,f,['key']);
    const dy = position(f)-position(before);
    check(close(dy,f.clip.height-before.clip.height) && close(turn(f.arrow)*full,f.clip.height),{before,f,end});
    if (f.ms < 160) {
      for (const name of ['grid-template-rows','transform']) check(f.tracks.some(t => t.name === name && t.duration === 160),f);
      if (f.ms === 0) check(close(dy,0),f);
      else check(dy/distance > 0 && dy/distance < 1,f);
    } else check(close(dy,distance) && !f.tracks.length,f);
  }
  if (id === 'm49') {
    await p.clock.runFor(32);
    assert.equal(await p.evaluate(() => document.activeElement.matches('.env-ssh-input')),true);
  }
  await click(p,key);
  await read(p,16,keys);
  await still(p);
  const stopped = await read(p,16,keys);
  check(stopped.root === 'still' && !stopped.tracks.length && close(position(stopped),position(before)) &&
    close(stopped.clip.height,before.clip.height),{before,stopped});
});

(async () => {
  for (const engine of engines()) {
    const browser = await engine.launch({headless:true,timeout:15000});
    try {
      console.log(engine.name());
      for (const [id,run] of tests) {
        try {
          await fixture(browser,id,id === 'm05',run);
          if (id.startsWith('idea-')) await fixture(browser,id,true,run);
          console.log('PASS '+id);
        } catch (e) {
          console.error('FAIL '+id,e);
          process.exitCode = 1;
        }
      }
    } finally { await browser.close(); }
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
