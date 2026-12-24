import { motionAllowed, onMotionStop } from '../motion/timing.ts';

// These are paint-only layers. The underlying text and controls already own
// their final positions. Retire the ink on Still even when the next style
// pass (and thus the CSS animation's cancellation) has yet to run.
export function receipt(parent: Element, className: string, content: string | HTMLButtonElement = '') {
  if (!motionAllowed() || document.hidden) return;
  const layer = document.createElement('span');
  layer.className = className;
  layer.setAttribute('aria-hidden', 'true');
  if (typeof content === 'string') layer.textContent = content;
  else {
    // The timer keeps its tabular box (including a leading space for 9…1).
    // Only copy its paint, never another live timer or interactive control.
    for (const child of content.childNodes) {
      const copy = document.createElement('span');
      copy.textContent = child.textContent;
      layer.append(copy);
    }
  }
  parent.append(layer);
  const stop = onMotionStop(() => remove());
  function remove() {
    stop();
    layer.remove();
  }
  const track = layer.getAnimations()[0];
  if (track) track.finished.then(remove, remove);
  else remove();
  return remove;
}
