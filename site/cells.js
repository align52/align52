// The app's four pixel cells (ui/src/kit/dither.ts), as the way one thing on the page becomes another. A surface is read
// into cells of its own colours; they travel, and where they land they are the next surface. Where a cell stands is a
// function of the flight's progress alone, so every flight runs backward as well, and at either end nothing is drawn.
// The reader is the one of the page's raster version; the flights are drawn on the graphics card, in the board's space.
(() => {
  'use strict';
  const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  function threshold(x, y) {
    let n = Math.imul(x + 0x52, 0x27d4eb2d) ^ Math.imul(y + 0x9e37, 0x165667b1);
    n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
    n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
    return .84 * (bayer[(y & 3) * 4 + (x & 3)] + .5) / 16 + .16 * (((n ^ (n >>> 15)) >>> 0) / 4294967296);
  }

  // ── Reading a surface ──────────────────────────────────────────────────────────────────────────────────────────
  // Boxes, pictures, marks and words are drawn at one cell to the pixel, from the element's own layout.
  // A picture in fresh markup is not ready to be read in the same moment: these are.
  const pictures = new Map();
  const learn = (text) => Promise.all([...new Set(text.match(/assets\/[\w./-]+\.(?:webp|svg|png)/g) ?? [])].filter((src) => !pictures.has(src)).map((src) => { const i = new Image(); i.src = src; pictures.set(src, i); return i.decode().catch(() => {}); }));
  const pad = document.createElement('canvas'), pen = pad.getContext('2d', { willReadFrequently: true });
  const solid = (c) => c && !/^rgba\(.*, 0\)$|^transparent$/.test(c);
  const paths = new Map(), shape = (d) => { if (!paths.has(d)) paths.set(d, new Path2D(d)); return paths.get(d); };
  // A word is smaller than its cells, so a letter is only its place, its width and its height: every engine draws it alike.
  function letters(text, x, y, advance, high, colour) {
    pen.fillStyle = colour;
    const alpha = pen.globalAlpha;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === ' ' || c === '\u00a0') continue;
      if (/[\u2500-\u257f]/.test(c)) { pen.fillRect(x + i * advance, y - .5, advance, 1.4); continue; }
      const full = /[\u2580-\u259f]/.test(c), tall = /[A-Zbdfhklt0-9(){}\[\]|/$#%&]/.test(c), low = /[.,_:;'"`\-\u00b7]/.test(c);
      pen.globalAlpha = alpha * (full ? 1 : low ? .3 : .62);
      const h = full ? high : high * (tall ? .52 : low ? .16 : .4);
      pen.fillRect(x + i * advance, full ? y - high / 2 : y + high * .24 - h, advance * (full ? 1 : .8), h);
    }
    pen.globalAlpha = alpha;
  }
  function words(node, style) {
    const text = node.data;
    if (!text.trim()) return;
    const range = document.createRange(); range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter((r) => r.width > 1);
    if (!rects.length) return;
    const total = rects.reduce((n, r) => n + r.width, 0), line = text.replace(/\s+/g, ' ').trim();
    let at = 0;
    for (const r of rects) {
      const part = rects.length === 1 ? line : line.slice(at, at + Math.round(line.length * r.width / total));
      at += part.length;
      if (part) letters(part, r.x, r.y + r.height / 2, r.width / part.length, r.height, style.color);
    }
  }
  // A recorded screen is a grid already: one run of a colour is one stretch of letters.
  function screen(el, box, zoom) {
    const w = 8 * zoom, h = 15 * zoom, style = getComputedStyle(el), holder = document.createElement('div'), name = /^var\((--[\w-]+)\)$/;
    const of = (c) => name.test(c) ? style.getPropertyValue(name.exec(c)[1]) : c;
    el.innerHTML.split('\n').forEach((html, y) => {
      if (!html) return;
      holder.innerHTML = html;
      let x = 0;
      const run = (node, colour) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) { if (child.data.trim()) letters(child.data, box.x + x * w, box.y + (y + .5) * h, w, h, colour); x += child.data.length; continue; }
          const { color, background } = child.style;
          if (background) { pen.fillStyle = of(background); pen.fillRect(box.x + x * w, box.y + y * h, child.textContent.length * w, h); }
          run(child, of(color) || colour);
        }
      };
      run(holder, style.color);
    });
  }
  function draw(el, alpha, whole) {
    const style = getComputedStyle(el);
    if (style.display === 'none') return;
    const own = alpha * (whole ? 1 : parseFloat(style.opacity));
    if (own < .04) return;
    const r = el.getBoundingClientRect();
    pen.save(); pen.globalAlpha = own;
    if (r.width && r.height) {
      if (solid(style.backgroundColor)) { pen.fillStyle = style.backgroundColor; pen.fillRect(r.x, r.y, r.width, r.height); }
      const wash = /gradient\([^]*?((?:rgba?|color)\([^)]*\))/.exec(style.backgroundImage);
      if (wash && !/^rgba\(0, 0, 0, 0\)/.test(wash[1])) { pen.fillStyle = wash[1]; pen.fillRect(r.x, r.y, r.width, r.height); }
      for (const [side, x, y, w, h] of [['Top', r.x, r.y, r.width, 1], ['Bottom', r.x, r.bottom - 1, r.width, 1], ['Left', r.x, r.y, 1, r.height], ['Right', r.right - 1, r.y, 1, r.height]])
        if (parseFloat(style['border' + side + 'Width']) && solid(style['border' + side + 'Color'])) { pen.fillStyle = style['border' + side + 'Color']; pen.fillRect(x, y, w, h); }
      const picture = el.localName === 'img' ? pictures.get(el.getAttribute('src')) ?? el : el.localName === 'canvas' && el.width ? el : null;
      if (picture && (picture === el && el.localName === 'canvas' || picture.complete && picture.naturalWidth)) try { pen.drawImage(picture, r.x, r.y, r.width, r.height); } catch {}
      if (/hidden|clip/.test(style.overflowX)) { pen.beginPath(); pen.rect(r.x, r.y, r.width, r.height); pen.clip(); }
    }
    if (el.classList.contains('xterm-rows')) screen(el, r, el.offsetWidth ? r.width / el.offsetWidth : 1);
    else if (el.localName === 'svg') {
      // Its own matrix carries a mark from the drawing's units to the element's, the element's box the rest of the way.
      const zoom = r.width / (parseFloat(style.width) || r.width);
      for (const part of el.querySelectorAll('path,use,rect,circle')) {
        if (part.closest('defs,clipPath,mask,pattern')) continue;
        const s = getComputedStyle(part), box = part.getBoundingClientRect(), fill = s.fill !== 'none' ? s.fill : s.stroke;
        if (!solid(fill) || !box.width) continue;
        pen.fillStyle = pen.strokeStyle = fill.startsWith('url') ? '#e4e5ea' : fill;
        const d = part.getAttribute('d') ?? document.getElementById(part.getAttribute('href')?.slice(1))?.getAttribute('d'), m = d && part.getCTM?.();
        if (m) {
          pen.save(); pen.translate(r.x, r.y); pen.scale(zoom, zoom); pen.transform(m.a, m.b, m.c, m.d, m.e, m.f);
          if (s.fill !== 'none') pen.fill(shape(d)); else { pen.lineWidth = parseFloat(s.strokeWidth) || 1; pen.stroke(shape(d)); }
          pen.restore();
        } else { pen.globalAlpha = own * .6; pen.fillRect(box.x, box.y, box.width, box.height); pen.globalAlpha = own; }
      }
    } else for (const child of el.childNodes) {
      if (child.nodeType === 3) words(child, style);
      else if (child.nodeType === 1) draw(child, own);
    }
    pen.restore();
  }
  // The lit cells of `parts` in the box around them (or `clip`), measured from `origin`, each `cell` wide.
  // `lift` brings an interface's quiet greys up to where a cell shows.
  function read(parts, cell, origin, { lift = 1.6, floor = 22, keep = 1, clip } = {}) {
    parts = [parts].flat().filter(Boolean);
    const rects = clip ? [clip] : parts.map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height);
    if (!rects.length) return { x: [], y: [], c: [], n: 0 };
    const left = Math.min(...rects.map((r) => r.x)), top = Math.min(...rects.map((r) => r.y));
    const cols = Math.ceil((Math.max(...rects.map((r) => r.x + r.width)) - left) / cell), rows = Math.ceil((Math.max(...rects.map((r) => r.y + r.height)) - top) / cell);
    pad.width = Math.max(1, cols); pad.height = Math.max(1, rows);
    pen.setTransform(1 / cell, 0, 0, 1 / cell, -left / cell, -top / cell);
    for (const el of parts) draw(el, 1, true);
    const { data } = pen.getImageData(0, 0, pad.width, pad.height), x = [], y = [], c = [];
    for (let j = 0, i = 0; j < pad.height; j++) for (let k = 0; k < pad.width; k++, i += 4) {
      const a = data[i + 3] / 255, r = data[i] * a, g = data[i + 1] * a, b = data[i + 2] * a, high = Math.max(r, g, b);
      // A dark plane is a thin raster, as in the app; what is drawn on it stays whole.
      if (high < floor || threshold(k, j) > (high < 70 ? .22 + .78 * (high - floor) / (70 - floor) : 1) * keep) continue;
      const more = Math.min(lift, 255 / high);    // Brighter in its own hue: no channel is cut off.
      x.push(left - origin.x + (k + .5) * cell); y.push(top - origin.y + (j + .5) * cell); c.push(r * more, g * more, b * more);
    }
    return { x, y, c, n: x.length };
  }

  // ── Flights ────────────────────────────────────────────────────────────────────────────────────────────────────
  const TAIL = 3;
  const vertex = `#version 300 es
  precision highp float;
  layout(location=0) in vec2 a_from; layout(location=1) in vec2 a_to; layout(location=2) in vec3 a_first; layout(location=3) in vec3 a_last; layout(location=4) in vec2 a_seed;
  uniform float u_p, u_spread, u_bend, u_stay, u_enter, u_leave, u_dim, u_flat, u_z, u_thin; uniform vec3 u_cam; uniform vec4 u_turn; uniform vec2 u_grid, u_origin; uniform float u_cell;
  out vec4 v_c;
  void main() {
    float tail = float(gl_VertexID), p = u_p - tail * .011;
    float t = clamp((p - a_seed.x * u_spread) / (1. - u_spread), 0., 1.), m = t < .5 ? 4. * t * t * t : 1. - pow(2. - 2. * t, 3.) / 2.;
    vec2 way = a_to - a_from; float far = length(way);
    vec2 side = far > 0. ? vec2(-way.y, way.x) / far : vec2(0.);
    float swing = sin(3.14159265 * m) * min(1., far / 180.) * u_bend * (.55 + .9 * a_seed.y);
    vec3 at = vec3(mix(a_from, a_to, m) + side * swing, u_z * (1. - m));
    vec2 on;
    if (u_flat > .5) on = at.xy;
    else {
      vec3 v = (at - vec3(u_cam.xy, 0.)) * u_cam.z;
      float x = v.x * u_turn.z + v.z * u_turn.w, z = -v.x * u_turn.w + v.z * u_turn.z, y = v.y * u_turn.x - z * u_turn.y; z = v.y * u_turn.y + z * u_turn.x;
      on = u_origin + vec2(x, y) * 1500. / (1500. - z);
    }
    // At rest a cell shows by its threshold, so a surface breaks up and closes in the app's own raster.
    bool moving = t > 0. && t < 1.;
    float show = 1.;
    if (t <= 0.) show = u_stay > .5 && smoothstep(0., u_enter, u_p) > a_seed.y ? 1. : 0.;
    else if (t >= 1. && u_leave > 0.) show = 1. - smoothstep(1. - u_leave, 1., u_p) > a_seed.y ? 1. : 0.;
    if (a_seed.y < u_thin) show = 0.;
    if (tail > 0. && !moving) show = 0.;
    vec2 grid = (floor(on / u_cell) + .5) / u_grid * 2. - 1.;
    gl_Position = show > 0. ? vec4(grid.x, -grid.y, 0., 1.) : vec4(9., 9., 9., 1.);
    gl_PointSize = 1.;
    v_c = vec4(mix(a_first, a_last, m) * pow(.5, tail) * u_dim, 1.);
  }`;
  const fragment = '#version 300 es\nprecision mediump float; in vec4 v_c; out vec4 o; void main() { o = v_c; }';

  function Cells(canvas, cell = 4) {
    const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    const program = gl.createProgram();
    for (const [kind, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) { const s = gl.createShader(kind); gl.shaderSource(s, text); gl.compileShader(s); gl.attachShader(program, s); }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    const at = Object.fromEntries(['p', 'spread', 'bend', 'stay', 'enter', 'leave', 'dim', 'flat', 'z', 'thin', 'cam', 'turn', 'grid', 'origin', 'cell'].map((n) => [n, gl.getUniformLocation(program, 'u_' + n)]));
    gl.enable(gl.BLEND); gl.blendEquation(gl.MAX);
    let cols = 0, rows = 0, shown = 0;
    // The empty layer stays: taking it away would have the browser build its layers again in the middle of the way.
    canvas.hidden = false;
    return {
      get count() { return shown; }, cell,
      resize(w, h) {
        cols = Math.ceil(w / cell); rows = Math.ceil(h / cell);
        // One pixel is one cell: the picture is small, and the page draws it four times as large.
        canvas.width = cols; canvas.height = rows; canvas.style.width = cols * cell + 'px'; canvas.style.height = rows * cell + 'px';
        gl.viewport(0, 0, cols, rows);
      },
      // Every cell of `to` comes from a cell of `from`, near ones from near ones, so a surface leaves in streams.
      flight(from, to, { spread = .5, bend = 34, along = [1, .35], zoom = false, stay = true, enter = .12, leave = .12, flat = false, z = 0, most = 14000 } = {}) {
        if (!from.n || !to.n) return null;
        const n = Math.min(most, Math.max(to.n, Math.min(from.n, most)));
        const order = (set) => {
          const keys = new Float32Array(set.n), index = new Uint32Array(set.n);
          for (let i = 0; i < set.n; i++) { keys[i] = set.x[i] * along[0] + set.y[i] * along[1] + 46 * threshold(i & 1023, i >> 10); index[i] = i; }
          return index.sort((a, b) => keys[a] - keys[b]);
        };
        const a = order(from), b = order(to), data = new ArrayBuffer(n * 32), f = new Float32Array(data), c = new Uint8Array(data);
        // `zoom`: the same thing smaller or larger. Each cell comes from its own place in the other picture.
        const box = (set) => { let l = 1e9, t = 1e9, r = -1e9, d = -1e9; for (let i = 0; i < set.n; i++) { l = Math.min(l, set.x[i]); r = Math.max(r, set.x[i]); t = Math.min(t, set.y[i]); d = Math.max(d, set.y[i]); } return [l, t, Math.max(1, r - l), Math.max(1, d - t)]; };
        const A = zoom && box(from), B = zoom && box(to), step = zoom && Math.max(A[2], A[3]) / 90, near = new Map();
        if (zoom) for (let i = 0; i < from.n; i++) near.set(Math.round(from.x[i] / step) + '|' + Math.round(from.y[i] / step), i);
        for (let i = 0; i < n; i++) {
          const p = b[Math.floor(i * to.n / n)];
          let q = a[Math.floor(i * from.n / n)], x = from.x[q], y = from.y[q];
          if (zoom) { x = A[0] + (to.x[p] - B[0]) / B[2] * A[2]; y = A[1] + (to.y[p] - B[1]) / B[3] * A[3]; q = near.get(Math.round(x / step) + '|' + Math.round(y / step)) ?? q; }
          const seed = threshold(Math.round(to.x[p] / cell), Math.round(to.y[p] / cell)), o = i * 8;
          f[o] = x; f[o + 1] = y; f[o + 2] = to.x[p]; f[o + 3] = to.y[p];
          for (let k = 0; k < 3; k++) { c[i * 32 + 16 + k] = from.c[q * 3 + k]; c[i * 32 + 20 + k] = to.c[p * 3 + k]; }
          f[o + 6] = .62 * i / n + .38 * seed; f[o + 7] = .02 + .96 * seed;
        }
        const array = gl.createVertexArray(), buffer = gl.createBuffer();
        gl.bindVertexArray(array); gl.bindBuffer(gl.ARRAY_BUFFER, buffer); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        [[2, gl.FLOAT, false, 0], [2, gl.FLOAT, false, 8], [3, gl.UNSIGNED_BYTE, true, 16], [3, gl.UNSIGNED_BYTE, true, 20], [2, gl.FLOAT, false, 24]].forEach(([size, type, unit, from], i) => {
          gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, size, type, unit, 32, from); gl.vertexAttribDivisor(i, 1);
        });
        return { n, array, set: { spread, bend, stay, enter, leave, flat, z }, free() { this.n = 0; gl.deleteBuffer(buffer); gl.deleteVertexArray(array); } };
      },
      // The first drawing of a flight brings it to the graphics card: that happens ahead of its moment.
      warm(flight) { if (!flight || !cols || shown) return; gl.uniform1f(at.p, 0); gl.bindVertexArray(flight.array); gl.drawArraysInstanced(gl.POINTS, 0, 1, flight.n); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); },
      // `air`: what is under way, each with its progress. `keep` holds the landed cells, `thin` takes them away by
      // their threshold, `dim` is their light.
      draw(air, cam, origin) {
        const list = air.filter(({ flight, p, keep }) => flight?.n && p > 0 && (keep || p < 1));
        if (!list.length) { if (shown) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); } shown = 0; return; }
        gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform2f(at.grid, cols, rows); gl.uniform1f(at.cell, cell);
        if (cam) {
          const r = Math.PI / 180;
          gl.uniform3f(at.cam, cam.x, cam.y, cam.s); gl.uniform4f(at.turn, Math.cos(cam.rx * r), Math.sin(cam.rx * r), Math.cos(cam.ry * r), Math.sin(cam.ry * r)); gl.uniform2f(at.origin, origin[0], origin[1]);
        }
        shown = 0;
        for (const { flight, p, keep, dim = 1, thin = 0 } of list) {
          const s = flight.set;
          gl.uniform1f(at.p, p); gl.uniform1f(at.spread, s.spread); gl.uniform1f(at.bend, s.bend); gl.uniform1f(at.stay, +s.stay); gl.uniform1f(at.enter, s.enter); gl.uniform1f(at.leave, keep ? 0 : s.leave); gl.uniform1f(at.thin, thin);
          gl.uniform1f(at.dim, dim); gl.uniform1f(at.flat, +(s.flat || !cam)); gl.uniform1f(at.z, s.z);
          gl.bindVertexArray(flight.array); gl.drawArraysInstanced(gl.POINTS, 0, TAIL, flight.n); shown += flight.n;
        }
      },
      // For the page's checks: how many cells the last drawn picture holds, and a sum over where and what they are.
      look() { const d = new Uint8Array(cols * rows * 4); gl.readPixels(0, 0, cols, rows, gl.RGBA, gl.UNSIGNED_BYTE, d); let lit = 0, sum = 0; for (let i = 0; i < d.length; i += 4) if (d[i + 3]) { lit++; sum = (sum * 31 + i + d[i] * 7 + d[i + 1] * 13 + d[i + 2]) % 4294967291; } return { lit, sum }; },
    };
  }
  window.A52Cells = Object.assign(Cells, { read, learn, threshold });
})();
