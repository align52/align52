// Device input stays with its owner. All interaction is addressed to the debug
// Review process's workspace. The window number comes from that same process.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { setTimeout: delay } = require('node:timers/promises');
const { onFixtureExit } = require('../test-folder.cjs');

async function until(description, read) {
  const end = Date.now() + 12000;
  do {
    const value = await read();
    if (value) return value;
    await delay(80);
  } while (Date.now() < end);
  throw Error('Timed out waiting for ' + description);
}

function reviewWindow(f) {
  const profile =
    '(version 1)(allow default)(deny file-write* (subpath ' + JSON.stringify(os.userInfo().homedir) + '))';
  const host = spawn(
    '/usr/bin/sandbox-exec',
    ['-p', profile, path.join(__dirname, '../../host/target/debug/align52-app')],
    {
      cwd: f.temp,
      env: f.env,
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  );
  const exited = once(host, 'exit');
  const stop = () => host.kill('SIGKILL');
  const forget = onFixtureExit(stop);
  const deadline = setTimeout(stop, 120000);
  host.once('exit', () => {
    clearTimeout(deadline);
    forget();
  });
  host.stdin.on('error', () => {}); // reported with the process status by event()
  const events = [];
  createInterface({ input: host.stdout }).on('line', (line) => {
    try {
      events.push(JSON.parse(line));
    } catch {}
  });
  const event = (name, test = () => true, from = 0) =>
    until(name, () => {
      const found = events.slice(from).find((e) => e.event === name && test(e));
      if (!found && (host.exitCode !== null || host.signalCode))
        throw Error('Review exited: ' + (host.signalCode || host.exitCode));
      return found;
    });
  const send = (line) => host.stdin.write(line + '\n');
  let serial = 0;
  async function js(expression) {
    const id = ++serial;
    send(
      'eval workspace (async()=>{try{return {id:' +
        id +
        ',result:await (' +
        expression.replaceAll('\n', ' ') +
        ')}}catch(e){return {id:' +
        id +
        ',error:String(e)}}})()',
    );
    const { data } = await event('report', (e) => e.data?.id === id);
    if (data.error) throw Error(data.error);
    return data.result;
  }
  const q = (selector) => 'document.querySelector(' + JSON.stringify(selector) + ')';
  const button = (name) =>
    '[...document.querySelectorAll("button")].find(b=>!b.disabled && b.getClientRects().length && (b.getAttribute("aria-label") === ' +
    JSON.stringify(name) +
    ' || b.textContent.trim() === ' +
    JSON.stringify(name) +
    '))';
  const has = (expr, label = expr) => until(label, () => js('!!(' + expr + ')'));
  const reachable = (expr) =>
    has(
      `(()=>{const e=${expr}; if(!e || e.disabled) return false;
    const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));})()`,
      'reachable ' + expr,
    );
  const click = async (expr) => {
    await reachable(expr);
    await js('(' + expr + ').click()');
  };
  const fill = async (selector, text) => {
    await has(q(selector));
    await js(
      '(()=>{const e=' +
        q(selector) +
        ';e.value=' +
        JSON.stringify(text) +
        ';e.dispatchEvent(new Event("input",{bubbles:true}));})()',
    );
  };
  async function photo(name) {
    // Ask WebKit to commit the current backing before reading the composed
    // window (which also includes native title controls and child WebViews).
    const backing = path.join(f.temp, 'backing.png');
    const from = events.length;
    send('snapshot workspace ' + backing);
    assert.ok((await event('snapshot', (e) => e.file === backing, from)).ok);
    send('state');
    const { workspace } = await event('state', undefined, from);
    assert.ok(Number.isInteger(workspace) && workspace > 0);
    const file = path.join(f.temp, name + '.png');
    execFileSync('/usr/sbin/screencapture', ['-x', '-o', '-l', String(workspace), file], { timeout: 8000 });
    assert.ok(fs.statSync(file).size > 4000, 'empty window photograph');
    fs.copyFileSync(file, path.join(f.output, name + '.png'));
  }
  async function close() {
    if (host.exitCode !== null || host.signalCode) return;
    host.stdin.end('quit\n');
    const limit = setTimeout(stop, 4000);
    try {
      assert.deepEqual(await exited, [0, null]);
    } finally {
      clearTimeout(limit);
    }
  }
  return {
    js,
    has,
    reachable,
    click,
    button,
    q,
    fill,
    photo,
    close,
    event,
    send,
    ready: async () => {
      await event('page-ready');
      await event('ready');
      send('resize workspace 1440 900');
      await has('window.__ws && innerWidth === 1440');
    },
  };
}

module.exports = { reviewWindow, until };
