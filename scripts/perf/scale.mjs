import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { base, dir, read, save } from './peer.mjs';
import assert from 'node:assert/strict';
const src = base + '/board/.align52',
  project = src + '/project',
  pages = project + '/pages';
function files(d) {
  return fs
    .readdirSync(d, { recursive: true })
    .map((f) => d + '/' + f)
    .filter((f) => {
      const s = fs.lstatSync(f);
      assert(!s.isSymbolicLink());
      return s.isFile();
    });
}
const stats = {};
function size(key, d) {
  const paths = files(d);
  stats[key] = {
    files: paths.length,
    bytes: paths.reduce((a, f) => a + fs.statSync(f).size, 0),
    records: paths.filter((p) => p.includes('/record/') && p.endsWith('.jsonl')).length,
    pages: Object.keys(read(d + '/project/pages/index.json')).length,
    notes: Object.keys(read(d + '/project/pages/notes.json')).length,
  };
}
size('source', src);
const index = read(pages + '/index.json'),
  notes = read(pages + '/notes.json');
const pretty = (file, v) => fs.writeFileSync(file, JSON.stringify(v, null, 2) + '\n');
for (const [key, n] of Object.entries({ 1: 1, 3: 3, 10: 10, history: 1, notes: 1, nobin: 1 })) {
  const dst = base + '/board' + key + '/.align52',
    p = dst + '/project/pages';
  assert(!fs.existsSync(dst), 'use a fresh destination');
  fs.cpSync(src, dst, { recursive: true });
  const all = structuredClone(index),
    memo = structuredClone(notes);
  for (let i = 1; i < Math.max(n, key === 'notes' || key === 'history' ? 10 : 1); i++) {
    const prefix = 'r' + i + '-',
      addr = (a) => (a ? prefix + a : a);
    if (key !== 'history')
      for (const [id, note] of Object.entries(notes)) {
        memo[addr(id)] = { ...note, id: addr(id), on: key === 'notes' ? note.on : addr(note.on) };
      }
    if (key === 'notes') continue;
    const hashes = new Map();
    if (key !== 'history') {
      // Distinct content-addressed blobs. Suffix is inert for the measured HTML.
      for (const f of fs.readdirSync(pages + '/files')) {
        const bytes = Buffer.concat([
          fs.readFileSync(pages + '/files/' + f),
          Buffer.from('<!--' + i + '-->'),
        ]);
        const hash = createHash('sha256').update(bytes).digest('hex');
        hashes.set(f, hash);
        fs.writeFileSync(p + '/files/' + hash, bytes);
      }
      for (const f of fs.readdirSync(src + '/drafts'))
        fs.copyFileSync(src + '/drafts/' + f, dst + '/drafts/' + prefix + f);
    }
    function page(row) {
      if (row.area) row.area = addr(row.area);
      else row.name = addr(row.name);
      row.threads = row.threads.map(addr);
      for (const f of [...row.files, ...row.pieces.flatMap((x) => (x.source ? [x.source.file] : []))])
        f.digest = hashes.get(f.digest) ?? f.digest;
      return row;
    }
    if (key !== 'history')
      for (const [id, row] of Object.entries(index)) all[addr(id)] = page(structuredClone(row));
    for (const f of fs.readdirSync(project + '/record')) {
      if (!f.endsWith('.jsonl')) continue;
      const r = read(project + '/record/' + f);
      r.id += prefix;
      if (key !== 'history') {
        for (const b of r.blocks ?? []) {
          if (!b.at.startsWith('page/')) continue;
          b.at = 'page/' + addr(b.at.slice(5));
          if (b.previous) b.previous = JSON.stringify(page(JSON.parse(b.previous)));
        }
        if (r.action === 'renamed area') r.place = addr(r.place);
      }
      fs.writeFileSync(
        dst + '/project/record/' + f.replace('.jsonl', prefix + '.jsonl'),
        JSON.stringify(r) + '\n',
      );
    }
  }
  if (key === 'nobin')
    for (const row of Object.values(all)) {
      if (row.state === 'idea_bin') {
        row.state = 'truth';
        delete row.binned;
      }
      for (const piece of row.pieces) if (piece.state === 'idea_bin') piece.state = 'truth';
    }
  if (n > 1 || key === 'nobin') pretty(p + '/index.json', all);
  if (n > 1 || key === 'notes') pretty(p + '/notes.json', memo);
  size(key, dst);
}
save('inventory', stats);
console.log(stats);
