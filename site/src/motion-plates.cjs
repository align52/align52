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
    // The token stacks grow, the lanes run up to now and each agent's figure counts up; the empty plate has none of them.
    const stacks = (await bounds('.st-stacks .st-cols'))[0];
    const lanes = await bounds('.st-lanein');
    await element.locator('.st-stk, .st-blk, .st-ld').evaluateAll(nodes => nodes.forEach(n => n.style.visibility = 'hidden'));
    const figures = await element.locator('.st-tokens .st-lgline > [data-agent] > b').evaluateAll((figures,frame) => figures.map(figure => {
      const digits = figure.querySelector('.st-od-d'), r = digits.getBoundingClientRect(), style = getComputedStyle(digits);
      const facts = {box:[r.x-frame.x,r.y-frame.y,r.width,r.height],total:Number(figure.querySelector('.st-od-t').textContent.replaceAll(',','')),
        font:[style.fontWeight,style.fontSize,style.fontFamily].join(' '),color:style.color};
      figure.style.visibility = 'hidden';
      return facts;
    }),box);
    await save('empty');
    return {stacks, lanes, now:lanes.length ? lanes[0][0]+lanes[0][2] : stacks[0]+stacks[2], figures};
  }
};
