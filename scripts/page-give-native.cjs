// The passive debug Review host, its fixture service and a fresh project.
// node scripts/page-give-native.cjs <photograph directory>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { reviewProject } = require('./fixtures/review-project.cjs');
const { reviewWindow, until } = require('./fixtures/review-window.cjs');
const read = (file) => fs.existsSync(file) && fs.readFileSync(file, 'utf8');
const readWhen = (file, test) =>
  until(path.basename(file), () => {
    const s = read(file);
    return s && test(s) && s;
  });
const page = `<!doctype html><meta charset="utf-8"><title>Lap pace</title><style>
body{padding:5%;background:#eef1e6;color:#184441;font:24px system-ui}h1{font:2.5em Georgia}
</style><main><small>Pool session</small><h1>Lap pace</h1><p id="split">Ready at the wall</p></main>
<script>document.querySelector('#split').textContent='47 seconds per length';
let parentClosed=false;try{parent.document.title}catch{parentClosed=true}
parent.postMessage({pageFixture:{split:document.querySelector('#split').textContent,
origin:self.origin, parentClosed, bridge:!!(window.__TAURI_INTERNALS__ || window.webkit?.messageHandlers?.ipc)}},'*');
</script>`;
async function main() {
  assert.equal(process.platform, 'darwin');
  const output = path.resolve(process.argv[2] || 'output/native-proof');
  fs.mkdirSync(output, { recursive: true });
  const f = await reviewProject(output);
  let host = reviewWindow(f);
  const marker = (name) => path.join(f.home, name);
  const q = host.q,
    b = host.button;
  const has = (expr, label) => host.has(expr, label);
  const click = (expr) => host.click(expr);
  const key = (name) => click(b(name));
  const js = (code) => host.js(code);
  const tile = (name) => '[data-board-key="' + name + '"]';
  const face = (name) => q(tile(name) + ' .kit-tile');
  const board = () => has(q('.pb-port'));
  const boardTab = () => click(q('.project-tab .tab'));
  let project;
  const pages = async () => (await f.core.rpc('pages.list', { project_id: project })).pages;
  const stored = async (name) => (await pages()).find((p) => p.name === name);
  const content = async (name) =>
    Buffer.from(
      (await f.core.rpc('pages.content', { project_id: project, name, offset: 0 })).bytes,
    ).toString();
  const pass = (name) => console.log('PASS ' + name);
  const layout = () =>
    js(
      'Object.fromEntries([...document.querySelectorAll("[data-board-key]")].map(e=>[e.dataset.boardKey,[e.offsetLeft,e.offsetTop]]))',
    );
  const give = async () => {
    await click(face('lap-pace'));
    await key('Send to agent');
    await has(q('dialog.kit-compose[open]'));
  };
  try {
    await host.ready();
    assert.deepEqual(fs.readdirSync(f.root), []);
    await key('New project');
    await board();
    project = await js('__ws.current().project');
    assert.equal(await js('__ws.records.projects.get(__ws.current().project).folder'), f.root);
    assert.deepEqual(await layout(), {});
    assert.deepEqual(await pages(), []);
    // Occluded WebKit can pause entrances. Use the real Still preference for the photographs.
    await f.core.rpc('put', { c: 'prefs', id: 'motion_ambient', patch: 'still' });
    await has('document.documentElement.dataset.effects==="still"');
    await host.photo('01-empty-board');
    pass('01 empty board');

    fs.writeFileSync(path.join(f.root, 'pace.html'), page);
    await f.core.rpc('agents.detect', { agents: ['pi'], unchecked: false });
    await f.core.rpc('thought.capture', {
      id: await js('__ws.uuid7()'),
      project_id: project,
      agent: 'pi',
      source: 'typed',
      text: '',
      strokes: [],
    });
    await readWhen(marker('shown'), (s) => s.includes('Showed lap-pace as a draft'));
    await boardTab();
    await has(q(tile('lap-pace') + ' .kit-tile[data-state=draft]'));
    const draft = await stored('lap-pace');
    assert.equal(draft.maker.agent, 'pi');
    assert.ok(draft.maker.session);
    fs.writeFileSync(marker('build-page'), '');
    await readWhen(marker('built'), (s) => s.includes('Built lap-pace'));
    await has(q(tile('lap-pace') + ' .kit-tile[data-state=truth]'));
    assert.equal((await stored('lap-pace')).state, 'truth');
    await has(
      face('lap-pace') +
        '.getBoundingClientRect().left > ' +
        q('.pb-tools') +
        '.getBoundingClientRect().right',
      'first tile clear of tools',
    );
    await host.photo('02-agent-truth');
    pass('02 fixture CLI draft and truth');

    await click(face('lap-pace'));
    const actions = q('[aria-label="Selection actions"]');
    await has(actions);
    const [t, k] = await js(
      '[' + face('lap-pace') + ',' + actions + '].map(e=>e.getBoundingClientRect().toJSON())',
    );
    assert.ok(
      Math.min(Math.abs(k.top - t.bottom - 6), Math.abs(t.top - k.bottom - 6)) <= 2,
      JSON.stringify({ t, k }),
    );
    await key('Send to agent');
    await host.fill('.kit-compose textarea', 'Keep the lap counter visible');
    await key('Destination');
    const choices = '[...document.querySelectorAll("[role=menuitemradio]")]';
    const pi =
      choices + '.find(e=>e.querySelector("[data-maker=pi]") && !e.textContent.includes("New session"))';
    await host.reachable(pi);
    await click(pi);
    await key('Send to Pi');
    assert.equal(read(marker('prompt-folder')), f.root);
    const selected = read(marker('publisher')),
      first = marker('lines-' + selected);
    const line = 'lap-pace: Keep the lap counter visible\n';
    assert.equal(await readWhen(first, Boolean), line);
    await has('__ws.current()?.id && !__ws.current()?.projectTab');
    // Keep the earlier proof of a new destination, an empty note and one
    // bracketed paste submitted at a working prompt.
    await boardTab();
    await give();
    await key('Destination');
    await click(
      choices + '.find(e=>e.querySelector("[data-maker=pi]") && e.textContent.includes("New session"))',
    );
    await key('Start Pi and send');
    const second = await until('second PTY line', () =>
      fs.readdirSync(f.home).find((n) => n.startsWith('lines-') && n !== 'lines-' + selected),
    );
    assert.equal(read(marker(second)), 'lap-pace\n');
    await has('__ws.engines.get(__ws.current()?.id)?.term.modes.bracketedPasteMode');
    await boardTab();
    await give();
    await host.fill('.kit-compose textarea', 'Show the next split');
    await key('Destination');
    const working = choices + '.find(e=>e.textContent.includes("working"))';
    await host.reachable(working);
    assert.equal(
      await js(
        choices +
          '.filter(e=>e.querySelector("[data-maker=pi]") && !e.textContent.includes("New session")).length',
      ),
      2,
    );
    await host.photo('03-session-destination');
    await click(working);
    await key('Send to Pi');
    assert.equal(
      await readWhen(marker(second.replace('lines-', 'raw-')), (s) => s.endsWith('\r')),
      '\x1b[200~lap-pace: Show the next split\x1b[201~\r',
    );
    assert.equal(read(first), line);
    pass('03 selection, compose, existing and new terminals');
    await boardTab();

    await key('Write');
    await js(
      `(()=>{const e=document.querySelector('.pb-port'),r=e.getBoundingClientRect();e.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0,clientX:r.x+r.width*.61,clientY:r.y+r.height*.30}));})()`,
    );
    const words = 'Between sets\nKeep the rest clock visible.';
    const note = q('.pb-note[data-note-id="between-sets"]');
    const notes = async () => (await f.core.rpc('pages.list', { project_id: project })).notes;
    await has(q('.pb-note-text[role=textbox]'));
    await js(
      `(()=>{const e=${q('.pb-note-text[role=textbox]')};e.focus();document.execCommand('insertText',false,'Between sets');
      document.execCommand('insertParagraph');document.execCommand('insertText',false,'Keep the rest clock visible.');
      e.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));})()`,
    );
    await has(note);
    assert.equal((await notes()).find((n) => n.id === 'between-sets').text, words);
    await js(`(()=>{const e=${note},r=e.getBoundingClientRect();
      for(const type of ['pointerdown','pointerup']) e.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,clientX:r.x+12,clientY:r.y+12}));})()`);
    await key('Move to idea bin');
    await has('!' + note);
    assert.ok((await notes()).find((n) => n.id === 'between-sets').binned);
    await has(b('Bring back'));
    await host.photo('04-bring-back');
    await key('Bring back');
    await has(note);
    assert.equal((await notes()).find((n) => n.id === 'between-sets').binned ?? null, null);
    pass('04 in-place note deleted and restored');

    await js(`(()=>{const e=document.querySelector('.pb-port'),r=e.getBoundingClientRect();
      for(const type of ['pointerdown','pointerup']) e.dispatchEvent(new PointerEvent(type,{bubbles:true,button:0,clientX:r.x+r.width*.22,clientY:r.y+r.height*.66}));})()`);
    await key('Draw');
    await host.fill('[aria-label="Sketch name"]', 'Lap rhythm');
    const ink = q('[aria-label="Drawing canvas"]');
    const r = await js(ink + '.getBoundingClientRect().toJSON()');
    const points = [
      [0.1, 0.62],
      [0.2, 0.56],
      [0.28, 0.25],
      [0.38, 0.22],
      [0.48, 0.61],
      [0.57, 0.57],
      [0.66, 0.25],
      [0.78, 0.24],
      [0.89, 0.59],
      [0.9, 0.59],
    ];
    await js(
      '(()=>{window.fixtureInk=[];const e=' +
        ink +
        ';for(const name of ["pointerdown","pointermove","pointerup"])e.addEventListener(name,v=>fixtureInk.push([name,v.isTrusted,v.clientX,v.clientY]))})()',
    );
    const mark = q('[aria-label="Drawing canvas"] path[data-mark]') + '?.getAttribute("d")';
    for (const [i, [x, y]] of points.entries()) {
      const before = (await js(mark)) ?? null;
      const step = i === 0 ? 'down' : i === points.length - 1 ? 'up' : 'drag';
      host.send('workspace-pointer ' + JSON.stringify([step, r.x + r.width * x, r.y + r.height * y]));
      if (step !== 'up') await has('(' + mark + ' ?? null)!==' + JSON.stringify(before), 'ink at point ' + i);
    }
    await has('window.fixtureInk.at(-1)?.[0]==="pointerup"');
    assert.equal(await js('window.fixtureInk.length'), points.length);
    assert.equal(await js('window.fixtureInk.every(e=>e[1])'), true);
    await key('Save sketch');
    await has(face('lap-rhythm'));
    assert.match(await content('lap-rhythm'), /<path[^>]+d="[^"]*Q/);
    const drawnBoard = await layout();
    await host.photo('05-saved-sketch');
    pass('05 saved stroke');

    await js(face('lap-pace') + '.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}))');
    await has(q('.person-still iframe'));
    await key('Run page');
    const live = await host.event('page-fixture');
    assert.deepEqual(live.result, {
      split: '47 seconds per length',
      origin: 'null',
      parentClosed: true,
      bridge: false,
    });
    await host.photo('06-running-page');
    await key('Return to still');
    await host.event('page-fixture-disposed');
    await click(q('.tabw.page-tab.on > button.x'));
    await board();
    pass('06 closed native page');

    const viewSwitch = '[aria-label="Project view"]';
    await click(q(viewSwitch + ' button:last-child'));
    await has(q(viewSwitch + ' button:last-child[aria-pressed=true]'));
    // The Statistics tab opens on the month and steps to the week.
    const now = new Date();
    const monthDays = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    await has(q('.st-stacks[data-columns="' + monthDays + '"]'));
    await host.photo('07-statistics-month');
    await key('Week');
    await has(q('.st-stacks[data-columns="7"]'));
    await click(q(viewSwitch + ' [aria-label=Board]'));
    await board();
    pass('07 week, month and board');

    host.send('menu settings');
    await click('[...document.querySelectorAll("[role=tab]")].find(e=>e.textContent.startsWith("Projects"))');
    const group = '[aria-label="Agents and the board"][role=radiogroup]';
    await has(q(group + ' [aria-checked=true]'));
    assert.equal(await js(q(group + ' [aria-checked=true]') + '.textContent'), 'Mention');
    const instructions = path.join(f.root, 'AGENTS.md'),
      original = read(instructions);
    assert.match(original, /<!-- align52:project -->/);
    const personal = '# Pool conventions\n\n';
    fs.writeFileSync(instructions, personal + original);
    await key('Off');
    await until('managed block removed', () => read(instructions)?.trim() === personal.trim());
    await key('Remind');
    await readWhen(
      instructions,
      (s) =>
        s.includes('<!-- align52:project -->') && s.includes('align52 show') && s.startsWith(personal.trim()),
    );
    await has(q(group + ' [aria-checked=true]') + '.textContent==="Remind"');
    await host.photo('08-project-settings');
    pass('08 managed project instructions');
    await host.fill('[aria-label="Dev server command"]', '"$HOME/node" serve.cjs');
    await key('Save dev server settings');
    await has('!(' + b('Save dev server settings') + ')');
    await click(q('.sheet button[title=Close]'));
    await has('!' + q('.sheet'));
    fs.writeFileSync(
      path.join(f.root, 'serve.cjs'),
      `const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const server = http.createServer((req,res) => {
  if(req.url === '/painted') { fs.writeFileSync(path.join(process.env.HOME,'preview-painted'),'Pool splits'); res.end(); return; }
  res.setHeader('content-type','text/html'); res.end('<body style="background:#edf1e8;color:#184441;padding:7%;font:24px system-ui"><small>Training log</small><h1>Pool splits</h1><p>Six lengths at 47 seconds.</p><script>if(document.querySelector("h1").textContent==="Pool splits") fetch("/painted")</script>');
});
server.listen(0,'127.0.0.1',()=>console.log('Local: http://127.0.0.1:'+server.address().port+'/'));
setTimeout(()=>process.exit(),45000);
`,
    );
    await key('Start dev server');
    await has(b('Open preview'));
    await key('Open preview');
    await has(q('[aria-label="Running dev server"]'));
    await readWhen(marker('preview-painted'), (s) => s === 'Pool splits');
    await host.photo('09-dev-preview');
    await key('Close preview');
    await boardTab();
    await board();
    pass('09 announced server rendered in preview');

    const before = await layout(),
      data = await pages();
    assert.deepEqual(Object.keys(before).sort(), ['between-sets', 'lap-pace', 'lap-rhythm']);
    assert.deepEqual(before, drawnBoard, 'returning from the terminal preserves every tile');
    assert.ok(data.filter((p) => p.place).length >= 2);
    await host.close();
    host = reviewWindow(f);
    await host.ready();
    await board();
    await has('document.querySelectorAll("[data-board-key]").length===3');
    assert.deepEqual(await layout(), before);
    assert.deepEqual(await pages(), data);
    await host.photo('10-restarted-board');
    pass('10 restarted Review retained the board and placements');
  } catch (error) {
    try {
      console.error('Review workspace:', await js('document.body.innerText.slice(-1800)'));
    } catch {}
    throw error;
  } finally {
    try {
      await host.close();
    } finally {
      await f.core.close();
    }
  }
}
const deadline = setTimeout(() => {
  console.error('Native proof deadline');
  process.exit(1);
}, 180000);
main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => clearTimeout(deadline));
