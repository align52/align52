// Inputs are always a local copy. Give clones their own board areas,
// notes and receipts. Identical immutable pages continue to share digests.
const fs = require('node:fs'),
  path = require('node:path');
const root = path.resolve(__dirname, '../../output/perf');
const src = root + '/board/.align52';
const plan = '/project/',
  index = plan + 'pages/index.json',
  notes = plan + 'pages/notes.json';
const read = (file) => JSON.parse(fs.readFileSync(src + file));
const pages = read(index),
  leaves = read(notes);
function inventory(dir) {
  let files = 0,
    bytes = 0;
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    const s = fs.lstatSync(path.join(dir, f));
    if (s.isSymbolicLink()) throw Error('No links allowed');
    if (s.isFile()) {
      files++;
      bytes += s.size;
    }
  }
  return { files, bytes };
}
function scale(n) {
  const dst = root + '/board' + (n === 1 ? 'B' : n) + '/.align52';
  fs.cpSync(src, dst, { recursive: true, errorOnExist: true, force: false });
  const all = { ...pages },
    paper = { ...leaves };
  for (let i = 1; i < n; i++) {
    const pre = 'x' + i + '-';
    const rename = (id) => (id?.length === 53 ? id.slice(0, -1) + ((parseInt(id.at(-1), 16) + i) % 16).toString(16) : id);
    const move = (row) => {
      if (row.place) row.place.y += 4000 * i;
      row.version = rename(row.version);
      return row;
    };
    for (const [k, p] of Object.entries(pages)) {
      const row = move(structuredClone(p));
      if (p.area) row.area = pre + p.area;
      else row.name = pre + p.name;
      row.threads = row.threads.map((t) => pre + t);
      all[pre + k] = row;
    }
    for (const [k, p] of Object.entries(leaves)) {
      const row = move(structuredClone(p));
      row.id = pre + k;
      if (row.on) row.on = pre + row.on;
      paper[row.id] = row;
    }
    const records = plan + 'record/';
    for (const file of fs.readdirSync(src + records)) {
      const row = read(records + file);
      row.id = rename(row.id);
      for (const block of row.blocks || []) block.at = block.at.replace(/^page\//, 'page/' + pre);
      fs.writeFileSync(dst + records + row.id + '.jsonl', JSON.stringify(row) + '\n', { flag: 'wx' });
    }
    // Preserve the on-disk scale of ancillary files and the blob store too,
    // without substituting artificial bytes into rendered pages.
    fs.cpSync(src, dst + '/replica-' + i, {
      recursive: true,
      filter: (f) => ![src + plan + 'record', src + notes, src + index].includes(f),
    });
  }
  if (n > 1)
    for (const [f, v] of [
      [index, all],
      [notes, paper],
    ])
      fs.writeFileSync(dst + f, JSON.stringify(v, null, 2) + '\n');
  return { ...inventory(dst), pages: Object.keys(all).length, notes: Object.keys(paper).length };
}
const base = inventory(src);
const data = {
  base: {
    ...base,
    pages: Object.keys(pages).length,
    notes: Object.keys(leaves).length,
    binned: Object.values(pages).filter((p) => p.state === 'idea_bin').length,
    records: fs.readdirSync(src + plan + 'record').length,
  },
};
for (const n of [1, 3, 10]) data[n] = scale(n);
fs.writeFileSync(root + '/results/corpus.json', JSON.stringify(data, null, 2));
console.log(data);
