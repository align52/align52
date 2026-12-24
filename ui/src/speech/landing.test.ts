import test from 'node:test';
import assert from 'node:assert/strict';
import { speechLanding, terminalWords } from './landing.ts';

test('the foreground and keyboard owner at key-down choose the destination', () => {
  for (const place of ['terminal','field','none'] as const) {
    assert.equal(speechLanding(true, place), place === 'none' ? 'sheet' : place);
    assert.equal(speechLanding(false, place), 'sheet');
  }
});
test('terminal speech cannot send Enter, a tab or an escape sequence', () => {
  assert.equal(terminalWords('retry\r\nnow\tplease\x1b\x03\r'), 'retry now please');
});
