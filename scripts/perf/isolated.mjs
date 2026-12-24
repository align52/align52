// Take the first explicit page requests after startup, with later calls in the same process.
// Also exercise a body edit by publishing a new digest, with the blob staged ahead of time.
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { base, read, save, start, uuid, collections, sleep } from './peer.mjs';
import { list, visible, content } from './board.mjs';
import { pageAddress } from '../../ui/src/pages/board/model.ts';
import assert from 'node:assert/strict';
const id = uuid(1);
for (const scale of [1, 3, 10]) {
  const folder = base + '/boardWeb' + scale,
    data = base + '/isolated' + scale;
  const root = folder + '/.align52/project/pages/',
    file = root + 'index.json';
  const original = read(file),
    pages = visible({ pages: Object.values(original) });
  const size = (p) => fs.statSync(root + 'files/' + p.files[0].digest).size;
  const p = pages.filter((p) => size(p) > 49152).sort((a, b) => size(a) - size(b))[0];
  const name = pageAddress(p);
  const large = pages.sort((a, b) => size(b) - size(a))[0];
  const body = fs.readFileSync(root + 'files/' + p.files[0].digest);
  const initial = await start(data);
  try {
    await initial.peer.call('project.add', { id, folder });
    await initial.quiet();
  } finally {
    await initial.stop();
  }
  for (const meter of [true, false]) {
    const rows = [];
    for (let i = 0; i < 7; i++) {
      const c = await start(data, undefined, meter);
      const peer = c.peer,
        r = {};
      const timed = async (label, work) => {
        const a = c.sample(),
          v = await work();
        r[label] = c.elapsed(a);
        return v;
      };
      try {
        await peer.call('sub', { collections });
        await peer.call('project.startup', { last: id });
        r.window = c.elapsed(c.zero);
        await c.quiet();
        r.settled = c.elapsed(c.zero);
        const idx = read(file),
          item = idx[name];
        const blob = Buffer.concat([body, Buffer.from('<!--' + Number(meter) + i + '-->')]);
        const hash = createHash('sha256').update(blob).digest('hex');
        fs.writeFileSync(root + 'files/' + hash, blob);
        for (const state of ['cold', 'warm', 'edited']) {
          if (state === 'edited') {
            item.version = uuid(50000 + i + Number(meter) * 10);
            item.files[0].digest = hash;
            fs.writeFileSync(folder + '/publish', JSON.stringify(idx, null, 2) + '\n');
            fs.renameSync(folder + '/publish', file);
            await c.quiet(100);
          }
          const arg = { project_id: id, name, version: item.version };
          const head = await timed(state + 'Head', () => peer.call('pages.content', { ...arg, offset: 0 }));
          const tail = await timed(state + 'Tail', () =>
            peer.call('pages.content', { ...arg, offset: head.next }),
          );
          assert.equal(head.bytes.length + tail.bytes.length, state === 'edited' ? blob.length : size(item));
          await timed(state + 'Answer', () => peer.call('pages.answer_read', arg));
          await timed(state + 'Main', () => content(peer, item));
          await timed(state + 'List', () => list(peer));
        }
        await timed('largeHead', () =>
          peer.call('pages.content', {
            project_id: id,
            name: pageAddress(large),
            offset: 0,
            version: large.version,
          }),
        );
        const x = await list(peer);
        const from = c.sample();
        const wait = peer.call('pages.list', { project_id: id, since: x.version });
        wait.catch(() => {});
        await c.quiet();
        r.park = c.elapsed(from);
        assert.equal(r.park.frames, 0);
        if (scale === 1) {
          const staged = folder + '/.align52/drafts/perf-only.html';
          await timed('loose', async () => {
            fs.writeFileSync(staged, '<p>' + i + '</p>');
            await sleep(1000);
          });
          assert.equal(r.loose.frames, 0);
        }
        rows.push(r);
        save((meter ? 'isolated' : 'plainisolated') + scale, rows);
        console.log(scale, i, r.coldHead.cpu, r.park.io.history?.open, r.editedList.wall);
      } finally {
        await c.stop();
      }
    }
  }
}
