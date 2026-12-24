// Concurrent layout writes across windows (layout-sync.ts): revision checking, conflict retry,
// late change delivery, and preserving changes from both windows. Run by `npm run check`.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as L from './layout.ts';
import { LayoutStore, type LayoutRow } from './layout-sync.ts';

class Conflict extends Error {
  readonly code = 'conflict';
}

type Pending = {
  from: string;
  project: string;
  tree: L.Layout;
  ifRev: number;
  resolve: (r: { rev: number }) => void;
  reject: (err: unknown) => void;
};

/** Simulated core store with `if_rev` checks and controllable delivery order across multiple windows. */
function makeCore(initial?: Record<string, L.Layout>) {
  let rev = 0;
  const rows = new Map<string, LayoutRow>();
  if (initial) {
    for (const [id, tree] of Object.entries(initial)) {
      rev++;
      rows.set(id, { rev, tree: structuredClone(tree) });
    }
  }
  const peers = new Map<string, { store: LayoutStore; records: Map<string, LayoutRow>; errors: unknown[] }>();
  const pending: Pending[] = [];
  const heldChanges: Array<() => void> = [];
  let deferChanges = false;
  let puts = 0;

  const broadcast = (project: string, row: LayoutRow | null, changeRev: number) => {
    const deliver = () => {
      for (const peer of peers.values()) {
        if (row) peer.records.set(project, structuredClone(row));
        else peer.records.delete(project);
        peer.store.sync(peer.records, changeRev);
      }
    };
    if (deferChanges) heldChanges.push(deliver);
    else deliver();
  };

  const window = (name: string) => {
    const records = new Map<string, LayoutRow>();
    for (const [id, row] of rows) records.set(id, structuredClone(row));
    const errors: unknown[] = [];
    const store = new LayoutStore({
      put: (project, tree, ifRev) => new Promise((resolve, reject) => {
        puts++;
        pending.push({ from: name, project, tree: structuredClone(tree), ifRev, resolve, reject });
      }),
      isConflict: (err) => err instanceof Conflict,
      seed: (project) => records.get(project),
      onError: (err) => errors.push(err),
    });
    store.sync(records, rev);
    peers.set(name, { store, records, errors });
    return { store, errors };
  };

  const step = (index = 0) => {
    const call = pending.splice(index, 1)[0];
    if (!call) return false;
    const current = rows.get(call.project)?.rev ?? 0;
    if (call.ifRev !== current) {
      call.reject(new Conflict(`the row is at revision ${current}`));
      return true;
    }
    rev++;
    const stored: LayoutRow = { rev, tree: structuredClone(call.tree) };
    rows.set(call.project, stored);
    // Real core pushes `change` onto every subscribed link before writing the `reply`.
    broadcast(call.project, stored, rev);
    call.resolve({ rev });
    return true;
  };

  const flushChanges = () => {
    while (heldChanges.length) heldChanges.shift()!();
  };

  const drain = async () => {
    for (let i = 0; i < 64; i++) {
      await Promise.resolve();
      await Promise.resolve();
      if (step(0)) continue;
      if (heldChanges.length) {
        flushChanges();
        continue;
      }
      break;
    }
  };

  const del = (project: string) => {
    rev++;
    rows.delete(project);
    broadcast(project, null, rev);
  };

  return {
    window, pending, step, drain, flushChanges, del,
    setDeferChanges: (on: boolean) => { deferChanges = on; },
    row: (project: string) => rows.get(project),
    putCount: () => puts,
  };
}

const ids = () => {
  let n = 0;
  return () => `p${++n}`;
};

const viewOp = (win: string, fn: (v: L.Layout) => L.Layout) => (root: L.Layout) => {
  const before = L.windowView(root, win);
  const next = fn(before);
  return next === before ? root : L.intoWindow(root, win, next);
};

test('main opening an agent tab and a tab window reordering tabs at the same moment keep both changes (either arrival order)', async () => {
  for (const winner of ['main', 'w1'] as const) {
    const id = ids();
    let start = L.open(L.open(L.open(L.open(L.empty(), L.PROJECT, undefined, id), 't1', undefined, id), 't2', undefined, id), 't3', undefined, id);
    start = L.takeOut(start, 't2', 'w1', id);
    start = L.takeOut(start, 't3', 'w1', id);
    const w1Pane = L.paneOf(L.windowView(start, 'w1'), 't2')!.id;

    const core = makeCore({ proj: start });
    const main = core.window('main');
    const w1 = core.window('w1');

    // Both windows mutate from the exact same revision before either `put` reaches the core.
    main.store.edit('proj', (root) => L.open(root, 'agent-new', undefined, id));
    w1.store.edit('proj', viewOp('w1', (v) => L.move(v, 't3', w1Pane, { before: 't2' }, id)));
    assert.equal(core.pending.length, 2);
    assert.equal(core.pending[0]!.ifRev, core.pending[1]!.ifRev);

    const first = core.pending.findIndex((p) => p.from === winner);
    core.step(first);
    await core.drain();

    assert.deepEqual(main.errors, []);
    assert.deepEqual(w1.errors, []);
    const stored = L.normalize(core.row('proj')?.tree);
    assert.deepEqual(L.tabs(stored), [L.PROJECT, 't1', 'agent-new']);
    assert.deepEqual(L.tabs(stored.windows.w1!), ['t3', 't2']);
    assert.deepEqual(main.store.get('proj'), stored);
    assert.deepEqual(w1.store.get('proj'), stored);
  }
});

test('a tab window returning its last tab stays busy through a conflict retry while main reconciles a relaunched terminal', async () => {
  const id = ids();
  let start = L.open(L.open(L.open(L.empty(), L.PROJECT, undefined, id), 't1', undefined, id), 't2', undefined, id);
  start = L.takeOut(start, 't1', 'w1', id);

  const core = makeCore({ proj: start });
  const main = core.window('main');
  const w1 = core.window('w1');

  // Main reconciles relaunched terminal `t3` while `w1` sends its only tab `t1` back to main.
  main.store.edit('proj', (root) => L.reconcile(root, ['t1', 't2', 't3'], new Set([L.PROJECT, 't1', 't2', 't3']), id));
  w1.store.edit('proj', (root) => L.putBack(root, 't1', id));

  // Main's write wins first; `w1`'s write gets conflict and must remain busy until its retry lands.
  core.step(0); // main succeeds
  core.step(0); // w1 conflicts
  await Promise.resolve();
  assert.equal(w1.store.busy('proj'), true, 'empty tab window must not close before its retried putBack is stored');

  await core.drain();
  assert.equal(w1.store.busy('proj'), false);
  const stored = L.normalize(core.row('proj')?.tree);
  // `t1` returns to its saved place before `t2`, and `t3` stays open in main.
  assert.deepEqual(L.tabs(stored), [L.PROJECT, 't1', 't2', 't3']);
  assert.deepEqual(stored.windows, {});
  assert.deepEqual(main.store.get('proj'), stored);
  assert.deepEqual(w1.store.get('proj'), stored);
});

test('conflict reply arriving before the competing change waits for that change and retries cleanly', async () => {
  const id = ids();
  const start = L.open(L.empty(), 't1', undefined, id);
  const core = makeCore({ proj: start });
  core.setDeferChanges(true);
  const main = core.window('main');
  const other = core.window('other');

  main.store.edit('proj', (root) => L.textSize(root, 't1', 16));
  other.store.edit('proj', (root) => L.open(root, 't2', undefined, id));

  // `other` commits rev 2 (change held back), then `main` receives conflict before seeing rev 2.
  core.step(1);
  core.step(0);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(main.store.busy('proj'), true);
  assert.equal(core.pending.length, 0, 'must wait for the fresh layout rather than spinning on the stale revision');

  // Once the held change arrives, `main` rebases and sends its retry with `if_rev: 2`.
  core.flushChanges();
  assert.equal(core.pending.length, 1);
  assert.equal(core.pending[0]!.ifRev, 2);

  core.setDeferChanges(false);
  await core.drain();
  const stored = L.normalize(core.row('proj')?.tree);
  assert.deepEqual(L.tabs(stored), ['t1', 't2']);
  assert.deepEqual(stored.sizes, { t1: 16 });
});

test('first write on a brand-new project uses if_rev 0 and keeps both windows edits', async () => {
  const id = ids();
  const core = makeCore();
  const a = core.window('a');
  const b = core.window('b');

  a.store.edit('fresh', (root) => L.open(root, 't1', undefined, id));
  b.store.edit('fresh', (root) => L.open(root, 't2', undefined, id));
  assert.equal(core.pending[0]!.ifRev, 0);
  assert.equal(core.pending[1]!.ifRev, 0);

  await core.drain();
  const stored = L.normalize(core.row('fresh')?.tree);
  assert.deepEqual(L.tabs(stored), ['t1', 't2']);
});

test('two windows closing the same tab skips the redundant retry put once rebased', async () => {
  const id = ids();
  const start = L.open(L.open(L.empty(), 't1', undefined, id), 't2', undefined, id);
  const core = makeCore({ proj: start });
  const a = core.window('a');
  const b = core.window('b');

  a.store.edit('proj', (root) => L.close(root, 't2'));
  b.store.edit('proj', (root) => L.close(root, 't2'));
  await core.drain();

  assert.equal(core.putCount(), 2, 'second window drops its no-op retry after rebasing onto the already-closed tab');
  assert.deepEqual(L.tabs(L.normalize(core.row('proj')?.tree)), ['t1']);
});

test('a non-idempotent edit in flight is not doubled when its own echo change arrives before the reply', async () => {
  const id = ids();
  const start = L.open(L.empty(), 't1', undefined, id);
  const core = makeCore({ proj: start });
  const main = core.window('main');

  main.store.edit('proj', L.toggleFocus);
  assert.equal(main.store.get('proj').focus, true);
  // Step commits and pushes the echo `change` before the `put` promise microtask resolves.
  core.step(0);
  assert.equal(main.store.get('proj').focus, true, 'own echo must not reapply toggleFocus');
  await core.drain();
  assert.equal(main.store.get('proj').focus, true);
  assert.equal(L.normalize(core.row('proj')?.tree).focus, true);
});

test('a divider drag draft stays live across a remote update and rebases cleanly when committed', async () => {
  const id = ids();
  let start = L.open(L.empty(), 't1', undefined, id);
  start = L.split(start, start.selected!, 'x', 't2', false, id);
  const splitId = (start.tree as L.Split).id;
  const core = makeCore({ proj: start });
  const main = core.window('main');
  const w1 = core.window('w1');

  // Main drags the divider locally (`store = false`).
  main.store.edit('proj', (root) => L.resize(root, splitId, 30), false);
  assert.equal(core.pending.length, 0);
  assert.equal((main.store.get('proj').tree as L.Split).ratio, 30);

  // Another window adds `t3` while the drag is still held.
  w1.store.edit('proj', (root) => L.open(root, 't3', undefined, id));
  await core.drain();
  assert.deepEqual(L.tabs(main.store.get('proj')), ['t1', 't2', 't3']);
  assert.equal((main.store.get('proj').tree as L.Split).ratio, 30);

  // Releasing the drag commits the ratio against the new revision without losing `t3`.
  main.store.commitDraft('proj');
  await core.drain();
  const stored = L.normalize(core.row('proj')?.tree);
  assert.deepEqual(L.tabs(stored), ['t1', 't2', 't3']);
  assert.equal((stored.tree as L.Split).ratio, 30);
});

test('a held divider stays where it is dragged through stored edits made meanwhile, and its release writes that ratio', async () => {
  const id = ids();
  let start = L.open(L.empty(), 't1', undefined, id);
  start = L.split(start, start.selected!, 'x', 't2', false, id);
  const splitId = (start.tree as L.Split).id, other = start.selected!;
  const core = makeCore({ proj: start });
  const main = core.window('main');
  const ratio = () => (main.store.get('proj').tree as L.Split).ratio;

  main.store.edit('proj', (root) => L.resize(root, splitId, 61.25), false);
  // What the terminals kept in step write on every record the core sends (model.ts reconcile): nothing changes.
  main.store.edit('proj', (root) => root);
  assert.equal(ratio(), 61.25);
  assert.equal(core.pending.length, 0);
  // A stored edit that does change the arrangement is written under the draft, at the committed ratio.
  main.store.edit('proj', (root) => L.select(root, other));
  main.store.edit('proj', (root) => L.open(root, 't3', undefined, id));
  assert.equal(ratio(), 61.25);
  await core.drain();
  assert.equal(ratio(), 61.25);
  assert.deepEqual(L.tabs(main.store.get('proj')), ['t1', 't2', 't3']);
  assert.equal((L.normalize(core.row('proj')?.tree).tree as L.Split).ratio, 50);
  // The drag goes on and is let go: the ratio it stands at is written, with the tab added meanwhile.
  main.store.edit('proj', (root) => L.resize(root, splitId, 64.5), false);
  main.store.edit('proj', (root) => root);
  main.store.commitDraft('proj');
  assert.equal(ratio(), 64.5);
  await core.drain();
  const stored = L.normalize(core.row('proj')?.tree);
  assert.equal((stored.tree as L.Split).ratio, 64.5);
  assert.deepEqual(L.tabs(stored), ['t1', 't2', 't3']);
  // Written once: a later stored edit neither writes the drag again nor shows the ratio before it.
  main.store.edit('proj', (root) => root);
  main.store.commitDraft('proj');
  assert.equal(core.pending.length, 0);
  assert.equal(ratio(), 64.5);
});

test('a held divider stays where it is dragged when the core sends the committed layout meanwhile', async () => {
  const id = ids();
  let start = L.open(L.empty(), 't1', undefined, id);
  start = L.split(start, start.selected!, 'x', 't2', false, id);
  const splitId = (start.tree as L.Split).id;
  const core = makeCore({ proj: start });
  const main = core.window('main');
  const w1 = core.window('w1');

  main.store.edit('proj', (root) => L.resize(root, splitId, 37.75), false);
  // Another window writes the same arrangement under a newer revision (the core's frame carries the old ratio).
  w1.store.edit('proj', (root) => ({ ...root, focus: false, selected: root.selected }));
  w1.store.edit('proj', (root) => L.open(root, 't3', undefined, id));
  await core.drain();
  assert.equal((main.store.get('proj').tree as L.Split).ratio, 37.75);
  main.store.commitDraft('proj');
  await core.drain();
  assert.equal((L.normalize(core.row('proj')?.tree).tree as L.Split).ratio, 37.75);
  assert.equal((w1.store.get('proj').tree as L.Split).ratio, 37.75);
});

test('deleting a layout row mid-flight resets baseRev to 0 so the conflicting edit retries cleanly', async () => {
  const id = ids();
  const start = L.open(L.empty(), 't1', undefined, id);
  const core = makeCore({ proj: start });
  const main = core.window('main');

  main.store.edit('proj', (root) => L.open(root, 't2', undefined, id));
  core.del('proj');
  await core.drain();

  const stored = L.normalize(core.row('proj')?.tree);
  assert.deepEqual(L.tabs(stored), ['t2']);
});

test('an offline tab choice stays shown and rebases onto the returning service revision', async () => {
  const saved = L.open(L.empty(), 'one');
  const sent: [string[], number][] = [];
  let online = false;
  const store = new LayoutStore({
    canWrite: () => online, isConflict: () => false,
    put: async (_, tree, rev) => { sent.push([L.tabs(tree), rev]); return {rev:rev + 1}; },
  });
  store.observe('p', 1, saved);
  store.edit('p', root => L.open(root, 'offline'));
  await Promise.resolve();
  assert.equal(L.selectedPane(store.get('p'))?.active, 'offline');
  assert.deepEqual(sent, []);
  const next = new LayoutStore({
    canWrite: () => online, isConflict: () => false,
    put: async (_, tree, rev) => { sent.push([L.tabs(tree), rev]); return {rev:rev + 1}; },
  });
  next.observe('p', 7, L.open(saved, 'other'));
  for (const op of store.pendingEdits().get('p')!) next.edit('p', op);
  online = true;
  next.resume();
  assert.deepEqual(sent, [[['one', 'other', 'offline'], 7]]);
});

test('pinning the visible draft saves its address silently but later remote changes still notify', async () => {
  const saved: L.Layout[] = [], changes: L.Layout[] = [];
  const store = new LayoutStore({
    isConflict: () => false,
    put: async (_, tree) => { saved.push(tree); return {rev: 1}; },
    onChange: (_, tree) => changes.push(tree),
  });
  const place = {target:'local', project_id:'p', checkout:'/p'};
  store.edit('p', l => ({...l, places:{[L.VACANT]:place}}), true, false);
  await Promise.resolve();
  assert.deepEqual(saved[0]?.places?.[L.VACANT], place);
  assert.deepEqual(store.get('p').places?.[L.VACANT], place);
  assert.equal(changes.length, 0);
  store.observe('p', 2, L.open(store.get('p'), 'terminal'));
  assert.equal(changes.length, 1);
});
