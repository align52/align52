// Drive the site's real RAF callbacks. Native paints deliver layout and intersection
// observations between seeks. Neither screenshot speed nor the machine's clock advances a pose.
function installClock() {
  const nativeFrame = window.requestAnimationFrame.bind(window);
  const callbacks = new Map();
  let time = 1000, id = 0;
  window.requestAnimationFrame = fn => { callbacks.set(++id,fn); return id; };
  window.cancelAnimationFrame = id => callbacks.delete(id);
  Object.defineProperty(performance,'now',{value:() => time});
  window.motionClock = {
    flush: () => new Promise(resolve => nativeFrame(() => nativeFrame(() => nativeFrame(resolve)))),
    step(ms) {
      time += ms;
      const batch = [...callbacks];
      for (const [key,fn] of batch) if (callbacks.delete(key)) fn(time);
    },
    pending:() => callbacks.size
  };
}
async function settle(page) {
  await page.evaluate(async () => { await motionClock.flush(); motionClock.step(0); await motionClock.flush(); motionClock.step(0); });
}
async function step(page,ms) { await page.evaluate(ms => motionClock.step(ms),ms); }
module.exports = {installClock,settle,step};
