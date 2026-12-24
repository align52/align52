// The page on a phone: one window of the app, in the app's own narrow layout, that stays on the screen. Scrolling says
// which chapter it is in; each chapter is a short scene with a clock of its own. Between two chapters the window goes
// from one state to the next: parts both states show travel, and where one thing becomes another its cells do.
// How a change looks is a function of `q` alone (0: the chapter above, 1: the one below), so it runs backward as well.
(async () => {
  'use strict';
  const small = matchMedia('(max-width: 999px)');
  if (!small.matches) return;
  const { load, breath, surface, tides, Scene, clamp, mix, smooth, glide } = window.A52Scene, { read, learn, threshold } = window.A52Cells;
  const $ = (id) => document.getElementById(id), root = document.documentElement, hero = window.A52Hero;
  const table = $('table'), view = $('view'), world = $('world'), track = $('track'), passage = $('passage'), footer = $('end');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  try { await load('narrow'); } catch { return; }        // The still pictures in the page stay.
  small.addEventListener('change', () => location.reload());

  const WIDE = 448, HIGH = 640, NAV = 60, HERO_NAV = 64, CELL = 3, ADDRESS = 'app/empty-window';
  // What stands below the tabs of a pane: a terminal, the board, a page or a New tab.
  const names = ['terminals', 'board', 'answer', 'publish', 'plan', 'machines', 'start', 'sandbox', 'usage'], LAST = names.length - 1, END = LAST + 1;
  const make = (cls, into) => { const el = document.createElement('div'); el.className = cls; into?.append(el); return el; };
  root.classList.add('live', 'phone'); root.classList.toggle('flat', reduce.matches);
  const frame = make('phone-frame', view), pane = make('phone-window', frame); frame.inert = true;
  const hit = make('hit', view);           // Takes the tap that plays a chapter again, once the glass has given the window free.
  const ground = window.A52Ground($('ground')), cells = window.A52Cells($('cells'), CELL);
  table.classList.toggle('plain', !ground);

  // ── The scenes, in the app's own states.
  const wait = (s, ms) => s.wait(ms);
  const press = async (s, what, fx, fy) => { await s.move(what, fx, fy); await s.press(); };
  // The picture of a part, for a flight. The window stands still while a part is read.
  const take = (parts, how = {}) => read(parts, CELL, table.getBoundingClientRect(), { clip: how.free ? undefined : frame.getBoundingClientRect(), ...how });
  const fly = (from, to, how) => cells?.flight(from, to, { flat: true, bend: 26, ...how });
  const tile = (s) => s.box.querySelector(`[data-board-key="${ADDRESS}"]`);

  // A shell is dropped below the agent, the divider goes down, and the window's third session is a tab away.
  async function terminals(s) {
    s.session('report');
    await wait(s, 700); await s.appear([330, 330]);
    await s.move('=zsh'); await s.press(); s.to('over-below');
    const zone = s.find('.drop'), ghost = s.find('.drag-ghost'), from = s.at, to = [224, 540];
    zone.style.visibility = 'hidden';
    s.follow = (x, y) => { ghost.style.left = x + 12 + 'px'; ghost.style.top = y + 12 + 'px'; zone.style.visibility = y > 360 ? 'visible' : 'hidden'; };
    await s.tween(720, (e, t) => s.place([mix(from[0], to[0], smooth(0, .92, t)), mix(from[1], to[1], smooth(.1, 1, t))]), (t) => t);
    await wait(s, 260); s.follow = null; s.to('below');
    await wait(s, 380);
    // The divider is taken and drawn down until the agent has its whole screen again.
    const panes = () => [...s.box.querySelectorAll('.pane')], line = () => s.find('.divider');
    await s.move([300, line().offsetTop + 3]); await s.press();
    const tall = panes().map((p) => p.getAttribute('style')), start = line().offsetTop, end = 476;
    await s.tween(620, (e) => { const y = mix(start, end, e); divide(s, y); s.place([300, y + 3]); });
    s.to('sized'); panes().forEach((p) => { p.style.flex = ''; }); void tall;
    s.session('shell52'); await wait(s, 2600);
    await press(s, '=Lap rule'); s.to('codex'); s.session('rule'); await s.leave(); await wait(s, 3600);
  }
  // Both panes share the column below the head; the divider stands between them.
  const divide = (s, y) => { const [a, b] = s.box.querySelectorAll('.pane'), top = 38; a.style.flex = `0 0 ${y - top + 3.5 - 4}px`; b.style.flex = '1 1 0'; };

  // The board's tab goes with one key. The agent draws a page; the key in the head lights and brings the board back.
  async function board(s) {
    s.session('report');
    await wait(s, 700); await s.chord('⌘', 'U'); s.to('board');
    await wait(s, 1100); await s.chord('⌘', 'U'); s.to('hidden');
    await wait(s, 1100); s.to('arrived');
    await wait(s, 900); await s.appear([250, 300]); await s.move('.board-key'); await wait(s, 120); await s.press();
    const said = take(s.find('.xterm-rows'), { lift: 1.5 }); s.to('shown'); s.leave();
    await s.cells(fly(said, take(tile(s)), { bend: 40, stay: true, along: [.2, 1] }), tile(s), 1050);
    await wait(s, 1300);
  }

  async function answer(s) {
    const row = (i) => s.spot(s.box.querySelectorAll('.person-part')[i], .82, .5), own = 'only while a folder is over the window';
    await wait(s, 500); await s.appear([200, 560]);
    await s.move(row(0)); s.to('over-held'); await press(s, '=Want'); s.to('held');
    await s.move(row(1)); s.to('over-drop'); await press(s, '=Want'); s.to('drop');
    await wait(s, 120); await press(s, '=Add remark'); s.to('remark');
    await wait(s, 140); s.to('remark-typed'); s.pointer.style.opacity = 0;
    await s.type([...s.box.querySelectorAll('[data-value]')].find((el) => el.textContent.includes('only while')) ?? '[data-value]', own, 40);
    s.pointer.style.opacity = 1; await press(s, '=Save remark'); s.to('over-resume');
    await press(s, '=Discard'); s.to('answered');
    await wait(s, 160); await press(s, '=Send to agent'); s.to('compose');
    await wait(s, 950); await press(s, '=Send to Claude Code');
    const asked = take(s.find('.kit-compose'), { lift: 1.3 }), tab = () => [...s.box.querySelectorAll('.tab')].at(-1), sheet = () => s.find('.person-still, .page-document, .page-tab-view');
    s.to('sent'); s.leave();
    await s.cells(fly(asked, take(tab(), { lift: 2 }), { along: [.2, 1], leave: .06 }), null, 720);
    await wait(s, 420);
    const from = take(tab(), { lift: 2 }), old = sheet();
    s.tween(200, (e) => { old.style.opacity = 1 - e; }); await wait(s, 200); s.to('next');
    await s.cells(fly(from, take(sheet()), { bend: 40, spread: .6, stay: false, along: [.3, 1] }), sheet(), 1050);
    await wait(s, 1000);
  }

  async function publish(s) {
    await wait(s, 500); await s.appear([300, 420]); await s.move('=Publish to docs/align52/'); await wait(s, 140); await s.press();
    s.to('published'); await wait(s, 1700);
    await press(s, '=Project');
    const page = take(s.find('.page-tab-view')); s.to('stamped'); s.leave();
    await s.cells(fly(page, take(tile(s)), { zoom: true, bend: 30 }), tile(s), 950);
    await wait(s, 1300);
  }

  // The board seen from further back: a page is found by a word, and every page stands in a row.
  async function plan(s) {
    await wait(s, 800); await s.appear([300, 420]); await press(s, '.pb-find-key'); s.to('finder');
    await wait(s, 380); s.pointer.style.opacity = 0; s.to('typed'); await s.type('.pb-find .kit-field', 'window', 70);
    await wait(s, 700);
    const near = shot(s.box.querySelector('.board-plane')); s.to('found');
    await zoom(s, near, 820); await wait(s, 1300);
    s.pointer.style.opacity = 1; await press(s, '=List');
    const was = pictures(s.box); s.to('list'); s.leave();
    await carry(s, was, 760); await wait(s, 1600);
  }
  // Where the board's plane stands, seen from the found page.
  const shot = (plane) => { const at = plane.querySelector(`[data-board-key="${ADDRESS}"]`), b = pane.getBoundingClientRect(), r = at.getBoundingClientRect(), k = b.width / WIDE; return { x: (r.x - b.x) / k, y: (r.y - b.y) / k, w: r.width / k }; };
  // The plane keeps the place the app gave it; what is added holds one of its pages at `x`, `y`, `m` times as large.
  function hold(plane, page, x, y, m) {
    const own = plane.own ??= new DOMMatrixReadOnly(getComputedStyle(plane).transform), px = page.px ??= plane.at[0], py = page.py ??= plane.at[1];
    plane.style.transformOrigin = '0 0';
    plane.style.translate = `${x - (page.x - px) * m - (px - own.e) - own.e * m}px ${y - (page.y - py) * m - (py - own.f) - own.f * m}px`; plane.style.scale = m;
  }
  const still = (plane) => { const o = pane.getBoundingClientRect(), r = plane.getBoundingClientRect(), z = o.width / WIDE; plane.at = [(r.x - o.x) / z, (r.y - o.y) / z]; return shot(plane); };
  const free = (plane) => { plane.style.translate = plane.style.scale = plane.style.transformOrigin = ''; delete plane.own; delete plane.at; };
  async function zoom(s, was, ms) {
    const plane = s.box.querySelector('.board-plane'), is = still(plane), k = was.w / is.w;
    await s.tween(ms, (e) => hold(plane, is, mix(was.x, is.x, e), mix(was.y, is.y, e), Math.exp(mix(Math.log(k), 0, e))));
    free(plane);
  }
  // The same pages in another arrangement: every picture goes to its new place.
  function pictures(box) {
    const o = pane.getBoundingClientRect(), k = o.width / WIDE, all = new Map();
    for (const el of box.querySelectorAll('[data-k^="thumb:"]')) { const r = el.getBoundingClientRect(), img = el.querySelector('img'); if (r.width && img && !all.has(el.dataset.k)) all.set(el.dataset.k, { x: (r.x - o.x) / k, y: (r.y - o.y) / k, w: r.width / k, h: r.height / k, src: img.getAttribute('src'), el }); }
    return all;
  }
  async function carry(s, was, ms) {
    const is = pictures(s.box), layer = make('carried', s.box), moves = [], rows = [...s.box.querySelectorAll('[data-list-entry]')];
    for (const [key, to] of is) {
      const from = was.get(key); if (!from || to.y > HIGH) continue;
      const img = document.createElement('img'); img.src = from.src; img.alt = ''; img.style.cssText = `width:${from.w}px;height:${from.h}px`; layer.append(img); to.el.style.opacity = 0;
      moves.push({ img, from, to });
    }
    await s.tween(ms, (e, t) => {
      moves.forEach(({ img, from, to }, i) => { const p = glide(clamp(t * 1.4 - i * .05)); img.style.transform = `translate(${mix(from.x, to.x, p)}px,${mix(from.y, to.y, p)}px) scale(${mix(1, to.w / from.w, p)},${mix(1, to.h / from.h, p)})`; });
      rows.forEach((r, i) => { r.style.opacity = smooth(.4, .8, clamp(t * 1.3 - i * .04)); });
    }, (t) => t);
    layer.remove(); for (const { to } of moves) to.el.style.opacity = ''; for (const r of rows) r.style.opacity = '';
  }

  async function machines(s) {
    const cards = [...s.box.querySelectorAll('.pm-card[data-machine]:not(.pm-board)')], lines = [...s.box.querySelectorAll('.pm-plane > svg path')], middle = s.box.querySelector('.pm-board');
    const whole = (line) => { line.removeAttribute('pathLength'); line.style.strokeDasharray = line.style.strokeDashoffset = ''; };
    await Promise.all(cards.map(async (card, i) => {
      await wait(s, 120 + i * 240);
      const line = lines[i], dy = Math.sign(card.offsetTop - middle.offsetTop) * 40;
      if (line) s.tween(420, (e) => { line.style.strokeDashoffset = 1 - e; }).then(() => whole(line));
      await wait(s, 200);
      await s.tween(520, (e) => { card.style.opacity = clamp(e * 1.5); card.style.transform = `translateY(${-dy * (1 - e)}px) scale(${.94 + .06 * e})`; }, (t) => 1 - Math.pow(1 - t, 3));
    }));
    for (const m of cards.flatMap((c) => [...c.querySelectorAll('.pm-sessions > span')])) { s.tween(300, (e) => { m.style.opacity = e; m.style.transform = `scale(${.4 + .6 * e})`; }); await wait(s, 130); }
    await wait(s, 1300); s.to('cut'); await wait(s, 2000); s.to('back'); await wait(s, 900);
  }
  machines.first = (s) => {
    s.box.querySelectorAll('.pm-card:not(.pm-board),.pm-sessions > span').forEach((el) => { el.style.opacity = 0; });
    s.box.querySelectorAll('.pm-plane > svg path').forEach((p) => { p.setAttribute('pathLength', 1); p.style.strokeDasharray = p.style.strokeDashoffset = 1; });
  };

  async function start(s) {
    const field = () => [...s.box.querySelectorAll('[data-value]')].find((el) => el.textContent.length > 20);
    s.session('report');
    await wait(s, 800); await s.chord('⌘', 'J'); s.to('devbox'); s.session('tests52');
    await wait(s, 2300); await s.appear([330, 380]); await press(s, '.newt, .bar-r .kit-key:last-child'); s.to('new');
    await wait(s, 420); await press(s, '.draft-tuning button'); s.to('agents');
    await wait(s, 300); await press(s, '=Codex'); s.to('codex');
    await wait(s, 240); s.pointer.style.opacity = 0; s.to('asked'); await s.type(field(), field().textContent, 26);
    s.pointer.style.opacity = 1; await wait(s, 140); await press(s, '.start-slot button');
    const floor = take(s.find('.tide'), { lift: 1 }); s.to('started'); s.session('rule'); s.leave();
    const rows = s.find('.xterm-rows');
    await s.cells(fly(floor, take(rows, { lift: 2 }), { bend: 40, along: [1, -.6], enter: .02 }), rows, 1050);
    await wait(s, 3400);
  }

  async function sandbox(s) {
    await wait(s, 700); s.to('asked');
    await s.type([...s.box.querySelectorAll('[data-value]')].find((el) => el.textContent.startsWith('Which')), 'Which laps in laps.txt does timer.js flag as slower, and by how much?', 27);
    // What the sandbox is made from shows while the hand is on the deck.
    s.touch('.sandbox-deck'); await s.appear([230, 560]); await press(s, '.sb-image-chip'); s.to('image');
    await wait(s, 700); await press(s, '=node:22'); s.to('chosen');
    await wait(s, 240); await press(s, '.sandbox-start'); s.to('making'); s.leave();
    await wait(s, 1300); s.to('starting'); await wait(s, 1000);
    const flight = fly(take(s.find('.sandbox-deck'), { lift: 2 }), wall(), { bend: 40, along: [1, .2], most: 6000 });
    s.to('inside'); s.session('laps');
    if (flight) { s.wall = { flight, p: 0, keep: true }; await s.tween(1300, (e, t) => { s.wall.p = Math.min(1, .001 + t); }, (t) => t); }
    await wait(s, 2400);
  }
  // The cells around the window's edge, dense at the window and thinner outward.
  sandbox.stand = (s) => { const w = wall(), flight = fly(w, w); if (flight) s.wall = { flight, p: 1, keep: true }; };
  function wall() {
    const o = table.getBoundingClientRect(), r = frame.getBoundingClientRect(), near = 3, deep = 11, x = [], y = [], c = [], L = r.x - o.x, T = r.y - o.y, w = r.width, h = Math.min(r.height, H - T - 2);
    for (let j = Math.floor((T - 20) / CELL); j * CELL < T + h + 20; j++) for (let i = 0; i * CELL < W; i++) {
      const px = (i + .5) * CELL - L, py = (j + .5) * CELL - T, d = Math.hypot(Math.max(8 - px, px - w + 8, 0), Math.max(8 - py, py - h + 8, 0)) - 8, thin = (d - near) / deep;
      if (d < near || thin > 1 || threshold(i, j) > .97 - .9 * thin) continue;
      x.push(L + px); y.push(T + py); c.push(29 + 36 * (1 - thin), 120 + 60 * (1 - thin), 237);
    }
    return { x, y, c, n: x.length };
  }

  async function usage(s) {
    const tab = s.box.querySelector('.st-tab'), roll = s.box.querySelector('.roll');
    tab.setAttribute('data-enter', ''); await wait(s, 2000); tab.removeAttribute('data-enter');
    const chart = s.box.querySelector('.st-tokens'), far = Math.max(0, chart.offsetTop + chart.offsetHeight + 20 - roll.parentNode.clientHeight), stopAt = s.box.querySelector('.st-running, .st-run-pn')?.offsetTop ?? far * .5;
    await s.tween(1100, (e) => { roll.style.transform = `translateY(${-Math.min(stopAt - 12, far) * e}px)`; }); await wait(s, 1300);
    await s.tween(1100, (e) => { roll.style.transform = `translateY(${-mix(Math.min(stopAt - 12, far), far, e)}px)`; }); await wait(s, 1500);
    await s.tween(1100, (e) => { roll.style.transform = e === 1 ? '' : `translateY(${-far * (1 - e)}px)`; }); await wait(s, 400);
  }
  usage.first = usage.last = (s) => { s.box.querySelector('.roll').style.transform = ''; s.box.querySelector('.st-tab').removeAttribute('data-enter'); };

  // ── The window's chapters.
  const PARTS = { terminals: ['window', terminals], board: ['claude', board], answer: ['answer', answer], publish: ['publish', publish], plan: ['plan', plan], machines: ['map', machines], start: ['start', start], sandbox: ['sandbox', sandbox], usage: ['figures', usage] };
  const stops = [];
  for (const [index, name] of names.entries()) {
    const section = $(name), [key, act] = PARTS[name], box = surface(key);
    section.querySelector('.still')?.remove(); box.classList.add('state'); pane.append(box);
    // The statistics stand in the window the app shows them in.
    if (name === 'usage') { const from = surface('usage'), roll = make('roll'), hold = make('readings'); roll.append(...from.childNodes); hold.append(roll); box.classList.add('thing-usage'); box.querySelector('.statistics').replaceChildren(hold); }
    stops.push({ name, index, section, box, title: section.querySelector(':scope > h2'), scene: new Scene(name, box, act, key) });
    await breath();
  }
  const blank = surface('empty'); blank.classList.add('state'); blank.querySelector('.new-composer').remove(); blank.querySelector('.tide').replaceChildren(); pane.append(blank);
  stops.push({ name: 'end', index: END, section: footer, box: blank, title: null, scene: { mode: 'rest', time: 0, air: [], wall: null, rewind() {}, finish() {}, play() {}, tick: () => false, clear() {} } });
  for (const { box } of stops) { tides(box); box.style.visibility = 'hidden'; }
  for (const { scene } of stops) { scene.finish(); await breath(); }
  const sea = window.A52Tide.sea(footer.querySelector('.tide canvas')), shore = footer.querySelector('.tide canvas'), lastly = footer.querySelector('.last');

  // ── The board behind the first screen's glass: the window of every chapter, side by side on the ground. The camera comes
  // down on the first of them, and that one is the window that stays (hero-e.js knows the way, and hands over at COVER).
  const PLACES = { terminals: [270, 0], board: [808, 0], answer: [1346, 0], plan: [780, 1000], publish: [1318, 1000], usage: [0, 2090], sandbox: [538, 2090], start: [1076, 2090], machines: [1614, 2090] };
  const crowd = make('phone-crowd'), veil = make('phone-card veil'), HOME = PLACES.terminals; pane.before(crowd); pane.after(veil);
  const picture = (el, file) => { const c = document.createElement('canvas'), i = new Image(); i.src = `assets/stops/${file}-phone.webp`; el.append(c); el.fill = () => { if (el.full || !i.complete || !i.naturalWidth) return; c.width = i.naturalWidth; c.height = i.naturalHeight; c.getContext('2d').drawImage(i, 0, 0); el.full = true; }; el.ready = () => i.complete; };
  const cards = names.slice(1).map((name) => { const el = make('phone-card', crowd), [x, y] = PLACES[name]; el.dataset.name = name; el.style.left = x - HOME[0] + 'px'; el.style.top = y - HOME[1] + 'px'; picture(el, name); return el; });
  picture(veil, 'terminals-first');
  const settled = { x: 0, y: 0, s: 1, rx: 0, ry: 0 };                  // The camera on the window that stays.

  // ── Layout. The window is as wide as the screen allows, and its terminals never smaller than ten pixels.
  let W = 1, H = 1, k = 1, top = 0;
  function measure() {
    W = table.clientWidth; H = table.clientHeight;
    const aside = W > H && H < 560, least = 10.1 / 13, side = Math.max(4, Math.min(16, (W - WIDE * least) / 2)), size = aside ? clamp(W * .04, 24, 34) : clamp(W * .072, 24, 40);
    const wide = aside ? W * .42 : W - 2 * side;
    root.style.setProperty('--words', size + 'px'); table.classList.toggle('aside-words', aside);
    // The words begin where the window begins: its width follows from their height, and their width from it.
    const gap = 16, pad = clamp(H * .03, 10, 34); let tall = 0, room = 0, from = 16;
    for (let pass = 0; pass < 2; pass++) {
      tall = 0; for (const { title } of stops) if (title) { title.style.width = (aside ? W * .42 : W - 16 - from) + 'px'; tall = Math.max(tall, title.offsetHeight); }
      room = aside ? H - NAV - pad : H - NAV - pad - tall - gap - pad;
      k = Math.max(least, Math.min((aside ? W * .5 : wide) / WIDE, Math.max(room / HIGH, .8), 1.25));
      from = Math.max(16, (W - WIDE * k) / 2);
    }
    const high = Math.min(HIGH * k, aside ? H - NAV - pad + 20 : H), spare = aside ? 0 : Math.max(0, room - high) / 2;
    top = aside ? NAV + pad : NAV + pad + spare + tall + gap;
    const left = aside ? W - WIDE * k - Math.max(16, W * .03) : Math.max(4, (W - WIDE * k) / 2);   // Narrower than the readable window: the right edge goes, not the beginning of the lines.
    Object.assign(frame.style, { left: left + 'px', top: top + 'px', width: WIDE * k + 'px', height: HIGH * k + 'px', borderRadius: 12 * k + 'px' });
    Object.assign(hit.style, { left: frame.style.left, top: frame.style.top, width: frame.style.width, height: frame.style.height });
    pane.style.transform = crowd.style.transform = veil.style.transform = `scale(${k})`;
    const mid = [W / 2, HERO_NAV + (H - HERO_NAV) / 2]; frame.style.transformOrigin = `${mid[0] - left}px ${mid[1] - top}px`;
    Object.assign(settled, { x: HOME[0] - (left - mid[0]) / k, y: HOME[1] - (top - mid[1]) / k, s: k });
    world.style.cssText = aside ? `left:${Math.max(16, W * .03)}px;top:${NAV}px;height:${H - NAV}px;width:${W * .42}px` : `left:${from}px;top:${NAV + pad + spare}px;height:${tall}px;width:${W - 16 - from}px`;
    // What closes the page stands in the window.
    const foot = Math.max(0, H - top - HIGH * k);
    for (const [n, v] of [['--fl', left], ['--fr', W - left - WIDE * k], ['--ft', top], ['--fb', foot]]) table.style.setProperty(n, v + 'px');
    // The keys stand above the tide; on a phone on its side there is room for the keys alone.
    table.style.setProperty('--rise', (aside ? 22 : foot + HIGH * k * .41) + 'px'); table.style.setProperty('--links', HIGH * k * .41 + (foot > 44 ? 16 : -38) + 'px'); footer.classList.toggle('short', foot <= 44);
    ground?.resize(W, H, Math.min(devicePixelRatio || 1, 2)); cells?.resize(W, H);
    track.style.height = (FIRST + LAST * STEP + STEP + .35) * H + 'px';
    dirty = true;
  }
  const LANDED = .55, FIRST = .8, STEP = .95, passed = () => passage.offsetHeight - innerHeight;
  const place = () => (scrollY - passed()) / H, scrollFor = (i) => passed() + (FIRST + i * STEP) * H;
  // Down to 0 the way through the glass, measured as hero-e.js measures it; from there on the chapters.
  const wanted = () => { const v = place(); return v < LANDED ? Math.min(0, hero.start() + scrollY / innerHeight / hero.LEG) : clamp(Math.round((v - FIRST) / STEP), 0, END); };

  // ── From one chapter to the next.
  const all = (stop, what) => [...stop.box.querySelectorAll(what)];
  // What stands below the tabs: a terminal, the board, a page or a New tab. Some of it lies in a wrapper without a box.
  const body = (stop) => all(stop, '.pane > :not(.tabs)').flatMap((el) => getComputedStyle(el).display === 'contents' ? [...el.children] : [el]);
  const LINKS = [
    { kind: 'slide' },
    { from: (a) => take([tile({ box: a.box })]), to: (b) => take(all(b, '.page-tab-view')), outof: (a) => [tile({ box: a.box })], into: (b) => all(b, '.page-tab-view'), how: { zoom: true, bend: 40 } },
    { kind: 'same' },
    { kind: 'camera' },
    { from: (a) => take(all(a, '[data-list-entry], .pb-tile, .pb-mini').filter((el) => el.getBoundingClientRect().width)), to: (b) => take(all(b, '.pm-board')), outof: (a) => all(a, '.pb-list, .board-plane'), into: (b) => all(b, '.pm-board'), how: { bend: 40, spread: .55, along: [.4, 1] } },
    { from: (a) => take(all(a, '.pm-card:not(.pm-board)')), to: (b) => take(all(b, '.tabw')), outof: (a) => all(a, '.pm-plane'), into: (b) => all(b, '.tabw'), how: { bend: 50, along: [.3, 1] } },
    { kind: 'rise' },
    { from: (a) => take(all(a, '.xterm-rows'), { lift: 2 }), to: (b) => take(all(b, '.st-pix,.st-agstrip'), { lift: 2 }), outof: (a) => body(a), into: (b) => all(b, '.st-pix,.st-agstrip,.st-vbar'), how: { bend: 40, spread: .55 } },
    { from: (a) => take(body(a), { lift: 1.6 }), to: () => { sea.draw(0, 1); return take([shore], { lift: 1, free: true }); }, outof: (a) => body(a), into: () => [shore], how: { bend: 50, spread: .55, along: [.6, -.6], most: 12000 }, ms: 1300 },
  ];
  let at = -1, change = null;
  function begin(to) {
    end();
    const from = Math.max(at, 0), down = to > from, low = Math.min(from, to), a = stops[Math.min(from, to)], b = stops[Math.max(from, to)];
    if (from === to) { at = to; show(stops[to]); return; }
    const other = stops[to], link = b.index - a.index === 1 ? LINKS[low] : { kind: 'slide' };
    // Going down a chapter begins; coming back up it is found as it ended.
    if (down) other.scene.rewind(); else if (other.scene.mode !== 'held') { other.scene.finish(); other.scene.act?.stand?.(other.scene); other.scene.mode = 'held'; }
    for (const s of stops) s.box.style.visibility = s === a || s === b ? 'visible' : 'hidden';
    a.box.style.zIndex = 1; b.box.style.zIndex = 2;
    const go = change = { a, b, to, link, q: down ? 0 : 1, down, t: 0, ms: link.ms ?? (link.from ? 1050 : link.kind === 'same' ? 260 : 680), flight: null, into: link.into?.(b) ?? [], outof: link.outof?.(a).filter(Boolean) ?? [] };
    if (link.from) { let from = link.from(a); if (!from.n) { from = take(body(a), { lift: 1.5 }); go.outof = body(a); } go.flight = fly(from, link.to(b), link.how) ?? null; }
    // Only between two boards is there one board to see from further back: a chapter may stand at its list.
    if (link.kind === 'camera' && !(a.box.querySelector('.board-plane')?.querySelector(`[data-board-key="${ADDRESS}"]`) && b.box.querySelector('.board-plane')?.querySelector(`[data-board-key="${ADDRESS}"]`))) go.link = { kind: 'slide' };
    else if (link.kind === 'camera') go.was = still(a.box.querySelector('.board-plane')), go.is = still(b.box.querySelector('.board-plane'));
    go.lower = [...body(a), ...all(a, '.divider, .pane ~ .pane > .tabs')]; go.upper = body(b);
    at = to; pose(go);
  }
  function pose({ a, b, link, q, into, outof, lower, upper, was, is }) {
    const e = glide(q);
    if (link.from) {
      b.box.style.opacity = smooth(.22, .5, q);
      for (const el of outof) el.style.opacity = 1 - smooth(0, .16, q);
      for (const el of into) el.style.opacity = smooth(.78, .97, q);
    } else if (link.kind === 'same') b.box.style.opacity = q;
    else if (link.kind === 'camera') {
      // Both boards are one board: it is seen from further back, held at the page both of them show.
      const m = Math.exp(mix(0, Math.log(is.w / was.w), e)), x = mix(was.x, is.x, e), y = mix(was.y, is.y, e);
      hold(a.box.querySelector('.board-plane'), was, x, y, m); hold(b.box.querySelector('.board-plane'), is, x, y, m * was.w / is.w);
      b.box.style.opacity = smooth(.25, .6, q);
    } else {
      const up = link.kind === 'rise';
      b.box.style.opacity = smooth(0, .3, q); b.box.style.background = 'none';
      for (const el of upper) el.style.translate = up ? `0 ${(1 - e) * 560}px` : `${(1 - e) * WIDE}px 0`;
      for (const el of lower) { el.style.translate = up ? '0 0' : `${-e * WIDE * .4}px 0`; el.style.opacity = 1 - smooth(.1, .8, q); }
    }
    for (const s of [a, b]) if (s.title) s.title.style.opacity = s === a ? 1 - smooth(0, .4, q) : smooth(.45, .9, q);
    if (b.index === END) finale(q);
  }
  // The chapter's window as it stands, without what a change put on it.
  function plain({ box }) {
    box.style.opacity = box.style.background = box.style.zIndex = '';
    for (const el of box.querySelectorAll('.pane > *, .pane > * > *, .divider, .tabs, .board-plane, .tabw, .page-tab-view, .pb-list, .pm-plane, .pm-board, .pb-tile, .st-pix, .st-agstrip, .st-vbar')) { el.style.translate = el.style.scale = ''; if (!el.matches('.pm-card:not(.pm-board)')) el.style.opacity = ''; }
    const plane = box.querySelector('.board-plane'); if (plane) free(plane);
  }
  function show(stop) {
    for (const s of stops) { s.box.style.visibility = s === stop ? 'visible' : 'hidden'; if (s.title) s.title.style.opacity = s === stop ? 1 : 0; }
    plain(stop); finale(stop.index === END ? 1 : 0);
  }
  function end() {
    if (!change) return;
    const { a, b, to, flight, down } = change; change = null; flight?.free();
    plain(a); plain(b); show(stops[to]);
    const gone = to === a.index ? b : a; if (gone.scene.mode !== 'rest') gone.scene.finish();
    if (down) stops[to].scene.play();
  }
  let landed = false, sway = 0;
  function finale(q) {
    footer.style.visibility = q > .1 ? 'visible' : 'hidden'; shore.style.opacity = q === 1 ? '' : smooth(.8, .97, q);
    lastly.style.opacity = smooth(.5, .85, q); lastly.style.pointerEvents = q > .9 ? 'auto' : 'none';
    if (q > .55 && !landed) { landed = true; document.dispatchEvent(new Event('align52:ident')); }
    if (q < .3 && landed) { landed = false; document.dispatchEvent(new Event('align52:ident-reset')); }
  }

  // ── The arrival. The window stands on the board where the glass shows it, under the same camera, and comes to rest at
  // its place on the screen. Going back up it takes on the frame it began with, row by row: that one is behind the glass.
  let a = hero.start();
  function arrive(u) {
    const cam = u < 0 ? hero.pose(u, settled) : settled, lead = u < 0 ? 1 - smooth(-.5, -.1, u) : 0;
    frame.style.transform = u < 0 ? `perspective(${cam.eye}px) rotateX(${cam.rx.toFixed(4)}deg) rotateY(${cam.ry.toFixed(4)}deg) scale(${cam.s / k}) translate3d(${k * (settled.x - cam.x)}px,${k * (settled.y - cam.y)}px,0)` : '';
    crowd.style.visibility = lead > 0 ? 'visible' : 'hidden'; crowd.style.opacity = lead;
    const began = u < 0 ? smooth(-.05, -.3, u) : 0; veil.style.visibility = began > 0 ? 'visible' : 'hidden'; veil.style.clipPath = began === 1 ? 'none' : `inset(0 0 ${Math.max(0, HIGH - Math.ceil(began * HIGH / 15) * 15)}px 0)`;
    stops[0].title.style.opacity = smooth(-.25, 0, u);
    return cam;
  }

  // ── One frame.
  let raf = 0, last = 0, dirty = true, flown = 0, brought = 0, lastA = null;
  const light = new Float32Array(hero.LIGHT), rings = new Float32Array(16), tones = new Float32Array([0, .82, .56, .06, .42, .94, .42, .06, 1]), air = [];
  function paint(now) {
    raf = 0;
    if (document.hidden || calm()) { last = 0; return; }
    const dt = last ? Math.min(50, now - last) : 16; last = now;
    const want = wanted(), goal = Math.min(want, 0), gap = goal - a;
    a = Math.abs(gap) < .0004 ? goal : a + gap * (1 - Math.exp(-dt / 1000 * 11));
    const moving = a !== lastA || dirty; lastA = a; let busy = a !== goal;
    // Before the glass hands over the window stands behind it unseen, at the pose in which it takes over. The pictures
    // around it are drawn one in a frame, as they load.
    const shown = a > hero.COVER, first = stops[0], near = a > hero.COVER - .7 || brought <= cards.length;
    if (brought <= cards.length) { const el = brought ? cards[brought - 1] : veil; if (el.ready()) { el.fill(); brought++; } busy = true; }
    table.style.visibility = 'visible'; table.style.opacity = shown ? hero.seen(a) === 1 ? '' : hero.seen(a) : .001;
    if (root.hasAttribute('data-covered') !== shown) { root.toggleAttribute('data-covered', shown); hit.style.pointerEvents = shown ? 'auto' : ''; document.dispatchEvent(new Event('align52:cover')); }
    air.length = 0;
    if (a < 0 && (at !== 0 || change)) { end(); at = 0; show(first); }
    if (!shown) {
      if (cells?.count) cells.draw([]);
      if (a === goal && first.scene.mode !== 'ready') first.scene.rewind();      // Out of sight, once the scroll rests.
      if (!near) { dirty = false; if (busy) schedule(); else last = 0; return; }
    }
    const cam = moving ? arrive(shown ? a : hero.COVER) : settled;
    if (a === 0 && want !== at && !change) begin(want);
    else if (a === 0 && change && want !== change.to) { end(); begin(want); }
    if (a === 0 && at === 0 && !change && first.scene.mode === 'ready') first.scene.play();
    if (change) {
      change.t += dt; const t = clamp(change.t / change.ms); change.q = change.down ? t : 1 - t;
      pose(change); if (change.flight) air.push({ flight: change.flight, p: clamp(change.q, .001, .999) });
      busy = true; if (t === 1) end();
    }
    for (const { scene: s, index } of stops) {
      if (index === at && !change && s.tick(dt)) busy = true;
      for (const one of s.air) air.push(one);
      if (s.wall) { const thin = change ? change.a.scene === s ? smooth(0, .35, change.q) : change.b.scene === s ? smooth(0, .35, 1 - change.q) : 1 : 0; if (thin < 1) air.push({ ...s.wall, thin }); }
    }
    if (cells && (air.length || flown)) { cells.draw(air); flown = air.length; }
    if (at === END && !change) { sway += dt; sea.draw(sway / 1000, 1); busy = true; } else sway = 0;
    if (ground && moving) { light[3] = hero.LIGHT[3] * (1 - smooth(.2, .7, -Math.min(0, shown ? a : hero.COVER))); ground.draw({ alpha: 1, warm: hero.warm(Math.min(a, 0)), origin: [W / 2, HERO_NAV + (H - HERO_NAV) / 2], plane: window.A52Ground.lay(cam), light, rings, tones }); }
    dirty = false;
    if (busy) schedule(); else last = 0;
  }
  const schedule = () => { if (!raf) raf = requestAnimationFrame(paint); };

  // Without motion every chapter's window stands under its own words, at its last frame.
  function settle() {
    const on = reduce.matches;
    root.classList.toggle('flat', on);
    if (on) {
      frame.style.transform = ''; crowd.style.visibility = veil.style.visibility = 'hidden'; table.style.opacity = '';
      change = null; cells?.draw([]); cancelAnimationFrame(raf); raf = 0; root.removeAttribute('data-covered');
      track.style.height = ''; world.style.cssText = table.style.visibility = footer.style.visibility = lastly.style.cssText = shore.style.opacity = '';
      for (const s of stops) { s.scene.finish(); plain(s); s.box.style.visibility = ''; if (s.title) { s.title.style.cssText = ''; s.section.append(s.box); const z = Math.min(1, world.clientWidth / WIDE); s.section.style.setProperty('--w', WIDE); s.section.style.setProperty('--h', HIGH); s.section.style.setProperty('--z', z); } }
      blank.style.visibility = 'hidden'; sea.draw(0, 1);
    } else for (const s of stops) if (s.box.parentNode !== pane) pane.append(s.box);
  }
  function calm() { const on = reduce.matches; if (on !== root.classList.contains('flat')) queueMicrotask(start_); return on; }
  function start_() { settle(); if (reduce.matches) return; measure(); a = Math.min(0, wanted()); at = -1; if (a === 0) { const to = wanted(); at = to; stops[to].scene.rewind(); show(stops[to]); if (to < END) stops[to].scene.play(); } schedule(); }
  const { fragments, scenes: steps } = window.A52Scene.parts;
  await document.fonts.ready;
  start_();
  learn(Object.values(fragments).map((f) => f.html).join('') + JSON.stringify(steps));
  // The address bar of a phone comes and goes: only a new width is a new layout.
  let wasWide = innerWidth, wasHigh = innerHeight;
  addEventListener('resize', () => { if (calm()) { settle(); return; } if (innerWidth === wasWide && Math.abs(innerHeight - wasHigh) < 130) return; wasWide = innerWidth; wasHigh = innerHeight; end(); measure(); schedule(); });
  addEventListener('scroll', () => { if (!calm()) schedule(); }, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !reduce.matches) schedule(); });
  reduce.addEventListener('change', start_);
  const go = (i, behavior = 'smooth') => scrollTo({ top: scrollFor(i), behavior });
  const named = () => { const i = names.indexOf(location.hash.slice(1)); if (i >= 0 && !reduce.matches) go(i, 'instant'); };
  addEventListener('hashchange', named); named();
  footer.addEventListener('focusin', () => { if (!reduce.matches && at !== END) scrollTo({ top: root.scrollHeight, behavior: 'instant' }); });
  // A tap on the window plays its chapter again.
  hit.addEventListener('click', () => { const s = stops[Math.max(0, at)]?.scene; if (!change && s?.mode === 'held') { s.rewind(); s.play(); schedule(); } });
  window.A52Board = { phone: true, look: () => { if (!cells) return null; cells.draw(change?.flight ? [{ flight: change.flight, p: clamp(change.q, .001, .999) }] : []); return cells.look(); }, get u() { return a < 0 ? a : change ? mix(change.a.index, change.b.index, change.q) : at; }, stops, links: LINKS, get cells() { return cells; }, scrollFor, get first() { return settled; }, pose(name, kind) { if (name !== 'terminals') return false; stops[0].scene.rewind(); return true; }, places: PLACES, at: (u) => u < 0 ? (u - hero.start()) * hero.LEG * innerHeight : u >= END ? root.scrollHeight : scrollFor(u), schedule, END, WHOLE: END };
})();
