import { spawnSync } from 'node:child_process';
import { base, frame, start, uuid, save } from './peer.mjs';
import { list, visible, samplePage } from './board.mjs';
import { pageAddress } from '../../ui/src/pages/board/model.ts';
import assert from 'node:assert/strict';
const c = await start(base + '/bench');
try {
  const project_id = uuid(1);
  await c.peer.call('project.add', { id: project_id, folder: base + '/boardProbe' });
  const p = samplePage(base + '/boardProbe', visible(await list(c.peer)));
  const args = { project_id, name: pageAddress(p), version: p.version, offset: 0 };
  const page = await c.peer.call('pages.content', args);
  assert.equal(page.bytes.length, 49152);
  const request = frame({ t: 'call', id: 1, name: 'pages.content', args });
  const run = spawnSync(base + '/units', [], {
    input: JSON.stringify([page, [...request]]),
    timeout: 90000,
    env: {},
  });
  assert.equal(run.status, 0);
  save('units', JSON.parse(run.stdout));
} finally {
  await c.stop();
}
