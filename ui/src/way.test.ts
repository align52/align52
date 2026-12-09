import test from 'node:test';
import assert from 'node:assert/strict';
import type {Thought} from '../../core/proto/protocol.ts';
import {agentState,letters,lettersOf,briefOf,into,middle} from './way.ts';

test('an agent\'s row says what its own commands said, and when, and never more', () => {
  const row = (o: object = {}) => ({ supported: true, installed: true, checks: true, signed_in: null as boolean | null, stale: false, checked: 0, ...o });
  const says = (o: object, looking = false) => agentState(row(o), looking, '2 h ago');
  assert.equal(says({ supported: false, installed: false }), 'does not run on this system yet');
  assert.equal(says({ installed: false, signed_in: true }), 'not installed');
  // Nothing of it runs as the app starts: until it is asked, nothing is known, and the row says so.
  assert.equal(says({}), 'not checked yet');
  assert.equal(says({}, true), 'checking…');
  assert.equal(says({ signed_in: true, checked: 9 }), 'signed in');
  assert.equal(says({ signed_in: false, checked: 9 }), 'not signed in');
  // What a core before this one kept, or what stands because it could not say this time, has its age.
  assert.equal(says({ signed_in: true, checked: 9, stale: true }), 'signed in when last checked, 2 h ago');
  assert.equal(says({ signed_in: false, checked: 9, stale: true }, true), 'not signed in when last checked, 2 h ago');
  assert.equal(says({ checked: 9 }), 'sign-in could not be checked');
  // One with no command that says whether it has a key is never asked, and never shown as signed in or out.
  assert.equal(says({ checks: false, checked: 9 }, true), 'sign-in not checked');
});

test('the two letters of a ring are no two agents alike', () => {
  assert.deepEqual(['agy', 'pi', 'opencode', 'two-words', 'x'].map(letters), ['Ag', 'Pi', 'Op', 'TW', 'X']);
  // Alone, each shows its own.
  assert.deepEqual([...lettersOf(['agy', 'pi', 'opencode']).values()], ['Ag', 'Pi', 'Op']);
  // Where a later one's are taken, it keeps its first letter and takes its next letter that is free.
  assert.deepEqual([...lettersOf(['comet', 'codex', 'cody', 'co']).entries()], [['comet', 'Co'], ['codex', 'Cd'], ['cody', 'Cy'], ['co', 'Co']]);
  assert.deepEqual([...lettersOf(['crest', 'cline', 'crow']).values()], ['Cr', 'Cl', 'Co']);
  // A ring too small for two letters shows one, and still no two agents the same.
  assert.deepEqual([...lettersOf(['agy', 'pi', 'opencode'], true).values()], ['A', 'P', 'O']);
  assert.deepEqual([...lettersOf(['agy', 'aisle', 'amp'], true).values()], ['A', 'I', 'M']);
});

test('the brief shows only when it says the words differently', () => {
  assert.equal(briefOf({ text: 'Fix the header.', brief: 'fix the header' }), null);
  assert.equal(briefOf({ text: 'Fix the header', brief: null }), null);
  assert.equal(briefOf({ text: 'äh, also der Header, der soll, nee, der muss einzeilig bleiben', brief: 'Der Header muss einzeilig bleiben.' }), 'Der Header muss einzeilig bleiben.');
});

test('heard words go in at the caret, set off from what is beside them', () => {
  assert.deepEqual(into('', 0, 0, 'Der Header bleibt einzeilig'), { text: 'Der Header bleibt einzeilig', caret: 27 });
  assert.deepEqual(into('Fix the header', 14, 14, 'and keep the logo'), { text: 'Fix the header and keep the logo', caret: 32 });
  assert.deepEqual(into('Fix  now.', 4, 4, ' the header '), { text: 'Fix the header now.', caret: 14 });
  assert.deepEqual(into('Fix it, please', 4, 6, 'the header'), { text: 'Fix the header, please', caret: 14 });
});

test('a project name too long for its column is cut in the middle', () => {
  assert.equal(middle('cuegrid'), 'cuegrid');
  assert.equal(middle('a'.repeat(24)), 'a'.repeat(24));
  const cut = middle('harbormaster-tide-tables-backend-v2');
  assert.equal([...cut].length, 24);
  assert.equal(cut, 'harbormaster…-backend-v2');
});
