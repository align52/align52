// Exercise the published files at the site root in Chromium and WebKit. --stamp needs neither a build nor a browser.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createServer } = require('node:http');
const root = path.resolve(process.env.ALIGN52_PAGES || path.join(__dirname, '../build/pages'));
const prefix = '/';
const screens = [[1440,900], [1024,768], [390,844]];
const heroTitle = 'You can see what your agents will build.';
const stopHeadings = [
  'You catch a wrong turn before an agent builds it.',
  'Claude Code, Codex and three more agents work from one picture of your project.',
  'Your agent knows which page you mean, without you explaining it.',
  'You know what every agent cost you this week.',
];
const supportedAgents = ['Claude Code','Codex','Antigravity','OpenCode','Pi'];
const release = 'https://github.com/align52/align52/releases/latest/download/';
const mac = ['Mac', release + 'Align52_aarch64.dmg', 'curl -fsSL https://align52.com/install.sh | sh'];
const win = ['Windows', release + 'Align52_x64-setup.exe', 'irm https://align52.com/install.ps1 | iex'];
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.txt': 'text/plain', '.woff2': 'font/woff2' };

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
      const browser = await engine.launch(opts);
      try {
        const save = async (page, name, options = {}) => {
          if (shots) await page.screenshot({ ...options, path: path.join(shots, engine.name() + '-' + name + '.png') });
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
      const originalBoxes = await linkBoxes();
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
      for (const table of await page.locator('.table-wrap').all()) {
        const measured = await table.evaluate(frame => {
          const cells = [...frame.querySelectorAll('td,th')];
          frame.scrollLeft = frame.scrollWidth;
          const reachedEnd = Math.abs(frame.scrollWidth-frame.clientWidth-frame.scrollLeft) < 2;
          frame.scrollLeft = 0;
          return cells.every(cell => getComputedStyle(cell).whiteSpace==='nowrap') && reachedEnd;
        });
        assert.ok(measured, width+' px guide table keeps its cells on one line and scrolls inside its frame');
      }
      await save(page, 'docs-' + width);

      // At this height the two adjacent sections can each occupy half of
      // the reading area. Cross the halfway point in both directions.
      await page.setViewportSize({width, height:420});
      // Resizing intentionally snaps the guide mark. Let intrinsic-size observations
      // and their scheduled layout update finish before testing scroll-only travel.
      await page.evaluate(async () => {
        for (const img of document.images) img.loading = 'eager';
        await Promise.all([...document.images].map(img => img.decode()));
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      });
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

async function pages(browser, url, save) {
  const context = await browser.newContext({deviceScaleFactor:2});
  const page = await context.newPage();
  const errors = attachGuards(page, url);

  // 1. Responsive layout, hero content, install links, and zero overflow across desktop & phone widths.
  for (const [width, height] of [...screens, [320, 680], [520, 700], [860, 900], [1180, 720]]) {
    await page.setViewportSize({ width, height });
    await page.goto(url);
    assert.equal(await page.evaluate(() => scrollY), 0, width + ' starts at top');
    assert.equal(await page.locator('h1').textContent(), heroTitle);
    assert.equal(await page.locator('#line').textContent(), mac[2]);
    assert.equal(await page.locator('#primary-download').getAttribute('href'),mac[1]);
    assert.equal(await page.locator('#other-download').getAttribute('href'),win[1]);
    assert.equal(await page.locator('footer .local').innerText(),'Align52 is free, and your pages stay in your project.');
    assert.deepEqual(await page.locator('main h2').allTextContents(),stopHeadings);
    assert.deepEqual(await page.locator('.agents:not([aria-hidden]) li').allTextContents(),supportedAgents);
    for (const item of ['#primary-download','.alternates','.copy']) {
      const box = await page.locator(item).boundingBox();
      assert.ok(box && box.y > 0 && box.y + box.height <= height,`${width}: ${item} on first screen`);
    }
    assert.deepEqual(await page.locator('footer nav a').evaluateAll(as => as.map(a => [a.textContent, a.getAttribute('href')])), [
      ['Guide', 'docs/'],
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
    if (screens.some(s => s[0] === width)) {
      await save(page, 'first-' + width);
      await page.locator('img').evaluateAll(imgs=>Promise.all(imgs.map(img=>{img.loading='eager';return img.decode();})));
      await save(page,'full-'+width,{fullPage:true,animations:'disabled'});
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
    const text = await page.locator('body').innerText();
    assert.doesNotMatch(text, /typed plan|stages|challenges|packages|document view|list view|Activity view|Session history|review[- ]first|Homebrew|Sparkle|Gemini CLI|Copilot CLI|!/i);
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
    for (const href of new Set(await page.locator('a[href]').evaluateAll(links => links.map(a => a.href)))) {
      if (!href.startsWith(url)) continue;
      const ref = new URL(href);
      const response = await page.request.get(href);
      assert.equal(response.status(), 200, href);
      if (ref.hash) assert.ok((await response.text()).includes('id="' + ref.hash.slice(1) + '"'), href);
    }
  }

  for (const name of ['install.sh', 'install.ps1']) {
    const source = await fs.readFile(path.resolve(__dirname, '../site', name));
    for (const served of [name, name + '.txt']) assert.ok((await (await page.request.get(url + served)).body()).equals(source), served);
  }
  assert.equal((await page.request.get(url + 'appcast.xml')).status(), 404);

  await page.goto(url);
  const brand = await page.locator('#brand').boundingBox();
  await page.locator('#brand').hover();
  assertBoxStable('brand on hover',brand,await page.locator('#brand').boundingBox());
  assert.deepEqual(errors, []);
  await context.close();

  await guide(browser, url, save);

  // 4. Platform install line switching and Copy button (clipboard + selection fallback) on Mac and Windows UAs.
  for (const primary of [mac, win]) {
    const copy = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce',
      userAgent: primary === win ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' : 'Mozilla/5.0 (Macintosh)' });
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
    const p = await copy.newPage();
    const copyErrors = attachGuards(p, url);
    await p.goto(url);
    assert.equal(await p.locator('#line').textContent(), primary[2]);
    assert.equal(await p.locator('#primary-download').getAttribute('href'),primary[1]);
    const heroCopy = p.locator('#hero .copy');
    await heroCopy.click();
    await p.waitForFunction(() => document.querySelector('#hero .copy span').textContent === 'Copied');
    if (systemClipboard) assert.equal(await p.evaluate(() => navigator.clipboard.readText()), primary[2]);
    else assert.deepEqual(await p.evaluate(() => window.copyWrites), [primary[2]]);
    await p.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined }));
    await heroCopy.click();
    await p.waitForFunction(() => document.querySelector('#hero .copy span').textContent === 'Selected');
    assert.equal(await p.evaluate(() => getSelection().toString()), primary[2]);
    assert.deepEqual(copyErrors, []);
    await copy.close();
  }

  // Reduced motion and no-JS keep the identity and the complete story visible.
  for (const javaScriptEnabled of [true,false]) {
    const ctx = await browser.newContext({viewport:{width:1440,height:900},reducedMotion:'reduce',javaScriptEnabled});
    const fallback = await ctx.newPage();
    const faults = attachGuards(fallback,url);
    await fallback.goto(url);
    await fallback.evaluate(()=>scrollTo(0,200));
    assert.equal(await fallback.locator('#gl').isVisible(),false);
    assert.match(await fallback.locator('#stage').evaluate(el=>getComputedStyle(el).backgroundImage),/hero-still\.webp/);
    assert.ok(!(await fallback.locator('script[src="engine.js"]').count()));
    assert.equal(await fallback.locator('h1').innerText(),heroTitle);
    assert.equal(await fallback.locator('#line').innerText(),mac[2]);
    if (!javaScriptEnabled) assert.ok(await fallback.locator('#server-example').isVisible());
    assert.deepEqual(faults,[]);
    await ctx.close();
  }
  // When WebGL is unavailable the install command and the resting ribbon still work.
  const nogl = await browser.newContext({viewport:{width:1440,height:900}});
  await nogl.addInitScript(()=>{
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(type,...args) {
      return type.includes('webgl') ? null : get.call(this,type,...args);
    };
  });
  const fallback = await nogl.newPage();
  const faults = attachGuards(fallback,url);
  await fallback.goto(url); await fallback.evaluate(()=>scrollTo(0,130));
  await fallback.waitForFunction(()=>typeof window.A52Engine==='function');
  assert.equal(await fallback.locator('#gl').isVisible(),false);
  assert.ok(await fallback.locator('.copy').isVisible());
  assert.deepEqual(faults,[]);
  await nogl.close();
}

if (require.main === module) (async () => {
  if (!require('./render-site.cjs').fresh()) {
    const message = 'Run the UI build and scripts/render-site.cjs on a Mac to refresh the guide pictures and tokens.';
    if (process.argv.includes('--fresh')) throw new Error(message);
    console.log('NOTE ' + message);
  } else console.log('PASS tokens and guide pictures match the stamp');
  if (!process.argv.includes('--stamp')) await exercise(pages);
})().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { exercise, pages };
