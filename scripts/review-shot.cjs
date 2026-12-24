// Opt-in full-window evidence for the window review, using the existing page fixtures.
const path = require('node:path');
module.exports = async function reviewShot(page, name, check) {
  const size = page.viewportSize();
  for (const width of [1440, 720]) {
    await page.setViewportSize({width, height: 960});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await check?.(width);
    if (process.argv.includes('--review-shots'))
      await page.screenshot({path:path.resolve(__dirname, '../output/shots', name + '-' + width + '.png'), animations:'disabled', caret:'hide'});
  }
  await page.setViewportSize(size);
};
