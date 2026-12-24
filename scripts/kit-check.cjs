#!/usr/bin/env node
// The kit's gallery (ui/kit.html), checked in a browser: every piece is there in its states, its text is set in the
// roles of ui/src/tokens.css, its rows are one line high, its targets are at least 24 px, the dither fill is exactly
// what ui/src/kit/dither.ts defines, and what moves is asserted by its definition and its end state with the page's
// clock driven, never sampled against the wall clock. Chromium, or WebKit with --webkit.
//   node scripts/kit-check.cjs [--webkit]
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const engine = require('./check-browser.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { serve } = require('./motion-pages.cjs');
const { buildKit, openKit, PIECES } = require('./kit-shots.cjs');

const PAGE_TIME = new Date('2026-01-01T00:00:00Z');

/** In the page: every element of the kit that shows text of its own, with what its font computes to. */
function texts() {
  const roles = {};
  for (const name of ['reading', 'thought', 'question', 'title', 'label', 'text', 'small', 'section', 'cap', 'num', 'key', 'code']) {
    const probe = document.body.appendChild(document.createElement('span'));
    probe.style.font = `var(--f-${name})`;
    const s = getComputedStyle(probe);
    roles[name] = [s.fontFamily, s.fontSize, s.fontWeight].join('|');
    probe.remove();
  }
  const known = new Set(Object.values(roles)), wrong = [];
  for (const el of document.querySelectorAll('[class^="kit-"], [class^="kit-"] *, .amark text')) {
    if (el.closest('.g-sample, .kit-thumb')) continue;
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own && !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) continue;
    if (!el.getClientRects().length) continue;
    const s = getComputedStyle(el), is = [s.fontFamily, s.fontSize, s.fontWeight].join('|');
    if (!known.has(is) || s.fontStretch !== '100%') wrong.push(`${el.className || el.tagName} “${(el.textContent || el.placeholder).trim().slice(0, 30)}” ${is}`);
  }
  return wrong;
}

async function main() {
  const { CELL, GONE, cellsImage } = await import(pathToFileURL(path.resolve(__dirname, '../ui/src/kit/dither.ts')).href);
  const server = await serve(await buildKit(temporaryFolder()));
  const browser = await engine.launch();
  const name = browser.browserType().name();
  try {
    // ── Still: every piece in every state, with motion reduced. ──
    let page = await openKit(browser, server.url, { viewport: { width: 1440, height: 1200 }, reduced: true, dpr: 1 });
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--kit-cell').trim()), CELL + 'px');
    for (const piece of [...PIECES, 'boards']) assert.equal(await page.locator(`[data-shot="${piece}"]`).count(), 1, 'the gallery lacks ' + piece);
    for (const [label, selector, text] of [
      ['Text', 'section pre', '46.9'],
      ['Table', 'table td', '48.2'],
      ['Picture', 'svg title', 'Lap times'],
      ['Error', 'section pre', 'IndexError: lap index out of range'],
    ]) {
      const frame = page.frameLocator('[data-shot="code-output"] iframe[title="' + label + '"]');
      await frame.locator(selector).filter({ hasText: text }).waitFor({ state: 'attached' });
      assert.equal(await frame.locator('body').evaluate(body => body.inert), true);
    }
    assert.deepEqual(await page.evaluate(texts), [], 'text outside the roles of tokens.css');
    assert.equal(await page.evaluate(() => document.querySelector('.g-sheet').textContent.includes('·')), false, 'a “·” between two things');

    // A tile: the one proportion, one line per row of words, the whole tile the target.
    const tiles = await page.evaluate(() => [...document.querySelectorAll('[data-shot=tile] .kit-tile')].map((t) => {
      const thumb = t.querySelector('.kit-thumb').getBoundingClientRect(), title = t.querySelector('.kit-tile-title');
      return { note:!!t.querySelector('.kit-note-paper'), ratio: thumb.width / thumb.height, width: t.offsetWidth, title: title.offsetHeight, line: parseFloat(getComputedStyle(title).lineHeight),
        state: t.dataset.state, fill: t.querySelector('.kit-tile-face').dataset.fill, whole: t.dataset.fill, step: t.dataset.step, role: t.getAttribute('role'), tab: t.tabIndex,
        sign: t.querySelector('.kit-state').getAttribute('aria-label') };
    }));
    assert.equal(tiles.length, 12);
    for (const t of tiles) {
      if (!t.note) assert.equal(t.ratio, 1.6, 'a thumbnail is 16 : 10');
      assert.equal(t.width, 264);
      if (!t.note) assert.equal(t.title, t.line, 'a tile\'s title is one line');
      assert.deepEqual([t.role, t.tab], ['button', 0]);
      assert.equal(t.sign, { truth: 'Truth', draft: 'Draft', bin: 'Idea bin' }[t.state]);
      assert.equal(t.fill, 'solid');
      assert.equal(t.whole, t.step ? 'leaving' : 'solid');
    }
    assert.deepEqual(tiles.map((t) => t.state), ['truth', 'draft', 'bin', 'draft', 'draft', 'truth', 'draft', 'truth', 'truth', 'truth', 'bin', 'draft']);
    assert.equal(tiles[10].step, String(GONE), 'a tile first shown leaving stands at the still end');

    const faces = await page.evaluate(() => ['truth','draft','idea bin','your note'].map(label => {
      const tile = document.querySelector('[data-shot=tile] [data-case="'+label+'"] .kit-tile');
      const face = tile.querySelector('.kit-tile-face'), css = getComputedStyle(face);
      return {shadow:getComputedStyle(tile).boxShadow, corner:css.borderRadius, tone:getComputedStyle(tile.querySelector('.kit-thumb')).opacity,
        inset:parseFloat(css.marginLeft)+parseFloat(getComputedStyle(tile).borderLeftWidth), mark:!!tile.querySelector('.kit-mark'), maker:tile.querySelector('.kit-tile-by').textContent};
    }));
    assert.equal(faces[0].inset,6);
    assert.equal(faces[0].corner,'6px');
    assert.notEqual(faces[0].shadow,'none');
    assert.equal(faces[0].shadow,faces[1].shadow);
    assert.deepEqual(faces.map(f=>Number(f.tone)),[1,.5,.56,1]);
    assert.deepEqual(faces.map(face => face.mark),[true,true,true,false]);
    assert.equal(faces[3].maker,'You');

    // Selection is the board's still glow: the token's own shadow, no outline, nothing running.
    const picked = await page.evaluate(() => {
      const t = document.querySelector('[data-shot=tile] .kit-tile[data-selected]'), s = getComputedStyle(t);
      const probe = document.body.appendChild(document.createElement('div'));
      probe.style.boxShadow = 'var(--selection-glow)';
      const token = getComputedStyle(probe).boxShadow;
      probe.remove();
      return { shadow: s.boxShadow, token, outline: s.outlineStyle, moving: t.getAnimations({ subtree: true }).length, pressed: t.getAttribute('aria-pressed') };
    });
    assert.equal(picked.shadow, picked.token);
    assert.deepEqual([picked.outline, picked.moving, picked.pressed], ['none', 0, 'true']);

    // The dither fill is the definition, at the surface's own size.
    const fills = await page.evaluate(() => [...document.querySelectorAll('[data-fill]')].map((el) => ({
      fill: el.dataset.fill, step: Number(el.dataset.step ?? 0), w: el.offsetWidth, h: el.offsetHeight,
      mask: el.style.getPropertyValue('mask-image') || el.style.getPropertyValue('-webkit-mask-image'), cells: el.querySelector(':scope > .kit-cells')?.style.getPropertyValue('mask-image') ?? '',
    })));
    let rastered = 0;
    for (const f of fills) {
      if (f.fill === 'solid') { assert.equal(f.mask, '', 'truth is not cut'); continue; }
      rastered++;
      const cols = Math.ceil(f.w / CELL), rows = Math.ceil(f.h / CELL);
      assert.equal(f.mask, cellsImage(f.fill, f.step, cols, rows), `${f.fill} ${f.step} at ${f.w} by ${f.h}`);
      assert.equal(f.cells, cellsImage(f.fill, f.step, cols, rows, true));
    }
    assert.ok(rastered >= GONE + 1, rastered + ' rastered surfaces');

    const raster = page.locator('[data-shot=rows] .kit-raster');
    await raster.evaluate(el => { el.style.width = '128px'; });
    assert.equal(await raster.evaluate(el => el.offsetHeight),16);
    const pixels = await raster.screenshot({scale:'css'});
    await raster.evaluate(el => { el.style.removeProperty('width'); });
    const density = await page.evaluate(async png => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(image,0,0);
      const red = ctx.getImageData(0,0,canvas.width,canvas.height).data;
      const background = red[4*(128*2+6)];
      const counts = Array(8).fill(0);
      for (let y=2; y<canvas.height; y+=4)
        for (let x=2; x<canvas.width; x+=4)
          if (red[4*(y*canvas.width+x)] > background) counts[Math.floor(x/16)]++;
      return counts;
    },pixels.toString('base64'));
    assert.deepEqual(density,[8,7,6,5,4,3,2,1],'four rows of fading weave');

    // Compare the painted field with its fine-grain texture hidden, keeping the hint or value in place.
    const widths = {};
    for (const state of ['empty', 'typed', 'full']) {
      const field = page.locator(`[data-case="dither ground, ${state}"] .kit-dither-field`);
      const grain = field.locator('.kit-field-remaining');
      const width = await grain.evaluate(el => el.getBoundingClientRect().width);
      widths[state] = width;
      assert.ok(width >= 16, state + ' field keeps its far-end texture run');
      const before = await field.screenshot({caret:'hide'});
      await grain.evaluate(el => { el.style.visibility = 'hidden'; });
      assert.ok(!before.equals(await field.screenshot({caret:'hide'})), state + ' field paints its texture');
      await grain.evaluate(el => { el.style.removeProperty('visibility'); });
    }
    assert.ok(widths.empty > widths.full && widths.typed > widths.full, 'full field clears down to the far-end run');
    assert.ok(widths.full >= 16 && widths.full <= 24, 'full field keeps a short dense run at its far end');
    const growing = page.locator('[data-case="one line, empty"] .kit-field-box');
    const emptyW = await growing.locator('.kit-field-remaining').evaluate(el => el.getBoundingClientRect().width);
    await growing.locator('input').fill('lap-counter-sketch');
    const typedW = await growing.locator('.kit-field-remaining').evaluate(el => el.getBoundingClientRect().width);
    assert.ok(emptyW > typedW && typedW > widths.full, 'texture gives way live as text grows');
    await growing.locator('input').fill('');

    for (const [rank, token] of [['primary','var(--commit-shadow),var(--commit-glow)'],['ordinary','var(--key-shadow)'],['quiet',null]]) {
      const keys = page.locator('[data-shot=key] .kit-key[data-rank="'+rank+'"]');
      const states = await keys.evaluateAll((buttons,token)=>{
        const probe=document.body.appendChild(document.createElement('span'));
        probe.style.boxShadow=token || 'none';
        const expected=getComputedStyle(probe).boxShadow;
        probe.remove();
        return buttons.map(b=>{ const style=getComputedStyle(b);return {shadow:style.boxShadow,expected,
          image:style.backgroundImage,transform:style.transform,width:b.offsetWidth,focus:style.outlineStyle}; });
      },token);
      assert.equal(states.length,5);
      assert.equal(states[0].shadow,states[0].expected,rank+' rest depth');
      assert.equal(states[0].image.includes('gradient'),rank!=='quiet');
      assert.equal(states[1].transform,'none',rank+' stays still under the pointer');
      assert.equal(states[3].focus,'solid');
      assert.equal(states[4].shadow,'none');
    }

    // Rows: one line high, the whole row the target; every target at least 24 px.
    const rows = await page.evaluate(() => [...document.querySelectorAll('[data-shot=rows] .kit-row > *')].map((r) => ({ h: r.offsetHeight, label: r.querySelector('.kit-row-label').scrollHeight, line: parseFloat(getComputedStyle(r.querySelector('.kit-row-label')).lineHeight) })));
    assert.equal(rows.length, 10);
    for (const r of rows) assert.deepEqual([r.h, r.label], [36, r.line]);
    const small = await page.evaluate(() => [...document.querySelectorAll('button[class^="kit-"], .kit-rail button, .kit-row > button, .kit-tile')]
      .map((b) => ({ what: b.className || b.getAttribute('aria-label'), w: b.offsetWidth, h: b.offsetHeight })).filter((b) => b.w < 24 || b.h < 24));
    assert.deepEqual(small, [], 'targets under 24 px');
    for (const list of await page.locator('[data-shot=rows] .kit-rows').all()) {
      assert.deepEqual(await list.evaluate(el=>[getComputedStyle(el.firstElementChild).borderTopWidth,getComputedStyle(el.lastElementChild).borderBottomWidth,getComputedStyle(el).borderBottomWidth]),['0px','0px','0px']);
      if (await list.locator('li').count()>1) assert.equal(await list.locator('li').nth(1).evaluate(el=>getComputedStyle(el).borderTopWidth),'1px');
    }
    for (const head of await page.locator('[data-shot=header] .kit-head').all()) {
      assert.ok(await head.evaluate(el=>el.querySelector('.kit-head-facts').getBoundingClientRect().top >= el.querySelector('.kit-head-names').getBoundingClientRect().bottom-1));
    }
    // The rail: three tools, one chosen, the hint beside the key and only with the pointer or the keyboard.
    const rail = page.locator('[data-shot=rail] [data-case=rest] .kit-rail');
    assert.deepEqual(await rail.locator('button').evaluateAll((b) => b.map((x) => [x.getAttribute('aria-label'), x.getAttribute('aria-pressed'), getComputedStyle(x.querySelector('.kit-rail-hint')).visibility])),
      [['Select', 'true', 'hidden'], ['Draw', 'false', 'hidden'], ['Write', 'false', 'hidden']]);
    await rail.locator('button').nth(1).focus();
    const hint = await rail.locator('button').nth(1).evaluate((b) => { const h = b.querySelector('.kit-rail-hint').getBoundingClientRect(), k = b.getBoundingClientRect(); return { shown: getComputedStyle(b.querySelector('.kit-rail-hint')).visibility, beside: h.left >= k.right, words: b.querySelector('.kit-rail-hint').textContent }; });
    assert.deepEqual(hint, { shown: 'visible', beside: true, words: 'DrawD' });
    await rail.locator('button').nth(1).click();
    assert.equal(await rail.locator('button[aria-pressed=true]').getAttribute('aria-label'), 'Draw');
    // The idea bin's count: quiet in a header line by default, floating only where asked.
    assert.deepEqual(await page.locator('[data-shot=rail] [data-case=count] .kit-bin').evaluate((b) => [b.getAttribute('aria-label'), b.dataset.form, getComputedStyle(b).boxShadow !== 'none', b.offsetHeight]), ['Idea bin, 22 items', 'line', false, 28]);
    assert.deepEqual(await page.locator('[data-shot=rail] [data-case=floating] .kit-bin').evaluate((b) => [b.dataset.form, getComputedStyle(b).boxShadow !== 'none']), ['floating', true]);
    // A tile under the pointer differs from rest in its fill and hairline, and in nothing that has a size or a place.
    const pointed = await page.evaluate(() => { const of = (label) => { const t = document.querySelector(`[data-shot=tile] [data-case="${label}"] .kit-tile`), f = t.querySelector('.kit-tile-face'), r = t.getBoundingClientRect(); return { fill: getComputedStyle(f).backgroundColor, edge: getComputedStyle(f, '::after').borderColor, w: r.width, h: r.height, transform: getComputedStyle(t).transform }; }; return [of('truth'), of('under the pointer')]; });
    assert.deepEqual([pointed[1].w, pointed[1].h, pointed[1].transform], [pointed[0].w, pointed[0].h, pointed[0].transform]);
    // A page starts at the top of its frame.
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-shot=frame] .kit-frame-page')].map((p) => Math.round(p.firstElementChild.getBoundingClientRect().top - p.getBoundingClientRect().top))), [0, 0]);

    // Threads stand still and a draft's link is a single dashed fibre.
    const threads = await page.evaluate(() => ({
      moving: [...document.querySelectorAll('.kit-threads')].reduce((n, t) => n + t.getAnimations({ subtree: true }).length, 0),
      kinds: [...document.querySelectorAll('[data-shot=thread] .kit-thread')].map((t) => t.dataset.kind),
      fibres: [...document.querySelectorAll('[data-shot=thread] .kit-thread[data-kind=builds-on]')].map(t => t.querySelectorAll('path').length),
      dashed: [...document.querySelectorAll('[data-shot=thread] .kit-thread[data-kind=draft]')].every(g =>
        g.children.length === 1 && g.firstElementChild.tagName === 'path' && getComputedStyle(g.firstElementChild).strokeDasharray !== 'none'),
      // The cell a strand gathers into touches the edge of the plate it lands on: the right edge side by side, the lower edge above.
      knots: [...document.querySelectorAll('[data-shot=thread] .kit-thread[data-kind=builds-on]')].map((t) => { const k = t.querySelector('rect').getBoundingClientRect(), p = t.closest('.g-box').querySelectorAll('.g-plate')[1].getBoundingClientRect(); return [Math.round(k.left - p.right), Math.round(k.top - p.bottom)]; }) }));
    assert.deepEqual(threads, { moving: 0, kinds: ['builds-on', 'builds-on', 'builds-on', 'draft', 'draft', 'draft', 'builds-on', 'draft'], fibres: [5,5,5,5], dashed: true, knots: [[0, -38], [0, -38], [-62, 0], [0, -38]] });

    // The composed board: five tiles, four truth and one draft, their threads, the rail and the count.
    const board = await page.evaluate(() => { const b = document.querySelector('[data-shot=boards] .g-window'); return {
      states: [...b.querySelectorAll('.kit-tile')].map((t) => t.dataset.state).sort().join(), threads: [...b.querySelectorAll('.kit-thread')].map((t) => t.dataset.kind).join(),
      rail: b.querySelectorAll('.kit-rail button').length, bin: b.querySelector('.g-board-line > .kit-bin[data-form=line]').textContent, floating: b.querySelectorAll('.g-board .kit-bin').length }; });
    assert.deepEqual(board, { states: 'draft,truth,truth,truth,truth', threads: 'builds-on,builds-on,builds-on,draft', rail: 3, bin: 'Idea bin22', floating: 0 });

    // With motion reduced the dissolve is at its end at once.
    assert.equal(await page.evaluate(() => document.getAnimations().length), 0, 'something moves with motion reduced');
    await page.locator('[data-play=tile] button').click();
    assert.deepEqual(await page.locator('[data-case="leaving, played once"] .kit-tile').evaluate((t) => [t.dataset.fill, t.dataset.step, t.dataset.state]), ['leaving', String(GONE), 'bin']);
    await page.context().close();

    // ── Moving: the definitions, and the end states with the clock driven. ──
    page = await openKit(browser, server.url, { viewport: { width: 1440, height: 1200 }, dpr: 1 });
    const T = await page.evaluate(() => Object.fromEntries(['--t-settle-short', '--t-rise', '--t-linger', '--t-row'].map((n) => { const v = getComputedStyle(document.documentElement).getPropertyValue(n).trim(); return [n, parseFloat(v) * (v.endsWith('ms') ? 1 : 1000)]; })));
    // The dissolve: all five masks within one receipt, then the still end.
    await page.clock.install({ time: PAGE_TIME });
    await page.clock.pauseAt(new Date(PAGE_TIME.getTime() + 3600000));
    const leaving = page.locator('[data-case="leaving, played once"] .kit-tile');
    const stepOf = () => leaving.evaluate((t) => [t.dataset.fill, Number(t.dataset.step ?? 0)]);
    assert.deepEqual(await stepOf(), ['solid', 0]);
    await page.locator('[data-play=tile] button').click();
    assert.deepEqual(await stepOf(), ['leaving', 1], 'the dissolve starts at its first step');
    for (let step = 2; step <= GONE; step++) {
      await page.clock.runFor(T['--t-settle-short'] / (GONE - 1));
      assert.deepEqual(await stepOf(), ['leaving', step]);
    }
    await page.clock.runFor(T['--t-settle-short'] * 20);
    assert.deepEqual(await stepOf(), ['leaving', GONE], 'the dissolve rests at its last step');
    const end = await leaving.evaluate((t) => ({ w: t.offsetWidth, h: t.offsetHeight, mask: t.style.getPropertyValue('mask-image') || t.style.getPropertyValue('-webkit-mask-image') }));
    assert.equal(end.mask, cellsImage('leaving', GONE, Math.ceil(end.w / CELL), Math.ceil(end.h / CELL)));
    assert.equal(await page.locator('[data-play=tile] button').textContent(), 'Bring set-storage back', 'the key names its outcome');
    await page.locator('[data-play=tile] button').click();
    assert.deepEqual(await stepOf(), ['solid', 0], 'brought back, the tile is whole at once');

    // The name: pressed, it is on the clipboard and says so for --t-linger; its width never changes.
    await page.evaluate(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t) => (window.__copied.push(t), Promise.resolve()) } }); });
    const nameKey = page.locator('[data-shot=name] [data-case=rest] button.kit-name');
    const width = await nameKey.evaluate((b) => b.offsetWidth);
    await nameKey.click();
    await page.evaluate(() => Promise.resolve().then(() => Promise.resolve()));
    assert.deepEqual(await page.evaluate(() => window.__copied), ['start-button/paper']);
    assert.deepEqual(await nameKey.evaluate((b) => [b.getAttribute('aria-label'), b.offsetWidth]), ['Copied start-button/paper', width]);
    await page.clock.runFor(T['--t-linger'] - 1);
    assert.equal(await nameKey.evaluate((b) => b.hasAttribute('data-copied')), true);
    await page.clock.runFor(2);
    assert.deepEqual(await nameKey.evaluate((b) => [b.hasAttribute('data-copied'), b.getAttribute('aria-label')]), [false, 'Copy the name start-button/paper']);

    await page.context().close();
    console.log('Kit gallery passed in ' + name + ' (' + (PIECES.length + 1) + ' pieces, ' + rastered + ' rastered surfaces).');
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
