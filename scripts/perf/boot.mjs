import { start, base, collections, uuid, save } from './peer.mjs';
import { list } from './board.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const watched = ['glance', 'projects', 'prefs', 'questions', 'sessions', 'terminals', 'agents', 'dictations'];
for (const meter of [true, false])
  for (const restored of [false, true]) {
    const rows = [],
      key = (meter ? '' : 'plain') + (restored ? 'restored' : 'first');
    for (let i = 0; i < 7; i++) {
      const data = restored ? base + '/' + (meter ? '' : 'plain') + 'surveyknown' : base + '/' + key + i;
      assert.equal(fs.existsSync(data + '/core.db'), restored);
      const c = await start(data, undefined, meter, 'host');
      const r = {};
      const timed = async (label, work) => {
        const a = c.sample(),
          v = await work();
        r[label] = c.elapsed(a);
        return v;
      };
      try {
        await timed('host', () => c.peer.call('sub', { collections: watched }));
        const page = await timed('page', () => c.connect('page'));
        await timed('sub', () => page.call('sub', { collections }));
        const chosen = await timed('startup', () =>
          page.call('project.startup', restored ? { last: uuid(1) } : {}),
        );
        r.initial = c.elapsed(c.zero);
        if (restored) assert.equal(chosen, uuid(1));
        else await timed('put', () => page.call('put', { c: 'prefs', id: 'setup_hidden', patch: false }));
        await timed('terms', () => page.call('speech.terms'));
        if (restored) {
          const x = await timed('firstIndex', () => list(page));
          r.throughIndex = c.elapsed(c.zero);
          page.call('pages.list', { project_id: chosen, since: x.version }).catch(() => {});
        }
        await c.quiet(180);
        r.settled = c.elapsed(c.zero);
        rows.push(r);
        save(key, rows);
      } finally {
        await c.stop();
      }
    }
  }
