// What the page's two views share: the surfaces lifted from the app (scripts/render-canvas.cjs), the recorded sessions
// (scripts/render-casts.cjs), and scenes that step a surface through the app's own states by a clock of their own.
(() => {
  'use strict';
  const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), mix = (a, b, t) => a + (b - a) * t;
  const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a)); return u * u * (3 - 2 * u); };
  const glide = (t) => t * t * t * (t * (6 * t - 15) + 10);
  let parts, sessions;
  const read = (name) => fetch('canvas/' + name + '.json').then((r) => { if (!r.ok) throw Error(name); return r.json(); });
  const style = (name) => new Promise((done, fail) => { const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: 'canvas/' + name + '.css', onload: done, onerror: fail }); document.querySelector('link[href="site.css"]').before(link); });
  const load = async (size) => { [parts, sessions] = await Promise.all([read(size), read('sessions'), style(size)]); };

  // Between two windows the browser may draw: setting all of them up at once would hold the first screen for a third of a second.
  const breath = () => new Promise((go) => setTimeout(go));

  // A surface stands in its last state; `changes` are the app's own steps between its states.
  const arrow = '<svg class="pointer" viewBox="0 0 24 28" aria-hidden="true"><path d="M3 2L21 18H13L17 25L13 27L9 19L3 25Z" fill="#121216" stroke="white" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  function surface(name, { w, h } = {}) {
    const part = parts.fragments[name], box = document.createElement('div');
    box.className = 'ui thing thing-' + name; box.inert = true;
    box.style.width = (w ?? part.width) + 'px'; box.style.height = (h ?? part.height) + 'px';
    box.innerHTML = part.html;
    return box;
  }
  function apply(box, steps) {
    for (const [path, name, value] of steps) {
      let node = box.firstChild;
      for (const i of path) node = node?.childNodes[i];
      if (!node) continue;
      if (name === 't') node.data = value;
      else if (name === '') node.innerHTML = value;
      else if (value === null) node.removeAttribute(name);
      else node.setAttribute(name, value);
    }
  }
  const tides = (box) => box.querySelectorAll('.tide').forEach((t) => window.A52Tide.rest(t));

  // One acted scene: its clock, its pointer, its terminals.
  class Scene {
    constructor(name, box, act, key = name) {
      Object.assign(this, { name: key, box, act, stage: box, changes: parts.scenes[key], mode: 'rest', time: 0, waits: [], tweens: [], reels: new Map(), take: 0 });
      this.pointer = document.createElement('span'); this.pointer.className = 'hand'; this.pointer.innerHTML = arrow;
      box.append(this.pointer);
      this.at = [0, 0];
    }
    dress() { this.box.innerHTML = parts.fragments[this.name].html; this.stage.append(this.pointer); this.worn = (this.worn ?? 0) + 1; }
    // Back to the first frame.
    rewind() {
      this.take++; this.time = 0; this.waits = []; this.tweens = []; this.reels.clear(); this.mode = 'ready'; this.follow = null; this.clear();
      if (this.changes) { this.dress(); apply(this.box, this.changes.first); this.state = 0; tides(this.box); }
      this.pointer.style.opacity = 0;
      this.act.first?.(this);
      this.terminals();
    }
    // The last frame, without playing to it.
    finish() {
      this.take++; this.waits = []; this.tweens = []; this.mode = 'rest'; this.time = 1e6; this.clear();
      if (this.changes) { this.dress(); this.state = this.changes.names.length - 1; tides(this.box); }
      this.pointer.style.opacity = 0;
      this.act.last?.(this);
      this.terminals();
    }
    clear() { for (const { flight } of [...this.air ?? [], ...this.wall ? [this.wall] : []]) flight.free(); this.air = []; this.wall = null; this.keys?.remove(); this.keys = null; }
    play() {
      this.mode = 'play';
      const take = this.take;
      this.act(this).then(() => { if (take === this.take) this.mode = 'held'; });
    }
    tick(dt) {
      if (this.mode !== 'play' && this.mode !== 'held') return false;
      this.time += dt;
      for (const tween of [...this.tweens]) {
        const t = clamp((this.time - tween.from) / tween.ms);
        tween.draw(tween.ease(t), t);
        if (t === 1) { this.tweens.splice(this.tweens.indexOf(tween), 1); tween.done(); }
      }
      for (const wait of [...this.waits]) if (this.time >= wait.at) { this.waits.splice(this.waits.indexOf(wait), 1); wait.done(); }
      const running = this.terminals();
      return this.mode === 'play' || running;
    }
    wait(ms) { return new Promise((done) => this.waits.push({ at: this.time + ms, done })); }
    tween(ms, draw, ease = glide) { return new Promise((done) => { draw(ease(0), 0); this.tweens.push({ from: this.time, ms, draw, ease, done }); }); }
    find(what) {
      if (typeof what !== 'string') return what;
      if (what.startsWith('=')) return [...this.box.querySelectorAll('button,.tab')].filter((b) => b.textContent.trim().startsWith(what.slice(1))).at(-1);
      return this.box.querySelector(what);
    }
    // Layout places, so a turning camera never moves the pointer.
    spot(what, fx = .5, fy = .5) {
      const el = this.find(what);
      if (!el) return this.at;
      let x = el.offsetWidth * fx, y = el.offsetHeight * fy;
      for (let n = el; n && n !== this.stage; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; if (n !== el) { x -= n.scrollLeft; y -= n.scrollTop; } }
      return [x, y];
    }
    place([x, y]) { this.at = [x, y]; this.pointer.style.transform = `translate(${x.toFixed(2)}px,${y.toFixed(2)}px)`; this.follow?.(x, y); }
    appear(at) { this.place(at); return this.tween(140, (e) => { this.pointer.style.opacity = e; }); }
    leave() { return this.tween(260, (e) => { this.pointer.style.opacity = 1 - e; }); }
    move(what, fx, fy) {
      const to = Array.isArray(what) ? what : this.spot(what, fx, fy), from = this.at, far = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const bend = Math.min(26, far * .06) * (to[0] > from[0] ? -1 : 1);
      this.over(null);
      return this.tween(clamp(210 + far * .72, 260, 820), (e, t) => this.place([mix(from[0], to[0], e), mix(from[1], to[1], e) + bend * Math.sin(Math.PI * t)]),
        (t) => 1 - Math.pow(1 - smooth(0, 1, t), 1.35)).then(() => { if (!Array.isArray(what)) this.over(what); });
    }
    // A part that shows more of itself while the pointer is anywhere on it.
    touch(what) {
      const el = this.find(what), [x, y] = this.spot(el, 0, 0), [r, b] = this.spot(el, 1, 1);
      this.follow = (px, py) => el.classList.toggle('is-hover', px >= x && px <= r && py >= y && py <= b);
    }
    over(what) {
      this.lit?.classList.remove('is-hover'); this.lit = what && this.find(what)?.closest('button,.kit-key,.tab,.pm-card') || null;
      this.lit?.classList.add('is-hover');
      // In an open list the row the keyboard stood on gives way to the row under the pointer.
      this.lit?.parentElement.querySelector(':scope > .is-focus')?.classList.remove('is-focus');
    }
    async press() {
      const mark = this.pointer.firstChild;
      this.lit?.classList.add('is-active');
      await this.tween(70, (e) => { mark.style.transform = `scale(${1 - .14 * e})`; });
      const lit = this.lit;
      this.tween(130, (e) => { mark.style.transform = `scale(${.86 + .14 * e})`; }).then(() => lit?.classList.remove('is-active'));
      await this.wait(50);
    }
    // Two keys of the keyboard, pressed. They stand beside the window for as long as it takes.
    async chord(...keys) {
      const el = this.keys = document.createElement('div'); el.className = 'chord'; el.setAttribute('aria-hidden', 'true');
      for (const k of keys) { const cap = document.createElement('kbd'); cap.textContent = k; el.append(cap); }
      this.box.parentElement.append(el);
      await this.tween(150, (e) => { el.style.opacity = e; });
      await this.wait(170);
      for (const cap of el.children) { cap.classList.add('is-down'); await this.wait(70); }
      this.wait(170).then(() => { for (const cap of el.children) cap.classList.remove('is-down'); return this.tween(420, (e) => { el.style.opacity = 1 - smooth(.35, 1, e); }, (t) => t); }).then(() => { el.remove(); if (this.keys === el) this.keys = null; });
      await this.wait(40);
    }
    // One thing gives up its cells and another is made of them. `into` shows when they are there.
    async cells(flight, into, ms = 1000) {
      if (!flight) return;
      into = [into].flat().filter(Boolean);
      const one = { flight, p: 0 }; this.air.push(one);
      for (const el of into) el.style.opacity = 0;
      await this.tween(ms, (e, t) => { one.p = Math.min(1, .001 + t); const o = smooth(.8, .97, t); for (const el of into) el.style.opacity = o === 1 ? '' : o; }, (t) => t);
      this.air.splice(this.air.indexOf(one), 1); flight.free();
    }
    // The app's next states, up to this one.
    to(name) {
      const { names, steps } = this.changes, end = names.indexOf(name);
      this.over(null);
      while (this.state < end) apply(this.box, steps[this.state++]);
      tides(this.box); this.terminals();
    }
    async type(field, text, ms = 46) {
      const el = this.find(field);
      if (!el) { console.error('No field to type into at ' + this.name); return; }
      const rhythm = [48, 67, 52, 43, 69, 55, 72, 48, 53, 64, 78, 45, 57];
      el.textContent = '';
      for (let i = 1; i <= text.length; i += 1) { el.textContent = text.slice(0, i); if (el.localName === 'a52-input') el.scrollLeft = el.scrollWidth; await this.wait(rhythm[i % rhythm.length] * ms / 57 * (text[i - 1] === ' ' ? 1.5 : 1)); }
    }
    session(slot, reel = slot) { this.reels.set(slot, { reel, from: this.time }); this.terminals(); }
    // Every terminal on show, at its recording's own time. True while a recording still runs.
    terminals() {
      let running = false;
      for (const el of this.box.querySelectorAll('[data-cast]')) {
        const run = this.reels.get(el.dataset.cast) ?? { reel: el.dataset.cast, from: this.mode === 'rest' ? -1e9 : 1e12 };
        const reel = sessions.reels[run.reel];
        if (!reel) continue;
        const ms = this.time - run.from;
        let screen = reel[0];
        for (const frame of reel) if (frame.at <= ms) screen = frame;
        if (screen !== reel.at(-1) && ms >= 0) running = true;
        if (el.screen === screen) continue;
        el.screen = screen;
        el.innerHTML = screen.lines.map((i) => sessions.rows[i]).join('\n');
      }
      return running;
    }
  }

  window.A52Scene = { breath, load, surface, apply, tides, Scene, clamp, mix, smooth, glide, get parts() { return parts; } };
})();
