// The two idents: the mark in the top bar, which passes through its strands, and the lettering at the page's end.
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const clamp = x => Math.max(0, Math.min(1, x));
  const sm = (a,b,x) => { const t = clamp((x-a)/(b-a)); return t*t*(3-2*t); };
  var DPR = Math.min(window.devicePixelRatio || 1, 2);
  var colours = ['rgb(0,209,142)', 'rgb(15,108,239)', 'rgb(108,15,255)'];   // front, fold, rear, as in the engine's palette

  const palette = 'verdant';
  const passage = $('passage'), top = $('top'), holder = $('brand').querySelector('.brandmark');
  let small, loading;
  new IntersectionObserver(([entry]) => top.classList.toggle('solid', entry.boundingClientRect.bottom < 90),
    {rootMargin:'-89px 0px 0px'}).observe(passage);

  // The footer starts on the threshold crossing itself, once per visit.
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
  // On the board the camera says when the last window is reached (canvas.js); in the flow the crossing does.
  const camera = () => document.documentElement.classList.contains('live') && !document.documentElement.classList.contains('flat');
  box.classList.toggle('pre', !reduce.matches && !document.documentElement.classList.contains('nojs'));
  document.addEventListener('align52:ident', playLetters);
  document.addEventListener('align52:ident-reset', () => { if (reduce.matches) return; cancelAnimationFrame(lettersFrame); lettersFrame = 0; box.classList.add('pre'); });
  new IntersectionObserver(([entry]) => {
    if (!camera() && entry.intersectionRatio >= .5 && armed) { armed = false; playLetters(); }
  },{threshold:[0,.5]}).observe(box);


  let markFrame = 0, markRequested = false;
  function morph() {
    if (markFrame || reduce.matches || document.documentElement.classList.contains('nogl')) return;
    if (!window.A52Engine) {               // The strands come with the first touch of the mark.
      markRequested = true;
      if (loading) return;
      loading = document.createElement('script'); loading.src = 'engine.js'; loading.onload = () => { if (markRequested) morph(); };
      return void document.head.append(loading);
    }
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
