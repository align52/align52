// Deterministic, state-and-token-based measurement helpers for page checks.
// Principle:
//  - No hardcoded timing numbers in checks; read durations/delays/easings from the product's CSS tokens.
//  - Wait for explicit START -> END states by event (MutationObserver / Animation.finished / transitionrun), never fixed windows.
//  - Assert behaviour (state sequence, declared timings, end values, driven-time intermediate values where behaviour requires it).
//  - Record measured vs declared duration and ratio to stdout and ALIGN52_TIMINGS_LOG (JSONL); never fail on the ratio.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function parseTimeMs(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return NaN;
  const n = parseFloat(value);
  if (Number.isNaN(n)) return NaN;
  return value.endsWith('ms') ? n : value.endsWith('s') ? n * 1000 : n;
}

/** Read a CSS custom property from :root. */
async function token(page, name) {
  return page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
}

/** Read a CSS duration custom property from :root in milliseconds. */
async function duration(page, name) {
  const raw = await token(page, name);
  const ms = parseTimeMs(raw);
  assert.ok(Number.isFinite(ms), `CSS token ${name} is not a duration: ${JSON.stringify(raw)}`);
  return ms;
}

/** Read several CSS duration custom properties in one round-trip. */
async function durations(page, names) {
  const raw = await page.evaluate((list) => {
    const s = getComputedStyle(document.documentElement);
    const out = {};
    for (const n of list) out[n] = s.getPropertyValue(n).trim();
    return out;
  }, names);
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const ms = parseTimeMs(v);
    assert.ok(Number.isFinite(ms), `CSS token ${k} is not a duration: ${JSON.stringify(v)}`);
    out[k] = ms;
  }
  return out;
}

function runnerLabel() {
  return process.env.RUNNER_NAME || process.env.ImageOS || (process.env.GITHUB_ACTIONS ? 'github-actions' : `local-${process.platform}-${process.arch}`);
}

function timingsPath() {
  if (process.env.ALIGN52_TIMINGS_LOG) return process.env.ALIGN52_TIMINGS_LOG;
  if (process.env.RUNNER_TEMP) return path.join(process.env.RUNNER_TEMP, 'pages', 'timings.jsonl');
  return null;
}

/** Record one observed movement: prints a single line and appends JSONL to ALIGN52_TIMINGS_LOG if configured. Never fails on ratio. */
function recordTiming({ check, engine, movement, states = [], measuredMs, declaredMs, formula = '' }) {
  const measured = Number.isFinite(measuredMs) ? Math.round(measuredMs * 10) / 10 : null;
  const declared = Number.isFinite(declaredMs) ? Math.round(declaredMs * 10) / 10 : null;
  const ratio = measured != null && declared != null && declared > 0 ? Math.round((measured / declared) * 100) / 100 : null;
  const entry = {
    check,
    engine,
    movement,
    states: states.map((s) => ({ state: s.state, t: Math.round(s.t * 10) / 10 })),
    measuredMs: measured,
    declaredMs: declared,
    ratio,
    formula,
    runner: runnerLabel(),
  };
  const stateStr = entry.states.map((s) => `${s.state}@${s.t}`).join('->');
  const ratioStr = ratio != null ? ` ratio=${ratio.toFixed(2)}x` : '';
  const formStr = formula ? ` [${formula}]` : '';
  console.log(`timing [${check}/${engine}] ${movement}: measured=${measured ?? '?'}ms declared=${declared ?? '?'}ms${ratioStr}${formStr}${stateStr ? ' states=' + stateStr : ''}`);
  const file = timingsPath();
  if (file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(entry) + '\n');
  }
  return entry;
}

/** Print a summary of the slowest ratios recorded in a JSONL timings file. */
function summarizeTimings(file, topN = 10) {
  if (!file || !fs.existsSync(file)) {
    console.log('timings summary: none recorded');
    return;
  }
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
  const withRatio = rows.filter((r) => typeof r.ratio === 'number' && Number.isFinite(r.ratio));
  withRatio.sort((a, b) => b.ratio - a.ratio);
  console.log(`timings summary: ${rows.length} movements recorded (${withRatio.length} with declared duration); slowest ratios:`);
  for (const r of withRatio.slice(0, topN)) {
    console.log(`  ${r.ratio.toFixed(2)}x  ${r.measuredMs}ms / ${r.declaredMs}ms  [${r.check}/${r.engine}] ${r.movement}${r.formula ? ' (' + r.formula + ')' : ''}`);
  }
}

/** Yield `n` animation frames so layout/paint/Preact effects commit without any wall-clock sleep. */
async function nextFrames(page, n = 2) {
  await page.evaluate((count) => new Promise((done) => {
    const step = (left) => (left <= 0 ? done() : requestAnimationFrame(() => step(left - 1)));
    step(count);
  }), n);
}

/** Finish all running finite CSS animations and transitions on a Page or Locator and yield 2 RAFs for callbacks. */
async function finishMotion(target) {
  const run = (el) => {
    const root = el || document;
    if (el instanceof Element) void getComputedStyle(el).opacity;
    const anims = (root === document ? document.getAnimations() : root.getAnimations({ subtree: true }))
      .filter((a) => a.playState === 'running' && a.effect && a.effect.getTiming().iterations !== Infinity);
    for (const a of anims) {
      try { a.finish(); } catch {}
    }
    return Promise.allSettled(anims.map((a) => a.finished))
      .then(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  if (typeof target.count !== 'function') {
    await target.evaluate(run);
  } else {
    const count = await target.count();
    if (count > 0) await target.first().evaluate(run);
  }
}

/** Wait for all finite animations inside `locator` to finish naturally via their `finished` promises, asserting none are infinite. */
async function expectStill(locator, what, { check, engine, movement, declaredMs, formula } = {}) {
  const result = await locator.evaluate(async (el) => {
    const t0 = performance.now();
    const anims = el.getAnimations({ subtree: true }).filter((a) => a.playState === 'running');
    const infinite = anims.filter((a) => a.effect?.getTiming().iterations === Infinity)
      .map((a) => a.animationName ?? a.transitionProperty ?? a.constructor.name);
    if (infinite.length) return { ok: false, infinite, running: [], measuredMs: 0, count: anims.length };
    if (anims.length) await Promise.allSettled(anims.map((a) => a.finished));
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const stillRunning = el.getAnimations({ subtree: true })
      .filter((a) => a.playState === 'running')
      .map((a) => a.animationName ?? a.transitionProperty ?? a.constructor.name);
    return {
      ok: stillRunning.length === 0,
      infinite: [],
      running: stillRunning,
      movingAttr: el.getAttribute('data-moving'),
      measuredMs: performance.now() - t0,
      count: anims.length,
    };
  });
  assert.deepEqual(result.infinite, [], `${what}: infinite animation running (${JSON.stringify(result.infinite)})`);
  assert.deepEqual(result.running, [], `${what}: still moves after all animations finished (${JSON.stringify(result.running)})`);
  if (check && movement) {
    recordTiming({
      check,
      engine,
      movement,
      states: [{ state: 'running', t: 0 }, { state: 'still', t: result.measuredMs }],
      measuredMs: result.measuredMs,
      declaredMs,
      formula,
    });
  }
  return result;
}

/**
 * Sample an infinite / cyclic CSS animation across multiple elements at exact driven-time fractions
 * to verify phase lock and motion without wall-clock sleeps.
 */
async function driveAnimationPhase(page, selectors, animName, fractions = [0, 0.25, 0.5]) {
  return page.evaluate(async ([list, name, fracs]) => {
    const anims = list.map((s) => {
      const root = document.querySelector(s);
      return root ? root.getAnimations({ subtree: true }).find((a) => a.animationName === name) : null;
    });
    if (anims.some((a) => !a)) return { ok: false, missing: anims.map((a, i) => (a ? null : list[i])).filter(Boolean) };
    const startTimes = anims.map((a) => a.startTime);
    const durations = anims.map((a) => Number(a.effect.getComputedTiming().duration));
    const dur = durations[0];
    const saved = anims.map((a) => ({ playState: a.playState, currentTime: a.currentTime, startTime: a.startTime }));
    const readings = [];
    for (const a of anims) a.pause();
    for (const f of fracs) {
      for (const a of anims) a.currentTime = dur * f;
      readings.push(anims.map((a) => a.effect.getComputedTiming().progress.toFixed(3)));
    }
    anims.forEach((a, i) => {
      if (saved[i].playState === 'running') {
        a.play();
        if (saved[i].startTime !== null) a.startTime = saved[i].startTime;
      } else {
        a.currentTime = saved[i].currentTime;
      }
    });
    await Promise.allSettled(anims.map((a) => a.ready));
    anims.forEach((a, i) => {
      if (saved[i].playState === 'running' && saved[i].startTime !== null) a.startTime = saved[i].startTime;
    });
    return { ok: true, dur, durations, startTimes, readings };
  }, [selectors, animName, fractions]);
}

/** Wait for all finite running animations (optionally inside `rootSelector`) to finish naturally, plus 2 RAFs. */
async function waitFinite(page, rootSelector = null) {
  await page.evaluate(async (sel) => {
    const findFinite = () => document.getAnimations().filter((a) => {
      if (a.playState !== 'running') return false;
      const timing = a.effect?.getTiming?.();
      if (!timing || timing.iterations === Infinity) return false;
      if (!sel) return true;
      const t = a.effect?.target;
      return t instanceof Element && !!t.closest(sel);
    });
    for (;;) {
      const anims = findFinite();
      if (anims.length) {
        await Promise.allSettled(anims.map((a) => a.finished));
        await new Promise((done) => requestAnimationFrame(done));
        continue;
      }
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      if (!findFinite().length) break;
    }
  }, rootSelector);
}

// A row can already have its data while a parent still clips every line of
// text. Check the data immediately, then the rendered words at the end of
// the actual disclosure. Never poll for the expected text.
async function assertRevealed(locator, expected) {
  const result = await locator.evaluate(async el => {
    const folds = [];
    for (let p = el.parentElement; p; p = p.parentElement)
      if (p.matches('.settings-fold,.session-fold')) folds.push(p);
    const box = node => {
      const {x,y,width,height} = node.getBoundingClientRect();
      return {x,y,width,height};
    };
    const read = () => ({
      row:box(el), text:el.innerText, content:el.textContent, disabled:el.matches(':disabled'),
      clips:folds.map(f => ({...box(f), name:f.className, inert:f.inert, track:getComputedStyle(f).gridTemplateRows,
        animations:f.getAnimations().map(a => [a.transitionProperty,a.currentTime,a.playState])})),
    });
    const before = read();
    await Promise.allSettled(folds.flatMap(f => f.getAnimations()
      .filter(a => a.transitionProperty === 'grid-template-rows').map(a => a.finished)));
    const target = el.closest('[data-target]')?.dataset.target;
    return {width:innerWidth, target, generation:target && window.__ws?.records.forTarget(target).generation,
      connected:el.isConnected, before, after:read()};
  });
  const info = JSON.stringify(result);
  assert.match(result.before.content, expected, info);
  const {row,clips,text} = result.after;
  assert.ok(result.connected && row.width && row.height && clips.every(c => !c.inert &&
    row.y >= c.y - .5 && row.y + row.height <= c.y + c.height + .5), info);
  assert.match(text, expected, info);
}

/** Wait by MutationObserver until `selector` matches `attr` === `value` (`'*'` = present, `null` = absent or element gone). */
async function waitState(page, selector, attr, value) {
  return page.evaluate(([sel, key, target]) => new Promise((resolve) => {
    const t0 = performance.now();
    const matches = () => {
      const el = document.querySelector(sel);
      if (target === null) return !el || el.getAttribute(key) === null;
      if (!el) return false;
      const cur = el.getAttribute(key);
      return target === '*' ? cur !== null : cur === target;
    };
    if (matches()) return resolve({ measuredMs: 0 });
    const obs = new MutationObserver(() => {
      if (matches()) {
        obs.disconnect();
        resolve({ measuredMs: performance.now() - t0 });
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: [key] });
  }), [selector, attr, value]);
}

/** Wait by MutationObserver until zero elements match `selector`, then yield 2 RAFs. */
async function waitGone(page, selector) {
  return page.evaluate((sel) => new Promise((resolve) => {
    const t0 = performance.now();
    const done = () => requestAnimationFrame(() => requestAnimationFrame(() => resolve({ measuredMs: performance.now() - t0 })));
    if (document.querySelectorAll(sel).length === 0) return done();
    const obs = new MutationObserver(() => {
      if (document.querySelectorAll(sel).length === 0) {
        obs.disconnect();
        done();
      }
    });
    obs.observe(document.body, { childList: true, subtree: true, attributes: true });
  }), selector);
}

/**
 * Observe a sheet (`ui/src/workspace/sheets.tsx`) opening (`closed -> opening -> open`)
 * or closing (`open -> closing -> closed`) by its `data-sheet-state` attribute.
 */
async function observeSheet(page, selector, mode, act, meta = {}) {
  const tokenName = mode === 'opens' || mode === 'closes' ? '--t-settle-short' : '--t-instant';
  const declaredMs = await duration(page, tokenName);
  const setup = page.evaluate(([sel, m]) => new Promise((resolve) => {
    const t0 = performance.now();
    const states = [];
    const note = (s) => {
      if (!states.length || states[states.length - 1].state !== s) states.push({ state: s, t: performance.now() - t0 });
    };
    const initial = document.querySelector(sel);
    note(initial ? (initial.getAttribute('data-sheet-state') || 'open') : 'closed');
    let phaseStart = t0;
    const check = () => {
      const el = document.querySelector(sel);
      const st = el ? (el.getAttribute('data-sheet-state') || 'open') : 'closed';
      if (st !== states[states.length - 1]?.state) {
        if (st === 'opening' || st === 'closing') phaseStart = performance.now();
        note(st);
      }
      if (m === 'opens' && st === 'open') {
        obs.disconnect();
        const endAt = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve({ states, measuredMs: endAt - phaseStart })));
      } else if (m === 'closes' && st === 'closed') {
        obs.disconnect();
        const endAt = performance.now();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve({ states, measuredMs: endAt - phaseStart })));
      }
    };
    const obs = new MutationObserver(check);
    obs.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-sheet-state'] });
  }), [selector, mode]);
  await act();
  const res = await setup;
  if (meta.check) {
    recordTiming({
      check: meta.check,
      engine: meta.engine,
      movement: meta.movement || `sheet ${mode}`,
      states: res.states,
      measuredMs: res.measuredMs,
      declaredMs,
      formula: tokenName,
    });
  }
  return res;
}

if (require.main === module) {
  const idx = process.argv.indexOf('--summary');
  if (idx >= 0) summarizeTimings(process.argv[idx + 1]);
}

module.exports = {
  parseTimeMs,
  token,
  duration,
  durations,
  recordTiming,
  summarizeTimings,
  nextFrames,
  finishMotion,
  expectStill,
  driveAnimationPhase,
  waitFinite,
  assertRevealed,
  waitState,
  waitGone,
  observeSheet,
};
