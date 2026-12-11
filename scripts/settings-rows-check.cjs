// Settings controls driven through the workspace and a disposable host fixture.
const fs = require('node:fs');
const path = require('node:path');
const checkEngines = require('./check-engines.cjs');
const { serve, open, workspaceReady, TEXT } = require('./motion-pages.cjs');
const { projects } = require('./projects-fixtures.cjs');
const { scene } = require('./instrument-fixtures.cjs');

const failures = [];
/** The engine the rows run in now. */
let ENGINE = 'chromium';
const expect = (ok, what) => (console.log(`${ok ? 'ok  ' : 'FAIL'} [${ENGINE}] ${what}`), ok || failures.push(`[${ENGINE}] ${what}`));
const out = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'settings-rows');

/** A press of the pointer as a person makes it: moved to the middle of the element and pressed there. */
async function click(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const b = await locator.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}
/** What the foot of the window says of a row: the row's hint, which it says while the pointer is on the row. */
async function hintOf(page, row) {
  await row.scrollIntoViewIfNeeded();
  const b = await row.boundingBox();
  await page.mouse.move(b.x + 6, b.y + b.height / 2);

  return ((await page.locator('.sheet .sh-hint').textContent()) ?? '').trim();
}
async function key(page, k) {
  await page.keyboard.press(k);
}
/** Open the requested section once the disposable core has supplied its records. */
const section = async (page, at) => {
  await workspaceReady(page);
  await page.evaluate((a) => ((window.__ws.ui.sheet = { kind: 'settings', at: a }), window.__motion.redraw()), at);
  await page.locator('#set-tab-' + at + '[aria-selected=true]').waitFor();
};
const lastPut = (page) => page.evaluate(() => JSON.stringify(window.__fake.puts.at(-1) ?? null));
async function picture(page, name, system) {
  fs.mkdirSync(out, { recursive: true });
  await page.locator('.sheet').screenshot({ path: path.join(out, `${name}-${system}${ENGINE === 'webkit' ? '-webkit' : ''}-${TEXT}.png`) });
}

// ——— P2: open Align52 when the computer starts ———
async function login(browser, url, system) {
  const at = `${system}, Open Align52 when the computer starts`;
  const mac = system === 'mac';
  const NAME = 'Open Align52 when the computer starts';
  const start = async (records) => {
    const page = await open(browser, { label: 'workspace', records: { ...scene('busy'), ...records }, url, dpr: 2, system });
    await section(page, 'general');
    return page;
  };
  const page = await start({ login: { state: 'off' } });
  await page.getByRole('switch',{name:NAME}).waitFor();
  const labels = await page.evaluate(() => [...document.querySelectorAll('.set-pane .set > .t')].map((t) => t.textContent));
  expect(labels[0] === NAME, `${at}: first in General (${labels.slice(0, 3).join(' | ')})`);
  const row = page.locator(`.set-pane .set:has(> .t:text-is("${NAME}"))`);
  const toggle = row.locator('[role=switch]');
  const asked = () => page.evaluate(() => JSON.stringify(window.__fake.logins.splice(0)));
  expect(await toggle.getAttribute('aria-checked') === 'false' && await asked() === '[{}]', `${at}: off, as the host read it from the system when Thoughts was shown`);
  const hint = await hintOf(page, row);
  expect(mac ? hint === 'Align52’s menu bar icon and shortcuts become available at login.'
    : hint === 'Align52’s tray icon and shortcuts become available at sign-in.', 'The login switch names the shortcuts and status icon');
  await click(page, toggle);
  expect(await asked() === JSON.stringify([{ on: true }]) && await toggle.getAttribute('aria-checked') === 'true', `${at}: the pointer turns it on through host.login {on: true}, shown as the system then says`);
  await picture(page, 'thoughts-login-on', system);
  await toggle.focus();
  await key(page, 'Space');
  expect(await asked() === JSON.stringify([{ on: false }]) && await toggle.getAttribute('aria-checked') === 'false', `${at}: Space turns it off again through host.login {on: false}`);
  for (const e of page.errors) failures.push(`${at}: page: ${e}`);
  await page.context().close();

  // On a Mac, macOS may ask the person first: the row says so and opens Login Items.
  if (mac) {
    const waits = await start({ login: { state: 'off' }, approve: true });
    const r = waits.locator(`.set-pane .set:has(> .t:text-is("${NAME}"))`);
    await click(waits, r.locator('[role=switch]'));
    expect(await r.locator('.v').textContent() === 'Waiting for you to allow it', `${at}: macOS waiting for the person to allow it is said`);
    await waits.evaluate(() => window.__fake.logins.splice(0));
    await click(waits, r.locator('button.btn'));
    expect(await waits.evaluate(() => JSON.stringify(window.__fake.logins)) === JSON.stringify([{ open: true }]), `${at}: Open Login Items asks the host to show them`);
    await picture(waits, 'thoughts-login-approve', system);
    await waits.context().close();
  }
  // A copy that cannot: no switch, and why.
  for (const why of mac ? ['unsigned', 'review'] : ['uninstalled', 'review']) {
    const not = await start({ login: { state: 'unavailable', why }, takes: why !== 'review' });
    const r = not.locator(`.set-pane .set:has(> .t:text-is("${NAME}"))`);
    expect(await r.locator('[role=switch]').count() === 0 && await r.locator('.v').textContent() === ({review:'Unavailable in Align52 Review', unsigned:'Requires a signed Align52 app', uninstalled:'Requires an installed copy of Align52'})[why], `${at}: a copy that cannot (${why}) has no switch and says so: "${await hintOf(not, r)}}"`);
    if (why === 'review') {
      await not.locator('.set .v:text-is("None for this copy")').nth(2).waitFor();
      assert.equal(await not.locator('.rec').count(),0);
    }
    if (why !== 'review') await picture(not, 'thoughts-login-not-here', system);
    await not.context().close();
  }
}

// ——— P3: where a project's agent works ———
async function where(browser, url, system) {
  const records = projects('settings');
  const page = await open(browser, { label: 'workspace', records, url, dpr: 2, system });
  await section(page, 'projects');
  const openFolder = records.projects.find(p => p.open && p.kind === 'folder' && p.git);
  const summary = page.getByRole('button',{name: openFolder.name + ' settings', exact:true});
  if (await summary.getAttribute('aria-expanded') !== 'true') await summary.click();
  const radios = page.getByRole('radiogroup', {name: openFolder.name + ' working folder'});
  expect(await radios.getByRole('radio').count() === 3, `${system}: an opened repository offers three working folders`);
  expect(await page.locator('.line.pj').count() === 0, `${system}: discovered cards are gone`);
  for (const [label, isolate] of [['Always a copy', 'always'], ['In this folder', 'never'], ['A copy when busy', 'busy']]) {
    const choice = radios.getByRole('radio', {name:label});
    await click(page, choice);
    expect(await lastPut(page) === JSON.stringify({c:'projects',id:openFolder.id,patch:{isolate}}), `${system}: ${label} updates the open project`);
    expect(await choice.getAttribute('aria-checked') === 'true', `${system}: ${label} stays selected`);
  }
  await picture(page, 'project-details', system);
  const at = system;
  for (const e of page.errors) failures.push(`${at}: page: ${e}`);
  await page.context().close();
}

// ——— P6: the command that starts an agent ———
async function starts(browser, url, system) {
  const at = `${system}, the command that starts an agent`;
  const page = await open(browser, { label: 'workspace', records: scene('busy'), url, dpr: 2, system });
  await section(page, 'agents');
  const IDS = { 'Claude Code': 'claude', Codex: 'codex' };
  const agentRow = (name) => page.locator(`.set-pane .agent-entry[data-agent=${IDS[name]}]`);
  const cmdField = (name) => agentRow(name).locator('input.ag-cmd');
  const detailsBtn = (name) => page.getByRole('button', { name: `${name} details`, exact: true });
  const stored = () => page.evaluate(() => JSON.stringify((window.__fake.records.prefs || []).find((p) => p.id === 'agent_commands')?.value ?? null));
  for (const [name, program] of [['Claude Code', 'claude'], ['Codex', 'codex']]) {
    const field = cmdField(name);
    expect(await field.count() === 1 && await field.inputValue() === '' && await field.getAttribute('placeholder') === program, `${at}: ${name} has its start command field in plain sight with resting value ${program}`);
    expect(await detailsBtn(name).count() === 1, `${at}: ${name} fold arrow is a real button named "${name} details"`);

  }
  await picture(page, 'agents', system);
  // Unfolding shows only Usage, Account, Questions (only those with values), and no Start command or Light/Standard/Heavy weights.
  await click(page, detailsBtn('Claude Code'));
  const detailLabels = await page.locator('.set-pane .agent-entry[data-agent=claude] .agent-details .set > .t').allTextContents();
  expect(detailLabels.length > 0 && detailLabels.every((l) => ['Account', 'Version', 'Plan usage'].includes(l)), `${at}: unfolded Claude Code shows account, version and available usage (${detailLabels.join(', ')})`);
  expect(await page.locator('.set-pane .ladder').count() === 0 && !detailLabels.some((l) => ['Start command', 'Light', 'Standard', 'Heavy'].includes(l)), `${at}: no weight ladder and no Start command row inside unfolded details`);
  await click(page, detailsBtn('Claude Code'));
  const field = cmdField('Claude Code');
  await page.evaluate(() => window.__fake.puts.splice(0));
  await click(page, field);
  await page.keyboard.type('caffeinate -i claude --verbose');
  const beforeCommit = await page.evaluate(() => window.__fake.puts.filter((p) => p.id === 'agent_commands').length);
  expect(beforeCommit === 0, `${at}: typing prefixes never writes agent_commands before commit (${beforeCommit})`);
  await key(page, 'Tab');
  const kept = JSON.stringify([{ agent: 'claude', command: 'caffeinate -i claude --verbose' }]);
  expect(await stored() === kept, `${at}: a click in Claude Code's field, a command and Tab keep it (${await stored()})`);

  // One that holds what Align52 sets for a run, then Return: refused in the core's sentence in the row, and the one before stays.
  await click(page, field);
  await field.selectText();
  await page.keyboard.type('claude --resume abc');
  await key(page, 'Enter');
  const err = agentRow('Claude Code').locator('[data-sign=refused]');
  const why = (await err.count()) ? await err.textContent() : '';
  expect(why === 'Align52 sets --resume itself for Claude Code: take --resume out of the command.' && await stored() === kept, `${at}: a command with --resume, then Return, is refused in the row and the one before stays: "${why}"`);
  await picture(page, 'agents-refused', system);
  // Escape restores the earlier valid value, clears the refusal, and leaves Settings open.
  await key(page, 'Escape');
  expect(await page.evaluate(() => window.__ws.ui.sheet?.kind) === 'settings' && await field.inputValue() === 'caffeinate -i claude --verbose' && await err.count() === 0, `${at}: Escape restores the earlier command, clears the refusal, and keeps Settings open`);
  // A refused command also clears when leaving and returning to Agents, showing the kept command again.
  await field.selectText();
  await page.keyboard.type('claude --resume abc');
  await key(page, 'Enter');
  expect(await err.count() === 1, `${at}: refusal shows again before switching sections`);
  await section(page, 'general');
  await section(page, 'agents');
  const again = await cmdField('Claude Code').inputValue();
  expect(again === 'caffeinate -i claude --verbose' && await agentRow('Claude Code').locator('[data-sign=refused]').count() === 0, `${at}: Agents shown again, the field holds the command kept and no refusal: "${again}"`);
  // Emptied, the command goes, and the field rests at the default command.
  await click(page, cmdField('Claude Code'));
  await cmdField('Claude Code').selectText();
  await key(page, 'Backspace');
  await key(page, 'Tab');
  expect(await stored() === '[]' && await agentRow('Claude Code').locator('[data-sign=refused]').count() === 0, `${at}: emptied, the command goes (${await stored()})`);
  for (const e of page.errors) failures.push(`${at}: page: ${e}`);
  await page.context().close();

  // A first word Align52 does not find: the agent stays in sight with its inline start command field and failure sentence; an uninstalled agent has no field.
  const records = scene('busy');
  const fails = 'Align52 finds no program named op for the command of Codex';
  records.agents = [
    ...records.agents.map((a) => (a.id === 'codex' ? { ...a, installed: false, version: null, signed_in: null, identity: null, command_fails: fails } : a)),
    { ...records.agents[0], id: 'agy', name: 'Antigravity', program: 'agy', installed: false, version: null, signed_in: null, identity: null, rev: 6 },
  ];
  records.prefs = [...(records.prefs || []), { id: 'agent_commands', rev: 9, value: [{ agent: 'codex', command: 'op run -- codex' }] }];
  const lost = await open(browser, { label: 'workspace', records, url, dpr: 2, system });
  await section(lost, 'agents');
  const line = lost.locator('.set-pane .agent-entry[data-agent=codex]');
  const said = (await line.count()) ? await line.locator('[data-sign=failed]').first().textContent() : '';
  expect(await line.isVisible() && said.startsWith('Align52 finds no program named op for the command of Codex.'), `${at}: Codex, whose command starts with op, which is not found, stays in sight and says so: "${said}"`);
  expect(await line.locator('input.ag-cmd').inputValue() === 'op run -- codex', `${at}: its inline start command field holds its command`);
  await click(lost, lost.locator('.set-pane button.agent-fold:has-text("Not on")'));
  expect(await lost.locator('.set-pane .agent-entry[data-agent=agy] input.ag-cmd').count() === 0, `${at}: an uninstalled agent has no start command field`);
  await picture(lost, 'agents-lost', system);
  for (const e of lost.errors) failures.push(`${at}: page: ${e}`);
  await lost.context().close();

  // Signed out, signing in types the agent's program as before, though the person has a command for it: what is typed
  // in a shell is the shell's, where the person's own alias applies.
  const out = scene('busy');
  out.agents = out.agents.map((a) => (a.id === 'codex' ? { ...a, signed_in: false, identity: null } : a));
  out.prefs = [...(out.prefs || []), { id: 'agent_commands', rev: 9, value: [{ agent: 'codex', command: 'op run -- codex' }] }];
  const signs = await open(browser, { label: 'workspace', records: out, url, dpr: 2, system });
  await section(signs, 'agents');
  await signs.evaluate(() => {
    const typing = window.__ws.ui.typing, set = typing.set.bind(typing);
    window.__typed = [];
    typing.set = (id, text) => (window.__typed.push(text), set(id, text));
  });
  await click(signs, signs.locator('.set-pane .agent-entry[data-agent=codex] button:has-text("Sign in")'));
  // And so does a terminal of the agent opened by hand (a workspace's New Codex Session).
  await signs.evaluate(() => window.__ws.startAgent(window.__ws.LOOSE, 'codex'));
  const typed = await signs.evaluate(() => JSON.stringify(window.__typed));
  expect(typed === JSON.stringify(['codex login', 'codex']), `${at}: Sign in to Codex, and a terminal of it, type the program, not its command: ${typed}`);
  for (const e of signs.errors) failures.push(`${at}: page: ${e}`);
  await signs.context().close();
}

const sections = ['General','Agents','Projects','Environments','Appearance','Voice'];
const assert = require('node:assert/strict');

async function tabThrough(page) {
  const active = page.locator('.set-nav [role=tab][aria-selected=true]');
  await active.focus();
  const controls = await page.locator('.sheet').evaluateHandle(el =>
    [...el.querySelectorAll('button,input,textarea,select,a[href],[tabindex]')].filter(n =>
      n.tabIndex >= 0 && !n.matches(':disabled,[aria-disabled=true]') && !n.closest('[inert]') &&
      n.getClientRects().length && getComputedStyle(n).visibility === 'visible'));
  const count = await controls.evaluate(rows => rows.length);
  for (let i = 1; i <= count; i++) {
    await page.keyboard.press('Tab');
    const result = await controls.evaluate((rows, i) => {
      const expected = rows[i % rows.length], at = document.activeElement;
      return at === expected ? '' : 'Expected ' + (expected.ariaLabel || expected.textContent) + ', reached ' + (at.ariaLabel || at.textContent);
    }, i);
    assert.equal(result, '');
  }
  await controls.dispose();
}

async function sixSections(browser, url, system) {
  const records = scene('busy');
  const today = new Date(2026, 11, 10, 12);
  const later = new Date(2026, 11, 10, 16, 43);
  const monday = new Date(2026, 11, 14, 8);
  const first = records.agents.find(a => a.id === 'claude');
  require('./session-choices-check.cjs').addChoices(records, first.checked);
  Object.assign(records, {login:{state:'off'}, update:{state:'current', version:'4.1.0'},
    speech:{supported:true,model:'ready',have:1624000000,of:1624000000},
    usage:[{agent:'claude',plan:'5 hours',used:42,limit:null,unit:'percent',resets:later.getTime()},
      {agent:'claude',plan:'Week',used:18,limit:null,unit:'percent',resets:monday.getTime()}]});
  records.prefs.push({id:'agent_commands',rev:9,value:[{agent:'claude',command:'FIRST=•••• SECOND=•••• claude'}]});
  records.agents.push({...first,id:'agy',name:'Antigravity',program:'agy',signed_in:false,identity:null,choices:undefined});
  records.agents.push({...first,id:'pi',name:'Pi',program:'pi',installed:false,signed_in:null,choices:undefined,identity:null,version:null});
  const project = records.projects.find(p => p.git);
  const mac = system === 'mac', mod = mac ? 'Meta' : 'Control';
  for (const width of [720,1180]) {
    const page = await open(browser,{label:'workspace',url,records,system,viewport:{width,height:760},dpr:1});
    page.setDefaultTimeout(8000);
    try {
      console.log(system, ENGINE, width);
      await workspaceReady(page);
      await page.evaluate(()=>__ws.open({kind:'settings'}));
      const tab = name => page.locator('#set-tab-' + name.toLowerCase());
      await page.clock.setFixedTime(today);
      await tab('General').waitFor();
      assert.deepEqual(await page.locator('.set-nav button>span').allTextContents(),sections);
      await tab('General').focus();
      await page.keyboard.press(width === 720 ? 'ArrowRight' : 'ArrowDown');
      await page.locator('#set-tab-agents:focus[aria-selected=true]').waitFor();
      assert.match(await tab('Agents').evaluate(el=>getComputedStyle(el).boxShadow), /inset/);
      assert.equal(await page.locator('.set-nav').getAttribute('aria-orientation'),width === 720 ? 'horizontal' : 'vertical');
      for (const [i,name] of sections.entries()) {
        await page.keyboard.press(mod+'+'+(i+1));
        await page.locator('#set-tab-'+name.toLowerCase()+'[aria-selected=true]').waitFor();
        if (name === 'General') {
          await page.getByRole('switch',{name:'Open Align52 when the computer starts'}).waitFor();
          await page.getByRole('button',{name:'Check for updates'}).waitFor();
          await page.getByText('Up to date',{exact:true}).waitFor();
          await page.getByText('Go to the waiting terminal',{exact:true}).waitFor();
          assert.equal(await page.locator('.rec').count(),3);
        } else if (name === 'Agents') {
          await page.getByRole('button',{name:'Claude Code details'}).click();
          await page.locator('.agent-details .usage-window').first().waitFor();
          const times = await page.evaluate(([t,m]) => [
            'Resets at ' + new Date(t).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}),
            'Resets on ' + new Date(m).toLocaleDateString(undefined,{weekday:'long'}),
          ],[later.getTime(),monday.getTime()]);
          assert.deepEqual(await page.locator('.usage-window > span:last-child').allTextContents(),times);
          await page.locator('.agent-plan .plan-meter').waitFor();
          const field = page.locator('#command-claude');
          assert.match(await field.evaluate(el => getComputedStyle(el).backgroundImage),/linear-gradient/);
          assert.equal(await field.evaluate(el => getComputedStyle(el).color),'rgba(0, 0, 0, 0)');
          assert.match(await page.locator('.agent-details').innerText(),/Version[\s\S]*Resets/);
          assert.equal(await page.locator('.agent-entry[data-agent=pi]').count(),0);
          await page.locator('.agent-fold').click();
          await page.locator('.agent-entry[data-agent=pi]').waitFor();
          await page.locator('.agent-fold').click();
        } else if (name === 'Projects') {
          const summary = page.getByRole('button',{name:project.name+' settings',exact:true});
          if (await summary.getAttribute('aria-expanded') !== 'true') await summary.click();
          await page.getByText('Agents and the board',{exact:true}).waitFor();
          await page.getByLabel(project.name+' sandbox image',{exact:true}).waitFor();
          assert.equal(await page.locator('.project-summary[aria-expanded=true]').count(),1);
          await page.getByRole('button',{name:'Add environment to project'}).waitFor();
        } else if (name === 'Environments') {
          await page.getByRole('button',{name:'Add environment',exact:true}).waitFor();
          await page.getByRole('button',{name:'Enter SSH address'}).waitFor();
        } else if (name === 'Appearance') {
          assert.deepEqual(await page.getByRole('radiogroup',{name:'Theme',exact:true}).getByRole('radio').evaluateAll(els=>els.map(e=>e.getAttribute('aria-label'))), ['Graphite','Black','Slate','Umber']);
          await page.getByRole('switch',{name:'Bold text in brighter colours'}).waitFor();
        } else {
          await page.getByRole('button',{name:'Languages you speak',exact:true}).waitFor();
        }
        await page.evaluate(()=>document.fonts.ready);
        assert.equal(await page.locator('.set-pane').evaluate(el=>el.scrollWidth>el.clientWidth+1),false,name+' fits '+width);
        assert.doesNotMatch(await page.locator('.settings').innerText(),/\bTasks?\b/i);
        await tabThrough(page);
        await page.locator('.set-pane').evaluate(el=>el.scrollTop=0);
        await page.mouse.move(0,0);
        if (mac) {
          await tab(name).click();
          const chosen = tab(name);
          assert.equal(await chosen.evaluate(el => getComputedStyle(el).boxShadow), 'none');
          for (const theme of ['graphite','black','slate','umber']) {
            await page.evaluate(t=>__ws.call('put',{c:'prefs',id:'theme',patch:t}),theme);
            await page.waitForFunction(t=>document.documentElement.dataset.theme===t,theme);
            await page.screenshot({path:path.join(out,ENGINE+'-'+width+'-'+theme+'-'+name.toLowerCase()+'.png'),animations:'disabled',caret:'hide'});
          }
        }
      }
      // Record in Voice and read the same preference in General.
      await page.locator('.rec').click();
      await page.keyboard.press('Control+Alt+Shift+KeyU');
      await page.waitForFunction(()=>__ws.records.prefs.get('talk_key')?.value?.code==='KeyU');
      await tab('General').click();
      const talk = page.getByRole('button',{name:/^Hold while you talk:/});
      assert.match(await talk.getAttribute('aria-label'), /U\. Press/);
      const waiting = page.getByRole('button',{name:/^Go to the waiting terminal:/});
      await waiting.click();
      await page.keyboard.press(mod+'+3');
      await page.getByText(/for Projects in Settings\./).filter({visible:true}).first().waitFor();
      await waiting.click();
      await page.keyboard.press('Escape');
      assert.equal(await waiting.getAttribute('aria-pressed'),'false');
      const retention = page.getByRole('radiogroup',{name:'Keep closed sessions for'});
      await retention.getByRole('radio',{name:'90 days'}).click();
      await page.waitForFunction(()=>__ws.records.prefs.get('keep_days')?.value===90);
      await retention.getByRole('radio',{name:'Always'}).click();
      await page.waitForFunction(()=>__ws.records.prefs.get('keep_days')?.value===0);
      const automatic = page.getByRole('switch',{name:'Check for new versions'});
      await automatic.click();
      await page.waitForFunction(()=>__ws.records.prefs.get('update_checks')?.value===false);
      await page.locator('.set').filter({has:page.getByText('Anything else',{exact:true})}).getByText('Nothing',{exact:true}).waitFor();
      await page.getByRole('button',{name:'Check for updates'}).click();
      assert.equal(await page.evaluate(()=>__fake.updates.some(r=>r.now && r.look)),true);
      await page.getByRole('button',{name:'Read licences'}).click();
      await page.getByRole('button',{name:'Read Hack licence'}).first().click();
      await page.locator('.instr').filter({hasText:'Copyright 2018 Source Foundry Authors'}).waitFor();
      await tab('Appearance').click();
      const sessionRows = page.getByRole('radiogroup',{name:'Session rows'});
      await sessionRows.getByRole('radio',{name:'One line'}).click();
      await page.waitForFunction(()=>__ws.records.prefs.get('session_rows')?.value==='one_line');
      await page.keyboard.press('ArrowLeft');
      await page.waitForFunction(()=>__ws.records.prefs.get('session_rows')?.value==='two_lines');
      const font = page.getByRole('textbox',{name:'Font',exact:true});
      await font.fill('Menlo');
      await font.press('Tab');
      await page.waitForFunction(()=>__ws.records.prefs.get('terminal_font')?.value==='Menlo');
      await tab('General').click();
      await page.getByRole('button',{name:'Agents',exact:true}).click();
      const command = page.getByLabel('Command that starts Claude Code',{exact:true});
      await command.fill('EXAMPLE_MODE="two words" EMPTY= claude');
      assert.equal(await command.getAttribute('data-assignments'),'true');
      assert.equal(await command.getAttribute('title'),null);
      await command.press('Enter');
      await page.waitForFunction(()=>__ws.records.prefs.get('agent_commands')?.value?.some(row=>row.command==='EXAMPLE_MODE=•••• EMPTY=•••• claude'));
      assert.equal(await command.inputValue(),'EXAMPLE_MODE=•••• EMPTY=•••• claude');
      assert.equal(await page.locator('.sheet').evaluate(el=>el.textContent.includes('two words')),false);
      await command.press('Escape');
      await page.locator('.settings').waitFor({state:'detached'});
      assert.deepEqual(page.errors,[]);
    } finally { await page.context().close(); }
  }
}

async function main() {
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  // Chromium on both systems; WebKit, the Mac's engine, on the Mac.
  const tried = [];
  fs.mkdirSync(out,{recursive:true});
  try {
    for (const launcher of checkEngines()) {
      const name = launcher.name(), systems = name === 'chromium' ? ['mac', 'windows'] : ['mac'];
      ENGINE = name;
      const browser = await launcher.launch({headless: true});
      tried.push(name);
      try {
        for (const system of systems) {
          await sixSections(browser, server.url, system);
          await login(browser, server.url, system);
          await where(browser, server.url, system);
          await starts(browser, server.url, system);
        }

      } finally {
        await browser.close();
      }
    }
  } finally {
    await server.close();
  }
  console.log(failures.length ? `FAIL  ${failures.length} Settings checks` : `PASS  Settings rows and keyboard checks in ${tried.join(' and ')}. Pictures in ${out}`);
  // What the pages themselves reported is in no line above: say each once, with how often.
  const said = new Map();
  for (const f of failures.filter((f) => f.includes(': page: '))) said.set(f, (said.get(f) || 0) + 1);
  for (const [f, n] of [...said].slice(0, 40)) console.log(`FAIL  ${n} times: ${f.slice(0, 600)}`);
  process.exitCode = failures.length ? 1 : 0;
}
main().catch((e) => (console.error(e), process.exit(1)));
