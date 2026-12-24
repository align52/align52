// Fixed viewport control alongside board.mjs's component viewport (which
// multiplies with the board). Select the original pages by address, since
// scaled copies can sort between them.
import assert from 'node:assert/strict';
import {base, read, save, start, uuid} from './peer.mjs';
import {inspect, list, transfer, visible} from './board.mjs';
import {pageAddress} from '../../ui/src/pages/board/model.ts';

const ordinals = read(base + (process.env.ORIGINAL_VIEW ? '/boardOriginalLayout' : '/boardLayout1'));
let names, volume;
for (const n of [1,3,10]) {
  const folder = base + '/board' + n;
  for (const meter of [true,false]) {
    const c = await start(base + '/fixed' + n, undefined, meter);
    try {
      const project_id = uuid(1);
      await c.peer.call('project.add', {id:project_id,folder});
      const index = await list(c.peer, {canvas:true});
      const tiles = visible(index);
      names ??= ordinals.map(i => pageAddress(tiles[i]));
      const find = pages => names.map(name => pages.find(p => pageAddress(p) === name));
      const source = find(index.pages).reduce((size,p) => size + inspect(folder,p),0);
      volume ??= source;
      assert.equal(source,volume);
      const rows = [];
      for (let i=0;i<7;i++) {
        const peer = await c.connect();
        await c.quiet();
        const t = c.sample();
        const view = await list(peer,{canvas:true});
        peer.call('pages.list',{project_id,canvas:true,since:view.version}).catch(()=>{});
        const fetched = await transfer(peer,find(view.pages));
        const elapsed = c.elapsed(t);
        assert.equal(fetched.source,volume);
        assert.equal(elapsed.io.history?.open ?? 0,0);
        assert.equal(elapsed.io.index?.read ?? 0,0);
        rows.push({...elapsed,...fetched});
        peer.socket.destroy();
      }
      save((meter ? '' : 'plain') + 'fixed' + n, rows);
    } finally { await c.stop(); }
  }
}
