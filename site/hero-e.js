// The first screen: the folded-ribbon A as a ribbon of glass lying over the page's own board. The board behind it is
// a photograph of the canvas the page travels over afterwards (scripts/render-hero-e.cjs), seen through the camera
// that canvas.js takes over: scrolling carries the eye through the glass and down to the first stop.
// This file holds the way of the eye, the clock and the install controls; hero-e-glass.js draws. Everything on the
// screen is a function of the scroll, the pointer and the clock.
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id), root = document.documentElement;
  const stage = $('stage'), canvas = $('gl'), hero = $('hero'), passage = $('passage');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width: 999px)').matches;   // The phone's page: one narrow window (phone.js).
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), mix = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a)); return u * u * (3 - 2 * u); };
  const glide = (t) => t * t * t * (t * (6 * t - 15) + 10);
  const rad = Math.PI / 180;

  // ── Where the eye, the board and the glass are, for a place in the scroll. `u` is canvas.js's own measure: 0 at the
  // first stop, below -1 on the first screen. The board's camera is in the canvas's pixels.
  const NAV = 64, DEPTH = 1500, FLOOR = -150, LEG = 1.17, LEAD = .62;
  const bare = () => root.classList.contains('nogl');
  const cover = () => ready ? -.60 : -.98;  // From here on the canvas itself is on the screen, at the same pose.
  const UNIT = 720;                        // The letter's height the numbers below are made for.
  const TUNE = { x: 3420, y: 1330, s: .72, rx: 14, ry: -12, rz: -5, depth: .034, round: .040, dome: .004, index: 1.46, spread: .12, shine: 1, night: .05, views: [[3286, 1408, .80, 0], [4788, 294, 1.12, 0], [2985, 1350, 1.12, 0]] };
  const GAP = 330, REST = narrow ? { x: 1300, y: 2400, s: .66 } : TUNE;
  let W = 0, H = 0, dpr = 1, box = null, quality = 1;
  const start = () => -1 - ((passage.offsetHeight - innerHeight) / innerHeight - LEAD) / LEG;
  const travelled = (u) => clamp((u - start()) / -start());      // 0 at the top, 1 at the first stop.

  // The letter's place comes from the style sheet (.glass in hero-e.css), so that the still and the glass share it.
  function layout() {
    W = stage.clientWidth; H = stage.clientHeight; dpr = Math.min(devicePixelRatio || 1, 2, Math.sqrt(8.3e6 / (W * H))) * quality;   // No more pixels than a 4K screen has.
    const at = stage.getBoundingClientRect(), range = document.createRange(); range.selectNodeContents(hero.querySelector('.intro'));
    const b = range.getBoundingClientRect(), g = $('glass');
    if (!b.width && box) return;
    box = { size: g.offsetHeight, x: g.offsetLeft, y: g.offsetTop, words: [b.left - at.left, b.top - at.top, b.right - at.left, b.bottom - at.top] };
  }
  const guess = () => { const s = Math.min(W * .86 / 1278, (H - NAV) * .82 / 740, 1.12); return narrow ? { x: 494, y: 290, s: Math.min((W - 32) / 448, 1) } : { x: 639, y: 460 - 40, s }; };
  /** The board's camera at u (−start … 0). canvas.js moves the canvas with it from COVER on. */
  function pose(u, end = window.A52Board?.first ?? guess()) {
    const f = travelled(u), k = box.size / UNIT;
    const e = glide(clamp((f - .16) / .84)), bow = Math.sin(Math.PI * e), rest = REST.s * k;
    const cam = { x: mix(REST.x, end.x, e), y: mix(REST.y, end.y, e), s: Math.exp(mix(Math.log(rest), Math.log(end.s), e) - .10 * bow) };
    cam.rx = mix(TUNE.rx, 0, e) + 24 * bow * (1 - e * .4); cam.ry = mix(TUNE.ry, 0, smooth(.1, 1, e)) * (1 - .2 * bow); cam.rz = mix(TUNE.rz, 0, smooth(.1, .56, f));
    const o = smooth(.12, .56, f);
    cam.ox = mix(box.x, W / 2, o); cam.oy = mix(box.y, NAV + (H - NAV) / 2, o); cam.eye = mix(DEPTH * k, DEPTH, o);
    return cam;
  }
  // The soft light behind the first stop, as site/ground.js takes it: where, how wide, how strong.
  const LIGHT = narrow ? [494, 320, 500, .9] : [639, 460, 997, .9];
  const warm = (u) => { const f = travelled(u); return smooth(.30, .52, f) * (1 - smooth(.62, .97, f)); };

  function rotation(rx, ry, rz) {          // rotateX · rotateY · rotateZ, as CSS applies them; three columns.
    const a = rx * rad, b = ry * rad, c = rz * rad, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b), cc = Math.cos(c), sc = Math.sin(c);
    return [cb * cc, sa * sb * cc + ca * sc, -ca * sb * cc + sa * sc, -cb * sc, -sa * sb * sc + ca * cc, ca * sb * sc + sa * cc, sb, -sa * cb, ca * cb];
  }
  const transposed = (m) => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
  const apply = (m, v) => [0, 1, 2].map((i) => m[i] * v[0] + m[3 + i] * v[1] + m[6 + i] * v[2]);

  // Where each face looks: the left leg straight through at the running terminal, the fold at the board's pages, the
  // right leg at the sessions of every machine. x, y on the canvas and how much wider it sees than the eye would.
  const LOOKS = [[-.170, .06], [.125, -.165], [.300, .235]];
  const CLOSE = narrow ? [1076, 2090, 448, 640] : [2860, 1110, 1132, 640];
  const VIEWS = narrow ? [[1226, 2385, .84, 0], [1004, 1340, 1.15, 0], [1838, 2440, 1.35, 0]] : TUNE.views;
  const faces = new Float32Array(12), under = new Float32Array(6);
  function gaze(turn, from, eye, place) {
    LOOKS.forEach(([x, y], i) => {
      const d = apply(turn, [place[0] + x * box.size - eye[0], place[1] + y * box.size - eye[1], -eye[2]]), t = -from[2] / d[2], at = [from[0] + d[0] * t, from[1] + d[1] * t];
      under.set(at, i * 2); faces.set(VIEWS[i] ?? [...at, 1, 0], i * 4);
    });
  }

  // ── Terminals that run behind the glass: rows of fifteen pixels, cells of eight. The lines are the recorded ones, by
  // their lengths; while an agent writes they move up and come round again. A scroll brings each back to its picture.
  const RUNS = narrow ? [
    { x: 1092, y: 2170, w: 416, lines: [51, 0, 45, 0, 50, 52, 52, 23, 0, 50, 50, 6, 0, 40, 0, 26, 0, 50], wait: 2.4 },
  ] : [
    { x: 3128, y: 1190, w: 848, lines: [83, 80, 20, 84, 0, 83, 13, 0, 46, 63, 50, 63, 62, 0, 79, 83, 23, 83, 80, 10], wait: 2.4 },
    { x: 1406, y: 280, w: 672, lines: [0, 81, 80, 83, 28, 0, 82, 80, 81, 83, 78, 23, 78, 80, 58, 0, 82, 81, 0], wait: 5 },
    { x: 1536, y: 1240, w: 668, lines: [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 0, 52, 51, 0, 46, 40, 0, 31], wait: 8 },
  ];
  const terms = new Float32Array(16), runs = new Float32Array(16);
  RUNS.forEach((r, i) => { terms.set([r.x, r.y, r.w, r.lines.length * 15], i * 4); r.k = 0; r.cells = 1e3; });
  function type(dt, home) {
    RUNS.forEach((r, i) => {
      const n = r.lines.length, whole = r.k === 0 && r.cells >= r.lines[n - 1];
      if (home && whole) { r.cells = 1e3; r.wait = Math.max(r.wait, 1.2); }
      else if (home) { r.wait = 0; for (let left = dt * 5200; left > 0 && !(r.k === 0 && r.cells >= r.lines[n - 1]);) { const line = r.lines[(n - 1 + r.k) % n] + 30, go = Math.min(left, line - r.cells); left -= Math.max(go, 1); r.cells += go; if (r.cells >= line && r.k) { r.k = (r.k + 1) % n; r.cells = 0; } } }
      else if ((r.wait -= dt) <= 0) {
        const line = r.lines[(n - 1 + r.k) % n];
        r.cells = Math.min(r.cells, line + 1) + dt * 130;
        // A line done, the next begins; after a paragraph the agent thinks for a while.
        if (r.cells > line) { r.wait = line ? .06 + .05 * (r.k % 3) : .7 + .5 * (r.k % 4); r.k = (r.k + 1) % n; r.cells = 0; }
      }
      runs.set([r.k, r.cells, Math.sin(time * 6.5) > -.3 || r.wait <= 0 ? 1 : 0, 1], i * 4);
    });
  }

  // What lives in the glass (hero-e-glass.js): how bright the flakes are, how many, a flake's room and a CSS pixel in
  // letter heights. They come up slowly once the glass has taken the still's place, and are gone before it fills the screen.
  let since = 0;
  const fizz = (f) => [1.2 * smooth(.2, 1.6, time - since) * (1 - smooth(.07, .23, f)), .72, (narrow ? 42 : 54) / box.size, 1 / box.size];

  // ── One frame.
  let view = null, u = 0, frame = 0, last = 0, time = 0, visible = true, slow = 0, px = 0, py = 0, tx = 0, ty = 0, ready = false;
  const pulse = { at: -1, strength: 0, width: .07 };
  let beat = null, warmth = 0, close = false;   // close: the pointer or the keyboard is at the main key; the letter's foot lights up.
  /** A light runs along the ribbon, from the left foot over the fold to the right foot. */
  function flash(strength = 1, ms = 1150) { beat = { from: time, ms: ms / 1000, strength }; stir = { from: time, s: ms / 1000, strength }; }
  function shine() {
    if (!beat) { pulse.at = .03; pulse.strength = .42 * warmth; return; }
    const t = (time - beat.from) / beat.ms;
    if (t >= 1) { beat = null; pulse.at = .03; pulse.strength = .42 * warmth; return; }
    pulse.at = mix(-.12, 1.12, 1 - Math.pow(1 - t, 1.6)); pulse.strength = beat.strength * smooth(0, .08, t) * (1 - smooth(.72, 1, t));
  }
  // A press stirs them where its light passes; they settle within some three seconds.
  let stir = null;
  const stirred = () => { const t = stir ? (time - stir.from) / stir.s : 9; return t > 3 ? [0, 0] : [mix(-.12, 1.12, 1 - Math.pow(1 - Math.min(t, 1), 1.6)), stir.strength * (1 - smooth(.8, 3, t))]; };
  function state(now) {
    shine();
    const f = travelled(u), cam = pose(u), dive = clamp((f - .02) / .56), k = box.size * Math.exp(Math.log(26) * Math.pow(dive, 1.55));
    const back = transposed(rotation(cam.rx, cam.ry, cam.rz)), turn = back.map((v) => v / cam.s), away = apply(turn, [0, 0, cam.eye]);
    // The eye goes through the left leg, where the ribbon is widest.
    const aim = [-.185, .05], hold = smooth(.0, .8, dive), sway = 1 - smooth(.0, .35, f);
    const yaw = (px * 11 + 3.2 * Math.sin(time * .42)) * sway - 6, pitch = (-py * 8 + 2. * Math.sin(time * .33 + 1.3)) * sway + 3, roll = .8 * Math.sin(time * .27) * sway - 14 * smooth(.1, 1, dive);
    const turnGlass = rotation(pitch, yaw, roll), shift = apply(turnGlass, [aim[0], aim[1], 0]);
    const gx = mix(box.x, W * .5 - shift[0] * k, hold), gy = mix(box.y, H * .5 - shift[1] * k, hold);
    const reach = k * .60 * (1 + GAP * box.size / UNIT / cam.eye * 1.2), inside = k * .085 > Math.hypot(W, H) * .5 * .75;
    const bx = Math.max(0, Math.floor((gx - reach) * dpr)), by = Math.max(0, Math.floor((gy - reach) * dpr));
    gaze(turn, [away[0] + cam.x, away[1] + cam.y, away[2]], [cam.ox, cam.oy, cam.eye], [box.x, box.y]);
    return {
      faces, under, dpr, time, eye: [cam.ox, cam.oy, cam.eye], from: [away[0] + cam.x, away[1] + cam.y, away[2]], turn,
      warm: warm(u), lift: 1 - smooth(.30, .58, f), light: [...LIGHT.slice(0, 3), LIGHT[3] * (1 - smooth(.2, .7, Math.abs(u)))], terms, runs,
      place: [gx, gy, GAP * box.size / UNIT * (1 - smooth(.1, .5, f)), k * (1 - GAP * box.size / UNIT * (1 - smooth(.1, .5, f)) / cam.eye)], hold: turnGlass,
      night: mix(TUNE.night, 1, smooth(.44, .56, f)), glow: 1 - smooth(.10, .40, f), calm: [box.words[0] - 26, box.words[1] - 26, box.words[2] + 26, box.words[3] + 26], sun: [.085 + px * .03, .095 + py * .03], beam: 1 + .5 * warmth + .6 * pulse.strength,
      glass: f < .60, filled: inside, box: [bx, by, Math.min(canvas.width, Math.ceil((gx + reach) * dpr)) - bx, Math.min(canvas.height, Math.ceil((gy + reach) * dpr)) - by],
      bend: 1 - smooth(.34, .56, f), depth: TUNE.depth, round: TUNE.round, dome: TUNE.dome, index: TUNE.index, spread: TUNE.spread, shine: 1 - smooth(.42, .56, f), pulse: [pulse.at, pulse.strength, pulse.width, 0],
      fizz: fizz(f), stir: stirred(),
    };
  }
  const wanted = () => { const pin = passage.offsetHeight - innerHeight; return Math.min(0, start() + scrollY / innerHeight / LEG); };
  function paint(now) {
    frame = 0;
    if (reduce.matches) return calm();
    if (document.hidden || !visible) { last = 0; return; }
    const dt = last ? Math.min(.05, (now - last) / 1000) : 1 / 60; last = now; time += dt;
    // The canvas eases the scroll once it stands; until then this does, in the same way.
    const board = window.A52Board, want = wanted();
    u = board ? Math.min(board.u, 0) : Math.abs(want - u) < .0004 ? want : u + (want - u) * (1 - Math.exp(-dt * 11));
    px += (tx - px) * (1 - Math.exp(-dt * 5)); py += (ty - py) * (1 - Math.exp(-dt * 5));
    warmth += ((close ? 1 : 0) - warmth) * (1 - Math.exp(-dt * 9));
    const f = travelled(u); type(dt, f > .03);
    dress(f);
    // Without the glass, or before it is there, the still stays where it is and only the words go.
    if (!ready) { if (u !== want) frame = requestAnimationFrame(paint); else last = 0; return; }
    if (root.hasAttribute('data-covered')) { last = 0; return; }   // Under the board nothing of the glass is seen; its event wakes this again.
    view.draw(state(now));
    if (canvas.hidden) canvas.hidden = false;
    slow = dt > .024 ? slow + 1 : Math.max(0, slow - 1);
    if (slow > 45 && quality > .5) { quality -= .25; slow = 0; fit(); }
    else if (slow > 150 && scrollY < 8) return plain();   // Too slow even so: the still is the better picture.
    frame = requestAnimationFrame(paint);
  }
  // Without motion the still stands. Whoever reads the preference also acts on it: in Chromium a reading between its
  // change and the event swallows the event.
  function calm() { cancelAnimationFrame(frame); frame = last = 0; canvas.hidden = true; hero._way = null; hero.style.cssText = ''; }
  function dress(f) {                      // The words lie nearer than the glass: the eye passes them first.
    const way = smooth(0, .26, f), seen = 1 - smooth(.06, .24, f);
    if (hero._way === way) return; hero._way = way;
    const x = (box.words[0] + box.words[2]) / 2 - W * .56, y = (box.words[1] + box.words[3]) / 2 - H * .5;
    hero.style.transform = way ? `${REST_AT()} translate3d(${(x * way * .62).toFixed(2)}px,${(y * way * .62).toFixed(2)}px,0) scale(${(1 + .62 * way).toFixed(4)})` : '';
    hero.style.opacity = seen; hero.style.visibility = seen < .01 ? 'hidden' : 'visible';
  }
  const REST_AT = () => matchMedia('(max-width:860px),(max-aspect-ratio:23/20)').matches ? '' : 'translateY(-52%)';
  function fit() { layout(); if (ready) view.size(Math.round(W * dpr), Math.round(H * dpr)); }
  function run() { if (reduce.matches) return calm(); if (!frame && visible && !document.hidden) { last = 0; frame = requestAnimationFrame(paint); } }

  /** Without the glass: its still stays, and the board comes in over it (canvas.js asks COVER and seen). */
  function plain() { ready = false; canvas.hidden = true; root.classList.add('nogl'); layout(); dispatchEvent(new Event('resize')); }
  async function cast() {
    view = window.A52Glass(canvas, narrow);
    if (!view) return plain();
    try { await view.load(CLOSE); } catch (error) { if (view?.gl?.isContextLost()) return; console.warn(error); return plain(); }
    if (reduce.matches) return;
    ready = true; since = time; fit(); u = wanted(); run(); if (scrollY < 8) flash(.7, 1500);
  }
  // A system may take the graphics away, from a tab in the background for one. The still stands in until they are back.
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); ready = false; canvas.hidden = true; });
  canvas.addEventListener('webglcontextrestored', cast);
  function begin() {
    if (view || reduce.matches || root.classList.contains('nogl')) return;
    view = true;
    const script = document.createElement('script'); script.src = 'hero-e-glass.js';
    script.onerror = plain; script.onload = cast;
    document.head.append(script);
  }

  // ── The install controls answer in the same material. site.js does the work; this only shows it.
  const key = $('primary-download'), cmd = hero.querySelector('.cmd'), line = $('line'), copy = cmd.querySelector('.copy');
  const lens = document.createElement('span'), pick = document.createElement('span'), inner = document.createElement('span');
  lens.className = 'lens'; pick.className = 'pick'; lens.setAttribute('aria-hidden', 'true'); pick.setAttribute('aria-hidden', 'true'); lens.append(inner); cmd.append(pick, lens);
  let passing = [];
  /** A small piece of the glass runs over the command; with `keep` the cells behind it stay selected for a moment. */
  function pass(keep) {
    passing.forEach((a) => a.cancel()); passing = [];
    if (reduce.matches || !line.textContent) return;
    const text = line.textContent, range = document.createRange(); range.selectNodeContents(line);
    const cell = range.getBoundingClientRect().width / text.length, end = text.length * cell, wide = 6 * cell, zoom = 1.42, left = line.offsetLeft;
    inner.textContent = pick.textContent = text;
    for (const el of [lens, pick]) { el.style.left = left + 'px'; el.style.top = line.offsetTop + 'px'; }
    const time = { duration: 520, easing: 'cubic-bezier(.35,.05,.3,1)', fill: 'both' }, inside = (x) => `translateX(${-(x + wide / 2) * zoom + wide / 2}px) scale(${zoom})`;
    passing.push(lens.animate([{ transform: `translateX(${-wide}px)`, opacity: 0 }, { opacity: 1, offset: .12 }, { opacity: 1, offset: .86 }, { transform: `translateX(${end}px)`, opacity: 0 }], time));
    passing.push(inner.animate([{ transform: inside(-wide) }, { transform: inside(end) }], time));
    if (keep) passing.push(pick.animate([{ clipPath: `inset(0 ${end + wide / 2}px 0 0)`, opacity: 1 }, { clipPath: `inset(0 ${-wide / 2}px 0 0)`, opacity: 1 }], time), pick.animate([{ opacity: 1 }, { opacity: 0 }], { delay: 1350, duration: 200, fill: 'forwards' }));
  }
  let sent = 0;
  for (const [name, on] of [['pointerenter', true], ['pointerleave', false], ['focus', true], ['blur', false]]) key.addEventListener(name, () => { close = on; });
  key.addEventListener('click', () => { clearTimeout(sent); key.classList.remove('sent'); void key.offsetWidth; key.classList.add('sent'); setTimeout(() => flash(1.1), 260); sent = setTimeout(() => key.classList.remove('sent'), 2400); });
  copy.addEventListener('click', () => { pass(true); flash(.55, 900); });
  new MutationObserver(() => { pass(false); flash(.4, 900); }).observe(line, { childList: true });

  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; run(); }).observe(passage);
  addEventListener('pointermove', (e) => { tx = e.clientX / innerWidth * 2 - 1; ty = e.clientY / innerHeight * 2 - 1; }, { passive: true });
  addEventListener('scroll', run, { passive: true });
  addEventListener('resize', fit);
  reduce.addEventListener('change', () => {
    if (reduce.matches) return calm();
    if (view && view !== true && !ready) cast(); else begin();
    run();
  });
  document.addEventListener('visibilitychange', run);
  document.addEventListener('align52:cover', run);
  /** The resting letter alone, as the still in its place shows it (scripts/render-hero-e.cjs). */
  function picture(wide, high, ratio) {
    const kept = [W, H, dpr, box, time, u];
    [W, H, dpr, time, u] = [wide * UNIT, high * UNIT, ratio, 0, start()]; box = { size: UNIT, x: W / 2, y: H / 2, words: [-9e3, -9e3, -8e3, -8e3] };
    RUNS.forEach((r, i) => runs.set([0, 1e3, 0, 1], i * 4)); beat = stir = null; warmth = px = py = 0;
    view.size(Math.round(W * dpr), Math.round(H * dpr)); view.draw(state(0));
    const data = canvas.toDataURL('image/png'); [W, H, dpr, box, time, u] = kept; fit();
    return data;
  }
  window.A52Hero = { pose, warm, start, LEAD, LEG, LIGHT, get COVER() { return cover(); }, seen: (u) => ready ? 1 : smooth(-.98, -.62, u), get u() { return u; }, get view() { return view; }, flash, picture, at(where) { const kept = u; u = where; const s = state(); u = kept; return s; } };
  layout(); u = wanted(); begin();
})();
