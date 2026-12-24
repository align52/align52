// Exercise the published files at the site root in Chromium and WebKit. --stamp needs neither a build nor a browser.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createServer } = require('node:http');
const { installClock } = require('./site-motion-clock.cjs');
const { installStory } = require('./page-window.cjs');
const story = require('./page-story.cjs');
const { stops, isPhone, UNIT } = story;
const root = path.resolve(process.env.ALIGN52_PAGES || path.join(__dirname, '../build/pages'));
const prefix = '/';
const screens = [[1440,900], [1024,768], [390,844]];
const heroTitle = 'High-visibility agent workspaces. On every machine you work on.';
const release = 'https://github.com/align52/align52/releases/latest/download/';
const mac = ['Mac', release + 'Align52_aarch64.dmg', 'curl -fsSL https://align52.com/install.sh | sh', 'Apple silicon, macOS 13+'];
const win = ['Windows', release + 'Align52_x64-setup.exe', 'irm https://align52.com/install.ps1 | iex', 'Windows x64, PowerShell'];
const linux = ['Linux', 'https://github.com/align52/align52#readme', '', 'Build instructions in the README'];
function mockPlatform(context, platform, fallback='') {
  return context.addInitScript(({platform,fallback}) => {
    Object.defineProperty(navigator,'userAgentData',{value:platform ? {platform} : undefined});
    Object.defineProperty(navigator,'platform',{value:fallback});
  },{platform,fallback});
}
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.txt': 'text/plain', '.woff2': 'font/woff2', '.json': 'application/json' };

// Chromium without a window draws in software, ten times as slowly. On a Mac it takes the machine's graphics where they
// answer (as frame-times.cjs does); what is checked is the same with either.
async function launch(engine, options) {
  if (engine.name() === 'chromium' && process.platform === 'darwin') {
    const browser = await engine.launch({ ...options, args: [...options.args ?? [], '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] }), page = await browser.newPage();
    const answers = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2')); await page.close();
    if (answers) return browser;
    await browser.close();
  }
  return engine.launch(options);
}
async function exercise(check, { launchOptions } = {}) {
  const server = createServer(async (req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname;
    if (!name.startsWith(prefix)) return res.writeHead(404).end();
    const file = path.join(root, name.slice(prefix.length), name.endsWith('/') ? 'index.html' : '');
    try {
      const body = await fs.readFile(file);
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port + prefix;
  try {
    const checkEngines = require('./check-engines.cjs');
    const shots = process.env.ALIGN52_SCREENSHOTS;
    if (shots) await fs.mkdir(shots, { recursive: true });
    for (const engine of checkEngines()) {
      const opts = typeof launchOptions === 'function' ? launchOptions(engine) : (launchOptions || {});
      const browser = await launch(engine, opts);
      try {
        const save = async (page, name, options = {}) => {
          // Kept beside a failed run, not part of what is checked: graphics can refuse a picture of a whole long page.
          if (shots) await page.screenshot({ ...options, path: path.join(shots, engine.name() + '-' + name + '.png') })
            .catch(e => console.log('No picture ' + name + ': ' + e.message.split('\n')[0]));
        };
        await check(browser, url, save);
        console.log('PASS ' + engine.name() + ' ' + check.name);
      } finally { await browser.close(); }
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
}

function attachGuards(page, url) {
  const errors = [];
  page.on('pageerror', error => errors.push('pageerror: ' + error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push('console.error: ' + msg.text()); });
  page.on('response', r => { if (r.status() >= 400) errors.push(r.status() + ' ' + r.url()); });
  page.on('request', r => { if (!r.url().startsWith(url)) errors.push('external request: ' + r.url()); });
  return errors;
}

function assertBoxStable(label, before, after) {
  for (const k of ['x', 'y', 'width', 'height']) {
    assert.ok(Math.abs(after[k] - before[k]) < 1, `${label} ${k} shifted: ${before[k]} -> ${after[k]}`);
  }
}

// Scroll through the published guide. Finish transitions through the animation API
// so neither the majority boundary nor the resting geometry depends on elapsed time.
async function guide(browser, url, save) {
  const ctx = await browser.newContext({deviceScaleFactor:2});
  const page = await ctx.newPage();
  const errors = attachGuards(page, url);
  try {
    for (const [width, height] of [[1920,1080], [1180,760], [720,760], ...screens]) {
      await page.setViewportSize({width,height});
      await page.goto(url + 'docs/');
      const current = page.locator('.contents [aria-current="location"]');
      const mark = page.locator('.section-mark');
      const linkBoxes = () => page.locator('.section-links a').evaluateAll(links =>
        links.map(a => [a.offsetLeft, a.offsetTop, a.offsetWidth, a.offsetHeight]));
      const originalBoxes = await linkBoxes(); assert.equal(originalBoxes.length, await page.locator('.doc article > section').count()); assert.ok(originalBoxes.length > 15);
      await page.locator('#feedback').evaluate(s => s.scrollIntoView());
      await page.waitForFunction(() => document.querySelector('.contents [aria-current]')?.hash === '#feedback');
      await mark.evaluate(el => el.getAnimations().forEach(a => a.finish()));
      assert.equal(await current.count(), 1);
      const entry = await current.boundingBox();
      assertBoxStable(width + ' mark rests behind the current entry', entry, await mark.boundingBox());
      assert.ok(entry.y >= 0 && entry.x >= 0 && entry.x + entry.width <= width + 1);
      assert.deepEqual(await linkBoxes(), originalBoxes);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (width >= 1440) {
        const article = await page.locator('.doc article').boundingBox();
        assert.ok(article.width > (width === 1920 ? 1000 : 900), width + ' wide article');
      }
      const tables = await page.locator('.table-wrap').all(); assert.ok(tables.length >= 5, 'the guide’s tables: ' + tables.length);
      for (const table of tables) {
        const measured = await table.evaluate(frame => {
          const cells = [...frame.querySelectorAll('td,th')];
          frame.scrollLeft = frame.scrollWidth;
          const reachedEnd = Math.abs(frame.scrollWidth-frame.clientWidth-frame.scrollLeft) < 2;
          frame.scrollLeft = 0;
          return cells.length > 3 && cells.every(cell => getComputedStyle(cell).whiteSpace==='nowrap') && reachedEnd;
        });
        assert.ok(measured, width+' px guide table keeps its cells on one line and scrolls inside its frame');
      }
      await save(page, 'docs-' + width);

      // At this height the two adjacent sections can each occupy half of
      // the reading area. Cross the halfway point in both directions.
      await page.setViewportSize({width, height:420});
      // Resizing intentionally snaps the guide mark. Scroll-only travel is tested once the guide has seen the new sizes: an
      // observer made now is told after the guide's own, and then guide.js has nothing left to do.
      await page.evaluate(async () => {
        for (const img of document.images) img.loading = 'eager';
        await Promise.all([...document.images].map(img => img.decode()));
        await document.fonts.ready;
        await new Promise(resolve => { const seen = new ResizeObserver(() => { seen.disconnect(); resolve(); }); for (const el of document.querySelectorAll('.contents,.bar,.doc article > section')) seen.observe(el); });
      });
      await page.waitForFunction(() => !resized && !frame);
      for (const motion of ['no-preference', 'reduce']) {
        await page.emulateMedia({reducedMotion:motion});
        await page.locator('#page-commands').evaluate(s => s.scrollIntoView());
        await page.waitForFunction(() => document.querySelector('.contents [aria-current]')?.hash === '#page-commands');
        for (const delta of [12, -12, 12]) {
          await page.evaluate(delta => {
            const header = document.querySelector('.bar').offsetHeight;
            const rail = document.querySelector('.contents');
            const top = header + (getComputedStyle(rail.firstElementChild).display === 'flex' ? rail.offsetHeight : 0);
            const boundary = document.querySelector('#feedback').getBoundingClientRect().top + scrollY;
            scrollTo(0, boundary - (top + innerHeight) / 2 + delta);
          }, delta);
          const expected = delta > 0 ? '#feedback' : '#start-commands';
          await page.waitForFunction(id => document.querySelector('.contents [aria-current]')?.hash === id, expected);
          const transition = await mark.evaluate(el => {
            const style = getComputedStyle(el);
            el.getAnimations().forEach(a => a.finish());
            return [style.transitionProperty, parseFloat(style.transitionDuration), style.animationName];
          });
          assert.equal(transition[2], 'none');
          if (motion === 'reduce') assert.equal(transition[1], 0);
          else {
            assert.equal(transition[0], 'transform');
            assert.ok(transition[1] > 0);
          }
          assertBoxStable('resting mark', await current.boundingBox(), await mark.boundingBox());
        }
      }
      await page.emulateMedia({reducedMotion:'no-preference'});
    }
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
}

// How many lines the longest of the headings takes in the phone's page, by its width.
const LINES = {320: 2, 390: 2, 520: 2, 860: 1};
const close = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual} differs from ${expected}`);
// Words of earlier versions and of the workshop, and shouting. The app's own words on the page are held to them too.
const forbidden = /typed plan|stages|challenges|packages|document view|Activity view|Session history|review[- ]first|Homebrew|Sparkle|Gemini CLI|Copilot CLI|!/i;

// The recorded sessions: every one, at the size it was made at, whole, and with what makes it worth showing.
async function recordings(page) {
  const { sizes, said, rows, faulty } = await page.evaluate(async () => {
    const { reels, rows } = await (await fetch('canvas/sessions.json')).json(), plain = rows.map(r => r.replace(/<[^>]+>/g, '').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&'));
    const all = Object.entries(reels);
    return { sizes: Object.fromEntries(all.map(([name, reel]) => [name, [...new Set(reel.map(f => f.cols + 'x' + f.rows))].join()])),
      faulty: all.flatMap(([name, reel]) => reel.filter((f, i) => f.lines.length !== f.rows || f.lines.some(n => typeof rows[n] !== 'string') || f.lines.some(n => [...plain[n]].length > f.cols) || (i ? f.at < reel[i - 1].at : f.at !== 0)).map(() => name)),
      said: Object.fromEntries(all.map(([name, reel]) => [name, reel.map(f => f.lines.map(n => plain[n]).join(' ').replace(/\s+/g, ' '))])), rows: Object.fromEntries(all.map(([name, reel]) => [name, reel.map(f => f.lines.map(n => plain[n].trim()))])) };
  });
  assert.deepEqual(sizes, story.recordings, 'every recording, at one size'); assert.deepEqual(faulty, [], 'whole screens, one after the other');
  for (const [name, frames] of Object.entries(said)) assert.ok(frames.length >= (name === 'report' ? 1 : 5), name + ' has its screens');
  const last = name => said[name].at(-1), some = (name, what) => assert.ok(said[name].some(f => what.test(f)), name + ' shows ' + what);
  // The first question, and the agent at work on it in every size its pane takes.
  assert.match(said.plan[0], /Claude Code v[\d.]+ .*Sonnet 5\.5 .*The window with no project open is bare/);
  for (const name of ['plan', 'plan-below', 'plan-beside']) assert.match(last(name), /Orchestrating.*❯.*accept edits on/, name);
  assert.match(last('explore'), /Unassigned letter shortcuts.*macOS.*Windows\/Linux.*Ctrl\+Shift\+Z/);
  // The agent draws its page, shows it, and ends with its question.
  some('board', /⏺ Building the page now:.*Showed empty-window as a draft\..*❯.*accept edits on/); assert.match(last('board'), /My pick is A.*❯.*accept edits on/);
  assert.match(last('laps'), /Lap 4 is 14 s per 100 m slower.*❯.*accept edits on/); assert.match(last('report'), /C gives a reason to act.*❯.*accept edits on/); assert.match(last('rule'), /A lap is marked \(slower\).*Ask Codex to do anything/);
  // What a person types in a shell is answered, down to the next prompt.
  for (const name of ['shell', 'shell52']) { some(name, /git status -sb.*git log --oneline -5/); assert.match(last(name), /48348f6 .*~\/tapped % ?$/, name); }
  some('tests', /node --test/); assert.match(last('tests'), /ℹ pass 16 ℹ fail 0 .*~\/tapped % ?$/); assert.match(last('tests52'), /node --test.*ℹ pass 9 ℹ fail 0 .*tapped % ?$/);
  for (const name of ['shell', 'shell52', 'tests', 'tests52']) assert.doesNotMatch(said[name].join(' '), /align52 (show|built|read|chosen|note|bin)\b/, name + ': no person types the agents’ command');
  const calls = Object.values(rows).flat(2).filter(l => /^\S\s*(Bash|Ran|Run)\b.*(^|[\s;|&(])align52\s/.test(l) || /^⎿\s+align52\s/.test(l));
  assert.deepEqual(calls, [], 'no agent is seen calling the board’s command');
  for (const [name, frames] of Object.entries(said)) assert.doesNotMatch(frames.join(' '), /\/Users\/|\/home\/|scratchpad\/phone/, name);
  // A composer says what the session started from it says: the model, the effort and the folder.
  assert.match(said.laps[0], /Sonnet 5\.5 with medium effort.*~\/tapped/);
  for (const [size, reels] of [['desk', ['devbox', 'explore']], ['phone', ['rule']]]) { const [model, effort] = story.model[size]; for (const name of reels) assert.ok(last(name).includes(model + ' ' + effort.toLowerCase()), name + ' names ' + model); }
}

// The camera over the board, or on a phone the one window: at every stop, as its scene begins and as it ends, the heading
// and the surface stand where page-story.cjs says, terminals are whole and their type legible. By the simulated clock:
// what is measured does not depend on how fast the machine draws.
async function board(browser, url, width, height) {
  const phone = isPhone(width), size = phone ? 'phone' : 'desk', context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: screens.some(s => s[0] === width) ? 2 : 1 });     // The sizes between the three are looked at on an ordinary screen.
  await mockPlatform(context, 'macOS'); await context.addInitScript(installClock); await context.addInitScript(installStory);
  // The page takes a graphics card that only software imitates for none: it would be slow. The browser of a check may have
  // nothing else, and speed is not looked at here. Everything else about its answer stays as it is.
  await context.addInitScript(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (type, how) { return get.call(this, type, how && { ...how, failIfMajorPerformanceCaveat: false }); }; });
  const page = await context.newPage(), errors = attachGuards(page, url);
  try {
    await page.goto(url);
    // Readiness is waited for, never measured: the wait ends with a failure. The glass takes its photographs a strip a frame.
    await page.waitForFunction(() => { motionClock.step(17); return window.A52Board && (A52Hero.COVER === -.6 || document.documentElement.classList.contains('nogl')); }, null, { polling: 50 }).catch(async () => { throw Error(width + ': the board did not come, ' + await page.evaluate(() => [document.documentElement.className, document.readyState, matchMedia('(prefers-reduced-motion: reduce)').matches, performance.getEntriesByType('resource').map(r => r.name.split('/').pop() + ' ' + r.responseStatus)].join(' '))); });
    assert.equal(await page.evaluate(() => A52Hero.COVER), -.6, 'the glass is drawn, not its still');
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => !!A52Board.phone), phone, width + ' the page of its size');
    if (width === 1440 || width === 390) { await recordings(page); await draws(page, width); await models(page, size); }
    // Every stop once: one heading, one surface, and nothing of the page's own beside them.
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('.stop')].map(el => [el.id, [...el.querySelectorAll('h2')].filter(h => !h.closest('.ui')).length, el.querySelectorAll('.still').length, el.querySelectorAll(':scope > .thing').length, [...el.childNodes].filter(n => n.nodeType === 3 && n.data.trim()).length])),
      stops.map(([id]) => [id, 1, 0, phone ? 0 : 1, 0]), 'one heading and one surface at each stop');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.phone-window > .state').length), phone ? 10 : 0);
    for (let i = 0; i < stops.length; i++) {
      const [id] = stops[i], label = width + ' ' + id;
      const there = await page.evaluate(([y, i]) => story.go(y, i, { by: 50 }), [Math.round(story.scroll(i, phone) * height), i]);
      assert.notEqual(there, null, label + ': the camera did not arrive');
      assert.notEqual(await page.evaluate(i => story.until(() => A52Board.stops[i].scene.mode === 'play', { most: 400 }), i), null, label + ' plays on arrival');
      // Safari shows a stop's picture until its scene begins, and the window itself from the next frame on.
      await page.evaluate(() => { motionClock.step(17); });
      for (const when of ['begins', 'ends']) {
        if (when === 'ends') assert.notEqual(await page.evaluate(i => story.until(() => A52Board.stops[i].scene.mode === 'held' && !motionClock.pending(), { by: 50, most: 33000 }), i), null, label + ' ends by its own clock');
        await stands(page, i, label + ' as it ' + when, width, height);
        const want = story.windows[size][id]; if (!want) continue;
        const panes = Object.values(want).at(when === 'begins' ? 0 : -1).filter(p => p.cast), now = await page.evaluate(i => story.terminals(i), i);
        assert.deepEqual(now.map(t => [t.cast, t.rows]), panes.map(p => [p.cast, Number(p.size.split('x')[1])]), label + ': the recordings it shows as it ' + when);
        for (const t of now) {
          assert.ok(t.space === 'pre' && t.over <= 0 && t.below >= 0 && t.right >= 0 && t.left >= 0, label + ' whole terminal ' + JSON.stringify(t));
          close(t.light, t.front ? 1 : .84, .0011, label + ' ' + t.cast + ' in its light: a pane without the keyboard is a little dimmer, as in the app');      // Safari's thousandth.
          // A cell is measured over a dozen letters or more. No terminal is smaller than ten pixels on a phone, nor than nine on a desk.
          close(t.line, 15, .001, label + ' line'); if (t.cell !== null) close(t.cell, 8, UNIT / 11, label + ' cell'); assert.ok(t.font >= (phone ? 10 : 9), label + ' terminal type ' + t.font);
        }
      }
    }
    // The last window: the lettering and the install keys, reached by the keyboard too.
    await page.locator('#end-download').focus();
    assert.notEqual(await page.evaluate(end => story.until(() => A52Board.u === end, { by: 50 }), phone ? story.LAST : story.END), null, width + ': the keyboard brings the last window');
    await page.evaluate(async () => { for (let i = 0; i < 60; i++) motionClock.step(50); await motionClock.settled(); });
    assert.ok(await lit(page, '#end .tide canvas', null) > .1, width + ' the tide is drawn');
    // On a phone the keys lie where a thumb reaches them.
    if (phone && height > width) { const key = await page.locator('#end-download').boundingBox(); assert.ok(key.height >= 40 && key.y > height * .42 && key.y < height * .85, width + ' the last keys lie in reach of a thumb, at ' + Math.round(key.y) + ' of ' + height); }
    const links = await page.locator('#end nav a').count(); assert.equal(links, 3);
    for (const [item, count] of [['#ident', 1], ['#end-download', 1], ['#end .alternates button', 1], ['#end .copy', 1], ['#end nav a', links]]) for (let n = 0; n < count; n++) {
      const part = page.locator(item).nth(n), box = await part.boundingBox();
      assert.ok(box.y > 60 && box.y + box.height <= height && box.x >= 0 && box.x + box.width <= width, width + ' ' + item + ' ' + n + ' in the last window');
      assert.equal(await part.evaluate(el => story.light(el)), 1, width + ' ' + item + ' ' + n + ' stands in full light');
      if (item !== '#ident') assert.ok(await part.evaluate(el => { const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return hit === el || el.contains(hit); }), width + ' ' + item + ' ' + n + ' can be pressed');
    }
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
// Where a stop's heading and surface stand once the camera rests, against the page's definition.
async function stands(page, i, label, width, height) {
  const phone = isPhone(width), [id, words] = stops[i];
  const now = await page.evaluate(i => {
    const { title, box, section } = A52Board.stops[i], css = getComputedStyle(title), range = document.createRange(); range.selectNodeContents(title);
    return { head: [story.box(range)[0], story.box(range)[1], story.box(range)[2], story.box(title)[3]], says: title.innerText.replace(/\s+/g, ' ').trim(), light: story.light(title), ink: css.color, thing: story.box(box), size: [box.offsetWidth, box.offsetHeight], high: title.offsetHeight, shown: story.light(box), wide: document.documentElement.scrollWidth, frames: document.querySelectorAll('iframe').length, said: (section.contains(box) ? section : box).innerText };
  }, i);
  // At 1180 px the board's heading is 42.501 px high: one engine makes 43 of it, the other lays its line a unit lower and
  // makes 42. Each is held to its own whole number, and that number to the definition.
  const place = phone ? story.phone(width, height, LINES[width]) : story.desk(width, height, id, now.high); if (!phone) close(now.high, place.words, .5 + 2 * UNIT, label + ' heading’s height');
  const s = (now.thing[2] - now.thing[0]) / now.size[0], [lx, ly] = phone ? [0, 0] : place.look, look = [now.thing[0] + lx * s, now.thing[1] + ly * s];
  close(s, place.s, 1e-5, label + ' size'); close(look[0], place.left, UNIT, label + ' left'); close(look[1], place.top, UNIT, label + ' top');
  // Whole on the screen: all of it, or for the plan the part the camera frames. Only on a phone narrower than the window
  // at its smallest type does the right edge go, and never more than that takes.
  const narrow = phone && width < story.WIDE * story.LEAST;
  assert.ok(look[0] >= 0 && place.bottom <= height && look[1] + (place.bottom - place.top) <= height, label + ' surface above the fold ' + now.thing);
  if (!narrow) assert.ok(look[0] + (place.right - place.left) <= width, label + ' surface inside the screen ' + now.thing);
  else { assert.equal(width, 320); close(now.thing[2], 4 + story.WIDE * story.LEAST, UNIT, label + ' keeps its readable type'); }
  // The heading: over its surface with the gap between them, on the screen, in full light and in contrast to the ground.
  assert.equal(now.says, words); assert.equal(now.light, 1, label + ' heading in full light');
  // Safari builds a layer anew when its light leaves one: there a window stays a thousandth below.
  assert.ok([1, .999].includes(now.shown), label + ' surface in full light: ' + now.shown);
  assert.ok(now.head[0] >= 0 && now.head[2] <= width && now.head[1] >= 60, label + ' heading on the screen ' + now.head);
  // A desk's heading ends 22 px above its surface and lies 24 of the board's pixels nearer to the eye, which is 1500 px
  // away; a phone's ends 16 px above.
  const middle = story.NAV + (height - story.NAV) / 2, nearer = 1500 / (1500 - 24 * s), foot = phone ? look[1] - 16 : middle + (look[1] - story.GAP - middle) * nearer;
  close(now.head[3], foot, UNIT, label + ' heading above its surface'); close(now.head[0], phone ? Math.max(16, look[0]) : width / 2 + (look[0] - width / 2) * nearer, UNIT, label + ' heading beginning with it');
  assert.ok(now.head[3] < look[1], label + ' heading clear of its surface');
  const light = rgb => rgb.reduce((sum, v, i) => { const n = v / 255; return sum + [.2126, .7152, .0722][i] * (n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4); }, 0);
  assert.ok((light(now.ink.match(/[\d.]+/g).slice(0, 3).map(Number)) + .05) / (light([10, 10, 11]) + .05) >= 4.5, label + ' heading in contrast: ' + now.ink);
  assert.ok(now.wide <= width && !now.frames);
  assert.doesNotMatch(now.said, forbidden, label);
}
/** How much of a canvas is lit, read as it stands after a step of the clock. */
const lit = (page, id, ms) => page.evaluate(([id, ms]) => { if (ms !== null) motionClock.step(ms); const c = document.querySelector(id), copy = document.createElement('canvas'); copy.width = c.width; copy.height = c.height; const pen = copy.getContext('2d'); pen.drawImage(c, 0, 0); const d = pen.getImageData(0, 0, copy.width, copy.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 60 && Math.max(d[i], d[i + 1], d[i + 2]) > 60) n++; return n / (d.length / 4); }, [id, ms]);
// What the page draws itself is really drawn: the glass and the mark's strands here, the tide in the last window.
async function draws(page, width) {
  // The picture is read in the same breath as it is drawn, before the browser takes it.
  const look = () => page.evaluate(() => { motionClock.step(17); const gl = document.getElementById('gl').getContext('webgl2'), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, d = new Uint8Array(w * h * 4); gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, d);
    const parts = Array(9).fill(0); let sum = 0, bright = 0; for (let i = 0; i < d.length; i += 4 * 7) { const v = Math.max(d[i], d[i + 1], d[i + 2]); if (v > 40) { bright++; const p = i / 4; parts[Math.floor(p % w / w * 3) + 3 * Math.floor(Math.floor(p / w) / h * 3)]++; } sum = (sum * 31 + v) % 4294967291; } return { share: bright / (d.length / 28), sum, parts, hidden: document.getElementById('gl').hidden, error: gl.getError() }; });
  const first = await look(), later = await look();
  assert.ok(!first.hidden && first.error === 0 && first.share > .03 && first.share < .9 && first.parts.filter(Boolean).length >= 5, width + ' the glass is on the screen: ' + JSON.stringify(first)); assert.notEqual(first.sum, later.sum, 'and it lives');
  const ink = (id, ms) => lit(page, id, ms);
  // Under the keyboard the mark's strands stand whole, fall into single cells, and close again.
  await page.locator('#brand').focus(); await page.waitForFunction(() => document.querySelector('#brand .play'), null, { polling: 50 });
  const [whole, cells, , shut] = [await ink('#markfx', 0), await ink('#markfx', 950), await ink('#markfx', 940), await ink('#markfx', 10)];
  assert.ok(whole > .05 && shut > .05 && cells > .003 && cells < .03, width + ' the mark opens into its cells and closes: ' + [whole, cells, shut]); await page.evaluate(() => document.activeElement.blur());
}
// The names in the statistics are those of the composer and the sessions.
async function models(page, size) {
  const [model] = story.model[size], names = await page.evaluate(async size => { const { fragments, scenes } = await (await fetch('canvas/' + size + '.json')).json(); return JSON.stringify([fragments, scenes]).match(/\b(?:GPT|gpt)-\d[\w.-]*/g); }, size === 'phone' ? 'narrow' : 'wide');
  // Pi runs a model of its own there.
  assert.ok(names.length >= 3); assert.deepEqual([...new Set(names)].sort(), [model, model.toLowerCase(), 'gpt-6.1-sol'].sort(), size + ': one Codex model');
}

// Nothing lies over the install controls, and they stand in full light: the board behind the glass is there, but out of the pointer's reach.
async function reachable(page, label) {
  const seen = await page.evaluate(() => ['#primary-download','#hero .alternates button','#hero .copy','.top .key'].map(s => {
    const el = document.querySelector(s), r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    let light = getComputedStyle(el).visibility === 'visible' ? 1 : 0; for (let n = el; n instanceof Element; n = n.parentElement) light *= Number(getComputedStyle(n).opacity);
    return [s, r.width > 20 && r.height > 20, hit === el || el.contains(hit), light];
  }));
  assert.deepEqual(seen, seen.map(([s]) => [s, true, true, 1]), label + ': every install control can be seen and pressed');
}

async function pages(browser, url, save) {
  const context = await browser.newContext({deviceScaleFactor:2});
  await mockPlatform(context,'macOS');
  const page = await context.newPage();
  const errors = attachGuards(page, url);

  // 1. Responsive layout, hero content, install links, and zero overflow across desktop & phone widths.
  for (const [width, height] of [...screens, [320, 680], [520, 700], [860, 900], [1180, 720]]) {
    // A page that becomes narrow loads itself again as the phone's: the size is set while none is open.
    await page.goto('about:blank'); await page.setViewportSize({ width, height });
    await page.goto(url);
    assert.equal(await page.evaluate(() => scrollY), 0, width + ' starts at top');
    assert.equal(await page.locator('h1').textContent(), heroTitle);
    for (const meta of ['meta[name="description"]','meta[property="og:description"]']) {
      assert.ok((await page.locator(meta).getAttribute('content')).startsWith(heroTitle));
    }
    const [main,quiet]=await page.locator('h1 span').evaluateAll(lines=>lines.map(el=>{
      const css=getComputedStyle(el), box=el.getBoundingClientRect();
      return {color:css.color,size:css.fontSize,weight:css.fontWeight,y:box.y,lines:Math.round(box.height/parseFloat(css.lineHeight))};
    }));
    assert.ok(quiet.y>main.y && main.color!==quiet.color && main.size===quiet.size && main.weight===quiet.weight);
    if (width===1440 || width===390) assert.deepEqual([main.lines,quiet.lines],[1,1]);
    assert.equal(await page.locator('#hero .definition').count(), 0);
    assert.equal(await page.locator('#hero .release').count(),0);
    assert.doesNotMatch(await page.locator('#hero').innerText(),/Version/i);
    assert.equal(await page.locator('#line').textContent(), mac[2]);
    assert.equal(await page.locator('#primary-download').getAttribute('href'),mac[1]);
    assert.equal(await page.locator('#systems').isVisible(),false);
    // Nearly no words: at each stop a heading of a handful and its picture, and nothing else of the page's own.
    const own = await page.evaluate(async () => [...new DOMParser().parseFromString(await (await fetch('./')).text(), 'text/html').querySelectorAll('.stop')].map(el => [el.id, [...el.childNodes].filter(n => n.nodeType !== 3 || n.data.trim()).map(n => (n.localName ?? '#text') + (n.className ? '.' + n.className : '')).join(), el.textContent.trim()]));
    assert.deepEqual(own, stops.map(([id, words]) => [id, 'h2,picture.still', words])); assert.ok(own.every(([, , words]) => words.split(' ').length <= 7));
    for (const item of ['#primary-download','#hero .alternates','#hero .copy']) {
      const box = await page.locator(item).boundingBox();
      assert.ok(box && box.y > 0 && box.y + box.height <= height,`${width}: ${item} on first screen`);
    }
    assert.deepEqual(await page.locator('#end nav a').evaluateAll(as => as.map(a => [a.textContent, a.getAttribute('href')])), [
      ['Every feature in the Guide', 'docs/'],
      ['GitHub', 'https://github.com/align52/align52'],
      ['Full license', 'https://github.com/align52/align52/blob/main/LICENSE'],
    ]);
    const topCheck = await page.evaluate(() => {
      const top = document.querySelector('.top');
      const brand = document.getElementById('brand');
      const wm = brand?.querySelector('svg.wordmark');
      const links = [...document.querySelectorAll('.top nav a')];
      const br = brand?.getBoundingClientRect();
      const tr = top?.getBoundingClientRect();
      const navRects = links.map(a => {
        const r = a.getBoundingClientRect();
        return { text: a.textContent, x: r.x, right: r.right, top: r.top, bottom: r.bottom, w: r.width, h: r.height,
          hit: document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === a };
      });
      return {
        label: brand?.getAttribute('aria-label'),
        href: brand?.getAttribute('href'),
        hasImg: !!brand?.querySelector('img'),
        glyphs: wm?.querySelectorAll(':scope > g').length ?? 0,
        hasFilter: !!wm?.querySelector('filter'),
        hasA: !!wm?.querySelector('.wm-a'),
        brandRight: br?.right ?? 0,
        brandW: br?.width ?? 0,
        brandH: br?.height ?? 0,
        topH: tr?.height ?? 0,
        nav: navRects,
      };
    });
    assert.equal(topCheck.label, 'Align52');
    assert.equal(topCheck.href, '#main');
    assert.equal(topCheck.hasImg, false, 'top brand uses vector wordmark, not img');
    assert.equal(topCheck.glyphs, 7, 'wordmark has 7 glyphs (ALIGN52)');
    assert.equal(topCheck.hasFilter, false, 'top-bar wordmark has no blur filters');
    assert.equal(topCheck.hasA, true, 'wordmark A group present for morph');
    assert.deepEqual(topCheck.nav.map(n => n.text), ['Guide', 'GitHub', 'Install']);
    for (const n of topCheck.nav) {
      assert.ok(n.w > 0 && n.h > 0 && n.h < 48, `${width} nav "${n.text}" visible and unwrapped (${n.w}x${n.h})`);
      assert.ok(n.top >= 0 && n.bottom <= topCheck.topH + 1 && n.right <= width + 0.5, `${width} nav "${n.text}" inside top bar`);
      assert.ok(n.hit, `${width} nav "${n.text}" unobstructed`);
    }
    assert.ok(topCheck.brandW > 50 && topCheck.brandRight < topCheck.nav[0].x - 4, `${width} wordmark clear of nav`);
    assert.equal(await page.locator('iframe').count(), 0);
    await reachable(page, width + ' at first');
    await board(browser, url, width, height);
    await page.waitForFunction(() => window.A52Board && !document.documentElement.hasAttribute('data-covered'));
    await reachable(page, width + ' with the board mounted');
    if (screens.some(s => s[0] === width)) {
      await save(page, 'first-' + width);
      await pictures(page, width);
      // A runner's graphics can die of a picture this long, and Chromium then gives no later page any.
      if (browser.browserType().name() !== 'chromium') await save(page,'full-'+width,{fullPage:true,animations:'disabled'});
    }

    for (const suffix of ['', 'docs/']) {
      if (suffix) {
        await page.goto(url + suffix);
        const guideBar = await page.evaluate(() => {
          const brand = document.querySelector('.bar .brand');
          const wm = brand?.querySelector('svg.wordmark');
          const nav = [...document.querySelectorAll('.bar-nav a')].map(a => {
            const r = a.getBoundingClientRect();
            return { text: a.textContent, x: r.x, right: r.right, h: r.height };
          });
          return { label: brand?.getAttribute('aria-label'), href: brand?.getAttribute('href'),
            glyphs: wm?.querySelectorAll(':scope > g').length ?? 0, brandRight: brand?.getBoundingClientRect().right ?? 0, nav };
        });
        assert.equal(guideBar.label, 'Align52');
        assert.equal(guideBar.href, '../');
        assert.equal(guideBar.glyphs, 7, 'guide top bar uses 7-glyph wordmark');
        assert.deepEqual(guideBar.nav.map(n => n.text), ['Guide', 'GitHub', 'Install']);
        assert.ok(guideBar.brandRight < guideBar.nav[0].x - 4, `${width} guide wordmark clear of nav`);
        for (const n of guideBar.nav) assert.ok(n.h > 0 && n.h < 48 && n.right <= width + 0.5, `${width} guide nav "${n.text}" fits`);
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), suffix + ' fits ' + width);
      assert.equal(await page.locator('h1').count(), 1);
    }
  }

  // 2. Copy hygiene, contrast, keyboard focus, internal links, and served install scripts on landing & guide.
  for (const suffix of ['', 'docs/']) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(url + suffix);
    // What stands at each stop is held to the same words where it is looked at (stands).
    const text = await page.locator('body').innerText(); assert.ok(text.length > (suffix ? 5000 : 200));
    assert.doesNotMatch(text, forbidden);
    const lowContrast = await page.evaluate((isGuide) => {
      const rgba = css => css.match(/[\d.]+/g).map(Number);
      const luminance = rgb => rgb.slice(0, 3).reduce((sum, channel, i) => {
        const n = channel / 255;
        return sum + [0.2126, 0.7152, 0.0722][i] * (n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4);
      }, 0);
      return [...document.body.querySelectorAll('*')].filter(el => {
        if (!el.getClientRects().length || el.closest('.skip,.sr')) return false;
        if (!isGuide && el.closest('.track,.ui')) return false;
        if (![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return false;
        const style = getComputedStyle(el);
        if (parseFloat(style.opacity) < 0.9 || style.visibility === 'hidden') return false;
        const backgrounds = [];
        for (let node = el; node; node = node.parentElement) backgrounds.unshift(rgba(getComputedStyle(node).backgroundColor));
        const ground = backgrounds.reduce((base, [r, g, b, a = 1]) => [r, g, b].map((value, i) => value * a + base[i] * (1 - a)), [10, 10, 11]);
        const inks = style.backgroundClip === 'text' && style.backgroundImage.includes('gradient')
          ? style.backgroundImage.match(/rgba?\([^)]+\)/g).map(css => luminance(rgba(css)))
          : [luminance(rgba(style.color))];
        const bg = luminance(el.closest('kbd,.key,#primary-download') ? [221, 224, 229] : ground);
        return inks.some(ink => (Math.max(ink, bg) + .05) / (Math.min(ink, bg) + .05) < 4.5);
      }).map(el => el.textContent.trim().slice(0, 50));
    }, suffix === 'docs/');
    assert.deepEqual(lowContrast, [], 'text contrast on ' + (suffix || 'landing page'));
    await page.keyboard.press(browser.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab');
    assert.equal(await page.locator(':focus').textContent(), 'Skip to content');
    let inside = 0;
    for (const href of new Set(await page.locator('a[href]').evaluateAll(links => links.map(a => a.href)))) {
      if (!href.startsWith(url)) continue;
      inside++; const ref = new URL(href);
      const response = await page.request.get(href);
      assert.equal(response.status(), 200, href);
      if (ref.hash) assert.ok((await response.text()).includes('id="' + ref.hash.slice(1) + '"'), href);
    }
    assert.ok(inside >= (suffix ? 20 : 3), 'links inside the site on ' + (suffix || 'landing page') + ': ' + inside);
  }

  for (const name of ['install.sh', 'install.ps1']) {
    const source = await fs.readFile(path.resolve(__dirname, '../site', name));
    for (const served of [name, name + '.txt']) assert.ok((await (await page.request.get(url + served)).body()).equals(source), served);
  }
  assert.equal((await page.request.get(url + 'appcast.xml')).status(), 404);

  await page.goto(url);
  // Under the pointer the mark stays where it is: nothing about it that has a size or a place is ever on its way, and what
  // is on its way is brought to its end before it is measured.
  const brand = await page.locator('#brand').boundingBox();
  await page.locator('#brand').hover();
  const under = await page.evaluate(() => { const parts = [document.querySelector('.top'), document.getElementById('brand'), ...document.querySelectorAll('#brand *')]; for (const el of parts) el.getAnimations().forEach(a => a.finish());
    return { parts: parts.length, moving: parts.flatMap(el => getComputedStyle(el).transitionProperty.split(', ').filter((p, i) => parseFloat(getComputedStyle(el).transitionDuration.split(', ')[i] ?? getComputedStyle(el).transitionDuration) > 0 && !/^(opacity|color|background-color|border-color|border-[a-z]+-color|fill)$/.test(p))) }; });
  assert.ok(under.parts > 9); assert.deepEqual(under.moving, [], 'only its light changes');
  assertBoxStable('brand on hover',brand,await page.locator('#brand').boundingBox());
  assert.deepEqual(errors, []);
  await context.close();

  await guide(browser, url, save);

  // 4. Desktop hints, legacy platform, phone and unknown-platform defaults.
  for (const [primary,platform,fallback,ua] of [
    [mac,'macOS'], [win,'Windows','MacIntel'], [linux,'Linux'], [win,'','Win32'],
    [linux,'','','Mozilla/5.0 (X11; Linux x86_64)'], [mac,'Linux','','Mozilla/5.0 (Android) Mobile'],
    [mac,'','Unknown'],
  ]) {
    const copy = await browser.newContext({viewport:{width:390,height:844},reducedMotion:'reduce',userAgent:ua});
    await mockPlatform(copy,platform,fallback);
    const systemClipboard = browser.browserType().name() === 'chromium';
    if (systemClipboard) {
      await copy.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(url).origin });
    } else {
      await copy.addInitScript(() => {
        window.copyWrites = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async text => { window.copyWrites.push(text); },
        } });
      });
    }
    await copy.addInitScript(installClock);
    const p = await copy.newPage();
    const copyErrors = attachGuards(p, url);
    await p.goto(url);
    // Below the first screen the page is set up piece by piece: it is measured once it stands.
    await p.waitForFunction(() => window.A52Board && document.documentElement.classList.contains('flat'), null, {polling:50});
    assert.equal(await p.locator('#line').textContent(), primary[2]);
    assert.equal(await p.locator('#primary-download').getAttribute('href'),primary[1]);
    assert.equal(await p.locator('#end-download').getAttribute('href'), primary[1]);
    assert.equal(await p.locator('#end-line').textContent(), primary[2]);
    assert.equal(await p.locator('#end #platform-detail').innerText(),primary[3]);
    assert.ok(!(await p.locator('#hero').innerText()).includes(primary[3]));
    const bad=await p.evaluate(()=>[...document.querySelectorAll('.cmd code,.platform,.install-end')].filter(el=>
      el.scrollWidth>el.clientWidth+1).map(el=>el.id||el.className));
    assert.deepEqual(bad,[],primary[0]+' install fits');
    for (const place of ['#hero','#end']) {
      const area=p.locator(place);
      const [key,other]=await area.evaluate(el=>['.platform > a','.alternates button'].map(q=>el.querySelector(q).getBoundingClientRect().toJSON()));
      assert.ok(other.x>=key.x+key.width && Math.abs(other.y-key.y)<1 && Math.abs(other.height-key.height)<1);
      const icon=area.locator('.copy');
      assert.equal(await icon.getAttribute('aria-label'),'Copy the install command');
      assert.equal((await icon.textContent()).trim(),'');
      assert.equal(await icon.locator('svg g').isVisible(),primary!==linux);
    }
    // The other systems can be chosen with the arrow keys alone; Escape goes back to the key.
    await p.locator('#hero .alternates button').focus();
    await p.keyboard.press('ArrowDown'); await p.keyboard.press('ArrowDown');
    assert.equal(await p.evaluate(()=>[...document.querySelectorAll('#systems a:not([hidden])')].indexOf(document.activeElement)),1);
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(()=>document.activeElement.textContent),'Other systems');
    assert.equal(await p.locator('#systems').isVisible(),false);
    const bounds = await p.locator('#hero').boundingBox();
    await p.locator('#hero .alternates button').click();
    assert.equal(await p.locator('#systems a:visible').count(),2);
    await p.locator(primary===mac ? '#systems [data-for=windows]' : '#systems [data-for=mac]').click();
    const switched = primary===mac ? win : mac;
    assert.equal(await p.locator('#end-line').textContent(),switched[2]);
    assert.equal(await p.locator('#end #platform-detail').innerText(),switched[3]);
    assert.equal(await p.locator('#primary-download').getAttribute('href'),switched[1]);
    assert.equal(await p.locator('#end-download').getAttribute('href'),switched[1]);
    assert.deepEqual(await p.locator('#hero').boundingBox(),bounds);
    await p.locator('#end .alternates button').click();
    assert.equal(await p.locator('#end-systems a:visible').count(),2);
    await p.locator('#end-systems [data-for="'+primary[0].toLowerCase()+'"]').click();
    assert.equal(await p.locator('#line').textContent(), primary[2]);
    assert.equal(await p.locator('#end #platform-detail').innerText(),primary[3]);
    await p.evaluate(()=>scrollTo(0,0));
    if(primary!==linux) {
      const heroCopy = p.locator('#hero .copy');
      // The key says that it is done for 1.6 s, to the eye and to a reader, and is then what it was.
      const says = () => p.evaluate(() => { const key = document.querySelector('#hero .copy'), seen = q => getComputedStyle(key.querySelector(q)).display !== 'none'; return [key.dataset.status ?? null, document.getElementById('said').textContent, seen('svg > path'), seen('svg g')]; });
      const pressed = async word => { await heroCopy.click(); await p.waitForFunction(word => document.querySelector('#hero .copy').dataset.status === word, word, {polling:50}); };
      const rests = [null, '', false, true]; assert.deepEqual(await says(), rests);
      await pressed('Copied'); assert.deepEqual(await says(), ['Copied', 'Copied install command', true, false]);
      await p.evaluate(() => motionClock.step(1599)); assert.equal((await says())[0], 'Copied'); await p.evaluate(() => motionClock.step(1)); assert.deepEqual(await says(), rests, 'after 1.6 s');
      if (systemClipboard) assert.equal(await p.evaluate(() => navigator.clipboard.readText()), primary[2]);
      else assert.deepEqual(await p.evaluate(() => window.copyWrites), [primary[2]]);
      await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
      await pressed('Selected'); assert.equal((await says())[1], 'Selected install command');
      assert.equal(await p.evaluate(() => getSelection().toString()), primary[2]);
    }
    assert.deepEqual(copyErrors, []);
    await copy.close();
  }

  for (const [width, height] of [[1440, 900], [390, 844]]) { for (const scripts of [true, false]) await calm(browser, url, width, height, scripts); await flat(browser, url, width, height); }
}

// Reduced motion and no scripts keep the identity and the complete story visible, on a desk and on a phone.
async function calm(browser, url, width, height, javaScriptEnabled) {
  const phone = isPhone(width), size = phone ? 'phone' : 'desk', where = width + (javaScriptEnabled ? ' without motion' : ' without scripts');
  const ctx = await browser.newContext({viewport:{width,height},reducedMotion:'reduce',javaScriptEnabled});
  await mockPlatform(ctx,javaScriptEnabled ? 'macOS' : 'Linux'); await ctx.addInitScript(installStory);
  const fallback = await ctx.newPage();
  const faults = attachGuards(fallback,url);
  await fallback.goto(url);
  await fallback.evaluate(()=>scrollTo(0,200));
  assert.equal(await fallback.locator('#gl').isVisible(),false);
  await still(fallback, phone);
  assert.equal(await fallback.locator('script[src="engine.js"],script[src="hero-e-glass.js"]').count(),0);
  assert.equal(await fallback.locator('h1').textContent(),heroTitle);
  assert.equal(await fallback.locator('.copy:visible').count(),javaScriptEnabled?2:0);
  if (!javaScriptEnabled) assert.equal(await fallback.locator('.alternates noscript a:visible').count(),2);
  assert.equal(await fallback.locator('#line').innerText(),mac[2]);
  if (javaScriptEnabled) await fallback.waitForFunction(() => window.A52Board && document.documentElement.classList.contains('flat'));
  // Every stop shows its last frame once, under its heading: the surface itself, or a picture of it where no script runs.
  let under = 0;
  for (const [i, [id, words]] of stops.entries()) {
    const section = fallback.locator('#' + id), label = where + ' ' + id;
    assert.equal(await section.locator(':scope > h2').innerText().then(t => t.replace(/\s+/g, ' ')), words);
    const surface = section.locator(javaScriptEnabled ? ':scope > .thing' : ':scope > .still img'); assert.equal(await surface.count(), 1, label + ' once');
    await surface.evaluate(async el => { el.scrollIntoView(); if (el.localName === 'img') { el.loading = 'eager'; await el.decode(); } });
    const [head, box] = [await section.locator(':scope > h2').boundingBox(), await surface.boundingBox()];
    assert.ok(await surface.isVisible() && box.x >= -.5 && box.x + box.width <= width + .5, label + ' in the page ' + JSON.stringify(box)); assert.ok(head.y + head.height <= box.y, label + ' heading over its surface');
    const top = await fallback.evaluate(() => scrollY) + head.y; assert.ok(top >= under, label + ' after the one before'); under = top + head.height + box.height;
    if (!javaScriptEnabled) {
      const [source, w, h, wide, high] = await surface.evaluate(el => [el.currentSrc.split('/').pop(), el.naturalWidth, el.naturalHeight, el.clientWidth, el.clientHeight]);
      assert.equal(source, id + (phone ? '-phone' : '') + '.webp', label + ' the picture of its size'); const want = pictured[id];
      assert.deepEqual([w, h], phone ? [896, 1280] : want, label); assert.ok(wide >= (phone ? 340 : 1000), label + ' ' + wide); close(high, wide * h / w, 1, label + ' in its proportions');      // Both are whole numbers.
      continue;
    }
    // Its size: the desk's stops as they are on the board, the phone's window, never larger than the page has room for.
    const room = phone ? width - 40 : 1180, [, , w, h] = phone ? [0, 0, story.WIDE, story.HIGH] : story.desk(1440, 900, id).look, z = Math.min(1, room / w);
    close(box.height, h * z, UNIT, label + ' height');
    const now = await fallback.evaluate(i => ({ ...story.facts(i), terminals: story.terminals(i), state: A52Board.stops[i].scene.changes?.names[A52Board.stops[i].scene.state] ?? null }), i);
    const want = story.windows[size][id];
    if (want) {
      const [state, panes] = Object.entries(want).at(-1); assert.equal(now.state, state, label + ' at its last state');
      assert.deepEqual(now.panes.map(p => [p.tabs, p.on, p.cast]), panes.map(p => [p.tabs, p.on, p.cast]), label);
      assert.deepEqual(now.terminals.map(t => [t.cast, t.rows, t.light === (t.front ? 1 : .84), t.over <= 0]), panes.filter(p => p.cast).map(p => [p.cast, Number(p.size.split('x')[1]), true, true]), label + ' whole terminals');
    }
    assert.match(now.said, last[id][phone && last[id].length > 1 ? 1 : 0], label + ' says what it ends with');
    if (id === 'answer') assert.deepEqual([now.status, now.pieces], [['Draft'], []], label + ': the next draft'); if (id === 'publish' && !phone) assert.deepEqual(now.status, ['Truth']);
  }
  if (javaScriptEnabled && !phone) for (const [id, words] of [['board', /Empty window.*Claude Code/], ['publish', /Empty window\s*Published/], ['sandbox', /devbox.*Sandbox.*Only model providers/]]) { const aside = fallback.locator('#' + id + ' .aside'); assert.match((await aside.innerText()).replace(/\s+/g, ' '), words); assert.equal(await aside.evaluate(el => story.light(el.querySelector('.kit-tile, .pm-card'))), 1, id + ' beside its window'); }
  assert.ok(await fallback.locator('#end #end-download').isVisible());
  assert.ok(await fallback.evaluate(() => document.documentElement.scrollWidth <= innerWidth), where + ' fits');
  assert.deepEqual(faults,[]);
  await ctx.close();
}
// The still of the letter in the place of the glass, with a picture in it.
async function still(page, phone) {
  const [seen, natural] = await page.evaluate(async () => { const css = getComputedStyle(document.getElementById('glass'), '::before'), url = /url\("?([^")]+)/.exec(css.backgroundImage)?.[1], i = new Image(); i.src = url; await i.decode(); return [[url.split('/').pop(), css.display, css.visibility, css.opacity, parseFloat(css.width) > 200], i.naturalWidth]; });
  assert.deepEqual(seen, [phone ? 'still-narrow.webp' : 'still-wide.webp', 'block', 'visible', '1', true]); assert.ok(natural >= 900);
}
// What each stop ends with, in the app's own words; a second one where a phone shows something else.
const last = {
  terminals: [/Unassigned letter shortcuts/, /A lap is marked \(slower\)/], board: [/Board 1.*My pick is A/, /Waiting on you 1.*Empty window/], answer: [/app Empty window.*Draft/], publish: [/Published docs\/align52\/empty-window\.html/, /Empty window Published/], plan: [/app 6 pages.*core 2 pages/, /Empty win.*Published/],
  machines: [/This computer Local Connected.*devbox SSH on Linux Connected.*Ubuntu WSL 2 Connected.*api-dev Container Connected/, /This computer Local Connected.*devbox SSH on Linux Connected/], start: [/GPT-6\.2-Sol medium/, /GPT-6\.3-Astra xhigh/], sandbox: [/Lap 4 is 14 s per 100 m slower/], usage: [/December 2026.*Running now 6 sessions/],
};
// The stops' pictures: one and a half times a desk's surface, twice a phone's.
const pictured = { terminals: [1770, 1025], board: [1605, 780], answer: [1500, 1050], publish: [1770, 932], plan: [1770, 1035], machines: [1554, 522], start: [1698, 960], sandbox: [1710, 810], usage: [1770, 1110] };
async function pictures(page, width) {
  const phone = isPhone(width);
  const { stills, shown, broken } = await page.evaluate(async phone => {
    const load = async src => { const i = new Image(); i.src = src; try { await i.decode(); return [src.split('/').pop(), i.naturalWidth, i.naturalHeight]; } catch { return [src, 0, 0]; } };
    const served = new DOMParser().parseFromString(await (await fetch('./')).text(), 'text/html'), { fragments, scenes } = await (await fetch('canvas/' + (phone ? 'narrow' : 'wide') + '.json')).json();
    const stills = await Promise.all([...served.querySelectorAll('.still')].flatMap(p => [p.querySelector('img'), p.querySelector('source')].map(async el => [...await load(el.getAttribute('src') ?? el.getAttribute('srcset')), +el.getAttribute('width'), +el.getAttribute('height'), p.querySelector('img').alt.length > 40])));
    const named = [...new Set(JSON.stringify([fragments, scenes]).match(/assets\/[\w/.-]+\.(?:webp|png|svg)/g))], shown = await Promise.all(named.map(load));
    await Promise.all([...document.images].map(i => { i.loading = 'eager'; return i.decode(); }));
    return { stills, shown, broken: [...document.images].filter(i => !i.naturalWidth).length };
  }, phone);
  assert.deepEqual(stills, stops.flatMap(([id]) => [[id + '.webp', ...pictured[id], ...pictured[id], true], [id + '-phone.webp', 896, 1280, 896, 1280, true]]), 'every stop’s pictures, at the sizes the page gives them');
  assert.ok(shown.length >= (phone ? 16 : 30), 'pictures on the board: ' + shown.length); assert.deepEqual(shown.filter(([, w, h]) => !(w > 60 && h > 20)), [], 'whole pictures'); assert.equal(broken, 0);
  // One page stands in several places by one picture: as a draft, as it was built, and as small as a stamp.
  const names = shown.map(([name]) => name); for (const name of ['app-empty-window.webp', 'app-empty-window-next.webp', 'app-empty-window-next-small.webp']) assert.ok(names.includes(name), name);
}

// When WebGL is unavailable the letter's still and the install controls stand, the words leave as they do in front of the
// glass, and the board comes in over the still on the way down.
async function flat(browser, url, width, height) {
  const phone = isPhone(width), nogl = await browser.newContext({viewport:{width,height}});
  await mockPlatform(nogl,'macOS'); await nogl.addInitScript(installClock); await nogl.addInitScript(installStory);
  await nogl.addInitScript(()=>{
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type,...args) {
      return type.includes('webgl') ? null : get.call(this,type,...args);
    };
  });
  const fallback = await nogl.newPage(), where = width + ' without WebGL';
  const faults = attachGuards(fallback,url);
  await fallback.goto(url);
  await fallback.waitForFunction(()=>document.documentElement.classList.contains('nogl') && window.A52Board,null,{polling:50});
  // The passage is laid out in whole pixels: the way begins where its real length says.
  const pin = await fallback.locator('#passage').evaluate(el => el.offsetHeight - innerHeight), start = -1 - (pin / height - .62) / story.LEG;
  close(pin, story.STILL * height, .51, where + ' the passage');      // offsetHeight is a whole number.
  const at = async screens => {
    const u = Math.min(0, start + Math.round(screens * height) / height / story.LEG);
    assert.notEqual(await fallback.evaluate(async ([y, u]) => { scrollTo({ top: y, behavior: 'instant' }); await motionClock.flush(); return story.until(() => Math.abs(A52Board.u - u) < .002, { most: 6000 }); }, [Math.round(screens * height), u]), null, where + ' at ' + screens);
    await fallback.evaluate(async () => { for (let i = 0; i < 90; i++) motionClock.step(17); await motionClock.settled(); });
    const now = await fallback.evaluate(() => ({ u: A52Board.u, gl: document.getElementById('gl').hidden, words: Number(getComputedStyle(hero).opacity), covered: document.documentElement.hasAttribute('data-covered'), table: Number(getComputedStyle(document.getElementById('table')).opacity) }));
    const f = story.way(now.u, start); assert.equal(now.gl, true, where); close(now.words, story.glass(f).words, 1e-5, where + ' the words at ' + screens);
    assert.equal(now.covered, now.u > -.98, where + ' the board comes in at ' + screens); close(now.table, now.covered ? story.smooth(-.98, -.62, now.u) : .001, .001, where + ' the board’s light at ' + screens);
  };
  await at(0); await still(fallback, phone); await reachable(fallback, where);
  await at(.07); await still(fallback, phone); await reachable(fallback, where + ' on the way');      // From here on the words go.
  await at(.15); assert.ok(await fallback.locator('#hero .copy').isVisible()); await at(.25); await at(.4); await at(.7); await at(1.3);
  assert.equal(await fallback.locator('#hero').isVisible(),false,'the words leave the first screen without WebGL too');
  assert.equal(await fallback.evaluate(() => story.light(A52Board.stops[0].box)), 1, where + ' the first stop stands');
  await at(0); await reachable(fallback, where + ', back at the top');
  assert.deepEqual(faults,[]);
  await nogl.close();
}

if (require.main === module) (async () => {
  if (!require('./render-site.cjs').fresh()) {
    const message = 'Review the site scenes against the UI, then run node scripts/render-site.cjs and commit the updated assets.';
    if (process.argv.includes('--fresh')) throw new Error(message);
    console.log('NOTE ' + message);
  } else console.log('PASS UI inputs and site assets match the stamp');
  if (!process.argv.includes('--stamp')) await exercise(pages);
})().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { exercise, pages };
