// Scrolling without bars. No scroller in either page shows one (parts.css); each says instead, as `data-more`, which
// way there is more ("up", "down", "up down"; "left", "right" for the tabs and a preview's actions), and the styles dissolve its content at
// that edge only, so the cue itself says which way one can go. One mechanism for every scroller: they are marked
// after anything is drawn, as they scroll, and when the window is resized.
import { options } from 'preact';

// “Depth by rank”: a scrolling area inside a panel ends in a soft edge, never a hard cut: a sheet, Settings, the tabs,
// a preview, a menu.
const SCROLLERS = '.tree, .sh-b, .set-pane, .tabs[role=tablist], .tab-strip, .pv-do, .pv-b, .md-t, .surface-menu';
function mark(el: Element) {
  const more = [
    el.scrollTop > 1 && 'up', el.scrollTop + el.clientHeight < el.scrollHeight - 1 && 'down',
    el.scrollLeft > 1 && 'left', el.scrollLeft + el.clientWidth < el.scrollWidth - 1 && 'right',
  ].filter(Boolean).join(' ');
  if ((el.getAttribute('data-more') ?? '') !== more) el.setAttribute('data-more', more);
}
// A turn can contain several Preact commits and native focus changes.
// Read once, after those commits. Never start a new observation inside
// another size observer's delivery.
let due = false;
function marks() {
  if (due) return;
  due = true;
  requestAnimationFrame(() => {
    due = false;
    document.querySelectorAll(SCROLLERS).forEach(mark);
  });
}
const drawn = options.diffed;
options.diffed = (v) => (drawn?.(v), marks());
document.addEventListener('scroll', (e) => e.target instanceof Element && e.target.matches(SCROLLERS) && mark(e.target), { capture: true, passive: true });
// A fold in Settings grows and shuts by a transition of its row, after the drawing that began it.
document.addEventListener('transitionend', (e) => e.propertyName === 'grid-template-rows' && marks());
addEventListener('resize', marks);
