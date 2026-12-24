// Rules 10 and 11, with Prism's values (plan, “Package 30”, point 7). Check every authored keyframe and
// transition, then exercise the components with the OS and in-app motion controls. Transform and opacity are
// the defaults. The chart drawings and control state transitions below have narrower rules of their own.
const assert = require('node:assert/strict');
const engine = require('./check-browser.cjs');
const { styles, files, source, finish } = require('./craft-source.cjs');
const { specimen, signs } = require('./craft-motion.cjs');
const movable = new Set(['transform', 'opacity']);
// Nothing loops without a cause, and the one cause is work going on (the
// mark's rays lit in turn or the nine dots, the shimmering word, the clock).
// An endless animation stands only on a rule whose every selector ends on one of the two motions of work, each on
// the element that carries the work state (ui/src/craft/craft.css): a part of a work sign (`[data-work=sign]`, a wedge
// of an agent's mark or a dot of the nine), and the crest of a shimmering word (`[data-work=shimmer]` or its own
// ::before). A rule that reaches anything else (a descendant of one of them, another pseudo-element, a look-alike
// attribute or value, a rule that also reaches another element) still fails, and says which two there are.
const TAIL = '(?:\\[[^\\]]*\\]|:[\\w-]+(?:\\([^)]*\\))?)*';
const WORK = [
  new RegExp('\\[data-work=["\']?sign["\']?\\]' + TAIL + '$'),
  new RegExp('\\[data-work=["\']?shimmer["\']?\\]' + TAIL + '(?:::before)?$'),
];
const endless = (d) => d.parent.selectors?.every((s) => WORK.some((w) => w.test(s.trim())));
const LOOPS = ' (the two motions of work: a part of a work sign, [data-work=sign]; the crest of a shimmering word, [data-work=shimmer] or its own ::before)';
// These controls interpolate between two real states. Keep the allowances on the
// exact control or chart drawing so a new layout transition still needs review.
const transitions = {
  'workspace/session-controls.css': {
    '.effort-point::before': ['background-color'],
    '.effort-point > i': ['box-shadow'],
  },
  'workspace/statistics.css': {
    '.st-tab .st-prow': ['background-color', 'box-shadow', 'color'],
    '.st-tab .st-prow .st-go': ['background-color', 'box-shadow', 'color'],
    '.st-seg button': ['background-color', 'box-shadow', 'color'],
  },
  'workspace/window.css': { '.session-fold': ['grid-template-rows'] },
};
// Revealing a raster through a clip preserves the size of each cell. The
// SVG line draws along its length, and the live raster advances its mask.
const chartFrames = {
  'st-grow': ['clip-path'], 'st-up': ['clip-path'], 'st-draw': ['stroke-dashoffset'],
  'st-tw': ['mask-position', '-webkit-mask-position'],
};
const liveChart = {
  '.st-lane::after': 'st-np', '.st-blk.cur::after': 'st-sweep', '.st-ld i': 'st-ld',
  '.st-mt .edge': 'st-blink', '.st-pbar.livetip::after': 'st-tw',
  '.st-stacks.live .st-col.today .st-stk::after': 'st-tw',
};
function chartLoop(d, file) {
  return file === 'workspace/statistics.css' && d.prop === 'animation' &&
    d.parent.parent.name === 'media' && d.parent.parent.params === '(prefers-reduced-motion:no-preference)' &&
    d.parent.selectors.every(s => liveChart[s] === d.value.split(/\s+/)[0]);
}
// Only the neighbouring board items slide into a drop gap during a drag.
const gapItems = ':root:not([data-effects=still],[data-effects=off]) [data-ordering] :is(.pb-tile:not([data-lifted]),.pb-slot,.pb-bucket,.pb-topic,.pb-mini,.pb-fold-key)';
function dropGap(d, file, property) {
  return file === 'pages/board/board.css' && ['left', 'top'].includes(property) &&
    d.parent.selector === gapItems && d.parent.parent.name === 'media' &&
    /^\(prefers-reduced-motion:\s*no-preference\)$/.test(d.parent.parent.params);
}
function split(value) {
  return value.split(/,(?![^()]*\))/);
}
function inspectCSS(css, file) {
  const problems = [];
  css.walkAtRules(/keyframes$/, (at) =>
    at.walkDecls((d) => {
      if (!movable.has(d.prop) && !(file === 'workspace/statistics.css' && chartFrames[at.params]?.includes(d.prop))) problems.push(file + ' ' + at.params + ' moves ' + d.prop);
    }),
  );
  css.walkDecls((d) => {
    if (d.prop === 'transition' || d.prop === 'transition-property') {
      for (const property of split(d.value).map((v) => v.trim().split(/\s/)[0])) {
        const scoped = d.parent.selectors?.every(s => transitions[file]?.[s]?.includes(property));
        const settingsFold = file === 'workspace/settings.css' && d.parent.selector === '.settings-fold' &&
          d.prop === 'transition' && d.value === 'grid-template-rows var(--t-settle-short) var(--ease)';
        if (!movable.has(property) && property !== 'none' && !scoped && !settingsFold && !dropGap(d, file, property)) problems.push(file + ' transition ' + property);
      }
    }
    if (/^animation/.test(d.prop) && /\binfinite\b/.test(d.value) && !endless(d) && !chartLoop(d, file)) problems.push(file + ' endless ' + d.value + LOOPS);
  });
  return problems;
}
async function main() {
  const issues = [];
  let keyframes = 0;
  for (const [file, css] of styles()) {
    issues.push(...inspectCSS(css, file));
    css.walkAtRules(/keyframes$/, () => keyframes++);
  }
  const base = source('parts.css');
  assert.match(
    base,
    /@media\(prefers-reduced-motion:reduce\)\{\*,::before,::after\{animation:none!important;transition:none!important/,
  );
  for (const file of files.filter((f) => /\.tsx?$/.test(f))) {
    const src = source(file);
    for (const m of src.matchAll(/\.animate\(\s*(\[[\s\S]*?\]|\{[^}]*\})\s*,/g)) {
      if (!src.includes('reduced') && !src.includes('prefers-reduced-motion') && !src.includes('motionAllowed'))
        issues.push(file + ' lacks a still path');
      for (const k of m[1].matchAll(/(?:\{|,)\s*(\w+)\s*:/g)) {
        // A board leaf reveals its reading through a local clip. Its text and box stay at full size.
        if (file === 'pages/board/leaf.tsx' && k[1] === 'clipPath') continue;
        if (!movable.has(k[1]) && !['offset', 'easing'].includes(k[1])) issues.push(file + ' moves ' + k[1]);
      }
    }
    if (/iterations\s*:\s*Infinity/.test(src)) issues.push(file + ' endless Web Animation');
  }
  const postcss = require('../ui/node_modules/postcss');
  assert.equal(
    inspectCSS(postcss.parse('@keyframes x{to{width:2px}}.wrong{transition:all 1s;animation:x 2s infinite}'), 'test')
      .length,
    3,
  );
  // Only the clipped sidebar and Settings disclosures can transition their grid tracks.
  const rows = inspectCSS(postcss.parse('.fold-row{transition:grid-template-rows 1s}@keyframes y{to{grid-template-rows:1fr}}'), 'test');
  assert.equal(rows.length, 2, rows.join('\n'));
  // The two motions of work and nothing wider: a sign's part, a word's crest and its own ::before, as the craft
  // stylesheet writes them; an endless animation anywhere else fails and names the two: a plain class, a descendant of
  // a sign's part, a sign part's pseudo-element, the retired light's element, its ::before and its ::after, a look-alike
  // value, a look-alike attribute, a rule that also reaches another element, the last round's breathing place and
  // working sign, a crest's ::after.
  assert.deepEqual(inspectCSS(postcss.parse(':root:not([data-effects=still],[data-effects=off]) svg:not([data-away]) > [data-work=sign]{animation:t 1s infinite}svg:not([data-away]) > circle[data-work=sign]{animation:d 1s infinite}.craft-shimmer:not([data-away]) > [data-work=shimmer]{animation:g 1s linear infinite}.craft-shimmer:not([data-away]) > [data-work=shimmer]::before{animation:g 1s infinite}'), 'test'), []);
  const loops = inspectCSS(postcss.parse('.wrong{animation:b 1s infinite}[data-work=sign] .x{animation:b 1s infinite}[data-work=sign]::before{animation:b 1s infinite}[data-work=light]{animation:b 1s infinite}[data-work=signs]{animation:b 1s infinite}[data-working]{animation:b 1s infinite}.a[data-work=sign],.wrong{animation:b 1s infinite}.board-card[data-live]::before{animation:b 1s infinite}[data-sign=working]{animation:b 1s infinite}[data-work=shimmer]::after{animation:b 1s infinite}[data-work=light]::after{animation:b 1s infinite}[data-work=light]::before{animation:b 1s infinite}'), 'test');
  assert.equal(loops.length, 12, loops.join('\n'));
  assert.ok(loops.every((p) => p.includes('[data-work=sign]') && p.includes('[data-work=shimmer]')), loops.join('\n'));
  const board = css => inspectCSS(postcss.parse(css), 'pages/board/board.css');
  assert.equal(board(gapItems + '{transition:top 1s}').length, 1);
  assert.equal(board('@media (prefers-reduced-motion:no-preference){.pb-tile{transition:left 1s}}').length, 1);
  const scoped = (css, file) => inspectCSS(postcss.parse(css), 'workspace/' + file + '.css');
  assert.equal(scoped('.session-fold{transition:grid-template-rows 1s}', 'window').length, 0);
  assert.equal(scoped('.session-fold,.other{transition:grid-template-rows 1s}', 'window').length, 1);
  const fold = '{transition:grid-template-rows var(--t-settle-short) var(--ease)}';
  assert.equal(scoped('.settings-fold' + fold, 'settings').length, 0);
  assert.equal(scoped('.settings-fold,.other' + fold, 'settings').length, 1);
  assert.equal(scoped('.settings-fold{transition:grid-template-rows 1s}', 'settings').length, 1);
  assert.equal(scoped('@keyframes session-agent{to{filter:brightness(1)}}', 'session-controls').length, 1);
  assert.equal(scoped('.terminal-find,.other{transition:width 1s}', 'window').length, 1);
  assert.equal(scoped('@keyframes st-grow{from{width:0}}', 'statistics').length, 1);
  assert.equal(scoped('.st-lane::after{animation:st-np 1s infinite}', 'statistics').length, 1);
  assert.equal(scoped('@media (prefers-reduced-motion:no-preference){.st-lane::after{animation:other 1s infinite}}', 'statistics').length, 1);
  finish('Motion properties', issues, keyframes + ' keyframes');
  if (process.argv.includes('--static')) return;
  const example = await specimen(),
    browser = await engine.launch();
  try {
    const page = await browser.newPage();
    await page.goto(example.url);
    await page.waitForFunction(() => window.craft);
    const show = (name) => page.evaluate((n) => window.craft(n), name);
    const names = () => page.evaluate(() => document.getAnimations().map((a) => a.animationName));
    // Measure the loading delay in page time, even while other browser lanes are busy.
    await page.clock.install({ time: new Date('2025-01-01T00:00:00Z') });
    await page.clock.pauseAt(new Date('2025-01-01T01:00:00Z'));
    await show('loading');
    await page.clock.runFor(950);
    assert.equal(await page.getByRole('status').count(), 0);
    await show('');
    await page.clock.runFor(200);
    assert.equal(await page.getByRole('status').count(), 0);
    await show('transfer');
    await page.clock.runFor(1050);
    assert(await page.getByRole('status').isVisible());
    await page.clock.runFor(9100);
    assert(await page.getByRole('progressbar').isVisible());
    assert.equal(await page.getByRole('status').count(), 0);
    await page.getByRole('button', { name: 'Stop' }).dispatchEvent('click');
    assert.equal(await page.locator('main').getAttribute('data-stopped'), 'true');
    for (const still of ['full', 'os', 'app']) {
      await page.emulateMedia({ reducedMotion: still === 'os' ? 'reduce' : 'no-preference' });
      await page.evaluate((s) => (document.documentElement.dataset.effects = s === 'app' ? 'still' : 'full'), still);
      for (const name of [...signs, 'failed']) {
        await show(name);
        await page.clock.runFor(name.startsWith('loading') ? 1120 : 32);
        const animations = await names();
        const animated = signs.includes(name);
        if (still === 'full' && animated)
          assert(animations.includes(name === 'working' ? 'craft-turn' : name), name + ' ' + animations);
        else assert.deepEqual(animations, [], name + ' ' + still);
        if (name.startsWith('loading')) assert(await page.getByRole('status').isVisible());
      }
    }
    console.log(
      'Loading delay, cancellation, one-shot signs and both still modes passed.',
    );
  } finally {
    await browser.close();
    await example.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
