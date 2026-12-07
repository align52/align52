// The install bar's dither: the key dissolves into the command, shimmers slowly and gathers under the pointer.
// A copy or a sent link sweeps the key's light across the whole bar and back.
(function () {
  'use strict';
  const bar = document.getElementById('dbar');
  const cv = bar && bar.querySelector('canvas'), ctx = cv && cv.getContext('2d');
  if (!ctx) return;
  // An 8 by 8 ordered-dither matrix: a cell is lit when its coverage passes its threshold.
  const M = (function bm(n) { if (n === 1) return [[0]]; const m = bm(n / 2), h = n / 2, q = [[0, 2], [3, 1]];
    return Array.from({length: n}, (_, j) => Array.from({length: n}, (_, i) => 4 * m[j % h][i % h] + q[j / h | 0][i / h | 0])); })(8);
  const C = 3, LIGHT = [233, 235, 239], DARK = [16, 17, 19], TINT = [[62, 207, 142], [56, 189, 248], [139, 92, 246]];
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const keys = [...bar.querySelectorAll('.dkey')], copy = bar.querySelector('.copy'), share = document.getElementById('send-link'), hint = document.getElementById('send-hint');
  const hintText = hint.textContent, born = performance.now();
  let key = keys[0], nx, ny, img, vert, hover = 0, hoverTo = 0, wipe = 0, wipeTo = 0, timer, px = -1e4, py = -1e4;

  function size() {
    key = keys.find(k => k.offsetParent) || keys[0];
    vert = getComputedStyle(bar).flexDirection === 'column';
    nx = Math.max(1, Math.round(bar.clientWidth / C)); ny = Math.max(1, Math.round(bar.clientHeight / C));
    cv.width = nx; cv.height = ny; img = ctx.createImageData(nx, ny);
  }
  function paint() {
    const now = performance.now(), t = still.matches ? 0 : now / 1000, r = bar.getBoundingClientRect();
    const len = vert ? r.height : r.width, rest = vert ? key.offsetHeight : key.offsetWidth - 82;
    const open = still.matches ? 1 : 1 - Math.pow(1 - Math.min(1, (now - born) / 900), 3), band = (vert ? 28 : 80) * open;
    hover += (hoverTo - hover) * (still.matches ? 1 : .2); wipe += (wipeTo - wipe) * (still.matches ? 1 : .2);
    const front = rest + hover * 14 + (len + 8 - rest) * wipe, lx = px - r.left, ly = py - r.top, d = img.data;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = (i + .5) * C, y = (j + .5) * C, u = band ? ((vert ? y : x) - front) / band : (vert ? y : x) < front ? 0 : 1;
      let cov = u <= 0 ? 1 : u >= 1 ? 0 : Math.pow(1 - u, 1.5);
      cov += .48 * cov * (1 - cov) * Math.sin(t * 1.4 + (vert ? i : j) * .7 + (vert ? j : i) * .21);
      if (cov < 1) cov += .55 * Math.exp(-((x - lx) * (x - lx) + (y - ly) * (y - ly)) / 1300);
      const on = cov * 64 > M[j & 7][i & 7] + .5, c = !on ? DARK : u > .5 && cov < 1 && (i * 7 + j * 13) % 5 < 2 ? TINT[(i + j * 3) % 3] : LIGHT, o = (j * nx + i) * 4;
      d[o] = c[0]; d[o + 1] = c[1]; d[o + 2] = c[2]; d[o + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
  }
  function sweep() {
    wipeTo = 1; bar.classList.add('done'); clearTimeout(timer);
    timer = setTimeout(() => { wipeTo = 0; bar.classList.remove('done'); hint.textContent = hintText; if (still.matches) paint(); }, 1500);
    if (still.matches) paint();
  }

  addEventListener('pointermove', e => { px = e.clientX; py = e.clientY; if (still.matches) paint(); }, {passive: true});
  document.documentElement.addEventListener('pointerleave', () => { px = py = -1e4; if (still.matches) paint(); });
  for (const k of keys) { k.addEventListener('pointerenter', () => { hoverTo = 1; }); k.addEventListener('pointerleave', () => { hoverTo = 0; }); }
  copy.addEventListener('click', sweep);
  // A touch device cannot install a desktop app: its key hands the link to the person's computer.
  share.addEventListener('click', async () => {
    const url = 'https://align52.com/'; sweep();
    try { if (navigator.share) await navigator.share({title: 'Align52', url}); else { await navigator.clipboard.writeText(url); hint.textContent = 'Link copied'; } } catch {}
  });
  new ResizeObserver(() => { size(); paint(); }).observe(bar);
  size(); paint(); bar.classList.add('lit');

  // The loop sleeps while the bar is out of view, the tab is hidden or motion is reduced, and wakes when that ends.
  let seen = true, last = 0, raf = 0;
  const awake = () => seen && !document.hidden && !still.matches;
  function tick(now) { raf = 0; if (!awake()) return; if (now - last >= 42) { last = now; paint(); } raf = requestAnimationFrame(tick); }
  function wake() { if (!raf && awake()) raf = requestAnimationFrame(tick); }
  new IntersectionObserver(es => { seen = es[es.length - 1].isIntersecting; wake(); }).observe(bar);
  document.addEventListener('visibilitychange', wake);
  still.addEventListener('change', () => { paint(); wake(); });
  wake();
})();
