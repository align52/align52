// Installed before the workspace entry point. No text, addresses or request
// arguments survive a sample. Ordinals are local to this one window.
module.exports = function probe({ wire, first, term, names, diagnostic, tagged }) {
  if (top !== window) return;
  localStorage.setItem('align52.lastProject', first);
  const now = performance.now.bind(performance),
    raf = requestAnimationFrame.bind(window);
  const sleep = window.setTimeout.bind(window);
  const q = (s) => document.querySelector(s),
    all = (s) => Array.from(document.querySelectorAll(s));
  const view = (el) => el.getBoundingClientRect();
  const intersects = (a, b) =>
    a.width > 0 && a.height > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  const tile = '.pb-tile,.pb-mini',
    slot = '.pb-thumbnail';
  const ids = new Map(),
    id = (s) => {
      if (!ids.has(s)) ids.set(s, ids.size + 1);
      return ids.get(s);
    };
  const addr = (el) => id(el.dataset.boardKey || el.dataset.miniKey);
  const frame = () => new Promise((resolve) => raf(resolve));
  const delay = (ms) => new Promise((resolve) => sleep(resolve, ms));
  const callbacks = new Map(),
    pending = new Map(),
    streams = new Map(),
    encoder = new TextEncoder(),
    decoder = new TextDecoder();
  let fits,
    ws,
    serial = 0,
    channel,
    index = 0,
    ready = false,
    current,
    t0,
    last,
    stats,
    marks,
    calls,
    host,
    long,
    receiving = false,
    size;
  const inc = (key, n = 1) => (stats[key] = (stats[key] || 0) + n);
  const mark = (m) => {
    const key = current + '.' + m;
    const time = now();
    performance.mark('bench.' + key);
    if (ws?.readyState === 1) ws.send(key);
    marks[m] = { at: time - t0, counters: { ...stats } };
  };
  function begin(s) {
    current = s;
    fits = [];
    stats = {};
    calls = [];
    marks = {};
    host = {};
    long = [];
    t0 = last = now();
    mark('start');
  }
  begin('start');
  const nativeParse = JSON.parse,
    decode = TextDecoder.prototype.decode;
  TextDecoder.prototype.decode = function (input, options) {
    if (receiving) size = input.byteLength + 5;
    return decode.call(this, input, options);
  };
  JSON.parse = function (input, reviver) {
    const obj = nativeParse(input, reviver);
    if (receiving && obj?.t === 'reply') {
      const row = pending.get(obj.id);
      if (row) {
        row.done = now() - t0;
        row.rx = size;
        if (obj.err) row.error = obj.err.code;
        if (obj.ok?.bytes) row.payload = obj.ok.bytes.length;
        if (obj.ok?.transfer) {
          const {s,lengths} = obj.ok.transfer;
          row.payload = lengths.reduce((n, size) => n + size, 0);
          row.head = row.done;
          streams.set(s, row);
        }
        if (obj.ok?.pages) row.pages = obj.ok.pages.length;
        pending.delete(obj.id);
        if (!row.watch) last = now();
      }
    }
    if (receiving && obj?.t === 'close' && streams.has(obj.s)) {
      const row = streams.get(obj.s);
      streams.delete(obj.s);
      row.done = now() - t0;
      // The core packs consecutive files into 65527-byte frames. This
      // window grants only whole frames of credit, including on refill.
      row.rx += row.payload + 9 * Math.ceil(row.payload / 65527) + size;
      if (obj.why !== 'done') row.error = obj.why;
      last = now();
    }
    return obj;
  };
  function sent(data) {
    inc('tx', data.byteLength);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < data.length;) {
      const len = dv.getUint32(i, true) + 4;
      if (!data[i + 4]) {
        const c = nativeParse(decoder.decode(data.subarray(i + 5, i + len)));
        if (c.t === 'close' && streams.delete(c.s)) inc('cancels');
        if (c.t === 'call') {
          const a = c.args || {},
            row = { name: c.name, at: now() - t0, tx: len, ordinal: id(JSON.stringify([c.name, a])) };
          if (a.name && c.name.startsWith('pages.')) row.tile = id(a.name);
          if (a.file) row.asset = id(a.file);
          if (a.offset != null) row.offset = a.offset;
          if (a.since != null) row.watch = true;
          if (a.cursor) row.cursor = true;
          calls.push(row);
          pending.set(c.id, row);
          if (!row.watch) last = now();
        }
      }
      i += len;
    }
  }
  const receive = (message) => {
    inc('rx', message.byteLength);
    inc('deliveries');
    receiving = true;
    try {
      callbacks.get(channel)({ index: index++, message });
    } finally {
      receiving = false;
    }
  };
  function push(sets) {
    const raw = encoder.encode(JSON.stringify({ t: 'change', rev: __ws.records.rev + 1, sets }));
    const b = new Uint8Array(raw.length + 5);
    new DataView(b.buffer).setUint32(0, raw.length + 1, true);
    b.set(raw, 5);
    inc('synthetic', b.length);
    receive(b.buffer);
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'workspace' }, currentWebview: { label: 'workspace', windowLabel: 'workspace' } },
    transformCallback(fn) {
      callbacks.set(++serial, fn);
      return serial;
    },
    unregisterCallback(i) {
      callbacks.delete(i);
    },
    convertFileSrc: (p) => p,
    async invoke(cmd, args) {
      if (cmd === 'bridge_open' && !args.secondary) {
        channel = args.frames.id;
        if (tagged) callbacks.get(channel)({index:index++, message:{
          target:'00000000-0000-0000-0000-000000000000', generation:1, connection:1
        }});
        ws = new WebSocket(wire);
        ws.binaryType = 'arraybuffer';
        ws.onmessage = (e) => receive(e.data);
        ws.onerror = () => inc('wsError');
        ws.onclose = () => inc('wsClose');
        return new Promise((resolve) => {
          ws.onopen = () => resolve(null);
        });
      }
      if (cmd === 'bridge_received') {
        if (!args.valid || args.sequence % 8 || args.connection !== 1) throw Error('Invalid acknowledgement');
        inc('acks');
        return;
      }
      if (cmd === 'bridge_send') {
        sent(args);
        ws.send(args);
        return null;
      }
      if (cmd === 'bridge_host') {
        const { id, name, args: a } = nativeParse(args.frame);
        host[name] = (host[name] || 0) + 1;
        if (name === 'host.ready') ready = true;
        const ok =
          name === 'host.environments_list'
            ? { environments: [] }
            : name === 'host.sandbox_list'
              ? { sandboxes: [] }
              : name === 'host.sandbox_runtime'
                ? { runtime: null }
                : name === 'host.window' && a.do === 'out'
                  ? []
                  : null;
        return JSON.stringify({ t: 'reply', id, ok });
      }
      if (cmd === 'plugin:event|listen') return ++serial;
      if (cmd === 'plugin:window|is_focused') return true;
      if (cmd === 'plugin:app|version') return '4.1.0';
      return null;
    },
  };
  window.trackPreact = (options) => {
    const render = options.__r;
    options.__r = (v) => {
      const name = v.type.name || 'anonymous';
      inc('r.' + (names[name] || name));
      inc('renders');
      render?.(v);
    };
  };
  const supported = PerformanceObserver.supportedEntryTypes.includes('longtask');
  if (supported)
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        if (entry.startTime >= t0) {
          long.push({ at: entry.startTime - t0, duration: entry.duration });
          last = Math.max(last, entry.startTime + entry.duration);
        }
    }).observe({ type: 'longtask' });
  for (const key of ['ResizeObserver', 'IntersectionObserver', 'MutationObserver']) {
    const Original = window[key];
    // Our own DOM counter is installed with the native constructor below.
    window[key] = class extends Original {
      constructor(fn, opts) {
        super((entries, self) => {
          inc(key);
          inc(key + 'Entries', entries.length);
          fn(entries, self);
        }, opts);
      }
    };
  }
  if (diagnostic) {
    // The test itself uses the retained native sleep and frame functions.
    window.setTimeout = (cb, ms, ...args) =>
      typeof cb !== 'function'
        ? sleep(cb, ms, ...args)
        : sleep(
            function (...v) {
              inc('timeouts');
              return cb.apply(this, v);
            },
            ms,
            ...args,
          );
    window.requestAnimationFrame = (cb) =>
      raf((t) => {
        inc('animationFrames');
        cb(t);
      });
  }
  const interval = window.setInterval.bind(window);
  window.setInterval = (cb, ms, ...a) =>
    interval(
      (...v) => {
        inc('interval.' + ms);
        cb(...v);
      },
      ms,
      ...a,
    );
  const NativeMO = Object.getPrototypeOf(MutationObserver),
    NativeIO = Object.getPrototypeOf(IntersectionObserver);
  const seen = new WeakSet();
  const watch = new NativeMO((records) => {
    for (const r of records)
      for (const node of r.addedNodes) {
        if (seen.has(node)) continue;
        const walker = document.createTreeWalker(node);
        do {
          const n = walker.currentNode;
          if (seen.has(n)) continue;
          seen.add(n);
          inc('nodes');
          if (n.nodeType !== 1) continue;
          if (n.localName === 'iframe') inc('frames');
          if (n.localName === 'img') inc('images');
          if (n.classList.contains('pb-tile')) inc('tiles');
          if (n.classList.contains('pb-mini')) inc('minis');
          if (n.classList.contains('pb-thumbnail')) inc('slots');
        } while (walker.nextNode());
      }
  });
  watch.observe(document, { subtree: true, childList: true });
  function nodes(doc) {
    let count = 0;
    const w = (doc.ownerDocument || doc).createTreeWalker(doc);
    while (w.nextNode()) count++;
    return count;
  }
  function loaded(doc) {
    return !!doc?.querySelector('[data-page-ground]') && Array.from(doc.images).every((i) => i.complete);
  }
  document.addEventListener(
    'load',
    (e) => {
      if (e.target.localName !== 'iframe') return;
      const f = e.target,
        el = f.closest(tile);
      const fit = { at: now() - t0, tile: el ? addr(el) : null },
        tag = 'fit.' + current + '.' + fits.length;
      fits.push(fit);
      performance.mark(tag + '.in');
      f.addEventListener(
        'load',
        () => {
          performance.mark(tag + '.out');
          fit.done = now() - t0;
        },
        { once: true },
      );
      sleep(() => {
        if (!f.contentDocument) return;
        inc('frameNodes', nodes(f.contentDocument));
        inc('frameImages', f.contentDocument.images.length);
        inc('frameLoads');
        last = now();
      });
    },
    true,
  );
  // Expensive census runs after the end mark, never inside a gesture.
  function census() {
    const port = q('.pb-port'),
      bounds = port && view(port);
    const result = {
      dom: nodes(document),
      subDOM: 0,
      offDOM: 0,
      offSubDOM: 0,
      frames: all('iframe').length,
      images: 0,
      complete: 0,
      svg: 0,
      shadows: 0,
      filter: 0,
      blur: 0,
      backdrop: 0,
      tiles: [],
      projects: all('.ws:not(.scratch)').length,
      sessions: all('.row.s').length,
      zoom: Number(q('.board-plane')?.dataset.zoom) || 0,
    };
    for (const el of all(tile)) {
      const face = el.querySelector(slot),
        f = face.querySelector('iframe'),
        doc = f?.contentDocument;
      const off = !intersects(view(face), bounds);
      const n = nodes(el) + 1,
        sub = doc ? nodes(doc) : 0;
      if (off) {
        result.offDOM += n;
        result.offSubDOM += sub;
      }
      result.tiles.push({
        id: addr(el),
        mini: el.matches('.pb-mini'),
        off,
        still: loaded(doc),
        dom: n,
        sub,
        cssWidth: Math.round(view(face).width),
        layoutWidth: f?.clientWidth || 0,
        images: doc?.images.length || 0,
        pictures: Array.from(doc?.images || [], (i) => [
          i.naturalWidth,
          i.naturalHeight,
          Math.round((view(i).width * view(f).width) / f.clientWidth),
          Math.round((view(i).height * view(f).height) / f.clientHeight),
        ]),
      });
    }
    for (const doc of [
      document,
      ...all('iframe')
        .map((f) => f.contentDocument)
        .filter(Boolean),
    ]) {
      if (doc !== document) result.subDOM += nodes(doc);
      result.images += doc.images.length;
      result.complete += Array.from(doc.images).filter((i) => i.complete && i.naturalWidth).length;
      result.svg += doc.querySelectorAll('svg').length;
      for (const el of doc.querySelectorAll('body *')) {
        const css = doc.defaultView.getComputedStyle(el);
        if (css.boxShadow && css.boxShadow !== 'none') result.shadows++;
        if (css.filter && css.filter !== 'none') result.filter++;
        if (css.filter?.includes('blur(')) result.blur++;
        if (css.backdropFilter && css.backdropFilter !== 'none') result.backdrop++;
      }
    }
    return result;
  }
  function debug() {
    return {
      socket: ws?.readyState,
      channel,
      host,
      current,
      marks: Object.keys(marks),
      ready,
      ui: window.__ws?.ui.ready,
      view: window.__ws?.ui.view === first,
      term: !!window.__ws?.engines.get(term)?.attached,
      project: !!q('.project-tab'),
      sheet: !!q('.sheet'),
      error: !!window.__ws?.page.error,
      slots: all(slot).length,
      loaded: all(slot + ' iframe').filter((f) => loaded(f.contentDocument)).length,
      frames: all('iframe').length,
      calls: calls.slice(-8).map((c) => [c.name, !!c.done, c.error]),
      pending: [...pending.values()].map((r) => r.name),
      stats,
    };
  }
  const contentBusy = () =>
    streams.size > 0 || [...pending.values()].some((r) => !r.watch && /^(pages\.(content|list|cell)|usage\.read|settings\.project)$/.test(r.name));
  async function board() {
    // A parked board can be drawn before the asynchronous intersection
    // notification. Record the first opportunity with the same documents.
    if (current === 'warm' || current === 'close') {
      const old = all(slot + ' iframe').map(f => f.contentDocument);
      for (let turn = 1; turn <= 2; turn++) {
        await frame();
        const port = q('.pb-port');
        if (!port?.clientWidth) continue;
        const visible = all(slot).filter(el => intersects(view(el),view(port)));
        if (visible.length && visible.every(el => {
          const doc = el.querySelector('iframe')?.contentDocument;
          return old.includes(doc) && loaded(doc);
        })) {
          stats.residentFrame = turn;
          stats.residentAt = now() - t0;
          stats.residentCount = visible.length;
          break;
        }
      }
    }
    const set = new Set();
    do {
      await frame();
    } while (!q(slot));
    const observer = new NativeIO(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) set.add(entry.target);
          else set.delete(entry.target);
        if (set.size && !marks.first) mark('first');
      },
      { root: q('.pb-port') },
    );
    all(slot).forEach((s) => observer.observe(s));
    const drawn = () => set.size && Array.from(set).every((s) => s.isConnected && loaded(s.querySelector('iframe')?.contentDocument));
    for (;;) {
      await frame();
      if (!drawn()) continue;
      await frame();
      await frame();
      if (drawn()) break;
    }
    observer.disconnect();
    mark('visible');
    if (diagnostic === 'settle') {
      await window.awaitFinalImages();
      mark('images');
    }
    last = now();
    await quiet(500);
  }
  async function quiet(ms) {
    for (;;) {
      await delay(Math.max(20, Math.min(ms, ms - (now() - last))));
      if (!contentBusy() && now() - last >= ms) break;
    }
  }
  async function until(fn) {
    while (!fn()) await frame();
    await frame();
    await frame();
  }
  const settled = async (ms) => {
    mark('usable');
    await quiet(ms);
    await frame();
    // Bound the wait to finite transitions in the visible UI.
    const finite = document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations === 1);
    await Promise.race([Promise.allSettled(finite.map((a) => a.finished)), delay(550)]);
  };
  const currentTile = () =>
    all('.pb-tile')
      .find((el) => intersects(view(el.querySelector(slot)), view(q('.pb-port'))))
      .querySelector('.kit-tile');
  const choose = (n) => q('[data-workspace="' + n + '"] .row .name').click();
  const wheel = (dx, dy, zoom, x, y) =>
    q('.pb-port').dispatchEvent(
      new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaX: dx, deltaY: dy, ctrlKey: zoom, clientX: x, clientY: y }),
    );
  const projectTab = () => q('.project-tab .tab').click();
  const terminalTab = () => q('.tab[data-id="' + term + '"]').click();
  function finish() {
    mark('end');
    return { marks, calls, host, fits, long: supported ? long : null };
  }
  Object.assign(window, {
    bench: {
      census,
      debug,
      frame,
      delay,
      begin,
      mark,
      finish,
      board,
      quiet,
      until,
      push,
      choose,
      wheel,
      terminalTab,
      projectTab,
      currentTile,
      async run([name, arg]) {
        if (name !== 'start') begin(name);
        switch (name) {
          case 'start':
            await until(() => ready && window.__ws?.ui.ready && __ws.engines.get(term)?.attached && q('.project-tab'));
            mark('usable');
            await quiet(200);
            break;
          case 'cold':
          case 'warm':
            projectTab();
            await board();
            break;
          case 'second':
          case 'triple':
          case 'ten':
            choose(arg);
            await board();
            break;
          case 'leave':
            terminalTab();
            await until(() => !q(slot)?.getClientRects().length && __ws.engines.get(term)?.attached);
            await settled(240);
            break;
          case 'idle':
            await delay(arg);
            break;
          case 'select':
            currentTile().click();
            await until(() => q('.kit-tile[data-selected]'));
            await settled(180);
            break;
          case 'open':
            currentTile().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
            await until(() => loaded(q('.page-tab-view iframe')?.contentDocument));
            await settled(180);
            break;
          case 'close':
            q('.tabw.page-tab.on > button.x').click();
            await board();
            break;
          case 'new':
            q('.newt').click();
            await until(() => q('#session-sheet[open]'));
            await settled(240);
            break;
          case 'settings':
            __ws.command('settings');
            await until(() => q('.sheet'));
            await settled(300);
            break;
          case 'statistics':
            __ws.command('statistics');
            await until(() => q('.statistics'));
            await settled(400);
            break;
          case 'switch':
            choose(arg);
            await until(() => __ws.ui.view === arg && q('.pb-port') && calls.some((c) => c.name === 'pages.list' && c.pages === 0));
            await settled(240);
            break;
          case 'terminal': {
            const engine = __ws.engines.get(term),
              x = engine.term,
              base = engine.received;
            await new Promise((resolve) => {
              const sub = x.onWriteParsed(() => {
                const b = x.buffer.active;
                for (let i = 0; i < 3; i++)
                  if (
                    b
                      .getLine(b.baseY + b.cursorY - i)
                      ?.translateToString(true)
                      .includes('BENCHEND')
                  ) {
                    sub.dispose();
                    resolve();
                    break;
                  }
              });
              x.input('\r', true);
            });
            await frame();
            await frame();
            stats.streamBytes = engine.received - base;
            stats.gaps = engine.gaps;
            break;
          }
          case 'sessions':
          case 'single': {
            const rows = arg.slice(0, name === 'single' ? 1 : 6);
            for (let i = 0; i < (name === 'single' ? 1 : 3); i++) {
              mark('tick' + i);
              push([
                {
                  c: 'sessions',
                  put: rows.map((r) => ({
                    ...r,
                    rev: __ws.records.rev + 1,
                    state: (i + (name === 'single' ? 0 : 1)) % 2 ? 'idle' : 'working',
                  })),
                },
              ]);
              await delay(1000);
            }
            break;
          }
          default:
            throw Error('unknown action');
        }
        return finish();
      },
    },
  });
};
