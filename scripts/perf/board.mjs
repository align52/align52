import fs from 'node:fs';
import { base, read, save, start, uuid, collections } from './peer.mjs';
import { computeBoardLayout } from '../../ui/src/pages/board/layout.ts';
import { cardLinks, pageAddress } from '../../ui/src/pages/board/model.ts';
import assert from 'node:assert/strict';
const id = uuid(1),
  project = { project_id: id };
export const args = (p) => ({ ...project, name: pageAddress(p), version: p.version });
const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
export function visible(index) {
  const live = index.pages.filter((p) => p.state !== 'idea_bin');
  const layout = computeBoardLayout(
    live,
    Object.fromEntries(live.filter((p) => p.place).map((p) => [pageAddress(p), p.place])),
    { links: new Set(cardLinks(live).on.keys()) },
  );
  const minis = layout.folds.flatMap((f) =>
    f.minis.map((m) => live.find((p) => pageAddress(p) === m.address)),
  );
  return [...minis, ...live.filter((p) => !layout.folded.has(pageAddress(p)))];
}
export function samplePage(folder, mounted) {
  const size = (p) => fs.statSync(folder + '/.align52/project/pages/files/' + p.files[0].digest).size;
  const pick = mounted.filter((p) => size(p) > 49152).sort((a, b) => size(a) - size(b))[0];
  assert(pick, 'requires a mounted document of more than one chunk');
  return pick;
}
export async function list(peer, query = {}, log = () => {}) {
  const next = async (args) => {
    const row = await peer.call('pages.list', { ...project, ...args });
    log(row);
    return row;
  };
  const x = await next(query);
  while (x.next) {
    const y = await next({ cursor: x.next });
    assert.equal(x.version, y.version);
    x.pages.push(...y.pages);
    x.next = y.next;
  }
  return x;
}
export async function content(peer, p, log = () => {}, file) {
  let offset = 0,
    size = 0;
  do {
    const part = await peer.call('pages.content', { ...args(p), offset, file });
    log(part);
    size += part.bytes.length;
    offset = part.next;
  } while (offset);
  return size;
}
// The fixture is HTML. Verify its literal stylesheet/image references before replaying.
// Do not guess which companions other forms or different boards would need.
const manifest = new Map();
export function inspect(folder, p) {
  const blob = (f) => folder + '/.align52/project/pages/files/' + f.digest;
  const src = fs.readFileSync(blob(p.files[0]), 'utf8');
  const found = new Set();
  for (const [, raw] of src.matchAll(/<(?:img|link)\b[^>]*?\b(?:src|href)\s*=\s*["']([^"']+)["']/gi)) {
    const name = raw
      .trim()
      .replace(/^(?:\.\/)+/, '')
      .replace(/^(?:\.\.\/)*\.align52\/kit\.css$/, 'kit.css');
    if (p.files.slice(1).some((f) => f.name === name)) found.add(name);
  }
  assert.equal(found.size, p.files.length - 1);
  manifest.set(p.files[0].digest, [...found]);
  return p.files.reduce((n, f) => n + fs.statSync(blob(f)).size, 0);
}
async function tile(peer, p) {
  const companions = p.files.slice(1).map(f => f.name);
  assert.equal(companions.length, manifest.get(p.files[0].digest).length);
  const part = await peer.call('pages.content', {...args(p), offset:0, transfer:{credit:4 * 65527, companions}});
  assert.equal(part.version, p.version);
  assert.equal(part.transfer.lengths.length, companions.length + 1);
  return part.received;
}
export async function transfer(peer, pages) {
  let source = 0,
    active = 0,
    peak = 0;
  await Promise.all(
    Array.from({ length: 4 }, async (_, slot) => {
      for (let i = slot; i < pages.length; i += 4) {
        peak = Math.max(peak, ++active);
        const size = await tile(peer, pages[i]);
        source += size;
        active--;
      }
    }),
  );
  return { source, tiles: pages.length, peak };
}
function watch(peer, x) {
  const wake = Promise.withResolvers();
  list(peer, { since: x.version }).then(wake.resolve, wake.reject);
  wake.promise.catch(() => {});
  return wake.promise;
}
function replacePage(folder, p, num) {
  const file = folder + '/.align52/project/pages/index.json';
  const idx = read(file),
    item = idx[pageAddress(p)];
  assert.equal(item.version, p.version);
  item.version = uuid(100000 + num);
  if (item.version === p.version) item.version = uuid(200000 + num);
  // One atomic revision change. Same underlying source makes invalidation measurable.
  fs.writeFileSync(folder + '/next.json', JSON.stringify(idx, null, 2) + '\n');
  return () => fs.renameSync(folder + '/next.json', file);
}
async function measure(key, round, meter) {
  assert(['1', '3', '10', 'history', 'notes', 'versions', 'bytes', 'nobin'].includes(key));
  const folder = base + '/board' + key;
  const history = !['1', '3', '10'].includes(key);
  const near = history ? [] : read(base + '/boardLayout' + key).sort((a, b) => a - b);
  const sizes = new Map();
  if (!history)
    for (const p of Object.values(read(folder + '/.align52/project/pages/index.json')))
      if (p.state !== 'idea_bin') sizes.set(pageAddress(p), inspect(folder, p));
  const c = await start(base + '/run' + key, undefined, meter);
  const out = { ready: c.ready, welcome: c.welcome };
  const timed = async (label, work) => {
    const a = c.sample(),
      v = await work();
    out[label] = c.elapsed(a);
    return v;
  };
  try {
    let peer = c.peer;
    if (round === 0) await peer.call('project.add', { id, folder });
    await timed('sub', () => peer.call('sub', { collections }));
    await timed('startup', () => peer.call('project.startup', { last: id }));
    await c.quiet();

    let selected, watched;
    for (const state of ['cold', 'warm']) {
      if (state === 'warm') {
        peer.socket.destroy();
        peer = await c.connect();
      }
      const all = c.sample();
      const parts = [];
      let last = all;
      const x = await timed(state + 'List', () =>
        list(peer, {}, (row) => {
          const at = c.sample();
          parts.push({ ...c.elapsed(last, at), pages: row.pages.length });
          last = at;
        }),
      );
      out[state + 'List'].parts = parts;
      const mounted = visible(x);
      const shown = history ? mounted : near.map((i) => mounted[i]);
      assert(x.pages.every((p) => p.form === 'html' && !p.selected));
      const size = (p) => fs.statSync(folder + '/.align52/project/pages/files/' + p.files[0].digest).size;
      const live = x.pages.filter((p) => p.state !== 'idea_bin');
      const p = samplePage(folder, mounted);
      if (!history) assert(shown.includes(p), 'sample page outside viewport');
      selected = p;
      if (history) {
        await timed(state + 'Head', () => peer.call('pages.content', { ...args(p), offset: 0 }));
        continue;
      }
      watch(peer, x);
      const group = await timed(state + 'Stills', () => transfer(peer, shown));
      out[state + 'Canvas'] = { ...c.elapsed(all), ...group };
      Object.assign(out[state + 'Stills'], group);
      out.shape = {
        pages: x.pages.length,
        notes: x.notes.length,
        live: live.length,
        chosenBytes: size(p),
        chosenTotal: sizes.get(pageAddress(p)),
        mounted: mounted.length,
        liveBytes: live.reduce((s, p) => s + sizes.get(pageAddress(p)), 0),
        max: Math.max(...live.map(size)),
        binRows: x.pages.filter((p) => p.state === 'idea_bin').reduce((s, p) => s + bytes(p), 0),
        binDisk: bytes(x.bin_disk),
        notesBytes: bytes(x.notes),
        indexBody: bytes(x),
        fileFields: x.pages.reduce((s, p) => s + bytes(p.files), 0),
      };
      await c.quiet(55);
      await timed(state + 'Open', async () => {
        await Promise.all([
          tile(peer, p),
          (async () => {
            const answer = await peer.call('pages.answer_read', args(p));
            assert(!answer.page_sketch && !Object.keys(answer.sketches).length);
            peer.call('pages.answer_read', { ...args(p), since: answer.version }).catch(() => {});
          })(),
        ]);
      });
    }
    if (!history) {
      // Drop the page-answer waiter; leave only a board subscription.
      peer.socket.destroy();
      peer = await c.connect();
      const prev = await list(peer);
      watched = watch(peer, prev);
      await c.quiet(70);
      const publish = replacePage(folder, selected, round + (meter ? 0 : 100));
      const begin = c.sample();
      publish();
      const x = await watched;
      out.changedList = c.elapsed(begin);
      const changed = x.pages.filter((p, i) => p.version !== prev.pages[i].version);
      assert.equal(changed.length, 1);
      selected = changed[0];
      watch(peer, x);
      await timed('changedStills', () => transfer(peer, changed));
      out.changedCanvas = { ...c.elapsed(begin), tiles: 1, source: out.shape.chosenTotal };
      await c.quiet(80);
      out.changedSettled = c.elapsed(begin);
      peer.socket.destroy();
      peer = await c.connect();
      await timed('changedExplicitList', () => list(peer));
      const every = x.pages.filter((p) => p.state !== 'idea_bin');
      const group = await timed('allMissing', () => transfer(peer, every));
      Object.assign(out.allMissing, group);
      assert.equal(group.source, out.shape.liveBytes);
    }
    for (const [label, p] of [
      ['one', selected],
      ['repeat', selected],
    ]) {
      const arg = args(p);
      const file = await timed(label + 'Head', () => peer.call('pages.content', { ...arg, offset: 0 }));
      out[label + 'Head'].source = file.bytes.length;
      out[label + 'Head'].unused =
        bytes({ name: file.name, title: file.title, pieces: file.pieces, state: file.state }) - 1;
      if (file.next)
        await timed(label + 'Tail', () => peer.call('pages.content', { ...arg, offset: file.next }));
      await timed(label + 'Answer', () => peer.call('pages.answer_read', arg));
      await timed(label + 'File', () => content(peer, p));
      if (!history) await timed(label + 'Tile', () => tile(peer, p));
    }
    if (!history) {
      await timed('status', () => peer.call('core.status'));
      for (const type of ['list', 'head', 'four', 'sinceFour']) {
        const a = c.sample();
        const calls = [];
        if (type === 'list') calls.push(list(peer));
        if (type === 'sinceFour') watch(peer, await list(peer));
        if (type !== 'list')
          for (let j = 0; j < (type === 'head' ? 1 : 4); j++)
            calls.push(peer.call('pages.content', { ...args(selected), offset: 0 }));
        const t = c.sample();
        await peer.call('core.status');
        out[type + 'Delay'] = c.elapsed(t);
        out[type + 'Delay'].fromIssue = performance.now() - a.wall;
        await Promise.all(calls);
        await c.quiet(45);
      }
    }
    return out;
  } finally {
    await c.stop();
  }
}
if (process.argv[1]?.endsWith('/board.mjs')) {
  const meter = !process.argv.includes('--plain');
  const n = Number(process.env.REPS || 7);
  for (const key of process.argv.slice(2).filter((a) => !a.startsWith('--'))) {
    const rows = [];
    for (let i = 0; i < n; i++) {
      const row = await measure(key, i, meter);
      rows.push(row);
      save((meter ? 'board' : 'plain') + key, rows);
      console.log(
        key,
        i,
        row.coldList.wall,
        row.coldCanvas?.wall,
        row.allMissing?.wall,
        row.coldList.io.history?.open,
        row.coldList.requests,
        row.coldCanvas?.tiles,
      );
    }
  }
}
