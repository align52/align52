// A real pointer rests on each of the eleven
// tools in the native window, and every card's place on screen, the board's own frame and its camera must stay the
// same to the pixel; the hint beside the key must show, so the hover truly arrived.
const assert = require('node:assert/strict');
const { sleep } = require('./app-driver.cjs');

const places = `(()=>{const b=document.querySelector('.project-board').getBoundingClientRect(),p=document.querySelector('.board-plane');
  return {board:[b.x,b.y,b.width,b.height].map(Math.round),camera:p.style.transform,
    cards:[...document.querySelectorAll('[data-board-key]')].map(e=>{const r=e.getBoundingClientRect();return [e.dataset.boardKey,Math.round(r.x*100)/100,Math.round(r.y*100)/100,Math.round(r.width*100)/100]})}})()`;
async function railHover(app, hand, label = 'workspace', { expectHint = true } = {}) {
  const ask = (expr) => app.ask(label, expr, undefined, 6000);
  // An ordered-front debug window can still lack the keyboard and mouse focus.
  // Make this fixture the active window before measuring hover, as after a user's click.
  app.send('show');
  app.send('front');
  await sleep(200);
  if (!await ask('document.hasFocus()')) {
    await hand.move('.tool-tray [data-tool=select]');
    await hand.down();
    await hand.up();
  }
  await hand.move('.project-board');
  await sleep(300);
  const before = await ask(places);
  assert.ok(before.cards.length >= 3, 'cards on the board');
  const tools = await ask("[...document.querySelectorAll('.tool-tray [data-tool]')].map(b=>b.dataset.tool)");
  assert.equal(tools.length, 11, 'eleven tools in the rail');
  const moved = [];
  let hinted = 0, missed = '';
  for (const tool of tools) {
    const selector = `.tool-tray [data-tool=${tool}]`;
    const matches = `(()=>{const button=document.querySelector('${selector}');
      return button.matches(':hover') && document.querySelector('.tool-hint strong')?.textContent === button.getAttribute('aria-label')})()`;
    await hand.move(selector);
    await sleep(520);
    // A newly opened fixture can take focus between two native pointer events.
    // Repeat the gesture in our window if the OS sent it elsewhere.
    if (expectHint && !await ask(matches) && !await ask('document.hasFocus()')) {
      app.send('show');
      app.send('front');
      await sleep(200);
      await hand.move('.project-board');
      await hand.move(selector);
      await sleep(520);
    }
    const now = await ask(places);
    const hint = await ask(matches);
    if (hint) hinted++;
    else if (!missed) missed = await ask(`(()=>{const b=document.querySelector('.tool-tray [data-tool=${tool}]');return JSON.stringify({hover:b.matches(':hover'),hovered:document.querySelectorAll(':hover').length,front:document.hasFocus(),vis:document.visibilityState})})()`);
    if (JSON.stringify(now) !== JSON.stringify(before)) moved.push({ tool, board: now.board, camera: now.camera, first: now.cards[0] });
  }
  await hand.away();
  await sleep(400);
  const after = await ask(places);
  assert.deepEqual(moved, [], 'hovering a tool moved the board: ' + JSON.stringify({ before: { board: before.board, camera: before.camera, first: before.cards[0] }, moved }));
  assert.deepEqual(after, before, 'the board came back to another place after the pointer left the rail');
  if (expectHint) assert.equal(hinted, tools.length, 'each real hover shows the tool hint ' + missed);
  return { tools: tools.length, hinted, cards: before.cards.length };
}
module.exports = { railHover, places };
