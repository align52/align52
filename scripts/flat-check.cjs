// The surface drivers visit real entries, editors and panes. Audit those same
// checkpoints, including scrolled content. A floating popover paints in the
// top layer and starts a new ancestry there.
const { temporaryFolder } = require('./test-folder.cjs');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { finishMotion, waitState } = require('./certain.cjs');

function inspect() {
  // Exemptions: keys and chips (a pressable card is still a card), pictures
  // and their pixels, the window frame, and the terminal's own screen.
  const keys =
    'button,kbd,[role=switch],.surface-chip,.plan-status';
  const pictures = 'img,video,canvas,iframe,svg,.ring-o,.sw,.st,.brand,.plan-mark';
  const frame = '.win,.main,.side,.bar,.rail,.deck,.pane,.surface,.tabs,.tabw,.scrim,.pb-port.kit-ground';
  const root = document.querySelector('dialog[open],[role=dialog]') || document.body;
  const boxes = new Set(),
    nested = [];
  const name = (el) => el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : '');
  const ink = (color) => color !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(color);
  const hasEdge = (s) => ['Top','Right','Bottom','Left'].every(side =>
    parseFloat(s['border' + side + 'Width']) > 0 && ink(s['border' + side + 'Color'])) ||
    /0px 0px 0px [1-9][\d.]*px/.test(s.boxShadow);
  const all = [root, ...root.querySelectorAll('*')];
  for (const el of all) {
    if (!(el instanceof HTMLElement) || el.closest('.xterm,[hidden],[inert]') || !el.getClientRects().length)
      continue;
    const s = getComputedStyle(el);
    if (s.visibility !== 'visible' || +s.opacity === 0) continue;
    const edged = hasEdge(s);
    if (el.matches('kbd')) {
      const key = el.closest('button,[role=button]');
      if (key && hasEdge(getComputedStyle(key)) && (edged || ink(s.backgroundColor) || s.backgroundImage !== 'none'))
        nested.push([name(key), name(el)]);
    }
    // An editable field is a control. Only accept the approved tint, corner and one inset edge.
    const alpha = /^rgba\(255, 255, 255, ([\d.]+)\)$/.exec(s.backgroundColor);
    const writing = el.matches('textarea,input,.find,.reply') &&
      parseFloat(s.borderTopLeftRadius) === 3 && parseFloat(s.borderBottomLeftRadius) === 0 &&
      alpha && [0.045,0.06].some(value => Math.abs(Number(alpha[1])-value)<0.004) &&
      s.boxShadow.split('inset').length === 2 && s.boxShadow.includes('0px -1px 0px 0px') &&
      s.outlineStyle === 'none';
    const commandField = el.matches('input.ag-cmd') && s.boxShadow === 'none' && s.outlineStyle === 'none' &&
      ['Top','Left','Right'].every(side => parseFloat(s['border'+side+'Width']) === 0) &&
      parseFloat(s.borderBottomWidth) === 1 && parseFloat(s.borderBottomLeftRadius) === 0;
    const kitPart = el.matches('.kit-maker-tile,.kit-miniature,.kit-tile-face,.kit-thumb,.kit-frame-page,.kit-token,.pb-cell,.kit-field,.kit-sketch-paper') ||
      (el.matches('.kit-selection,.drawing-bar,.kit-sketch-edits') && el.closest('.pb-workspace'));
    // A segmented control is one pressable choice split into mutually exclusive keys.
    const segmented = el.matches('[role=group][aria-label],[role=radiogroup]') && el.children.length > 1 &&
      [...el.children].every(key => key.matches('button[aria-pressed],button[role=radio][aria-checked]')) &&
      el.querySelectorAll(':scope > button[aria-pressed=true],:scope > button[aria-checked=true]').length === 1;
    if (segmented || kitPart || writing || commandField || el.closest(keys) || el.closest(pictures) || el.matches(frame)) continue;
    const fill = ink(s.backgroundColor) || s.backgroundImage !== 'none';
    const rounded = ['TopLeft', 'TopRight', 'BottomLeft', 'BottomRight'].some(
      (k) => parseFloat(s['border' + k + 'Radius']) > 0,
    );
    // A solid inset underline is a hairline. A drop shadow or inset frame is a box.
    const underline = /^rgba?\([^)]+\) 0px -?[12]px 0px 0px(?: inset)?$/.test(s.boxShadow);
    if (!(
      edged ||
      (fill && rounded) ||
      (s.boxShadow !== 'none' && !underline) ||
      (fill && el.matches('.face-art')) ||
      el.matches('[role=dialog]')
    ))
      continue;
    boxes.add(el);
    if (edged && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && parseFloat(s.outlineOffset) >= 0)
      nested.push([name(el), 'second selection frame']);
    for (let p = el; p !== root && p.parentElement && !p.matches(':popover-open');) {
      p = p.parentElement;
      if (boxes.has(p)) {
        nested.push([name(p), name(el)]);
        break;
      }
    }
  }
  // Count resting keys only where a person can see the key in the window.
  const buttons = [...root.querySelectorAll('button')].filter((el) => {
    const r = el.getBoundingClientRect();
    if (
      !r.width ||
      !r.height ||
      el.disabled ||
      el.closest('[inert]') ||
      getComputedStyle(el).visibility !== 'visible'
    )
      return false;
    for (let p = el; p; p = p.parentElement) if (+getComputedStyle(p).opacity === 0) return false;
    const x = Math.min(innerWidth, r.right) - Math.max(0, r.left);
    const y = Math.min(innerHeight, r.bottom) - Math.max(0, r.top);
    return x > 0 && y > 0;
  });
  return { nested, buttons: buttons.map((b) => b.getAttribute('aria-label') || b.title || b.textContent.trim()) };
}

async function checkpoint(page, name) {
  if (!process.env.ALIGN52_FLAT_LOG) return;
  const engine = page.context().browser().browserType().name();
  const width = page.viewportSize().width;
  const write = async (size) => {
    const result = await page.evaluate(inspect);
    fs.appendFileSync(process.env.ALIGN52_FLAT_LOG, JSON.stringify({ engine, name, size, ...result }) + '\n');
    const folder = process.env.ALIGN52_FLAT_PICTURES;
    if (folder) {
      const out = path.join(folder, engine, size);
      fs.mkdirSync(out, { recursive: true });
      await page.screenshot({ path: path.join(out, name + '.png'), scale: 'css', animations: 'disabled' });
    }
  };
  await write('window');
  if (process.env.ALIGN52_FLAT_NARROW && width > 600) {
    // Constrain the actual pane without asking the multiplexer to fold its tabs
    // into a new window arrangement. The active terminal and its pad stay paired.
    const constraint = await page.addStyleTag({
      content:
        '.pane,.welcome,.sheet,.result-pane {max-width:480px!important}',
    });
    try {
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await write('narrow');
    } finally {
      await constraint.evaluate((el) => el.remove());
      // The board's ResizeObserver restores the camera on the next layout.
      // Return the original pane to the interaction that follows the audit.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    }
  }
}

function sheetStates(ids) {
  return [
    ...['general', 'agents', 'projects', 'environments', 'appearance', 'voice'].map(
      (at) => ({ kind: 'settings', at }),
    ),
    ...[
      'capture',
      'move',
      'session',
      'settle',
      'speech',
    ].map((kind) => ({
      kind,
      ...ids,
    })),
  ];
}

async function sheets() {
  const { open, serve, scene } = require('./motion-pages.cjs');
  const server = await serve(path.join(__dirname, '../ui/dist'));
  const browser = await require('./check-browser.cjs').launch();
  try {
    const records = scene('busy');
    const terminal = records.terminals[0],
      project = records.projects.find((p) => p.id === terminal.project_id);
    project.name = 'Tea card';
    project.folder = '/Users/example/projects/Tea card';
    records.prefs.push({ id: 'agent', value: 'claude', rev: 1 });
    const page = await open(browser, {
      label: 'workspace',
      records,
      url: server.url,
      viewport: { width: 1200, height: 760 },
      dpr: 1,
    });
    await page.waitForFunction(() => window.__ws?.ui.ready);
    await page.evaluate((id) => __ws.focusSession(id), terminal.id);
    await page.locator('.xterm-helper-textarea:visible').first().focus();
    await page.mouse.move(0, 0);
    await page.evaluate(() => __ws.command('focus'));
    await page.waitForFunction(
      () => document.querySelectorAll('.pane:not([hidden]) .xterm-helper-textarea').length > 0,
    );
    await checkpoint(page, 'terminal-no-composer-after');
    await page.evaluate(() => __ws.command('focus'));
    const ids = await page.evaluate(() => ({
      project: [...__ws.records.projects.keys()][0],
      id: [...__ws.records.terminals.keys()][0],
      thought:
        [...__ws.records.thoughts.values()].find((t) => t.workdir)?.id || [...__ws.records.thoughts.keys()][0],
      session: [...__ws.records.sessions.keys()][0],
      question: [...__ws.records.questions.keys()][0],
    }));
    await page.evaluate(() => __ws.open({ kind: 'settings', at: 'general' }));
    await page.getByRole('button', { name: 'Show welcome again' }).click();
    for (const step of ['projects', 'agents', 'voice']) {
      await page.locator('.wc').waitFor();
      await finishMotion(page.locator('.wc'));
      await checkpoint(page, 'welcome-' + step);
      await page.locator('.wc-skip').click();
    }
    await page.evaluate((id) => __ws.focusSession(id), terminal.id);
    const list = sheetStates(ids);
    for (const sheet of list) {
      if (sheet.kind === 'capture') {
        await page.locator('.newt').click();
        const sessionSheet = page.locator('#session-sheet');
        await sessionSheet.waitFor();
        await checkpoint(page, 'new-session');
        await sessionSheet.getByRole('button', { name: 'Project', exact: true }).click();
        await checkpoint(page, 'new-session-projects');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await sessionSheet.waitFor({ state: 'detached' });
        continue;
      }
      await page.evaluate(s => __ws.open(s.kind === 'session' ? { ...s, id: s.session } : s),sheet);
      await page.locator('.sheet').waitFor();
      await waitState(page, '.sheet', 'data-sheet-state', 'open');
      await finishMotion(page.locator('.sheet'));
      await checkpoint(
        page,
        sheet.at
          ? 'settings-' + sheet.at + '-after'
          : 'sheet-' + sheet.kind,
      );
      if (sheet.at === 'agents') {
        await page.locator('.agent-entry .fold-detail[aria-expanded=false]').first().click();
        await checkpoint(page, 'settings-agent-details');
      }
      await page.evaluate(() => __ws.dismiss());
    }
  } finally {
    await browser.close();
    server.close();
  }
}

function suite() {
  const dir = temporaryFolder(path.join(os.tmpdir(), 'flat-check-'));
  const log = process.env.ALIGN52_FLAT_LOG || path.join(dir, 'boxes.jsonl');
  // Only records produced by this invocation belong to its verdict.
  const offset = fs.existsSync(log) ? fs.statSync(log).size : 0;
  try {
    const env = { ...process.env, ALIGN52_FLAT_LOG: log, ALIGN52_FLAT_NARROW: '1' };
    for (const browser of require('./check-engines.cjs')()) {
      const engine = browser.name();
      const drivers = [['flat-check','--sheets'], ['page-board-check']];
      const driverLimitSec = Number(process.env.ALIGN52_FLAT_DRIVER_TIMEOUT || 600);
      for (const [file, ...args] of drivers) {
        const driverLabel = `flat-check/${file}${engine === 'webkit' ? ' --webkit' : ''}`;
        console.log(`START ${driverLabel} (limit ${driverLimitSec}s)`);
        const t0 = Date.now();
        try {
          execFileSync(
            process.execPath,
            [path.join(__dirname, file + '.cjs'), ...args, ...(engine === 'webkit' ? ['--webkit'] : [])],
            { env, stdio: 'inherit', timeout: driverLimitSec * 1000 },
          );
        } catch (err) {
          const secs = Math.round((Date.now() - t0) / 1000);
          if (err && err.code === 'ETIMEDOUT') {
            throw new Error(`TIMEOUT: ${driverLabel} exceeded ${driverLimitSec}s limit (stopped after ${secs}s)`);
          }
          throw err;
        }
        console.log(`PASS ${driverLabel} (${Math.round((Date.now() - t0) / 1000)}s)`);
      }
    }
    const rows = fs.readFileSync(log).subarray(offset).toString('utf8').trim().split('\n').map(JSON.parse);
    const failed = rows.filter((r) => r.nested.length);
    if (failed.length)
      throw Error(
        failed.map((r) => r.engine + ' ' + r.name + ' ' + r.size + ': ' + JSON.stringify(r.nested)).join('\n'),
      );
    console.log(rows.length + ' flat surface checks passed.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
module.exports = { checkpoint, inspect, sheetStates };
if (require.main === module)
  Promise.resolve()
    .then(() => (process.argv.includes('--sheets') ? sheets() : suite()))
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    });
