// Drive the site's real RAF callbacks, its longer timers and its idle work. Native paints deliver layout and intersection
// observations between seeks. Neither screenshot speed nor the machine's clock advances a pose.
function installClock() {
  const nativeFrame = window.requestAnimationFrame.bind(window), nativeTimeout = window.setTimeout.bind(window), nativeClear = window.clearTimeout.bind(window);
  const callbacks = new Map(), timers = new Map(), idles = new Map();
  let time = 1000, id = 0, timer = -1e9;
  window.requestAnimationFrame = fn => { callbacks.set(++id,fn); return id; };
  window.cancelAnimationFrame = id => callbacks.delete(id);
  // A wait of a tenth of a second or more is part of what the page shows (a key's light, a copied command's answer) and
  // runs by this clock. Shorter ones only let the browser breathe while the page is set up.
  window.setTimeout = (fn,ms = 0,...args) => {
    if (!(ms >= 100)) return nativeTimeout(fn,ms,...args);
    timers.set(--timer,{at:time + ms,fn:() => fn(...args)}); return timer;
  };
  window.clearTimeout = key => { if (!timers.delete(key)) nativeClear(key); };
  // Both engines alike: work for idle moments is done when a check says so, not when the machine finds time.
  window.requestIdleCallback = fn => { idles.set(++id,fn); return id; };
  window.cancelIdleCallback = key => idles.delete(key);
  Object.defineProperty(performance,'now',{value:() => time});
  const pipe = new MessageChannel();
  window.motionClock = {
    flush: () => new Promise(resolve => nativeFrame(() => nativeFrame(() => nativeFrame(resolve)))),
    // Everything that waited for a promise has run when the next message arrives.
    settled: () => new Promise(resolve => { pipe.port1.onmessage = () => resolve(); pipe.port2.postMessage(0); }),
    step(ms) {
      time += ms;
      for (const [key,due] of [...timers].sort((a,b) => a[1].at - b[1].at)) if (due.at <= time && timers.delete(key)) due.fn();
      const batch = [...callbacks];
      for (const [key,fn] of batch) if (callbacks.delete(key)) fn(time);
    },
    idle() { const batch = [...idles]; for (const [key,fn] of batch) if (idles.delete(key)) fn({didTimeout:false,timeRemaining:() => 50}); return batch.length; },
    pending:() => callbacks.size
  };
}
async function settle(page) {
  await page.evaluate(async () => { await motionClock.flush(); motionClock.step(0); await motionClock.flush(); motionClock.step(0); });
}
async function step(page,ms) { await page.evaluate(ms => motionClock.step(ms),ms); }
module.exports = {installClock,settle,step};
