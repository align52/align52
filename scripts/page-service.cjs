const { temporaryFolder, onFixtureExit } = require('./test-folder.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { clearSession } = require('./fixture-environment.cjs');
const { buildFixtureCore } = require('./fixture-core.cjs');
// Only the shell and its terminal records are simulated. Each page has its own
// device connection, as it would in a separate workspace window.
async function pageService(temp, programs, environment = process.env, executable, signedIn = false, deviceKey) {
  const { spawn } = require('node:child_process');
  const { once } = require('node:events');
  const { randomBytes, createHash } = require('node:crypto');
  const net = require('node:net');
  const data = path.join(temp, 'data'), home = path.join(temp, 'home');
  fs.mkdirSync(home, { recursive: true });
  const exe = executable || process.env.ALIGN52_FIXTURE_CORE || buildFixtureCore();
  // “Working in parallel”. A fixture core may discover a reviewer even when
  // the test only launches a builder. Resolve agents from the fixture programs.
  let agentPath = environment.PATH;
  if (!signedIn && !executable && process.platform !== 'win32') {
    const runtimes = path.join(temp, 'runtimes');
    fs.mkdirSync(runtimes, {recursive:true});
    const node = path.join(runtimes, 'node');
    if (!fs.existsSync(node)) fs.symlinkSync(process.execPath,node);
    agentPath = [runtimes,'/usr/bin','/bin','/usr/sbin','/sbin'].join(path.delimiter);
  }
  const child = spawn(exe, ['serve', '--data', data, ...(executable ? [] : ['--idle-ms', '600000'])], {
    env: { ...clearSession({...environment}), TMPDIR: temp, TMP: temp, TEMP: temp, PATH: programs ? programs + path.delimiter + agentPath : agentPath, ...(signedIn ? {} : { HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'), CLAUDE_CONFIG_DIR: path.join(home, '.claude') }) },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const forget = onFixtureExit(() => child.kill());
  child.once('exit', forget);
  const ready = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')]);
  assert.equal(String(ready[0]).trim(), 'ready');
  const address = process.platform === 'win32'
    ? '\\\\.\\pipe\\align52-' + createHash('sha256').update(path.toNamespacedPath(fs.realpathSync.native(data))).digest('hex').slice(0, 32)
    : path.join(data, 'core.sock');
  const calls = [], clients = [];
  const hello = structuredClone(require('../core/proto/samples/hello.json'));
  hello.auth.key = deviceKey ?? randomBytes(32).toString('hex');
  async function connect(onChange) {
    const socket = net.createConnection(address);
    clients.push(socket);
    const pending = new Map();
    let rest = Buffer.alloc(0), next = 1;
    const request = (frame) => new Promise((resolve, reject) => {
      pending.set(frame.id ?? 0, { resolve, reject });
      const json = Buffer.from(JSON.stringify(frame)), header = Buffer.alloc(5);
      header.writeUInt32LE(json.length + 1);
      socket.write(Buffer.concat([header, json]));
    });
    socket.on('data', (bytes) => {
      rest = Buffer.concat([rest, bytes]);
      while (rest.length >= 5 && rest.length >= 4 + rest.readUInt32LE()) {
        const end = rest.readUInt32LE() + 4, frame = JSON.parse(rest.toString('utf8', 5, end));
        rest = rest.subarray(end);
        if (frame.t === 'change') onChange?.(frame);
        const id = frame.id ?? 0, reply = pending.get(id);
        if (!reply) continue;
        pending.delete(id);
        if (frame.err || frame.t === 'refuse') reply.reject(new Error(JSON.stringify(frame.err ?? frame)));
        else reply.resolve(frame.t === 'welcome' ? frame : frame.ok);
      }
    });
    socket.on('close', () => {
      for (const reply of pending.values()) reply.reject(new Error('Project check connection closed'));
    });
    await once(socket, 'connect');
    const welcome = await request(hello);
    assert.equal(welcome.as, 'device');
    const rpc = (name, args) => {
      calls.push({ name, args });
      return request({ t: 'call', id: next++, name, args });
    };
    rpc.calls = welcome.calls;
    return rpc;
  }
  async function close() {
    for (const socket of clients) socket.destroy();
    if (child.exitCode !== null || child.signalCode !== null) return;
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  try {
    const rpc = await connect();
    return { rpc, connect, calls, exe, address, hello, close };
  } catch (error) {
    await close();
    throw error;
  }
}



const net = require("node:net");
const {once} = require("node:events");
// Expose the byte connection only to the workspace document. A shown picture
// and any frame it contains have no device connection.
async function connectPage(page, core, url, query = '', devSurface = false, environment) {
  const address = url + '/workspace.html' + query;
  const socket = net.createConnection(core.address);
  await once(socket, 'connect');
  // A core may end while its page still lives: a check closes the core on purpose, or a check ends. The app's own
  // bridge then drops what the page still sends and starts the page over. Here such a frame is dropped as well; any
  // other fault of the connection still ends the check.
  socket.on('error', error => { if (!['EPIPE', 'ECONNRESET'].includes(error.code)) throw error; });
  await page.exposeBinding('windowWire', ({ frame }, bytes) => {
    assert.equal(frame, page.mainFrame());
    assert.equal(frame.url(), address);
    if (!socket.destroyed) socket.write(Buffer.from(bytes));
  });
  await page.exposeBinding('windowReady', ({ frame }) => {
    assert.equal(frame, page.mainFrame());
    assert.equal(frame.url(), address);
    const payload = Buffer.from(JSON.stringify({ ...core.hello, role: 'page', abilities: [] }));
    const header = Buffer.alloc(5);
    header.writeUInt32LE(payload.length + 1);
    socket.write(Buffer.concat([header, payload]));
  });
  let delivery = Promise.resolve();
  socket.on('data', bytes => {
    delivery = delivery.then(() => page.evaluate(bytes => window.deliver(bytes), Array.from(bytes))).catch(() => socket.destroy());
  });
  await page.addInitScript(({devSurface, environment}) => {
    if (window !== window.top) return;
    const callbacks = new Map(), listeners = new Map();
    const focus = at => {
      for (const [id, l] of listeners) if (l.event === 'ui')
        callbacks.get(l.handler)?.({ event: 'ui', id, payload: { do: 'focus', at } });
    };
    const windows = devSurface && new BroadcastChannel('dev-preview-fixture-windows');
    // A tab window (`?window=`) asks for its project's main window, which is the other page here.
    const tabWindow = new URLSearchParams(location.search).has('window') || new URLSearchParams(location.search).has('session-sheet');
    if (windows && !tabWindow) windows.onmessage = event => focus(event.data);
    let serial = 0, channel, index = 0;
    window.deliver = bytes => callbacks.get(channel)({ index: index++, message: new Uint8Array(bytes).buffer });
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'workspace' }, currentWebview: { label: 'workspace', windowLabel: 'workspace' } },
      transformCallback(cb) { callbacks.set(++serial, cb); return serial; },
      unregisterCallback(id) { callbacks.delete(id); },
      convertFileSrc(p) { return p; },
      async invoke(cmd, args, options) {
        if (cmd === 'page_surface' && devSurface) {
          const slot = document.querySelector('[aria-label="Running dev server"]');
          if (args.action.kind === 'server' && slot) {
            const frame = document.createElement('iframe');
            frame.title = 'Fixture dev server';
            frame.dataset.run = args.run;
            frame.sandbox = 'allow-scripts allow-same-origin';
            frame.src = args.action.address;
            frame.style.cssText = 'border:0;width:100%;height:100%';
            frame.hidden = args.action.visible === false;
            slot.replaceChildren(frame);
          } else if (args.action.kind === 'visible') {
            const frame = document.querySelector('iframe[data-run="' + args.run + '"]');
            if (frame) frame.hidden = !args.action.visible;
          } else if (args.action.kind === 'reload') {
            const frame = slot?.querySelector('iframe');
            if (frame) frame.src = frame.src;
          } else if (args.action.kind === 'close') {
            document.querySelector('iframe[data-run="' + args.run + '"]')?.remove();
          }
        } else if (cmd === 'bridge_open') { if (args.secondary) return; channel = args.frames.id;
          if (environment) callbacks.get(channel)({ index: index++, message: {target:environment.id, generation:1, connection:1} });
          await window.windowReady(); }
        else if (cmd === 'bridge_send' && !options?.headers?.['x-align52-secondary']) await window.windowWire(Array.from(new Uint8Array(args)));
        else if (cmd === 'bridge_host') {
          const { id, name, args: a } = JSON.parse(args.frame);
          if (name === 'host.show' && a.surface === 'workspace' && a.at) {
            if (windows && tabWindow) windows.postMessage(a.at);
            else focus(a.at);
          }
          const ok = name === 'host.environments_list' ? {environments: environment ? [environment] : []} : name === 'host.pick' ? window.testFolder : name === 'host.window' && a.do === 'out' ? [] : null;
          return JSON.stringify({ t: 'reply', id, ok });
        } else if (cmd === 'plugin:event|listen') {
          const id = ++serial; listeners.set(id,args); return id;
        } else if (cmd === 'plugin:event|unlisten') listeners.delete(args.eventId);
      },
    };
  }, {devSurface, environment});
  page.once('close', () => socket.destroy());
  await page.goto(address);
}

module.exports = {pageService,connectPage};
