/** One run of `work` in the next animation frame, however often it is asked for before then.
 *
 *  A size observer's callback measures, and whatever it writes that can move layout waits for the frame. A write made
 *  during the delivery can resize an element the browser observes, and the browser answers that with the page error
 *  "ResizeObserver loop completed with undelivered notifications". The first frame after the callback delivers the
 *  new size the ordinary way. `cancel` drops a pending run (a cleanup). */
export function nextFrame(work: () => void) {
  let frame = 0;
  const run = () => ((frame = 0), work());
  const ask = () => void (frame ||= requestAnimationFrame(run));
  ask.cancel = () => (cancelAnimationFrame(frame), (frame = 0));
  return ask;
}

/** One small, cancellable piece of non-interactive work. Give input and
 * the next paint priority, including on engines without idle callbacks. */
export function idle(work: () => void) {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(work, {timeout: 1000});
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(work, 32);
  return () => clearTimeout(id);
}
