// What both page checks ask of the page: this runs inside it, beside the simulated clock (site-motion-clock.cjs). It only
// reads and steps; it never changes what the page shows, and starts nothing that the page has not started itself.
function installStory() {
  const text = el => el ? el.textContent.replace(/\s+/g,' ').trim() : null;
  /** How visible an element is: 0 when it or anything around it is hidden, else all their opacities together. */
  const light = el => {
    if (!el?.isConnected || !el.getClientRects().length || getComputedStyle(el).visibility !== 'visible') return 0;
    let all = 1;
    for (let node = el; node instanceof Element; node = node.parentElement) all *= Number(getComputedStyle(node).opacity);
    return all;
  };
  const box = el => { const r = el.getBoundingClientRect(); return [r.left,r.top,r.right,r.bottom]; };
  const stop = i => A52Board.stops[i];
  const scale = i => stop(i).box.getBoundingClientRect().width/stop(i).box.offsetWidth;

  /** Every terminal of a stop as it is drawn: its rows, its longest line, the size of a cell, and whether all of it is in its pane. */
  function terminals(i) {
    const s = scale(i), root = stop(i).box;
    return [...root.querySelectorAll('.xterm-rows')].map(el => {
      // An empty last line takes no height in the page.
      const lines = el.textContent.split('\n'), css = getComputedStyle(el), pane = el.closest('.pane').getBoundingClientRect(), r = el.getBoundingClientRect();
      // A stretch of plain letters measures the cell.
      let cell = null;
      for (const walk = document.createTreeWalker(el,NodeFilter.SHOW_TEXT); !cell && walk.nextNode();) {
        const run = /[ -~]{12,}/.exec(walk.currentNode.data.split('\n').find(l => /[ -~]{12,}/.test(l)) ?? '');
        if (!run) continue;
        const from = walk.currentNode.data.indexOf(run[0]), range = document.createRange(); range.setStart(walk.currentNode,from); range.setEnd(walk.currentNode,from + run[0].length);
        cell = range.getBoundingClientRect().width/run[0].length/s;
      }
      return {cast:el.dataset.cast,rows:lines.length,cols:Math.max(...lines.map(l => [...l].length)),cell,line:r.height/s/(lines.at(-1) ? lines.length : lines.length-1),font:parseFloat(css.fontSize)*s,
        space:css.whiteSpace,over:el.scrollWidth-el.clientWidth,left:(r.left-pane.left)/s,right:(pane.right-r.right)/s,top:(r.top-pane.top)/s,below:(pane.bottom-r.bottom)/s,room:(pane.right-r.left)/s,light:Math.round(light(el)*1e3)/1e3,front:!!el.closest('.pane.focus') || root.querySelectorAll('.pane').length === 1};
    });
  }
  /** What a stop shows now, in words. */
  function facts(i) {
    const root = stop(i).box, all = q => [...root.querySelectorAll(q)], seen = el => light(el) > .5, s = scale(i);
    const panes = all('.pane').map(p => ({tabs:[...p.querySelectorAll('.tabw')].map(t => text(t.querySelector('.lbl'))),on:text(p.querySelector('.tabw.on .lbl')),
      fronts:p.querySelectorAll('.tabw.on').length,bars:p.querySelectorAll('.bar').length,cast:p.querySelector('.xterm-rows')?.dataset.cast ?? null,box:box(p),tabsBelow:p.querySelector('.tabs')?.getBoundingClientRect().bottom ?? null}));
    const zone = root.querySelector('.drop'), ghost = root.querySelector('.drag-ghost');
    const [head] = all('.bar'), named = head && [...head.querySelectorAll('b, .machine, .path, .place-box, .choice-name')].filter(seen);
    return {
      panes,bars:all('.bar').length,scale:s,window:box(root),
      head:head ? named.filter(el => !named.some(o => o !== el && o.contains(el))).map(text).join(' ') : null,
      drop:zone && {seen:seen(zone),box:box(zone),ghost:text(ghost),ghostSeen:!!ghost && seen(ghost)},
      field:all('a52-textarea,a52-input').filter(seen).map(el => el.textContent || '['+el.dataset.hint+']'),
      // What a reader hears of the keys on show, and what the page says of its state.
      keys:all('button').filter(seen).map(el => el.getAttribute('aria-label') || text(el)),
      status:all('.page-tab-view .kit-state, .kit-head .kit-state').filter(el => seen(el) && text(el)).map(text),
      menu:all('.surface-menu button').filter(el => { const r = el.getBoundingClientRect(), w = root.getBoundingClientRect(); return seen(el) && r.top >= w.top && r.bottom <= w.bottom && r.left >= w.left && r.right <= w.right; }).map(el => text(el.querySelector('.draft-agent > span, .sb-image-name, .sb-image-other-label')) ?? text(el)),
      pieces:all('.person-part').map(text),said:root.innerText.replace(/\s+/g,' ').trim(),
    };
  }
  const nap = () => motionClock.settled();
  /** Steps of `by` until the page says `done`, or `most` milliseconds are over: then it is null, and the check fails. */
  async function until(done,{by = 17,most = 20000,each} = {}) {
    for (let t = 0; t <= most; t += by) {
      if (done()) return t;
      // Work the page keeps for a quiet moment, and events that come with a paint.
      if (!motionClock.pending()) { motionClock.idle(); await motionClock.flush(); }
      motionClock.step(by); await nap(); each?.();
    }
    return null;
  }
  /** Scroll there and let the page's own easing arrive: the milliseconds it took, or null. */
  async function go(y,u,options) {
    scrollTo({top:y,behavior:'instant'}); await motionClock.flush();
    return until(() => A52Board.u === u,options);
  }
  /** Until nothing is asked for any more. */
  const rest = most => until(() => !motionClock.pending(),{by:50,most});

  /** One scene, from now to its end, by its own clock: every state it passes with what it showed last, and every step. */
  async function play(i,{by = 50,most = 30000} = {}) {
    const {scene} = stop(i), steps = [], order = [], states = {}, beats = [], faults = [], sizes = new Set();
    const read = () => {
      const name = scene.changes?.names[scene.state] ?? '', fresh = order.at(-1) !== name;
      if (fresh) order.push(name);
      // Every state lasts longer than a quarter of a second: what it shows is read as it begins and every 150 ms after.
      if (fresh || steps.length%3 === 0 || scene.mode !== 'play') { states[name] = facts(i); states[name].terminals = terminals(i); }
      sizes.add([...stop(i).box.querySelectorAll('.win')].concat(stop(i).box).map(el => el.offsetWidth+'x'+el.offsetHeight).join());
      steps.push([scene.mode,scene.time,Number(scene.pointer.style.opacity),scene.at[0],scene.at[1]]);
      const beat = extra(i); if (beat && JSON.stringify(beats.at(-1)) !== JSON.stringify(beat)) beats.push(beat);
      for (const el of stop(i).box.querySelectorAll('.xterm-rows')) {
        const r = el.getBoundingClientRect(), pane = el.closest('.pane').getBoundingClientRect();
        if (el.scrollWidth > el.clientWidth || r.bottom > pane.bottom || r.right > pane.right) faults.push([name,el.dataset.cast,Math.round(scene.time),el.scrollWidth-el.clientWidth,pane.bottom-r.bottom,pane.right-r.right]);
      }
    };
    read(); const opening = states[order[0]];
    for (let t = 0; t < most && scene.mode === 'play'; t += by) { motionClock.step(by); await nap(); read(); }
    return {opening,steps,order,states,beats,faults,sizes:[...sizes]};
  }
  /** What moves in the stops whose scenes are more than the app's states. */
  function extra(i) {
    const {name,section,box:root,scene} = stop(i), q = s => root.querySelector(s) ?? section.querySelector(s), on = s => +(light(q(s)) > .5);
    if (name === 'plan' && !A52Board.phone) return {view:text(root.querySelector('.views [aria-pressed=true], .views [data-rank=ordinary]')),list:on('.thing-list'),rows:[...root.querySelectorAll('[data-list-entry]')].filter(r => light(r) > .99).length,board:on('.board-plane'),finder:text(root.querySelector('.finder a52-input')),near:Math.round(scene.push)};
    if (name === 'usage') { const roll = root.querySelector('.roll'); return {enter:!!root.querySelector('[data-enter]'),moved:/translateY\(-(\d+)/.test(roll.style.transform) ? +/translateY\(-(\d+)/.exec(roll.style.transform)[1] > 0 : false}; }
    if (name === 'board' && !A52Board.phone) return {tile:on('.shown .kit-tile')};
    if (name === 'publish' && !A52Board.phone) { const tile = section.querySelector('.shown'); return {tile:tile.offsetWidth+'x'+tile.offsetHeight,says:text(tile)}; }
    if (name === 'machines') return {cards:[...root.querySelectorAll('.pm-card:not(.pm-board)')].filter(c => light(c) > .99).length,away:/Reconnecting/.test(root.textContent)};
    return null;
  }
  /** The surfaces' own sizes, in the page's order: they stay what they are. The tile beside the published page is its scene's (extra). */
  const layout = () => [...document.querySelectorAll('.stop > .thing,.stop > h2,.aside > .thing,#board .shown,.phone-window > .state,.phone-frame,#chrome,#ident,#end-download')].map(el => (el.id || el.className || el.textContent)+' '+el.offsetWidth+'x'+el.offsetHeight);

  // The cells on the screen, as the page itself last drew them: read in the same breath, before the browser takes the picture.
  let drawn = {lit:0,sum:0}, watched = false;
  function watch(on) {
    const cells = A52Board.cells;
    if (!watched) { watched = true; const real = cells.draw; cells.draw = (...how) => { real(...how); if (watch.on) drawn = cells.look(); }; }
    watch.on = on;
  }
  window.story = {text,light,box,scale,terminals,facts,until,go,rest,play,layout,watch,cells:() => ({...drawn,count:A52Board.cells.count}),nap};
}
module.exports = { installStory };
