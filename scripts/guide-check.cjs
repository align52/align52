const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const guide = fs.readFileSync(path.join(__dirname, '../site/docs/index.html'), 'utf8');

test('each guide chapter has one section link in reading order', () => {
  const chapters = [...guide.matchAll(/<section id="([^"]+)"/g)].map(match => match[1]);
  const contents = guide.match(/<nav class="contents".*?<\/nav>/s)[0];
  const links = [...contents.matchAll(/href="#([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(links, chapters);
  assert.equal(new Set(chapters).size, chapters.length);
  for (const [, id] of guide.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(guide.includes('id="' + id + '"'), 'Missing guide section ' + id);
  }
});

test('the guide documents the four page commands and the current board', () => {
  for (const command of ['show', 'read', 'built', 'still-true']) assert.ok(guide.includes('align52 ' + command));
  assert.doesNotMatch(guide, /From a sketch to a kept build|Results and Discard|<h2[^>]*>(Capture|Effects)<|·/);
});
