// NODE_PATH=<folder with playwright>/node_modules node scripts/motion-statistics-check.cjs --chromium | --webkit
// Same two cores as statistics-check --flow-only. The page clock drives scheduling. CSS
// animations use their own timelines, so freeze each on creation and seek it with the page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { workspace } = require('./statistics-flow.cjs');
const dist = path.resolve(__dirname, '../ui/dist');
const now = Date.parse('2026-12-19T13:00Z');
const dec = ['December 2026', '457,800,000'];
const nov = ['November 2026', '727,800,000'];
const changed = ['December 2026', '467,800,000'];
const day = ['Sat 19 Dec 2026', '14,400,000'];
const week = ['14 to 20 Dec 2026', '147,000,000'];
const range = ['12 to 14 Dec 2026', '72,000,000'];
const autumnSpan = ['1 Oct to 20 Nov 2026', '1,243,200,000'];
const localDec = [dec[0], '381,500,000'];
const farOct = ['October 2026', '125,300,000'];

function instrument({ live, trace }) {
  const read = window.__projectFixture;
  window.stats = { held: [], calls: [], hold: false, live, rev: 300, times: new WeakMap(), pairs: [], frames: [] };
  window.__projectFixture = async (name, args, far = false) => {
    const result = await read(name, args, far);
    if (name !== 'usage.read' || !args.from) return result;
    stats.calls.push([args.from, far]);
    if (args.from === '2026-11-01') {
      for (const { tokens } of result.days) {
        tokens.cache_write = tokens.total / 8;
        tokens.cache_read -= tokens.cache_write;
        tokens.reasoning = tokens.output / 2;
      }
    }
    if (stats.omit) result.days = result.days.filter(d => !stats.omit.includes(d.day));
    if (!far && stats.more) {
      result.days[0].tokens.total += stats.more;
      result.days[0].tokens.input += stats.more;
    }
    const sum = result.days.reduce((a, d) => a + d.tokens.total, 0);
    if (sum) result.projects = [{ project: result.days[0].project, sessions: 1, tokens: { total: sum }, sub_agents: { total: 0 } }];
    if (!far && stats.live) {
      stats.start ??= Date.now() - 718000;
      const done = stats.live === 'prompt';
      result.now = [{ session: 'live-one', agent: 'claude', agent_session: 'cc-1', project: result.days[0].project,
        state: done ? 'prompt' : 'working', since: done ? stats.start + 724000 : stats.start,
        tokens: { total: 72000000 }, terminal: null, worker: false, spans: [{ start: stats.start, end: done ? stats.start + 724000 : null }] }];
    }
    if (stats.hold) await new Promise((release) => stats.held.push({ far, from: args.from, release }));
    return result;
  };
  stats.step = () => {
    const root = document.querySelector('.statistics');
    if (!root) return;
    const total = root.querySelector('.tok .st-pix')?.getAttribute('aria-label');
    const heading = root.querySelector('.st-pname')?.textContent;
    const pair = [heading, total].join('/');
    if (total && stats.pairs.at(-1) !== pair) stats.pairs.push(pair);
    if (trace && total) {
      // Check every distinct rendering, including any between two driven samples.
      const all = (q) => [...root.querySelectorAll(q)];
      const sum = (q) => all(q).reduce((n, el) => n + Number(el.textContent.replaceAll(',', '')), 0);
      const columns = all('.st-col').map((e) => [e.dataset.column, e.getAttribute('aria-label')?.match(/[\d,]+$/)?.[0]]);
      const usage = all('.st-ug').map((e) => [e.dataset.row, e.querySelector('.st-urow .st-num').textContent]);
      const frame = {
        heading, total, price: root.querySelector('.val .st-pix')?.getAttribute('aria-label'),
        mode: root.querySelector('[aria-label="Period"] .on')?.textContent,
        machine: root.querySelector('.st-mach .on')?.textContent,
        from: columns[0]?.[0], to: columns.at(-1)?.[0],
        usage: sum('.st-urow .st-num'), agents: sum('.st-lgline b'), projects: sum('.st-prow .st-bw + .st-num'),
      };
      if (JSON.stringify(usage) !== JSON.stringify(columns.filter(([, n]) => n).reverse())) frame.disagreement = { columns, usage };
      if (JSON.stringify(frame) !== JSON.stringify(stats.frames.at(-1))) stats.frames.push(frame);
    }
    for (const a of root.getAnimations({ subtree: true })) {
      if (!a.animationName?.startsWith('st-') || a.playState === 'finished') continue;
      if (!stats.times.has(a)) {
        stats.times.set(a, performance.now());
        a.pause();
      }
      const elapsed = performance.now() - stats.times.get(a);
      if (elapsed >= a.effect.getComputedTiming().endTime) a.finish();
      else a.currentTime = elapsed;
    }
  };
  new MutationObserver(stats.step).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true });
}

function measure() {
  stats.step();
  const root = document.querySelector('.statistics');
  const q = (s) => root.querySelector(s), all = (s) => [...root.querySelectorAll(s)];
  const rect = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return [b.x, b.y, b.width, b.height];
  };
  const box = (s) => rect(q(s));
  const opacity = (s) => {
    const el = q(s);
    if (!el || !el.getClientRects().length) return 0;
    let value = 1;
    for (let e = el; e; e = e.parentElement) value *= Number(getComputedStyle(e).opacity);
    return value;
  };
  const motions = root.getAnimations({ subtree: true }).filter((a) => !['idle', 'finished'].includes(a.playState));
  const tracks = motions.map((a) => a.animationName || a.transitionProperty);
  return {
    pair: [q('.st-pname').textContent, q('.tok .st-pix')?.getAttribute('aria-label') ?? null],
    pairs: stats.pairs, frames: stats.frames, effects: document.documentElement.dataset.effects, tracks,
    endless: motions.filter((a) => a.effect.getTiming().iterations === Infinity).map((a) => a.animationName),
    pending: q('.st-pending')?.textContent ?? '', pendingOpacity: opacity('.st-pending'), ready: opacity('.st-ready'),
    cells: box('.st-pending i'), cellOpacity: opacity('.st-pending i'),
    header: box('.st-hd'), arrow: box('.st-ar'), title: box('.st-pname'), total: box('.st-total'),
    tokens: box('.st-tokens'), limits: box('.st-limits'), tok: box('.st-half.tok'), val: box('.st-half.val'),
    bar: box('.st-mainbar'), breakdown: box('.st-callout'), kinds: all('.st-clabs > span').length,
    path: box('.st-cl path'), offsets: all('.st-cl path').map((e) => parseFloat(getComputedStyle(e).strokeDashoffset)),
    labelOpacity: opacity('.st-clabs em'), pathOpacity: opacity('.st-cl path'), calendar: box('.st-cal'),
    calendarRead: !!q('.st-cd[data-day="2026-12-12"] i'),
    months: all('.st-mgh').map((e) => e.textContent), marked: all('.st-cd i').length,
    caps: all('.st-cd:is(.s,.e)').map((e) => e.dataset.day),
    row: box('[data-row="2026-12-19"]'), friday: box('[data-row="2026-12-18"]'), detail: box('.st-det'),
    table: box('.st-usage'), slot: box('.st-usage-slot'), inspector: box('.st-inspect'),
    inspected: q('.st-inspect')?.dataset.inspecting, inspectedTotal: q('.st-inspected .st-num')?.textContent,
    pressed: all('.st-ug[aria-pressed=true]').map(e => e.dataset.row), scroll: root.scrollTop,
    figuresOpacity: opacity('.st-inspected .st-num'),
    lane: box('.st-lrow'), running: box('.st-running'), state: q('.st-lrow')?.dataset.state,
    duration: q('.st-duration')?.textContent.replaceAll('\u00a0', ' '), block: box('.st-blk'),
    current: all('.st-blk.cur, .st-ld').length, mark: opacity('.st-ld i'),
    finished: opacity('.st-last span + span'), last: opacity('.st-last span:first-child'),
    lastLabel: q('.st-last span:first-child')?.textContent, receipt: q('.st-last span + span')?.textContent,
    edge: box('.st-mt .edge'), edgeOpacity: opacity('.st-mt .edge'),
    glyphs: all('.tok [data-glyph]').map((g) => ({
      char: g.dataset.glyph, box: rect(g),
      cells: [...g.querySelectorAll('.st-px')].map((e) => +getComputedStyle(e).opacity),
      moving: motions.some((a) => g.contains(a.effect.target) && a.animationName === 'st-cell'),
    })),
    held: stats.held.map((r) => [r.from, r.far]), calls: stats.calls,
  };
}

function stable(a, b, ...keys) {
  for (const k of keys) {
    assert.ok(a[k] && b[k] && a[k].every((v, i) => Math.abs(v - b[k][i]) <= .5),
      k + ' moved ' + JSON.stringify([a[k], b[k]]));
  }
}
function reading(s, pair) {
  assert.deepEqual(s.pair, pair);
  const known = [dec, nov, changed, day, week, range].map((p) => p.join('/'));
  for (const p of s.pairs) assert.ok(known.includes(p), 'unpaired frame ' + p);
}
function periodFrame([heading, total], from, to, mode = 'Month', machine = 'All machines') {
  const n = Number(total.replaceAll(',', ''));
  const price = (n / 1e6).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
  return { heading, total, price, mode, machine, from, to, usage: n, agents: n, projects: n };
}
const december = periodFrame(dec, '2026-12-01', '2026-12-31');
const november = periodFrame(nov, '2026-11-01', '2026-11-30');
const decemberSpan = periodFrame(range, '2026-12-12', '2026-12-14', 'Range');
function showing(s, pair, pending = '') {
  assert.deepEqual(s.pair, pair);
  assert.equal(s.pending, pending);
}
function quiet(s) {
  assert.deepEqual(s.tracks.filter((n) => n?.startsWith('st-')), []);
}
function lines(s) {
  assert.ok(s.path && Math.abs(s.path[3] - 44) <= .5, JSON.stringify(s.path));
  assert.deepEqual(s.offsets, [0, 0, 0]);
  assert.equal(s.pathOpacity, 1);
  assert.equal(s.labelOpacity, 1);
  assert.ok(!s.tracks.includes('st-draw'));
}

async function scenario(browser, id, run, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1050 }, deviceScaleFactor: 2,
    colorScheme: 'dark', reducedMotion: 'no-preference', serviceWorkers: 'block' });
  let p;
  try {
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url()), file = path.resolve(dist, '.' + url.pathname);
      if (url.origin !== 'https://fixture.invalid' || !file.startsWith(dist + path.sep) || !fs.existsSync(file)) return route.abort();
      return route.fulfill({ path: file });
    });
    const clock = context.clock;
    await clock.install({ time: now });
    p = await workspace(browser, { url: 'https://fixture.invalid', context, defer: true, delay() {} });
    await clock.pauseAt(new Date(now + 60000));
    if (options.date) await clock.setFixedTime(new Date(options.date));
    await p.evaluate(instrument, { live: !!options.live, trace: !!options.trace });
    const sample = () => p.evaluate(measure);
    const advance = async (ms) => {
      await clock.runFor(ms);
      return sample();
    };
    // Exposed fixture calls cross the Playwright binding. Drain those tasks without advancing
    // the measured instant or relying on a number of milliseconds of wall time.
    const until = async (predicate) => {
      let s;
      for (let i = 0; i < 120; i++) {
        s = await sample();
        if (predicate(s)) return s;
      }
      throw Error('unmet condition ' + predicate + ' ' + JSON.stringify(s));
    };
    const click = (q) => p.evaluate((q) => document.querySelector(q).click(), q);
    const button = (group, name) => p.getByRole('group', { name: group, exact: true })
      .getByRole('button', { name, exact: true }).evaluate((e) => e.click());
    // Native pointer events let a render detach the day between the calendar and document handlers.
    const span = async (from, to) => {
      for (const day of [from, to]) {
        const box = await p.locator('.st-cal [data-day="' + day + '"]').boundingBox();
        assert.ok(box, 'missing day ' + day);
        await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
      return sample();
    };
    const prev = () => click('.st-nav [aria-label="Previous month"]');
    const next = () => click('.st-nav [aria-label="Next month"]');
    const hold = (yes = true) => p.evaluate((yes) => { stats.hold = yes; }, yes);
    const release = async (far, from) => {
      await p.evaluate(({ far, from }) => {
        stats.held = stats.held.filter((r) => {
          if ((far != null && r.far !== far) || (from && r.from !== from)) return true;
          r.release();
          return false;
        });
      }, { far, from });
      return sample();
    };
    const still = async () => {
      await p.evaluate(() => {
        const rev = ++stats.rev;
        __fake.push({ t: 'change', rev, sets: [{ c: 'prefs', put: [{ id: 'motion_ambient', value: 'still', rev }] }] });
      });
      await clock.runFor(16);
      assert.equal(await p.evaluate(() => document.documentElement.dataset.effects), 'still');
    };
    const refresh = (edit) => p.evaluate((edit) => {
      Object.assign(stats, edit);
      const rev = ++stats.rev;
      __fake.push({ t: 'change', rev, sets: [{ c: 'glance', put: [{ ...__fake.records.glance, rev, working: stats.live === true ? 1 : 0, usage: rev }] }] });
    }, edit);
    if (options.still) await still();
    if (options.loading) await hold();
    await p.evaluate(() => __ws.show('statistics'));
    await clock.runFor(32);
    const opening = options.initial ?? dec;
    let initial = await until((s) => options.loading ? s.held.length === 2 : s.pair[1] === opening[1]);
    if (!options.opening && !options.loading) {
      initial = await advance(1800);
      reading(initial, opening);
    }
    await run({ p, sample, advance, until, click, button, span, prev, next, hold, release, still, refresh, initial });
    assert.deepEqual(p.errors, []);
  } catch (e) {
    const measured = await p?.evaluate(measure).catch(() => null);
    throw Error(id + (options.still ? ' Still' : '') + ' ' + e.stack + '\n' + JSON.stringify(measured));
  } finally {
    await context.close();
  }
}

async function check(browser) {
  const test = async (id, run, options = {}) => {
    await scenario(browser, id, run, options);
    if (id.startsWith('idea-')) await scenario(browser, id, run, { ...options, still: true });
    console.log('PASS ' + id);
  };

  await test('m04', async ({ p, initial, prev, hold, release, advance, until }) => {
    await hold();
    await prev();
    const waiting = await advance(200);
    reading(waiting, dec);
    assert.equal(waiting.pending, 'Nov pending');
    stable(initial, waiting, 'total', 'limits', 'bar', 'arrow');
    await until((s) => s.held.length === 2);
    await release(false);
    const partial = await advance(100);
    reading(partial, dec);
    stable(initial, partial, 'total', 'limits', 'bar', 'arrow');
    await release(true);
    await until((s) => s.pair[1] === nov[1]);
    const rest = await advance(1000);
    reading(rest, nov);
    assert.equal(rest.pending, '');
    stable(initial, rest, 'total', 'limits', 'bar', 'arrow');
    quiet(rest);
    for (const [name, before, after] of [['Day', nov, day], ['Week', day, week]]) {
      await p.getByRole('group', { name: 'Period' }).getByRole('button', { name, exact: true }).evaluate((e) => e.click());
      reading(await advance(100), before);
      await advance(60);
      await until((s) => s.held.length === 2);
      reading(await release(true), before);
      await release(false);
      const selected = await until((s) => s.pair[1] === after[1]);
      reading(selected, after);
      stable(initial, selected, 'total', 'limits', 'bar', 'arrow');
    }
  });

  await test('m50', async ({ initial, prev, next, hold, release, advance, until, sample }) => {
    await prev();
    await advance(175);
    reading(await until((s) => s.pair[1] === nov[1]), nov);
    await hold();
    await next();
    reading(await sample(), dec);
    for (const ms of [25, 250]) {
      const s = await advance(ms);
      reading(s, dec);
      stable(initial, s, 'arrow', 'total', 'limits');
    }
    await until((s) => s.held.length === 2);
    await release();
    const rest = await advance(1000);
    reading(rest, dec);
    quiet(rest);
  });

  await test('m51', async ({ initial, prev, next, advance, sample, hold, release, until }) => {
    await prev();
    const pending = await advance(50);
    reading(pending, dec);
    assert.equal(pending.pending, 'Nov pending');
    await advance(22);
    await next();
    assert.equal((await sample()).pending, '');
    const rest = await advance(1000);
    assert.deepEqual(rest.pairs, [dec.join('/')]);
    assert.deepEqual(rest.calls, initial.calls);
    stable(initial, rest, 'arrow', 'total', 'limits');
    quiet(rest);
    // Also reverse after dispatch and deliver the abandoned replies last.
    await hold();
    await prev();
    await advance(175);
    await until((s) => s.held.length === 2);
    await next();
    await advance(175);
    await until((s) => s.held.length === 4);
    await release(null, '2026-12-01');
    reading(await advance(40), dec);
    await release();
    assert.deepEqual((await advance(800)).pairs, [dec.join('/')]);
  });

  await test('first-period-change', async ({ initial, prev, advance, release, until }) => {
    await prev();
    const empty = [dec[0], null];
    showing(await advance(50), empty, 'Nov pending');
    await advance(140);
    await until((s) => s.held.length === 4);
    showing(await release(null, '2026-12-01'), empty, 'Nov pending');
    await release(true);
    const half = await advance(60);
    showing(half, empty, 'Nov pending');
    assert.ok(half.cells);
    stable(initial, half, 'title', 'header', 'arrow');
    await release(false);
    const done = await until((s) => s.pair[1] === nov[1]);
    showing(done, nov);
    assert.deepEqual(done.frames, [november]);
  }, { trace: true, loading: true });

  await test('range-across-months', async ({ p, initial, button, click, span, sample, advance, until }) => {
    const crossed = periodFrame(autumnSpan, '2026-10-01', '2026-11-20', 'Range');
    for (const cached of [false, true]) {
      await button('Period', 'Range');
      await advance(180);
      const open = await until((s) => s.marked === 61);
      assert.deepEqual(open.months, ['October 2026', 'November 2026']);
      let chosen = await span('2026-10-01', '2026-11-20');
      if (!cached) {
        showing(chosen, nov, autumnSpan[0] + ' pending');
        await advance(180);
        chosen = await until((s) => s.pair[1] === autumnSpan[1]);
      }
      showing(chosen, autumnSpan);
      assert.deepEqual(chosen.months, ['October 2026', 'November 2026']);
      assert.deepEqual(chosen.caps, ['2026-10-01', '2026-11-20']);
      stable(initial, chosen, 'total', 'limits', 'arrow');
      if (!cached) {
        await click('.st-main');
        const back = await sample();
        showing(back, nov);
        assert.equal(back.calendar, null);
        await advance(180);
      }
    }
    // A genuine outside click closes the layer without reissuing a previous choice.
    await p.mouse.click(initial.total[0] + 8, initial.total[1] + 12);
    const closed = await advance(200);
    assert.equal(closed.calendar, null);
    showing(closed, autumnSpan);
    assert.deepEqual(closed.frames, [november, crossed, november, crossed]);
  }, { trace: true, date: '2026-11-30T13:00Z', initial: nov });

  // Visit November before the range so December is no longer in the two complete readings.
  const chooseRange = async ({ prev, advance, until, button, span, hold, release }) => {
    await prev();
    await advance(180);
    await until((s) => s.pair[1] === nov[1]);
    await button('Period', 'Range');
    await advance(180);
    await until((s) => s.calendarRead);
    await hold();
    showing(await span('2026-12-12', '2026-12-14'), nov, range[0] + ' pending');
    await advance(180);
    await until((s) => s.held.length === 2);
    await release(true);
    showing(await advance(50), nov, range[0] + ' pending');
    await release(false);
    showing(await until((s) => s.pair[1] === range[1]), range);
  };

  await test('range-step', async (controls) => {
    const { click, sample, advance, until, release } = controls;
    await chooseRange(controls);
    // Both spans have 72 million tokens. A total alone cannot identify this reading.
    const following = ['15 to 17 Dec 2026', '72,000,000'];
    await click('.st-nav [aria-label="Next range"]');
    await advance(180);
    await until((s) => s.held.length === 2);
    await release(false);
    const half = await advance(50);
    showing(half, range, following[0] + ' pending');
    assert.deepEqual(half.caps, ['2026-12-12', '2026-12-14']);
    await release(true);
    const forward = await until((s) => s.pair[0] === following[0]);
    showing(forward, following);
    assert.deepEqual(forward.caps, ['2026-12-15', '2026-12-17']);
    await click('.st-nav [aria-label="Previous range"]');
    const back = await sample();
    showing(back, range);
    assert.deepEqual(back.caps, half.caps);
    stable(half, back, 'calendar', 'total', 'limits', 'arrow');
    assert.deepEqual(back.frames, [december, november, decemberSpan,
      periodFrame(following, '2026-12-15', '2026-12-17', 'Range'), decemberSpan]);
  }, { trace: true });

  for (const interrupt of [false, true]) {
    await test(interrupt ? 'month-during-range' : 'range-to-month', async (controls) => {
      const { initial, advance, until, span, button, release, sample } = controls;
      await chooseRange(controls);
      if (interrupt) {
        showing(await span('2026-12-03', '2026-12-06'), range, '3 to 6 Dec 2026 pending');
        await advance(180);
        await until((s) => s.held.length === 2);
        await release(false);
        showing(await advance(50), range, '3 to 6 Dec 2026 pending');
      }
      await button('Period', 'Month');
      const waiting = await sample();
      assert.equal(waiting.calendar, null);
      showing(waiting, range, 'Dec pending');
      await advance(180);
      await until((s) => s.held.filter(([from]) => from === '2026-12-01').length === 2);
      await release(false, '2026-12-01');
      const partial = await advance(50);
      showing(partial, range, 'Dec pending');
      await release(true, '2026-12-01');
      showing(await until((s) => s.pair[1] === dec[1]), dec);
      if (interrupt) await release(true, '2026-12-03');
      const done = await advance(800);
      showing(done, dec);
      assert.deepEqual(done.held, []);
      assert.deepEqual(done.frames, [december, november, decemberSpan, december]);
      for (const s of [waiting, partial, done]) stable(initial, s, 'total', 'limits', 'arrow');
    }, { trace: true });
  }

  await test('machine-during-month', async ({ button, sample, hold, prev, next, release, advance, until }) => {
    await button('Machines', 'This computer');
    showing(await sample(), localDec);
    await hold();
    await prev();
    await prev();
    await advance(180);
    await until((s) => s.held.length === 2);
    await release(false);
    await button('Machines', 'devbox');
    showing(await advance(50), localDec, 'Oct pending');
    await release(true);
    showing(await until((s) => s.pair[1] === farOct[1]), farOct);
    await next();
    await advance(180);
    await until((s) => s.held.length === 2);
    await release(true);
    await button('Machines', 'All machines');
    showing(await advance(50), farOct, 'Nov pending');
    await release(false);
    const done = await until((s) => s.pair[1] === nov[1]);
    showing(done, nov);
    assert.deepEqual(done.frames, [december,
      periodFrame(localDec, '2026-12-01', '2026-12-31', 'Month', 'This computer'),
      periodFrame(farOct, '2026-10-01', '2026-10-31', 'Month', 'devbox'), november]);
  }, { trace: true });

  await test('m06', async ({ initial, prev, advance, hold, release, until }) => {
    lines(initial);
    quiet(initial);
    await hold();
    await prev();
    const waiting = await advance(200);
    lines(waiting);
    quiet(waiting);
    await until((s) => s.held.length === 2);
    await release();
    await until((s) => s.pair[1] === nov[1]);
    const rest = await advance(800);
    reading(rest, nov);
    quiet(rest);
  }, { still: true });

  await scenario(browser, 'm52 interrupted', async ({ initial, advance, still }) => {
    lines(initial);
    await advance(100);
    await still();
    const stopped = await advance(1);
    lines(stopped);
    quiet(stopped);
  }, { opening: true });
  await test('m52', async ({ initial, advance }) => {
    lines(initial);
    assert.ok(initial.tracks.includes('st-pxin') && initial.tracks.includes('st-up'));
    lines(await advance(168));
    lines(await advance(500));
    const rest = await advance(2400);
    lines(rest);
    quiet(rest);
  }, { opening: true });

  await test('m11', async ({ initial, refresh, advance, until }) => {
    assert.equal(initial.state, 'working');
    await refresh({ live: false });
    const at16 = await advance(16);
    stable(initial, at16, 'lane', 'running', 'limits', 'tokens');
    await advance(16);
    const ended = await until((s) => s.state === 'finished');
    stable(initial, ended, 'lane', 'running', 'limits', 'tokens');
    assert.equal(ended.current, 0);
    assert.equal(ended.duration, initial.duration);
    const rest = await advance(3100);
    stable(initial, rest, 'lane', 'running', 'limits', 'tokens');
    assert.equal(rest.lastLabel, 'Last seen');
    quiet(rest);
  }, { live: true });

  await test('m22', async ({ p, sample, advance }) => {
    await p.evaluate(() => document.querySelector('.st-mt .edge').scrollIntoView({ block: 'center' }));
    const start = await sample();
    assert.deepEqual(start.edge.slice(2), [4, 12]);
    for (const ms of [1600, 600, 900]) {
      const s = await advance(ms);
      stable(start, s, 'edge');
      assert.equal(s.edgeOpacity, 1);
      assert.equal(s.mark, 1);
      assert.deepEqual(s.endless, []);
      quiet(s);
    }
  }, { live: true });

  await test('m41', async ({ initial, p, click, advance, until, hold, release }) => {
    await click('.st-hd [aria-expanded]');
    const open = await advance(150);
    reading(open, dec);
    assert.ok(open.calendar && open.calendar[2] > 600);
    stable(initial, open, 'total', 'limits', 'tok', 'val', 'arrow', 'bar');
    await until((s) => s.calendarRead);
    await hold();
    await p.evaluate(() => {
      document.querySelector('[data-day="2026-12-12"]').focus({ preventScroll: true });
    });
    await p.keyboard.press('Enter');
    await p.evaluate(() => document.querySelector('[data-day="2026-12-14"]').focus({ preventScroll: true }));
    await p.keyboard.press('Enter');
    await advance(180);
    await until((s) => s.held.length === 2);
    reading(await release(false), dec);
    await release(true);
    const picked = await until((s) => s.pair[0] === range[0]);
    reading(picked, range);
    stable(open, picked, 'calendar', 'total', 'limits', 'tok', 'val', 'arrow', 'bar');
    await p.keyboard.press('Escape');
    const rest = await advance(800);
    assert.equal(rest.calendar, null);
    stable(initial, rest, 'total', 'limits', 'tok', 'val', 'bar');
    quiet(rest);
  });

  await test('m42', async ({ initial, prev, advance, until }) => {
    await prev();
    const before = await advance(100);
    reading(before, dec);
    assert.equal(before.kinds, 3);
    await advance(50);
    const after = await until((s) => s.pair[1] === nov[1]);
    reading(after, nov);
    assert.equal(after.kinds, 5);
    for (const s of [before, after, await advance(1000)]) stable(initial, s, 'breakdown', 'bar', 'total', 'limits');
  });

  await test('m43', async ({ p, sample, advance }) => {
    const today = '2026-12-19', friday = '2026-12-18';
    const row = p.locator('[data-row="' + today + '"]');
    await row.evaluate(e => e.scrollIntoView({ block: 'center' }));
    const before = await advance(100);
    const x = before.row[0] + 44, y = before.row[1] + 12;
    const check = async (shown, pressed) => {
      const s = await sample();
      assert.equal(s.detail, null);
      assert.deepEqual(s.pressed, pressed ? [pressed] : []);
      assert.equal(s.inspected, shown);
      assert.equal(s.scroll, before.scroll);
      stable(before, s, 'row', 'friday', 'slot', 'table');
      assert.deepEqual(s.inspector, shown ? before.slot : null);
      if (shown) {
        assert.equal(s.figuresOpacity, 1);
        assert.equal(s.inspectedTotal, await p.locator('[data-row="' + shown + '"] .st-num').textContent());
      }
      quiet(s);
    };
    assert.ok(before.slot[3] > 90 && before.slot[0] >= before.table[0] + before.table[2]);
    await p.mouse.move(x, y);
    await check(today);
    await p.mouse.click(x, y);
    await check(today, today);
    await p.mouse.move(x, before.friday[1] + 12);
    await check(friday, today);
    await advance(500);
    await check(friday, today);
    await p.mouse.move(1, 1);
    await check(today, today);
    await p.keyboard.press('Escape');
    await check();
    await row.blur();
    await row.focus();
    await check(today);
    for (const key of ['Enter', 'Space']) {
      await p.keyboard.press(key);
      await check(today, today);
      await p.keyboard.press(key);
      await check(today);
    }
    await row.blur();
    await check();
  });

  await test('usage-refresh', async ({ p, sample, click, refresh, advance, until }) => {
    const key = '2026-12-01';
    await click('[data-row="' + key + '"]');
    const before = await sample();
    assert.deepEqual(before.pressed, [key]);
    const total = Number(before.inspectedTotal.replaceAll(',', ''));
    // Change both the first row and the held row's total without changing period.
    await refresh({ omit: ['2026-12-19'], more: 10000000 });
    await advance(80);
    const changed = await until(s => !s.row);
    assert.deepEqual(changed.pressed, [key]);
    assert.equal(changed.inspected, key);
    assert.equal(changed.inspectedTotal, (total + 10000000).toLocaleString('en-US'));
    await refresh({ omit: [key], more: 0 });
    await advance(80);
    const gone = await until(s => !!s.row);
    assert.deepEqual(gone.pressed, []);
    assert.equal(gone.inspector, null);
    await refresh({ omit: [] });
    await advance(80);
    const back = await until(s => s.pair[1] === dec[1]);
    assert.deepEqual(back.pressed, []);
    assert.equal(back.inspector, null);
    assert.equal(await p.locator('[data-row="' + key + '"]').count(), 1);
  });

  // The page's timers stand still unless advanced, while the engine scrolls and reports rows passing under the pointer
  // by itself. Each step waits for the engine's own event; what is asserted are counts and end states.
  await test('usage-scroll', async ({ p, prev, advance, until, button, refresh }) => {
    await prev();
    await advance(175);
    await until((s) => s.pair[1] === nov[1]);
    await advance(1800);
    await p.evaluate(() => {
      const root = document.querySelector('.statistics'), tab = root.querySelector('.st-tab');
      const shown = () => root.querySelector('.st-inspect')?.dataset.inspecting ?? null;
      window.roll = { shown: [shown()], writes: 0, passed: [], root, tab };
      // Every change of the row inspected, and every write to the style of the page or its content.
      new MutationObserver((list) => {
        roll.writes += list.filter((m) => m.attributeName === 'style' && (m.target === root || m.target === tab)).length;
        if (roll.shown.at(-1) !== shown()) roll.shown.push(shown());
      }).observe(root, { subtree: true, childList: true, attributes: true });
      document.addEventListener('pointerover', (e) => roll.passed.push(e.target.closest('.st-ug')?.dataset.row ?? null), true);
      // An observer's first report comes with a real frame, after that frame's scroll events; the page's clock is held.
      roll.frame = () => new Promise((done) => {
        const o = new IntersectionObserver(() => { o.disconnect(); done(); });
        o.observe(root);
      });
      roll.to = async (top) => { root.scrollTop = top; await roll.frame(); };
    });
    const state = (point = [0, 0]) => p.evaluate(([x, y]) => ({
      top: roll.root.scrollTop, height: roll.root.scrollHeight, view: roll.root.clientHeight, room: roll.tab.style.minHeight,
      end: roll.tab.lastElementChild.getBoundingClientRect().bottom - roll.root.getBoundingClientRect().top + roll.root.scrollTop,
      shown: [...roll.shown], writes: roll.writes, passed: roll.passed.length,
      under: document.elementFromPoint(x, y)?.closest('.st-ug')?.dataset.row ?? null,
      pressed: [...roll.root.querySelectorAll('.st-ug[aria-pressed=true]')].map((e) => e.dataset.row),
    }), point);
    const wheel = async (by) => {
      const next = p.evaluate(() => new Promise((done) => roll.root.addEventListener('scroll', () => done(roll.root.scrollTop), { once: true })));
      await p.mouse.wheel(0, by);
      return next;
    };
    const reported = (key) => p.evaluate((key) => new Promise((done) => {
      const look = () => { if (roll.passed.at(-1) === key) { document.removeEventListener('pointerover', look); done(); } };
      document.addEventListener('pointerover', look);
      look();
    }), key);

    // The page ends where its content ends, however often it is scrolled there.
    const natural = await state(), last = natural.height - natural.view;
    assert.ok(Math.abs(natural.end - natural.height) < 1 && last > 600, JSON.stringify(natural));
    const ends = await p.evaluate(async () => {
      const seen = [];
      for (let i = 0; i < 8; i++) { await roll.to(1e6); seen.push([roll.root.scrollTop, roll.root.scrollHeight]); }
      return seen;
    });
    assert.deepEqual(ends, Array(8).fill([last, natural.height]), 'the page does not grow at its end');

    // Rows that pass under a resting pointer change nothing until they rest.
    await p.evaluate((top) => roll.to(top), last - 500);
    const box = await p.locator('.st-ug').nth(12).boundingBox();
    const point = [box.x + 60, box.y + 16];
    await p.mouse.move(...point);
    const start = await state(point);
    assert.ok(start.under);
    assert.deepEqual(start.shown, [null, start.under], 'a pointer that moves is answered without advancing time');
    for (let i = 1; i <= 6; i++) assert.equal(await wheel(40), start.top + 40 * i, 'wheel step ' + i);
    let now = await state(point);
    assert.notEqual(now.under, start.under);
    await reported(now.under);
    now = await state(point);
    assert.ok(now.passed > start.passed, 'the engine reported a row under the resting pointer');
    assert.deepEqual([now.shown, now.writes, now.height], [start.shown, 0, natural.height]);
    // A movement during the scroll is answered at once, a further scroll waits again.
    await p.mouse.move(point[0] + 3, point[1]);
    point[0] += 3;
    const moved = await state(point);
    assert.deepEqual(moved.shown, [...start.shown, moved.under]);
    for (let i = 7; i <= 10; i++) assert.equal(await wheel(40), start.top + 40 * i, 'wheel step ' + i);
    now = await state(point);
    assert.notEqual(now.under, moved.under);
    await reported(now.under);
    assert.deepEqual((await state(point)).shown, moved.shown);
    await advance(100);
    const rest = await state(point);
    assert.deepEqual(rest.shown, [...moved.shown, now.under], 'one change, to the row that came to rest under the pointer');
    await advance(1000);
    assert.deepEqual((await state(point)).shown, rest.shown);

    // A held row stays held while the list scrolls away from the pointer, and is what the slot shows then.
    await p.mouse.click(...point);
    const held = await state(point);
    assert.deepEqual([held.pressed, held.shown], [[now.under], rest.shown]);
    await wheel(-80);
    const other = await state(point);
    assert.notEqual(other.under, now.under);
    await reported(other.under);
    await advance(100);
    assert.deepEqual((await state(point)).shown, [...held.shown, other.under]);
    await p.evaluate(() => roll.to(0));
    await reported(null);
    assert.deepEqual((await state(point)).shown, [...held.shown, other.under]);
    await advance(100);
    const away = await state(point);
    assert.deepEqual([away.pressed, away.shown], [[now.under], [...held.shown, other.under, now.under]]);
    await p.keyboard.press('Escape');
    assert.equal((await state(point)).shown.at(-1), null);
    assert.equal((await state(point)).writes, 0, 'scrolling wrote no style');

    // A list that shrinks under the scrolled page leaves room for its position and no more; the room goes once it is
    // out of view, and with the rows that come back.
    await p.mouse.move(1, 1);
    const kept = async (s) => {
      assert.ok(s.end < last + s.view - 100, 'the content is shorter than the page was');
      assert.deepEqual([s.top, s.height], [last, last + s.view]);
    };
    await p.evaluate(() => roll.to(1e6));
    await refresh({ omit: Array.from({ length: 12 }, (_, i) => '2026-11-' + String(i + 5).padStart(2, '0')) });
    await advance(80);
    await until((s) => s.pair[1] !== nov[1]);
    await kept(await state());
    await refresh({ omit: [] });
    await advance(80);
    await until((s) => s.pair[1] === nov[1]);
    now = await state();
    assert.deepEqual([now.top, now.height, now.room], [last, natural.height, '']);
    await button('Group usage by', 'Model');
    const short = await state();
    await kept(short);
    await p.evaluate(() => roll.to(1e6));
    await kept(await state());
    await p.evaluate((top) => roll.to(top), Math.floor(short.end - short.view) - 10);
    now = await state();
    assert.deepEqual([now.room, Math.abs(now.height - short.end) < 1], ['', true]);
    await p.evaluate(() => roll.to(1e6));
    assert.equal((await state()).height, now.height);
  });

  await test('m44', async ({ initial, release, advance, until }) => {
    for (const s of [initial, await advance(967), await advance(201), await advance(699)]) {
      assert.deepEqual(s.pair, [dec[0], null]);
      assert.equal(s.pending, 'Reading the figures');
      assert.equal(s.pendingOpacity, 1);
      stable(initial, s, 'title', 'header', 'arrow');
    }
    await advance(1);
    await release();
    await until((s) => s.pair[1] === dec[1]);
    const rest = await advance(1200);
    reading(rest, dec);
    assert.equal(rest.pending, '');
    stable(initial, rest, 'title', 'header', 'arrow');
    quiet(rest);
  }, { loading: true });

  await test('idea-2', async ({ initial, prev, advance, until, hold, release, still }) => {
    const reduced = initial.effects === 'still';
    await hold();
    reading(initial, dec);
    await prev();
    const mid = await advance(80);
    reading(mid, dec);
    assert.equal(mid.pending, 'Nov pending');
    assert.deepEqual(mid.cells.slice(2), [20, 8]);
    assert.equal(mid.tracks.includes('st-request'), !reduced);
    assert.ok(reduced ? mid.cellOpacity === 1 : mid.cellOpacity > 0 && mid.cellOpacity < 1);
    await advance(70);
    await until((s) => s.held.length === 2);
    reading(await release(true), dec);
    reading(await advance(10), dec);
    await release(false);
    const end = await until((s) => s.pair[1] === nov[1]);
    reading(end, nov);
    assert.equal(end.pending, '');
    assert.equal(end.ready, reduced ? 0 : 1);
    for (const s of [mid, end]) stable(initial, s, 'arrow', 'total', 'bar', 'limits');
    if (reduced) quiet(end);
    else await still();
    const rest = await advance(800);
    reading(rest, nov);
    quiet(rest);
    assert.equal(rest.ready, 0);
  });

  await test('idea-9', async ({ initial, refresh, until, advance, prev, still }) => {
    const reduced = initial.effects === 'still';
    assert.equal(initial.state, 'working');
    assert.equal(initial.duration, '11m 58s');
    await advance(4200);
    await refresh({ live: 'prompt' });
    await advance(32);
    const endOfRun = await until((s) => s.state === 'finished');
    const mid = await advance(220);
    assert.equal(mid.receipt, '✓ Finished');
    assert.equal(mid.finished, reduced ? 0 : 1);
    assert.equal(mid.last, reduced ? 1 : 0);
    if (reduced) quiet(endOfRun);
    const end = await advance(220);
    assert.equal(end.lastLabel, 'Last run');
    assert.equal(end.last, 1);
    assert.equal(end.finished, 0);
    const rest = await advance(31000);
    for (const s of [endOfRun, mid, end, rest]) {
      assert.equal(s.duration, '12m 04s');
      assert.equal(s.current, 0);
      assert.deepEqual(s.endless, []);
      stable(initial, s, 'lane', 'running', 'limits', 'tokens');
      stable(mid, s, 'block');
    }
    quiet(rest);
    if (!reduced) {
      await refresh({ live: true });
      await advance(40);
      await until((s) => s.state === 'working');
      await refresh({ live: 'prompt' });
      await advance(40);
      await until((s) => s.state === 'finished');
      await still();
      const stopped = await advance(1);
      assert.equal(stopped.last, 1);
      assert.equal(stopped.finished, 0);
      quiet(stopped);
    }
    await prev();
    await advance(180);
    const nextPeriod = await until((s) => s.pair[1] === nov[1]);
    assert.equal(nextPeriod.running, null);
  }, { live: true });

  await test('idea-12', async ({ initial, refresh, until, advance, hold, release, still }) => {
    const reduced = initial.effects === 'still';
    reading(initial, dec);
    await hold();
    await refresh({ more: 10000000 });
    await advance(40);
    await until((s) => s.held.length === 2);
    await release(false);
    const partial = await advance(40);
    reading(partial, dec);
    quiet(partial);
    await release(true);
    const start = await until((s) => s.pair[1] === changed[1]);
    const mid = await advance(220);
    const end = await advance(220);
    for (const s of [start, mid, end]) {
      reading(s, changed);
      stable(initial, s, 'total', 'limits', 'bar');
      assert.equal(s.glyphs.map((g) => g.char).join(''), changed[1]);
      for (const [i, g] of s.glyphs.entries()) {
        stable(initial.glyphs[i], g, 'box');
        assert.ok(g.cells.every((v) => v > .4 && v <= 1));
        if (i !== 1 || reduced || s === end) assert.ok(!g.moving && g.cells.every((v) => v === 1));
        else assert.ok(g.moving && g.cells.some((v) => v < 1));
      }
    }
    if (reduced) quiet(mid);
    quiet(end);
    await hold(false);
    await refresh({});
    await advance(40);
    await until((s) => s.calls.length >= 6);
    quiet(await advance(80));
    if (!reduced) {
      await refresh({ more: 0 });
      await advance(40);
      await until((s) => s.pair[1] === dec[1]);
      await still();
      const stopped = await advance(1);
      quiet(stopped);
      assert.ok(stopped.glyphs.every((g) => g.cells.every((v) => v === 1)));
    }
  });
}

async function main() {
  const browser = await engine.launch({ headless: true, timeout: 15000 });
  try { await check(browser); } finally { await browser.close(); }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
