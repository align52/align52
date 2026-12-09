import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REST_LINES, breakLine, joinBackward, joinForward, noteLines, noteText, noteTie, noteTitle, restCap, toggleCheck,
} from './note-text.ts';

const kinds = (text: string) => noteLines(text).map(l => l.kind);
const gaps = (text: string) => noteLines(text).map(l => l.gap);

test('the first line is the title and every line below is a paragraph, a list item or a box', () => {
  const note = 'Between sets\nKeep the last split visible.\n- Last split, large\n- Rest clock below it\n[x] Read the lane pad\n[ ] Bring the timer back';
  assert.deepEqual(kinds(note), ['title', 'text', 'item', 'item', 'done', 'check']);
  assert.deepEqual(noteLines(note).map(l => l.content),
    ['Between sets', 'Keep the last split visible.', 'Last split, large', 'Rest clock below it', 'Read the lane pad', 'Bring the timer back']);
  // Two px under the title, ten between blocks, none inside a list; ticked and open boxes are one list.
  assert.deepEqual(gaps(note), [0, 2, 10, 0, 10, 0]);
  assert.deepEqual(gaps('Plan\n- a\n[ ] b\nAfter'), [0, 2, 10, 10]);
  // The title stays the title whatever it starts with; markers need their space.
  assert.deepEqual(kinds('- not a list\n-no\n[ ]no\n[X] yes'), ['title', 'text', 'text', 'done']);
  assert.equal(noteTitle('\n  Between sets \nKeep'), 'Between sets');
  assert.equal(noteText('\r\n\nBetween sets  \r\n- Last split \n\n'), 'Between sets\n- Last split');
});

test('a box ticks and unticks in place and nothing else changes', () => {
  const note = 'Before the meet\n[ ] Book lanes 1 to 4\n[x] Charge the pads\n- [ ] not a box';
  const ticked = toggleCheck(note, 1);
  assert.equal(ticked, 'Before the meet\n[x] Book lanes 1 to 4\n[x] Charge the pads\n- [ ] not a box');
  assert.equal(toggleCheck(ticked, 2), 'Before the meet\n[x] Book lanes 1 to 4\n[ ] Charge the pads\n- [ ] not a box');
  assert.equal(toggleCheck(note, 0), note);
  assert.equal(toggleCheck(note, 3), note);
  assert.equal(toggleCheck(note, 9), note);
  assert.deepEqual(kinds(ticked), ['title', 'done', 'done', 'item']);
});

test('Enter keeps a list going and ends it on an empty item; Backspace drops a marker before it joins lines', () => {
  const list = 'Plan\n- Last split';
  assert.deepEqual(breakLine(list, list.length), {text:'Plan\n- Last split\n- ', caret:list.length + 3});
  assert.deepEqual(breakLine('Plan\n- ', 7), {text:'Plan\n', caret:5});
  assert.deepEqual(breakLine('Plan\n[x] Done', 13), {text:'Plan\n[x] Done\n[ ] ', caret:18});
  assert.deepEqual(breakLine('Between sets', 7), {text:'Between\n sets', caret:8});
  assert.deepEqual(breakLine('Plan\nab', 6, 7), {text:'Plan\na\n', caret:7});
  assert.deepEqual(joinBackward('Plan\n- Last', 7), {text:'Plan\nLast', caret:5});
  assert.deepEqual(joinBackward('Plan\nLast', 5), {text:'PlanLast', caret:4});
  assert.equal(joinBackward('Plan\nLast', 6), undefined);
  assert.deepEqual(joinForward('Plan\n[ ] Box', 4), {text:'PlanBox', caret:4});
  assert.equal(joinForward('Plan\nBox', 2), undefined);
});

test('a note shows whole up to fourteen lines; a longer one stops at the fourteenth, which fades', () => {
  const rows = (n: number) => Array.from({length:n}, (_, i) => ({top:i * 22, bottom:i * 22 + 22}));
  assert.equal(REST_LINES, 14);
  assert.equal(restCap(rows(14)), undefined);
  assert.equal(restCap(rows(15)), 14 * 22);
  // Fragments of one wrapped line count once, and gaps between blocks do not count as lines.
  const wrapped = rows(14).flatMap(r => [r, {top:r.top + 1, bottom:r.bottom - 1}]);
  assert.equal(restCap(wrapped), undefined);
  const spaced = Array.from({length:20}, (_, i) => ({top:i * 32, bottom:i * 32 + 22}));
  assert.equal(restCap(spaced), 13 * 32 + 22);
});

test('a tie runs straight from the note to the tile, into it on a piece', () => {
  const tile = {x:406, y:24, w:264, h:237};
  assert.deepEqual(noteTie({x:718, y:24, w:264, h:120}, tile, false), {x:718, y:48, length:48, angle:Math.PI, end:false});
  assert.deepEqual(noteTie({x:94, y:86, w:264, h:96}, tile, true), {x:358, y:110, length:66, angle:0, end:true});
  const below = noteTie({x:406, y:400, w:264, h:80}, tile, false)!;
  assert.equal(Math.round(below.angle * 180 / Math.PI), -90);
  assert.equal(Math.round(below.length), 400 - 261);
  assert.equal(noteTie({x:420, y:40, w:264, h:80}, tile, false), undefined);
});
