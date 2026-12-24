import test from 'node:test';
import { compactPath, folderName, folders, machineMap, waiting } from './machine-map.ts';
import { buildListGroups, searchBoard } from './find.ts';
import { SharedRead } from './shared-read.ts';
import assert from 'node:assert/strict';
import { fetchPageSnapshot, watchPageIndex } from './feed.ts';
import { computeBoardLayout, includeEmptyAreas, includePublished, nextDetailLevel, topicsOf, TILE_W, TILE_H, BYLINE_H, AREA_PAD, ROW_GAP } from './layout.ts';
import {
  pageAddress, publicationControls,
  boardCounts,
  binnedItems,
  binArrivals,
  binCountdown,
  binCountWords,
  binHeadLine,
  leavesIn,
  emptyBinLabel,
  emptyBinVersions,
  formatBinTime,
  formatBytes,
  formatDigestPath,
  findBoardPage,
  boardNotes,
  cardLinks,
} from './model.ts';
import { BAR, barStop, fromBar, gridAt, percent, toBar, ZOOM } from '../../workspace/board-scale.ts';
import { readLabel, leafPlacement, foldsLeaf } from './leaf-layout.ts';
import { dropOrder, orderOf, ranksFor } from './order.ts';
import { beginPlacement, confirmPlacement, reconcilePlacement, revertPlacement } from './placement.ts';
import { reconcileLeaving, visibleStateMap } from './leaving.ts';
import { overlaps } from '../../workspace/part-canvas.ts';

function page(name, area, more = {}) {
  return { name, area, title:name, state:'truth', pieces:[], threads:[], anchors:[], files:[],
    form:'html', maker:{agent:'claude',session:null}, version:'a', time:1, described_files_changed:false, ...more };
}
const arch = page('schema','store',{pieces:[{name:'lap',state:'truth'},{name:'old',state:'idea_bin'}]});
const pool = page('poolside','interface',{threads:['store/schema/lap','store/schema','store/schema/missing']});
const draft = page('pool','interface',{state:'draft',threads:['store/schema','interface/poolside']});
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
test('unresolved and retired pieces never join a topic', () => {
  assert.equal(topicsOf([arch,page('note','store',{threads:['store/schema/old','store/schema/missing']})]).size,0);
  assert.ok(Number.isFinite(computeBoardLayout([page('constructor',null)]).bounds.w));
});
test('count whole retired pages once and retained pieces by their assigned address', () => {
  const binned = {...draft,state:'idea_bin'};
  assert.deepEqual(boardCounts([arch,pool,binned]),{visible:2,truth:2,draft:0,changed:0,bin:2,empty:false});
  assert.deepEqual(binnedItems([arch,binned]).map(p=>p.address),['interface/pool','store/schema/old']);
});
test('bin entries carry binning agent metadata, disk files, unread arrivals, and empty-bin labels', () => {
  const now = Date.UTC(2026, 11, 8, 11, 0, 0);
  const twoMinAgo = now - 2 * 60_000;
  const morning = Date.UTC(2026, 11, 8, 9, 12, 0);
  const yesterday = Date.UTC(2026, 11, 7, 14, 0, 0);
  const login = page('login-flow', null, {
    state: 'idea_bin',
    version: 'v-login',
    binned: { by: { agent: 'claude', session: 's1' }, reason: 'Replaced by login-flow-2', at: twoMinAgo },
  });
  const exp = page('export', null, {
    version: 'v-export',
    maker: { agent: 'codex', session: null },
    pieces: [
      { name: 'old-table', state: 'idea_bin', binned: { by: { agent: 'claude', session: 's1' }, reason: 'Replaced by timeline', at: twoMinAgo } },
      { name: 'timeline', state: 'truth' },
    ],
  });
  const vite = page('vite-upgrade', null, {
    state: 'idea_bin',
    version: 'v-vite',
    maker: { agent: 'codex', session: null },
    binned: { by: { agent: 'codex', session: 's2' }, reason: 'Went to Vite 7', at: morning },
  });
  const ended = page('retry-banner', null, {
    state: 'idea_bin',
    version: 'v-retry',
    binned: { by: { agent: 'claude', session: 's0' }, reason: 'Untouched 14 days', at: yesterday, automatic: true },
  });
  const mine = page('empty-states', null, {
    state: 'idea_bin',
    version: 'v-empty',
    binned: { by: { agent: 'you', session: null }, at: twoMinAgo },
  });
  const disk = {
    entries: [
      { address: 'login-flow', bytes: 1_300_000, files: [{ version: 2, digest: '3f9a1234567890c21', bytes: 421_888, shared: false }] },
      { address: 'export/old-table', bytes: 18_432, files: [] },
    ],
    file_count: 1,
    total_bytes: 1_300_000,
  };
  const items = binnedItems([login, exp, vite, ended, mine], disk);
  assert.equal(items.find((i) => i.address === 'login-flow')?.binnedBy, 'claude');
  assert.equal(items.find((i) => i.address === 'login-flow')?.files.length, 1);
  assert.equal(items.find((i) => i.address === 'export/old-table')?.maker, 'codex');
  assert.equal(items.find((i) => i.address === 'export/old-table')?.binnedBy, 'claude');
  assert.equal(items.find((i) => i.address === 'retry-banner')?.binnedAutomatic, true);

  // Person-binned items never count as unseen agent arrivals.
  const arrivals = binArrivals(items, yesterday);
  assert.equal(arrivals.count, 3);
  assert.deepEqual(arrivals.agents, ['claude', 'codex']);
  assert.equal(binArrivals(items, twoMinAgo).count, 0);

  assert.equal(emptyBinLabel(5, 2), 'Delete all 7 for good');
  assert.equal(emptyBinLabel(10, 0, 1), 'Delete all 11 for good');
  assert.equal(emptyBinLabel(1, 0), 'Delete 1 page for good');
  assert.equal(emptyBinLabel(0, 1), 'Delete 1 piece for good');
  assert.equal(emptyBinLabel(0, 0, 1), 'Delete 1 note for good');
  assert.deepEqual(emptyBinVersions(items), {
    'login-flow': 'v-login',
    export: 'v-export',
    'vite-upgrade': 'v-vite',
    'retry-banner': 'v-retry',
    'empty-states': 'v-empty',
  });
  assert.equal(formatBytes(412 * 1024), '412 KB');
  assert.equal(formatBytes(Math.round(1.3 * 1024 * 1024)), '1.3 MB');
  assert.equal(formatDigestPath('3f9a1234567890c21'), 'pages/files/3f9a…c21');
  assert.equal(formatBinTime(twoMinAgo, now, true), '2 min');
  assert.equal(formatBinTime(morning, now, true), '9:12 AM');
  assert.equal(formatBinTime(yesterday, now, true), 'Yesterday');
});
test('time on the board: a draft counts down its last three days, a bin entry says when it leaves, the bin counts in words', () => {
  const now = Date.UTC(2026, 11, 16, 10, 0, 0);
  const day = 86_400_000;
  // A draft's card says nothing until three days before time moves it.
  assert.equal(binCountdown(undefined, now, true), undefined);
  assert.equal(binCountdown(now + 4 * day, now, true), undefined);
  assert.equal(binCountdown(now + 3 * day, now, true), 'to the bin in 3 days');
  assert.equal(binCountdown(now + 2 * day + 3_600_000, now, true), 'to the bin in 2 days');
  assert.equal(binCountdown(now + day, now, true), 'to the bin tomorrow');
  assert.equal(binCountdown(now + 3_600_000, now, true), 'to the bin today');
  assert.equal(binCountdown(now - 3_600_000, now, true), 'to the bin today');
  assert.equal(leavesIn(now + 29 * day, now, true), 'leaves in 29 days');
  assert.equal(leavesIn(now + day, now, true), 'leaves tomorrow');
  assert.equal(leavesIn(undefined, now, true), undefined);
  // The core's due times reach entries by address, a note as note:<id>.
  const gone = page('old', 'app', { state: 'idea_bin', binned: { by: { agent: 'claude', session: 's' }, reason: 'Untouched 14 days', at: now, automatic: true } });
  const kept = page('kept', 'app', { pieces: [{ name: 'side', state: 'idea_bin' }] });
  const note = { id: 'thought', text: 'Thought', maker: { agent: 'you', session: null }, time: now, version: 'n',
    binned: { by: { agent: 'you', session: null }, at: now } };
  const due = { 'app/old': now + 30 * day, 'app/kept/side': now + day, 'note:thought': now + 2 * day };
  const items = binnedItems([gone, kept], null, [note], due);
  assert.deepEqual(Object.fromEntries(items.map(i => [i.address, i.leaves])),
    { 'app/old': now + 30 * day, 'app/kept/side': now + day, thought: now + 2 * day });
  // With the bin span at never the core sends no times, and the entry says nothing about leaving.
  assert.ok(binnedItems([gone], null, [], {}).every(i => i.leaves === undefined));
  assert.equal(binCountWords(10, 0, 1, 18), '10 pages, 1 note, 18 version files');
  assert.equal(binCountWords(1, 2, 0, 0), '1 page, 2 pieces');
  assert.equal(binHeadLine(11, Math.round(2.1 * 1024 * 1024)), '11 items, 2.1 MB');
  assert.equal(binHeadLine(1, 0), '1 item');
  assert.equal(binHeadLine(0, 0), 'Empty');
});
test('dissolve only on departure, cancel on take-back, never replay a repeated retirement', () => {
  const retired = {...draft,state:'idea_bin'};
  const start = reconcileLeaving(visibleStateMap([draft]),[retired],new Map());
  assert.deepEqual(start.started,[pageAddress(draft)]);
  assert.deepEqual(reconcileLeaving(new Map(),[retired],start.leaving).started,[]);
  assert.deepEqual(reconcileLeaving(new Map(),[draft],start.leaving).cancelled,[pageAddress(draft)]);
  assert.equal(reconcileLeaving(new Map(),[retired],new Map()).leaving.size,0);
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
test('stopping a board watch on a closing project sends no replacement list call and suppresses errors', async () => {
  const calls=[], errors=[];
  const pending=Promise.withResolvers(), subscribed=Promise.withResolvers();
  let open=true;
  const stop=watchPageIndex({list:async args=>{
    calls.push(args);
    if(args.since) { subscribed.resolve(); return pending.promise; }
    return {version:'one',areas:[],pages:[]};
  }},'project',{onSnapshot:()=>{},onError:e=>errors.push(e)},()=>open);
  await subscribed.promise;
  open=false;
  stop();
  pending.reject({code:'gone',message:'Open a project folder or run this command in its Align52 terminal.'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls.map(c=>c.since),[undefined,'one']);
  assert.deepEqual(errors,[]);
});

test('an area reported by the index keeps its region when only a retired page remains', () => {
  const retired = {...arch,state:'idea_bin'};
  const layout = includeEmptyAreas(computeBoardLayout([]), ['store'], [retired],
    {'store/schema':{x:96,y:144}});
  assert.equal(layout.boxes.size,0);
  assert.deepEqual(layout.areas.map(a=>[a.name,a.total,a.box.x,a.box.y]),[['store',0,72,96]]);
});

const at = (layout, addr) => layout.positions.get(addr);
const headsOf = (layout, area) => layout.heads.filter(h => h.area === area).map(h => h.bucket);
const STATE = {wait:'draft', building:'chosen', built:'truth'};

test('an area draws only the buckets it has, in order, and a lone bucket without its heading', () => {
  const kinds = ['wait','building','built'];
  for (let mask = 1; mask < 8; mask++) {
    const present = kinds.filter((_, i) => mask & (1 << i));
    const pages = present.map((kind, i) => page(kind, 'app', {state:STATE[kind], time:10 + i}));
    const layout = computeBoardLayout(pages);
    assert.deepEqual(headsOf(layout, 'app'), present.length > 1 ? present : [], present.join('+'));
    for (const head of layout.heads) assert.equal(head.count, 1);
    // Each bucket's card stands after the one before it: below it, or beside it on a shared line.
    const cards = present.map(kind => at(layout, 'app/' + kind));
    for (let i = 1; i < cards.length; i++) assert.ok(cards[i].y > cards[i-1].y || cards[i].x > cards[i-1].x, present.join('+'));
  }
});

test('newest first in a bucket, and two buckets that fit share a line as drawn', () => {
  const pages = [
    ...[1,2,3,4].map(i => page('w'+i, 'app', {state:'draft', time:i})),
    page('b1', 'app', {state:'chosen', time:5}),
    ...[1,2,3,4,5,6,7].map(i => page('t'+i, 'app', {time:10 + i})),
  ];
  const layout = computeBoardLayout(pages);
  assert.deepEqual(headsOf(layout, 'app'), ['wait','building','built']);
  const [wait, building, built] = layout.heads;
  assert.deepEqual([wait.count, building.count, built.count], [4, 1, 7]);
  assert.equal(building.box.y, built.box.y, 'Being built and Built share a line');
  assert.ok(building.box.y > wait.box.y);
  assert.ok(built.box.x > building.box.x);
  assert.deepEqual(['w4','w3','w2','w1'].map(n => at(layout, 'app/' + n).x), [0,1,2,3].map(i => at(layout, 'app/w4').x + i * (TILE_W + 24)));
  assert.ok(['w4','w3','w2','w1'].every(n => at(layout, 'app/' + n).y === at(layout, 'app/w4').y));
  // Too wide to share: a second line.
  const wide = computeBoardLayout([...pages.slice(0, 4), ...[1,2,3,4].map(i => page('c'+i, 'app', {state:'chosen', time:5 + i}))]);
  assert.ok(wide.heads[1].box.y > wide.heads[0].box.y && wide.heads[1].box.x === wide.heads[0].box.x);
});

test('Built keeps its two newest pages as cards and folds the rest into one row that opens in place', () => {
  const pages = [1,2,3,4,5,6,7].map(i => page('t'+i, 'app', {time:i}));
  const folded = computeBoardLayout([...pages, page('d', 'app', {state:'draft'})]);
  assert.deepEqual([...folded.positions.keys()].filter(k => k.startsWith('app/t')).sort(), ['app/t6','app/t7']);
  assert.deepEqual([...folded.folded].sort(), ['app/t1','app/t2','app/t3','app/t4','app/t5']);
  const [fold] = folded.folds;
  assert.deepEqual([fold.open, fold.pages], [false, ['app/t5','app/t4','app/t3','app/t2','app/t1']]);
  assert.equal(fold.minis.length, 5);
  assert.ok(fold.minis.every(m => m.box.y > at(folded, 'app/t7').y + TILE_H));
  assert.ok(fold.key.x > fold.minis.at(-1).box.x);
  const open = computeBoardLayout([...pages, page('d', 'app', {state:'draft'})], {}, {open:new Set(['app'])});
  assert.equal(open.folded.size, 0);
  assert.equal(open.positions.size, 8);
  assert.equal(open.folds[0].open, true);
  assert.ok(open.folds[0].key.y >= Math.max(...[...open.boxes.values()].map(b => b.y + b.h)));
  // Two built pages fold nothing; pages outside an area never fold.
  assert.equal(computeBoardLayout(pages.slice(0, 2)).folds.length, 0);
  assert.equal(computeBoardLayout(pages.map(p => ({...p, area:null}))).folds.length, 0);
});

test('a topic is a page shown on another with --on and that page, never a similar name', () => {
  const root = page('remote-targets', 'app', {state:'draft', time:3});
  const build = page('remote-targets-build', 'app', {state:'draft', time:5, threads:['app/remote-targets']});
  const screens = page('remote-targets-screens', 'app', {state:'draft', time:4, threads:['app/remote-targets/lanes']});
  const paid = page('paid-cloud-ideas', 'app', {state:'draft', time:6});
  const lone = page('remote-targets-notes', 'app', {state:'draft', time:1});
  const other = page('elsewhere', 'site', {state:'draft', threads:['app/remote-targets']});
  root.pieces = [{name:'lanes', state:'truth'}];
  const pages = [root, build, screens, paid, lone, other];
  assert.deepEqual([...topicsOf(pages)].sort(), [['app/remote-targets','app/remote-targets'],
    ['app/remote-targets-build','app/remote-targets'],['app/remote-targets-screens','app/remote-targets']]);
  const layout = computeBoardLayout(pages);
  assert.deepEqual(layout.topics.map(t => t.name), ['remote-targets']);
  const vacant = new Set(topicsOf(pages).keys());
  const retired = computeBoardLayout(pages, {}, {vacant});
  assert.deepEqual(retired.topics, []);
  assert.deepEqual(at(retired,'app/remote-targets-notes'),at(layout,'app/remote-targets-notes'));
  // Paid cloud ideas is newest and stands first; the topic follows at the place of its newest, side by side and 48
  // apart from the cards beside it.
  const xs = ['paid-cloud-ideas','remote-targets-build','remote-targets-screens','remote-targets','remote-targets-notes'].map(n => at(layout, 'app/' + n));
  assert.ok(xs.slice(0, 4).every(p => p.y === xs[0].y));
  assert.deepEqual(xs.slice(1, 4).map(p => p.x - xs[0].x), [1, 2, 3].map(i => i * (TILE_W + 24) + 24));
  assert.equal(layout.topics[0].box.x, xs[1].x);
  // Chosen, the build plan takes the topic's name into Being built.
  const chosen = computeBoardLayout([root, {...build, state:'chosen'}, screens, paid]);
  assert.deepEqual(chosen.topics.map(t => t.name), ['remote-targets', 'remote-targets']);
  assert.deepEqual(chosen.topics.map(t => t.box.x), [at(chosen, 'app/remote-targets-screens').x, at(chosen, 'app/remote-targets-build').x]);
  assert.equal(chosen.heads[1].bucket, 'building');
});

test('a dragged card takes its place in the order of its bucket and never leaves the bucket', () => {
  const pages = [...[1,2,3,4,5].map(i => page('w'+i, 'app', {state:'draft', time:i})), page('b1', 'app', {time:9}), page('b2', 'app', {time:8})];
  const order = (layout, bucket) => layout.orders.find(o => o.bucket === bucket).items.flatMap(i => i.pages);
  const rest = computeBoardLayout(pages);
  assert.deepEqual(order(rest, 'wait'), ['app/w5','app/w4','app/w3','app/w2','app/w1']);
  const bucket = orderOf(rest.orders, 'app/w1');
  const left = (name) => { const b = rest.boxes.get(name); return {x:b.x + b.w / 4, y:b.y + b.h / 2}; };
  // Over the left half of the first card, the last card goes to the front; the others make room.
  const front = dropOrder(bucket, 'app/w1', left('app/w5'), rest.boxes);
  assert.deepEqual(front, ['app/w1','app/w5','app/w4','app/w3','app/w2']);
  const ranks = ranksFor(pages, front);
  const after = computeBoardLayout(pages, {}, {ranks});
  assert.deepEqual(order(after, 'wait'), front);
  assert.deepEqual(after.positions.get('app/w1'), rest.positions.get('app/w5'));
  assert.deepEqual(order(after, 'built'), order(rest, 'built'), 'no card of another bucket moves');
  // Over a Built card, or far from its bucket, the card goes back to its own place.
  const built = rest.boxes.get('app/b2');
  assert.deepEqual(dropOrder(bucket, 'app/w1', {x:built.x + built.w / 2, y:built.y + 400}, rest.boxes), order(rest, 'wait'));
  assert.deepEqual(dropOrder(bucket, 'app/w1', {x:-5000, y:-5000}, rest.boxes), order(rest, 'wait'));
  // The service keeps the order as ranks: equal times still take it, and a page that comes later arrives in front.
  const same = ['a','b','c'].map(n => page(n, null, {state:'draft', time:100}));
  assert.deepEqual([...ranksFor(same, ['c','b','a'])], [['b', 99], ['a', 98]]);
  const kept = pages.map(p => ranks.has('app/' + p.name) ? {...p, rank:ranks.get('app/' + p.name)} : p);
  assert.deepEqual(order(computeBoardLayout(kept), 'wait'), front, 'the order survives a reload');
  const later = computeBoardLayout([...kept, page('w6', 'app', {state:'draft', time:50})]);
  assert.deepEqual(order(later, 'wait'), ['app/w6', ...front]);
});

test('a card in a topic moves among its topic, a card outside it around the topic as a whole', () => {
  const pages = [page('root', 'app', {state:'draft', time:5}), page('one', 'app', {state:'draft', time:4, threads:['app/root']}),
    page('two', 'app', {state:'draft', time:3, threads:['app/root']}), page('solo', 'app', {state:'draft', time:1})];
  const rest = computeBoardLayout(pages);
  const bucket = orderOf(rest.orders, 'app/solo');
  assert.deepEqual(bucket.items.map(i => i.pages), [['app/root','app/one','app/two'], ['app/solo']]);
  const box = (name) => rest.boxes.get(name);
  const solo = dropOrder(bucket, 'app/solo', {x:box('app/one').x + 10, y:box('app/one').y + 40}, rest.boxes);
  assert.deepEqual(solo, ['app/solo','app/root','app/one','app/two'], 'before the topic, never into it');
  const inside = dropOrder(bucket, 'app/two', {x:box('app/root').x + 10, y:box('app/root').y + 40}, rest.boxes);
  assert.deepEqual(inside, ['app/two','app/root','app/one','app/solo']);
  const moved = computeBoardLayout(pages, {}, {ranks:ranksFor(pages, inside)});
  assert.equal(moved.topics.length, 1);
  assert.equal(moved.topics[0].box.x, moved.boxes.get('app/two').x, 'the topic stays together under its name');
});

test('an area moved as a whole starts its order at the place its pages share', () => {
  const pages = [1,2,3,4,5].map(i => page('w'+i, 'app', {state:'draft', time:i}));
  const start = {x:2400, y:1200};
  const whole = computeBoardLayout(pages, Object.fromEntries(pages.map(p => ['app/' + p.name, start])));
  assert.deepEqual(at(whole, 'app/w5'), start);
  assert.deepEqual(whole.areas[0].origin, start);
  // While a move is under way, the place most of its pages hold is the area's.
  const partial = computeBoardLayout(pages, {'app/w1':{x:0, y:0}, 'app/w2':start, 'app/w3':start});
  assert.deepEqual(partial.areas[0].origin, start);
  // A page outside any area has no place of its own.
  const loose = computeBoardLayout([page('free', null, {state:'draft'})], {free:{x:999, y:999}});
  assert.deepEqual(at(loose, 'free'), {x:0, y:0});
});

test('a card shown on another names that page, and either card lights the other', () => {
  const pages = [page('remote-targets', 'app', {state:'draft', pieces:[{name:'byo', state:'draft'}]}),
    page('build', 'app', {state:'chosen', threads:['app/remote-targets/byo', 'app/screens']}),
    page('screens', 'app', {state:'draft', threads:['app/session-model']}), page('session-model', 'app', {}),
    page('gone', 'app', {state:'idea_bin', threads:['app/remote-targets']}), page('lost', 'app', {state:'draft', threads:['app/gone']})];
  const {on, linked} = cardLinks(pages);
  assert.deepEqual([...on], [['app/build','app/remote-targets'], ['app/screens','app/session-model']]);
  assert.deepEqual([...linked.get('app/build')].sort(), ['app/remote-targets','app/screens']);
  assert.deepEqual([...linked.get('app/remote-targets')], ['app/build']);
  assert.deepEqual([...linked.get('app/session-model')], ['app/screens']);
  assert.ok(!linked.has('app/gone') && !linked.has('app/lost'), 'a page in the idea bin links nothing');
  // Unmeasured, a card with its line is laid out one line taller.
  const layout = computeBoardLayout(pages.filter(p => p.state !== 'idea_bin'), {}, {links:new Set(on.keys())});
  assert.equal(layout.boxes.get('app/build').h, TILE_H + 20);
});

test('a card holds its notes: the newest first, notes on its pieces too, never a note in the bin or a project note', () => {
  const card = page('session-model', 'app', {pieces:[{name:'slider', state:'truth'}]});
  const note = (id, on, time, more = {}) => ({id, text:id, maker:{agent:'claude'}, time, version:'v', on, ...more});
  const notes = [note('a', 'app/session-model', 1), note('b', 'app/session-model/slider', 3), note('c', 'app/session-model', 2),
    note('d', 'app/session-model', 4, {binned:{by:{agent:'you'}, at:5}}), note('e', null, 6), note('f', 'app/missing', 7)];
  const {cards:held, project} = boardNotes(notes, [card]);
  assert.deepEqual([...held.keys()], ['app/session-model']);
  assert.deepEqual(held.get('app/session-model').map(n => n.id), ['b','c','a']);
  assert.deepEqual(project.map(n => n.id), ['f','e']);
});

test('one count key opens even a single short note', () => {
  assert.equal(readLabel(1), 'Read note');
  assert.equal(readLabel(5), 'Read 5 notes');
});

test('each octave ends at the next pitch with every intermediate dot present', () => {
  for (const z of [.03125, .125, .5, 1, 2, 4]) {
    const start = gridAt(z), end = gridAt(z*(2-1e-8)), next = gridAt(z*2);
    assert.deepEqual(start,{pitch:24,blend:0});
    assert.ok(Math.abs(end.pitch/2-next.pitch)<1e-6 && Math.abs(end.blend-1)<1e-6);
    const before = gridAt(z*1.414), after = gridAt(z*1.415);
    assert.ok(Math.abs(after.pitch-before.pitch)<.03 && Math.abs(after.blend-before.blend)<.002);
    assert.equal(after.pitch/(z*1.415), before.pitch/(z*1.414));
  }
});

test('the wheel and the range share one scale even below ten percent', () => {
  assert.equal(fromBar(BAR.min),ZOOM.min);
  assert.equal(fromBar(BAR.max),ZOOM.max);
  assert.equal(barStop(BAR.min),'0%');
  assert.equal(barStop(BAR.max),'100%');
  assert.ok(BAR.min < toBar(.055) && toBar(.055) < toBar(.1));
  assert.equal(percent(.055),'6%');
  assert.equal(percent(ZOOM.min),'<1%');
  for (let v=BAR.min; v<=BAR.max; v++) {
    assert.equal(toBar(fromBar(v)),v);
    if (v>BAR.min) assert.ok(fromBar(v)>fromBar(v-1));
  }
});

test('retirement reserves the same space without keeping a card in counts, drag order or folds', () => {
  const pages = Array.from({length:18},(_,i) => page('p'+i, 'app', {state:i<12?'draft':'truth',time:20-i}));
  const sizes = {'app/p0':{w:TILE_W,h:350}};
  const before = computeBoardLayout(pages, {}, {sizes});
  const vacant = new Set(['app/p0','app/p12','app/p14']);
  const after = computeBoardLayout(pages, {}, {sizes,vacant});
  for (const [name,box] of before.boxes)
    assert.deepEqual(after.boxes.get(name),vacant.has(name)?undefined:box);
  assert.deepEqual(after.heads.map(h=>h.count), [11,4]);
  assert.equal(after.areas[0].total,15);
  assert.equal(after.folds[0].pages.length,3);
  assert.equal(after.folds[0].minis.some(m=>vacant.has(m.address)),false);
  for (const name of vacant) assert.equal(orderOf(after.orders,name),undefined);
});

test('only visible counts extend drag boxes and area edges, without moving the next row or area', () => {
  const pages = ['a','b','c','d'].flatMap(area =>
    Array.from({length:5}, (_,i) => page('p'+i,area,{state:'draft',time:5-i})));
  const count = {w:TILE_W,faceH:TILE_H,h:TILE_H+BYLINE_H};
  const bare = computeBoardLayout(pages);
  const first = computeBoardLayout(pages, {}, {sizes:{'a/p0':count}});
  const both = computeBoardLayout(pages, {}, {sizes:{'a/p0':count,'a/p4':count}});
  const area = grid => grid.areas.find(a => a.name==='a').box;
  assert.ok(at(bare,'d/p0').y > at(bare,'a/p4').y, 'the fourth area wraps below the first');
  assert.ok(at(bare,'a/p4').y >= at(bare,'a/p0').y + count.h + ROW_GAP);
  assert.deepEqual(first.positions,bare.positions);
  assert.deepEqual(both.positions,bare.positions);
  assert.deepEqual(area(first),area(bare));
  assert.equal(area(both).h,area(bare).h+BYLINE_H);
  for (const grid of [bare,first,both]) {
    const last = grid.boxes.get('a/p4');
    assert.equal(grid.boxes.get('a/p0').h,grid===bare ? TILE_H : count.h);
    assert.equal(last.h,grid===both ? count.h : TILE_H);
    assert.equal(area(grid).y+area(grid).h,last.y+last.h+AREA_PAD);
  }
});

test('a count does not displace the next bucket or the folded stills', () => {
  const pages = Array.from({length:8},(_,i) => page('p'+i,'a',{state:i<4?'draft':'truth',time:10-i}));
  const count = {w:TILE_W,faceH:TILE_H,h:TILE_H+BYLINE_H};
  const before = computeBoardLayout(pages);
  const after = computeBoardLayout(pages,{}, {sizes:{'a/p0':count,'a/p4':count}});
  assert.deepEqual(after.heads,before.heads);
  assert.deepEqual(after.folds,before.folds);
  assert.deepEqual(after.areas,before.areas);
  assert.deepEqual(after.positions,before.positions);
});

test('only the tallest measured tile advances the next row', () => {
  const pages = [1,2,3,4,5].map(i => page('p'+i, 'app', {state:'draft', time:i}));
  const plain = computeBoardLayout(pages);
  assert.equal(plain.boxes.get('app/p5').h, TILE_H);
  const advance = heights => {
    const sizes = Object.fromEntries(heights.map((h,i) => ['app/p'+(5-i), {w:TILE_W, h}]));
    const grid = computeBoardLayout(pages, {}, {sizes});
    assert.deepEqual(at(grid,'app/p4'), at(plain,'app/p4'));
    return at(grid,'app/p1').y - at(plain,'app/p1').y;
  };
  assert.equal(advance([TILE_H]),0);
  assert.equal(advance([TILE_H+72]),72);
  assert.equal(advance([TILE_H+120]),120);
  assert.equal(advance([TILE_H+72,TILE_H+120,TILE_H+96,TILE_H+120]),120);
});

test('the leaf opens above the bottom edge and the tray takes the opposite side', () => {
  const pane = {top:100, bottom:820, height:720};
  assert.deepEqual(leafPlacement(pane,{top:180,bottom:414},1000), {up:false, maxHeight:288, trayAbove:true});
  assert.deepEqual(leafPlacement(pane,{top:490,bottom:724},1000), {up:true, maxHeight:288, trayAbove:false});
  assert.equal(leafPlacement(pane,{top:490,bottom:724},74).up,false);
  assert.equal(leafPlacement(pane,{top:320,bottom:590},700).maxHeight,230);
});

test('Escape and a click outside fold a reader, a pan or an IME dismissal keeps it attached', () => {
  assert.equal(foldsLeaf({key:'Escape'}),true);
  assert.equal(foldsLeaf({key:'Escape',isComposing:true}),false);
  assert.equal(foldsLeaf({key:'Escape',defaultPrevented:true}),false);
  assert.equal(foldsLeaf({key:'Enter'}),false);
  assert.equal(foldsLeaf({inside:false,dragged:false}),true);
  assert.equal(foldsLeaf({inside:true,dragged:false}),false);
  assert.equal(foldsLeaf({inside:false,dragged:true}),false);
});

test('on generated boards of 1 to 60 pages no two cards, headings, topics or folds overlap and moved areas hold', () => {
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const states = ['draft','chosen','truth','truth'];
  for (let n = 1; n <= 60; n++) for (let round = 0; round < 3; round++) {
    const areas = ['app','site','core'].slice(0, 1 + Math.floor(random() * 3));
    const pages = Array.from({length:n}, (_, i) => {
      const area = random() < .1 ? null : areas[Math.floor(random() * areas.length)];
      const earlier = i && random() < .4 ? Math.floor(random() * i) : -1;
      return {i, area, earlier};
    }).map(({i, area, earlier}, _, all) => page('p' + i, area, {state:states[Math.floor(random() * 4)], time:Math.floor(random() * 50),
      rank:random() < .2 ? Math.floor(random() * 50) : undefined,
      threads:earlier >= 0 ? [(all[earlier].area ? all[earlier].area + '/' : '') + 'p' + earlier] : []}));
    const stored = {}, sizes = {}, moved = new Map();
    for (const area of areas) if (random() < .3) moved.set(area, {x:Math.floor(random() * 120) * 24 - 600, y:Math.floor(random() * 80) * 24 + 4000 * moved.size});
    for (const p of pages) {
      const address = (p.area ? p.area + '/' : '') + p.name;
      if (moved.has(p.area)) stored[address] = moved.get(p.area);
      if (random() < .1) sizes[address] = {w:TILE_W, h:TILE_H + 24 + Math.floor(random() * 240)};
    }
    const open = new Set(areas.filter(() => random() < .5));
    const layout = computeBoardLayout(pages, stored, {sizes, open});
    const label = n + '/' + round;
    for (const area of layout.areas) if (moved.has(area.name)) assert.deepEqual(area.origin, moved.get(area.name), label);
    const cards = [...layout.boxes];
    assert.equal(cards.length + layout.folded.size, n, label);
    for (const [address, box] of cards) {
      const size = sizes[address] ?? {w:TILE_W, h:TILE_H};
      assert.deepEqual([box.w, box.h], [size.w, size.h], 'the card holds its notes ' + label);
    }
    // Every bucket lists its cards highest rank first, a topic at the place of its highest.
    const keyOf = new Map(pages.map(p => [(p.area ? p.area + '/' : '') + p.name, p.rank ?? p.time]));
    const descending = (list) => list.every((a, i) => !i || keyOf.get(list[i - 1]) >= keyOf.get(a));
    for (const o of layout.orders) {
      assert.ok(o.items.every(i => descending(i.pages)) && descending(o.items.map(i => i.pages[0])), label);
      assert.ok(descending(o.folded), label);
    }
    const marks = [...layout.heads.map(h => h.box), ...layout.topics.map(t => t.box),
      ...layout.folds.flatMap(f => [f.key, ...f.minis.map(m => m.box)])];
    const all = [...cards.map(([key, box]) => [key, box]), ...marks.map((box, i) => ['mark' + i, box])];
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++)
      assert.ok(!overlaps(all[i][1], all[j][1]), label + ' ' + all[i][0] + ' ' + all[j][0]);
    if (!moved.size) {
      const regions = layout.areas.map(a => a.box);
      for (let i = 0; i < regions.length; i++) for (let j = i + 1; j < regions.length; j++) assert.ok(!overlaps(regions[i], regions[j]), label);
    }
  }
});

test('project notes, including stale targets and old places, add no boxes and never displace cards', () => {
  const pages = [arch, pool, draft];
  const notes = [null, 'missing', 'store/schema/old', 'store/schema/gone', 'gone'].map((on, i) =>
    ({id:String(i), on, time:i, place:{x:0, y:0}}));
  const {cards, project} = boardNotes(notes, [...pages, page('gone', null, {state:'idea_bin'})]);
  assert.deepEqual(project, [...notes].reverse());
  assert.equal(cards.size, 0);
  assert.equal(boardCounts([], notes).empty, false);
  assert.equal(computeBoardLayout(pages).boxes.size,pages.length);
});

test('the bin restores notes to live cards or to project Notes, including on an otherwise empty board', () => {
  const binned = {at:42, by:{agent:'you'}};
  const notes = ['store/schema/lap', 'store/schema/old', 'gone', null].map((on, i) =>
    ({id:String(i), text:'Plan', maker:binned.by, binned, on}));
  assert.deepEqual(binnedItems([arch], null, notes).filter(item=>item.kind==='note').map(item=>item.noteCard), ['store/schema',undefined,undefined,undefined]);
  assert.equal(boardCounts([], notes).bin, 4);
  assert.equal(boardCounts([], notes).empty, false);
  assert.equal(boardNotes(notes, [arch]).project.length, 0);
});


function pendingRead() {
  const count = {requests:0, cancels:0, cached:0, discarded:0};
  const source = Promise.withResolvers();
  const read = new SharedRead(signal => {
    count.requests++;
    signal.addEventListener('abort', () => count.cancels++);
    return source.promise;
  }, () => count.cached++, () => count.discarded++);
  return {count, source, read};
}

test('one transfer survives a cancelled waiter and serves all remaining consumers', async () => {
  const {count, source, read} = pendingRead();
  const a = new AbortController(), b = new AbortController();
  const first = assert.rejects(read.join(a.signal), {name:'AbortError'});
  const second = read.join(b.signal);
  const also = read.join();
  a.abort();
  await first;
  assert.equal(count.cancels, 0);
  source.resolve(7);
  assert.deepEqual(await Promise.all([second,also]), [7,7]);
  b.abort();
  assert.equal(await read.join(), 7);
  assert.deepEqual(count, {requests:1, cancels:0, cached:1, discarded:0});
});

test('the last departure retires a read synchronously, even if its response later succeeds', async () => {
  const {count, source, read} = pendingRead();
  const a = new AbortController(), b = new AbortController();
  const both = [a,b].map(c => assert.rejects(read.join(c.signal), {name:'AbortError'}));
  a.abort();
  assert.equal(count.cancels, 0);
  b.abort();
  assert.equal(read.pending, false);
  assert.equal(count.discarded, 1);
  source.resolve(9);
  await Promise.all(both);
  assert.deepEqual(count, {requests:1, cancels:1, cached:0, discarded:1});
});

test('failure discards the shared entry once, including with a non-cancellable reader', async () => {
  const {count, source, read} = pendingRead();
  const a = new AbortController();
  const first = assert.rejects(read.join(a.signal), {name:'AbortError'});
  const second = assert.rejects(read.join(), /read failed/);
  a.abort();
  source.reject(new Error('read failed'));
  await Promise.all([first,second]);
  assert.deepEqual(count, {requests:1, cancels:0, cached:0, discarded:1});
});

test('repository copies have their own frame and never join a personal drag order', () => {
  const personal = page('reader',null,{state:'draft'});
  const published = page('published:usage',null,{publication:{foreign:true}});
  const original = computeBoardLayout([personal],{}, {sizes:{reader:{w:264,h:224}}});
  const result = includePublished(original,[published],{});
  assert.equal(result.groups.personal.w,298);
  assert.equal(result.groups.published.x - result.groups.personal.x,330);
  assert.equal(result.groups.published.h,286);
  assert.deepEqual(result.orders, original.orders);
  assert.deepEqual(result.positions.get('reader'),original.positions.get('reader'));
  assert.equal(includePublished(computeBoardLayout([]),[published],{}).groups.personal,undefined);
  assert.equal(includePublished(original,[],{}).groups,undefined);
});

test('a checkout only offers writes when it can publish locally and still owns the file', () => {
  const available = {local:true, connected:true, device:true, upload:true};
  const folder = 'docs/align52/';
  const personal = page('usage-rows','app',{publish_folder:folder});
  const owned = {...personal,publication:{foreign:false}};
  const neither = {folder:undefined,withdraw:false};
  assert.deepEqual(publicationControls(personal,available),{folder,withdraw:false});
  assert.deepEqual(publicationControls(owned,available),{folder,withdraw:true});
  assert.deepEqual(publicationControls(owned,{...available,upload:false}),{folder:undefined,withdraw:true});
  assert.deepEqual(publicationControls({...owned,publication:{foreign:true}},available),neither);
  assert.deepEqual(publicationControls({...personal,publish_folder:null},available),{folder:null,withdraw:false});
  assert.deepEqual(publicationControls({...owned,state:'idea_bin'},available),neither);
  for (const disabled of ['local','connected','device']) {
    assert.deepEqual(publicationControls(owned,{...available,[disabled]:false}),neither);
  }
});

test('the board and list find a publication by author, path and title without marking it built', () => {
  const mine = page('reader',null,{state:'draft'});
  const copy = page('published:usage-rows',null,{title:'Usage rows',maker:{agent:'published'},
    publication:{foreign:true,publisher:'Mira',path:'docs/align52/usage-rows.html'}});
  const input = {pages:[mine,copy],areas:[],notes:[],bin:[]};
  for (const q of ['mira', 'docs/align52', 'usage rows', 'Mira usage', 'read only', 'published']) {
    assert.deepEqual(searchBoard(q,input).live.map(h=>h.address),[copy.name]);
    assert.deepEqual(buildListGroups(q,input).areas.map(g=>g.key),['published:']);
  }
  assert.deepEqual(searchBoard('built',input).live,[]);
  assert.deepEqual(buildListGroups('',input).areas.map(g=>g.label),['My pages','Published']);
  assert.deepEqual(buildListGroups('',{...input,pages:[mine]}).areas.map(g=>g.key),['']);
});

test('several rows of wide repository paths reserve the full width of every caption', () => {
  const pages = Array.from({length:8},(_,i)=>page('published:page-'+i,null,{publication:{foreign:true}}));
  const sizes = Object.fromEntries(pages.map((p,i)=>[p.name,{w:i===2?720:264,h:i===1?258:224}]));
  const layout = includePublished(computeBoardLayout([]),pages,sizes);
  const frame = layout.groups.published;
  const boxes = [...layout.boxes.values()];
  assert.equal(boxes.length,pages.length);
  for (const [i,box] of boxes.entries()) {
    assert.ok(box.x>=frame.x && box.y>=frame.y && box.x+box.w<=frame.x+frame.w && box.y+box.h<=frame.y+frame.h);
    assert.ok(boxes.slice(i+1).every(other=>!overlaps(box,other)));
  }
});

test('machine paths keep a home boundary, a complete leaf and the nearest parents that fit', () => {
  assert.equal(folderName('/Users/sam/projects/tapped'), '~/projects/tapped');
  assert.equal(folderName('/home/sam2/repo', '/home/sam'), '/home/sam2/repo');
  assert.equal(folderName('/data/sam/repo', '/data/sam/'), '~/repo');
  assert.equal(folderName('\\\\?\\C:\\Users\\sam\\repo'), '~\\repo');
  assert.equal(folderName('/home/sam'), '~');
  assert.equal(compactPath('~/experiments/tapped-bench', 21), '~/…/tapped-bench');
  assert.equal(compactPath('~/projects/tapped', 17), '~/projects/tapped');
  assert.equal(compactPath('~/experiments/measurements/recent/tapped-bench', 24), '~/…/recent/tapped-bench');
  assert.equal(compactPath('~\\experiments\\measurements\\tapped-bench', 16), '~\\…\\tapped-bench');
  assert.equal(compactPath('~/projects/abcdefghijklmnopqrstuvwxyz', 9), '~/p…vwxyz');
  assert.equal(compactPath('~/projects/abcdefghijklmnopqrstuvwxyz', 9, true), '…');
  assert.equal(compactPath('~/experiments/tapped-bench', 14, true), '…/tapped-bench');
});

test('machines keep the checkout order, ending with sandboxes without changing Places', () => {
  const box = {sandbox:true}, a = {sandbox:false}, b = {sandbox:false};
  const source = Object.freeze([a,box,b]);
  assert.deepEqual(folders(source), [a,b,box]);
  assert.equal(source[1],box);
});

test('only a known positive queue on a disconnected machine has a label', () => {
  assert.equal(waiting({live:true,pending:3}), '');
  assert.equal(waiting({live:false}), '');
  assert.equal(waiting({live:false,pending:0}), '');
  assert.equal(waiting({live:false,pending:1}), '1 board change waiting');
  assert.equal(waiting({live:false,pending:2}), '2 board changes waiting');
});

const machine = (count, pending) => ({
  live:pending === undefined, pending, places:Array.from({length:count},()=>({sessions:[]})),
});

test('the proposal leaves 24 pixels either side, with a wider wire for pending changes', () => {
  const map = machineMap([machine(1),machine(3)],1084,430);
  assert.deepEqual(map.cards.map(({x,w,h})=>[x,w,h]), [[24,344,106],[716,344,194]]);
  assert.deepEqual(map.board,{x:454,y:30,w:176,h:166});
  const lost = machineMap([machine(1),machine(3,2)],1084,390);
  assert.deepEqual(lost.cards.map(c=>c.w),map.cards.map(c=>c.w));
  assert.equal(lost.cards[1].x - lost.board.x - lost.board.w,168);
  assert.equal(lost.cards[1].lx,676);
  for (const width of [496,760,944,1084]) {
    const widths = n => machineMap([machine(1),machine(3,n)],width,390).cards.map(c=>c.w);
    assert.deepEqual(widths(128),widths());
  }
});

test('unequal machine stacks fit without intersections and every wire stays in its gutter', () => {
  for (const width of [496,704,760,944,1084,1420]) for (const count of [0,1,2,5,8]) {
    const machines = Array.from({length:count},(_,i)=>machine((i*3)%5,i%3 ? i+1 : undefined));
    const {w,h,board,cards,vertical,scale} = machineMap(machines,width,410);
    assert.ok(scale>0 && scale<=1 && w*scale<=width+1e-6 && h*scale<=410+1e-6);
    const all = [board,...cards];
    all.forEach((a,i)=>{
      assert.ok(a.x>=0 && a.y>=0 && a.x+a.w<=w && a.y+a.h<=h);
      for (const b of all.slice(i+1)) {
        assert.ok(a.x+a.w<=b.x || b.x+b.w<=a.x || a.y+a.h<=b.y || b.y+b.h<=a.y);
      }
    });
    cards.forEach((card,i)=>{
      const coords = card.path.match(/[\d.]+/g).map(Number);
      const [x,y] = coords;
      const end = !!(i%2);
      if (vertical) {
        assert.deepEqual(coords,[w/2,end ? board.y+board.h : board.y,end ? card.y : card.y+card.h]);
      } else {
        const edge = end ? card.x : card.x+card.w;
        assert.equal(x,end ? board.x+board.w : board.x);
        assert.equal(y,h/2);
        assert.equal(coords[3],card.y+card.h/2);
        assert.equal(coords[4] ?? coords[2],edge);
        assert.ok(coords[2]>=Math.min(x,edge) && coords[2]<=Math.max(x,edge));
        if (card.label) assert.ok(Math.abs(card.lx-edge)>=84 && Math.abs(card.lx-x)>=84);
      }
    });
  }
});
