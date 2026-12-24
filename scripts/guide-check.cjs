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

test('the sandbox guide names the four agents and how to sign in and remove the sign-in', () => {
  const section = guide.match(/<section id="sandbox"[^>]*>.*?<\/section>/s)[0];
  assert.match(section, /Claude Code, Codex, Antigravity or OpenCode/);
  assert.match(section, /Open accounts\.google\.com in browser.*Browser code.*Submit code.*Remove from sandboxes/);
});

test('Only model providers names the shared Google host and limits the exception to Antigravity', () => {
  const row = guide.match(/<tr><th scope="row">Only model providers<\/th>(.*?)<\/tr>/s)[1];
  assert.match(row, /port 443.*Antigravity.*<code>www\.googleapis\.com<\/code>/);
  assert.match(guide, /only a sandbox started for Antigravity.*<code>www\.googleapis\.com<\/code> on port 443.*every path/);
  assert.doesNotMatch(row, /storage\.googleapis\.com|run\.app|\*/);
});

if (process.argv.includes('--chromium') || process.argv.includes('--webkit')) {
  test('the sandbox table and its Google host note fit the guide', async (t) => {
    const engine = require('./check-browser.cjs');
    const browser = await engine.launch({ headless: true });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(require('node:url').pathToFileURL(path.resolve(__dirname, '../site/docs/index.html')).href);
    const table = page.locator('#sandbox .table-wrap').filter({ hasText: 'Only model providers' });
    await table.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await page.evaluate(() => document.fonts.ready);
    assert.ok(await table.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    const note = page.locator('#sandbox p').filter({ hasText: 'www.googleapis.com' });
    const first = await table.boundingBox(), last = await note.boundingBox();
    await page.screenshot({
      path: path.resolve(__dirname, '../output/shots/guide-providers-' + engine.name() + '.png'),
      clip: { x: first.x - 12, y: first.y - 12, width: first.width + 24, height: last.y + last.height - first.y + 24 },
    });
  });
}
