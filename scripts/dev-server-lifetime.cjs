// Service transitions wait on pages.list versions or an actual listener event.
const assert = require('node:assert/strict');
const http = require('node:http'),
  path = require('node:path'),
  fs = require('node:fs');
const { once } = require('node:events');
const { devFixture } = require('./fixtures/dev-server.cjs');
async function listener() {
  const server = http.createServer((_, res) => res.end('fixture'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    address: 'http://127.0.0.1:' + server.address().port + '/',
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
(async () => {
  const f = await devFixture(),
    a = await listener(),
    b = await listener();
  const observer = await f.core.connect();
  const second = '01930000-0000-7000-8000-000000000044',
    term = '01930000-0000-7000-8000-000000000055';
  const snapshot = async (predicate) => {
    let since;
    for (;;) {
      const index = await observer('pages.list', { project_id: f.project, since });
      if (predicate(index.preview)) return index.preview;
      since = index.version;
    }
  };
  const watchdog = setTimeout(() => {
    console.error('No service transition');
    process.exit(1);
  }, 30000);
  try {
    const folder = path.join(f.temp, 'Second');
    fs.mkdirSync(folder);
    await f.core.rpc('project.add', { id: second, folder });
    await f.core.rpc('terminal.open', {
      id: term,
      cols: 80,
      rows: 24,
      credit: 0,
      start: {
        project: f.project,
        argv: [
          process.execPath,
          '-e',
          `process.stdout.write('Local: ');setImmediate(()=>console.log('${a.address}'));setImmediate(()=>console.log('Local: ${b.address}'));setInterval(()=>{},100000).unref();process.stdin.resume()`,
        ],
      },
    });
    let view = await snapshot((p) => p?.servers.length === 2);
    assert.deepEqual(view.servers.map((s) => s.address).sort(), [a.address, b.address].sort());
    assert.ok(view.servers.every((s) => s.terminal === term));
    assert.deepEqual((await f.core.rpc('pages.list', { project_id: second })).preview?.servers ?? [], []);
    await b.close();
    await snapshot((p) => p?.servers.length === 1 && p.servers[0].address === a.address);
    await f.core.rpc('terminal.stop', { id: term });
    await snapshot((p) => !p?.servers.length);
    assert.equal(await (await fetch(a.address)).text(), 'fixture');
    const settings = (patch) =>
      f.core.rpc('settings.project', { project_id: f.project, set: { agents_md: true, ...patch } });
    await settings({ dev_command: 'node serve.mjs', preview_address: a.address });
    view = await snapshot((p) => p?.servers[0]?.address === a.address);
    assert.equal(view.servers[0].terminal, null);
    assert.equal(view.command.at(-1), 'node serve.mjs');
    await assert.rejects(settings({ preview_address: 'http://192.168.1.1:8080' }));
    await settings({ preview_address: '', dev_command: '' });
    await snapshot((p) => !p?.servers.length && p.command.includes('npm'));
    console.log(
      'Concurrent listeners, independent port and terminal loss, project scope, fixed URL and override passed.',
    );
  } finally {
    clearTimeout(watchdog);
    await f.close();
    await a.close();
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
