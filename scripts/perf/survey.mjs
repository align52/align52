import fs from 'node:fs';
import { base, dir, uuid, start, save, sleep, collections } from './peer.mjs';
import assert from 'node:assert/strict';
const monthHome = dir(base + '/monthFinal');
const out = dir(monthHome + '/.claude/projects/generated');
const date = (t) => new Date(t).toISOString().slice(0, 10);
const today = new Date();
const first = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1);
const end = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1),
  day = 86400000;
const args = { day: null, project: null, zone: 0, from: date(first), to: date(end - day), refresh: false };
let logs = 0,
  bytes = 0,
  turns = 0;
function generate() {
  for (let d = first; d < end; d += day)
    for (let session = 0; session < 10; session++) {
      const file = out + '/' + uuid(10000 + logs++) + '.jsonl';
      let body = '';
      for (let i = 0; i < 20; i++) {
        const time = d + (10 + session) * 3600000 + i * 60000;
        body +=
          JSON.stringify({
            type: 'user',
            promptId: 'p' + turns,
            timestamp: new Date(time).toISOString(),
            message: { role: 'user', content: 'generated' },
          }) + '\n';
        body +=
          JSON.stringify({
            type: 'assistant',
            timestamp: new Date(time + 1000).toISOString(),
            cwd: monthHome,
            message: {
              id: 'm' + turns++,
              model: 'claude-a',
              content: [{ type: 'text', text: 'a'.repeat(50000) }],
              usage: {
                input_tokens: 100,
                output_tokens: 25,
                cache_read_input_tokens: 10,
                cache_creation_input_tokens: 0,
              },
            },
          }) + '\n';
      }
      fs.writeFileSync(file, body);
      bytes += Buffer.byteLength(body);
    }
  save('logs', { bytes, logs, turns, days: (end - first) / day });
}
const folder = base + '/boardStart';
async function seed(data, withBoard) {
  const c = await start(data);
  try {
    for (let i = 1; i <= 30; i++)
      await c.peer.call('project.add', {
        id: uuid(i),
        folder: i === 1 && withBoard ? folder : dir(base + '/empty/' + i),
      });
    await c.quiet(250);
  } finally {
    await c.stop();
  }
}
function db(data) {
  const files = fs
    .readdirSync(data)
    .filter((x) => x.startsWith('core.db'))
    .map((x) => fs.statSync(data + '/' + x));
  return {
    bytes: files.reduce((s, x) => s + x.size, 0),
    allocated: files.reduce((s, x) => s + x.blocks * 512, 0),
  };
}
async function bench(data, tag, meter) {
  const c = await start(data, tag === 'month' || tag === 'import' ? monthHome : undefined, meter);
  const r = { ready: c.ready, welcome: c.welcome };
  const { call } = c.peer;
  async function time(name, fn) {
    const t = c.sample(),
      x = await fn();
    r[name] = c.elapsed(t);
    return x;
  }
  try {
    await time('sub', () => call('sub', { collections }));
    await time('startup', () => call('project.startup', tag === 'empty' ? {} : { last: uuid(1) }));
    r.window = c.elapsed(c.zero);
    if (tag === 'month' || tag === 'import') {
      const limit = performance.now() + 30000;
      let x;
      do {
        await sleep(50);
        x = await call('usage.read', args);
        assert(performance.now() < limit);
      } while (x.reading || !x.read);
      r.ingested = c.elapsed(c.zero);
      r.days = x.days.length;
      r.total = x.days.reduce((s, d) => s + d.tokens.total, 0);
      assert.equal(r.total, turns * 135);
      assert.equal(r.days, (end - first) / day);
      await time('usage', () => call('usage.read', args));
      await time('usageWarm', () => call('usage.read', args));
      await time('refresh', () => call('usage.read', { ...args, refresh: true }));
    } else if (tag === 'folders' || tag === 'known') {
      await c.quiet(200);
      const peer = await c.connect();
      let projects = 0;
      peer.event = (x) => {
        if (x.t === 'change')
          projects +=
            x.sets.find((s) => s.c === 'projects')?.put.filter((p) => p.kind === 'folder').length ?? 0;
      };
      await time('projects', () => peer.call('sub', { collections: ['projects'] }));
      assert.equal(projects, 30);
    }
    r.online = db(data);
  } finally {
    await c.stop();
  }
  r.closed = db(data);
  return r;
}
const meter = !process.argv.includes('--plain');
const prefix = meter ? '' : 'plain';
const n = Number(process.env.REPS || 7);
for (const tag of process.argv.slice(2).filter((s) => !s.startsWith('--'))) {
  assert(['empty', 'kit', 'db', 'folders', 'known', 'import', 'month'].includes(tag));
  const rows = [];
  const data = base + '/' + prefix + 'survey' + tag;
  if (tag === 'folders' || tag === 'known') {
    if (tag === 'known' && !fs.existsSync(folder)) fs.cpSync(base + '/board', folder, { recursive: true });
    await seed(data, tag === 'known');
  }
  if ((tag === 'import' || tag === 'month') && !logs) generate();
  for (let i = 0; i < n; i++) {
    const dbPath =
      tag === 'month'
        ? base + '/' + prefix + 'surveyimport0'
        : tag === 'empty' || tag === 'import'
          ? data + i
          : data;
    if (tag === 'kit' || tag === 'db') {
      const orig = base + '/' + prefix + 'surveyempty0/';
      assert(!fs.existsSync(dbPath + i));
      dir(dbPath + i);
      const what = tag === 'kit' ? 'kit' : 'core.db';
      fs.cpSync(orig + what, dbPath + i + '/' + what, { recursive: true });
    }
    if (tag === 'empty' || tag === 'import') assert(!fs.existsSync(dbPath), 'use a fresh directory');
    const r = await bench(tag === 'kit' || tag === 'db' ? dbPath + i : dbPath, tag, meter);
    rows.push(r);
    save(prefix + tag, rows);
    console.log(tag, i, r.ready.wall, r.window.wall, r.ingested?.wall, r.usage?.cpu, r.closed.bytes);
  }
}
