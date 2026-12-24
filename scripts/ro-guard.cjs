// Names the size observer that resizes what is observed, instead of the browser's "ResizeObserver loop completed
// with undelivered notifications", which appears only when a slow machine delivers at an unlucky moment.
//
// Loaded before any check (NODE_OPTIONS in ci-pages.sh, and by check-browser.cjs). Every Playwright context the check
// opens gets a ResizeObserver that wraps each callback: it measures the layout size of every observed element before
// the callback and again once the callback and the microtasks it queued (a Preact redraw) are done. An observed
// element that changed size means the callback wrote layout during delivery. That is the error on a loaded machine,
// whatever the machine does here. The check then fails at its end with the callback's text and the element. A
// callback measures and defers what it writes (ui/src/frame.ts).
const path = require('node:path');

function detector() {
  if (window.__resizeGuard) return;
  window.__resizeGuard = true;
  const Native = window.ResizeObserver;
  const watching = new Set();
  // Elements first observed while a callback is running: the browser skips such an observation when the element is
  // not deeper in the page than the ones just delivered, and reports the same error.
  const added = new Set();
  let delivering = 0;
  const label = (t) => {
    const data = [...(t.attributes || [])].filter((a) => a.name.startsWith('data-') || a.name === 'id').map((a) => `${a.name}=${a.value.slice(0, 40)}`);
    const cls = String(t.className && t.className.baseVal !== undefined ? t.className.baseVal : t.className || '').trim().slice(0, 60);
    return `${(t.tagName || t.nodeName).toLowerCase()}${cls ? '.' + cls.replace(/\s+/g, '.') : ''}${data.length ? '[' + data.join(' ') + ']' : ''}`;
  };
  // Layout sizes: untransformed, so a board's camera zoom is not a resize.
  const sizes = () => {
    const all = new Map();
    for (const o of watching) for (const t of o.targets) {
      if (!t.isConnected || all.has(t)) continue;
      const css = getComputedStyle(t);
      all.set(t, [parseFloat(css.width) || 0, parseFloat(css.height) || 0, t.clientWidth, t.clientHeight]);
    }
    return all;
  };
  window.ResizeObserver = class {
    constructor(callback) {
      this.targets = new Set();
      const text = String(callback).replace(/\s+/g, ' ').slice(0, 140);
      let first = true;
      this.native = new Native((entries) => {
        // ALIGN52_RO_SEEN: which observers a check reaches.
        if (first && window.__resizeGuardSeen) { first = false; window.__resizeGuardSeen(text); }
        const before = sizes();
        delivering++;
        const settled = () => {
          if (--delivering === 0) {
            for (const t of added) {
              if (t.isConnected && (t.clientWidth || t.clientHeight || t.getClientRects().length)) {
                window.__resizeGuardFound({ callback: text, target: label(t), before: 'not yet observed', after: 'observed during delivery', url: location.pathname + location.search });
              }
            }
            added.clear();
          }
          const after = sizes();
          for (const [t, was] of before) {
            const now = after.get(t);
            if (!now || !now.some((v, i) => Math.abs(v - was[i]) > 0.01)) continue;
            window.__resizeGuardFound({ callback: text, target: label(t), before: was.slice(0, 2), after: now.slice(0, 2), url: location.pathname + location.search });
          }
        };
        // The microtasks of a redraw queue their own; three turns cover a layout effect that redraws once more.
        queueMicrotask(() => queueMicrotask(() => queueMicrotask(settled)));
        // A check can also watch writes that leave the same final size.
        // Keep the original callback (and its source in failure reports).
        const finish = window.__resizeGuardInspect?.(entries);
        try { return callback.call(this, entries, this); }
        finally { finish?.(); }
      });
    }
    observe(target, options) { if (delivering && !this.targets.has(target)) added.add(target); this.targets.add(target); watching.add(this); return this.native.observe(target, options); }
    unobserve(target) { this.targets.delete(target); return this.native.unobserve(target); }
    disconnect() { this.targets.clear(); watching.delete(this); return this.native.disconnect(); }
  };
}

const found = [];
const seen = new WeakSet();
const reached = process.env.ALIGN52_RO_SEEN;
async function guard(context) {
  if (seen.has(context)) return context;
  seen.add(context);
  await context.exposeBinding('__resizeGuardFound', (_source, record) => {
    found.push(record);
    if (found.length <= 12) console.error('A ResizeObserver callback resized an observed element during delivery:', JSON.stringify(record));
  });
  if (reached) await context.exposeBinding('__resizeGuardSeen', (_source, text) => require('node:fs').appendFileSync(reached, `${path.basename(process.argv[1] || '')}\t${text}\n`));
  await context.addInitScript(detector);
  return context;
}

if (!global.__resizeGuard) {
  global.__resizeGuard = true;
  let playwright;
  try {
    playwright = require(require.resolve('playwright', { paths: [path.join(__dirname, '..')] }));
  } catch {
    return; // A process without the browsers has no pages to guard.
  }
  for (const type of [playwright.chromium, playwright.webkit]) {
    const launch = type.launch.bind(type);
    type.launch = async (...args) => {
      const browser = await launch(...args);
      const newContext = browser.newContext.bind(browser), newPage = browser.newPage.bind(browser);
      browser.newContext = async (...options) => guard(await newContext(...options));
      browser.newPage = async (...options) => {
        const page = await newPage(...options);
        await guard(page.context());
        return page;
      };
      return browser;
    };
  }
  process.on('exit', () => {
    if (!found.length) return;
    console.error(`${found.length} size observer writes resized an observed element; see ui/src/frame.ts.`);
    process.exitCode = 1;
  });
}
