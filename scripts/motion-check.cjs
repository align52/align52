// Rules 10 and 11, with Prism's values (plan, “Package 30”, point 7). Check every authored keyframe and
// transition, then exercise the components with the OS and in-app motion controls. Styles move transform and
// opacity only. A drawing's play may also let a line draw itself (stroke-dasharray), and nothing else.
const assert = require('node:assert/strict');
const engine = require('./check-browser.cjs');
const { styles, files, source, finish } = require('./craft-source.cjs');
const { specimen, tools, signs } = require('./craft-motion.cjs');
const movable = new Set(['transform', 'opacity']);
// The one named exception for folding: a fold's own height. A
// transition of grid-template-rows on a rule whose every selector ends on the element that marks a fold (the class
// `fold-row`, ui/src/workspace/fold.tsx). Any other use of that property, and any keyframe of it, still fails.
const FOLD = { property: 'grid-template-rows', marks: /\.fold-row(?![\w-])(?:\[[^\]]*\]|:[\w-]+(?:\([^)]*\))?)*$/ };
const foldHeight = (d) => d.parent.selectors?.every((s) => FOLD.marks.test(s.trim()));
// Nothing loops without a cause, and the one cause is work going on (the
// mark's rays lit in turn or the nine dots, the shimmering word, the clock, and one soft light crossing the surface).
// An endless animation stands only on a rule whose every selector ends on one of the three motions of work, each on
// the element that carries the work state (ui/src/craft/craft.css): a part of a work sign (`[data-work=sign]`, a wedge
// of an agent's mark or a dot of the nine), the crest of a shimmering word (`[data-work=shimmer]` or its own ::before),
// and the light that crosses a working surface (the ::before of `[data-work=light]`). A rule that reaches anything else
// (a descendant of one of them, another pseudo-element, a look-alike attribute or value, a rule that also reaches
// another element) still fails, and says which three there are.
const TAIL = '(?:\\[[^\\]]*\\]|:[\\w-]+(?:\\([^)]*\\))?)*';
const WORK = [
  new RegExp('\\[data-work=["\']?sign["\']?\\]' + TAIL + '$'),
  new RegExp('\\[data-work=["\']?shimmer["\']?\\]' + TAIL + '(?:::before)?$'),
  new RegExp('\\[data-work=["\']?light["\']?\\]' + TAIL + '::before$'),
];
const endless = (d) => d.parent.selectors?.every((s) => WORK.some((w) => w.test(s.trim())));
const LOOPS = ' (the three motions of work: a part of a work sign, [data-work=sign]; the crest of a shimmering word, [data-work=shimmer] or its own ::before; the light across a working surface, the ::before of [data-work=light])';
const unless = (property) => (property === FOLD.property ? ' (the one exception is a fold\'s own height: a transition of ' + FOLD.property + ' on .fold-row)' : '');
function split(value) {
  return value.split(/,(?![^()]*\))/);
}
// Finite transitions approved on 3 December. Keep the scope on each actual surface and inside its motion guards.
const reviewTransitions = new Map([
  [':is(.board-thing > .board-card, .dock-entry, .entry-open, .diagram-node, .project-record :is(.record-line,.craft-surface))', ['box-shadow']],
  [':is(.canvas-board .canvas-board-frame,.canvas-entry)', ['box-shadow']],
  ['.tool-tray button', ['color','background-color','box-shadow']],
  ['.board-worktable:not([data-scope]) > .project-board', ['--tile-progress']],
  [':is(.card-near > :not(.craft-head), .card-near .craft-facts, .glance-foot)', ['visibility']],
  ['.compact-statement', ['visibility']],
  ['[data-detail=far] .compact-statement', ['visibility']],
  ...['near','far'].map(level => ['[data-detail='+level+'] :is(.board-card:has(> .compact-statement) > :not(.craft-light,.compact-statement))', ['visibility']]),
  ['.board-wires [data-caption]', ['visibility']],
]);
function reviewTransition(d, property) {
  const guards = [':root:not([data-effects=off],[data-effects=still])', ':root:not([data-effects=still],[data-effects=off])'];
  const rule = d.parent, nested = rule.parent.type === 'rule';
  const media = nested ? rule.parent.parent : rule.parent;
  if (media.name !== 'media' || media.params !== '(prefers-reduced-motion: no-preference)') return false;
  return rule.selectors.every(selector => {
    const full = nested ? selector.replace(/^&/, rule.parent.selector) : selector;
    const plain = full.replace(/['"]/g, '').replace(/\],\s+\[/g, '],[');
    const guard = guards.find(prefix => plain.startsWith(prefix + ' '));
    return guard && reviewTransitions.get(plain.slice(guard.length).trim())?.includes(property);
  });
}
function inspectCSS(css, file) {
  const problems = [];
  css.walkAtRules(/keyframes$/, (at) =>
    at.walkDecls((d) => {
      if (!movable.has(d.prop)) problems.push(file + ' ' + at.params + ' moves ' + d.prop + unless(d.prop));
    }),
  );
  css.walkDecls((d) => {
    if (d.prop === 'transition' || d.prop === 'transition-property') {
      for (const property of split(d.value).map((v) => v.trim().split(/\s/)[0])) {
        if (!movable.has(property) && property !== 'none' && !(property === FOLD.property && foldHeight(d)) && !reviewTransition(d, property)) problems.push(file + ' transition ' + property + unless(property));
      }
    }
    if (/^animation/.test(d.prop) && /\binfinite\b/.test(d.value) && !endless(d)) problems.push(file + ' endless ' + d.value + LOOPS);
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
  // The fold's exception and nothing wider: its own row's transition passes; the same property anywhere else, in a
  // keyframe, or on what a fold holds fails, and says which exception there is.
  assert.deepEqual(inspectCSS(postcss.parse(':root:not([data-effects=still],[data-effects=off]) .fold-row{transition:grid-template-rows 1s}.fold-row[data-open]{transition:grid-template-rows 1s}'), 'test'), []);
  const wider = inspectCSS(postcss.parse('.wrong{transition:grid-template-rows 1s}.fold-row .x{transition:grid-template-rows 1s}.fold-row,.wrong{transition:grid-template-rows 1s}.fold{transition:grid-template-rows 1s}.fold-rows{transition:grid-template-rows 1s}@keyframes y{to{grid-template-rows:1fr}}'), 'test');
  assert.equal(wider.length, 6, wider.join('\n'));
  assert.ok(wider.every((p) => p.includes('the one exception is a fold')), wider.join('\n'));
  // The three motions of work and nothing wider: a sign's part, a word's crest and its own ::before, a working light's
  // ::before loop, as the craft stylesheet writes them; an endless animation anywhere else fails and names the three:
  // a plain class, a descendant of a sign's part, a sign part's pseudo-element, the light's own element, a look-alike
  // value, a look-alike attribute, a rule that also reaches another element, the last round's breathing place and
  // working sign, a crest's ::after, a light's ::after.
  assert.deepEqual(inspectCSS(postcss.parse(':root:not([data-effects=still],[data-effects=off]) svg:not([data-away]) > [data-work=sign]{animation:t 1s infinite}svg:not([data-away]) > circle[data-work=sign]{animation:d 1s infinite}.craft-shimmer:not([data-away]) > [data-work=shimmer]{animation:g 1s linear infinite}.craft-shimmer:not([data-away]) > [data-work=shimmer]::before{animation:g 1s infinite}:root .craft-light[data-work=light]:not([data-away])::before{animation:c 1s infinite}'), 'test'), []);
  const loops = inspectCSS(postcss.parse('.wrong{animation:b 1s infinite}[data-work=sign] .x{animation:b 1s infinite}[data-work=sign]::before{animation:b 1s infinite}[data-work=light]{animation:b 1s infinite}[data-work=signs]{animation:b 1s infinite}[data-working]{animation:b 1s infinite}.a[data-work=sign],.wrong{animation:b 1s infinite}.board-card[data-live]::before{animation:b 1s infinite}[data-sign=working]{animation:b 1s infinite}[data-work=shimmer]::after{animation:b 1s infinite}[data-work=light]::after{animation:b 1s infinite}'), 'test');
  assert.equal(loops.length, 11, loops.join('\n'));
  assert.ok(loops.every((p) => p.includes('[data-work=sign]') && p.includes('[data-work=shimmer]') && p.includes('[data-work=light]')), loops.join('\n'));
  finish('Motion properties', issues, keyframes + ' keyframes');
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
    await show('same-arrival');
    await page.clock.runFor(32);
    assert((await names()).includes('arrived'));
    await show('');
    await show('same-arrival');
    await page.clock.runFor(32);
    assert.deepEqual(await names(), [], 'reopening the same revision keeps only its mark');
    for (const still of ['full', 'os', 'app']) {
      await page.emulateMedia({ reducedMotion: still === 'os' ? 'reduce' : 'no-preference' });
      await page.evaluate((s) => (document.documentElement.dataset.effects = s === 'app' ? 'still' : 'full'), still);
      for (const name of [...signs, ...tools, 'needs-you', 'failed', 'board']) {
        await show(name);
        await page.clock.runFor(name.startsWith('loading') ? 1120 : 32);
        const animations = await names();
        const animated = signs.includes(name) || tools.includes(name);
        if (still === 'full' && animated)
          assert(animations.includes(tools.includes(name) ? 'tool-stroke' : name === 'working' ? 'craft-turn' : name), name + ' ' + animations);
        else assert.deepEqual(animations, [], name + ' ' + still);
        if (still === 'full' && tools.includes(name)) {
          // The play itself: more than the one style animation, and only the properties a play may move.
          const moved = await page.evaluate(() => [
            document.getAnimations().length,
            ...new Set(document.getAnimations().flatMap((a) => a.effect.getKeyframes().flatMap((f) => Object.keys(f)))),
          ]);
          assert(moved[0] > 1, name + ' plays what its tool makes');
          const may = ['transform', 'opacity', 'strokeDasharray', 'strokeDashoffset', 'offset', 'computedOffset', 'easing', 'composite'];
          assert.deepEqual(moved.slice(1).filter((k) => !may.includes(k)), [], name + ' moves only what a play may move');
        }
        if (name.startsWith('loading')) assert(await page.getByRole('status').isVisible());
        if (name === 'arrived') {
          await page.clock.runFor(1700);
          assert(await page.getByRole('img', { name: 'Changed' }).isVisible());
        }
        if (name === 'done') assert(await page.getByRole('button', { name: 'Kept' }).isVisible());
      }
    }
    console.log(
      'Loading delay, cancellation, one-shot signs, eleven tools, five independent steps and both still modes passed.',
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
