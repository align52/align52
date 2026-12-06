// “Usage”, checked against this machine's own agent files; not a CI check. Starts a Align52 service built with its
// test fixtures on a throwaway data folder with the person's home, waits for its 30-day pass, and compares the tokens
// each agent used on the last seven whole days, as the service's `usage.read` gives them, with ccusage's independent
// sums of the same days. A second service reads a home that holds only the files of the last seven days, to time
// that pass. Prints numbers, agent names and dates only, never a message. With `--live-limits` it instead starts a
// normal build and asks for Claude Code's limits once (`get_usage`, no model request), and prints what `usage.read`
// returns of them.
const { execFileSync, spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const live = process.argv.includes('--live-limits');
const home = os.homedir();
const DAY = 86_400_000;

function build(fixtures) {
  const manifest = path.resolve(__dirname, '../core/Cargo.toml');
  const features = fixtures ? ['--features', 'fixtures'] : [];
  const out = execFileSync('cargo', [
    'build', '--locked', '--release', ...features, '--bin', 'align52',
    '--manifest-path', manifest, '--message-format=json-render-diagnostics',
  ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const binary = out.trim().split('\n').map((l) => JSON.parse(l))
    .find((e) => e.target?.name === 'align52' && e.executable);
  if (!binary) throw Error('Cargo did not produce the align52 binary');
  return binary.executable;
}

// A normal build knows no `--idle-ms` (only a build with the test fixtures does); it stays up while this script is
// connected, which is all the live reading needs.
async function service(exe, data, homeFolder, fixtures = true) {
  fs.mkdirSync(data, { recursive: true });
  const child = spawn(exe, ['serve', '--data', data, ...(fixtures ? ['--idle-ms', '600000'] : [])], {
    env: { ...process.env, HOME: homeFolder, USERPROFILE: homeFolder },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const ready = await Promise.race([once(child.stdout, 'data'), once(child, 'exit')]);
  if (String(ready[0]).trim() !== 'ready') throw Error('The service did not start.');
  const socket = net.createConnection(path.join(data, 'core.sock'));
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
      const reply = pending.get(frame.id ?? 0);
      if (!reply) continue;
      pending.delete(frame.id ?? 0);
      if (frame.err || frame.t === 'refuse') reply.reject(new Error(JSON.stringify(frame.err ?? frame)));
      else reply.resolve(frame.t === 'welcome' ? frame : frame.ok);
    }
  });
  await once(socket, 'connect');
  const hello = structuredClone(require('../core/proto/samples/hello.json'));
  hello.auth.key = randomBytes(32).toString('hex');
  await request(hello);
  const call = (name, args) => request({ t: 'call', id: next++, name, args });
  const close = async () => {
    socket.destroy();
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  };
  return { call, close };
}

const zone = -new Date().getTimezoneOffset();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Waits for the service's first whole pass; its time in seconds and the view. */
async function firstPass(core, started) {
  for (;;) {
    const view = await core.call('usage.read', { day: null, zone, refresh: false });
    if (view.read !== null && !view.reading) return [(Date.now() - started) / 1000, view];
    await sleep(100);
  }
}

/** A home holding links to the agents' files changed since `since`, in their folders. */
function mirror(to, since) {
  const roots = ['.claude/projects', '.codex/sessions', '.codex/archived_sessions', '.gemini/antigravity-cli/brain'];
  let files = 0, bytes = 0;
  const walk = (rel, depth) => {
    let entries;
    try { entries = fs.readdirSync(path.join(home, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const sub = path.join(rel, e.name);
      if (e.isDirectory() && depth < 6) walk(sub, depth + 1);
      else if (e.isFile() && e.name.endsWith('.jsonl')) {
        const stat = fs.statSync(path.join(home, sub));
        if (stat.mtimeMs < since) continue;
        fs.mkdirSync(path.join(to, rel), { recursive: true });
        fs.symlinkSync(path.join(home, sub), path.join(to, sub));
        files += 1; bytes += stat.size;
      }
    }
  };
  for (const root of roots) walk(root, 0);
  return { files, bytes };
}

const ymd = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function ccusage(agent, since, until) {
  const args = [agent, 'daily', '--json', '--offline', '--since', since.replaceAll('-', ''), '--until', until.replaceAll('-', '')];
  const local = spawnSync('ccusage', ['--version'], { encoding: 'utf8' });
  const [cmd, all] = local.status === 0 ? ['ccusage', args] : ['npx', ['-y', 'ccusage', ...args]];
  const started = Date.now();
  const out = spawnSync(cmd, all, { encoding: 'utf8', maxBuffer: 64 << 20 });
  if (out.status !== 0) throw Error(`ccusage ${agent} failed`);
  const json = JSON.parse(out.stdout);
  const t = json.totals ?? {};
  const days = Object.fromEntries((json.daily ?? []).map((d) => [d.date, d.totalTokens ?? 0]));
  return { days, total: t.totalTokens ?? 0, input: t.inputTokens ?? 0, output: t.outputTokens ?? 0,
    cacheRead: t.cacheReadTokens ?? 0, cacheWrite: t.cacheCreationTokens ?? 0, seconds: (Date.now() - started) / 1000 };
}

async function realData(temp) {
  const exe = build(true);
  const now = Date.now();
  // Seven whole days before today, in this machine's zone.
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const since = ymd(today.getTime() - 7 * DAY), until = ymd(today.getTime() - DAY);

  let started = Date.now();
  const full = await service(exe, path.join(temp, 'd30'), home);
  const [secs30, view] = await firstPass(full, started);
  await full.close();

  const home7 = path.join(temp, 'h7');
  const files7 = mirror(home7, now - 7 * DAY);
  started = Date.now();
  const week = await service(exe, path.join(temp, 'd7'), home7);
  const [secs7] = await firstPass(week, started);
  await week.close();

  console.log(`30-day pass: ${secs30.toFixed(1)} s`);
  console.log(`7-day pass: ${secs7.toFixed(1)} s over ${files7.files} files, ${(files7.bytes / 1e6).toFixed(0)} MB`);
  console.log(`Days compared: ${since} to ${until} (zone ${zone} min)`);
  const ours = {};
  for (const d of view.days) {
    if (d.day < since || d.day > until) continue;
    const o = ours[d.agent] ??= { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, sub: 0, days: {} };
    o.days[d.day] = (o.days[d.day] ?? 0) + d.tokens.total;
    o.total += d.tokens.total; o.input += d.tokens.input ?? 0; o.output += d.tokens.output ?? 0;
    o.cacheRead += d.tokens.cache_read ?? 0; o.cacheWrite += d.tokens.cache_write ?? 0; o.sub += d.sub_agents.total;
  }
  const rows = [['Agent', 'Align52', 'ccusage', 'Difference']];
  for (const [agent, theirs] of [['claude', 'claude'], ['codex', 'codex'], ['agy', 'antigravity']]) {
    const o = ours[agent] ?? { total: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, sub: 0, days: {} };
    const c = ccusage(theirs, since, until);
    for (const day of [...new Set([...Object.keys(o.days), ...Object.keys(c.days)])].sort()) {
      const a = o.days[day] ?? 0, b = c.days[day] ?? 0;
      console.log(`${agent} ${day}: Align52 ${a}, ccusage ${b}, difference ${a - b}`);
    }
    const diff = c.total ? ((o.total - c.total) / c.total) * 100 : 0;
    rows.push([agent, String(o.total), String(c.total), `${diff >= 0 ? '+' : ''}${diff.toFixed(3)} %`]);
    console.log(`${agent} counters, Align52: input ${o.input}, output ${o.output}, cache read ${o.cacheRead}, cache write ${o.cacheWrite}, sub-agents ${o.sub}`);
    console.log(`${agent} counters, ccusage: input ${c.input}, output ${c.output}, cache read ${c.cacheRead}, cache write ${c.cacheWrite} (${c.seconds.toFixed(1)} s)`);
  }
  for (const r of rows) console.log(r.map((c, i) => (i ? c.padStart(16) : c.padEnd(8))).join(' '));
  for (const l of view.limits) {
    for (const w of l.windows) {
      const state = w.state.state === 'used' ? `${w.state.percent} % used, resets ${w.state.resets ? new Date(w.state.resets).toISOString() : 'unknown'}` : w.state.state;
      console.log(`limit ${l.agent} ${w.kind} ${w.name}: ${state}, read ${new Date(w.read).toISOString()} from ${w.source}`);
    }
  }
}

async function liveLimits(temp) {
  const exe = build(false);
  const core = await service(exe, path.join(temp, 'dl'), home, false);
  try {
    await core.call('usage.read', { day: null, zone, refresh: true });
    for (let i = 0; i < 200; i += 1) {
      const view = await core.call('usage.read', { day: null, zone, refresh: false });
      const claude = view.limits.find((l) => l.agent === 'claude');
      if (claude && !claude.reading) {
        console.log(`claude plan ${claude.plan ?? 'unknown'}, subscription limits ${claude.limited ?? 'unknown'}`);
        for (const w of claude.windows) console.log(`  ${w.kind} ${w.name}: ${JSON.stringify(w.state)}, read ${new Date(w.read).toISOString()} from ${w.source}`);
        return;
      }
      await sleep(100);
    }
    throw Error('Claude Code\'s limits were not read within 20 s.');
  } finally {
    await core.close();
  }
}

(async () => {
  const temp = fs.mkdtempSync(path.join(process.env.USAGE_TMP || os.tmpdir(), 'u'));
  try {
    await (live ? liveLimits(temp) : realData(temp));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
