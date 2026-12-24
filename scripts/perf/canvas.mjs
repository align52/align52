// Cost and correctness of a canvas subscription and its first bin opening.
// Keep the full-list control in board.mjs intact. Only numeric counters leave here.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { base, read, save, start, uuid } from './peer.mjs';
import { list } from './board.mjs';

const id = uuid(1);
for (const scale of [1, 10]) {
  const folder = base + '/boardC' + scale;
  if (!fs.existsSync(folder)) fs.cpSync(base + '/board' + (scale === 1 ? '' : scale), folder, {recursive:true});
  for (const meter of [true, false]) {
    const rows = [];
    for (let trial = 0; trial < 7; trial++) {
      const c = await start(fs.mkdtempSync(base + '/board-'), undefined, meter);
      try {
        const { peer } = c;
        const t = c.sample();
        await peer.call('project.add', {id, folder});
        const startList = c.sample();
        const setup = c.elapsed(t, startList);
        const canvas = await list(peer, {canvas:true});
        const open = c.elapsed(startList);

        const a = c.sample();
        const warm = await list(peer, {canvas:true});
        const again = c.elapsed(a);
        assert.equal(canvas.version, warm.version);
        assert(!canvas.bin_disk && !warm.bin_disk);
        const index = folder + '/.align52/project/pages/index.json';
        // The native watch also opens a descriptor. Count complete reads.
        const size = fs.statSync(index).size;
        if (meter) assert.equal((setup.io.index?.read ?? 0) + (open.io.index?.read ?? 0), size);
        for (const step of [setup, open, again]) {
          assert.equal(step.io.history?.open ?? 0, 0);
          if (step === again) assert.equal(step.io.index?.read ?? 0, 0);
        }

        // A watch must still report edits, even without historical accounting.
        const watching = list(peer, {canvas:true, since:canvas.version});
        await peer.call('core.status');
        const data = read(index);
        const page = Object.values(data).find(x => x.state !== 'idea_bin');
        const version = page.version === uuid(60000 + trial) ? uuid(61000 + trial) : uuid(60000 + trial);
        page.version = version;
        const before = c.sample();
        fs.writeFileSync(folder + '/next', JSON.stringify(data, null, 2) + '\n');
        fs.renameSync(folder + '/next', index);
        const next = await watching;
        const edit = c.elapsed(before);
        assert(next.version !== canvas.version && next.pages.some(p => p.version === version));
        assert(!next.bin_disk && !edit.io.history?.open);

        // A request from the bin on this same link must release the parked
        // canvas and return every disk total for exactly that revision.
        const replaced = list(peer, {canvas:true, since:next.version}).then(() => false, () => true);
        const b = c.sample();
        const full = await list(peer);
        const bin = c.elapsed(b);
        assert(await replaced);
        assert(full.bin_disk && full.version === next.version);
        for (const field of ['pages','notes','areas','tidy'])
          assert.deepEqual(full[field], next[field], 'same ' + field);
        const second = await list(peer);
        assert.deepEqual(second.bin_disk, full.bin_disk, 'bin accounting changed');
        rows.push({size, setup, open, again, edit, bin, pages:next.pages.length, binned:next.pages.filter(p => p.state === 'idea_bin').length});
        save((meter ? '' : 'plain') + 'canvas' + scale, rows);
      } finally {
        await c.stop();
      }
    }
  }
}
