// Close-up review of “The workspace”, “Ending running work” and the Failed sign.
// Exercise the built controls with the state inventory's disposable bridge.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {visit} = require('./state-pictures.cjs');
const {serve, open, scene} = require('./motion-pages.cjs');
const engine = require('./check-browser.cjs');

const output = process.env.ALIGN52_TERMINAL_PICTURES;
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function sample(browser, url, width, size) {
  const page = await visit(browser,url,'terminal','many',scene => {
    scene.project.name = 'Tea card';
    scene.project.folder = '/Users/example/projects/'+'rehearsal-project/'.repeat(8)+'Tea card';
    scene.records.prefs = scene.records.prefs.filter(p=>p.id !== 'text_size' && p.id !== 'motion_ambient');
    scene.records.prefs.push({id:'text_size',value:size,rev:102},{id:'motion_ambient',value:'full',rev:103});
    scene.records.questions[0].prompt = 'Which rehearsal cue should the timer follow? '.repeat(25);
  });
  const prefix = [engine.name(),width,size].join('-');
  const photograph = async (name, area) => {
    if (!output) return;
    await frame(page);
    const box = await area.boundingBox();
    assert(box,name);
    const x = Math.max(0,Math.floor(box.x)-4), y = Math.max(0,Math.floor(box.y)-4);
    const right = Math.min(width, Math.ceil(box.x+box.width)+4), bottom = Math.min(760,Math.ceil(box.y+box.height)+4);
    await page.screenshot({path:path.join(output,prefix+'-'+name+'.png'),clip:{x,y,width:right-x,height:bottom-y},caret:'hide'});
  };
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  };
  const endingControl = async (item, stage) => {
    const miss = await item.evaluate(el => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
      if (r.width > 0 && r.height > 0 && el.contains(hit)) return null;
      const strip = el.closest('[role=tablist]');
      return {key:el.getAttribute('aria-label'),box:r.toJSON(),hit:hit?.outerHTML.slice(0,200),
        pointerEvents:getComputedStyle(el).pointerEvents,tab:el.closest('.tabw').getBoundingClientRect().toJSON(),
        strip:strip.getBoundingClientRect().toJSON(),scrollLeft:strip.scrollLeft,scrollWidth:strip.scrollWidth};
    });
    assert.equal(miss,null,prefix+' '+stage+' ending control '+JSON.stringify(miss));
  };
  try {
    await page.setViewportSize({width,height:760});
    await frame(page);
    const bar = page.locator('.bar'), pane = page.locator('.pane').first();
    await bar.locator('.project-label').hover();
    await photograph('title',bar);
    assert(await bar.locator('.crumb>b').evaluate(b=>b.scrollWidth <= b.clientWidth+1),prefix+' project title');
    assert.equal(await bar.locator('.place-key,.path').count(),0);
    await page.mouse.move(0,400);

    const toggle = page.locator('.side-top [aria-label$="sidebar"]:visible,.lead [aria-label$="sidebar"]:visible');
    const wasOpen = await toggle.getAttribute('aria-label') === 'Hide sidebar';
    await toggle.evaluate(el=>el.focus({focusVisible:true}));
    // At the end of the slide the title bar replaces the sidebar's button. Read
    // focus in the page so both the element and its keyboard ring are from the same frame.
    const toggleHasFocus = () => page.evaluate(() => {
      const el = document.activeElement;
      return el?.matches(':is(.side-top,.lead) button[aria-label$="sidebar"]:focus-visible') && el.getClientRects().length > 0;
    });
    for (const open of [!wasOpen, wasOpen]) {
      await page.keyboard.press('Enter');
      await frame(page);
      assert(await toggleHasFocus(), prefix+' sidebar toggle keeps keyboard focus');
      await page.waitForFunction(open => !__ws.ui.slide && (__ws.ui.narrow ? __ws.ui.peek : __ws.ui.sidebar) === open, open);
      assert(await toggleHasFocus(), prefix+' sidebar toggle keeps keyboard focus at rest');
    }
    if (width === 1180) {
      // Sample both directions and a reversal, including the last frame at rest.
      for (const reverse of [false,true]) {
        const widths = await page.evaluate(async reverse => {
          const frames = [];
          __ws.command('sidebar');
          let reversed = false;
          for (let i=0;i<160;i++) {
            await new Promise(requestAnimationFrame);
            const edge = document.querySelector('.side')?.getBoundingClientRect().right ?? 0;
            const deck = document.querySelector('.deck').getBoundingClientRect();
            const keys = [...document.querySelectorAll('.side-top [aria-label$="sidebar"],.lead [aria-label$="sidebar"]')].filter(e=>e.getClientRects().length);
            frames.push([edge,deck.x,keys.length]);
            if (reverse && !reversed && __ws.ui.slide && i === 1) { __ws.command('sidebar'); reversed=true; }
            if (!__ws.ui.slide) break;
          }
          return frames;
        },reverse);
        assert(widths.every(([side,deck,keys])=>Math.abs(side-deck)<2 && keys===1),prefix+' sidebar edges and toggle '+JSON.stringify(widths));
      }
      if (!await page.evaluate(()=>__ws.ui.sidebar)) {
        await page.evaluate(()=>__ws.command('sidebar'));
        await page.waitForFunction(()=>!__ws.ui.slide);
      }
    }

    const focus = bar.getByRole('button',{name:'Focus pane',exact:true});
    const panesBefore = await page.locator('.pane:visible').count();
    await focus.click();
    await photograph('focused',bar);
    assert(await bar.getByRole('button',{name:'Show all panes'}).evaluate(visible));
    assert(await bar.locator('.newt').evaluate(visible),prefix+' New task while focused');
    assert.equal(await page.locator('.pane:visible').count(),1);
    await bar.getByRole('button',{name:'Show all panes'}).click();
    assert.equal(await page.locator('.pane:visible').count(),panesBefore);

    await page.evaluate(()=>{
      __fake.records.runs = Object.fromEntries([...__ws.records.terminals.keys()].map(id=>[id,{state:'running',what:['tail -f rehearsal-cue-sheet.log'],session:null}]));
    });
    const tab = pane.locator('.tabw.on');
    const surfaceBefore = await pane.locator('.surface').boundingBox();
    await tab.hover();
    await tab.locator('.x').click();
    const row = tab.locator('.ending-tab');
    await row.waitFor();
    await photograph('countdown',row);
    assert.deepEqual(await pane.locator('.surface').boundingBox(),surfaceBefore,prefix+' ending keeps terminal geometry');
    const controls = await row.locator('button,[role=timer]').all();
    assert.equal(controls.length,3,prefix+' both buttons and timer');
    for (const item of controls) await endingControl(item,'countdown');
    assert(await row.locator('.ending-what').evaluate(e=>e.clientWidth>0),prefix+' ending name');
    await row.locator('.undo-tab').hover();
    await photograph('description',pane.locator('.tabs').locator('..'));
    if (width === 360 && size === 'large') {
      const divider = page.getByRole('separator',{name:'Pane width balance'}).first();
      await divider.press('Home');
      assert.equal(await page.locator('.window-endings .ending-row').count(),0);
      assert.equal(await row.count(),1, 'The narrow strip scrolls, keeping the deadline with its owner');
      for (const key of await row.locator('button,[role=timer]').all()) {
        await key.scrollIntoViewIfNeeded();
        await endingControl(key,'minimum split');
      }
      await photograph('minimum-split',pane.locator('.tabs'));
      await divider.dblclick();
      // A balanced split of a 360 px window is still under 180 px after the seam.
      await divider.press('ArrowRight');
      await pane.locator('.ending-row').waitFor();
      assert.equal(await page.locator('.ending-row').count(),1);
    }
    await page.evaluate(()=>{__fake.records.faults={'thought.stop':'The running process refused to stop.','terminal.stop':'The running process refused to stop.','terminal.close':'The running process refused to stop.'};});
    await row.getByRole('button',{name:'Close now'}).click();
    await row.getByRole('button',{name:'Close again'}).waitFor();
    await photograph('retry',row);
    await endingControl(row.getByRole('button',{name:'Close again'}),'retry');
    await endingControl(row.getByRole('button',{name:'Dismiss'}),'refusal');
    await row.getByRole('button',{name:'Dismiss'}).click();

    assert.equal(await page.locator('.strip.attn,[data-question],.question-toggle,.reply').count(),0,prefix+' no question strip');
    const ring = page.locator('.pane-attn').first();
    await ring.waitFor();
    assert.equal(await ring.locator('.pane-attn-c').count(),4,prefix+' attention corners');
    await photograph('question',ring.locator('..'));

    const add = pane.locator('.tab-add');
    await page.keyboard.press('Alt+Tab');
    await add.evaluate(e=>e.focus({focusVisible:true}));
    await photograph('tab-add',pane.locator('.tabs'));
    assert(await add.evaluate(el=>parseFloat(getComputedStyle(el).outlineOffset)<=-1));
    await page.evaluate(()=>__ws.open({kind:'find',id:document.querySelector('.pane .tabw.on .tab').dataset.id}));
    const find = page.locator('.terminal-find');
    await find.locator('input').fill('timer');
    await photograph('find',find);
    assert((await find.locator('input').boundingBox()).height>=24);
    assert(await find.locator('button').last().evaluate(visible));
    assert.equal(await pane.locator('.surface').evaluate(el=>getComputedStyle(el).isolation),'isolate');
    await find.locator('input').press('Escape');

    await page.evaluate(()=>{
      const project=__ws.ui.view, session=[...__ws.records.sessions.values()].find(s=>__ws.records.terminals.get(s.terminal_id)?.project_id===project);
      const thought=[...__ws.records.thoughts.values()].find(t=>t.session_id===session.id);
      const failed={...thought,status:'failed',reason:'turn_failed',workdir:null,read:false,rev:900};
      __fake.push({t:'change',rev:900,sets:[{c:'thoughts',put:[failed]},{c:'sessions',put:[{...session,activity:['Started on the prompt'],rev:900}]}]});
      __fake.emit({do:'focus',at:'result:'+thought.id});
    });
    const result=page.locator('.result-pane');
    await result.waitFor();
    await photograph('failed-result',result);
    assert.match(await result.innerText(),/The agent reported a failure/);
    if (width === 720 && size === 'default') {
      await page.evaluate(()=>{__ws.menu.dry=true;});
      await page.locator('.tab[data-id^="result:"]').last().click({button:'right'});
      assert(await page.evaluate(()=>__ws.menu.items.some(i=>i.text==='Move tab to…') && __ws.menu.items.some(i=>i.text==='Close result tab' && i.key==='⌘W')));
    }
    await result.getByRole('button',{name:'Open terminal'}).click();
    assert(await page.locator('.pane.focus .surface').isVisible());
  } finally { await page.context().close(); }
}

// “Find”, direction C “Line list”. ⌘F opens the field with the keys; every line of the scrollback that holds the text
// is listed once (a wrapped line too); ↑ ↓, Enter and ⇧Enter move the current match, its ring and the list's lit row;
// a line clicked is jumped to; Aa stands only for a capital letter and turns case off and on; No matches says so in
// the failure colour; Escape gives the terminal its keys back; and nothing in the field's head touches another thing.
const findScreen = [
  '12:04:29.104 WARN core::retry attempt=1 delay=200ms refused',
  '12:04:30.305 WARN core::retry attempt=2 delay=400ms refused',
  ...Array.from({length:40},(_,i)=>'cue '+i+' of the rehearsal'),
  '› fix the flaky jitter test in core, it fails about one run in ten',
  '⏺ Read(core/src/retry.rs)',
  '  ⎿  Read 86 lines (ctrl+o to expand)',
  '⏺ The backoff doubles per attempt with no ceiling, so a long outage turns one retry into minutes of waiting, and the line goes on past the right edge of any pane so that it wraps onto rows below with retry at its end',
  '⏺ Bash(cargo test -p core retry)',
  '  ⎿  running 6 tests',
  '     test retry::backoff_doubles ... ok',
  '     test retry::keeps_jitter_in_range ... FAILED',
  '     test retry::resets_after_success ... ok',
  'retry once, retry twice, Retry thrice',
  '⏺ The jitter outgrows the delay once attempt reaches 6. I will cap it.',
  '⏺ Update(core/src/retry.rs)',
];
async function findLines(browser, url, width) {
  const page = await visit(browser,url,'terminal','one',({records})=>{ records.screens[records.terminals[0].id] = findScreen.join('\n'); });
  const name = engine.name()+'-'+width+'-find';
  try {
    await page.setViewportSize({width,height:760});
    await page.waitForFunction(()=>__ws.text?.(__ws.current().id)?.includes('Update(core/src/retry.rs)'));
    const pane = page.locator('.pane').first(), find = page.locator('.terminal-find'), field = find.locator('input');
    const photograph = async (shot) => {
      if (!output) return;
      await settle();
      const p = await pane.boundingBox(), box = await find.boundingBox();
      const x = Math.max(p.x, box.x - 200), y = p.y, right = p.x + p.width, bottom = Math.min(p.y + p.height, box.y + box.height + 140);
      await page.screenshot({path:path.join(output,name+'-'+shot+'.png'),clip:{x,y,width:right-x,height:bottom-y},caret:'hide'});
    };
    // Let the paired match light finish so boxes are read at rest.
    const settle = () => page.evaluate(()=>Promise.all(document.querySelector('.terminal-find')?.getAnimations({subtree:true}).map(a=>a.finished.catch(()=>{})) ?? []));
    // xterm.js draws its decorations in its next frame: read the state after two.
    const state = async () => (await frame(page), page.evaluate(()=>{
      const rows=[...document.querySelectorAll('.find-row')], field=document.querySelector('.terminal-find');
      const term=__ws.engines.get(__ws.current().id).term, b=term.buffer.active;
      return {status:field.querySelector('[role=status]').textContent, rows:rows.map(r=>r.textContent), on:rows.findIndex(r=>r.getAttribute('aria-selected')==='true'),
        focused:document.activeElement===field.querySelector('input'), top:b.viewportY, rowsShown:term.rows,
        rings:document.querySelectorAll('.xterm-decoration.find-ring').length, lit:[...document.querySelectorAll('.xterm-decoration.find-ring.lit')].filter(d=>d.getClientRects().length).map(d=>{const r=d.getBoundingClientRect(); return {x:r.x,y:r.y,w:r.width,h:r.height};}),
        ticks:document.querySelectorAll('.find-edge i:not(.on)').length, tick:document.querySelectorAll('.find-edge i.on').length,
        keys:field.querySelectorAll('.find-key').length, aa:field.querySelector('.find-case')?.getAttribute('aria-pressed') ?? null};
    }));
    // What the field should list: each line that holds the text once, and for each match the line it is in.
    const expect = (text, exact) => {
      const re = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'), exact ? 'g' : 'gi');
      const lines = findScreen.filter(l=>l.match(re));
      return {lines, matchLine:lines.flatMap((l,i)=>l.match(re).map(()=>i))};
    };
    const at = s => { const m = /^(\d+) of (\d+)$/.exec(s.status); assert(m, name+' count reads “k of n”: '+s.status); return [Number(m[1])-1, Number(m[2])]; };
    const intersects = (a,b) => a.x < b.x+b.width && b.x < a.x+a.width && a.y < b.y+b.height && b.y < a.y+a.height;
    // The head's parts side by side: the field, Aa, the count, the keys and Close, with room between each two.
    const apart = async (shot) => {
      await settle();
      const boxes = await find.locator('.find-head').evaluate(head=>[head.querySelector('input'),...head.querySelectorAll('.find-case,[role=status],button')]
        .filter((el,i,all)=>all.indexOf(el)===i && el.getClientRects().length).map(el=>{const r=el.getBoundingClientRect(); return {what:el.className||el.getAttribute('role')||el.tagName,x:r.x,y:r.y,width:r.width,height:r.height,over:el.scrollWidth>el.clientWidth+1}}));
      const head = await find.locator('.find-head').boundingBox();
      boxes.sort((a,b)=>a.x-b.x);
      for (const b of boxes) {
        assert(!b.over, name+' '+shot+': '+b.what+' shows all of its text');
        assert(b.x >= head.x-.5 && b.x+b.width <= head.x+head.width+.5, name+' '+shot+': '+b.what+' stays inside the head');
      }
      for (let i = 1; i < boxes.length; i++) assert(boxes[i-1].x+boxes[i-1].width < boxes[i].x, name+' '+shot+': '+boxes[i-1].what+' and '+boxes[i].what+' touch');
      const rows = await find.locator('.find-row').evaluateAll(rs=>rs.map(r=>({h:r.getBoundingClientRect().height,over:r.scrollHeight>r.clientHeight+1})));
      for (const r of rows) assert(r.h <= 25 && !r.over, name+' '+shot+': a listed line stays on one row');
    };

    await page.locator('.xterm-helper-textarea').first().focus();
    await page.keyboard.press('ControlOrMeta+KeyF');
    await field.waitFor();
    assert(await field.evaluate(el=>document.activeElement===el), name+': ⌘F opens the field with the keys');
    assert.equal(await field.getAttribute('placeholder'),'Text');
    assert.equal(await find.locator('.find-list,.find-key,.find-case').count(),0, name+': an empty field has no list and no keys');
    assert.equal(await field.evaluate(el=>getComputedStyle(el).outlineStyle),'none', name+': the field draws no focus ring');
    await photograph('opened');

    // A terminal activation requests focus on the next frame. Find can open
    // in the same turn and must still own the next key after that frame.
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      const id = __ws.current().id;
      __ws.focusSession(id);
      __ws.open({kind:'find', id});
    });
    await frame(page);
    assert(await field.evaluate(el => document.activeElement === el), name + ': a pending tab activation keeps Find focused');

    await page.keyboard.type('retry');
    const all = expect('retry',false);
    await page.waitForFunction(n=>document.querySelectorAll('.find-row').length===n,all.lines.length);
    let s = await state();
    let [i, n] = at(s);
    assert.equal(n, all.matchLine.length, name+': the count is every match');
    assert.equal(s.rows.length, new Set(s.rows).size, name+': each line is listed once');
    s.rows.forEach((row,k)=>assert(all.lines[k].includes(row.replace(/^…/,'')), name+': listed line '+k+' is the line “'+all.lines[k]+'”, not “'+row+'”'));
    assert(s.rows.some(r=>r.includes('retry into minutes')) && s.rows.filter(r=>/retry once/.test(r)).length===1, name+': a wrapped line and a line with three matches are each one row');
    assert.equal(s.on, all.matchLine[i], name+': the lit row is the current match’s line');
    assert(s.rings >= 1 && s.lit.length >= 1 && s.ticks >= 1 && s.tick === 1 && s.keys === 2 && s.aa === null, name+': matches are ringed and ticked, the keys arrive, Aa does not: '+JSON.stringify(s));
    assert(s.focused, name+': the field keeps the keys');
    assert.deepEqual(await find.locator('.find-row b').evaluateAll(bs=>[...new Set(bs.map(b=>b.textContent.toLowerCase()))]),['retry'], name+': the match is what is bright in a line');
    await apart('matches');
    const list = await find.locator('.find-list').evaluate(el=>({scrolls:el.scrollHeight>el.clientHeight, h:el.closest('.terminal-find').getBoundingClientRect().height, pane:el.closest('.pane').querySelector('.surface').getBoundingClientRect().height}));
    assert(list.scrolls && list.h <= Math.max(list.pane/3+41,127), name+': the list scrolls inside about a third of the pane: '+JSON.stringify(list));
    await photograph('matches');

    // ↓ and Enter go to the match below, ↑ and ⇧Enter to the one above, round the ends; the lit row follows into view.
    for (const [key, by] of [['ArrowDown',1],['Enter',1],['Shift+Enter',-1],['ArrowUp',-1],['ArrowUp',-1]]) {
      await field.press(key);
      s = await state();
      const [j] = at(s);
      assert.equal(j, (i+by+n)%n, name+': '+key+' moves the current match');
      assert.equal(s.on, all.matchLine[j], name+': '+key+' moves the lit row');
      i = j;
    }
    await settle();
    const lit = await find.evaluate(el=>{
      const list=el.querySelector('.find-list'), lit=list.querySelector('.find-lit').getBoundingClientRect(), on=list.querySelector('[aria-selected=true]').getBoundingClientRect(), l=list.getBoundingClientRect();
      return {at:Math.abs(lit.y-on.y), inside:on.y>=l.y-.5 && on.bottom<=l.bottom+.5};
    });
    assert(lit.at < .5 && lit.inside, name+': the lit row rests on the current line, in view: '+JSON.stringify(lit));
    await find.locator('.find-key').first().hover();
    const hint = find.locator('.find-key').first().locator('.find-hint');
    await hint.waitFor({state:'visible'});
    assert.match(await hint.innerText(), /^Match above/);
    assert.equal(await hint.locator('kbd').count(),1);
    await photograph('moved');
    await find.locator('.find-key').nth(1).hover();
    assert.match(await find.locator('.find-key').nth(1).locator('.find-hint').innerText(), /^Match below/);
    await find.locator('.find-key').nth(1).click();
    s = await state();
    assert.equal(at(s)[0], (i+1)%n, name+': the key below moves to the match below');
    assert(s.focused, name+': a key leaves the keys in the field');
    i = at(s)[0];

    // A line clicked: its first match is current, and the terminal shows it, clear of the field.
    await field.press('ArrowDown');
    const row = find.locator('.find-row').first();
    await row.scrollIntoViewIfNeeded();
    await row.click();
    await page.waitForFunction(()=>[...document.querySelectorAll('.xterm-decoration.find-ring.lit')].some(d=>d.getClientRects().length));
    s = await state();
    assert.equal(at(s)[0], 0, name+': a line clicked is its first match');
    assert.equal(s.on, 0);
    assert(s.focused, name+': a line clicked leaves the keys in the field');
    assert(s.top <= 0 && s.lit.length >= 1, name+': the terminal scrolls to the line: '+JSON.stringify(s));
    const box = await find.boundingBox();
    for (const r of s.lit) assert(!intersects(r, box), name+': the current match is not under the field');

    // Aa only for a capital letter: on at once, and off again for any case.
    await field.fill('Retry');
    s = await state();
    assert.equal(s.aa, 'true', name+': Aa stands lit for a capital letter');
    assert.equal(at(s)[1], expect('Retry',true).matchLine.length, name+': a capital letter matches its case');
    await apart('case');
    await photograph('case');
    await find.locator('.find-case').hover();
    assert.equal(await find.locator('.find-case .find-hint').innerText(), 'Any case');
    await find.locator('.find-case').click();
    s = await state();
    assert.equal(s.aa, 'false');
    assert.equal(at(s)[1], all.matchLine.length, name+': Aa off matches any case');
    assert(s.focused);
    await field.fill('retr');
    assert.equal((await state()).aa, null, name+': no Aa without a capital letter');

    // Nothing found: said in the failure colour, with no list, keys, rings or ticks.
    await field.fill('jitter_max');
    s = await state();
    assert.equal(s.status, 'No matches');
    assert(!s.rows.length && !s.keys && !s.rings && !s.ticks && !s.tick, name+': nothing found leaves nothing behind: '+JSON.stringify(s));
    assert.equal(await find.locator('[role=status]').evaluate(el=>getComputedStyle(el).color), await page.evaluate(()=>{const p=document.createElement('p'); p.style.color='var(--fail)'; document.body.append(p); const c=getComputedStyle(p).color; p.remove(); return c;}));
    await apart('none');
    await photograph('none');

    await field.fill('retry');
    await field.press('Escape');
    await page.waitForFunction(()=>!document.querySelector('.terminal-find'));
    assert(await page.evaluate(()=>!!document.activeElement?.closest('.xterm')), name+': Escape gives the terminal its keys back');
    assert.equal(await page.locator('.xterm-decoration.find-ring,.find-edge').count(),0, name+': closing takes the rings and ticks away');
    assert.deepEqual(page.errors ?? [], []);
    console.log(name, 'ok');
  } finally { await page.context().close(); }
}

/** Attention ring end-state assertions: present on every pane of the asking session, gone when the session moves on,
 *  terminal box unchanged to the pixel, zero overlap with character cells, still, distinct from focus, all four themes. */
async function attentionRing(browser, url) {
  const records = scene('busy');
  const project = records.ids.projects.cuegrid;
  const asking = records.ids.export;
  const working = records.ids.timer;
  const shell = records.ids.zsh;
  const otherTab = records.ids.pdf.terminal;
  // Start with no open question on `export` so we can measure the terminal box before, during, and after asking.
  records.questions = records.questions.filter((q) => q.session_id !== asking.session);
  const thought = records.thoughts.find((t) => t.id === asking.thought);
  thought.status = 'working';
  const shown = new Set([asking.terminal, otherTab, working.terminal, shell.terminal]);
  const bg = records.terminals.filter((t) => t.project_id === project && !shown.has(t.id)).map((t) => t.id);
  const layout = records.layouts.find((l) => l.id === project);
  layout.tree = {
    tree: {
      id: 's1', axis: 'x', ratio: 52,
      first: { id: 'pa', tabs: [asking.terminal, otherTab], active: asking.terminal },
      second: {
        id: 's2', axis: 'y', ratio: 50,
        first: { id: 'pb', tabs: [working.terminal], active: working.terminal },
        second: { id: 'pc', tabs: [shell.terminal], active: shell.terminal },
      },
    },
    selected: 'pb', focus: false, background: bg, sizes: {},
  };
  const page = await open(browser, { label: 'workspace', records, url, viewport: { width: 1440, height: 860 }, dpr: 1 });
  const name = engine.name() + '-attention-ring';
  try {
    await page.waitForFunction(() => window.__ws?.ui.ready);
    await page.evaluate((p) => __ws.show(p), project);
    await page.waitForFunction((tid) => !!document.querySelector(`.pane[data-pane="pa"] .surface .xterm-screen`) && __ws.engines.get(tid)?.attached, asking.terminal);
    await frame(page);

    const boxes = () => page.evaluate(() => {
      const p = document.querySelector('.pane[data-pane="pa"]');
      const s = p.querySelector('.surface').getBoundingClientRect();
      const v = p.querySelector('.term-view').getBoundingClientRect();
      const x = p.querySelector('.xterm-screen').getBoundingClientRect();
      return {
        surface: { x: s.x, y: s.y, w: s.width, h: s.height },
        view: { x: v.x, y: v.y, w: v.width, h: v.height },
        xterm: { x: x.x, y: x.y, w: x.width, h: x.height },
      };
    });
    const before = await boxes();
    assert.equal(await page.locator('.pane-attn').count(), 0, name + ': no ring before asking');
    assert.equal(await page.locator('.strip.attn,[data-question],.reply').count(), 0, name + ': no question strip');

    // Open a permission request on `asking` while `pb` holds keyboard focus.
    const qid = '01950000-0000-7000-8000-00000000aaaa';
    await page.evaluate(({ qid, asking }) => {
      __fake.push({ t: 'change', rev: 201, sets: [{
        c: 'questions',
        put: [{ id: qid, rev: 201, thought_id: asking.thought, session_id: asking.session, turn: 1, source: 'permission', prompt: 'Codex asks to run npm test', state: 'open' }],
      }] });
    }, { qid, asking });
    await page.waitForFunction(() => document.querySelectorAll('.pane[data-pane="pa"] .pane-attn').length === 1);
    await frame(page);

    // Terminal box is unchanged by even 1 px; no question strip exists.
    assert.deepEqual(await boxes(), before, name + ': asking does not move or resize the terminal');
    assert.equal(await page.locator('.strip.attn,[data-question],.reply').count(), 0, name + ': still no question strip');
    assert.equal(await page.locator('.pane[data-pane="pb"] .pane-attn').count(), 0, name + ': working pane has no ring');
    assert.equal(await page.locator('.pane[data-pane="pc"] .pane-attn').count(), 0, name + ': shell pane has no ring');

    // Ring geometry, stillness, colour, focus distinguishability, and zero character-cell overlap.
    const check = await page.evaluate((tid) => {
      const pa = document.querySelector('.pane[data-pane="pa"]');
      const pb = document.querySelector('.pane[data-pane="pb"]');
      const ring = pa.querySelector('.pane-attn');
      const surf = pa.querySelector('.surface');
      const view = pa.querySelector('.term-view');
      const rBox = ring.getBoundingClientRect(), sBox = surf.getBoundingClientRect(), vBox = view.getBoundingClientRect();
      const corners = [...ring.querySelectorAll('.pane-attn-c')];
      const probe = document.createElement('span');
      probe.style.color = 'var(--asks)';
      document.body.append(probe);
      const asksColor = getComputedStyle(probe).color;
      probe.remove();
      const rs = getComputedStyle(ring);
      // Verify no painted pixel of the 48x34 corner path overlaps `.term-view` (the character-cell viewport inside padding).
      const d = corners[0]?.querySelector('path')?.getAttribute('d') ?? '';
      const rects = [...d.matchAll(/M(\d+) (\d+)h2v2h-2Z/g)].map((m) => [Number(m[1]), Number(m[2])]);
      let overlap = false;
      for (const [x, y] of rects) {
        const pts = [
          [rBox.left + x, rBox.top + y],
          [rBox.right - x - 2, rBox.top + y],
          [rBox.right - x - 2, rBox.bottom - y - 2],
          [rBox.left + x, rBox.bottom - y - 2],
        ];
        for (const [px, py] of pts) {
          if (px + 2 > vBox.left + 0.5 && px < vBox.right - 0.5 && py + 2 > vBox.top + 0.5 && py < vBox.bottom - 0.5) overlap = true;
        }
      }
      const tabState = pa.querySelector(`.tab[data-id="${tid}"] .tab-state`);
      const sideWords = document.querySelector(`.srow[data-id="${tid}"] .told-words`);
      return {
        sameBox: rBox.x === sBox.x && rBox.y === sBox.y && rBox.width === sBox.width && rBox.height === sBox.height,
        corners: corners.length,
        still: rs.animationName === 'none' && ring.getAnimations({ subtree: true }).length === 0,
        ringColor: rs.color,
        asksColor,
        ringOpacity: Number(rs.opacity),
        unfocusedSurfOpacity: Number(getComputedStyle(surf).opacity),
        pbFocused: pb.classList.contains('focus') && !pa.classList.contains('focus'),
        overlap,
        tabText: tabState?.textContent,
        tabColor: tabState ? getComputedStyle(tabState).color : null,
        sideText: sideWords?.textContent,
        sideColor: sideWords ? getComputedStyle(sideWords).color : null,
      };
    }, asking.terminal);
    assert(check.sameBox, name + ': ring box matches surface box');
    assert.equal(check.corners, 4, name + ': four dither corners');
    assert(check.still, name + ': ring is completely still');
    assert.equal(check.ringColor, check.asksColor, name + ': ring uses --asks');
    assert.equal(check.ringOpacity, 1, name + ': unfocused asking ring stays full brightness');
    assert(check.unfocusedSurfOpacity < 1, name + ': unfocused surface is dimmed while focused pane is not');
    assert(check.pbFocused, name + ': keyboard focus is visibly on the other pane');
    assert(!check.overlap, name + ': corner pixels never cover a terminal character cell');
    assert.equal(check.tabText, 'Asks', name + ': tab reads Asks');
    assert.equal(check.tabColor, check.asksColor, name + ': tab Asks uses --asks');
    assert.equal(check.sideText, 'Asks permission', name + ': sidebar reads Asks permission');
    assert.equal(check.sideColor, check.asksColor, name + ': sidebar row uses --asks');

    // Focus the asking pane itself: both keyboard focus AND attention ring show distinguishably.
    await page.locator(`.pane[data-pane="pa"] .tab[data-id="${asking.terminal}"]`).click();
    await page.waitForFunction(() => document.querySelector('.pane[data-pane="pa"]')?.classList.contains('focus'));
    assert.equal(await page.evaluate(() => Number(getComputedStyle(document.querySelector('.pane[data-pane="pa"] .surface')).opacity)), 1, name + ': focused asking pane has full-opacity surface');
    assert.equal(await page.locator('.pane[data-pane="pa"] .pane-attn').count(), 1, name + ': focused asking pane keeps its ring');

    // Every theme renders the ring in that theme's --asks token.
    for (const theme of ['graphite', 'black', 'slate', 'umber']) {
      await page.evaluate((value) => {
        __fake.push({ t: 'change', rev: 210 + ['graphite', 'black', 'slate', 'umber'].indexOf(value), sets: [{ c: 'prefs', put: [{ id: 'theme', rev: 220, value }] }] });
      }, theme);
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t, theme);
      await frame(page);
      const ok = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.color = 'var(--asks)';
        document.body.append(probe);
        const asks = getComputedStyle(probe).color;
        probe.remove();
        return [...document.querySelectorAll('.pane-attn')].every((el) => getComputedStyle(el).color === asks);
      });
      assert(ok, name + ': ring uses --asks in theme ' + theme);
    }

    // Source 'agent' reads "Asks a question" in the sidebar.
    await page.evaluate(({ qid, asking }) => {
      __fake.push({ t: 'change', rev: 230, sets: [{
        c: 'questions',
        put: [{ id: qid, rev: 230, thought_id: asking.thought, session_id: asking.session, turn: 1, source: 'agent', prompt: 'Which unit?', state: 'open' }],
      }] });
    }, { qid, asking });
    await page.waitForFunction((tid) => document.querySelector(`.srow[data-id="${tid}"] .told-words`)?.textContent === 'Asks a question', asking.terminal);

    // Behind another tab: the visible pane loses its ring, while the inactive tab keeps "Asks".
    // The second tab carries its result's "Review changes" key on its right, so click its title area to switch tabs.
    await page.locator(`.pane[data-pane="pa"] .tab[data-id="${otherTab}"]`).click({ position: { x: 48, y: 15 } });
    assert.equal(await page.locator('.strip').count(), 0, name + ': result lives on the tab key, not a strip');
    await page.waitForFunction(() => document.querySelectorAll('.pane[data-pane="pa"] .pane-attn').length === 0);
    assert.equal(await page.locator(`.pane[data-pane="pa"] .tab[data-id="${asking.terminal}"] .tab-state`).innerText(), 'Asks');
    await page.locator(`.pane[data-pane="pa"] .tab[data-id="${asking.terminal}"]`).click();
    await page.waitForFunction(() => document.querySelectorAll('.pane[data-pane="pa"] .pane-attn').length === 1);

    // Session moves on: ring and tab state disappear, terminal box stays bit-for-bit identical.
    await page.evaluate(({ qid, asking }) => {
      __fake.push({ t: 'change', rev: 240, sets: [{
        c: 'questions',
        put: [{ id: qid, rev: 240, thought_id: asking.thought, session_id: asking.session, turn: 1, source: 'agent', prompt: 'Which unit?', state: 'answered', answered: Date.now() }],
      }] });
    }, { qid, asking });
    await page.waitForFunction(() => document.querySelectorAll('.pane-attn').length === 0 && document.querySelectorAll('.tab-state').length === 0);
    await frame(page);
    assert.deepEqual(await boxes(), before, name + ': ending attention does not move or resize the terminal');

    // "Prompt waiting" state drives the ring and clears when activity moves on;
    // every pane showing that session's terminal carries the ring.
    await page.evaluate(({ asking }) => {
      const s = __ws.records.sessions.get(asking.session);
      __fake.push({ t: 'change', rev: 250, sets: [{ c: 'sessions', put: [{ ...s, rev: 250, activity: ['Prompt waiting'] }] }] });
    }, { asking });
    await page.waitForFunction(() => document.querySelectorAll('.pane[data-pane="pa"] .pane-attn').length === 1);
    assert.equal(await page.locator(`.srow[data-id="${asking.terminal}"] .told-words`).innerText(), 'Prompt waiting');
    await page.evaluate(({ project, tid, prev }) => {
      const cur = __ws.layout(project);
      const clone = JSON.parse(JSON.stringify(cur));
      clone.tree.second.first.tabs = [tid];
      clone.tree.second.first.active = tid;
      if (!clone.background.includes(prev)) clone.background.push(prev);
      __ws.setLayout(project, () => clone, false);
    }, { project, tid: asking.terminal, prev: working.terminal });
    await page.waitForFunction(() => document.querySelectorAll('.pane-attn').length === 2);
    await page.evaluate(({ asking }) => {
      const s = __ws.records.sessions.get(asking.session);
      __fake.push({ t: 'change', rev: 251, sets: [{ c: 'sessions', put: [{ ...s, rev: 251, activity: ['Running tests'] }] }] });
    }, { asking });
    await page.waitForFunction(() => document.querySelectorAll('.pane-attn').length === 0);

    assert.deepEqual(page.errors ?? [], []);
    console.log(name, 'ok');
  } finally { await page.context().close(); }
}

async function main() {
  if (output) fs.mkdirSync(output,{recursive:true});
  const server=await serve(path.resolve(__dirname,'../ui/dist'));
  const browser=await engine.launch();
  try {
    await attentionRing(browser, server.url);
    for (const width of [360,720,1180]) for (const size of ['small','default','large']) {
      await sample(browser,server.url,width,size);
      console.log(engine.name(),width,size);
    }
    for (const width of [1180,360]) await findLines(browser,server.url,width);
    // “Result”. A narrow file list and its diff share an edge. An empty list
    // has no index border between the task heading and the remaining actions.
    for (const empty of [false,true]) {
      const page = await visit(browser,server.url,'result','many',({records,result})=>{
        if (empty) records.diffs[result.id] = {files:[],text:''};
      });
      try {
        await page.setViewportSize({width:360,height:760});
        const result = page.locator('.result-pane');
        await result.locator('.code').waitFor({state:'attached'});
        if (empty) assert.equal(await result.locator('.files').count(),0);
        else {
          const code = result.locator('.code h4').first();
          await code.waitFor();
          assert(Math.abs((await code.boundingBox()).x-(await result.locator('.file').first().boundingBox()).x)<2);
          assert(await result.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'Diff stays inside the Result pane');
        }
      } finally {await page.context().close();}
    }
    // A tab whose terminal has ended offers only the tab's own entries; a running session's tab keeps the terminal's.
    {
      const records = scene('busy');
      const ended = records.sessions.find(s=>s.state==='ended' && records.terminals.find(t=>t.id===s.terminal_id)?.state==='exited');
      const running = records.sessions.find(s=>s.state==='working' && s.project_id===ended.project_id);
      ended.resume = 'resume-of-the-ended-session';
      const page = await open(browser,{label:'workspace',records,url:server.url,viewport:{width:1280,height:760}});
      try {
        await page.waitForFunction(()=>window.__ws?.ui.ready);
        await page.evaluate(p=>{__ws.show(p); __ws.menu.dry=true;},ended.project_id);
        const menu = async s => {
          await page.evaluate(id=>__ws.focusSession(id),s.id);
          const tab = page.locator('.tab[data-id="'+s.terminal_id+'"]').first();
          await tab.waitFor();
          await tab.dispatchEvent('contextmenu');
          return page.evaluate(()=>__ws.menu.items.flatMap(i=>i.text ? [i.text] : []));
        };
        const gone = await menu(ended);
        assert.deepEqual(gone.filter(t=>!t.startsWith('Move ')),['Resume session','Session details','Close tab'],gone.join(', '));
        assert(gone.some(t=>/^Move .* to new window$/.test(t)),gone.join(', '));
        const live = await menu(running);
        for (const t of ['Find in terminal','Copy','Paste','Increase terminal text size','Release mouse capture','Stop session']) assert(live.includes(t),t+': '+live.join(', '));
      } finally {await page.context().close();}
    }
    const scrollback = await visit(browser,server.url,'terminal','one',({records})=>{
      records.screens[records.terminals[0].id] = ['src/timer.css',...Array.from({length:140},(_,i)=>'Cue '+i)].join('\n');
      records.files = {'src/timer.css':'/Users/example/projects/cuegrid/src/timer.css'};
    });
    try {
      await scrollback.setViewportSize({width:360,height:760});
      await scrollback.waitForFunction(()=>{
        const term = __ws.engines.get(__ws.current().id)?.term;
        if (!term || term.buffer.active.baseY<=20) return false;
        term.scrollToTop();
        return document.querySelector('.xterm-rows>div')?.textContent.includes('src/timer.css');
      });
      await scrollback.keyboard.down('Meta');
      // Use the registered file link's hover callback, including on WebKit where
      // xterm can cache the old mouse row across a terminal resize.
      await scrollback.evaluate(async()=>{const [link]=await __ws.engines.get(__ws.current().id).links(1);link.hover();});
      const hint=scrollback.locator('.term-link:visible'), more=scrollback.locator('.term-more:visible');
      await more.waitFor(); await hint.waitFor();
      assert.match(await hint.innerText(),/shows the file/);
      const tip=await hint.boundingBox();
      assert(tip.y+tip.height<=(await more.boundingBox()).y,'The link hint leaves the scrollback key visible');
    } finally {await scrollback.context().close();}
  } finally { await browser.close(); await server.close(); }
}
if (require.main === module) main().catch(e=>{console.error(e);process.exitCode=1});
module.exports = {sample, findLines, attentionRing};
