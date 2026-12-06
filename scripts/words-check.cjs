// Settings' words (docs/trial-checklist.md, items 32 and 33, and the owner's judgement of Agents, 2026-11-22): a row of
// Settings is its label and its control or value, and no sentence of explanation stands in it. What a row means is said
// in the foot of the window, in one place of a fixed height, and only while the row has the pointer or the keyboard:
// empty at rest, the hint of the row pointed at, the hint of the row focused once the pointer is away, empty again.
// No label is one of the fragments the rows had before; no "·" is rendered anywhere in Settings or on the two sheets it
// opens; no agent has a ring in a row (the ring is for an agent's remaining usage, and no row has one); and none of the
// words a person does not use is anywhere in Settings or on the two sheets it opens, but in the core's own list of what
// is sent. On a Mac and on Windows, where nothing names a Mac's keys. This renders the workspace from
// ui/dist on fixture records, in the states that change a row's words: placing off, agreed, agreed again; speech on this
// machine in each of its states, and at a service; the update row in each of its states; a signed-out agent,
// the switches of Pi, every agent's row opened, and Appearance's controls. A row that only reports (no control) needs no hint.
// “Terminals first” (docs/rebuild-plan.md, 2026-11-28): nothing in Settings or on the project surface asks the person
// to take, agree, answer, keep or confirm before work goes on. Behaviour holds only the sentences told to every agent
// (no choice of how much agents ask, send off or stop), no start sentence ends in
// "Ask.", a part has one rail of eleven tools and no word keys, a challenge has no "Read answer back" and a package no
// "Agree to".
// usage: node scripts/words-check.cjs   (exit status 1 on a failure; ui/dist must be built)
const fs = require('node:fs');
const path = require('node:path');
const { serve, open } = require('./motion-pages.cjs');
const { scene, flow } = require('./instrument-fixtures.cjs');
const { projects } = require('./projects-fixtures.cjs');

/** The labels the rows had before, which did not read by themselves or did not name what the person decides. */
const OLD = ['Key to put a thought in', 'Delete finished thoughts after', 'Wait before an agent starts a thought', 'From any app', 'A sent thought starts', 'Placing', 'Return in a thought', 'Finished thoughts are kept', 'Tab at the top of the screen', 'Turned into text', 'Key',
  'Hold to talk', 'Sign-in', 'Name', 'Command', 'Font', 'Size', 'Line height', 'Bold text in bright colours', 'Keep text readable', 'Align52', 'Updates', 'Voice',
  'Thoughts and history', "A service's key", 'Looked', 'Where your agents have worked', 'Folders Align52 looks in', 'Workspace'];
/** Words a person does not use (the checklist's rule): placing may stay, its row says what it is. */
const WORDS = /\b(briefs?|briefed|harness|router|worktrees?|isolated?|cards?)\b/i;
const SECTIONS = ['thoughts', 'agents', 'models', 'projects', 'voice', 'appearance', 'terminal', 'about'];
const MB = 574_000_000;
/** Words of the asking build: the Behaviour choices that went with lead's decision 10, and the inbox. */
const GATES = /Needs you|needs you|When a task’s size is unclear|Show the plan first|Do the task and leave a note|Sending off work|Agents ask you|Agents never|When a build leaves its plan|Stop and wait|Before ending a running session|Count down 10 s|End at once|Build without asking/;
/** Assertions that hold once the named package of the realignment is joined (docs/build/zD.md, "Waits"). */

/** An agent's switch as the core words it, from its own source: what the row shows. */
function option(file, id) {
  const src = fs.readFileSync(path.resolve(__dirname, '..', file), 'utf8');
  const m = new RegExp(`id: "?${id}"?,\\s*name: "([^"]+)",\\s*allows: "((?:[^"\\\\]|\\\\\\n\\s*)+)"`).exec(src);
  if (!m) throw new Error(`no switch ${id} in ${file}`);
  return { id, name: m[1], allows: m[2].replace(/\\\n\s*/g, '') };
}

function states() {
  const busy = () => scene('busy');
  const agreed = () => flow(scene('normal'), 'plain');
  const speech = (s) => () => ({ ...scene('busy'), speech: { supported: true, have: 0, of: MB, error: null, ...s } });
  const update = (u) => () => ({ ...scene('busy'), update: u });
  const agents = () => {
    const r = scene('busy'), now = Date.now(), base = r.agents[0];
    const add = (o) => r.agents.push({ ...base, rev: 6, identity: null, version: '1.0.0', ...o });
    add({ id: 'pi', name: 'Pi', program: 'pi', options: [option('core/src/agents/pi.rs', 'PROJECT')] });
    add({ id: 'opencode', name: 'OpenCode', program: 'opencode', signed_in: false, checked: now - 3 * 864e5 });
    return r;
  };
  const tab = (display) => () => ({ ...scene('busy'), tab: { display, displays: [{ name: '\\\\.\\DISPLAY1', primary: true, width: 2560, height: 1440 }, { name: '\\\\.\\DISPLAY2', primary: false, width: 1920, height: 1080 }] } });
  return [
    ['models disconnected', busy, SECTIONS],
    ['models connected', () => {
      const r = scene('normal');
      r.prefs.push({id:'own_model',value:{address:'http://127.0.0.1:11434/v1',model:'qwen3:4b'},rev:1});
      return r;
    }, ['models','about','voice']],
    ...[['none', {}], ['part', { have: MB / 4 }], ['fetching', { model: 'fetching', have: MB / 3 }], ['failed', { model: 'failed', have: MB / 3, error: 'No network: the model could not be fetched' }], ['ready', { model: 'ready', have: MB }], ['unsupported', { supported: false }]]
      .map(([name, s]) => [`speech here ${name}`, speech({ model: 'none', ...s }), ['voice', 'about']]),
    ...[['off'], ['current', '1.3.0'], ['available', '1.3.0'], ['downloading', '1.3.0'], ['installing', '1.3.0'], ['failed', '1.3.0']]
      .map(([state, version]) => [`update ${state}`, update({ state, version, notes: '', percent: 40, why: 'GitHub could not be reached' }), ['about']]),
    // The person turned off asking by itself: never checked, checking once at their word, and found nothing newer.
    ...[['unknown'], ['looking'], ['current', '1.3.0'], ['available', '1.3.0']].map(([state, version]) => [`update ${state}, asking by itself off`, () => {
      const r = update({ state, version, notes: '', percent: 40, why: '' })();
      r.prefs = [...(r.prefs || []), { id: 'update_checks', rev: 9, value: false }];
      return r;
    }, ['about']]),
    ['agents of every kind', agents, ['agents']],
    // A project's details opened: where its agent works, with Git and without.
    ['a project\'s details', () => projects('settings'), ['projects']], ['a project\'s details, no Git', () => projects('settings'), ['projects']],
    ['finished thoughts kept 30 days, a key kept', () => { const r = flow(scene('busy'), 'plain'); r.prefs.push({ id: 'keep_days', rev: 9, value: 30 }, { id: 'hold', rev: 9, value: 0 }, { id: 'return_sends', rev: 9, value: false }); return r; }, ['thoughts', 'about', 'voice']],
    ['the capture key taken', () => ({ ...scene('busy'), capture: null }), ['thoughts']],
    // A copy that takes no keys from other apps (a review build): no recorder, and why.
    ['no keys from other apps', () => ({ ...scene('busy'), takes: false }), ['thoughts', 'voice']], ['Windows, no keys from other apps', () => ({ ...scene('busy'), takes: false }), ['thoughts'], 'windows'],
    // Opening at login, in each state the system can be in, and each copy that cannot.
    ...[{ state: 'off' }, { state: 'on' }, { state: 'approve' }, ...['review', 'check', 'unsigned'].map((why) => ({ state: 'unavailable', why }))]
      .map((login) => [`opening at login ${login.state}${login.why ? `, ${login.why}` : ''}`, () => ({ ...scene('busy'), login }), ['thoughts']]),
    ...[{ state: 'off' }, { state: 'on' }, { state: 'unavailable', why: 'uninstalled' }]
      .map((login) => [`Windows, opening at login ${login.state}`, () => ({ ...scene('busy'), login }), ['thoughts'], 'windows']),
    ['Windows, opening at login, no tab', () => ({ ...tab('off')(), login: { state: 'on' } }), ['thoughts'], 'windows'],
    ['Windows', busy, SECTIONS, 'windows'], ['Windows, the tab on Display 2', tab('\\\\.\\DISPLAY2'), ['thoughts'], 'windows'],
    ['Windows, no tab', tab('off'), ['thoughts'], 'windows'], ['Windows, the tab where last opened', tab('pointer'), ['thoughts'], 'windows'],
  ];
}

// In the page: every row of the section shown, as the rule reads it.
function rows() {
  const text = (e) => (e?.textContent ?? '').replace(/\s+/g, ' ').trim();
  return [...document.querySelectorAll('.set-pane .set')].map((r) => {
    const c = r.querySelector(':scope>.c');
    const controls = [...c.querySelectorAll('button, input, [role=radio], [role=switch], .rec')].filter((b) => !b.matches('.disc, .disc *'));
    // What stands in the row as a sentence of help (an error or a status is what wants the person, and stays).
    return { label: text(r.querySelector(':scope>.t')), help: [...c.querySelectorAll(':scope>.hint:not(.err):not([role=status])')].map(text), controls: controls.length,
      buttonsOnly: controls.every((b) => b.matches('.btn')), lines: [...r.querySelectorAll(':scope>.c .line .t')].map(text) };
  }).concat([...document.querySelectorAll('.set-pane>.list .line')].map((l) => ({ label: text(l.querySelector('.t')), help: [], controls: 1, buttonsOnly: false, line: true })));
}
/** In the page: where the pointer goes to be on row `i`, and the first control of it that takes the keyboard. */
function where(i) {
  const r = [...document.querySelectorAll('.set-pane .set')][i];
  r.scrollIntoView({ block: 'nearest' });
  const b = r.getBoundingClientRect();
  return { x: b.x + 6, y: b.y + b.height / 2, control: !!r.querySelector('.c :is(button, input):not(:disabled)') };
}
const focusRow = (i) => [...document.querySelectorAll('.set-pane .set')][i].querySelector('.c :is(button, input):not(:disabled)').focus();
/** In the page: the foot's hint, null where the window has none, and the height of its place. */
const footHint = () => { const h = document.querySelector('.sheet .sh-hint'); return h ? { text: h.textContent.trim(), height: h.offsetHeight } : null; };
// In the page: what a person reads in the sheet, and what a control says to a screen reader, but the core's list of
// what is sent and the instructions it gives a model.
function words() {
  const sheet = document.querySelector('.sheet');
  if (!sheet) return '';
  const copy = sheet.cloneNode(true);
  copy.querySelectorAll('.sends, .instr, datalist').forEach((e) => e.remove());
  const said = [...copy.querySelectorAll('[aria-label], [title], [placeholder]')].map((e) => [e.getAttribute('aria-label'), e.getAttribute('title'), e.getAttribute('placeholder')].filter(Boolean).join(' '));
  return `${copy.textContent} ${said.join(' ')}`.replace(/\s+/g, ' ');
}

async function main() {
  const engine = require('./check-browser.cjs');
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  let browser;
  const failures = new Set();
  let seen = 0, helped = 0, sheets = 0;
  try {
    browser = await engine.launch({ headless: true });
    const { visit } = require('./state-pictures.cjs');
    const agentMenu = await visit(browser,server.url,'agent-menu','many');
    try {
      const rows = await agentMenu.locator('.agent-list').innerText();
      if (!rows.includes('a terminal waits') || /needs you/i.test(rows)) failures.add('The agent menu must name the waiting terminal.');
    } finally { await agentMenu.context().close(); }
    for (const [state, records, sections, system] of states()) {
      const page = await open(browser, { label: 'workspace', records: records(), url: server.url, dpr: 1, system });
      for (const at of sections) {
        await page.evaluate((a) => ((window.__ws.ui.sheet = { kind: 'settings', at: a }), window.__motion.redraw()), at);
        await page.waitForTimeout(450);
        // Expanded agent rows and the agents folded away.
        if (at === 'agents' && state === 'agents of every kind') {
          await page.evaluate(() => [...document.querySelectorAll('.set-pane :is(.fold-l, .chev)')].forEach((b) => b.click()));
          await page.waitForTimeout(250);
        }
        if (state.startsWith("a project's details")) {
          const folders = await page.evaluate(() => window.__fake.records.projects.filter(p => p.open && p.kind === 'folder'));
          for (const p of folders) {
            await page.getByRole('button',{name:'Project',exact:true}).click();
            await page.getByRole('menuitemradio',{name:p.name,exact:true}).click();
            const choices = page.getByRole('radiogroup', {name:p.name + ' working folder'});
            if ((await choices.count() > 0) !== p.git) failures.add(`${state}: ${p.name} working folder choices differ from Git status`);
          }
        }
        const where_ = `${state}, ${at}`;
        const found = await page.evaluate(rows);
        if (!found.length) failures.add(`${where_}: no row`);
        await page.evaluate(() => document.activeElement?.blur());
        let rest = null;
        for (const [i, r] of found.entries()) {
          seen++;
          if (!r.label && !r.buttonsOnly) failures.add(`${where_}: a row has no label (${r.help[0] ?? 'and no help'})`);
          if (OLD.includes(r.label)) failures.add(`${where_}: "${r.label}" is one of the fragments the rows had before`);
          if (r.line) continue;
          for (const h of r.help) failures.add(`${where_}: a sentence of help stands in the row "${r.label}": "${h}"`);
          // The foot: empty at rest, the pointed row's hint, the focused row's hint with the pointer away, empty again.
          await page.mouse.move(2, 2);
          const none = await page.evaluate(footHint);
          if (!none) failures.add(`${where_}: no place for a hint in the foot of the window`);
          else if (none.text) failures.add(`${where_}: the foot says "${none.text}" at rest`);
          rest ??= none;
          const at = await page.evaluate(where, i);
          await page.mouse.move(at.x, at.y);
          const pointed = await page.evaluate(footHint);
          if (pointed?.text) {
            helped++;
            if (/·/.test(pointed.text)) failures.add(`${where_}: a "·" in the hint of "${r.label}"`);
            if (pointed.height !== rest?.height) failures.add(`${where_}: the foot changes height for the hint of "${r.label}" (${rest?.height} to ${pointed.height})`);
          }
          await page.mouse.move(2, 2);
          if ((await page.evaluate(footHint))?.text) failures.add(`${where_}: the hint of "${r.label}" stays after the pointer left`);
          if (at.control) {
            await page.evaluate(focusRow, i);
            const focused = await page.evaluate(footHint);
            if ((focused?.text ?? '') !== (pointed?.text ?? '')) failures.add(`${where_}: the foot says "${focused?.text}" for the keyboard on "${r.label}", "${pointed?.text}" for the pointer`);
            await page.evaluate(() => document.activeElement?.blur());
            if ((await page.evaluate(footHint))?.text) failures.add(`${where_}: the hint of "${r.label}" stays after the keyboard left`);
          }
        }
        const text = await page.evaluate(words);
        const wording = found.map(r => r.label).join('\n'), bad = WORDS.exec(wording);
        if (at === 'appearance' && !await page.getByRole('radiogroup', {name:'Text size',exact:true}).count())
          failures.add(where_ + ': missing Text size choice');
        if (at === 'appearance' && !await page.getByRole('radiogroup', {name:'Session rows',exact:true}).count())
          failures.add(where_ + ': missing Session rows choice');
        const gate = GATES.exec(text);
        if (gate) failures.add(`${where_}: "${gate[0]}" in Settings`);
        if (/·/.test(text)) failures.add(`${where_}: a "·" in Settings (…${text.slice(Math.max(0, text.indexOf('·') - 40), text.indexOf('·') + 40)}…)`);
        if (await page.evaluate(() => document.querySelectorAll('.set-pane .ring-o').length)) failures.add(`${where_}: a ring in a row of Settings`);
        if (bad) failures.add(`${where_}: "${bad[0]}" in Settings (…${wording.slice(Math.max(0, bad.index - 60), bad.index + 40)}…)`);
        if (system === 'windows') {
          const mac = /[⌘⌥⌃]|\bthis Mac\b|\bmacOS\b|\bReturn\b/.exec(text);
          if (mac) failures.add(`${where_}: Windows is told "${mac[0]}" (…${text.slice(Math.max(0, mac.index - 60), mac.index + 40)}…)`);
        } else {
          const win = /\bCtrl\+|\bthis PC\b|\bEnter key\b/.exec(text);
          if (win) failures.add(`${where_}: a Mac is told "${win[0]}"`);
        }
      }
      // The sheet Settings opens for a speech service.
      if (state.startsWith('models ')) {
        await page.evaluate(() => ((window.__ws.ui.sheet = { kind: 'speech' }), window.__motion.redraw()));
        await page.waitForTimeout(450);
        sheets++;
        const text = await page.locator('.terms .set>.t').allTextContents(), bad = WORDS.exec(text.join('\n'));
        if (bad) failures.add(`${state}, the speech sheet: "${bad[0]}" (…${text.slice(Math.max(0, bad.index - 60), bad.index + 40)}…)`);
      }
      for (const e of page.errors) failures.add(`${state}: page: ${e}`);
      await page.context().close();
    }
  } finally {
    await browser?.close();
    await server.close();
  }
  for (const f of failures) console.log('FAIL  ' + f);
  console.log(failures.size ? `FAIL  Settings' words: ${failures.size} rows or words outside the rule`
    : `PASS  ${seen} rows of Settings in ${states().length} states, on a Mac and on Windows: each with a label that is none of the ${OLD.length} fragments it replaced and no sentence in it, ${helped} hints that the foot says only while their row has the pointer or the keyboard, no "·" and no ring, and none of the words a person does not use, here or on ${sheets} sheets it opens`);
  process.exitCode = failures.size ? 1 : 0;
}
main().catch((e) => (console.error(e), process.exit(1)));
