import * as L from './layout.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Drafts, closeDraft, retarget, openingPlace, placeKey, sandboxLabel, sheetShortcut, startLabel, stripMenu } from './new-session-state.ts';

test('Start only promises to send a nonblank draft', () => {
  for (const draft of ['', ' \n\t']) assert.deepEqual([startLabel(draft), sandboxLabel(draft)], ['Start', 'Start in new sandbox']);
  for (const draft of ['a','\n What changed?']) assert.deepEqual([startLabel(draft), sandboxLabel(draft)], ['Start and send', 'Start in new sandbox and send']);
});

test('the menu gets Tab, Escape and Return first and composition never sends the draft', () => {
  const enter = {key:'Enter', defaultPrevented:false, isComposing:false, metaKey:true, ctrlKey:false};
  const escape = {...enter, key:'Escape', metaKey:false};
  assert.equal(sheetShortcut(enter, false), 'primary');
  assert.equal(sheetShortcut({...enter, metaKey:false, ctrlKey:true}, false), 'primary');
  assert.equal(sheetShortcut({...enter, metaKey:false}, false), undefined);
  assert.equal(sheetShortcut(escape, false), 'escape');
  const tab = {...escape, key:'Tab'};
  assert.equal(sheetShortcut(tab, false), 'tab');
  for (const key of [enter, escape, tab]) {
    assert.equal(sheetShortcut(key, true), undefined);
    assert.equal(sheetShortcut({...key, defaultPrevented:true}, false), undefined);
    assert.equal(sheetShortcut({...key, isComposing:true}, false), undefined);
  }
});

test('the focused folder, explicit machine request and interrupted sandbox take precedence in that order', () => {
  const focus = {target:'devbox',project_id:'main',checkout:'~/projects/tapped'};
  const requested = {...focus,project_id:'bench',checkout:'~/experiments/tapped-bench'};
  const sandbox = {...focus,target:'sandbox'};
  assert.deepEqual(openingPlace(focus), focus);
  assert.deepEqual(openingPlace(focus, requested), requested);
  assert.deepEqual(openingPlace(focus, requested, sandbox), sandbox);
  assert.equal(new Set([focus,requested,sandbox].map(placeKey)).size, 3);
});

test('both rows open above the strip, keeping draft space and containing the menu at either edge', () => {
  const strip = {top:300,left:0,right:598};
  const where = stripMenu(strip, 0, {left:96,right:582}, 424, 'start');
  assert.deepEqual(where, {bottom:304,left:96,maxHeight:236});
  const effort = stripMenu(strip, 0, {left:289,right:349}, 320, 'center');
  assert.deepEqual(effort, {...where,left:159});
  assert.equal(stripMenu(strip, 0, {left:16,right:88}, 320, 'center').left, 0);
  assert.equal(stripMenu(strip, 0, {left:400,right:582}, 400, 'start').left, 198);
  assert.equal(stripMenu(strip, 0, {left:400,right:582}, 400, 'end').left, 182);
});

test('two drafts in one folder keep their own text, agent and model until closed', () => {
  const book = new Drafts();
  const first = book.get('a','new:1');
  first.prompt = 'unsent text';
  first.agent = 'codex';
  first.picks.codex = {model:'sol'};
  const second = book.get('a','new:2');
  second.agent = 'claude';
  assert.equal(second.prompt,'');
  assert.deepEqual(second.picks,{});
  assert.equal(book.get('a','new:1').agent,'codex');
  assert.equal(book.get('b','new:1').prompt,'');
  book.keep('a', L.open(L.normalize({}), 'new:2'));
  assert.equal(book.get('a','new:1').prompt,'');
  assert.equal(book.get('a','new:2'),second);
});

test('retargeting saves just the address, keeps position and restores the actual opener', () => {
  const real = L.open(L.open(L.normalize({}), 'one'), 'two');
  const before = L.open(L.open(real,'one'),'new:1');
  const place = {target:'devbox',project_id:'same',checkout:'/work',prompt:'private'};
  const after = retarget(before,'new:1',place);
  assert.deepEqual(L.tabs(after), L.tabs(before));
  assert.equal(before.places?.['new:1'],undefined);
  assert.deepEqual(L.normalize(after).places?.['new:1'],{target:'devbox',project_id:'same',checkout:'/work'});
  assert.equal(L.selectedPane(closeDraft(after,'new:1','one'))?.active,'one');
  assert.equal(retarget(after,'one',place),after);
});

test('adding a split and closing it returns to the tab that opened the draft', () => {
  const parent = L.open(L.normalize({}), 'one');
  const split = L.split(parent, parent.selected!, 'x', 'new:1');
  const back = closeDraft(split,'new:1','one');
  assert.equal(L.panes(back).length,1);
  assert.equal(L.selectedPane(back)?.active,'one');
});

test('typing in the vacant tab keeps it when the board returns', () => {
  const empty = L.hideBoard(L.showBoard(L.normalize({})));
  const pinned = retarget(empty,L.VACANT,{target:'devbox',project_id:'main',checkout:'/work'});
  assert.ok(L.paneOf(L.showBoard(pinned), L.VACANT));
  assert.equal(L.paneOf(L.showBoard(empty), L.VACANT), undefined);
});

test('a later start fills a moved draft without taking another draft’s focus', () => {
  const opening = L.open(L.normalize({}), 'one');
  const moved = L.split(L.open(opening,'new:1'), opening.selected!, 'x', 'new:1');
  const editing = L.open(moved, 'new:2',opening.selected!);
  const after = L.launchTab(editing,'session',opening.selected!,'new:1');
  assert.equal(L.selectedPane(after)?.active,'new:2');
  assert.equal(L.paneOf(after,'session')?.id,moved.selected);
  assert.equal(L.paneOf(after,'new:1'),undefined);
});
