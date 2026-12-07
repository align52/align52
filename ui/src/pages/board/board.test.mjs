import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPageSnapshot, watchPageIndex } from './feed.ts';
import { computeBoardLayout, includeEmptyAreas, nextDetailLevel } from './layout.ts';
import { pageAddress, boardCounts, binnedItems, findBoardPage } from './model.ts';
import { beginPlacement, confirmPlacement, reconcilePlacement, revertPlacement } from './placement.ts';
import { reconcileLeaving, visibleStateMap } from './leaving.ts';
import { CELL } from '../../kit/dither.ts';
import { FIBRES, fibrePath, routedCourse } from '../../kit/thread.ts';
import { matchDeclaredPiece } from './pieces.ts';

function page(name, area, more = {}) {
  return { name, area, title:name, state:'truth', pieces:[], threads:[], anchors:[], files:[],
    form:'html', maker:{agent:'claude',session:null}, version:'a', time:1, described_files_changed:false, ...more };
}
const arch = page('schema','store',{pieces:[{name:'lap',state:'truth'},{name:'old',state:'idea_bin'}]});
const pool = page('poolside','interface',{threads:['store/schema/lap','store/schema','store/schema/missing']});
const draft = page('pool','interface',{state:'draft',threads:['store/schema','interface/poolside']});
test('place a new draft beside its dependency and gather cross-area edges at overview scale', () => {
  const project = [arch,pool,draft,page('overview',null,{threads:['interface/poolside']})];
  const layout = computeBoardLayout(project);
  assert.equal(layout.areas.length,2);
  assert.deepEqual(layout.topLevel.map(p => p.address),['overview']);
  assert.equal(layout.threads.length,4);
  const gathered = layout.bundles.find(b => b.toId === 'area:store');
  assert.deepEqual([gathered.count,gathered.truthCount,gathered.draftCount],[2,1,1]);
  const stored = Object.fromEntries(layout.positions);
  stored['interface/poolside'] = {x:-720,y:288};
  const moved = computeBoardLayout([arch,pool,draft,page('child','interface',{threads:['interface/poolside']})],stored);
  assert.deepEqual(moved.positions.get('interface/poolside'),stored['interface/poolside']);
  assert.equal(moved.positions.get('interface/child').x,-360);
  assert.equal(nextDetailLevel('overview',.47),'overview');
  assert.equal(nextDetailLevel('near',.47),'near');
});
test('optimistic board placements stay put across stale snapshots, settle after confirm, and revert once on refusal', () => {
  const start = page('streaks', 'data-model', { place: { x: 48, y: 72 } });
  const moved = { ...start, place: { x: 120, y: 96 } };
  let pending = beginPlacement(new Map(), { 'data-model/streaks': { x: 48, y: 72 } }, 1, { 'data-model/streaks': { x: 120, y: 96 } });
  assert.deepEqual(pending.get('data-model/streaks')?.place, { x: 120, y: 96 });
  // A stale snapshot arriving while pages.edit is still in flight keeps the drop coordinate.
  pending = reconcilePlacement(pending, [start]);
  assert.deepEqual(pending.get('data-model/streaks')?.place, { x: 120, y: 96 });
  // Confirming marks it settled until the matching snapshot arrives.
  pending = confirmPlacement(pending, [start], 1);
  assert.equal(pending.get('data-model/streaks')?.settled, true);
  pending = reconcilePlacement(pending, [moved]);
  assert.equal(pending.size, 0);
  // A refused placement restores its prior coordinate without clobbering a newer drag on the same tile.
  let raced = beginPlacement(new Map(), { 'data-model/streaks': { x: 48, y: 72 } }, 2, { 'data-model/streaks': { x: 96, y: 72 } });
  raced = beginPlacement(raced, { 'data-model/streaks': { x: 96, y: 72 } }, 3, { 'data-model/streaks': { x: 168, y: 120 } });
  const staleRefusal = revertPlacement(raced, 2);
  assert.deepEqual(staleRefusal.pending.get('data-model/streaks')?.place, { x: 168, y: 120 });
  assert.deepEqual(staleRefusal.restored, {});
  const refused = revertPlacement(staleRefusal.pending, 3);
  assert.equal(refused.pending.size, 0);
  assert.deepEqual(refused.restored, { 'data-model/streaks': { x: 48, y: 72 } });
  assert.equal(findBoardPage([arch], 'store/schema/lap'), arch);
});
test('unresolved and retired pieces never create phantom edges', () => {
  assert.equal(computeBoardLayout([arch,page('note',null,{threads:['store/schema/old','store/schema/missing']})]).threads.length,0);
  assert.ok(Number.isFinite(computeBoardLayout([page('constructor',null)]).bounds.w));
});
test('count whole retired pages once and retained pieces by their assigned address', () => {
  const binned = {...draft,state:'idea_bin'};
  assert.deepEqual(boardCounts([arch,pool,binned]),{visible:2,truth:2,draft:0,changed:0,bin:2,empty:false});
  assert.deepEqual(binnedItems([arch,binned]).map(p=>p.address),['interface/pool','store/schema/old']);
});
test('dissolve only on departure, cancel on take-back, never replay a repeated retirement', () => {
  const retired = {...draft,state:'idea_bin'};
  const start = reconcileLeaving(visibleStateMap([draft]),[retired],new Map());
  assert.deepEqual(start.started,[pageAddress(draft)]);
  assert.deepEqual(reconcileLeaving(new Map(),[retired],start.leaving).started,[]);
  assert.deepEqual(reconcileLeaving(new Map(),[draft],start.leaving).cancelled,[pageAddress(draft)]);
  assert.equal(reconcileLeaving(new Map(),[retired],new Map()).leaving.size,0);
});
test('saved selectors resolve to the assigned name, including colliding normalized operations', () => {
  const pieces = [{name:'paper-option-option',selector:'paper'},{name:'paper-option',selector:'paper-option'},
    {name:'get-a',selector:'get /a'},{name:'get-a-2',selector:'get /{a}'}];
  assert.equal(matchDeclaredPiece('paper',pieces),'paper-option-option');
  assert.equal(matchDeclaredPiece('GET /{a}',pieces),'get-a-2');
  assert.equal(matchDeclaredPiece('get a',pieces),null);
  assert.equal(matchDeclaredPiece('pap',pieces),null);
});
test('a stale cursor discards its partial list; since is absent from page two and the restart', async () => {
  const cursor={version:'b',after:'first'}, calls=[];
  const replies=[{version:'b',areas:[],pages:[draft],next:cursor},{code:'conflict'},
    {version:'c',areas:['x'],pages:[pool],next:{...cursor,version:'c'}},{version:'c',areas:['x'],pages:[arch]}];
  const result=await fetchPageSnapshot({list:async args=>{
    calls.push(args); const r=replies.shift(); if(r.code) throw r; return r;
  }},'p','a');
  assert.deepEqual(result.pages,[pool,arch]);
  assert.deepEqual(calls.map(c=>[c.since,c.cursor?.version]),[['a',undefined],[undefined,'b'],[undefined,undefined],[undefined,'c']]);
});
test('wait on completed version, and release a wait without publishing after unmount', async () => {
  const calls=[], snapshots=[];
  const pending=Promise.withResolvers(), subscribed=Promise.withResolvers();
  const stop=watchPageIndex({list:async args=>{
    calls.push(args);
    if(args.since) { subscribed.resolve(); return pending.promise; }
    return {version:'one',areas:[],pages:[]};
  }},'project',{onSnapshot:s=>snapshots.push(s),onError:assert.fail});
  await subscribed.promise;
  stop();
  pending.resolve({version:'two',areas:[],pages:[]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(snapshots.map(s=>s.version),['one']);
  assert.deepEqual(calls.map(c=>c.since),[undefined,'one',undefined]);
});

test('an area reported by the index keeps its region when only a retired page remains', () => {
  const retired = {...arch,state:'idea_bin'};
  const layout = includeEmptyAreas(computeBoardLayout([]), ['store'], [retired],
    {'store/schema':{x:96,y:144}});
  assert.equal(layout.boxes.size,0);
  assert.deepEqual(layout.areas.map(a=>[a.name,a.total,a.box.x,a.box.y]),[['store',0,72,96]]);
});

test('a new cross-area page joins the side of its area nearest the dependency', () => {
  const members = [page('west','work'),page('east','work'),page('target','other')];
  const positions = {'work/west':{x:0,y:0},'work/east':{x:1200,y:0},'other/target':{x:2400,y:0}};
  const layout = computeBoardLayout([...members,page('new','work',{threads:['other/target']})],positions);
  const added = layout.positions.get('work/new');
  assert.deepEqual(added,{x:1560,y:0});
  assert.ok(layout.areas.find(a=>a.name==='work').box.w < 2400);
});

test('threads leave and land on edges and clear every intervening tile and foreign area', async () => {
  const {threadRoute} = await import('./route.ts');
  for (const count of [12,30]) {
    const pages = Array.from({length:count}, (_,i) => {
      const area = Math.floor(i/(count/3)), index = i%(count/3);
      const target = index ? i-1 : i ? 0 : count-1;
      return page('p'+i, 'area'+area, {threads:['area'+Math.floor(target/(count/3))+'/p'+target]});
    });
    const layout = computeBoardLayout(pages);
    assert.equal(layout.threads.length, count);
    for(const thread of layout.threads) {
      const {from,to,fromBox,toBox} = thread;
      const obstacles = [...layout.boxes].filter(([key]) => key !== from && key !== to).map(([,box])=>box);
      obstacles.push(...layout.areas.filter(a=>![from.split('/')[0],to.split('/')[0]].includes(a.name)).map(a=>a.box));
      const path=threadRoute(fromBox,toBox,obstacles);
      assert.ok(path.length>=2, thread.key);
      const onEdge=(p,b)=>(p.x===b.x || p.x===b.x+b.w) && p.y>=b.y && p.y<=b.y+b.h ||
        (p.y===b.y || p.y===b.y+b.h) && p.x>=b.x && p.x<=b.x+b.w;
      assert.ok(onEdge(path[0],fromBox) && onEdge(path.at(-1),toBox),thread.key);
      const strand = routedCourse(path, CELL / 2);
      const drawn = FIBRES.map(fibre => [...fibrePath(strand, fibre).matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)]
        .map(([,x,y]) => ({x:Number(x), y:Number(y)})));
      assert.equal(new Set(drawn.map(fibre => JSON.stringify(fibre[0]))).size, 5);
      assert.equal(new Set(drawn.map(fibre => JSON.stringify(fibre.at(-1)))).size, 1);
      const end = drawn[0].at(-1), port = path.at(-1);
      assert.equal(Math.hypot(end.x-port.x, end.y-port.y), CELL/2);
      for (const p of drawn.flat()) {
        assert.ok(obstacles.every(b => p.x <= b.x || p.x >= b.x+b.w || p.y <= b.y || p.y >= b.y+b.h), thread.key);
      }
      for(let i=1;i<path.length;i++){
        const a=path[i-1],b=path[i];
        assert.ok(a.x===b.x || a.y===b.y);
        for(const box of obstacles) assert.ok(Math.max(a.x,b.x)<box.x || Math.min(a.x,b.x)>box.x+box.w ||
          Math.max(a.y,b.y)<box.y || Math.min(a.y,b.y)>box.y+box.h,thread.key);
      }
    }
  }
});
