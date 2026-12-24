// A preview subscriber has already received the snapshot and parked a watch.
// The Project tab owns a fresh BoardStills, even when the list is shared.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { base, read, save, start, uuid } from './peer.mjs';
import { args, inspect, list, transfer, visible, samplePage } from './board.mjs';

const project_id = uuid(1);
const folder = base + '/boardShared';
fs.cpSync(base + '/board', folder, { recursive: true });
const near = read(base + (process.env.ORIGINAL_VIEW ? '/boardOriginalLayout' : '/boardLayout1')).sort((a, b) => a - b);
// A larger replay can include the next real tile if the current viewport has fewer than eight.
if (process.env.EXTRA_TILE) near.push(...process.env.EXTRA_TILE.split(',').map(Number));
for (const meter of [true, false]) {
  const rows = [],
    key = (meter ? '' : 'plain') + (process.env.EXTRA_TILE ? 'eight' : 'shared');
  for (let i = 0; i < 7; i++) {
    const c = await start(base + '/' + key, undefined, meter);
    try {
      const { peer } = c;
      if (i === 0) await peer.call('project.add', { id: project_id, folder });
      await c.quiet();
      const index = await list(peer);
      peer.call('pages.list', { project_id, since: index.version }).catch(() => {});
      const tiles = visible(index),
        shown = near.map((n) => tiles[n]);
      for (const p of shown) inspect(folder, p);
      await c.quiet();
      const t = c.sample();
      const g = await transfer(peer, shown);
      const shared = { ...c.elapsed(t), ...g };
      const p = samplePage(folder, shown);
      const a = await peer.call('pages.answer_read', args(p));
      // Same-link status orders the measurement after the parked call.
      const begin = c.sample();
      peer.call('pages.answer_read', { ...args(p), since: a.version }).catch(() => {});
      await peer.call('core.status');
      const park = c.elapsed(begin);
      assert.equal(park.frames, 1);
      rows.push({ shared, park });
      save(key, rows);
    } finally {
      await c.stop();
    }
  }
}
