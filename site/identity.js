// The public ribbon passage and the two idents share the original strand palette.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const each = (list, fn) => Array.from(list).forEach(fn);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = x => Math.max(0, Math.min(1, x));
  const sm = (a,b,x) => { const t = clamp((x-a)/(b-a)); return t*t*(3-2*t); };
  var BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
  var DPR = Math.min(window.devicePixelRatio || 1, 2);
  var colours = ['rgb(0,209,142)', 'rgb(15,108,239)', 'rgb(108,15,255)'];   // front, fold, rear; replaced by the engine's palette below

  function drawBand(c) {
    var r = c.getBoundingClientRect(), w = Math.round(r.width * DPR), h = Math.round(r.height * DPR); if (w < 8 || h < 8) return; c.width = w; c.height = h;
    var x = c.getContext('2d'), seed = (+c.getAttribute('data-band')) * 977 + 13, rnd = function () { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    x.globalCompositeOperation = 'lighter'; x.lineCap = 'round';
    var g = x.createLinearGradient(0, 0, w, 0); g.addColorStop(0, colours[0]); g.addColorStop(0.5, colours[1]); g.addColorStop(1, colours[2]); x.strokeStyle = g;
    var n = Math.round(w / DPR / 20), flip = c.getAttribute('data-band') === '2' ? -1 : 1, bow = h * 0.34 * flip;
    for (var i = 0; i < n; i++) { var off = (rnd() - 0.5) * h * 0.42, k = rnd(); x.globalAlpha = 0.16 + 0.5 * k * k; x.lineWidth = DPR * (0.7 + 1.1 * rnd());
      x.beginPath(); x.moveTo(-w * 0.03, h * 0.5 + off + bow * 0.5); x.bezierCurveTo(w * 0.3, h * 0.5 + off * 0.5 - bow * (0.5 + 0.6 * k), w * 0.66, h * 0.5 + off * 0.8 + bow * (0.4 + 0.5 * rnd()), w * 1.03, h * 0.5 + off * 1.1 - bow * 0.4); x.stroke(); }
    var img = x.getImageData(0, 0, w, h), d = img.data;
    for (var py = 0; py < h; py++) { var fade = Math.min(1, py / (h * 0.3), (h - py) / (h * 0.3)); fade = fade * fade * (3 - 2 * fade);
      for (var px = 0; px < w; px++) { var o = (py * w + px) * 4, v = Math.max(d[o], d[o + 1], d[o + 2]) / 255;
        if (v * fade * 1.25 > (BAYER[(px & 3) + (py & 3) * 4] + 0.5) / 16 + 0.06) { var s = 0.92 / v; d[o] = Math.min(255, d[o] * s); d[o + 1] = Math.min(255, d[o + 1] * s); d[o + 2] = Math.min(255, d[o + 2] * s); d[o + 3] = 215; } else d[o + 3] = 0; } }
    x.globalCompositeOperation = 'source-over'; x.putImageData(img, 0, 0);
  }
  var bands = document.querySelectorAll('.band');

  const palette = 'verdant';
  const stage = $('stage'), canvas = $('gl'), hero = $('hero'), passage = $('passage');
  const top = $('top'), holder = $('brand').querySelector('.brandmark');
  let engine, small, loading, frame = 0, last = 0, slow = 0, quality = 1;
  let p = 0, mx = 0, my = 0, targetX = 0, targetY = 0, visible = true;
  const target = () => clamp(-passage.getBoundingClientRect().top / Math.max(1, passage.offsetHeight - innerHeight));
  function fit() {
    if (!engine) return;
    const w = stage.clientWidth, h = stage.clientHeight, dpr = DPR * quality;
    const wide = w / h > 1.15 && w > 860;
    const layout = engine.layout;
    layout.size0 = layout.sizeHero = wide ? .56 : Math.min(.42, .66 * w / h / .914);
    layout.shift0 = layout.shiftHero = wide ? [.38,-.01] : [0,-.34];
    const r = stage.getBoundingClientRect(), range = document.createRange();
    range.selectNodeContents(hero.querySelector('.intro'));
    const b = range.getBoundingClientRect();
    layout.dpr = dpr;
    layout.calm = [b.left-r.left-14,b.top-r.top-14,b.right-r.left+14,b.bottom-r.top+14].map(n => n*dpr);
    layout.calmF = [150*dpr,56*dpr,170*dpr];
    engine.resize(w*dpr,h*dpr);
  }
  function paint(now) {
    frame = 0;
    if (!engine || !visible || document.hidden || reduce.matches) return;
    const dt = Math.min(.05,(now-last)/1000);
    last = now;
    const wanted = target();
    p += (wanted-p)*(1-Math.exp(-dt*11));
    if (Math.abs(wanted-p)<.0002) p = wanted;
    mx += (targetX-mx)*(1-Math.exp(-dt*3.5));
    my += (targetY-my)*(1-Math.exp(-dt*3.5));
    const pose = p < .7 ? p*1.2 : .84+(p-.7)*.3;
    const st = engine.render(pose, {
      t:now/1000, mx, my, lite:quality<=.5,
      dith:.45*sm(.48,.62,p)+.55*sm(.62,.74,p),
      pix:sm(.85,.875,p)+sm(.9,.925,p)+sm(.95,.975,p),
      cut:.8*sm(.935,1,p), lv:2
    });
    canvas.hidden = false;
    hero.style.opacity = st.ui;
    hero.style.visibility = st.ui < .01 ? 'hidden' : 'visible';
    $('cue').style.opacity = .7*(1-sm(0,.035,p));
    slow = dt > .024 ? slow+1 : Math.max(0,slow-1);
    if (slow > 45 && quality > .5) { quality -= .25; slow = 0; fit(); }
    frame = requestAnimationFrame(paint);
  }
  function mode() {
    cancelAnimationFrame(frame); frame = 0; last = performance.now();
    if (reduce.matches) {
      canvas.hidden = true; hero.style.opacity = ''; hero.style.visibility = ''; return;
    }
    if (!visible || document.hidden) return;
    if (!engine && !loading) {
      loading = true;
      const script = document.createElement('script');
      script.src = 'engine.js';
      script.onload = () => {
        if (reduce.matches) { loading = false; return; }
        engine = window.A52Engine(canvas,{rest:true});
        if (!engine) { document.documentElement.classList.add('nogl'); return; }
        engine.setPalette(palette,true);
        colours.splice(0,3,...engine.palettes().find(p => p.name === palette).css);
        each(bands,drawBand); fit(); mode();
        if (markRequested) morph();
      };
      script.onerror = () => document.documentElement.classList.add('nogl');
      document.head.append(script);
    } else if (engine) frame = requestAnimationFrame(paint);
  }
  new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; mode(); }).observe(passage);
  addEventListener('pointermove', e => { targetX = e.clientX/innerWidth*2-1; targetY = e.clientY/innerHeight*2-1; },{passive:true});
  addEventListener('resize', fit);
  reduce.addEventListener('change', mode);
  document.addEventListener('visibilitychange', mode);
  new IntersectionObserver(([entry]) => top.classList.toggle('solid', entry.boundingClientRect.bottom < 90),
    {rootMargin:'-89px 0px 0px'}).observe(passage);
  const resizeBands = new ResizeObserver(entries => entries.forEach(entry => drawBand(entry.target)));
  each(bands, band => resizeBands.observe(band));
  mode();

  // The footer starts on the threshold crossing itself, including on pointer replay.
  const box = $('ident'), paintLetters = letterPainter(box.querySelector('svg'),colours);
  let lettersFrame = 0, armed = true;
  function playLetters() {
    if (lettersFrame || reduce.matches) return;
    box.classList.remove('pre');
    const start = performance.now();
    function draw(now) {
      paintLetters(now-start);
      lettersFrame = now-start < 2300 ? requestAnimationFrame(draw) : 0;
    }
    draw(start);
  }
  box.classList.toggle('pre', !reduce.matches);
  new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio >= .5 && armed) { armed = false; playLetters(); }
    else if (entry.intersectionRatio === 0) armed = true;
  },{threshold:[0,.5]}).observe(box);
  box.addEventListener('pointerenter',playLetters);

  let markFrame = 0, markRequested = false;
  function morph() {
    if (markFrame || reduce.matches || document.documentElement.classList.contains('nogl')) return;
    if (!engine) { markRequested = true; return; }
    markRequested = false;
    const fx = $('markfx');
    small ||= window.A52Engine(fx,{density:.3,noFine:true,float0:0,size0:.3966,sizeHero:.3966});
    if (!small) return;
    small.setPalette(palette,true);
    const side = Math.max(36,Math.round((fx.clientWidth || 50)*DPR));
    small.resize(side,side); small.render(0,{still:true});
    holder.classList.add('play');
    let start;
    function draw(now) {
      start ??= now;
      const u = clamp((now-start)/1900), bell = sm(.3,.5,u)*(1-sm(.62,.84,u));
      small.render(.47*sm(0,.42,u)*(1-sm(.6,1,u)),{t:now/1000,pix:1.3*bell,dith:bell,lv:2});
      if (u < 1) markFrame = requestAnimationFrame(draw);
      else {
        small.render(0,{still:true});
        holder.classList.remove('play'); markFrame = 0;
      }
    }
    markFrame = requestAnimationFrame(draw);
  }
  $('brand').addEventListener('pointerenter',morph);
  $('brand').addEventListener('focus',morph);
  reduce.addEventListener('change',() => {
    if (!reduce.matches) return;
    cancelAnimationFrame(lettersFrame); cancelAnimationFrame(markFrame);
    lettersFrame = markFrame = 0; markRequested = false;
    paintLetters(2300); box.classList.remove('pre'); holder.classList.remove('play');
  });
})();
