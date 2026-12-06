// Take the layers from the same fixture, at the same size, as its finished photograph.
module.exports = async function plates(page, element, scene, save) {
  const box = await element.boundingBox();
  async function bounds(selector) {
    return element.locator(selector).evaluateAll((nodes, frame) => nodes.map(node => {
      const r = node.getBoundingClientRect();
      return [r.x-frame.x, r.y-frame.y, r.width, r.height].map(n => +n.toFixed(3));
    }), box);
  }
  async function phase(name) {
    const url = new URL(page.url());
    url.searchParams.set('phase', name);
    await page.goto(url.href);
    await element.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await save(name);
  }
  if (scene === 'board') {
    const tiles = await bounds('.pb-tile');
    await element.locator('.pb-tile').evaluateAll(nodes => nodes.forEach(n => n.style.visibility = 'hidden'));
    await save('ground');
    await element.locator('.kit-threads').evaluate(n => n.style.visibility = 'hidden');
    await save('bare');
    await phase('built');
    return {tiles};
  }
  if (scene === 'page') {
    await phase('draft');
    await phase('changed');
    return {header:(await bounds('.kit-head'))[0]};
  }
  if (scene === 'send') {
    const field = (await bounds('textarea'))[0];
    await element.locator('textarea').fill('');
    await element.locator('textarea').blur();
    await save('empty');
    return {field};
  }
  if (scene === 'sketch') {
    const canvas = '[aria-label="Drawing canvas"]';
    const drawing = (await bounds(canvas))[0];
    const ink = await element.locator(canvas).evaluate(svg => {
      const marks = [...svg.children].map(node => node.outerHTML);
      svg.style.visibility = 'hidden';
      return {viewBox:svg.getAttribute('viewBox'), marks};
    });
    await save('paper');
    return {drawing, ...ink};
  }
  if (scene === 'stats') {
    const stacks = (await bounds('.stat-history .stat-raster'))[0];
    const lanes = await bounds('.stat-lane .stat-raster');
    const tick = (await bounds('.stat-lane .stat-tick'))[0];
    await element.locator('.stat-history .stat-raster g, .stat-lane .stat-raster g').evaluateAll(groups => {
      for (const g of groups) if (!['well','floor'].includes(g.dataset.pigment)) g.style.visibility = 'hidden';
    });
    const figures = await element.locator('.stat-history .stat-legend-value > :last-child').evaluateAll((spans,frame) => spans.map(span => {
      const r = span.getBoundingClientRect(), style = getComputedStyle(span);
      const number = span.closest('[data-read]').dataset.read.match(/([\d,]+) tokens/)[1];
      const facts = {box:[r.x-frame.x,r.y-frame.y,r.width,r.height],total:Number(number.replaceAll(',','')),
        font:[style.fontWeight,style.fontSize,style.fontFamily].join(' '),color:style.color};
      span.style.visibility = 'hidden';
      return facts;
    }),box);
    await save('empty');
    return {stacks, lanes, now:tick[0], figures};
  }
};
