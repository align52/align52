import { motionAllowed } from '../motion/timing.ts';

/** CSS owns the clock. Consume the one-shot on completion or cancellation, including
 *  a switch to Still. Removing the attribute leaves the final reading on screen. */
export function reveal(el: Element, attribute: string, animation: string) {
  if (!motionAllowed() || document.hidden) return;
  const finish = () => {
    el.removeAttribute(attribute);
    el.removeEventListener('animationend', ended);
    el.removeEventListener('animationcancel', ended);
    document.removeEventListener('visibilitychange', finish);
  };
  const ended = (event: Event) => {
    if ((event as AnimationEvent).animationName === animation) finish();
  };
  el.setAttribute(attribute, '');
  el.addEventListener('animationend', ended);
  el.addEventListener('animationcancel', ended);
  document.addEventListener('visibilitychange', finish);
  return finish;
}
