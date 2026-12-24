// Called once per gesture in the window. Only the test's native rAF fence
// uses the real scheduler. Gesture position and app frame time are fixed.
module.exports = async function motion({ name, steps }) {
  const b = window.bench;
  const port = document.querySelector('.pb-port'),
    p = port.getBoundingClientRect();
  const plane = port.querySelector('.board-plane'),
    x = p.x + p.width / 2,
    y = p.y + p.height / 2;
  const z = () => +plane.dataset.zoom;
  const slots = [...port.querySelectorAll('.pb-thumbnail')];
  const rects = slots.map((el) => el.getBoundingClientRect());
  const target = rects.sort((a, c) => Math.hypot(c.x - x, c.y - y) - Math.hypot(a.x - x, a.y - y))[0];
  const dx = target.x + target.width / 2 - x,
    dy = target.y + target.height / 2 - y;
  const factor = Math.pow(1.4 / z(), 1 / steps);
  const oldRAF = window.requestAnimationFrame,
    cancel = window.cancelAnimationFrame,
    real = performance.now;
  const pending = new Map();
  let next = -1,
    time = 0;
  const frames = [];
  const base = real.call(performance);
  window.requestAnimationFrame = (fn) => {
    pending.set(--next, fn);
    return next;
  };
  window.cancelAnimationFrame = (key) => {
    if (key < 0) pending.delete(key);
    else cancel(key);
  };
  Object.defineProperty(performance, 'now', { configurable: true, value: () => base + time });
  const visible = new Set();
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries)
        if (entry.isIntersecting) visible.add(entry.target);
        else visible.delete(entry.target);
    },
    { root: port },
  );
  slots.forEach((el) => io.observe(el));
  try {
    await b.frame();
    await b.frame();
    b.begin(name);
    for (let i = 1; i <= steps; i++) {
      time = i * 16;
      const batch = [...pending.values()];
      pending.clear();
      if (name === 'zoom') b.wheel(0, -Math.log(factor) / 0.009, true, x, y);
      else b.wheel(dx / steps, dy / steps, false, x, y);
      for (const fn of batch) fn(base + time);
      await b.frame();
      // The next native paint opportunity has followed this input.
      frames.push({
        time,
        z: z(),
        inView: visible.size,
        frames: port.querySelectorAll('iframe').length,
        outside: slots.filter((el) => !visible.has(el) && el.querySelector('iframe')).length,
      });
      b.mark('f' + i);
    }
  } finally {
    io.disconnect();
    window.requestAnimationFrame = oldRAF;
    window.cancelAnimationFrame = cancel;
    delete performance.now;
    for (const fn of pending.values()) oldRAF(fn);
  }
  await b.frame();
  await b.frame();
  await b.quiet(350);
  return { ...b.finish(), frames, distance: name === 'pan' ? [dx, dy] : undefined };
};
