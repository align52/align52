// The page on a desk: after the hero it is one board. Scrolling moves a camera over it; each stop plays by its own clock,
// and between stops one thing becomes another in the app's cells (cells.js). Phones get one window instead (phone.js).
(async () => {
  'use strict';
  if (matchMedia('(max-width: 999px)').matches) return;
  const { load, breath, surface, apply, tides, Scene, clamp, mix, smooth, glide } = window.A52Scene, { read } = window.A52Cells;
  const $ = (id) => document.getElementById(id), root = document.documentElement;
  const hero = window.A52Hero;             // The first screen: it looks at this board through the same camera, and hands it over at hero.COVER.
  const table = $('table'), view = $('view'), world = $('world'), track = $('track'), passage = $('passage');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)'), narrowly = matchMedia('(max-width: 999px)');
  try { await load('wide'); } catch { return; }          // The still pictures in the page stay.
  narrowly.addEventListener('change', () => location.reload());

  // ── Where everything lies, in the app's own pixels. An answered page is published at the same place.
  const PLACES = {
    terminals: { x: 0, y: 90, w: 1278, h: 740 }, board: { x: 1390, y: 200, w: 1070, h: 520 }, answer: { x: 2570, y: 110, w: 1000, h: 700 },
    publish: { x: 2570, y: 110, w: 1330, h: 700 }, plan: { x: 4040, y: 26, w: 1488, h: 936, look: [0, 0, 1488, 870] },
    machines: { x: 4240, y: 1250, w: 1084, h: 348, room: .1, look: [24, 0, 1036, 348] },
    start: { x: 2860, y: 1110, w: 1132, h: 640 }, sandbox: { x: 1520, y: 1160, w: 1140, h: 540 }, usage: { x: 130, y: 1060, w: 1180, h: 740 },
  };
  const names = Object.keys(PLACES), LAST = names.length - 1, WHOLE = LAST + 1, END = LAST + 2, no = Object.fromEntries(names.map((n, i) => [n, i]));
  // Safari cannot paint a window within one frame when it comes into view, or when its layer comes or goes. There the
  // layers stay, and a window travels as its picture: it is live once the camera rests on it.
  const steady = 'GestureEvent' in window && devicePixelRatio > 1.4;
  const stops = names.map((name, index) => {
    const section = $(name), place = PLACES[name];
    section.style.left = place.x + 'px'; section.style.top = place.y + 'px';
    return { name, index, section, place, title: section.querySelector(':scope > h2'), scene: null, form: 1, made: 1, left: 1, still: 1, fade: 1, over: false, live: !steady && index < 2 };
  });
  root.classList.add('live'); root.classList.toggle('flat', reduce.matches);

  // ── The ground, the cells and the camera over them.
  const canvas = $('ground');
  let ground = null, cells = null, laid = false;
  function pour() { if (laid) return; laid = true; ground = window.A52Ground(canvas); cells = window.A52Cells($('cells')); table.classList.toggle('plain', !ground); }
  const rings = [];
  function ring(x, y, strength = 1) { rings.push({ x, y, strength, age: 0 }); if (rings.length > 4) rings.shift(); }

  const NAV = 64, FLOOR = window.A52Ground.FLOOR;
  let W = innerWidth, H = innerHeight, cams = [], route = [], frameBox = null;
  function measure() {
    pour();
    W = table.clientWidth; H = table.clientHeight;
    const side = W * mix(.055, .14, smooth(1000, 1400, W)), pad = Math.max(22, H * .032), gap = 22;
    const size = clamp(Math.min(W * .029, H * .05), 26, 50);
    const origin = NAV + (H - NAV) / 2;
    cams = stops.map((stop) => {
      const { place, title } = stop;
      const [lx, ly, lw, lh] = place.look ?? [0, 0, place.w, place.h];
      let s = 1, tall = size * 1.12;
      for (let i = 0; i < 3; i++) {
        title.style.fontSize = size / s + 'px'; title.style.marginBottom = gap / s + 'px';
        title.style.width = 'max-content';
        tall = title.offsetHeight * s;
        s = Math.min((W - 2 * Math.min(side, place.room ? W * place.room : side)) / lw, (H - NAV - 2 * pad - gap - tall) / lh, 1.12);
      }
      if (stop.views) { stop.views.k = 1 / s; stop.views.lift = gap; stop.views.style.transform = `translateY(${-gap / s}px) scale(${1 / s})`; }
      title.style.left = lx + 'px'; title.style.bottom = `calc(100% - ${ly}px)`;
      const top = NAV + (H - NAV - (tall + gap + lh * s)) / 2 + tall + gap;
      return { x: place.x + lx + lw / 2, y: place.y + ly + lh / 2 - (top + lh * s / 2 - origin) / s, s };
    });
    // The whole board, inside the window that closes around it.
    const box = stops.reduce((b, { place: p }) => [Math.min(b[0], p.x), Math.min(b[1], p.y), Math.max(b[2], p.x + p.w), Math.max(b[3], p.y + p.h)], [1e9, 1e9, -1e9, -1e9]);
    const inset = Math.max(24, W * .045), head = 112, foot = 66;
    frameBox = { left: inset, top: NAV + 16, right: inset, bottom: foot };
    const fw = W - 2 * inset, fh = H - frameBox.top - foot - head, s = Math.min((fw - 48) / (box[2] - box[0]), (fh - 48) / (box[3] - box[1]));
    const whole = { x: (box[0] + box[2]) / 2, y: (box[1] + box[3]) / 2 - (frameBox.top + head + fh / 2 - origin) / s, s };
    cams.push(whole, { ...whole, s: whole.s * .82 });
    // Scroll: a stretch to travel, a stretch to stay. In viewport heights after the ribbon's passage.
    const leg = 1.05, stay = .8;
    route = [[-passed() / H, hero.start()], [.55, 0], [.55 + stay, 0]];
    // The page is published where it was answered: that way is short.
    for (let i = 1; i <= LAST; i++) { const at = route.at(-1)[0] + (i === no.publish ? .6 : leg); route.push([at, i], [at + stay, i]); }
    const at = route.at(-1)[0];
    route.push([at + 1.5, WHOLE], [at + 2.1, WHOLE], [at + 3.7, END], [at + 3.9, END]);
    track.style.height = (at + 3.9) * H + 'px';
    table.style.setProperty('--fl', frameBox.left + 'px'); table.style.setProperty('--ft', frameBox.top + 'px');
    table.style.setProperty('--fr', frameBox.right + 'px'); table.style.setProperty('--fb', frameBox.bottom + 'px');
    ground?.resize(W, H, Math.min(devicePixelRatio || 1, 2)); cells?.resize(W, H);
    dirty = true; again();
  }
  const passed = () => passage.offsetHeight - innerHeight;
  function wanted() {
    const v = (scrollY - passed()) / H;
    if (v <= route[0][0]) return route[0][1];
    for (let i = 1; i < route.length; i++) if (v <= route[i][0]) return mix(route[i - 1][1], route[i][1], (v - route[i - 1][0]) / (route[i][0] - route[i - 1][0]));
    return END;
  }
  const scrollFor = (u) => { const i = route.findIndex((r) => r[1] === u); return passed() + (route[i][0] + .2) * H; };
  /** The scroll position at which the camera reaches `u`. */
  function where(u) { for (let i = 1; i < route.length; i++) if (u <= route[i][1]) return passed() + mix(route[i - 1][0], route[i][0], clamp((u - route[i - 1][1]) / Math.max(1e-6, route[i][1] - route[i - 1][1]))) * H; return root.scrollHeight; }
  function camera(u) {
    if (u < 0) return hero.pose(u, cams[0]);
    const i = clamp(Math.floor(u), 0, END - 1), t = clamp(u - i), a = cams[i], b = cams[i + 1], e = glide(t), bow = Math.sin(Math.PI * e);
    const far = Math.hypot(b.x - a.x, b.y - a.y) * Math.sqrt(a.s * b.s) / W;
    const cam = { x: mix(a.x, b.x, e), y: mix(a.y, b.y, e), rx: 0, ry: 0, s: Math.exp(mix(Math.log(a.s), Math.log(b.s), e) - clamp(.2 * far, 0, .42) * bow) };
    // The table leans while the camera travels and lies still at a stop.
    const dx = clamp((b.x - a.x) / 1500, -1, 1), dy = clamp((b.y - a.y) / 1500, -1, 1);
    cam.rx = bow * (9 + 7 * Math.abs(dy)); cam.ry = bow * -10 * dx;
    if (i === LAST) { cam.rx = bow * 26; cam.ry = bow * 5; }
    if (i === WHOLE) { cam.rx = cam.ry = 0; }
    // A page that was found: the camera goes to it on the board, and lets go when the board is left.
    const near = stops[no.plan].scene.push > 0 ? stops[no.plan].scene.push * (1 - smooth(0, .3, Math.abs(u - no.plan))) : 0;
    if (near) { const p = PLACES.plan, k = cam.s; cam.s *= 1 + .95 * near; cam.x = mix(cam.x, p.x + 24 + 132 + .2 * W / (k * 1.95), near); cam.y = mix(cam.y, p.y + 48 + 128, near); }
    return cam;
  }
  const lay = window.A52Ground.lay;

  // ── The scenes. Each shows what the app does, with the app's own states.
  const place = (name) => PLACES[name];
  const point = (name, [x, y]) => [place(name).x + x, place(name).y + y];

  // A tab is taken and let go over a pane; the pane shows where it will go.
  async function drop(s, tab, over, state, next, edge) {
    await s.move(tab); await s.press();
    s.to(state);
    const zone = s.find('.drop'), ghost = s.find('.drag-ghost');
    zone.style.visibility = 'hidden';
    const main = s.find('.main'), width = main.offsetWidth, left = main.offsetLeft;
    s.follow = (x, y) => {
      ghost.style.left = x + 12 + 'px'; ghost.style.top = y + 12 + 'px';
      zone.style.visibility = edge(x - left, y, width) ? 'visible' : 'hidden';
    };
    s.follow(...s.at);
    const from = s.at, to = s.spot('.pane', ...over);
    await s.tween(780, (e, t) => s.place([mix(from[0], to[0], smooth(0, .92, t)), mix(from[1], to[1], smooth(.12, 1, t))]), (t) => t);
    await s.wait(330);
    s.follow = null;
    s.to(next);
  }
  async function terminals(s) {
    s.session('plan');
    await s.wait(900); await s.appear([760, 300]);
    await drop(s, '=zsh', [.42, .84], 'over-below', 'below', (x, y) => y > 480);
    s.session('plan', 'plan-below'); s.session('shell'); ring(...point('terminals', s.at), .5);
    await s.wait(1250);
    await drop(s, '=Free shortcuts', [.87, .62], 'over-beside', 'beside', (x, y, w) => x > w * .72 && y > 80);
    s.session('plan', 'plan-beside'); s.session('explore'); ring(...point('terminals', s.at), .5);
    await s.leave(); await s.wait(6200);
  }
  terminals.last = (s) => { s.reels.set('plan', { reel: 'plan-beside', from: -1e9 }); };

  // The board's tab comes and goes with one key. While it is hidden the agent draws a page: the key in the head lights,
  // and the line of the terminal that reports the page becomes its tile.
  async function board(s) {
    await s.wait(900); await s.chord('⌘', 'U'); s.to('board');
    await s.wait(1300); await s.chord('⌘', 'U'); s.to('hidden');
    await s.wait(420); s.session('board'); await s.wait(1900);
    s.to('arrived');
    const [x, y] = point('board', [s.tile.offsetLeft + 132, s.tile.offsetTop + 118]);
    s.tile.style.opacity = '';
    const from = take(s.find('.xterm-rows'), { clip: () => lineOf(s, 'Showed empty-window', 3), lift: 2 }), to = take(s.tile);
    s.wait(980).then(() => ring(x, y, 1));
    await s.cells(cells?.flight(from, to, { bend: 60, spread: .55, stay: false, along: [1, .2] }), s.tile.firstElementChild, 1150);
    await s.wait(2300);
  }
  board.first = (s) => { s.tile.style.opacity = 0; };
  board.last = (s) => { s.tile.style.opacity = ''; s.tile.firstElementChild.style.opacity = ''; };
  /** Where some words stand in a recorded screen. */
  function lineOf(s, words, rows = 1) {
    const el = s.find('.xterm-rows'), r = el.getBoundingClientRect(), k = r.width / el.offsetWidth, at = Math.max(0, el.textContent.split('\n').findIndex((l) => l.includes(words)) - rows + 1);
    return { x: r.x, y: r.y + at * 15 * k, width: Math.min(r.width, 560 * k), height: rows * 15 * k };
  }

  async function answer(s) {
    const row = (i, x = .4) => s.spot(s.box.querySelectorAll('.person-part')[i], x, .5);
    const own = 'only while a folder is over the window';
    await s.wait(500); await s.appear([300, 600]);
    await s.move(row(0)); s.to('over-held'); await s.move('=Want'); await s.press(); s.to('held');
    await s.move(row(1)); s.to('over-drop'); await s.move('=Want'); await s.press(); s.to('drop');
    await s.wait(140); await s.move('=Add remark'); await s.press(); s.to('remark');
    await s.wait(160); s.to('remark-typed'); s.pointer.style.opacity = 0;
    await s.type([...s.box.querySelectorAll('[data-value]')].find((el) => el.textContent.includes('only while')) ?? '[data-value]', own, 40);
    s.pointer.style.opacity = 1; await s.move('=Save remark'); await s.press(); s.to('over-resume');
    await s.move('=Discard'); await s.press(); s.to('answered');
    await s.wait(180); await s.move('=Send to agent'); await s.press(); s.to('compose');
    await s.wait(1000); await s.move('=Send to Claude Code'); await s.press();
    // The prompt goes to the agent's tab, and the agent's next draft comes out of it.
    const asked = take(s.find('.kit-compose'), { lift: 1.3 }); s.to('sent'); s.leave();
    const tab = () => [...s.box.querySelectorAll('.tab')].at(-1), sheet = () => s.find('.person-still, .page-document, .page-tab-view');
    await s.cells(cells?.flight(asked, take(tab(), { lift: 2 }), { bend: 50, along: [.2, 1], leave: .06 }), null, 820);
    ring(...point('answer', s.spot(tab())), .6);
    await s.wait(620);
    const from = take(tab(), { lift: 2 }), old = sheet();
    s.tween(200, (e) => { old.style.opacity = 1 - e; });
    await s.wait(200); s.to('next');
    await s.cells(cells?.flight(from, take(sheet()), { bend: 80, spread: .6, stay: false, along: [.3, 1] }), sheet(), 1250);
    await s.wait(1300);
  }

  // The built page goes into the repository with one key. Its tile beside it carries the mark from then on.
  async function publish(s) {
    await s.wait(500); await s.appear([560, 420]); await s.move('=Publish to docs/align52/'); await s.wait(160); await s.press();
    s.to('published'); s.leave();
    await s.wait(260);
    const from = take(s.find('.publication-receipt'), { lift: 1.8 }); stamp(s, 'published');
    const mark = s.kept.querySelector('.pb-public-caption') ?? s.kept;
    await s.cells(cells?.flight(from, take(mark, { lift: 1.8 }), { bend: 40, spread: .5 }), mark, 900);
    ring(...point('publish', [s.kept.offsetLeft + 132, s.kept.offsetTop + 190]), .9);
    await s.wait(1700);
  }
  const stamp = (s, state) => { s.kept.innerHTML = window.A52Scene.parts.fragments[state === 'built' ? 'built' : 'done'].html; const tile = s.kept.firstElementChild; tile.style.cssText = 'position:static'; if (state === 'published') apply(s.kept, window.A52Scene.parts.scenes.done.first); };
  publish.first = (s) => { stamp(s, 'built'); }; publish.last = (s) => { stamp(s, 'published'); };

  // The whole board. A page is found by a word, and the same pages stand as rows.
  async function plan(s) {
    const tile = () => s.box.querySelector(`[data-board-key="${ADDRESS}"]`);
    await s.wait(900); await s.appear([1080, 330]);
    await s.move(keyAt(s, s.views.querySelector('.pb-find-key'))); await s.press(); finder(s, 'open');
    await s.wait(420); s.pointer.style.opacity = 0;
    finder(s, 'typed'); await s.type(s.views.querySelector('.pb-find .kit-field'), 'window', 70);
    await s.wait(620);
    // Found: the board goes to it.
    finder(s, null); found(s, true); ring(...point('plan', s.spot(tile())), 1);
    await s.tween(900, (e) => { s.push = e; dirty = true; });
    await s.wait(1500);
    await s.tween(900, (e) => { s.push = 1 - e; dirty = true; }); found(s, false);
    s.pointer.style.opacity = 1;
    await s.move(keyAt(s, switched(s, 'List'))); await s.press(); turn(s, 'List');
    await rows(s, true); await s.wait(1900);
    await s.move(keyAt(s, switched(s, 'Board'))); await s.press(); turn(s, 'Board'); s.leave();
    await rows(s, false); await s.wait(600);
  }
  const ADDRESS = 'app/empty-window';
  const found = (s, on) => { const at = s.box.querySelector(`[data-board-key="${ADDRESS}"]`), { html } = window.A52Scene.parts.fragments.done; const t = document.createElement('div'); t.innerHTML = html; if (!on) apply(t, window.A52Scene.parts.scenes.done.first); at.innerHTML = t.firstElementChild.innerHTML; };
  function finder(s, state) {
    const { finder: panel } = window.A52Scene.parts.fragments, steps = window.A52Scene.parts.scenes;
    s.views.querySelector('.pb-find-key').toggleAttribute('data-open', !!state); s.views.querySelector('.finder')?.remove();
    if (!state) return;
    const box = document.createElement('div'); box.className = 'ui finder thing-finder'; box.innerHTML = panel.html; if (state === 'open') apply(box, steps.finder.first);
    s.views.append(box);
  }
  const switched = (s, name) => [...s.views.querySelectorAll('.kit-view-switch button')].find((b) => b.textContent === name);
  const keyAt = (s, b) => {                // The keys stand beside the words, larger than the board they act on.
    const k = s.views.k ?? 1; let x = b.offsetWidth / 2;
    for (let n = b; n && n !== s.views; n = n.offsetParent) x += n.offsetLeft;
    return [PLACES.plan.w - (s.views.offsetWidth - x) * k, -(s.views.lift + s.views.offsetHeight / 2) * k];
  };
  const turn = (s, name) => { for (const b of s.views.querySelectorAll('.kit-view-switch button')) { const on = b.textContent === name; b.dataset.rank = on ? 'ordinary' : 'quiet'; b.setAttribute('aria-pressed', on); } };
  async function rows(s, open) {
    const plane = s.box.querySelector('.board-plane'), entries = [...s.list.querySelectorAll('[data-list-entry]')], heads = [...s.list.querySelectorAll('.pb-list-inside > * > :first-child')];
    const place = (el, stage) => { let x = 0, y = 0; for (let n = el; n && n !== stage; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; } return [x, y, el.offsetWidth]; };
    const pairs = entries.map((entry) => {
      const key = entry.dataset.listEntry, at = s.box.querySelector(`[data-board-key="${key}"] .kit-thumb, [data-mini-key="${key}"] .pb-mini-face`), row = entry.querySelector('img');
      const picture = document.createElement('img'); picture.className = 'row-picture'; picture.alt = ''; picture.src = s.box.querySelector(`[data-board-key="${key}"] img, [data-mini-key="${key}"] img`).src;
      const from = place(at, s.box), to = place(entry.querySelector('.pb-list-still'), s.list);
      picture.style.width = from[2] + 'px'; picture.style.height = from[2] * .6275 + 'px';
      s.box.append(picture);
      return { entry, picture, row, from, to };
    });
    s.box.append(s.pointer);
    s.list.style.opacity = 1;
    await s.tween(760, (e, t) => {
      const way = open ? t : 1 - t;
      plane.style.opacity = 1 - smooth(0, .3, way);
      pairs.forEach(({ entry, picture, row, from, to }, i) => {
        const k = glide(clamp(way * 1.5 - i * .042)), size = Math.exp(mix(0, Math.log(to[2] / from[2]), k));
        picture.style.transform = `translate(${mix(from[0], to[0], k)}px,${mix(from[1], to[1], k)}px) scale(${size})`;
        const seen = smooth(.62, 1, clamp(way * 1.5 - i * .042));
        entry.style.opacity = seen; entry.style.transform = `translateX(${18 * (1 - seen)}px)`; row.style.opacity = 0;
      });
      heads.forEach((h) => { h.style.opacity = smooth(.55, 1, way); });
    }, (t) => t);
    pairs.forEach(({ picture, row }) => { picture.remove(); row.style.opacity = ''; });
    if (!open) { s.list.style.opacity = 0; plane.style.opacity = ''; }
  }
  plan.first = (s) => { s.box.querySelector('.board-plane').innerHTML = s.html; s.push = 0; finder(s, null); dirty = true; };
  plan.last = (s) => { plan.first(s); s.box.querySelectorAll('.row-picture').forEach((p) => p.remove()); s.list.style.opacity = 0; s.box.querySelector('.board-plane').style.opacity = ''; turn(s, 'Board'); };

  // From the board to each machine: the line is drawn, its card arrives, its sessions show.
  async function machines(s) {
    const cards = [...s.box.querySelectorAll('.pm-card[data-machine]:not(.pm-board)')], lines = [...s.box.querySelectorAll('.pm-plane > svg path')], middle = s.box.querySelector('.pm-board');
    const marks = cards.flatMap((c) => [...c.querySelectorAll('.pm-sessions > span')]);
    await s.wait(180);
    await Promise.all(cards.map(async (card, i) => {
      await s.wait(i * 230);
      const line = lines[i], dx = Math.sign(card.offsetLeft - middle.offsetLeft) * 60, dy = 0;
      if (line) s.tween(420, (e) => { line.style.strokeDasharray = 1; line.style.strokeDashoffset = 1 - e; }).then(() => whole(line));
      await s.wait(210);
      await s.tween(520, (e) => { card.style.opacity = clamp(e * 1.5); card.style.transform = `translate(${-dx * (1 - e)}px,${-dy * (1 - e)}px) scale(${.94 + .06 * e})`; }, (t) => 1 - Math.pow(1 - t, 3));
      ring(...point('machines', s.spot(card)), .6);
    }));
    for (const m of marks) { s.tween(320, (e) => { m.style.opacity = e; m.style.transform = `scale(${.4 + .6 * e})`; }, (t) => 1 - Math.pow(1 - t, 3)); await s.wait(150); }
    // devbox is cut off and comes back: its card and its sessions stay.
    await s.wait(1500); s.to('cut'); settlePlane(s); await s.wait(2300); s.to('back'); settlePlane(s);
    ring(...point('machines', s.spot([...s.box.querySelectorAll('.pm-card')].find((c) => /devbox/.test(c.textContent)))), .8);
    await s.wait(1200);
  }
  // The map stands at the board's own origin in every state.
  const settlePlane = (s) => Object.assign(s.box.querySelector('.pm-plane').style, { left: 0, top: 0, transform: 'none' });
  // Without the window's bars: hidden, so that the app's steps still find their places.
  const bare = (box) => { for (const el of box.querySelectorAll('.bar,.tabs,.pm-switch')) el.style.display = 'none'; box.querySelector('.pm-map').classList.remove('kit-ground'); };
  const whole = (line) => { line.removeAttribute('pathLength'); line.style.strokeDasharray = line.style.strokeDashoffset = ''; };
  const map = (s, on) => {
    s.box.querySelectorAll('.pm-card:not(.pm-board),.pm-sessions > span').forEach((el) => { el.style.opacity = on ? '' : 0; el.style.transform = ''; });
    s.box.querySelectorAll('.pm-plane > svg path').forEach((p) => { if (on) return whole(p); p.setAttribute('pathLength', 1); p.style.strokeDasharray = p.style.strokeDashoffset = 1; });
  };
  machines.first = (s) => { bare(s.box); settlePlane(s); map(s, false); }; machines.last = (s) => { bare(s.box); settlePlane(s); map(s, true); };

  // The window moves to the next machine by its key, and a session starts there. The tide is where cells rest: a start
  // stands them up as the session.
  async function start(s) {
    const field = () => [...s.box.querySelectorAll('[data-value]')].find((el) => el.textContent.length > 20);
    await s.wait(1100); await s.chord('⌘', 'J'); s.to('devbox'); s.session('tests');
    await s.wait(1700); await s.appear([760, 330]); await s.move('=New session'); await s.press(); s.to('new');
    await s.wait(420); await s.move('.draft-tuning button'); await s.press(); s.to('agents');
    await s.wait(300); await s.move('=Codex'); await s.press(); s.to('codex');
    await s.wait(260); s.pointer.style.opacity = 0; s.to('asked');
    await s.type(field(), field().textContent, 27);
    s.pointer.style.opacity = 1; await s.wait(160); await s.move('.start-slot button'); await s.press();
    const floor = take(s.find('.tide'), { lift: 1 });
    s.to('started'); s.session('devbox'); s.leave(); ring(...point('start', s.at), .8);
    const rows = s.find('.xterm-rows');
    await s.cells(cells?.flight(floor, take(rows, { lift: 2 }), { bend: 70, spread: .5, along: [1, -.6], enter: .02 }), rows, 1150);
    await s.wait(5200);
  }
  // The agent on this computer has drawn its page by then.
  start.first = (s) => { s.reels.set('board', { reel: 'board', from: -1e9 }); };
  // The key under Start makes a sandbox from an image: the deck it stands on closes around the window as its wall.
  async function sandbox(s) {
    await s.wait(700); s.to('asked');
    await s.type([...s.box.querySelectorAll('[data-value]')].find((el) => el.textContent.startsWith('Which')), 'Which laps in laps.txt does timer.js flag as slower, and by how much?', 27);
    // What the sandbox is made from shows while the hand is on the deck.
    s.touch('.sandbox-deck'); await s.appear([330, 420]); await s.move('.sb-image-chip'); await s.press(); s.to('image');
    await s.wait(700); await s.move('=node:22'); await s.press(); s.to('chosen');
    await s.wait(240); await s.move('.sandbox-start'); await s.press(); s.to('making'); s.leave();
    await s.wait(1300); s.to('starting'); inside(1); await s.wait(1000);
    const flight = cells?.flight(take(s.find('.sandbox-deck'), { lift: 2 }), wall(), { bend: 60, spread: .55, along: [1, .2], most: 9000 });
    s.to('inside'); s.session('laps'); inside(2);
    if (flight) { s.wall = { flight, p: 0, keep: true }; await s.tween(1500, (e, t) => { s.wall.p = Math.min(1, .001 + t); }, (t) => t); }
    ring(...point('sandbox', [350, 270]), 1);
    await s.wait(3200);
  }
  // The cells around the window's edge, dense at the window and thinner outward.
  function wall() {
    const { x: X, y: Y } = place('sandbox'), w = 700, h = 540, step = 4 / cams[no.sandbox].s, near = 7, deep = 24, x = [], y = [], c = [];
    for (let j = Math.floor(-(near + deep) / step); j * step < h + near + deep; j++) for (let i = Math.floor(-(near + deep) / step); i * step < w + near + deep; i++) {
      const px = (i + .5) * step, py = (j + .5) * step, d = Math.hypot(Math.max(10 - px, px - w + 10, 0), Math.max(10 - py, py - h + 10, 0)) - 10, thin = (d - near) / deep;
      if (d < near || thin > 1 || window.A52Cells.threshold(i, j) > .96 - .92 * thin) continue;
      x.push(X + px); y.push(Y + py); c.push(29 + 36 * (1 - thin), 120 + 60 * (1 - thin), 237);
    }
    return { x, y, c, n: x.length };
  }
  // The machine beside it has a Sandbox row once the sandbox is made, and shows the agent in it once it runs there.
  const inside = (how) => {
    const card = stops[no.sandbox].card?.querySelector('.pm-card'), row = card && [...card.querySelectorAll('.pm-folder')].at(-1);
    if (!row) return;
    card.whole ??= parseFloat(card.style.height); row.style.display = '';
    card.style.height = card.whole - (how ? 0 : row.offsetHeight) + 'px';
    row.style.display = how ? '' : 'none'; row.querySelector('.pm-sessions').style.opacity = how > 1 ? '' : 0;
  };
  sandbox.stand = (s) => { const w = wall(); if (cells) s.wall = { flight: cells.flight(w, w, { flat: false }), p: 1, keep: true }; };
  sandbox.first = () => inside(0); sandbox.last = () => inside(2);
  async function usage(s) {
    const tab = s.box.querySelector('.st-tab');
    tab.style.opacity = ''; tab.setAttribute('data-enter', '');
    await s.wait(2300);
    tab.removeAttribute('data-enter');
    const chart = s.box.querySelector('.st-tokens'), far = Math.max(0, chart.offsetTop + chart.offsetHeight + 28 - s.box.offsetHeight);
    s.far = far;
    await s.tween(1300, (e) => { s.roll.style.transform = `translateY(${-far * e}px)`; });
    await s.wait(1700);
    await s.tween(1100, (e) => { s.roll.style.transform = e === 1 ? '' : `translateY(${-far * (1 - e)}px)`; });
    await s.wait(400);
  }
  usage.first = (s) => { s.roll.style.transform = ''; const tab = s.box.querySelector('.st-tab'); tab.removeAttribute('data-enter'); };


  // A stop's picture is kept drawn, not only loaded: a browser may forget a loaded picture's pixels, and would work them
  // out again in the middle of the way.
  function picture(stop, kind, most = 2000) {
    const [x, y, w, h] = stop.place.look ?? [0, 0, stop.place.w, stop.place.h], el = document.createElement('canvas'), from = new Image();
    el.className = 'photo'; el.width = el.height = 1; el.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;visibility:hidden`;
    from.src = `assets/stops/${stop.name}${kind}.webp`;
    // On the way in some lie over the windows themselves: the glass shows the board as it is pictured here. Safari goes by
    // the order of the elements there, Chromium by their depth.
    if (stop.index === 1 && !kind || !stop.index) { stop.box.after(el); el.style.transform = 'translateZ(.5px)'; } else stop.section.prepend(el);
    el.fill = () => { if (el.full || !from.complete || !from.naturalWidth) return false; const k = Math.min(1, most / from.naturalWidth); el.width = Math.round(from.naturalWidth * k); el.height = Math.round(from.naturalHeight * k); const pen = el.getContext('2d'); pen.imageSmoothingQuality = 'high'; pen.drawImage(from, 0, 0, el.width, el.height); return el.full = true; };
    el.empty = () => { if (!el.full) return; el.width = el.height = 1; el.full = false; };
    from.onload = () => { if (!kind || !stop.index) waitFor.push(el); };
    return el;
  }
  const waitFor = [];                     // Pictures to draw while nothing moves, one at a time.
  const hits = [];                        // What takes the clicks, once the glass has given the board free.
  // ── Everything onto the board.
  async function mount() {
    const put = (name, box, act, key) => { const stop = stops[no[name]]; stop.section.querySelector('.still')?.remove(); if (!stop.section.contains(box)) stop.section.append(box); stop.box = box; stop.scene = new Scene(name, box, act, key); return stop.scene; };
    const { fragments, scenes } = window.A52Scene.parts;
    put('terminals', surface('window'), terminals, 'window');
    // A tile beside its window: `hold` belongs to the scene, `shown` to the flights, and the tile itself to the light.
    const beside = (stop, html) => { const side = document.createElement('div'), shown = document.createElement('div'), hold = document.createElement('div'); side.className = 'aside'; side.inert = true; shown.className = 'ui shown'; hold.innerHTML = html; if (hold.firstElementChild) hold.firstElementChild.style.cssText = 'position:static'; shown.append(hold); side.append(shown); stop.section.append(side); stop.side = side; stop.shown = shown; return hold; };
    await breath();
    const card = surface('claude'); stops[1].section.append(card);
    const tile = beside(stops[1], fragments.draft.html);
    Object.assign(put('board', card, board, 'claude'), { tile });
    Object.defineProperties(tile, { offsetLeft: { get: () => tile.parentNode.offsetLeft }, offsetTop: { get: () => tile.parentNode.offsetTop } });
    await breath();
    put('answer', surface('answer'), answer);
    await breath();
    const page = surface('publish'); stops[no.publish].section.append(page);
    const kept = beside(stops[no.publish], fragments.built.html);
    Object.defineProperties(kept, { offsetLeft: { get: () => kept.parentNode.offsetLeft }, offsetTop: { get: () => kept.parentNode.offsetTop } });
    put('publish', page, publish).kept = kept;
    await breath();
    // The plan's plane carries every tile; its four areas are set in two rows to fit one view.
    const full = surface('plan'), plane = full.querySelector('.board-plane');
    plane.style.transform = 'none';
    for (const el of plane.querySelectorAll(':scope > *, .pb-fold > *')) {
      const x = parseFloat(el.style.left), y = parseFloat(el.style.top);
      if (x >= 2280) { el.style.left = x - 1440 + 'px'; el.style.top = y + 480 + 'px'; }
      else if (x >= 1584) { el.style.left = x - 1584 + 'px'; el.style.top = y + 558 + 'px'; }
    }
    const wrap = document.createElement('div'); wrap.className = 'ui thing thing-plan'; wrap.inert = true;
    // Selectors of the board reach the tiles through its port.
    const port = full.querySelector('.pb-port'); port.replaceChildren(plane); port.classList.remove('kit-ground');
    for (const el of [...full.querySelectorAll('.bar,.tabs,.pb-line')]) el.remove();
    wrap.append(full.querySelector('.win')); wrap.style.width = PLACES.plan.w + 'px'; wrap.style.height = PLACES.plan.h + 'px';
    const p = put('plan', wrap, plan); p.html = plane.innerHTML; p.push = 0;
    const list = surface('list', PLACES.plan), views = document.createElement('div');
    for (const el of list.querySelectorAll('.bar,.tabs,.pb-line')) el.remove();
    const line = document.createElement('div'); line.innerHTML = fragments.line.html; apply(line, scenes.line.first);
    const bar = line.firstElementChild; bar.replaceChildren(bar.querySelector('.pb-find-key'), bar.querySelector('.kit-view-switch'));
    views.className = 'ui views'; views.inert = true; views.append(bar);
    wrap.append(list, views); p.list = list; p.views = views; stops[no.plan].views = views;
    await breath();
    // The map stands on the same ground: its cards and lines, without a pane of their own.
    const m = surface('map');
    m.style.width = PLACES.machines.w + 'px'; m.style.height = PLACES.machines.h + 'px';
    bare(m); settlePlane({ box: m });
    put('machines', m, machines, 'map');
    await breath();
    put('start', surface('start'), start);
    await breath();
    const box = surface('sandbox'); put('sandbox', box, sandbox);
    const settings = surface('settings'); for (const el of settings.querySelectorAll('.bar,.tabs')) el.remove();
    settings.classList.add('beside'); settings.style.width = '360px';
    const devbox = document.createElement('div'), all = m.cloneNode(true); devbox.className = 'ui thing thing-map beside card'; devbox.inert = true;
    const own = [...all.querySelectorAll('.pm-card')].find((c) => /devbox/.test(c.textContent)); own.style.left = own.style.top = 0;
    const alone = all.querySelector('.pm-plane'); alone.replaceChildren(own); alone.style.width = alone.style.height = 0; devbox.append(...all.childNodes); devbox.querySelector('.hand')?.remove();
    const marks = devbox.querySelectorAll('.pm-folder .pm-sessions'); marks[marks.length - 1].innerHTML = m.querySelector('.pm-card[data-machine]:not(.pm-board) .pm-sessions > span').outerHTML;
    const side = document.createElement('div'); side.className = 'aside'; side.append(devbox, settings);
    stops[no.sandbox].section.append(side); stops[no.sandbox].side = side; stops[no.sandbox].card = devbox;
    await breath();
    const g = surface('usage', PLACES.usage), roll = document.createElement('div'); roll.className = 'roll'; roll.append(...g.childNodes); g.append(roll);
    put('usage', g, usage).roll = roll;
    await breath();
    // The window that closes around the board at the end.
    const head = surface('plan'), empty = surface('empty'), chrome = $('chrome');
    const bars = (from, more) => { const ui = document.createElement('div'); ui.className = 'ui bars ' + [...from.classList].find((c) => c.startsWith('thing-')); const win = from.querySelector('.win').cloneNode(false), main = from.querySelector('.main'), hold = main.cloneNode(false); hold.append(main.querySelector('.bar'), main.querySelector('.tabs'), ...(more ? [head.querySelector('.pb-line')] : [])); win.append(hold); ui.append(win); return ui; };
    const filled = bars(head, true), blank = bars(empty, false); blank.classList.add('bare');
    // What lies outside the closing window.
    const mattes = ['left', 'top', 'right', 'bottom'].map((at) => { const m = document.createElement('i'); m.className = 'matte m-' + at; return m; });
    chrome.append(...mattes, filled, blank); chrome.full = filled; chrome.bare = blank;
    // From far away a stop is its picture: nine live windows are too much for one frame. The first stop has one of its
    // first frame, as the glass of the first screen shows it: the way back up ends in it.
    for (const stop of stops) {
      stop.photo = picture(stop, '', stop.index === LAST ? 2000 : 1200);
      if (steady || !stop.index) stop.first = picture(stop, '-first');
      if (steady && stop.index && stop.index !== no.answer) stop.bare = picture(stop, '-bare');
      if (steady && [no.board, no.publish, no.plan].includes(stop.index)) stop.gone = picture(stop, '-gone');
    }
    for (const { scene: s, box: b, section, place: at } of stops) {
      section.style.width = at.w + 'px'; section.style.height = at.h + 'px';
      // Seen from far away a window keeps an edge as wide as the screen's own.
      if (!/plan|map/.test(b.className)) { const edge = stops.find((x) => x.section === section).edge = document.createElement('i'); edge.className = 'edge'; edge.style.width = b.style.width; edge.style.height = b.style.height; section.append(edge); }
      tides(b); s.finish();
      const hit = document.createElement('i'); hit.className = 'hit'; section.append(hit); hits.push(hit);
      await breath();
    }
  }
  const footer = $('end'), shore = footer.querySelector('.tide canvas'), sea = window.A52Tide.sea(shore), chrome = $('chrome');
  let dirty = true, u = hero.start(), sway = 0;

  // ── Between two stops one thing becomes another. `at`: the stretch of the way it takes. `into` shows when its cells
  // have landed; `outof` goes with its cells and comes back when the whole board is seen.
  // The board lies flat while a part of it is read, unless the camera rests on it.
  function level(work) {
    const deep = view.style.perspective, turn = world.style.transform;
    view.style.perspective = world.style.transform = 'none';
    try { return work(); } finally { view.style.perspective = deep; world.style.transform = turn; }
  }
  function take(parts, { clip, ...how } = {}) {
    parts = [parts].flat().filter(Boolean);
    if (!parts.length || !cells) return { x: [], y: [], c: [], n: 0 };
    const i = stops.findIndex((s) => s.section.contains(parts[0])), s = cams[i]?.s ?? 1, resting = u === i && !stops[no.plan].scene.push;
    const work = () => {
      const o = world.getBoundingClientRect(), k = resting ? s : 1, set = read(parts, resting ? 4 : 4 / s, o, { ...how, clip: clip?.() });
      if (k !== 1) for (let n = 0; n < set.n; n++) { set.x[n] /= k; set.y[n] /= k; }
      return set;
    };
    return resting ? work() : level(work);
  }
  const the = (name, what) => what.split(',').flatMap((w) => [...stops[no[name]].section.querySelectorAll(w)]);
  const HERE = '[data-machine="00000000-0000-0000-0000-000000000000"]', DEVBOX = () => the('machines', '.pm-card').find((c) => /devbox/.test(c.textContent)).dataset.machine;
  const LINKS = [
    { a: 0, b: 1, at: [.1, .9], from: () => take(the('terminals', '.xterm-rows')[0]), to: () => take(the('board', '.xterm-rows')), into: () => the('board', '.xterm-rows'), how: { bend: 90, stay: false } },
    { a: 1, b: 2, at: [1.08, 1.92], from: () => take(stops[1].shown), to: () => take(stops[2].box), form: 2, outof: () => [stops[1].shown], how: { bend: 150, spread: .5, zoom: true } },
    { a: 2, b: 3, at: [2.12, 2.9], from: () => take(the('answer', '.person-still, .page-document')), to: () => take(stops[3].shown), into: () => [stops[3].shown], how: { bend: 60, stay: false, zoom: true, along: [-1, .3] } },
    { a: 3, b: 4, at: [3.08, 3.92], from: () => take(stops[3].shown), to: () => take(the('plan', `[data-board-key="${ADDRESS}"]`)), outof: () => [stops[3].shown], into: () => the('plan', `[data-board-key="${ADDRESS}"]`), how: { bend: 90, zoom: true } },
    { a: 4, b: 5, at: [4.06, 4.94], from: () => take(the('plan', '.pb-tile,.pb-mini')), to: () => take(the('machines', '.pm-board')), outof: () => the('plan', '.pb-tile,.pb-mini,.pb-fold-key'), into: () => the('machines', '.pm-board'), how: { bend: 130, spread: .6, along: [1, -.6] } },
    { a: 5, b: 6, at: [5.08, 5.92], from: () => take(the('machines', `.pm-card${HERE}, .pm-card[data-machine="${DEVBOX()}"]`)), to: () => take(the('start', `.machine-branch${HERE}, .machine-branch[data-machine="${DEVBOX()}"]`)), into: () => the('start', `.machine-branch${HERE}, .machine-branch[data-machine="${DEVBOX()}"]`), how: { bend: 100, stay: false, along: [.3, 1] } },
    { a: 6, b: 7, at: [6.08, 6.92], from: () => take(the('start', `.machine-branch[data-machine="${DEVBOX()}"]`)), to: () => take(stops[7].card), into: () => [stops[7].card], how: { bend: 100, stay: false, along: [.3, 1] } },
    { a: 7, b: 8, at: [7.08, 7.92], from: () => take(the('sandbox', '.xterm-rows'), { lift: 2 }), to: () => take(the('usage', '.st-pix,.st-agstrip,.st-vbar'), { lift: 2 }), into: () => the('usage', '.st-pix,.st-agstrip,.st-vbar'), how: { bend: 110, spread: .55, stay: false } },
    // Everything on the board comes to rest as the tide of the empty window.
    { at: [WHOLE + .04, WHOLE + .86], all: true, from: fallen, to: waves, how: { flat: true, bend: 40, spread: .5, along: [1, -.4], enter: .1, most: 20000 } },
  ];
  function fallen() {
    const cam = cams[WHOLE], out = { x: [], y: [], c: [], n: 0 };
    level(() => {
      const o = world.getBoundingClientRect();
      for (const stop of stops) {
        if (stop.index === no.answer) continue;
        const set = read([stop.box, stop.side], 4 / cam.s, o, { lift: 3, floor: 7 });
        for (let n = 0; n < set.n; n++) { out.x.push(W / 2 + (set.x[n] - cam.x) * cam.s); out.y.push(NAV + (H - NAV) / 2 + (set.y[n] - cam.y) * cam.s); }
        for (const v of set.c) out.c.push(v);
        out.n += set.n;
      }
    });
    return out;
  }
  function waves() { sea.draw(0, 1); return read([shore], 4, table.getBoundingClientRect(), { lift: 1 }); }
  // A flight is worked out once, while nothing else moves. What it starts from stands in its last state, what it
  // becomes in its first.
  function ready(link) {
    if (link.flight !== undefined || !cells) return;
    const B = stops[link.b]?.scene, resting = B?.mode === 'rest', off = shaded(link, 1);
    if (resting) B.rewind();
    const from = link.from(), to = link.to();
    if (resting) B.finish();
    off();
    link.flight = cells.flight(from, to, link.how); cells.warm(link.flight);
  }
  // Back up a stop goes as its scene left it. The cells of that way are read again from the window as it stands now.
  function seen(link) {
    const off = shaded(link), flight = cells.flight(link.from(), link.to(), link.how); off();
    link.seen?.flight.free(); link.seen = { flight, worn: stops[link.b].scene.worn }; cells.warm(flight);
  }
  const back = (link) => { const B = stops[link.b]?.scene; return B && link.seen && link.seen.worn === B.worn && B.mode !== 'ready' ? link.seen.flight : null; };
  // While a part is read it stands in full light.
  function shaded(link) {
    const els = [...link.into?.() ?? [], ...link.outof?.() ?? []], kept = els.map((el) => el.style.opacity);
    els.forEach((el) => { el.style.opacity = ''; });
    return () => els.forEach((el, i) => { el.style.opacity = kept[i]; });
  }
  let waiting = 0;
  const idle = window.requestIdleCallback ?? ((f) => setTimeout(f, 40));
  function again() { air.length = 0; dirty = true; for (const link of LINKS) { link.flight?.free(); link.flight = undefined; link.seen?.flight.free(); link.seen = null; } if (!waiting) waiting = idle(ahead); }
  function ahead() { waiting = 0; if (reduce.matches || !learned) return; const drawn = waitFor.pop(); if (drawn) { drawn.fill(); waiting = idle(ahead); return; } const next = LINKS.find((l) => l.flight === undefined); if (!next) return; ready(next); next.flight ??= null; waiting = idle(ahead); }

  const air = [], lights = new Map(), worn = (link) => (stops[link.a]?.scene.worn ?? 0) * 1e4 + (stops[link.b]?.scene.worn ?? 0);
  function change(u, whole) {
    air.length = 0; lights.clear();
    for (const link of LINKS) {
      const p = clamp((u - link.at[0]) / (link.at[1] - link.at[0]));
      if (p > 0 && p < 1) { ready(link); const flight = back(link) ?? link.flight; if (flight) air.push({ flight, p }); }
      const made = Math.max(whole, p === 1 ? 1 : smooth(.76, .95, p)), left = Math.max(whole, 1 - smooth(0, .13, p));
      if (link.all) { fallenAway = p; continue; }
      if (link.form !== undefined) stops[link.form].form = link.form === no.answer || whole === 0 ? made : 1;
      stops[link.b].made = made; stops[link.a].left = link.outof ? left : 1;
      const key = worn(link);
      if (link.key !== key) { link.key = key; link.made = link.into?.() ?? []; link.gone = link.outof?.() ?? []; for (const el of [...link.made, ...link.gone]) el.classList.add('forming'); }
      // A window that is not on the board as itself is left alone: its picture stands for it.
      if (stops[link.b].live) for (const el of link.made) lights.set(el, (lights.get(el) ?? 1) * made);
      if (stops[link.a]?.live) for (const el of link.gone) lights.set(el, (lights.get(el) ?? 1) * left);
    }
    for (const [el, v] of lights) set(el, 'opacity', v > .999 ? '' : Math.max(.002, v).toFixed(3));
  }
  let fallenAway = 0;

  // ── One frame.
  let primed = false, last = 0, frame = 0, still = 0, clock = 0, landed = false, cool = 0, lastU = null, flown = false, brought = 0, stood = false, stoodAt = -1, dusk = false;
  const ORDER = ['terminals', 'board', 'usage', 'sandbox', 'answer', 'start', 'plan', 'machines', 'publish'].map((n) => no[n]);   // The stops as the camera sees them on its way down.
  if (steady) { world.classList.add('moving'); table.classList.add('steady'); }
  const FULL = steady ? .999 : 1;         // Safari builds a layer anew when its opacity leaves 1.
  const light = new Float32Array(4), ringData = new Float32Array(16), tones = new Float32Array([0, .82, .56, .06, .42, .94, .42, .06, 1]);
  const set = (el, key, value) => { if (el['_' + key] !== value) { el['_' + key] = value; el.style[key] = value; } };
  // Where everything stands and how it looks at one place of the camera.
  function arrange(u) {
    const cam = camera(u), arrive = clamp(u + 1), whole = smooth(LAST + .3, LAST + .85, u), end = clamp(u - WHOLE);
    // On the way in the whole board lies in the light, as behind the glass; then the light gathers at the first stop.
    const lead = u < 0 ? 1 - smooth(-.5, -.06, u) : 0, far = Math.max(whole, 1 - smooth(.6, .95, arrive)).toFixed(3);
    world.style.transform = `rotateX(${cam.rx.toFixed(3)}deg) rotateY(${cam.ry.toFixed(3)}deg) scale3d(${cam.s},${cam.s},${cam.s}) translate3d(${-cam.x}px,${-cam.y}px,0)`;
    change(u, whole);
    const push = stops[no.plan].scene.push * (1 - smooth(0, .3, Math.abs(u - no.plan))), stay = 1 - smooth(0, .14, fallenAway), at = Math.max(0, u);
    // A picture that is only kept ready waits to be drawn until the camera rests, and in Safari one that is no longer
    // needed waits as long to be taken away: both cost a frame.
    const show = (el, v) => { if (v > 0 && el.fill && !el.full) { if (v > .002) el.fill(); else v = 0; } if (steady && v <= 0 && still < 60 && el._visibility === 'visible') { v = .002; dusk = true; } set(el, 'visibility', v > 0 ? 'visible' : 'hidden'); if (v > 0) set(el, 'opacity', Math.max(.002, v).toFixed(3)); };
    for (const stop of stops) {
      const distance = Math.abs(at - stop.index), near = 1 - smooth(.22, .78, distance);
      const lit = Math.max(near, whole, lead), dim = mix(.4, 1, lit) * stay, come = ORDER.indexOf(stop.index) < brought;
      // One place holds the page while it is answered and while it is published.
      const other = !come || (stop.index === no.answer ? u >= 2.5 : stop.index === no.publish ? u < 2.5 && whole === 0 : false);
      set(hits[stop.index], 'visibility', other ? 'hidden' : 'visible');
      const photo = !other && !stop.live && (whole > 0 || primed && u > LAST - .5);
      // On the way back from the board every window gives way to its picture, the last one too.
      const away = stop.live && u > LAST ? smooth(.03, .2, u - LAST) : 0;
      const live = !other && (stop.live || !steady && distance < .98) && !photo && away < 1 && !(stop.index && lead > .7), shown = dim * stop.form;
      // In Safari a window travels as its pictures: further down as it begins, further up as it was left. They are drawn
      // unseen before they are needed: a picture's first showing costs a frame there.
      const beside = steady && !other && whole === 0 && distance < 1.35, k = beside ? dim * stop.still * (1 - lead) : 0, least = beside ? .002 : 0;
      if (away || primed && stop.index === LAST) show(stop.photo, dim); else show(stop.photo, photo ? whole > 0 ? dim * smooth(0, .25, whole) : .002 : lead > 0 && stop.index && !other ? dim * Math.min(1, lead * 1.6) : stop.over ? Math.max(least, k * (stop.gone ? stop.left : 1)) : 0);
      if (stop.gone) show(stop.gone, stop.over ? Math.max(least, k) : 0);
      set(stop.box, 'visibility', live ? 'visible' : 'hidden'); if (live) set(stop.box, 'opacity', clamp(shown * stop.fade * (1 - away), .001, FULL).toFixed(3));
      set(stop.section, 'transform', `translateZ(${mix(-90, 0, lit).toFixed(2)}px)`);
      if (stop.side) { set(stop.side, 'visibility', live ? 'visible' : 'hidden'); if (live) set(stop.side, 'opacity', (dim * stop.fade * (1 - away)).toFixed(3)); }
      if (stop.edge) { const line = photo || live || !other && u < 0 ? far * dim * stop.form : 0; set(stop.edge, 'visibility', line > 0 ? 'visible' : 'hidden'); if (line) { set(stop.edge, 'opacity', line.toFixed(3)); const shade = !live || lead > 0 && stop.index > 0; if (stop.edge._shade !== shade) { stop.edge._shade = shade; stop.edge.classList.toggle('shade', shade); } } }
      if (stop.index) { if (stop.bare) show(stop.bare, stop.over ? 0 : Math.max(least, k)); if (stop.first) show(stop.first, stop.over ? 0 : Math.max(least, k * stop.made)); }
      else {
        // Back up to the first screen, the first stop takes on the frame it began with: the glass shows that one. It comes
        // row by row, as a terminal draws itself again.
        const began = smooth(-.05, -.3, u), pictured = beside && !stop.over ? stop.still : 0;
        show(stop.first, other || whole > 0 ? 0 : began > 0 ? dim : dim * pictured);
        set(stop.first, 'clipPath', pictured === 1 || began === 1 || began === 0 ? 'none' : `inset(0 0 ${Math.max(0, stop.place.h - Math.ceil(began * stop.place.h / 15) * 15)}px 0)`);
      }
      const words = near * near * (1 - whole) * (stop.index === no.plan ? 1 - push : 1);
      if (stop.views) { set(stop.views, 'visibility', words > 0 && live ? 'visible' : 'hidden'); set(stop.views, 'opacity', words.toFixed(3)); }
      const said = words * smooth(.75, 1, arrive);
      set(stop.title, 'visibility', said > 0 || live && distance < 1.02 ? 'visible' : 'hidden'); set(stop.title, 'opacity', Math.max(.001, said).toFixed(3));
      if (said > 0) set(stop.title, 'transform', `translateZ(${(24 + 60 * (1 - near)).toFixed(2)}px)`);
    }
    // The window closes around the board, and empties.
    const close = smooth(LAST + .45, WHOLE, u);
    if (u < LAST - .5) primed = false;
    set(chrome, 'visibility', close > 0 || primed ? 'visible' : 'hidden'); if (close === 0 && primed) chrome.style.opacity = '.001';
    if (close > 0) {
      const k = 1 - close;
      chrome.style.transform = `scale(${1 + .16 * k},${1 + .34 * k})`; chrome.style.opacity = smooth(0, .7, close);
    }
    const bare = smooth(.22, .4, end);
    set(chrome.full, 'opacity', 1 - bare); set(chrome.bare, 'opacity', bare);
    set(footer, 'visibility', end > .12 || primed ? 'visible' : 'hidden'); set(footer, 'opacity', end > 0 ? '' : '.001');
    // Once unseen while the camera rests on the last stop, the tide and the keys are ready for the end.
    const least = primed || end > 0 ? .002 : 0;
    set(shore, 'opacity', Math.max(least, smooth(.8, .97, fallenAway)).toFixed(3));
    set(footer.querySelector('.last'), 'opacity', Math.max(least, smooth(.62, .84, end)).toFixed(3));
    set(footer.querySelector('.last'), 'pointerEvents', end > .9 ? 'auto' : 'none');
    if (end === 1 && !landed) { landed = true; document.dispatchEvent(new Event('align52:ident')); }
    if (end < .3 && landed) { landed = false; document.dispatchEvent(new Event('align52:ident-reset')); }
  }
  function paint(now) {
    frame = 0;
    if (document.hidden || calm()) { last = 0; return; }
    const dt = last ? Math.min(50, now - last) : 16;
    last = now; clock += dt;
    const want = wanted(), gap = want - u;
    u = Math.abs(gap) < .0004 ? want : u + gap * (1 - Math.exp(-dt / 1000 * (Math.abs(gap) > 1.6 ? 5 : 11)));
    const moving = u !== lastU || dirty; lastU = u; dirty = false;
    // The first screen draws the way here through its glass. The board stands behind it unseen, at the pose in which it
    // takes over: it comes one stop a frame, so that no single frame has to draw all of it, and stays ready.
    const shown = u > hero.COVER, near = !stood || u > hero.COVER - .7;
    if (shown) { brought = names.length; stood = true; } else if (brought < names.length) { brought++; dirty = true; } else stood = true;
    set(table, 'visibility', 'visible'); set(table, 'opacity', shown ? (hero.seen(u) === 1 ? steady ? '1' : '' : hero.seen(u).toFixed(3)) : '.001');
    if (root.hasAttribute('data-covered') !== shown) { root.toggleAttribute('data-covered', shown); for (const hit of hits) hit.style.pointerEvents = shown ? 'auto' : ''; document.dispatchEvent(new Event('align52:cover')); }
    if (!shown) {
      if (cells?.count) cells.draw([]);
      // The first scene begins again, out of sight, once the scroll rests.
      stoodAt = -1; for (const stop of stops) stop.over = false;
      const s = stops[0]; if (u === want && s.scene.mode !== 'ready') s.scene.rewind(); if (!steady) { s.live = true; s.fade = 1; }
      if (!near) { if (u !== want || dirty) schedule(); else last = 0; return; }
    }
    let busy = u !== want;
    const cam = camera(shown ? u : hero.COVER), whole = smooth(LAST + .3, LAST + .85, u), end = clamp(u - WHOLE);
    if (moving) arrange(shown ? u : hero.COVER);
    // The nearest stop plays. Windows are rebuilt and first drawn only while the camera rests: then the stop before and
    // the stop after are made ready, one in a frame, and come out of the dark.
    const here = Math.round(u), rests = u === want && u === here && here >= 0 && here <= LAST && still > 90;
    for (const stop of stops) {
      const s = stop.scene, distance = Math.abs(Math.max(0, u) - stop.index);
      // In Safari the window takes its picture's place once nothing moves any more.
      if (distance < .004 && u > -.004 && want === stop.index && (!steady || still > 60)) {
        // Coming down a stop begins; coming back up it stands as it was left, and a click plays it again.
        const again = stoodAt > stop.index;
        if (again && s.mode !== 'held') { if (s.mode !== 'rest') s.finish(); s.act.stand?.(s); s.mode = 'held'; dirty = true; }
        else if (!again && (s.mode === 'rest' || s.mode === 'left')) { s.rewind(); dirty = true; }
        if (!stop.live || stop.fade < 1 || stop.still) { stop.live = true; stop.fade = 1; stop.still = 0; dirty = true; }
        stoodAt = stop.index;
        if (s.mode === 'ready') s.play();
        if (!stop.section.classList.contains('playing')) for (const o of stops) o.section.classList.toggle('playing', o === stop);
      }
      if (distance > .9 && s.mode === 'play') s.mode = 'left';
      // Under the camera that pulls back the last scene holds still.
      if (distance < .9 && !(stop.index === LAST && u > LAST + .01) && s.tick(dt)) busy = true;
      if (s.air.length && distance < .9) { for (const one of s.air) air.push(one); }
      if (s.wall && distance < .5) air.push({ ...s.wall, thin: smooth(.03, .42, distance) });
      if (stop.fade < 1) { stop.fade = Math.min(1, stop.fade + dt / 320); dirty = busy = true; }
      if (stop.live && distance > 1.4) { stop.live = false; stop.still = 1; dirty = true; }
    }
    if (u === want && u >= WHOLE) stoodAt = WHOLE;
    if (dusk && still > 90) { dusk = false; dirty = busy = true; }
    if (rests) {
      for (const s of stops) if (s.over !== s.index < here) { s.over = !s.over; dirty = busy = true; }
      if (steady) {
        // The stops beside this one turn into their pictures, and are made ready behind them.
        for (const s of stops) if (s.index !== here && s.live) { s.still = Math.min(1, s.still + dt / 320); dirty = busy = true; if (s.still === 1) s.live = false; }
      }
      // The pictures of the two stops ahead and of the two behind are drawn, those further away let go.
      if (steady) for (const s of stops) for (const [i, on] of [[s.first, 1], [s.bare, 1], [s.gone, -1]]) if (i && (i !== s.first || s.index)) { const far = (s.index - here) * on; if (far < 1 || far > 2) i.empty(); else if (i.fill()) { dirty = busy = true; break; } }
      // Of the two beside, the one further down waits at its beginning, the one further up stands as it was left.
      const right = (s) => s.index === here + 1 ? s.scene.mode === 'ready' : s.scene.mode === 'rest' || s.index === here - 1 && s.scene.mode === 'held';
      const work = stops.find((s) => s.index !== here && (steady ? !s.live : true) && !right(s)) ?? (steady ? null : stops.find((s) => Math.abs(here - s.index) === 1 && !s.live)), link = LINKS.find((l) => l.b === here);
      if (work) {
        if (!right(work)) { if (work.scene.mode !== 'rest') work.scene.finish(); if (work.index === here + 1) work.scene.rewind(); }
        if (!steady && Math.abs(here - work.index) === 1 && !work.live) { work.live = true; work.fade = 0; }
        dirty = busy = true;
      } else if (link && cells && learned && stops[here].scene.mode === 'held' && !back(link) && still > 200) { seen(link); busy = true;
      } else if (here === LAST && !primed) { primed = true; for (const el of [chrome, footer]) set(el, 'visibility', 'visible'); chrome.style.opacity = '.001'; set(footer, 'opacity', '.001'); sea.draw(0, 1); dirty = busy = true; }
    }
    if (cells && (air.length || flown)) { if (moving || air.some((a) => !a.keep || a.p < 1) || flown !== air.length) cells.draw(air, cam, [W / 2, NAV + (H - NAV) / 2]); flown = air.length; }
    if (!moving) for (const stop of stops) if (stop.scene.air.length || stop.scene.wall) { for (let i = air.length; i--;) if (stop.scene.air.includes(air[i]) || air[i].keep) air.splice(i, 1); }
    if (fallenAway > .8) { sway = fallenAway === 1 ? sway + dt : 0; sea.draw(sway / 1000, 1); busy = true; }
    for (let i = rings.length; i--;) { rings[i].age += dt; if (rings[i].age > 1500) rings.splice(i, 1); }
    if (rings.length) busy = true;
    if (ground && (moving || rings.length || cool > 0)) {
      const i = clamp(Math.round(u), 0, LAST), p = stops[i].place, near = 1 - smooth(.2, .7, Math.abs(u - i));
      light.set([p.x + p.w / 2, p.y + p.h / 2, Math.max(p.w, p.h) * .78, .9 * near * (1 - whole)]);
      ringData.fill(0);
      rings.forEach((r, n) => { const t = r.age / 1500, e = 1 - Math.pow(1 - t, 2); ringData.set([r.x, r.y, 60 + 760 * e, r.strength * (1 - t) * (1 - t)], n * 4); });
      cool = hero.warm(u);
      ground.draw({ alpha: 1, warm: cool, fall: end ? smooth(.02, .5, end) : 0, origin: [W / 2, NAV + (H - NAV) / 2], plane: lay(cam), light, rings: ringData, tones });
    }
    // While nothing moves, text is drawn again at its exact size.
    still = moving ? 0 : still + dt;
    const rest = still > 160;
    if (!steady && world.classList.contains('moving') === rest) world.classList.toggle('moving', !rest);
    if (busy || moving || dirty || still <= 180) schedule();
    else last = 0;
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(paint); }

  function settle() {                       // Reduced motion: the stops stand one under the other, at their last frame.
    const on = reduce.matches;
    root.classList.toggle('flat', on);
    for (const { section, title, box, side, place: p, scene } of stops) {
      if (!on) { box.style.marginLeft = ''; section.style.cssText = `left:${p.x}px;top:${p.y}px;width:${p.w}px;height:${p.h}px`; box.style.opacity = ''; continue; }
      scene.finish(); title.style.cssText = ''; section.style.width = section.style.height = section.style.left = section.style.top = ''; box.style.opacity = box.style.transform = box.style.visibility = ''; section.style.transform = section.style.visibility = ''; box.style.marginLeft = p.look ? -p.look[0] + 'px' : ''; box.style.visibility = ''; if (side) side.style.visibility = '';
      const w = p.look ? p.look[2] : p.w; section.style.setProperty('--w', w); section.style.setProperty('--z', Math.min(1, world.clientWidth / w)); section.style.setProperty('--h', p.look ? p.look[3] : p.h);
      if (side) side.style.opacity = '';
    }
    if (on) {
      for (const link of LINKS) for (const el of [...link.into?.() ?? [], ...link.outof?.() ?? []]) { el.style.opacity = ''; delete el._opacity; }
      cells?.draw([]); shore.style.opacity = '';
      track.style.height = ''; world.style.transform = world.style.opacity = ''; table.style.visibility = world.style.visibility = footer.style.visibility = footer.style.opacity = footer.querySelector('.last').style.cssText = '';
      for (const s of stops) for (const el of [s.section, s.box, s.title, s.side, s.views, s.edge, s.photo, s.first, s.bare, s.gone, shore, world, footer, chrome].filter(Boolean)) for (const k of Object.keys(el)) if (k[0] === '_') delete el[k]; sea.draw(0, 1);
    }
  }
  // Reading the preference between its change and the event that reports it swallows the event in Chromium: whoever
  // reads it here also acts on it.
  function calm() { const on = reduce.matches; if (on !== root.classList.contains('flat')) queueMicrotask(begin); return on; }
  function begin() { settle(); if (reduce.matches) { cancelAnimationFrame(frame); frame = 0; root.removeAttribute('data-covered'); return; } measure(); u = wanted(); lastU = null; schedule(); }
  await mount();
  // Every picture the flights read is loaded before the first of them.
  const { fragments: every, scenes: steps } = window.A52Scene.parts;
  let learned = false;
  window.A52Cells.learn(Object.values(every).map((f) => f.html).join('') + JSON.stringify(steps)).then(() => { learned = true; again(); });
  await document.fonts.ready;
  begin();
  addEventListener('resize', () => { if (calm()) { settle(); return; } const at = u; measure(); u = at; schedule(); });
  addEventListener('scroll', () => { if (!calm()) schedule(); }, { passive: true });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !reduce.matches) schedule(); });
  reduce.addEventListener('change', begin);

  // A thing on the board can be clicked: the camera goes to it. So can the address of a stop.
  const go = (i, behavior = 'smooth') => scrollTo({ top: scrollFor(i), behavior });
  world.addEventListener('click', (e) => { const i = stops.findIndex((s) => s.section.contains(e.target)), s = stops[i]?.scene; if (i < 0) return; if (Math.abs(u - i) > .3) go(i); else if (u === i && s.mode === 'held') { s.rewind(); s.play(); dirty = true; schedule(); } });
  const named = () => { const i = names.indexOf(location.hash.slice(1)); if (i >= 0 && !reduce.matches) go(i, 'instant'); };
  addEventListener('hashchange', named); named();
  footer.addEventListener('focusin', () => { if (!reduce.matches && u < END - .1) scrollTo({ top: root.scrollHeight, behavior: 'instant' }); });
  /** For the pictures of the stops (scripts/render-stills.cjs), without motion: a stop before it plays, or before it is made. */
  function pose(name, kind) {
    if (kind === '-gone') { const stop = stops[no[name]], parts = LINKS.find((l) => l.a === stop.index)?.outof?.() ?? []; stop.scene.finish(); for (const el of LINKS.find((l) => l.a === stop.index)?.outof?.() ?? []) el.style.opacity = 0; return parts.length > 0; }
    const stop = stops[no[name]], link = LINKS.find((l) => l.b === stop.index), parts = () => link?.into?.() ?? [];
    stop.scene.rewind();
    for (const el of parts()) el.style.opacity = kind === '-bare' ? 0 : '';
    return kind !== '-bare' || parts().length > 0;
  }
  window.A52Board = { pose, look: () => { if (!cells) return null; const list = LINKS.map((l) => ({ flight: l.flight, p: clamp((u - l.at[0]) / (l.at[1] - l.at[0])) })); cells.draw(list, camera(u), [W / 2, NAV + (H - NAV) / 2]); return cells.look(); }, get u() { return u; }, get first() { return cams[0]; }, stops, links: LINKS, get cells() { return cells; }, scrollFor, at: where, schedule, END, WHOLE };
})();
