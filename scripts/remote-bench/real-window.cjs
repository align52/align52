// The compiled workspace in an offscreen WebKit process. Only Tauri IPC and
// laptop OS services are fixtures. The primary page link carries real core frames.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const readline = require('node:readline');
const {confirmTrust,trustQuestion,quotedPrompt} = require('./folder-trust.cjs');
const { webkit } = require('playwright');
const { serve, open, workspaceReady } = require('../motion-pages.cjs');
const target = '019a8b6c-7d10-7000-8000-000000000305';
const alias = process.env.A52RT_SSH_HOST;
if (!alias) throw Error("Set A52RT_SSH_HOST to the test machine’s SSH alias.");
const root = path.resolve(__dirname, '../..');
const [socketPath, project, mode, agent] = process.argv.slice(2);

function connectRuntime(target) {
  const handlers = new Map(),
    callbacks = new Map();
  let active;
  window.receiveRealBytes = ({ generation, bytes }) => {
    const link = handlers.get(generation);
    if (!link) return;
    callbacks.get(link.id)({
      index: link.index++,
      message: {
        target,
        generation,
        connection: generation,
        sequence: link.index,
        bytes: Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0)),
      },
    });
  };
  function wrap(api) {
    const transform = api.transformCallback.bind(api),
      invoke = api.invoke.bind(api);
    api.transformCallback = (fn, ...rest) => {
      const id = transform(fn, ...rest);
      callbacks.set(id, fn);
      return id;
    };
    api.invoke = async (name, args, opts) => {
      if (name === 'bridge_open' && !args.secondary) {
        active = args.generation || 1;
        handlers.set(active, { id: args.frames.id, index: 0 });
        return window.dialReal(active);
      }
      if (name === 'bridge_send' && !opts?.headers?.['x-align52-secondary'])
        return window.sendReal(active, btoa(Array.from(args, (b) => String.fromCharCode(b)).join('')));
      if (name === 'bridge_received') return;
      return invoke(name, args, opts);
    };
    return api;
  }
  let api = window.__TAURI_INTERNALS__;
  if (api) wrap(api);
  else
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      get: () => api,
      set: (v) => {
        api = wrap(v);
      },
    });
}

// A fresh Claude project defaults to “No, exit”. Select and confirm only the
// named folder-trust option. Leave every other startup and permission gate intact.
async function observeAgent(page, scope) {
  const deadline = Date.now() + 85000;
  let trust = 'initial';
  try {
    while (true) {
      const handle = await page.waitForFunction(({agent, project, trust}) => {
        const s = [...__ws.records.sessions.values()].find(s => s.agent === agent && s.project_id === project);
        if (!s?.terminal_id) {
          if (window.agentVisit.terminal) return 'agent session closed';
          return;
        }
        const seen = window.agentVisit;
        if (seen.marked && seen.idle && [...__ws.records.results.values()]
          .some(r => r.session_id === s.id && r.kind === 'answer' && r.summary.trim() === 'ready'))
          return 'answered';
        const eng = __ws.engines.get(s.terminal_id);
        if (!eng?.attached) return;
        const buf = eng.term.buffer.active;
        const lines = Array.from({length: eng.term.rows}, (_, i) =>
          buf.getLine(buf.viewportY + i)?.translateToString(true) || '');
        const text = lines.join(' ');
        if (text.includes('ALIGN52_TOKEN is invalid')) return 'hook reported invalid session token';
        if (text.includes('ALIGN52_TOKEN is missing')) return 'hook reported missing session token';
        if (/hooks need review/i.test(text)) return 'Codex requested hook review';
        if (agent !== 'claude') return;
        // Claude discovers the project permissions and hooks asynchronously
        // and resets the default selection when those disclosures appear.
        if (!/this folder.{0,80}permissions/i.test(text) || !/this folder.{0,80}hooks/i.test(text)) return;
        if (![...__ws.records.questions.values()].some(q => q.session_id === s.id && q.state === 'open' &&
            q.reply_via === 'terminal' && q.prompt === 'Claude Code is asking whether to trust this folder')) return;
        const frame = lines.map(l => l.trim()).filter(Boolean).join('\n');
        if (window.trustFrame?.text !== frame) {
          window.trustFrame = {text:frame, since:performance.now()};
          return;
        }
        if (performance.now() - window.trustFrame.since < 1500) return;
        // A redraw can leave the old menu in scrollback. Use the last pair of
        // choices together with its own selection indicator.
        const choices = lines.map(l => l.trim()).filter(l => /^(?:❯\s+)?(?:No, exit|Yes, I trust this folder)$/.test(l)).slice(-2);
        if (choices.length !== 2) return;
        if (choices.some(l => /^❯\s+Yes/.test(l)) && trust !== 'confirmed') return 'confirm';
        if (trust !== 'confirmed' && choices.some(l => /^❯\s+No/.test(l))) return choices[0].startsWith('❯') ? 'down' : 'up';
      }, {...scope, trust}, {timeout: Math.max(1, deadline - Date.now())});
      const action = await handle.jsonValue();
      if (action === 'answered') return;
      if (!['up','down','confirm'].includes(action)) throw Error(action);
      if (mode === 'agent-cut' && trust === 'initial' && !scope.reconnected) {
        console.log('WINDOW cut-ready');
        const input = readline.createInterface({input: process.stdin, terminal:false});
        for await (const item of input) {
          if (item === 'lost') {
            await page.waitForFunction(id => __ws.envStore.isTargetOffline(id), target);
            console.log('WINDOW lost ok');
          } else if (item === 'back') {
            await page.evaluate(id => __fake.emit({target:id,generation:2}, 'environment_back'), target);
            await page.waitForFunction(id => !__ws.envStore.isTargetOffline(id), target);
            console.log('WINDOW back ok');
            break;
          }
        }
        input.close();
        scope.reconnected = true;
        continue;
      }
      if (action !== 'confirm' || !(await page.locator('.xterm-helper-textarea:focus').count())) {
        await page.getByRole('button', {name: /Answer in Claude Code’s terminal/}).click();
      }
      if (action === 'confirm') {
        // A provider redraw can reset the selection while Playwright focuses
        // the terminal. Check the selection and submit in the same page task.
        const confirmed = await page.evaluate(() => {
          const term = __ws.engines.get(window.agentVisit.terminal)?.term;
          if (!term) return false;
          const b = term.buffer.active;
          const choices = Array.from({length:term.rows}, (_,i) => b.getLine(b.baseY+i)?.translateToString(true).trim() || '')
            .filter(l => /^(?:❯\s+)?(?:No, exit|Yes, I trust this folder)$/.test(l)).slice(-2);
          if (choices.length !== 2 || !choices.some(l => /^❯\s+Yes/.test(l))) return false;
          term.input('\r', true);
          return true;
        });
        if (!confirmed) { trust = 'initial'; continue; }
        trust = 'confirmed';
      } else {
        await page.locator('.xterm-helper-textarea:focus').press(action === 'down' ? 'ArrowDown' : 'ArrowUp');
        await page.evaluate(() => { delete window.trustFrame; });
        trust = 'selected';
      }
      console.log('WINDOW folder trust ' + trust);
    }
  } catch (error) {
    const status = await page.evaluate(({agent, project}) => {
      const s = [...__ws.records.sessions.values()].find(s => s.agent === agent && s.project_id === project);
      const e = __ws.engines.get(window.agentVisit.terminal);
      const b = e?.term.buffer.active;
      const text = b ? Array.from({length:b.length}, (_,i) => b.getLine(i)?.translateToString(true) || '').join(' ') : '';
      const indicators = ['invalid','Startup hook','authentication','error','exit','Trust','ready','reply with the single word','Welcome','Do you','for shortcuts','Press','Enter','Sign in','Quick safety','theme','bypass','dangerous','/login','account','API','token','failed','continue','Sandbox','usage','limit','network','rate','unavailable','Permission','❯','›'].filter(w => text.toLowerCase().includes(w.toLowerCase()));
      const visible = b ? Array.from({length:e.term.rows}, (_,i) => {
        const words = (b.getLine(b.baseY+i)?.translateToString(true) || '').match(/[A-Za-z]+|❯|›/gu) || [];
        const safe = new Set(('the this folder and can trust files you I Yes No exit Quick safety check Is this a project created or one that know like your own work trusted open source If not take moment review what in here before continuing Claude Code will be able read edit execute Learn more Enter confirm Esc cancel Enter to confirm use arrows navigate bypass permissions mode permission prompt shortcuts for Press Return continue Do want use theme select ready Welcome SessionStart hook error invalid failed command API sign login agree dangerous Yes proceed up down right left ❯ ›').toLowerCase().split(' '));
        return words.map(w => safe.has(w.toLowerCase()) ? w : '_').join(' ').replace(/(?:_ ){2,}/g,'… ').trim();
      }).filter(Boolean) : [];
      const noticeWords = new Set('more notice notices notification notifications message messages update updates to expand view show open see details for ctrl o release notes changelog scroll down toggle hidden line lines tip tips and status'.split(' '));
      const notices = b ? Array.from({length:e.term.rows}, (_,i) => b.getLine(b.baseY+i)?.translateToString(true) || '')
        .filter(l => /\bmore\b/i.test(l)).map(l => l.trim().replace(/[\p{L}\p{N}_]+/gu,
          w => noticeWords.has(w.toLowerCase()) || /^[0-9]$/.test(w) ? w : '_')) : [];
      const questions = [...__ws.records.questions.values()].filter(q => q.session_id === s?.id && q.state === 'open')
        .map(q => q.prompt === 'Claude Code is asking whether to trust this folder' ? 'folder trust' : q.reply_via);
      return {...window.agentVisit, visible, notices, questions, indicators, state:s?.state, turn:s?.turn, resumeHandle:Boolean(s?.resume)};
    }, scope);
    console.log('WINDOW outcome ' + scope.agent + ' ' + JSON.stringify(status) + ' ' + error.message.split('\n')[0]);
    throw error;
  }
}

async function main() {
  const http = await serve(path.join(root, 'ui/dist'));
  let browser;
  const sockets = new Map();
  try {
    browser = await webkit.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: 1180, height: 760 },
      deviceScaleFactor: 1,
    });
    await context.exposeBinding('dialReal', async ({ page }, generation) => {
      const s = net.createConnection(socketPath);
      sockets.set(generation, s);
      await new Promise((ok, no) => s.once('connect', ok).once('error', no));
      s.write('P');
      (async () => {
        for await (const bytes of s) {
          await page.evaluate((arg) => window.receiveRealBytes(arg), {
            generation,
            bytes: bytes.toString('base64'),
          });
        }
      })()
        .catch(() => {})
        .finally(() => {
          if (!page.isClosed())
            void page
              .evaluate((arg) => window.receiveRealBytes(arg), { generation, bytes: '' })
              .catch(() => {});
        });
    });
    await context.exposeFunction(
      'sendReal',
      (generation, data) =>
        new Promise((resolve, reject) => {
          const s = sockets.get(generation);
          if (!s || s.destroyed) return reject(Error('The environment disconnected.'));
          s.write(Buffer.from(data, 'base64'), (e) => (e ? reject(e) : resolve()));
        }),
    );
    const env = {
      id: target,
      name: alias,
      hops: [{ kind: 'ssh', host: alias }],
      state: 'online',
      offline: false,
      generation: 1,
    };
    const page = await open(browser, {
      url: http.url,
      label: 'workspace',
      inContext: context,
      init: '(' + connectRuntime.toString() + ')(' + JSON.stringify(target) + ')',
      records: { environments: [env] },
    });
    await workspaceReady(page);
    assert.equal(await page.evaluate(() => __ws.records.activeTarget), target);
    await page.evaluate((id) => __ws.show(id), project);
    const wait = (fn, arg) =>
      page.waitForFunction(fn, arg, { timeout: 25000, polling: 50 }).catch(() => {
        throw Error('failed window condition ' + String(fn).slice(0, 120) + ' ' + String(arg));
      });
    const line = (text) => page.evaluate((cmd) => __ws.type(cmd), text);
    const screen = (marker) => wait((m) => __ws.text()?.includes(m), marker);
    const tag = (term) =>
      page.locator('.srow[data-target="' + target + '"][data-id="' + term + '"] .env-tag');
    if (['inventory','agent','agent-cut','argument-check'].includes(mode)) {
      // Use this provider's glyph from Settings as the reference for its sidebar mark.
      await page.evaluate(() => __ws.open({ kind: 'settings', at: 'agents' }));
      const settings = page.locator('.agent-entry[data-agent="' + (agent || 'agy') + '"]');
      await settings.waitFor();
      const mark = mode !== 'inventory' && await settings.locator('svg.amark path').first().getAttribute('d');
      if (mode === 'inventory') {
        const command = await settings.locator('input').evaluateAll(fields => fields[0]?.placeholder);
        console.log('WINDOW agy row ' + (await settings.innerText()).trim().replace(/\s+/g, ' ')
          + (command ? ', command ' + command : ''));
      }
      await page.evaluate(() => __ws.dismiss());
      await page.getByRole('button', { name: 'New session', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'New session' });
      await sheet.getByRole('button', { name: /^Environment/ }).click();
      await page.getByRole('menuitemradio', { name: alias, exact: true }).click();
      await sheet.getByRole('button', { name: /^Agent/ }).click();
      const options = page.locator('.surface-menu[aria-label=Agent]').getByRole('menuitemradio');
      await options.first().waitFor();
      if (mode === 'inventory') {
        const names = (await options.allTextContents()).map(text => text.trim()).sort();
        assert.deepEqual(names, ['Claude Code', 'Codex']);
        console.log('WINDOW inventory ' + names.join(', '));
        return;
      }
      const name = agent === 'claude' ? 'Claude Code' : 'Codex';
      assert.ok(mark);
      await page.getByRole('menuitemradio', { name, exact: true }).click();
      const prompt = mode === 'agent-cut' ? 'reply with the single word ready' : mode === 'argument-check' ? quotedPrompt : 'Hello';
      await sheet.locator('textarea').fill(prompt);
      await page.evaluate(({ agent, project, target, mark, alias }) => {
        const seen = window.agentVisit = { states: [], marked: false, idle: false };
        function observe() {
          const s = [...__ws.records.sessions.values()].find(s => s.agent === agent && s.project_id === project);
          if (!s) return;
          seen.terminal = s.terminal_id;
          const row = document.querySelector('.srow[data-target="' + target + '"][data-id="' + s.terminal_id + '"]');
          if (!row || row.querySelector('.env-tag')?.textContent !== alias) return;
          const button = row.querySelector('button.row');
          const label = row.querySelector('.st')?.getAttribute('aria-label');
          if (seen.states.at(-1) !== s.state) seen.states.push(s.state);
          if ([...row.querySelectorAll('.st svg path')].some(path => path.getAttribute('d') === mark)) seen.marked = true;
          if (s.state === 'working' && button?.dataset.s === 'working' && label?.startsWith('Working')) seen.working = true;
          if (seen.working && s.state === 'idle') seen.idle = true;
          seen.label = label;
        }
        new MutationObserver(observe).observe(document.body, { childList: true, subtree: true, attributes: true });
      }, { agent, project, target, mark, alias });
      await sheet.getByRole('button', { name: 'Start ' + name + ' and send', exact: true }).click();
      console.log('WINDOW started ' + name + ' from New session');
      const at = Date.now();
      if (mode === 'argument-check') {
        await trustQuestion(page,agent,project);
        console.log('WINDOW verified argument at turn zero');
        return;
      }
      if (mode === 'agent-cut') await observeAgent(page, { agent, project });
      else {
        await confirmTrust(page,agent,project);
        await page.waitForFunction(({agent,project,prompt}) => {
          const s = [...__ws.records.sessions.values()].find(s=>s.agent===agent && s.project_id===project);
          const answers = [...__ws.records.results.values()].filter(r=>r.session_id===s?.id && r.kind==='answer');
          return window.agentVisit.marked && window.agentVisit.idle && answers.length===1 && answers[0].summary.trim() &&
            [...__ws.records.thoughts.values()].filter(t=>t.session_id===s.id && t.text===prompt).length===1;
        }, {agent,project,prompt}, {timeout:85000});
      }
      const turn = await page.evaluate(({agent,project}) =>
        [...__ws.records.sessions.values()].find(s => s.agent === agent && s.project_id === project).turn, {agent, project});
      assert.equal(turn, 1);
      console.log('WINDOW reply ' + agent + ' ' + (Date.now() - at) + ' ms');
      console.log('WINDOW verified ' + agent);
      return;
    }
    await page.evaluate((id) => __ws.newTerminal(id), project);
    await wait(() => __ws.engines.get(__ws.current()?.id)?.attached);
    const term = await page.evaluate(() => __ws.current().id);
    await line("stty -echo; printf 'bench-%s\\n' started");
    await screen('bench-started');
    console.log('WINDOW terminal ' + term);
    if (mode === 'terminal') {
      assert.equal(await tag(term).textContent({ timeout: 8000 }), alias);
      const before = await page.evaluate(() => __ws.engines.get(__ws.current().id).term.cols);
      await page.setViewportSize({ width: 930, height: 700 });
      await wait((old) => __ws.engines.get(__ws.current().id).term.cols !== old, before);
      await wait(() => {
        const id = __ws.current().id,
          e = __ws.engines.get(id);
        const r = __ws.records.terminals.get(id);
        return e.term.cols === r?.cols && e.term.rows === r?.rows;
      });
      const [cols, rows] = await page.evaluate(() => {
        const t = __ws.engines.get(__ws.current().id).term;
        return [t.cols, t.rows];
      });
      await line("printf 'tty-size '; stty size; printf '\\033[31mCOLORCELL\\033[0m\\n'");
      await screen('tty-size ' + rows + ' ' + cols);
      await wait(() => {
        const buf = __ws.engines.get(__ws.current().id).term.buffer.active;
        for (let y = 0; y < buf.length; y++) {
          const l = buf.getLine(y);
          const x = l.translateToString().indexOf('COLORCELL');
          if (x >= 0 && l.getCell(x).getFgColor() === 1) return true;
        }
        return false;
      });
      await line("printf 'COPYWORD\\n'");
      await screen('COPYWORD');
      await page.evaluate(() => {
        const t = __ws.engines.get(__ws.current().id).term,
          b = t.buffer.active;
        for (let y = b.length - 1; y >= 0; y--) {
          const x = b.getLine(y).translateToString().indexOf('COPYWORD');
          if (x >= 0) {
            t.select(x, y, 8);
            break;
          }
        }
        t.focus();
      });
      await page.keyboard.press('Meta+c');
      await wait(() => __fake.clipboard === 'COPYWORD');
      await page.evaluate(() => {
        const t = __ws.engines.get(__ws.current().id).term;
        t.clearSelection();
        t.input("printf 'pasted-%s\\n' ", true);
      });
      await page.evaluate(() => __ws.command('paste'));
      await page.keyboard.press('Enter');
      await screen('pasted-COPYWORD');
      const shots = path.join(root, 'docs/build/remote-real-machine-pictures');
      fs.mkdirSync(shots, { recursive: true });
      for (const width of [720, 1180]) {
        await page.setViewportSize({ width, height: 760 });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({
          path: path.join(shots, 'terminal-' + width + '.png'),
          animations: 'disabled',
        });
      }
      // Observe bytes delivered to the real xterm writer. A split burst and an
      // input barrier give the renderer a known point at which to answer.
      await page.evaluate(() => {
        const t = __ws.engines.get(__ws.current().id).term;
        const write = t.write.bind(t),
          decoder = new TextDecoder();
        window.burstText = '';
        t.write = (data, callback) => {
          window.burstText += typeof data === 'string' ? data : decoder.decode(data, { stream: true });
          return write(data, callback);
        };
      });
      const started = performance.now();
      await line(
        'python3 -c \'import sys; s="x"*127+"\\n"; sys.stdout.write(s*2048); print("burst-middle",flush=True); input(); sys.stdout.write(s*6144); print("burst-finished",flush=True)\'',
      );
      await screen('burst-middle');
      const paint = await page.evaluate(
        () =>
          new Promise((r) => {
            const at = performance.now();
            requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - at)));
          }),
      );
      await page.keyboard.press('Enter');
      await screen('burst-finished');
      const elapsed = Math.round(performance.now() - started);
      const rowsWritten = await page.evaluate(() => (window.burstText.match(/^x{127}\r?$/gm) || []).length);
      assert.equal(rowsWritten, 8192);
      console.log(
        'WINDOW resize ' +
          cols +
          'x' +
          rows +
          ' color 1, tagged shell, copy and paste passed; burst 1048576 bytes ' +
          elapsed +
          ' ms, two frames ' +
          Math.round(paint) +
          ' ms',
      );
    } else {
      const input = readline.createInterface({ input: process.stdin, terminal: false });
      for await (const item of input) {
        const [action, value] = item.split(' ');
        if (action === 'lost') {
          await wait((id) => __ws.envStore.isTargetOffline(id), target);
        } else if (action === 'back') {
          await page.evaluate(({ target, n }) => __fake.emit({ target, generation: n }, 'environment_back'), {
            target,
            n: Number(value),
          });
          await wait((id) => !__ws.envStore.isTargetOffline(id), target);
        } else if (action === 'preview') {
          await wait((id) => {
            const el = document.querySelector('[data-preview="' + id + '"]');
            return (
              el &&
              document.querySelector('.xterm') &&
              el.closest('.pane') !== document.querySelector('.xterm').closest('.pane')
            );
          }, value);
        } else if (action === 'screen') await screen(value);
        else if (action === 'end') break;
        console.log('WINDOW ' + action + ' ok');
      }
    }
  } finally {
    for (const s of sockets.values()) s.destroy();
    if (browser) await browser.close();
    await http.close();
  }
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
