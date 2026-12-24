const fs = require('node:fs'),
  path = require('node:path'),
  net = require('node:net');
const { randomBytes } = require('node:crypto'),
  { once } = require('node:events');
const { spawn } = require('node:child_process');
const { wsServer } = require('../../node_modules/playwright-core/lib/utilsBundle.js');
const root = path.resolve(__dirname, '../..'),
  out = root + '/output/perf';
const project = (n) => '019aa451-0000-7000-8000-' + String(n).padStart(12, '0');
const term = project(100);
const packet = (obj) => {
  const b = Buffer.from(JSON.stringify(obj)),
    h = Buffer.alloc(5);
  h.writeUInt32LE(1 + b.length);
  return Buffer.concat([h, b]);
};
function listen(socket, callback) {
  let rest = Buffer.alloc(0);
  socket.on('error', () => socket.destroy());
  socket.on('data', (chunk) => {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    while (rest.length >= 5 && rest.length >= 4 + rest.readUInt32LE()) {
      const len = 4 + rest.readUInt32LE();
      callback(rest.subarray(0, len));
      rest = rest.subarray(len);
    }
  });
}
async function fixture() {
  fs.mkdirSync(out + '/boardRuns', { recursive: true });
  const temp = fs.mkdtempSync(out + '/boardRuns/r'),
    home = temp + '/h',
    data = temp + '/d';
  fs.mkdirSync(home);
  const socket = data + '/core.sock';
  if (Buffer.byteLength(socket) > 103) throw Error('socket path too long');
  const child = spawn(process.env.PERF_FIXTURE ? out + '/fixture-release' : root + '/.target/release/align52', ['serve', '--data', data, '--idle-ms', '180000'], {
    stdio: ['ignore', 'pipe', 'ignore', 'pipe'],
    timeout: 240000,
    killSignal: 'SIGKILL',
    env: {
      HOME: home,
      USERPROFILE: home,
      TMPDIR: temp,
      PATH: '/usr/bin:/bin',
      SHELL: '/bin/sh',
      LANG: 'en_US.UTF-8',
      PERF_BOARD_PREFIX: out + '/board',
      DYLD_INSERT_LIBRARIES: root + '/.target/counters.dylib',
    },
  });
  const pipe = child.stdio[3];
  const lines = require('node:readline').createInterface({ input: pipe });
  async function cpu() {
    const data = once(lines, 'line', { signal: AbortSignal.timeout(3000) });
    pipe.write('.');
    const [values] = await data;
    return values.toString().trim().split(' ').map(Number);
  }
  const stopped = once(child, 'exit');
  const ready = await Promise.race([once(child.stdout, 'data'), stopped]);
  if (String(ready[0]).trim() !== 'ready') throw Error('core start ' + ready[0]);
  const hello = structuredClone(require('../../core/proto/samples/hello.json'));
  hello.auth.key = randomBytes(32).toString('hex');
  const master = net.createConnection(socket);
  let id = 0,
    pending = new Map();
  listen(master, (bytes) => {
    if (bytes[4]) return;
    const frame = JSON.parse(bytes.toString('utf8', 5));
    const key = frame.id ?? 0;
    pending.get(key)?.(frame);
    pending.delete(key);
  });
  async function rpc(name, args) {
    const key = name ? ++id : 0;
    const reply = new Promise((resolve) => pending.set(key, resolve));
    master.write(packet(name ? { t: 'call', id: key, name, args } : hello));
    const frame = await reply;
    if (frame.err || frame.t === 'refuse') throw Error('fixture ' + name + ' ' + frame.err?.code);
    return frame.ok;
  }
  await rpc();
  async function add(n, folder) {
    if (!folder) fs.mkdirSync((folder = temp + '/p' + n));
    await rpc('project.add', { id: project(n), folder });
  }
  await add(1, out + '/board');
  await add(2, out + '/boardB');
  // A bounded, inert task. With ONLCR each of 62,500 lines at the PTY
  // is 80 bytes. Trigger with a newline; no shell or agent involved.
  await rpc('terminal.open', {
    id: term,
    cols: 100,
    rows: 30,
    credit: 4096,
    start: {
      project: project(1),
      title: 'Output',
      argv: [
        '/usr/bin/perl',
        '-e',
        'alarm 210; $|=1; if(<STDIN>){ my $row=("0123456789"x7)."01234567"."\\n"; for (1..99){ print ($row x 625); select undef,undef,undef,0.023; } print ($row x 624); print (("a"x70)."BENCHEND\\n"); } sleep 150;',
      ],
    },
  });
  await rpc('put', {
    c: 'layouts',
    id: project(1),
    patch: {
      tree: { tree: { id: 'pa', tabs: ['project', term], active: term }, selected: 'pa', focus: false, background: [], sizes: {} },
    },
  });
  const wss = new wsServer({ host: '127.0.0.1', port: 0, perMessageDeflate: false });
  await once(wss, 'listening');
  let allow,
    samples = {},
    queue = Promise.resolve(),
    traffic;
  let held = Buffer.alloc(0);
  // Keep the original decoder's reassembly model for comparison in the separate
  // transport experiment. Never retain a completed control or body.
  function observe(bytes) {
    if (!traffic) return;
    if (held.length) traffic.combine += held.length + bytes.length;
    const all = held.length ? Buffer.concat([held, bytes]) : bytes;
    let at = 0;
    while (all.length - at >= 5 && all.length - at >= all.readUInt32LE(at) + 4) at += all.readUInt32LE(at) + 4;
    held = all.subarray(at);
    traffic.tail += held.length;
    traffic.deliveries++;
  }
  wss.on('connection', (ws, req) => {
    if (process.env.PILOT) console.log('WS connected', req.url === allow?.key, req.headers.origin === allow?.origin);
    if (!allow || req.url !== allow.key || req.headers.origin !== allow.origin) return ws.terminate();
    allow = undefined;
    const conn = net.createConnection(socket);
    conn.write(packet({ ...hello, role: 'page', abilities: [] }));
    conn.on('error', () => conn.destroy());
    const deliver = (bytes) => {
      if (ws.readyState === 1) {
        ws.send(bytes);
        observe(bytes);
      }
    };
    if (process.env.DIAG === 'packet' || process.env.TAGGED || process.env.TRANSFER === 'after') listen(conn, deliver);
    else conn.on('data', deliver);
    conn.once('close', () => ws.close());
    ws.on('message', (bytes, binary) => {
      if (binary) return conn.write(bytes);
      const mark = bytes.toString();
      if (mark === 'cold.start' && process.env.DIAG) traffic = { combine: 0, tail: 0, deliveries: 0 };
      if (/^[a-zA-Z0-9.-]{1,40}$/.test(mark))
        queue = queue.then(async () => {
          samples[mark] = await cpu();
        });
    });
    ws.on('close', () => conn.destroy());
    ws.on('error', () => conn.destroy());
  });
  return {
    cpu,
    add,
    home,
    rpc,
    traffic: () => traffic,
    async snapshots() {
      await queue;
      return samples;
    },
    wire(origin) {
      allow = { key: '/' + randomBytes(24).toString('hex'), origin };
      return 'ws://127.0.0.1:' + wss.address().port + allow.key;
    },
    async close() {
      for (const ws of wss.clients) ws.terminate();
      wss.close();
      await rpc('terminal.stop', { id: term }).catch(() => {});
      master.destroy();
      if (child.exitCode === null && !child.signalCode) child.kill();
      await stopped;
    },
  };
}
module.exports = { fixture, project, term, out, root };
