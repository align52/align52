// All product exhibits are still. Only scrolling the desktop identity requests a shader frame.
(function () {
  'use strict';
  const get = id => document.getElementById(id);
  const line = get('line');
  const main = get('primary-download');
  const other = get('other-download');
  if (document.documentElement.classList.contains('windows')) {
    const mac = main.href;
    main.href = other.href;
    main.textContent = 'Download for Windows';
    get('platform-detail').textContent = 'Windows x64';
    other.href = mac;
    other.textContent = 'macOS on Apple silicon';
    line.textContent = 'irm https://align52.com/install.ps1 | iex';
  }
  const copy = document.querySelector('.copy');
  copy.hidden = false;
  let reset;
  copy.addEventListener('click', async () => {
    let label = 'Copied';
    try { await navigator.clipboard.writeText(line.textContent); }
    catch {
      const range = document.createRange(); range.selectNodeContents(line);
      const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
      label = 'Selected';
    }
    copy.firstElementChild.textContent = label;
    get('said').textContent = label + ' install command';
    clearTimeout(reset);
    reset = setTimeout(() => { copy.firstElementChild.textContent = 'Copy'; get('said').textContent = ''; }, 2400);
  });

  const controls = document.querySelector('.pane-switch');
  function choose(id) {
    for (const button of controls.querySelectorAll('button')) {
      const active = button.dataset.example === id;
      button.setAttribute('aria-pressed',String(active));
      get(button.dataset.example).hidden = !active;
    }
  }
  for (const button of controls.querySelectorAll('button')) button.addEventListener('click', () => choose(button.dataset.example));
  choose('page-example'); controls.hidden = false;

  // The original site's verdant dither horizon, drawn once at its CSS size.
  const colours = ['rgb(0,209,142)', 'rgb(15,108,239)', 'rgb(108,15,255)'];
  const BAYER = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
  function drawBand(c) {
    var r = c.getBoundingClientRect(), w = Math.round(r.width), h = Math.round(r.height); if (w < 8 || h < 8) return; c.width = w; c.height = h;
    var x = c.getContext('2d'), seed = (+c.getAttribute('data-band')) * 977 + 13, rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    x.globalCompositeOperation = 'lighter'; x.lineCap = 'round';
    var g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, colours[0]); g.addColorStop(0.5, colours[1]); g.addColorStop(1, colours[2]); x.strokeStyle = g;
    var n = Math.round(w / 20), flip = c.getAttribute('data-band') === '2' ? -1 : 1, bow = h * 0.34 * flip;
    for (var i = 0; i < n; i++) { var off = (rnd() - 0.5) * h * 0.42, k = rnd(); x.globalAlpha = 0.16 + 0.5 * k * k; x.lineWidth = 0.7 + 1.1 * rnd();
      x.beginPath(); x.moveTo(-w * 0.03, h * 0.5 + off + bow * 0.5); x.bezierCurveTo(w * 0.3, h * 0.5 + off * 0.5 - bow * (0.5 + 0.6 * k), w * 0.66, h * 0.5 + off * 0.8 + bow * (0.4 + 0.5 * rnd()), w * 1.03, h * 0.5 + off * 1.1 - bow * 0.4); x.stroke(); }
    var img = x.getImageData(0, 0, w, h), d = img.data;
    for (var py = 0; py < h; py++) { var fade = Math.min(1, py / (h * 0.3), (h - py) / (h * 0.3)); fade = fade * fade * (3 - 2 * fade);
      for (var px = 0; px < w; px++) { var o = (py * w + px) * 4, v = Math.max(d[o], d[o + 1], d[o + 2]) / 255;
        if (v * fade * 1.25 > (BAYER[(px & 3) + (py & 3) * 4] + 0.5) / 16 + 0.06) { var s = 0.92 / v; d[o] = Math.min(255, d[o] * s); d[o + 1] = Math.min(255, d[o + 1] * s); d[o + 2] = Math.min(255, d[o + 2] * s); d[o + 3] = 215; } else d[o + 3] = 0; } }
    x.globalCompositeOperation = 'source-over'; x.putImageData(img, 0, 0);
  }

  const band = document.querySelector('.band');
  new ResizeObserver(() => drawBand(band)).observe(band);

  const motion = matchMedia('(min-width: 701px) and (prefers-reduced-motion: no-preference)');
  const stage = get('stage'), canvas = get('gl');
  let engine, loading = false, frame;
  function paint() {
    frame = 0;
    const r = stage.getBoundingClientRect();
    if (!motion.matches || r.bottom <= 0 || scrollY < 2) { canvas.hidden = true; return; }
    if (!engine) {
      if (loading) return;
      loading = true;
      const script = document.createElement('script'); script.src = 'engine.js';
      script.onload = () => {
        if (!motion.matches) { loading = false; return; }
        engine = window.A52Engine(canvas,{rest:true});
        if (engine) { engine.setPalette('verdant',true); schedule(); }
      };
      document.head.append(script); return;
    }
    const progress = Math.min(1,scrollY / r.height);
    engine.layout.size0 = engine.layout.sizeHero = 0.60;
    engine.layout.shift0 = engine.layout.shiftHero = [0,0];
    engine.resize(Math.round(r.width),Math.round(r.height));
    engine.render(progress*0.68,{still:true,palSnap:true,t:0});
    canvas.style.opacity = Math.min(1,progress*4);
    canvas.hidden = false;
  }
  function schedule() { if (!frame) frame=requestAnimationFrame(paint); }
  addEventListener('scroll',schedule,{passive:true});
  addEventListener('resize',schedule); motion.addEventListener('change',schedule);
})();
