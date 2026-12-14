// The sidebar's width (side-width.ts): what is kept, how it is held between the smallest and the largest, and how a
// narrower window pulls it in. Run by `npm run check` with Node's own test runner.
import assert from 'node:assert/strict';
import test from 'node:test';
import { SIDE_DEFAULT, SIDE_MAX, SIDE_MIN, SIDE_STEP, keyWidth, readWidth, sideMax, sideMin, sideWidth, textScale, widthKey } from './side-width.ts';
import { CLOSE_KEY, footFit } from './sidebar-foot.ts';

test('the width is held between the smallest and the largest', () => {
  assert.equal(sideWidth(undefined, 1180), SIDE_DEFAULT);
  assert.equal(sideWidth(1, 1180), SIDE_MIN);
  assert.equal(sideWidth(9999, 1600), SIDE_MAX);
  assert.equal(sideWidth(300.4, 1180), 300);
  assert.equal(sideWidth(Number.NaN, 1180), SIDE_DEFAULT);
});

test('a narrower window pulls the sidebar in, and a wider one gives back the chosen width', () => {
  // The workspace keeps three fifths of the window: at 800 px, the narrowest the sidebar stands beside it, 320 px.
  assert.equal(sideMax(800), 320);
  assert.equal(sideWidth(400, 800), 320);
  assert.equal(sideWidth(400, 1180), 400);
  // At the smallest window the host allows (640 px) the default still fits.
  assert.equal(sideWidth(undefined, 640), SIDE_DEFAULT);
  // Never below the smallest, however narrow the window.
  assert.equal(sideMax(200), SIDE_MIN);
  assert.equal(sideWidth(400, 200), SIDE_MIN);
  // Every window width leaves the workspace at least three fifths, from the default up.
  for (let w = 640; w <= 3000; w += 20) {
    const side = sideWidth(9999, w);
    assert.ok(side <= w * 0.4 && side >= SIDE_MIN && side <= SIDE_MAX, `${w}: ${side}`);
  }
});

test('the large text size moves the smallest width up, the small one keeps it', () => {
  assert.equal(sideMin(textScale('large')), 207);
  assert.equal(sideMin(textScale('normal')), SIDE_MIN);
  assert.equal(sideMin(textScale('small')), SIDE_MIN);
  assert.equal(sideWidth(1, 1180, textScale('large')), 207);
  assert.equal(sideWidth(300, 1180, textScale('large')), 300);
  assert.equal(keyWidth('Home', 300, 1180, textScale('large')), 207);
  assert.equal(keyWidth('ArrowLeft', 210, 1180, textScale('large')), 207);
});

test('what is kept is read back, and what is not usable is the default', () => {
  assert.equal(readWidth('260'), 260);
  assert.equal(readWidth('259.6'), 260);
  assert.equal(readWidth(null), undefined);
  assert.equal(readWidth(''), undefined);
  assert.equal(readWidth('wide'), undefined);
  assert.equal(readWidth('-40'), undefined);
  assert.equal(sideWidth(readWidth('wide'), 1180), SIDE_DEFAULT);
});

test('each window keeps its own width: the main window one, each project window its own', () => {
  assert.equal(widthKey(null), 'align52.sideWidth');
  assert.equal(widthKey(''), 'align52.sideWidth');
  assert.equal(widthKey('p1'), 'align52.sideWidth.p1');
  assert.ok(widthKey('p1') !== widthKey('p2'));
});

test('the keys on the edge: arrows a step, Home the smallest, End the largest', () => {
  assert.equal(keyWidth('ArrowRight', 224, 1180), 224 + SIDE_STEP);
  assert.equal(keyWidth('ArrowLeft', 224, 1180), 224 - SIDE_STEP);
  assert.equal(keyWidth('ArrowLeft', SIDE_MIN + 4, 1180), SIDE_MIN);
  assert.equal(keyWidth('ArrowRight', 470, 1600), SIDE_MAX);
  assert.equal(keyWidth('ArrowRight', 320, 800), 320);
  assert.equal(keyWidth('Home', 300, 1180), SIDE_MIN);
  assert.equal(keyWidth('End', 300, 1180), sideMax(1180));
  assert.equal(keyWidth('Enter', 300, 1180), undefined);
});

test('at the smallest width the foot keeps a ring and Settings in its one row', () => {
  // The foot's room for rings (sidebar.tsx measureFoot): the width less its 1 px edge, its padding (12 + 6), Settings
  // (28) and the gap before it (6).
  const room = SIDE_MIN - 1 - 18 - 28 - 6;
  for (let n = 1; n <= 12; n++) {
    const fit = footFit(n, room);
    assert.ok(fit.shown >= 1, `${n} rings: ${JSON.stringify(fit)}`);
    assert.ok(fit.shown * CLOSE_KEY + (fit.shown < n ? 28 : 0) <= room, `${n} rings: ${JSON.stringify(fit)}`);
  }
  // The five agents the app knows all stand there, closer.
  assert.deepEqual(footFit(5, room), { close: true, shown: 5 });
});
