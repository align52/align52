// Follow the published board, terminal, feedback and statistics examples at both picture sizes.
const assert = require('node:assert/strict');
const { exercise } = require('./verify-pages.cjs');

async function story(browser, url) {
  const page = await browser.newPage({ reducedMotion: 'reduce', deviceScaleFactor: 2 });
  try {
    for (const width of [1440, 1024, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(url);
      assert.deepEqual(await page.locator('section.chapter').evaluateAll(nodes => nodes.map(n => n.id)),
        ['board', 'terminals', 'feedback', 'stats']);

      for (const [label, id] of [['Dev server preview', 'server-example'], ['Isolated page view', 'page-example']]) {
        const button = page.getByRole('button', { name: label, exact: true });
        await button.click();
        assert.equal(await button.getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('#' + id).isVisible(), true);
        assert.equal(await page.locator('#terminals .split:visible').count(), 1);
      }
      const commands = await page.locator('#page-example pre').innerText();
      assert.deepEqual(Array.from(commands.matchAll(/\$ align52 (\S+)/g), m => m[1]), ['show', 'read', 'built', 'still-true']);

      const pictures = await page.locator('main .chapter img').evaluateAll(async images =>
        Promise.all(images.map(async img => {
          img.loading = 'eager';
          await img.decode();
          const source = img.closest('picture')?.querySelector('source');
          const narrow = source && matchMedia(source.media).matches;
          const declared = narrow ? source : img;
          return [new URL(img.currentSrc).pathname.split('/').pop(), img.naturalWidth, img.naturalHeight,
            Number(declared.getAttribute('width')), Number(declared.getAttribute('height'))];
        })));
      const names = ['board', 'page', 'preview', 'sketch', 'note', 'send', 'stats'];
      assert.deepEqual(pictures.map(p => p[0]), names.map(name =>
        name + (width === 390 && name !== 'note' ? '-narrow' : '') + '.webp'));
      for (const [name, w, h, declaredW, declaredH] of pictures) {
        assert.deepEqual([w, h], [declaredW, declaredH], name);
      }
    }
  } finally {
    await page.close();
  }
}

exercise(story).catch(error => { console.error(error); process.exitCode = 1; });
