// The still provides both the layout and the accessible description. Only the changing
// parts are painted over it, in the coordinates measured from that same fixture.
(() => {
  'use strict';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const narrow = matchMedia('(max-width: 700px)');
  const clamp = n => Math.max(0, Math.min(1, n));
  const range = (p, a, b) => clamp((p-a)/(b-a));
  const ease = p => p*p*(3-2*p);
  const pct = n => (100*n).toFixed(3)+'%';
  const find = s => document.querySelector(s);
  const all = s => [...document.querySelectorAll(s)];
  const cells = [0,8,2,10,12,4,14,6,3,11,1,9,15,7,13,5];
  const masks = Array.from({length:5}, (_, level) => {
    const cell = Math.round(2*Math.min(devicePixelRatio,2)), c = document.createElement('canvas');
    c.width = c.height = cell*4;
    const ctx = c.getContext('2d');
    cells.forEach((v,i) => { if (v < [1,4,7,10,13][level]) ctx.fillRect(i%4*cell,(i>>2)*cell,cell,cell); });
    return 'url("'+c.toDataURL()+'")';
  });
  function resolve(el,p) {
    el.style.opacity = p <= 0 ? 0 : 1;
    el.style.maskImage = p >= 1 ? 'none' : masks[Math.min(4,Math.floor(p*5))];
    el.style.maskSize = '8px 8px';
  }

  // Revealing the first N characters leaves every word and wrap opportunity in place.
  function typewriter(el) {
    const original = el.innerHTML, text = el.textContent;
    const typed = document.createElement('span'), rest = document.createElement('span');
    rest.style.visibility = 'hidden';
    const transcript = document.createElement('span');
    transcript.className = 'sr'; transcript.textContent = text;
    el.replaceChildren(typed,rest,transcript);
    typed.ariaHidden = rest.ariaHidden = 'true';
    let previous = -1;
    return {
      draw(p) {
        const length = Math.floor(clamp(p)*text.length);
        if (length === previous) return;
        previous = length;
        typed.textContent = text.slice(0,length); rest.textContent = text.slice(length);
      },
      remove() { el.innerHTML = original; }
    };
  }
  function frameFor(picture,scene) {
    const name = scene+(narrow.matches ? '-narrow' : ''), g = motionGeometry[name];
    const layers = document.createElement('span');
    layers.className = 'motion-layers'; layers.ariaHidden = 'true';
    const frame = document.createElement('span');
    frame.className = 'motion-frame';
    picture.before(frame); frame.append(picture,layers);
    function plate(suffix) {
      const el = document.createElement('span');
      el.className = 'plate';
      el.style.backgroundImage = 'url("assets/product/'+name+(suffix ? '-'+suffix : '')+'.webp")';
      layers.append(el); return el;
    }
    function clip(el,x,y,w,h) {
      el.style.clipPath = 'inset('+[y/g.height,1-(x+w)/g.width,1-(y+h)/g.height,x/g.width].map(pct).join(' ')+')';
    }
    function region(el,[x,y,w,h]) {
      Object.assign(el.style,{left:pct(x/g.width),top:pct(y/g.height),width:pct(w/g.width),height:pct(h/g.height)});
    }
    return {g,layers,plate,clip,region};
  }

  let dispose = () => {};
  function mount() {
    dispose();
    if (reduce.matches) return;
    const cleanup = [], timelines = [], chapters = all('.chapter'), visible = new Set();
    const root = document.documentElement;
    root.style.setProperty('--name-weave',masks[4]);
    root.classList.add('moving');
    let raf = 0, dirty = true;
    function schedule() {
      if (!document.hidden && !raf) raf = requestAnimationFrame(paint);
    }
    function scroll() { dirty = true; schedule(); }
    function paint(now) {
      raf = 0;
      if (document.hidden) return;
      if (dirty) {
        for (const section of visible) {
          const r = section.getBoundingClientRect();
          const depth = Math.max(-1,Math.min(1,(r.top+r.height/2-innerHeight/2)/innerHeight));
          section.style.setProperty('--depth',(depth*17).toFixed(2)+'px');
        }
      }
      for (const t of timelines) {
        if (!t.active || t.done) continue;
        if (t.read) {
          if (dirty) {
            const r = t.element.getBoundingClientRect();
            t.draw(clamp((innerHeight*.82-r.top)/(Math.min(innerHeight*.58,r.height*.65))));
          }
        } else {
          if (t.last !== null) t.elapsed += now-t.last;
          t.last = now;
          const p = clamp(t.elapsed/t.duration);
          t.draw(p); t.done = p === 1;
          if (!t.done) schedule();
        }
      }
      dirty = false;
    }
    function observe(el, callback, options) {
      const io = new IntersectionObserver(([entry]) => callback(entry), options);
      io.observe(el); cleanup.push(() => io.disconnect());
    }
    function timeline(element, duration, draw, threshold=.12) {
      const t = {element,duration,draw,read:!duration,elapsed:0,last:null,active:false,done:false};
      timelines.push(t); draw(0);
      let started = false;
      observe(element,e => {
        if (e.intersectionRatio >= threshold) started = true;
        t.active = started && e.isIntersecting; t.last = null; scroll();
      },{threshold:[0,threshold]});
    }
    // Allocate the extra fixture layers only as the reader approaches them.
    function near(el, prepare) {
      let ready = false;
      observe(el,e => {
        if (!ready && e.isIntersecting) { ready = true; prepare(); scroll(); }
      },{rootMargin:'320px 0px'});
    }
    for (const section of chapters) observe(section,e => {
      section.classList.toggle('in-view',e.isIntersecting);
      if (e.isIntersecting) { section.classList.add('arrived'); visible.add(section); }
      else visible.delete(section);
      scroll();
    });

    const list = find('.agents'), clone = list.cloneNode(true), makers = find('.makers'), hold = find('.hold');
    clone.removeAttribute('aria-label'); clone.ariaHidden = 'true';
    list.after(clone); list.parentElement.tabIndex = 0; hold.hidden = false;
    let rowVisible = false;
    function row() { makers.classList.toggle('running',rowVisible && !document.hidden); }
    observe(makers,e => { rowVisible = e.isIntersecting; row(); });
    function toggle() {
      const held = makers.classList.toggle('held');
      hold.setAttribute('aria-pressed',String(held));
      hold.setAttribute('aria-label',held?'Resume agent names':'Pause agent names');
      hold.firstElementChild.textContent = held?'▷':'Ⅱ';
    }
    hold.addEventListener('click',toggle);
    cleanup.push(() => {
      clone.remove(); list.parentElement.removeAttribute('tabindex'); hold.hidden = true; hold.removeEventListener('click',toggle);
      if (makers.classList.contains('held')) toggle();
    });

    let builtOnBoard = false, finishBoard;
    function built() {
      if (builtOnBoard) return;
      builtOnBoard = true;
      finishBoard?.();
    }
    near(find('#board'), () => {
      const pic = find('#board picture');
      const {g,plate,clip,region,layers} = frameFor(pic,'board');
      const bare = plate('bare'), ground = plate('ground');
      timeline(pic,1200,p => {
        const t = ease(range(p,.1,.95));
        clip(ground,0,0,g.width*(narrow.matches?1:t),g.height*(narrow.matches?t:1));
      });
      const tiles = g.tiles.map((box,i) => {
        const el = plate(''), target = document.createElement('span');
        target.style.position = 'absolute'; region(target,box); layers.append(target);
        const [x,y,w,h] = box;
        clip(el,x-16,y-16,w+32,h+32);
        timeline(target,980,p => resolve(el,range(p,.08*i,1)));
        return el;
      });
      const caption = find('.board-command'), command = typewriter(caption.querySelector('code'));
      finishBoard = () => {
        command.draw(1); caption.dataset.state = 'truth';
        bare.hidden = ground.hidden = true;
        tiles.forEach(tile => { tile.hidden = true; });
      };
      if (builtOnBoard) finishBoard();
      timeline(caption,2150,p => {
        if (builtOnBoard) return;
        if (p>=.84) built();
        else { command.draw(range(p,.38,.84)); caption.dataset.state = 'draft'; }
      });
      cleanup.push(() => { command.remove(); delete caption.dataset.state; });
    });

    near(find('#terminals'), () => {
      const pane = find('#page-example'), {plate,g,clip} = frameFor(pane.querySelector('picture'),'page');
      const draft = plate('draft'), changed = plate('changed');
      const words = all('#page-example .command').map(typewriter), replies = all('#page-example samp');
      // Keep the clean Run page surface in place while the page and its facts answer the terminal.
      const surface = draft.parentElement;
      const focus = document.createElement('span');
      focus.className = 'read-facts'; surface.append(focus);
      const h = g.header[3]/g.height;
      focus.style.height = pct(h);
      timeline(pane.querySelector('pre'),0,p => {
        const beat = p*4;
        words.forEach((word,i) => {
          word.draw(range(beat-i,0,.72));
          replies[i].style.opacity = range(beat-i,.72,.92);
        });
        const isBuilt = beat >= 2.72, stale = beat >= 3 && beat < 3.72;
        if (isBuilt) built();
        pane.dataset.state = isBuilt ? (stale?'changed':'truth') : 'draft';
        draft.hidden = isBuilt; changed.hidden = !stale;
        clip(changed,...g.header);
        pane.querySelector('picture img').style.opacity = isBuilt ? 1 : 0;
        resolve(draft,range(beat,.72,.99));
        focus.style.opacity = Math.sin(Math.PI*range(beat,1.72,2.38));
      });
      cleanup.push(() => {
        words.forEach(w=>w.remove()); replies.forEach(r=>r.style.removeProperty('opacity'));
        pane.querySelector('img').style.removeProperty('opacity'); delete pane.dataset.state;
      });
    });

    near(find('#feedback'), () => {
      const pic = find('.drawing picture'), draw = frameFor(pic,'sketch');
      const paper = draw.plate('paper');
      const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
      svg.setAttribute('viewBox',draw.g.viewBox);
      svg.innerHTML = draw.g.marks.join('');
      draw.region(svg,draw.g.drawing); draw.layers.append(svg);
      const [outline,time,caption,arrow,label] = svg.children;
      for (const path of [outline,arrow]) { path.setAttribute('pathLength','1'); path.style.strokeDasharray = '1'; }
      timeline(pic,1950,p => {
        outline.style.strokeDashoffset = 1-ease(range(p,0,.54));
        time.style.opacity = range(p,.34,.52); caption.style.opacity = range(p,.45,.62);
        arrow.style.strokeDashoffset = 1-ease(range(p,.57,.91)); label.style.opacity = range(p,.82,1);
        svg.style.display = p===1?'none':'';
        paper.hidden = p===1;
      });
      const sender = find('.handoff picture'), note = find('.note'), send = frameFor(sender,'send');
      const empty = send.plate('empty');
      const flight = note.cloneNode(); flight.classList.add('flight'); flight.alt=''; flight.ariaHidden='true';
      note.after(flight);
      let dx,dy;
      function measure() {
        const r = note.getBoundingClientRect(), s = sender.getBoundingClientRect(), [x,y,w,h] = send.g.field;
        dx = s.left+s.width*(x+w*.5)/send.g.width-r.left-r.width/2;
        dy = s.top+s.height*(y+h*.5)/send.g.height-r.top-r.height/2;
      }
      const resize = new ResizeObserver(measure); resize.observe(sender); resize.observe(note); measure();
      const receipt = find('.receipt samp');
      timeline(sender.closest('figure'),2400,p => {
        const t = ease(range(p,.24,.84));
        flight.style.transform = 'translate('+dx*t+'px,'+dy*t+'px) scale('+(1-.78*t)+')';
        flight.style.opacity = p <= .24 ? 0 : 1-range(p,.73,.89);
        note.style.opacity = 1-.64*Math.sin(Math.PI*t);
        empty.style.opacity = 1-range(p,.78,.96);
        receipt.style.opacity = range(p,.96,1);
      });
      cleanup.push(() => { flight.remove(); resize.disconnect(); note.style.removeProperty('opacity'); receipt.style.removeProperty('opacity'); });
    });

    near(find('#stats'), () => {
      const {g,plate,clip,region,layers} = frameFor(find('#stats picture'),'stats');
      function fill(box,kind,delay=0) {
        const cover = plate('empty'), trigger = document.createElement('span');
        cover.dataset.fill = kind; trigger.style.position = 'absolute'; region(trigger,box); layers.append(trigger);
        const [x,y,w,h] = box;
        timeline(trigger,1750,p => {
          const t = ease(range(p,delay,1));
          if (kind === 'stacks') clip(cover,x,y,w,h*(1-t));
          else {
            const edge = (g.now-x)*t;
            clip(cover,x+edge,y,w-edge,h);
          }
          cover.hidden = p===1;
        });
      }
      // Render the legend in the same fixture coordinates as the graph. The original
      // photograph takes over at the exact final value, including its locale and font.
      const ns = 'http://www.w3.org/2000/svg';
      const figures = g.figures.map(f => {
        const cover = plate('empty'); clip(cover,...f.box);
        const svg = document.createElementNS(ns,'svg'), label = document.createElementNS(ns,'text');
        region(svg,f.box);
        svg.setAttribute('viewBox','0 0 '+f.box[2]+' '+f.box[3]);
        label.style.font = f.font; label.style.fill = f.color;
        label.setAttribute('y','50%'); label.setAttribute('dominant-baseline','central');
        svg.append(label); layers.append(svg);
        return {total:f.total,cover,svg,label};
      });
      const stackRegion = document.createElement('span');
      stackRegion.style.position = 'absolute'; region(stackRegion,g.stacks); layers.append(stackRegion);
      const integers = new Intl.NumberFormat('en-US');
      const tenths = new Intl.NumberFormat('en-US',{maximumFractionDigits:1});
      timeline(stackRegion,1750,p => {
        const t = 1-Math.pow(1-p,3);
        figures.forEach(({total,label,svg,cover}) => {
          const n = Math.round(total*t);
          const unit = n>=999500 ? 1e6 : n>=1000 ? 1e3 : 1;
          const number = unit>1 && n/unit<9.95 ? tenths.format(n/unit) : integers.format(Math.round(n/unit));
          label.textContent = number+
            (unit===1e6?' M':unit===1e3?' k':'');
          svg.style.display = p===1?'none':''; cover.hidden = p===1;
        });
      });
      fill(g.stacks,'stacks'); g.lanes.forEach((box,i) => fill(box,'lane',i*.035));
    });

    function visibility() {
      cancelAnimationFrame(raf); raf=0; row();
      timelines.forEach(t=>{ t.last=null; }); scroll();
    }
    addEventListener('scroll',scroll,{passive:true}); addEventListener('resize',scroll);
    document.addEventListener('visibilitychange',visibility);
    dispose = () => {
      cancelAnimationFrame(raf); cleanup.forEach(fn=>fn());
      removeEventListener('scroll',scroll); removeEventListener('resize',scroll);
      document.removeEventListener('visibilitychange',visibility);
      all('.motion-frame').forEach(frame=>frame.replaceWith(frame.querySelector('picture')));
      for (const section of chapters) {
        section.classList.remove('in-view','arrived'); section.style.removeProperty('--depth');
      }
      root.classList.remove('moving'); dispose = () => {};
    };
  }
  reduce.addEventListener('change',mount); narrow.addEventListener('change',mount); mount();
})();
