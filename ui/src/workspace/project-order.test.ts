import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PROJECT_ORDER_KEY,
  ProjectOrderStore,
  dropSlot,
  moveProject,
  orderProjects,
  readOrder,
  serializeOrder,
  stepProject,
  syncOrder,
  type OrderStorage,
  type OrderableProject,
} from './project-order.ts';

function memoryStorage(initial: Record<string, string> = {}): OrderStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const item = (key: string, name: string, previousKeys?: string[]): OrderableProject => ({ key, name, previousKeys });

test('readOrder and serializeOrder tolerate malformed input and deduplicate', () => {
  assert.deepEqual(readOrder(null), []);
  assert.deepEqual(readOrder(''), []);
  assert.deepEqual(readOrder('not json'), []);
  assert.deepEqual(readOrder('{"a":1}'), []);
  assert.deepEqual(readOrder(JSON.stringify(['p1', '', 42, 'p2', 'p1', null])), ['p1', 'p2']);
  assert.equal(serializeOrder(['p2', '', 'p1', 'p2']), '["p2","p1"]');
});

test('orderProjects starts alphabetically and places unseen projects at the end', () => {
  const items = [
    item('p-pool', 'Poolside'),
    item('p-atlas', 'Atlas'),
    item('p-chorus', 'Chorus'),
  ];
  assert.deepEqual(orderProjects(items, []).map((p) => p.name), ['Atlas', 'Chorus', 'Poolside']);

  const custom = ['p-pool', 'p-atlas'];
  assert.deepEqual(orderProjects(items, custom).map((p) => p.name), ['Poolside', 'Atlas', 'Chorus']);

  // Multiple newly opened projects append alphabetically at the end.
  const withNew = [...items, item('p-verse', 'Verse'), item('p-beacon', 'Beacon')];
  assert.deepEqual(
    orderProjects(withNew, ['p-pool', 'p-atlas', 'p-chorus']).map((p) => p.name),
    ['Poolside', 'Atlas', 'Chorus', 'Beacon', 'Verse'],
  );
});

test('linked environment groups keep their place via alias matching and migrate cleanly', () => {
  const saved = ['p-atlas', 'p-chorus-local', 'p-pool'];
  const grouped = [
    item('p-atlas', 'Atlas', ['local/p-atlas']),
    item('group-chorus', 'Chorus', ['p-chorus-local', 'local/p-chorus-local', 'studio/p-chorus-remote']),
    item('p-pool', 'Poolside', ['local/p-pool']),
  ];
  assert.deepEqual(orderProjects(grouped, saved).map((p) => p.name), ['Atlas', 'Chorus', 'Poolside']);

  const synced = syncOrder(grouped, saved);
  assert.equal(synced.migrated, true);
  assert.equal(synced.appended, false);
  assert.deepEqual(synced.order, ['p-atlas', 'group-chorus', 'p-pool']);
});

test('moveProject reorders in both directions while keeping closed projects in their saved slots', () => {
  const saved = ['a', 'closed-x', 'b', 'c', 'd'];
  const visible = ['a', 'b', 'c', 'd'];

  // Move d up from 3 to 1 (after a, before b).
  const movedUp = moveProject(visible, saved, 'd', 1);
  assert.deepEqual(movedUp, ['a', 'closed-x', 'd', 'b', 'c']);
  assert.deepEqual(movedUp.filter((k) => k !== 'closed-x'), ['a', 'd', 'b', 'c']);

  // Move a down from 0 to 3 (end).
  const movedDown = moveProject(visible, saved, 'a', 3);
  assert.deepEqual(movedDown, ['closed-x', 'b', 'c', 'd', 'a']);

  // Move b down one place (1 -> 2).
  const movedMid = moveProject(visible, saved, 'b', 2);
  assert.deepEqual(movedMid, ['a', 'closed-x', 'c', 'b', 'd']);

  // Moving to the same index is a no-op.
  assert.deepEqual(moveProject(visible, saved, 'c', 2), saved);
});

test('stepProject moves one step for keyboard Option+Up/Down and stops at bounds', () => {
  const visible = ['a', 'b', 'c'];
  assert.equal(stepProject(visible, visible, 'a', -1), null);
  assert.equal(stepProject(visible, visible, 'c', 1), null);
  assert.deepEqual(stepProject(visible, visible, 'b', -1), ['b', 'a', 'c']);
  assert.deepEqual(stepProject(visible, visible, 'b', 1), ['a', 'c', 'b']);
});

test('dropSlot picks insertion slots across folded and expanded neighbours without jitter', () => {
  const rects = [
    { top: 0, height: 36 },     // mid 18
    { top: 36, height: 150 },   // mid 111 (expanded)
    { top: 186, height: 36 },   // mid 204
  ];
  assert.equal(dropSlot(0, rects), 0);
  assert.equal(dropSlot(17, rects), 0);
  assert.equal(dropSlot(18, rects), 1);
  assert.equal(dropSlot(110, rects), 1);
  assert.equal(dropSlot(111, rects), 2);
  assert.equal(dropSlot(203, rects), 2);
  assert.equal(dropSlot(204, rects), 3);
  assert.equal(dropSlot(400, rects), 3);
  assert.equal(dropSlot(10, []), 0);
});

test('ProjectOrderStore persists newly opened folders at the end, survives reload, restores reopened places, and syncs across windows', () => {
  const storage = memoryStorage();
  const win1 = new ProjectOrderStore(storage);

  const initial = [item('c', 'Chorus'), item('a', 'Atlas'), item('p', 'Poolside')];
  assert.deepEqual(win1.arrange(initial, true).map((p) => p.name), ['Atlas', 'Chorus', 'Poolside']);
  assert.equal(storage.getItem(PROJECT_ORDER_KEY), null, 'initial alphabetical order does not dirty storage');

  // Opening a brand-new folder puts it at the end even though its name sorts first alphabetically.
  const withAardvark = [...initial, item('aa', 'Aardvark')];
  assert.deepEqual(win1.arrange(withAardvark, true).map((p) => p.name), ['Atlas', 'Chorus', 'Poolside', 'Aardvark']);
  assert.deepEqual(readOrder(storage.getItem(PROJECT_ORDER_KEY)), ['a', 'c', 'p', 'aa']);

  // Dragging Poolside to index 1 persists immediately.
  assert.equal(win1.move(['a', 'c', 'p', 'aa'], 'p', 1), true);
  assert.deepEqual(win1.arrange(withAardvark, true).map((p) => p.name), ['Atlas', 'Poolside', 'Chorus', 'Aardvark']);

  // A detached window (or reload) sees the exact same saved order.
  const win2 = new ProjectOrderStore(storage);
  assert.deepEqual(win2.arrange(withAardvark, true).map((p) => p.name), ['Atlas', 'Poolside', 'Chorus', 'Aardvark']);

  // Closing Poolside and reopening it later restores its saved place after Atlas.
  const withoutPool = withAardvark.filter((p) => p.key !== 'p');
  assert.deepEqual(win2.arrange(withoutPool, true).map((p) => p.name), ['Atlas', 'Chorus', 'Aardvark']);
  assert.deepEqual(win2.arrange(withAardvark, true).map((p) => p.name), ['Atlas', 'Poolside', 'Chorus', 'Aardvark']);

  // Another window's change updates subscribers via reload(true).
  let notifications = 0;
  win2.subscribe(() => { notifications++; });
  assert.equal(win1.step(['a', 'p', 'c', 'aa'], 'aa', -1), true);
  assert.equal(win2.reload(true), true);
  assert.equal(notifications, 1);
  assert.deepEqual(win2.arrange(withAardvark, true).map((p) => p.name), ['Atlas', 'Poolside', 'Aardvark', 'Chorus']);
});

test('ProjectOrderStore skips redundant writes and holds write-back after cross-window storage events', () => {
  let writes = 0;
  const data = new Map<string, string>();
  const storage: OrderStorage = {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      writes++;
      data.set(key, value);
    },
  };
  const win1 = new ProjectOrderStore(storage);
  const win2 = new ProjectOrderStore(storage);

  // Window 1 knows linked group grp-chorus (alias c); Window 2 has not loaded link groups yet and sees bare c.
  const grouped = [
    item('a', 'Atlas', ['local:a']),
    item('grp-chorus', 'Chorus', ['c', 'local:c']),
    item('p', 'Poolside', ['local:p']),
  ];
  const ungrouped = [item('a', 'Atlas'), item('c', 'Chorus'), item('p', 'Poolside')];

  win1.arrange(grouped, true);
  win2.arrange(ungrouped, true);
  assert.equal(writes, 0);

  // Window 1 moves grp-chorus up -> writes once; Window 2 reloads from storage and redraws with ungrouped items.
  let win1Notifies = 0;
  let win2Notifies = 0;
  win1.subscribe(() => { win1Notifies++; });
  win2.subscribe(() => { win2Notifies++; });

  assert.equal(win1.move(['a', 'grp-chorus', 'p'], 'grp-chorus', 0), true);
  assert.equal(writes, 1);
  assert.equal(win1Notifies, 1);

  assert.equal(win2.reload(true), true);
  assert.equal(win2Notifies, 1);
  // Redrawing Window 2 with the same ungrouped items must NOT write back to storage or ping-pong Window 1.
  win2.arrange(ungrouped, true);
  assert.equal(writes, 1);
  assert.equal(win1.reload(true), false);
  assert.equal(win1Notifies, 1);

  // Repeated arrange with identical canonical grouped items performs 0 extra writes.
  win1.arrange(grouped, true);
  win1.arrange(grouped, true);
  assert.equal(writes, 1);

  // Once Window 2 receives the linked group items, its order matches Window 1 with 0 writes.
  assert.deepEqual(win2.arrange(grouped, true).map((p) => p.name), ['Chorus', 'Atlas', 'Poolside']);
  assert.equal(writes, 1);
});
