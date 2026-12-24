import fs from 'node:fs';
import { base, start, save, sleep, uuid, collections } from './peer.mjs';
const folder = base + '/boardStill' + (process.env.PERF_PRODUCTION ? 'Join' : '');
fs.cpSync(base + '/board', folder, { recursive: true });
const c = await start(base + '/settled' + (process.env.PERF_PRODUCTION ? 'Join' : ''));
try {
  const { call } = c.peer;
  await call('project.add', { id: uuid(1), folder });
  await call('sub', { collections });
  const args = { project_id: uuid(1) };
  const x = await call('pages.list', args);
  let wakes = 0;
  call('pages.list', { ...args, since: x.version }).then(
    () => wakes++,
    () => {},
  );
  await c.quiet(1000);
  const rows = [];
  for (let i = 0; i < 7; i++) {
    const a = c.sample();
    await sleep(60000);
    rows.push({ ...c.elapsed(a), wakes });
    save('quiet', rows);
  }
} finally {
  await c.stop();
}
