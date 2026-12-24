// A page-role peer. All paths are private to the run. Only numeric summaries leave it.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';
export { sleep };
export const base = resolve('output/perf'),
  exe = resolve(process.env.PERF_PRODUCTION ? 'output/perf/production' : process.env.PERF_FIXTURE ? 'output/perf/fixture-release' : '.target/release/align52');
export const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const save = (file, data) =>
  fs.writeFileSync(base + '/results/' + file + '.json', JSON.stringify(data) + '\n');
export const dir = (p) => (fs.mkdirSync(p, { recursive: true }), p);
export const uuid = (i) => '01930000-0000-7000-8000-' + String(i).padStart(12, '0');
const cpu = createRequire(import.meta.url)(base + '/cpu.node');
const groups = [
  '',
  'index',
  'notes',
  'history',
  'media',
  'answers',
  'logs',
  'db',
  'journal',
  'lock',
  'kit',
  'other',
  'dirs',
];
const fields = ['open', 'read', 'write', 'loopOpen', 'loopRead', 'loopWrite'];
const round = (n) => +n.toFixed(5);
export const collections = [
  'glance',
  'thoughts',
  'projects',
  'cards',
  'looks',
  'sessions',
  'terminals',
  'questions',
  'results',
  'layouts',
  'prefs',
  'agents',
  'dictations',
  'previews',
];
export function frame(obj) {
  const b = Buffer.from(JSON.stringify(obj)),
    h = Buffer.alloc(5);
  h.writeUInt32LE(1 + b.length);
  return Buffer.concat([h, b]);
}
export function dataFrame(s, text) {
  const b = Buffer.from(text),
    h = Buffer.alloc(9);
  h.writeUInt32LE(5 + b.length);
  h[4] = 1;
  h.writeUInt32LE(s, 5);
  return Buffer.concat([h, b]);
}
export async function start(data, home = dir(base + '/home'), meter = true, role = 'page', binary = exe) {
  assert(data.startsWith(base + '/') && home.startsWith(base + '/'));
  dir(data);
  const fd = fs.openSync(data + '.meter', 'w+');
  fs.ftruncateSync(fd, 4096);
  // No real HOME, inherited agent config, login PATH or automatic price HTTP.
  const env = {
    GIT_CEILING_DIRECTORIES: base,
    PATH: '/usr/bin:/bin',
    HOME: home,
    TMPDIR: base + '/',
    SHELL: '/bin/sh',
    LANG: 'en_US.UTF-8',
    ALIGN52_REMOTE_SERVICE: '1',
    ...(meter ? { DYLD_INSERT_LIBRARIES: base + '/locks.dylib', PERF_METER: '1' } : {}),
  };
  const epoch = performance.now();
  const child = spawn(binary, ['serve', '--data', data], {
    env,
    stdio: ['ignore', 'pipe', 'pipe', fd],
    timeout: 500000,
    killSignal: 'SIGKILL',
  });
  const stopped = once(child, 'exit');
  let warnings = 0;
  child.stderr.on('data', () => warnings++);
  const sockets = [];
  let wire = 0,
    frames = 0,
    requests = 0;
  function sample() {
    const wall = performance.now();
    const [user, sys, diskIn, diskOut] = cpu(child.pid);
    const m = new BigUint64Array(groups.length * fields.length);
    fs.readSync(fd, m, 0, m.byteLength, 0);
    if (meter) assert.equal(m[0], 1n);
    return { user, sys, diskIn, diskOut, wall, wire, frames, requests, m, warnings };
  }
  const elapsed = (a, b = sample()) => {
    const row = { load: os.loadavg().map(round) };
    for (const k of ['requests', 'frames', 'wire', 'user', 'sys', 'wall', 'diskIn', 'diskOut', 'warnings'])
      row[k] = round(b[k] - a[k]);
    row.cpu = round(row.user + row.sys);
    row.io = {};
    for (const [i, name] of ['loopLocks', 'loopLockMs', 'workerLocks', 'workerLockMs'].entries())
      row[name] = Number(b.m[i + 1] - a.m[i + 1]) / (i % 2 ? 1e6 : 1);
    for (const f of fields) row[f] = 0;
    groups.forEach((g, i) => {
      if (i)
        fields.forEach((f, j) => {
          const k = i * 6 + j,
            n = Number(b.m[k] - a.m[k]);
          if (n) (row.io[g] ??= {})[f] = n;
          if (g !== 'dirs') row[f] += n;
        });
    });
    return row;
  };
  const zero = {
    user: 0,
    sys: 0,
    diskIn: 0,
    diskOut: 0,
    wall: epoch,
    wire: 0,
    frames: 0,
    requests: 0,
    m: new BigUint64Array(groups.length * 6),
    warnings: 0,
  };
  async function connect(as = role) {
    const socket = net.createConnection(data + '/core.sock');
    sockets.push(socket);
    let id = 0,
      buf = Buffer.alloc(0);
    const deliveries = new Map();
    const pending = new Map(),
      hello = Promise.withResolvers();
    const peer = {
      socket,
      send: (x) => socket.write(frame(x)),
      forward(message) {
        if (message.t === 'call') requests++;
        peer.send(message);
      },
      call(name, args = {}) {
        const p = Promise.withResolvers();
        pending.set(++id, { ...p, name });
        ++requests;
        peer.send({ t: 'call', id, name, args });
        return p.promise;
      },
    };
    socket.on('data', (chunk) => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      while (buf.length >= 5) {
        const len = 4 + buf.readUInt32LE();
        if (buf.length < len) break;
        const raw = buf.subarray(0, len);
        buf = buf.subarray(len);
        wire += len;
        frames++;
        if (peer.raw) {
          peer.raw(raw);
          continue;
        }
        if (raw[4] === 1) {
          const s = raw.readUInt32LE(5), d = deliveries.get(s);
          if (d) {
            const n = raw.length - 9;
            assert(raw.length <= 65536 && n > 0);
            d.received += n;
            d.owed += n;
            assert(d.received <= d.total);
            if (d.owed >= 2 * 65527 && d.received !== d.total) {
              peer.send({t:'credit',s,n:d.owed});
              d.owed = 0;
            }
          }
          peer.data?.(s, raw.subarray(9));
          continue;
        }
        const msg = JSON.parse(raw.toString('utf8', 5));
        if (msg.t === 'welcome') hello.resolve(msg);
        else if (msg.t === 'refuse') hello.reject(Error('refused'));
        else if (msg.t === 'reply') {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if ('err' in msg) p.reject(Error(p.name + ' ' + msg.err.code));
          else {
            peer.frame?.(p.name, raw);
            if (!peer.manualTransfer && p.name === 'pages.content' && msg.ok.transfer) {
              const {s,lengths} = msg.ok.transfer;
              deliveries.set(s,{...p, head:msg.ok, received:0, owed:0, total:lengths.reduce((a,b) => a+b,0)});
            } else p.resolve(msg.ok);
          }
        } else if (msg.t === 'close' && deliveries.has(msg.s)) {
          const d = deliveries.get(msg.s);
          deliveries.delete(msg.s);
          assert.equal(msg.why, 'done');
          assert.equal(d.received, d.total);
          d.resolve({...d.head, received:d.received});
        } else peer.event?.(msg);
      }
    });
    socket.on('error', () => hello.reject(Error('socket error')));
    socket.on('close', () => {
      for (const p of deliveries.values()) p.reject(Error("cut stream"));
      for (const p of pending.values()) p.reject(Error('closed ' + p.name));
    });
    peer.send({
      ...read('core/proto/samples/hello.json'),
      role: as,
      abilities: as === 'host' ? ['host.board_forward'] : [],
    });
    await hello.promise;
    return peer;
  }
  async function stop() {
    for (const s of sockets) s.destroy();
    if (child.exitCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
    await stopped;
    clearTimeout(timer);
    fs.closeSync(fd);
  }
  try {
    const reply = await Promise.race([
      once(child.stdout, 'data'),
      stopped.then(([code]) => {
        throw Error('core stopped ' + code);
      }),
    ]);
    assert.equal(reply[0].toString().trim(), 'ready');
    const ready = elapsed(zero);
    const peer = await connect();
    const welcome = elapsed(zero);
    return {
      child,
      zero,
      ready,
      welcome,
      peer,
      sample,
      elapsed,
      stop,
      connect,
      async quiet(min = 100) {
        const until = performance.now() + 24000;
        while (performance.now() < until) {
          const a = sample();
          await sleep(min);
          const d = elapsed(a);
          if (d.cpu < min * 0.05 && !d.io.history && !d.io.index) return;
        }
        throw Error('did not settle');
      },
    };
  } catch (e) {
    await stop();
    throw e;
  }
}
