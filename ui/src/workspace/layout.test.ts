// The layout model: split, move, close, resize, balance, repair and placement, and where panes
// and dividers go. Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  arrangeBoard, boardShortcut, hideBoard, launchTab, toggleBoard, VACANT,
  type Layout, background, beside, close, empty, geometry, isPageTab, move, normalize, open, openPage, pageTab, pageTabAddress, paneOf, panes, ratioAt, reconcile, resize, select,
  selectedPane, PROJECT, withProject, split, tabs, textSize, toggleFocus, besideTerminal, BESIDE_RATIO,
  intoWindow, putBack, putBackWindow, settle, takeOut, windowView,
} from './layout.ts';
import { emptyTab, panePlace, pageGenerations, unreadPages } from './places.ts';

/** Ids in order, so a test can name the panes and splits it makes. */
const ids = () => {
  let n = 0;
  return () => `n${++n}`;
};
const shape = (l: Layout): unknown => {
  const walk = (n: Layout['tree']): unknown => (!n ? null : 'tabs' in n ? n.tabs.join(',') : [n.axis, n.ratio, walk(n.first), walk(n.second)]);
  return walk(l.tree);
};

test('opening tabs fills one pane; splits nest in both directions and select the new pane', () => {
  const id = ids();
  let l = open(empty(), 'a', undefined, id);
  l = open(l, 'b', undefined, id);
  assert.deepEqual(shape(l), 'a,b');
  assert.equal(paneOf(l, 'b')?.active, 'b');
  l = split(l, l.selected!, 'x', 'c', false, id);
  assert.deepEqual(shape(l), ['x', 50, 'a,b', 'c']);
  assert.equal(l.selected, paneOf(l, 'c')!.id);
  l = split(l, l.selected!, 'y', 'd', false, id);
  assert.deepEqual(shape(l), ['x', 50, 'a,b', ['y', 50, 'c', 'd']]);
  assert.deepEqual(panes(l).map((p) => p.tabs[0]), ['a', 'c', 'd']);
  // Opening a tab that is already shown selects it where it is.
  l = open(l, 'a', undefined, id);
  assert.equal(l.selected, paneOf(l, 'a')!.id);
  assert.deepEqual(tabs(l), ['a', 'b', 'c', 'd']);
});

test('closing the last tab of a pane collapses its split; the neighbour is selected', () => {
  const id = ids();
  let l = open(empty(), 'a', undefined, id);
  l = split(l, l.selected!, 'x', 'b', false, id);
  l = split(l, l.selected!, 'y', 'c', false, id);
  const before = structuredClone(l);
  const after = close(l, 'c');
  assert.deepEqual(l, before, 'the argument is left as it was');
  assert.deepEqual(shape(after), ['x', 50, 'a', 'b']);
  assert.equal(after.selected, paneOf(after, 'b')!.id);
  // Closing the active tab of a pane with several shows the next one.
  let m = open(open(open(empty(), 'x', undefined, id), 'y', undefined, id), 'z', undefined, id);
  m = select(m, m.selected!, 'y');
  m = close(m, 'y');
  assert.equal(panes(m)[0]!.active, 'z');
  assert.equal(close(close(close(m, 'x'), 'z'), 'nothing').tree, null);
});

test('moving a tab: between panes, before another tab, to an edge, and out of its last pane', () => {
  const id = ids();
  let l = open(open(empty(), 'a', undefined, id), 'b', undefined, id);
  l = split(l, l.selected!, 'x', 'c', false, id);
  const left = paneOf(l, 'a')!.id;
  const right = paneOf(l, 'c')!.id;
  let m = move(l, 'b', right, { before: 'c' }, id);
  assert.deepEqual(shape(m), ['x', 50, 'a', 'b,c']);
  assert.equal(m.selected, right);
  // The last tab of a pane moving away removes the pane.
  m = move(m, 'a', right, {}, id);
  assert.deepEqual(shape(m), 'b,c,a');
  // To an edge: a new pane on that side of the target.
  m = move(l, 'b', right, { edge: 'bottom' }, id);
  assert.deepEqual(shape(m), ['x', 50, 'a', ['y', 50, 'c', 'b']]);
  m = move(l, 'c', left, { edge: 'left' }, id);
  assert.deepEqual(shape(m), ['x', 50, 'c', 'a,b']);
  // A pane's only tab cannot move to its own edge.
  assert.equal(move(m, 'c', paneOf(m, 'c')!.id, { edge: 'right' }, id), m);
  // A tab sharing its own pane: that pane splits, the tab beside the rest.
  m = move(l, 'b', left, { edge: 'right' }, id);
  assert.deepEqual(shape(m), ['x', 50, ['x', 50, 'a', 'b'], 'c']);
});

test('a divider resizes within 10 to 90 percent and balances at 50', () => {
  const id = ids();
  let l = split(open(empty(), 'a', undefined, id), 'n1', 'x', 'b', false, id);
  const branch = (l.tree as { id: string }).id;
  assert.equal((resize(l, branch, 3).tree as { ratio: number }).ratio, 10);
  assert.equal((resize(l, branch, 97.4).tree as { ratio: number }).ratio, 90);
  l = resize(l, branch, 70);
  assert.equal((resize(l, branch, 50).tree as { ratio: number }).ratio, 50);
  // Where the pointer let it go, to a thousandth of a percent: not the nearest whole percent.
  assert.equal((resize(l, branch, 61.23456).tree as { ratio: number }).ratio, 61.235);
});

test('geometry places panes with a 1 px seam and divider targets over it; focus shows one pane', () => {
  const id = ids();
  let l = split(open(empty(), 'a', undefined, id), 'n1', 'x', 'b', false, id);
  l = split(l, l.selected!, 'y', 'c', false, id);
  const g = geometry(l, 801, 401);
  assert.deepEqual(g.panes.get(paneOf(l, 'a')!.id), { x: 0, y: 0, w: 400, h: 401 });
  assert.deepEqual(g.panes.get(paneOf(l, 'b')!.id), { x: 401, y: 0, w: 400, h: 200 });
  assert.deepEqual(g.panes.get(paneOf(l, 'c')!.id), { x: 401, y: 201, w: 400, h: 200 });
  assert.deepEqual(g.dividers.map((d) => [d.axis, d.rect]), [
    ['x', { x: 397, y: 0, w: 7, h: 401 }],
    ['y', { x: 401, y: 197, w: 400, h: 7 }],
  ]);
  // Dragging the first divider to x = 200.5 gives the left part a quarter.
  assert.equal(Math.round(ratioAt(g.dividers[0]!, { x: 200.5, y: 10 })), 25);
  const focused = geometry(toggleFocus(l), 801, 401);
  assert.deepEqual([...focused.panes.keys()], [l.selected]);
  assert.equal(focused.dividers.length, 0);
});

test('a stored tree is repaired: unknown shapes, repeated tabs, empty panes and wild ratios', () => {
  assert.deepEqual(normalize(null), empty());
  assert.deepEqual(normalize('junk'), empty());
  const l = normalize({
    tree: {
      id: 's', axis: 'q', ratio: 400,
      first: { id: 'p', tabs: ['a', 'a', 7, 'b'], active: 'zz' },
      second: { id: 's2', axis: 'y', first: { id: 'p', tabs: ['a'] }, second: { id: 'r', tabs: ['c'], active: 'c' } },
    },
    selected: 'missing', focus: 'yes', background: ['a', 'd', 'd', 3], sizes: { a: 15, b: 200, c: 'big' },
  });
  // The repeated tab a goes from the second pane, which is then empty and collapses its split.
  assert.deepEqual(shape(l), ['x', 90, 'a,b', 'c']);
  assert.equal(panes(l)[0]!.active, 'a');
  assert.equal(new Set(panes(l).map((p) => p.id)).size, 2);
  assert.equal(l.selected, panes(l)[0]!.id);
  assert.equal(l.focus, false);
  assert.deepEqual(l.background, ['d']);
  assert.deepEqual(l.sizes, { a: 15 });
  // A layout survives its own round trip through JSON unchanged.
  assert.deepEqual(normalize(JSON.parse(JSON.stringify(l))), l);
});

test('reconcile places running terminals no tab mentions and forgets ones the core no longer has', () => {
  const id = ids();
  let l = open(empty(), 'a', undefined, id);
  l = background(open(l, 'b', undefined, id), 'b');
  l = textSize(l, 'gone', 12);
  l = open(l, 'gone', undefined, id);
  const known = new Set(['a', 'b', 'c', 'old']);
  const r = reconcile(l, ['a', 'b', 'c'], known, id);
  assert.deepEqual(tabs(r), ['a', 'c'], 'c gets a place; b stays in the background; gone leaves');
  assert.deepEqual(r.background, ['b']);
  assert.deepEqual(r.sizes, {});
  assert.equal(reconcile(r, ['a', 'b', 'c'], known, id), r, 'nothing to do changes nothing');
});

test('backgrounding a tab lists it; opening it again restores it to a pane', () => {
  const id = ids();
  let l = open(open(empty(), 'a', undefined, id), 'b', undefined, id);
  l = background(l, 'b');
  assert.deepEqual([tabs(l), l.background], [['a'], ['b']]);
  l = open(l, 'b', undefined, id);
  assert.deepEqual([tabs(l), l.background], [['a', 'b'], []]);
  assert.deepEqual(textSize(textSize(l, 'a', 99), 'b', 12).sizes, { a: 40, b: 12 });
  assert.deepEqual(textSize(textSize(l, 'a', 13), 'a', null).sizes, {});
});

test('a preview gets a place beside its terminal, takes nothing from the person, and goes with its terminal', () => {
  const id = ids();
  let l = open(open(empty(), 'a', undefined, id), 'b', undefined, id);
  const start = l;
  // With nothing to show, the layout is the one it was given.
  assert.equal(beside(l, []), l);
  // The first: a new pane at the right of the terminal's, shown there; the selection stays where it was.
  l = beside(l, [{ id: 'p1', of: 'a' }], id);
  assert.deepEqual(shape(l), ['x', 50, 'a,b', 'p1']);
  assert.equal(l.selected, start.selected);
  // The next of that terminal, and one of the terminal it shares its pane with: tabs of the same pane, the newest in front.
  l = beside(l, [{ id: 'p1', of: 'a' }, { id: 'p2', of: 'a' }, { id: 'p3', of: 'b' }], id);
  assert.deepEqual(shape(l), ['x', 50, 'a,b', 'p1,p2,p3']);
  assert.equal(paneOf(l, 'p3')?.active, 'p3');
  assert.equal(l.selected, start.selected);
  // In step already: nothing changes, and it is the same layout.
  assert.equal(beside(l, [{ id: 'p1', of: 'a' }, { id: 'p2', of: 'a' }, { id: 'p3', of: 'b' }], id), l);
  // A terminal in another pane has its previews beside itself.
  l = split(l, paneOf(l, 'a')!.id, 'y', 'c', false, id);
  l = beside(l, [{ id: 'p1', of: 'a' }, { id: 'p2', of: 'a' }, { id: 'p3', of: 'b' }, { id: 'p4', of: 'c' }], id);
  assert.deepEqual(shape(l), ['x', 50, ['y', 50, 'a,b', ['x', 50, 'c', 'p4']], 'p1,p2,p3']);
  assert.equal(l.selected, paneOf(l, 'c')!.id);
  // Focus mode stays on: a preview an agent opens is there when the person looks up.
  const one = beside(toggleFocus(open(empty(), 'a', undefined, id)), [{ id: 'p1', of: 'a' }], id);
  assert.equal(one.focus, true);
  assert.equal(one.selected, paneOf(one, 'a')!.id);
  // A terminal closed or sent to the background takes its previews out of the layout; back in a tab, they are back.
  const all = [{ id: 'p1', of: 'a' }, { id: 'p2', of: 'a' }, { id: 'p3', of: 'b' }, { id: 'p4', of: 'c' }];
  l = beside(background(l, 'a'), all, id);
  assert.deepEqual(shape(l), ['x', 50, ['y', 50, 'b', ['x', 50, 'c', 'p4']], 'p3']);
  l = beside(open(l, 'a', paneOf(l, 'b')!.id, id), all, id);
  assert.deepEqual(tabs(l).sort(), ['a', 'b', 'c', 'p1', 'p2', 'p3', 'p4']);
  assert.equal(paneOf(l, 'p1'), paneOf(l, 'p3'));
  // A preview that is closed is a tab the core no longer knows.
  l = beside(reconcile(l, [], new Set(['a', 'b', 'c', 'p3', 'p4'])), [{ id: 'p3', of: 'b' }, { id: 'p4', of: 'c' }], id);
  assert.deepEqual(tabs(l).sort(), ['a', 'b', 'c', 'p3', 'p4']);
});

test('a folder keeps Project first without changing the active terminal, including after folding back', () => {
  const only = withProject(empty(), true);
  assert.equal(paneOf(only, PROJECT)?.active, PROJECT);
  const both = open(only, 'shell');
  const beside = withProject(move(both, PROJECT, both.selected!, { edge: 'right' }), true);
  assert.equal(panes(beside).length, 2);
  const detached = withProject(beside, false);
  assert.deepEqual(tabs(detached), ['shell']);
  const back = withProject(detached, true);
  assert.deepEqual(tabs(back), [PROJECT, 'shell']);
  assert.equal(paneOf(back, 'shell')?.active, 'shell');
  assert.equal(withProject(back, true), back);
});

test('a posted picture joins a narrow terminal without changing the visible tab or keyboard', () => {
  const terminal = open(empty(), 'term');
  const picture = { id: 'map', of: 'term', tab: true };
  const joined = beside(terminal, [picture]);
  assert.equal(panes(joined).length, 1);
  assert.deepEqual(selectedPane(joined)?.tabs, ['term', 'map']);
  assert.equal(selectedPane(joined)?.active, 'term');
  const wide = beside(terminal, [{ ...picture, tab: false }]);
  assert.equal(panes(wide).length, 2);
  const folded = beside(wide, [picture]);
  assert.equal(panes(folded).length, 1);
  assert.equal(selectedPane(folded)?.active, 'term');
  const widened = beside(folded, [{ ...picture, tab: false }], undefined, true);
  assert.equal(panes(widened).length, 2);
  assert.equal(selectedPane(widened)?.active, 'term');
});

test('Open beside puts Project in a pane at the terminal\'s right, at 60 % of its width, wherever Project stood', () => {
  const id = ids();
  // Project in the terminal's own pane, behind the terminal.
  let l = open(open(empty(), PROJECT, undefined, id), 'claude', undefined, id);
  l = besideTerminal(l, 'claude', id);
  assert.deepEqual(shape(l), ['x', BESIDE_RATIO, 'claude', PROJECT]);
  assert.equal(selectedPane(l)?.active, 'claude');
  assert.equal(l.focus, false);
  const g = geometry(l, 1001, 600).panes;
  assert.equal(g.get(paneOf(l, PROJECT)!.id)!.w, 600);
  assert.equal(g.get(paneOf(l, 'claude')!.id)!.w, 400);
  // Project beside one terminal moves to the second one: its old pane goes, the first terminal fills its place again.
  l = split(l, paneOf(l, 'claude')!.id, 'y', 'codex', false, id);
  l = besideTerminal(l, 'codex', id);
  assert.deepEqual(shape(l), ['y', 50, 'claude', ['x', BESIDE_RATIO, 'codex', PROJECT]]);
  assert.equal(selectedPane(l)?.active, 'codex');
  // Focus mode ends, so that the terminal and Project both show; a terminal in no pane changes nothing.
  const focused = besideTerminal(toggleFocus(l), 'claude', id);
  assert.equal(focused.focus, false);
  assert.equal(besideTerminal(l, 'gone', id), l);
});

test('page tabs open right after Project, focus without duplicating, split beside, and survive restart normalization', () => {
  const id = ids();
  let l = open(withProject(empty(), true), 'claude', undefined, id);
  l = openPage(l, 'data-model/streaks', id);
  assert.equal(isPageTab(pageTab('data-model/streaks')), true);
  assert.equal(pageTabAddress(pageTab('data-model/streaks')), 'data-model/streaks');
  assert.deepEqual(selectedPane(l)?.tabs, [PROJECT, 'page:data-model/streaks', 'claude']);
  assert.equal(selectedPane(l)?.active, 'page:data-model/streaks');

  // A second page opens right after Project; reopening the first focuses it without duplicating.
  l = openPage(l, 'main-screen/main-screen-preview', id);
  assert.deepEqual(selectedPane(l)?.tabs, [PROJECT, 'page:main-screen/main-screen-preview', 'page:data-model/streaks', 'claude']);
  l = openPage(l, 'data-model/streaks', id);
  assert.equal(tabs(l).filter((t) => t === 'page:data-model/streaks').length, 1);
  assert.equal(selectedPane(l)?.active, 'page:data-model/streaks');

  // Splitting a page tab places it in its own pane beside the board and preserves normalization across restart.
  l = split(l, paneOf(l, PROJECT)!.id, 'x', 'page:data-model/streaks', false, id);
  assert.equal(panes(l).length, 2);
  assert.equal(paneOf(l, 'page:data-model/streaks')?.active, 'page:data-model/streaks');
  const restored = normalize(JSON.parse(JSON.stringify(l)));
  const known = new Set([PROJECT, 'claude', ...tabs(restored).filter(isPageTab)]);
  assert.deepEqual(tabs(reconcile(restored, ['claude'], known, id)), tabs(l));
});

// ——— Tab windows ———

test('a tab moved to a new window goes back to its place: its pane, before the tab it stood before', () => {
  const id = ids();
  let l = open(open(open(empty(), 'a', undefined, id), 'b', undefined, id), 'c', undefined, id);
  const pane = paneOf(l, 'b')!.id;
  l = takeOut(l, 'b', 'w1', id);
  assert.deepEqual(shape(l), 'a,c');
  assert.deepEqual(tabs(l.windows.w1!), ['b']);
  assert.deepEqual(l.from.b, { pane, at: 1, before: 'c' });
  // The main window keeps no second place for it, and gives the running terminal none.
  assert.deepEqual(shape(reconcile(l, ['a', 'b', 'c'], new Set(['a', 'b', 'c']), id)), 'a,c');
  l = putBack(l, 'b', id);
  assert.deepEqual(shape(l), 'a,b,c');
  assert.equal(paneOf(l, 'b')?.active, 'b');
  assert.deepEqual(l.windows, {});
  assert.deepEqual(l.from, {});
});

test('a tab that had its pane alone goes back into a pane of its own beside the same panes, at the same ratio', () => {
  const id = ids();
  let l = open(empty(), 'a', undefined, id);
  l = split(l, l.selected!, 'x', 'b', false, id);
  l = split(l, paneOf(l, 'b')!.id, 'y', 'c', false, id);
  l = resize(l, (l.tree as { id: string }).id, 30);
  assert.deepEqual(shape(l), ['x', 30, 'a', ['y', 50, 'b', 'c']]);
  l = takeOut(l, 'a', 'w1', id);
  assert.deepEqual(shape(l), ['y', 50, 'b', 'c']);
  l = putBack(l, 'a', id);
  assert.deepEqual(shape(l), ['x', 30, 'a', ['y', 50, 'b', 'c']]);
  // The same from the other side, with a neighbour that has gone meanwhile: the tab stands beside what is left.
  l = takeOut(l, 'c', 'w2', id);
  l = close(l, 'b');
  l = putBack(l, 'c', id);
  assert.deepEqual(shape(l), 'a,c');
});

test('closing a tab window gives every tab back, those that left one pane in their order', () => {
  const id = ids();
  let l = open(empty(), 'a', undefined, id);
  l = split(l, l.selected!, 'x', 'b', false, id);
  l = open(l, 'c', paneOf(l, 'b')!.id, id);
  l = takeOut(l, 'b', 'w1', id);
  l = takeOut(l, 'c', 'w1', id);
  assert.deepEqual(shape(l), 'a');
  assert.deepEqual(tabs(l.windows.w1!), ['b', 'c']);
  l = putBackWindow(l, 'w1', id);
  assert.deepEqual(shape(l), ['x', 50, 'a', 'b,c']);
  assert.deepEqual(l.windows, {});
});

test('a tab moved on from one tab window to another keeps its place in the main window', () => {
  const id = ids();
  let l = open(open(empty(), 'a', undefined, id), 'b', undefined, id);
  l = takeOut(l, 'a', 'w1', id);
  l = takeOut(l, 'b', 'w1', id);
  l = takeOut(l, 'a', 'w2', id);
  assert.deepEqual(tabs(l.windows.w1!), ['b']);
  assert.deepEqual(tabs(l.windows.w2!), ['a']);
  l = putBackWindow(putBackWindow(l, 'w2', id), 'w1', id);
  assert.deepEqual(shape(l), 'a,b');
});

test('a tab window works on its own arrangement; what it takes leaves the main window, and a window left empty goes', () => {
  const id = ids();
  let l = open(open(open(empty(), 'a', undefined, id), 'b', undefined, id), 'p1', undefined, id);
  l = takeOut(l, 'b', 'w1', id);
  let v = windowView(l, 'w1');
  assert.deepEqual(shape(v), 'b');
  assert.deepEqual(v.windows, {});
  // A terminal opened in the tab window, and a preview the main window had that the tab window takes.
  v = open(open(v, 'n', undefined, id), 'p1', undefined, id);
  l = intoWindow(l, 'w1', v);
  assert.deepEqual(shape(l), 'a');
  assert.deepEqual(tabs(l.windows.w1!), ['b', 'n', 'p1']);
  assert.ok(l.from.b && !l.from.n);
  // Closing the window's tabs there: the window goes, and so do the places kept for them.
  v = close(close(close(windowView(l, 'w1'), 'b'), 'n'), 'p1');
  l = intoWindow(l, 'w1', v);
  assert.deepEqual(l.windows, {});
  assert.deepEqual(l.from, {});
});

test('a stored arrangement keeps its tab windows and places; a tab in both stays in the main window', () => {
  const id = ids();
  const l = takeOut(open(open(empty(), 'a', undefined, id), 'b', undefined, id), 'b', 'w1', id);
  const back = normalize(JSON.parse(JSON.stringify(l)));
  assert.deepEqual(back.windows, l.windows);
  assert.deepEqual(back.from, l.from);
  const both = normalize({ ...JSON.parse(JSON.stringify(l)), tree: { id: 'm', tabs: ['a', 'b'], active: 'a' } });
  assert.deepEqual(both.windows, {});
  assert.deepEqual(both.from, {});
  // A window with a name the host cannot give a window is dropped.
  assert.deepEqual(normalize({ windows: { 'w 1': { tree: { id: 'x', tabs: ['c'] } } } }).windows, {});
  // A tab the main window shows again leaves its tab window.
  assert.deepEqual(settle(open(l, 'b', undefined, id)).windows, {});
  // A terminal the core no longer knows leaves its tab window, which goes with it.
  assert.deepEqual(reconcile(l, ['a'], new Set(['a']), id).windows, {});
});

test('the selected pane supplies the destination, including Project and a chosen empty folder', () => {
  const local = {target:'laptop',project_id:'main',checkout:'/Users/sam/projects/tapped'};
  const remote = {target:'devbox',project_id:'main',checkout:'/home/sam/projects/tapped'};
  const bench = {...remote,project_id:'second',checkout:'/home/sam/experiments/tapped-bench'};
  const left = open(empty(), PROJECT);
  const two = split(left,left.selected!, 'x','hello');
  const place = (l: Layout) => panePlace(selectedPane(l),local,id => id === 'hello' ? remote : undefined);
  assert.deepEqual(place(two), remote);
  assert.deepEqual(place(select(two,left.selected!)), local);
  assert.deepEqual(place(normalize(open(two,emptyTab(bench)))), bench);
  assert.deepEqual(place(empty()), local);
});

test('the board shortcut fronts, hides, then restores one Project tab after a restart', () => {
  const working = withProject(open(empty(), 'usage'), true);
  const front = toggleBoard(working);
  assert.equal(selectedPane(front)?.active, PROJECT);
  const hidden = normalize(toggleBoard(front));
  assert.deepEqual(tabs(arrangeBoard(hidden,true)), ['usage']);
  assert.equal(hidden.boardHidden,true);
  const restored = toggleBoard(hidden);
  assert.equal(selectedPane(restored)?.active, PROJECT);
  assert.deepEqual(tabs(restored),[PROJECT,'usage']);
  assert.equal(working.boardHidden,undefined);
  assert.deepEqual(tabs(hideBoard(working)), ['usage']);
  const left = working.selected!;
  const splitBoard = open(split(working,left,'x','hello'),PROJECT);
  assert.equal(selectedPane(toggleBoard(splitBoard,'hello'))?.active,'hello');
});

test('the board command keeps its meaning across window edits and fronts a background detached board', () => {
  const working = withProject(open(empty(), 'usage'),true);
  const front = open(working,PROJECT);
  const action = boardShortcut(front);
  const changed = open(front,'hello');
  assert.equal(toggleBoard(changed,'usage',action).boardHidden,true);
  assert.equal(selectedPane(toggleBoard(front,undefined,boardShortcut(working)))?.active,PROJECT);
  const detached = takeOut(takeOut(working,PROJECT,'board'),'usage','board');
  const view = windowView(detached,'board');
  assert.equal(boardShortcut(view),'show');
  const shown = intoWindow(detached,'board',toggleBoard(view));
  assert.equal(selectedPane(windowView(shown,'board'))?.active,PROJECT);
  const hidden = hideBoard(putBack(shown,PROJECT));
  assert.deepEqual(tabs(windowView(hidden,'board')),['usage']);
  assert.deepEqual(tabs(hidden),[VACANT]);
  assert.deepEqual(tabs(toggleBoard(hidden)),[PROJECT]);
});

test('only an empty project with its board hidden needs the vacant New tab', () => {
  const working = withProject(open(empty(), 'usage'), true);
  assert.deepEqual(tabs(arrangeBoard(close(working,'usage'),true)), [PROJECT]);
  const vacant = arrangeBoard(close(hideBoard(working),'usage'),true);
  assert.deepEqual(tabs(vacant),[VACANT]);
  assert.deepEqual(tabs(toggleBoard(vacant)),[PROJECT]);
  assert.deepEqual(tabs(launchTab(vacant,'bash')),['bash']);
  assert.deepEqual(tabs(arrangeBoard(empty(),false)),[]);
});

test('a session replaces the chosen New at its exact index and leaves the other pane alone', () => {
  const id = emptyTab({target:'devbox', project_id:'second',checkout:'/bench'});
  const l = open(open(open(empty(),PROJECT),id),'hello');
  const left = select(l,l.selected!,id);
  const both = split(left,left.selected!,'y','usage');
  const started = launchTab(both,'bash',left.selected!);
  assert.deepEqual(shape(started),['y',50,'project,bash,hello','usage']);
  assert.equal(selectedPane(started)?.active,'bash');
  assert.deepEqual(tabs(close(l,id)),[PROJECT,'hello']);
  const early = open(left,'agent');
  assert.deepEqual(tabs(launchTab(early,'agent',left.selected!,id)),[PROJECT,'agent','hello']);
  assert.deepEqual(tabs(launchTab(left,'other',left.selected!,null)),[PROJECT,id,'hello','other']);
});

test('a session keeps its destination through a restart, detach and return until its tab is gone', () => {
  const place = {target:'devbox',project_id:'second',checkout:'/bench'};
  const live = {...place, live:true, sessions:[{key:'transient'}]};
  const l = launchTab(open(empty(),PROJECT),'bash',undefined,null,live);
  live.checkout = '/changed';
  assert.deepEqual(l.places?.bash,place);
  assert.deepEqual(normalize(l).places?.bash,place);
  const away = takeOut(l,'bash','window');
  assert.deepEqual(normalize(away).places?.bash,place);
  const back = putBack(away,'bash');
  assert.deepEqual(back.places?.bash,place);
  assert.equal(settle(close(back,'bash')).places?.bash,undefined);
  assert.equal(normalize({...l,places:{bash:{target:23},gone:place}}).places,undefined);
});

test('the Board key counts distinct agent showings since last seen, ignoring edits, removals and personal pages', () => {
  const page = {name:'counts',area:'ui',maker:{agent:'claude'},time:12,generation:'g1',version:'v1'};
  const seen = pageGenerations([page]);
  const moved = {...page, version:'v2'};
  assert.equal(unreadPages(seen,pageGenerations([moved])),0);
  const next = pageGenerations([{...page,generation:'g3'}, {...page,area:'other'}, {...page,name:'notes',maker:{agent:'you'}}]);
  assert.equal(unreadPages(seen,next),2);
  assert.equal(unreadPages(next,next),0);
  assert.equal(unreadPages(seen,pageGenerations([])),0);
});
