// Runs inside page-board-check's temporary project with --session-choices: the New session sheet, the effort slider
// in it, in Send to agent and in Settings. Pointer steps are real input through the engine (page.mouse,
// locator.click), never dispatched events.
const assert = require('node:assert/strict');
const path = require('node:path');

const names = {claude:'Claude Mythos', codex:'GPT Sol', agy:'Gemini Neon'};
const efforts = {
  claude:['low','medium','high','xhigh','max'], codex:['low','medium','high','xhigh','max','ultra'], agy:['low','medium','high','xhigh'],
};
function addChoices(records, read) {
  for (const agent of records.agents) {
    if (agent.id === 'opencode') {
      agent.choices = {models:[{id:'open',label:'Open model',efforts:[]}], efforts:[], default_model:'open', default_effort:null, read};
    } else if (names[agent.id]) {
      agent.choices = {
        models:[{id:'usual',label:names[agent.id],efforts:[]}, {id:'fast',label:'Fast',efforts:['low','high']}],
        efforts:efforts[agent.id], default_model:'usual', default_effort:'medium', read,
      };
    }
    // Claude Code lists its main models and keeps the rest under its own More models.
    if (agent.id === 'claude') agent.choices.models.push({id:'claude-opus-4-1', label:'Opus 4.1', efforts:[], more:true},
      {id:'claude-sonnet-4-5[1m]', label:'Sonnet 4.5 (1M context)', more:true, efforts:['low','high']});
  }
}

async function checkChoices(page, out, {project, source}) {
  const save = async (name, locator) => {
    if (!out) return;
    await locator.screenshot({path:path.join(out,name+'.png'),animations:'disabled'});
  };
  const shot = async (control, name) => { await page.mouse.move(0,0); await save(name, control); };
  const union = async (name, ...parts) => {
    if (!out) return;
    await page.mouse.move(0,0);
    // A list that is still opening is smaller than the picture it leaves.
    await page.evaluate(() => document.getAnimations().forEach(a => { if (a.effect?.getTiming().iterations !== Infinity) a.finish(); }));
    const boxes = await Promise.all(parts.map(p => p.boundingBox()));
    const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
    await page.screenshot({path:path.join(out,name+'.png'),animations:'disabled',
      clip:{x,y,width:Math.max(...boxes.map(b => b.x+b.width))-x,height:Math.max(...boxes.map(b => b.y+b.height))-y}});
  };
  const button = (root, name) => root.getByRole('button',{name,exact:true});
  const slider = root => root.getByRole('slider',{name:'Effort'});
  const level = root => slider(root).getAttribute('aria-valuetext');
  const point = async (root, name) => {
    const dot = slider(root).locator('.effort-point').filter({hasText:new RegExp('^'+name+'$')}).locator('> i');
    const box = await dot.boundingBox();
    return {x:box.x+box.width/2, y:box.y+box.height/2};
  };
  const chooseIn = async (root, control, label) => {
    await button(root,control).click();
    await page.getByRole('menuitemradio',{name:label,exact:true}).click();
  };
  const sent = async want => {
    await page.waitForFunction(want => __fake.sent && Object.entries(want).every(([k,v]) => (__fake.sent[k] ?? undefined) === v), want);
    await page.evaluate(() => { delete __fake.sent; });
  };
  const ladder = () => page.locator('.effort-band, .effort-step, .effort-loader, .session-sizer').count();
  // Every label of a slider stands clear of its neighbours and inside the slider; the chips of a row do not touch.
  const clear = async root => {
    const fault = await root.evaluate(el => {
      const boxes = el2 => [...el2].map(n => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect(); });
      const faults = [];
      for (const s of el.querySelectorAll('.effort-slider')) {
        const own = s.getBoundingClientRect(), labels = boxes(s.querySelectorAll('.effort-point > b'));
        labels.forEach((b,i) => {
          if (b.left < own.left - .5 || b.right > own.right + .5) faults.push('label '+i+' leaves the slider');
          if (i && b.left < labels[i-1].right + 2) faults.push('labels '+(i-1)+' and '+i+' touch');
        });
      }
      for (const row of el.querySelectorAll('.kit-destination')) {
        const keys = [...row.children].filter(c => !c.matches('[popover]')).map(c => c.getBoundingClientRect()).filter(r => r.width);
        keys.forEach((b,i) => { if (i && b.left < keys[i-1].right) faults.push('row keys '+(i-1)+' and '+i+' overlap'); });
      }
      return faults.join('; ');
    });
    assert.equal(fault,'');
  };

  // Send to agent: model and effort only for a new session of an agent that reports them.
  const tile = page.locator('[data-board-key="interface/poolside-timer"] .kit-tile');
  await tile.focus();
  await tile.press('Space');
  await button(page,'Send to agent').click();
  const dialog = page.locator('.kit-compose[aria-label^="Send "]');
  assert.equal(await slider(dialog).count(),0);
  await dialog.getByRole('textbox').fill('Keep the last split visible between sets.');
  async function destination(name) {
    await button(dialog,'Destination').click();
    await dialog.getByRole('menuitemradio',{name:name+', New session',exact:true}).click();
  }
  await destination('Pi');
  assert.equal(await button(dialog,'Model').count(),0);
  assert.equal(await slider(dialog).count(),0);
  await destination('OpenCode');
  await button(dialog,'Model').waitFor();
  assert.equal(await slider(dialog).count(),0);
  assert.equal(await dialog.locator('.session-weekly').count(),0);
  for (const [agent,name] of [['agy','Antigravity'],['codex','Codex'],['claude','Claude Code']]) {
    await destination(name);
    await dialog.locator('.session-weekly').waitFor();
    assert.match(await dialog.locator('.session-weekly').innerText(),/Weekly\s+\d+\s*%/);
    const color = await slider(dialog).evaluate(el => getComputedStyle(el).color);
    assert.equal(color, {agy:'rgb(79, 157, 255)',claude:'rgb(255, 127, 80)',codex:'rgb(245, 246, 248)'}[agent]);
    assert.equal(await slider(dialog).locator('.effort-point').count(), efforts[agent].length);
    assert.equal(await level(dialog),'Medium');
    await slider(dialog).press('ArrowRight');
    assert.equal(await level(dialog),'High');
    await clear(dialog);
  }
  assert.equal(await ladder(),0);
  await shot(dialog,'send-to-agent');
  // Pointer: a click on a point, on the track between two points, under a point's label, then a drag across points.
  let at = await point(dialog,'Low');
  await page.mouse.click(at.x, at.y);
  assert.equal(await level(dialog),'Low');
  const [medium, high, xhigh, max] = [await point(dialog,'Medium'), await point(dialog,'High'), await point(dialog,'XHigh'), await point(dialog,'Max')];
  await page.mouse.click(medium.x + (high.x - medium.x) * .6, medium.y);
  assert.equal(await level(dialog),'High');
  await page.mouse.click(medium.x + 4, medium.y + 24);
  assert.equal(await level(dialog),'Medium');
  await page.mouse.move(medium.x, medium.y);
  await page.mouse.down();
  await page.mouse.move(high.x + (xhigh.x - high.x) * .55, high.y, {steps:12});
  assert.notEqual(await slider(dialog).getAttribute('data-dragging'),null);
  assert.equal(await slider(dialog).locator('.effort-point[data-target]').innerText(),'XHigh');
  await page.mouse.move(max.x + 30, max.y, {steps:8});
  await page.mouse.up();
  assert.equal(await level(dialog),'Max');
  await slider(dialog).press('ArrowLeft');
  assert.equal(await level(dialog),'XHigh');
  // A model's own levels; the start carries the clicked level.
  await destination('Codex');
  await chooseIn(dialog,'Model','Fast');
  assert.equal(await slider(dialog).locator('.effort-point').count(),2);
  at = await point(dialog,'High');
  await page.mouse.click(at.x, at.y);
  assert.equal(await level(dialog),'High');
  await button(dialog,'Start Codex and send').click();
  await sent({agent:'codex', model:'fast', effort:'high'});

  // The Settings row writes the defaults read by the next New session.
  await page.evaluate(() => __ws.open({kind:'settings',at:'agents'}));
  const defaults = page.getByRole('tabpanel', {name:/Agents/});
  const claudeRow = defaults.locator('.agent-entry[data-agent=claude]');
  await chooseIn(claudeRow, 'Default effort', 'Extra high');
  await page.waitForFunction(() => __fake.records.prefs.some(p => p.id==='session_defaults' && p.value.some(s => s.agent==='claude' && s.effort==='xhigh')));
  await clear(defaults);
  await shot(page.locator('.sheet'),'settings');
  await page.keyboard.press('Escape');
  await page.locator('.sheet').waitFor({state:'detached'});

  // The retained New session sheet opens with the prompt focused, and no menu is left.
  await page.evaluate(() => __ws.openSessionSheet());
  const sheet = page.locator('#session-sheet');
  await sheet.waitFor();
  await page.waitForFunction(() => document.activeElement?.matches('#session-sheet textarea'));
  assert.equal(await page.locator('#session-menu, [role=menu]').count(),0);
  assert.equal(await sheet.getByRole('textbox',{name:'Prompt'}).getAttribute('placeholder'),'Prompt');
  await button(sheet,'Agent').click();
  const agentList = page.locator('.surface-menu[aria-label=Agent]');
  const listed = await agentList.getByRole('menuitemradio').evaluateAll(rows => rows.map(r => r.textContent.trim()));
  assert.deepEqual([...listed].sort(),['Antigravity','Claude Code','Codex','OpenCode','Pi']);
  await union('sheet-agents', sheet, agentList);
  await agentList.getByRole('menuitemradio',{name:'Claude Code',exact:true}).click();
  assert.equal((await button(sheet,'Agent').innerText()).trim(),'Claude Code');
  assert.equal(await button(sheet,'Start').count(),1);
  assert.equal(await sheet.locator('.session-weekly').count(),0);
  // Settings made Claude Code start with XHigh.
  assert.equal(await button(sheet,'Effort').innerText(),'XHigh');
  await clear(sheet);
  await sheet.getByRole('textbox',{name:'Prompt'}).click();
  await shot(sheet,'sheet-empty');
  // The model list: main models, then More models opening the rest in place, labels as given.
  await button(sheet,'Model').click();
  const list = page.locator('.surface-menu[aria-label=Model]');
  const more = list.getByRole('menuitem',{name:'More models',exact:true});
  assert.deepEqual(await list.getByRole('menuitemradio').evaluateAll(rows => rows.map(r => r.title)),['Claude Mythos','Fast']);
  assert.equal(await more.getAttribute('aria-expanded'),'false');
  assert.equal(await more.getAttribute('title'), null);
  const height = await list.evaluate(el => el.offsetHeight);
  await more.click();
  assert.equal(await more.getAttribute('aria-expanded'),'true');
  assert.equal(await list.evaluate(el => el.offsetHeight), height);
  assert.ok(await list.evaluate(el => el.scrollTop > 0), 'the first extra model comes into view');
  assert.deepEqual(await list.getByRole('menuitemradio').evaluateAll(rows => rows.map(r => r.title)),['Claude Mythos','Fast','Opus 4.1','Sonnet 4.5 (1M context)']);
  await union('sheet-models', sheet, list);
  await list.getByRole('menuitemradio',{name:'Sonnet 4.5 (1M context)',exact:true}).click();
  assert.equal((await button(sheet,'Model').innerText()).trim(),'Sonnet 4.5 (1M context)');
  await button(sheet,'Effort').click();
  assert.equal(await slider(sheet).locator('.effort-point').count(),2);
  await chooseIn(sheet,'Model','Claude Mythos');
  const prompt = 'Add tokens per agent to the month range in the usage view.';
  await sheet.getByRole('textbox',{name:'Prompt'}).fill(prompt);
  assert.equal(await button(sheet,'Start and send').count(),1);
  await shot(sheet,'sheet-prompt');
  // Mid-drag, the thumb follows the pointer and the point it will land on is lit.
  await button(sheet,'Effort').click();
  const [low, mid, upper] = [await point(sheet,'Low'), await point(sheet,'High'), await point(sheet,'XHigh')];
  await page.mouse.move(low.x, low.y);
  await page.mouse.down();
  await page.mouse.move(mid.x + (upper.x - mid.x) * .45, mid.y, {steps:14});
  assert.equal(await slider(sheet).locator('.effort-point[data-target]').innerText(),'High');
  await save('slider-drag', sheet);
  await page.mouse.up();
  assert.equal(await button(sheet,'Effort').innerText(),'High');
  // An agent without choices: no chip, no slider, and the footer as for the others.
  const footer = async () => sheet.locator('footer').evaluate(f => [getComputedStyle(f).borderTopWidth, Math.round(f.getBoundingClientRect().height)].join(' '));
  const withSlider = await footer();
  await chooseIn(sheet,'Agent','Pi');
  assert.equal(await button(sheet,'Model').count(),0);
  assert.equal(await slider(sheet).count(),0);
  assert.equal(await footer(),withSlider);
  assert.equal(await button(sheet,'Start and send').count(),1);
  await chooseIn(sheet,'Agent','Claude Code');
  // Claude Code kept its drafted model and level while Pi was chosen.
  assert.equal(await button(sheet,'Effort').innerText(),'High');
  await page.keyboard.press('ControlOrMeta+Enter');
  await sheet.waitFor({state:'detached'});
  await page.waitForFunction(() => __fake.sent?.agent === 'claude');
  assert.deepEqual(await page.evaluate(() => [__fake.sent.text, __fake.sent.model, __fake.sent.effort]), [prompt, 'usual', 'high']);
  assert.equal(await page.evaluate(()=>__fake.calls.includes('pages.give') && __fake.terminalInput.some(x=>x.text.includes(__fake.sent.text))), false);
  assert.equal(await ladder(),0);
  // Board stills render in sandboxed frames without scripts; the engine reports each refusal.
  assert.deepEqual(page.errors.filter(e => !e.includes('about:srcdoc')),[]);
}
module.exports = {addChoices, checkChoices};
