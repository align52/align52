// The debug Review fixture controls its own window over stdin. No global input.
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawn, execFileSync } = require('node:child_process'),
  { once } = require('node:events');
const { devFixture, request, verify } = require('./fixtures/dev-server.cjs');

(async () => {
  if (process.platform !== 'darwin') throw Error('Requires the macOS Review host.');
  const ac = execFileSync('pmset', ['-g', 'batt'], { encoding: 'utf8' }).includes("'AC Power'");
  const session = execFileSync(
    'swift',
    [
      '-module-cache-path',
      path.join(os.tmpdir(), 'align52-swift-preview'),
      '-e',
      'import CoreGraphics; if let s = CGSessionCopyCurrentDictionary() as? [String:Any] {print((s["CGSSessionScreenIsLocked"] as? Bool ?? false) ? "locked" : "unlocked")}',
    ],
    { encoding: 'utf8' },
  ).trim();
  if (!ac || session !== 'unlocked') throw Error('Review requires AC power and an unlocked session.');
  const f = await devFixture();
  let host, watchdog;
  try {
    const opener = path.join(f.temp, 'fixture-opener');
    fs.writeFileSync(opener, '#!/bin/sh\nprintf "%s" "$2" > "$TMPDIR/preview-opened"\n', { mode: 0o700 });
    f.env.ALIGN52_OPEN = opener;
    const profile =
      '(version 1)(allow default)(deny file-write* (subpath ' + JSON.stringify(os.homedir()) + '))';
    host = spawn(
      '/usr/bin/sandbox-exec',
      ['-p', profile, path.join(f.repo, 'host/target/debug/align52-app')],
      { cwd: f.temp, env: f.env, stdio: ['pipe', 'pipe', 'inherit'] },
    );
    const events = [],
      listeners = new Set();
    require('node:readline')
      .createInterface({ input: host.stdout })
      .on('line', (line) => {
        let value;
        try {
          value = JSON.parse(line);
        } catch {
          return;
        }
        events.push(value);
        for (const cb of listeners) cb(value);
      });
    watchdog = setTimeout(() => host.kill(), 90000);
    watchdog.unref();
    const wait = (predicate, from = 0) =>
      new Promise((resolve, reject) => {
        const previous = events.slice(from).find(predicate);
        if (previous) return resolve(previous);
        const cb = (v) => {
          if (predicate(v)) {
            clearTimeout(timer);
            listeners.delete(cb);
            resolve(v);
          }
        };
        const timer = setTimeout(() => {
          listeners.delete(cb);
          reject(Error('Review event missing: ' + JSON.stringify(events.slice(-3))));
        }, 20000);
        listeners.add(cb);
      });
    const send = (s) => host.stdin.write(s + '\n');
    await wait((e) => e.event === 'page-ready');
    send('resize workspace 1440 900');
    send('show project:' + f.project);
    send('front');
    let serial = 0;
    async function evaluate(expression) {
      const id = ++serial;
      send(
        'eval workspace (async()=>{try{return {id:' +
          id +
          ',result:await (' +
          expression +
          ')}}catch(e){return {id:' +
          id +
          ',error:String(e)}}})()',
      );
      const reply = await wait((e) => e.event === 'report' && e.data?.id === id);
      if (reply.data.error) throw Error(reply.data.error);
      return reply.data.result;
    }
    const click = async (selector) =>
      evaluate(
        `new Promise(resolve=>{const key=()=>${selector};const run=()=>{const el=key();if(el){el.click();resolve(true);return true}};if(run())return;const o=new MutationObserver(()=>{if(run())o.disconnect()});o.observe(document.body,{subtree:true,childList:true,attributes:true})})`,
      );
    const button = (text) =>
      click(
        `[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===${JSON.stringify(text)})`,
      );
    await click("document.querySelector('.project-tab .tab')");
    await evaluate("localStorage.setItem('align52-workspace-test','private')");
    await button('Start dev server');
    await button('Open preview');
    const address = (await f.index()).preview.servers[0].address;
    const first = JSON.parse(await request(address, '/__next'));
    verify(first, '47 s');
    f.change();
    const hot = JSON.parse(await request(address, '/__next'));
    verify(hot, '46 s');
    assert.equal(hot.instance, first.instance);
    // A redirect to a different loopback origin must leave the local document in place.
    const nav = events.length;
    await request(address, '/__go');
    await wait((e) => e.event === 'dev-fixture-navigation-refused', nav);
    await request(address, '/__ping');
    const after = JSON.parse(await request(address, '/__next'));
    verify(after, '46 s');
    assert.equal(after.instance, first.instance);
    const marker = path.join(f.temp, 'preview-opened');
    const expected = address.replace('127.0.0.1', 'localhost') + 'outside';
    const watcher = fs.promises.watch(f.temp, { signal: AbortSignal.timeout(10000) });
    const opened = (async () => {
      for await (const event of watcher) {
        if (event.filename === 'preview-opened' && fs.readFileSync(marker, 'utf8') === expected) return;
      }
    })();
    try {
      await request(address, '/__link');
      await opened;
    } finally {
      await watcher.return();
    }
    await button('Reload preview');
    const reloaded = JSON.parse(await request(address, '/__next'));
    verify(reloaded, '46 s');
    assert.notEqual(reloaded.instance, first.instance);
    assert.equal(first.previous, 'fresh');
    assert.equal(reloaded.previous, first.instance);
    const closing = events.length;
    await button('Close preview');
    await wait((e) => e.event === 'page-fixture-disposed', closing);
    await button('Open preview');
    const fresh = JSON.parse(await request(address, '/__next'));
    verify(fresh, '46 s');
    assert.equal(fresh.previous, 'fresh');
    const before = events.length;
    await request(address, '/__end');
    await wait((e) => e.event === 'page-fixture-disposed', before);
    assert.ok(
      await evaluate("document.querySelector('.kit-preview-pane').textContent.includes('no longer answers')"),
    );
    console.log(
      'Native Review: rendered Vite, HMR, absent IPC, redirect containment, reload and disposal passed.',
    );
  } finally {
    clearTimeout(watchdog);
    if (host && host.exitCode === null && host.signalCode === null) {
      const exit = once(host, 'exit');
      host.stdin.end('quit\n');
      const stop = setTimeout(() => host.kill(), 3500);
      await exit;
      clearTimeout(stop);
    }
    await f.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
