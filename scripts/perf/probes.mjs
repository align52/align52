import fs from 'node:fs';
import { base, read, save, start, uuid, collections, dataFrame, sleep } from './peer.mjs';
import { list, visible, content } from './board.mjs';
import { pageAddress } from '../../ui/src/pages/board/model.ts';
import assert from 'node:assert/strict';
const id = uuid(1),
  project = { project_id: id };
const folder = base + '/boardProbe';
if (!fs.existsSync(folder)) fs.cpSync(base + '/board', folder, { recursive: true });
const index = folder + '/.align52/project/pages/index.json';
async function probe(i, meter) {
  const c = await start(base + '/probe' + Number(meter), undefined, meter);
  const peer = c.peer,
    r = {};
  const timed = async (label, work) => {
    const a = c.sample(),
      v = await work();
    r[label] = c.elapsed(a);
    return v;
  };
  try {
    if (!i) await peer.call('project.add', { id, folder });
    await c.quiet(180);
    let idx = read(index);
    const pages = visible({ pages: Object.values(idx) });
    const size = (p) => fs.statSync(folder + '/.align52/project/pages/files/' + p.files[0].digest).size;
    const p = pages.filter((p) => size(p) > 49152).sort((a, b) => size(a) - size(b))[0];
    const name = pageAddress(p);
    for (const phase of ['cold', 'warm', 'changed']) {
      if (phase === 'changed') {
        idx = read(index);
        idx[name].version = uuid(30000 + i);
        fs.writeFileSync(folder + '/temp', JSON.stringify(idx, null, 2) + '\n');
        fs.renameSync(folder + '/temp', index);
        await c.quiet(150);
      }
      const arg = { ...project, name, version: idx[name].version };
      for (const [what, offset] of [
        ['Head', 0],
        ['Tail', 49152],
      ])
        await timed(phase + what, () => peer.call('pages.content', { ...arg, offset }));
      await timed(phase + 'Answer', () => peer.call('pages.answer_read', arg));
      await timed(phase + 'File', () => content(peer, idx[name]));
      await timed(phase + 'List', () => list(peer));
    }
    const pty = await c.connect();
    let owed = 0,
      bytes = 0,
      chunks = 0,
      pong = Promise.withResolvers();
    pty.data = (s, b) => {
      if (b[0] === 88) {
        bytes += b.length;
        chunks++;
        owed += b.length;
        if (owed >= 524288) {
          pty.send({ t: 'credit', s, n: owed });
          owed = 0;
        }
        if (bytes === 5000000) pong.resolve();
      } else pong.resolve();
    };
    const t = c.sample();
    const { s } = await timed('open', () =>
      pty.call('terminal.open', {
        id: uuid(8000 + i),
        start: { project: id, argv: [base + '/pty'] },
        cols: 100,
        rows: 30,
        credit: 1048576,
      }),
    );
    await pong.promise;
    r.firstByte = c.elapsed(t);
    await c.quiet(50);
    const arg = { ...project, name, version: idx[name].version, offset: 0 };
    for (const test of ['base', 'list', 'head', 'four', 'race']) {
      const pending = [];
      const version = test === 'race' ? (await list(peer)).version : null;
      const start = c.sample();
      if (test === 'list') pending.push(list(peer));
      if (version) peer.call('pages.list', { ...project, since: version }).catch(() => {});
      if (test === 'race') await sleep(3); // start the worker before the content calls
      const a = c.sample();
      peer.socket.cork();
      for (let j = 0; j < ({ head: 1, four: 4, race: 4 }[test] ?? 0); j++)
        pending.push(peer.call('pages.content', arg));
      peer.socket.uncork();
      pong = Promise.withResolvers();
      pty.socket.write(dataFrame(s, 'P'));
      await pong.promise;
      r[test + 'Ping'] = c.elapsed(a);
      await Promise.all(pending);
      r[test + 'Done'] = c.elapsed(start);
      await c.quiet(60);
    }
    pong = Promise.withResolvers();
    const begin = c.sample();
    pty.socket.write(dataFrame(s, 'B'));
    await pong.promise;
    r.stream = { ...c.elapsed(begin), bytes, chunks };
    assert.equal(bytes, 5000000);
    pty.socket.write(dataFrame(s, 'Q'));
    await c.quiet();
    return r;
  } finally {
    await c.stop();
  }
}
for (const meter of [true, false]) {
  const rows = [];
  for (let i = 0; i < 7; i++) {
    const r = await probe(i, meter);
    rows.push(r);
    save(meter ? 'probe' : 'plainprobe', rows);
    console.log(i, r.firstByte.wall, r.stream.wall, r.racePing.wall, r.raceDone.loopLockMs);
  }
}
