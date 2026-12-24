// Raster tide, from the app's empty window (ui/src/workspace/tide.ts): whole cells of four pixels on the floor.
window.A52Tide = (() => {
  'use strict';
  const crests = [
    (t) => 57 + 14 * Math.sin(6 * t - 1.6) + 7 * Math.sin(12 * t - 1.3),
    (t) => 67 + 18 * Math.sin(6 * t - 2.9) + 7 * Math.sin(11 * t + 1.1),
    (t) => 79 + 10 * Math.sin(7 * t - .5) + 4 * Math.sin(11 * t - .6),
  ];
  const bayer = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  function threshold(x, y) {
    let n = Math.imul(x + 0x52, 0x27d4eb2d) ^ Math.imul(y + 0x9e37, 0x165667b1);
    n = Math.imul(n ^ (n >>> 15), 0x2c1b3c6d);
    n = Math.imul(n ^ (n >>> 12), 0x297a2d39);
    return .84 * (bayer[(y & 3) * 4 + (x & 3)] + .5) / 16 + .16 * (((n ^ (n >>> 15)) >>> 0) / 4294967296);
  }
  const smooth = (a, b, x) => { const u = Math.max(0, Math.min(1, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
  const opacity = [.35, .58, .84];
  /** One resting swell in a wave of the app's own New tab (one canvas per wave). */
  function rest(field) {
    const w = field.clientWidth, h = field.clientHeight, cols = Math.ceil(w / 4), rows = Math.floor(h / 4);
    [...field.children].forEach((wave, layer) => {
      const canvas = wave.querySelector('canvas');
      if (!canvas || !cols || !rows || canvas.width === cols && canvas.height === rows) return;
      canvas.width = cols; canvas.height = rows;
      const ctx = canvas.getContext('2d'), style = getComputedStyle(wave), bg = style.getPropertyValue('--bg').trim(), span = Math.max(208, cols);
      for (let x = 0; x < cols; x++) {
        const t = .5 + (x + .5 - cols / 2) / span, y0 = rows * (crests[layer](t) + 2.1 * Math.sin((layer === 1 ? -9 : 8) * t + layer) - 24) / 85, cut = Math.floor(y0);
        ctx.globalAlpha = 1; ctx.fillStyle = bg; ctx.fillRect(x, Math.max(0, cut), 1, rows);
        ctx.fillStyle = style.fill;
        for (let y = 0; y < rows; y++) {
          const d = (y - y0) * 85 / rows, density = d < 0 ? .44 * Math.exp(d / 4) : .88 * Math.exp(-d / 10) + .11 * Math.exp(-d / 32);
          if (density > threshold(x, y)) { ctx.globalAlpha = d < 0 ? .28 : opacity[layer]; ctx.fillRect(x, y, 1, 1); }
        }
      }
    });
  }
  /** The moving tide of the page's last window. `lift` is how much of it stands above the floor. */
  function sea(canvas) {
    const box = canvas.parentElement, ctx = canvas.getContext('2d');
    let cols = 0, rows = 0, levels, image, data, inks;
    function size() {
      const w = Math.ceil(box.clientWidth / 4), h = Math.floor(box.clientHeight / 4);
      if (!w || !h || w === cols && h === rows) return;
      cols = canvas.width = w; rows = canvas.height = h;
      canvas.style.width = w * 4 + 'px'; canvas.style.height = h * 4 + 'px';
      levels = Float32Array.from({ length: w * h }, (_, i) => threshold(i % w, Math.floor(i / w)));
      image = ctx.createImageData(w, h); data = new Uint32Array(image.data.buffer);
      inks ??= [[175, 176, 184], [210, 211, 216], [245, 245, 247]];
    }
    const pack = (r, g, b, a) => (a << 24 | b << 16 | g << 8 | r) >>> 0;
    function draw(time, lift = 1) {
      size();
      if (!cols) return;
      data.fill(0);
      const span = Math.max(208, cols), ground = pack(10, 10, 11, 255), down = (1 - lift) * rows * 1.25;
      crests.forEach((crest, i) => {
        const [r, g, b] = inks[i];
        for (let x = 0; x < cols; x++) {
          const t = .5 + (x + .5 - cols / 2) / span;
          const start = (crest(t + .027 * Math.sin(time * (.31 + i * .08) + 3 * t + i) * Math.min(time / 2, 1)) - 24) * rows / 85 + down;
          for (let y = Math.max(0, Math.floor(start - 18)); y < rows; y++) {
            const d = (y - start) * 85 / rows, at = y * cols + x;
            if (y >= Math.floor(start)) data[at] = ground;
            const density = d < 0 ? .44 * Math.exp(d / 4) : .88 * Math.exp(-d / 10) + .11 * Math.exp(-d / 32), strength = density - levels[at];
            if (strength < -.05) continue;
            const a = (d < 0 ? .28 : opacity[i]) * smooth(-.05, .05, strength);
            if (y >= Math.floor(start)) data[at] = pack(10 + (r - 10) * a, 10 + (g - 10) * a, 11 + (b - 11) * a, 255);
            else if (!(data[at] >>> 24)) data[at] = pack(r, g, b, 255 * a);
          }
        }
      });
      ctx.putImageData(image, 0, 0);
    }
    return { draw, size };
  }
  return { rest, sea };
})();
