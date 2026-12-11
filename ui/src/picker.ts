// “Twelve rules of craft”, Origin and Timing. A picker grows from its key,
// stays on the chosen side while filtering, and scrolls within the free room.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { nextFrame } from './frame.ts';
import { motionAllowed, timing, token } from './motion/timing.ts';

export const topPicker = () => [...document.querySelectorAll<HTMLElement>('[data-picker]:popover-open:not([inert])')].at(-1);

export function cycleTab(e: KeyboardEvent, root: HTMLElement, allButtons = true) {
  const controls = [...root.querySelectorAll<HTMLElement>('button,input,textarea,select,a[href],[tabindex],[contenteditable=true]')]
    .filter(el => (el.tabIndex >= 0 || allButtons && el.matches('button')) && !el.matches(':disabled,[aria-disabled=true]') && !el.closest('[inert]') &&
      el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
  const i = controls.indexOf(document.activeElement as HTMLElement);
  const next = e.shiftKey ? (i <= 0 ? controls.length - 1 : i - 1) : (i + 1) % controls.length;
  e.preventDefault();
  e.stopImmediatePropagation();
  (controls[next] ?? root).focus({focusVisible:true});
}

// The inert copy keeps the last painted shortcuts when focus goes to the opener.
// The live field and its listeners can go away on the first frame of dismissal.
export function departingFace(live: HTMLElement) {
  const copy = live.cloneNode(true) as HTMLElement;
  const originals = [live, ...live.querySelectorAll<HTMLElement>('*')];
  const copies = [copy, ...copy.querySelectorAll<HTMLElement>('*')];
  const scrolled: {el:HTMLElement; left:number; top:number}[] = [];
  for (const [i, el] of copies.entries()) {
    const original = originals[i]!;
    el.removeAttribute('id');
    if (el.hasAttribute('data-held')) el.removeAttribute('data-keys');
    if (original.scrollTop || original.scrollLeft)
      scrolled.push({el, left:original.scrollLeft, top:original.scrollTop});
    if (original.matches(':focus-within,:hover')) {
      const style = getComputedStyle(original);
      for (const property of ['background','color','box-shadow','outline','outline-offset','border-image'])
        el.style.setProperty(property,style.getPropertyValue(property));
    }
  }
  // Each open popover has its own top-layer face during its fold.
  copy.querySelectorAll('[popover]').forEach(el => el.remove());
  // Scroll offsets become writable when the copy joins the document.
  if (scrolled.length) queueMicrotask(() => {
    for (const {el,left,top} of scrolled) { el.scrollLeft = left; el.scrollTop = top; }
  });
  copy.inert = true;
  copy.removeAttribute('role');
  copy.setAttribute('aria-hidden', 'true');
  const style = getComputedStyle(live);
  copy.style.transform = style.transform;
  copy.style.opacity = style.opacity;
  return copy;
}

// Each key can interrupt its own fold without disturbing another pane's menu.
const folds = new WeakMap<HTMLElement,HTMLElement>();
// Only one floating picker stands open at a time: opening another (e.g. New session over the path menu) closes the earlier one.
const openPickers = new Set<{ menu: HTMLElement; close: () => void }>();
export function usePicker(trigger: (menu: HTMLElement) => HTMLElement | null, close: (cancel:boolean) => void, preferAbove = false) {
  const panel = useRef<HTMLDivElement>(null);
  const handler = useRef(close);
  handler.current = close;
  useLayoutEffect(() => {
    const menu = panel.current, key = menu && trigger(menu);
    if (!menu || !key) return;
    // Reopening interrupts the previous fold before it can cover the new menu.
    const small = 'scale(.94)';
    const previous = folds.get(key);
    const style = previous?.isConnected && previous.className === menu.className ? getComputedStyle(previous) : null;
    const start = {opacity:style?.opacity ?? '0',transform:style?.transform ?? small};
    previous?.remove();
    folds.delete(key);
    for (const other of [...openPickers]) if (!other.menu.contains(key)) other.close();
    const entry = { menu, close: () => handler.current(false) };
    openPickers.add(entry);
    menu.showPopover();
    const gap = parseFloat(token('--sp1'));
    let above: boolean;
    const position = (resize = false) => {
      const at = key.getBoundingClientRect();
      if (!at.width) { handler.current(false); return; }
      menu.style.setProperty('--picker-key-width', at.width + 'px');
      const upper = at.top - gap * 2;
      const lower = innerHeight - at.bottom - gap * 2;
      if (above === undefined || resize) {
        const height = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
        above = preferAbove && upper >= height || lower < height && upper > lower;
      }
      menu.style.maxHeight = Math.max(0,above ? upper : lower) + 'px';
      const left = Math.max(gap,Math.min(at.left,innerWidth - menu.offsetWidth - gap));
      menu.style.left = left + 'px';
      menu.style.top = (above ? at.top - gap - menu.offsetHeight : at.bottom + gap) + 'px';
      menu.style.transformOrigin = Math.min(menu.offsetWidth,Math.max(0,at.left + at.width / 2 - left)) + 'px ' + (above ? 'bottom' : 'top');
    };
    position();
    const resize = () => position(true);
    const scroll = (e:Event) => { if (!menu.contains(e.target as Node)) position(); };
    const keys = (e:KeyboardEvent) => {
      if (topPicker() !== menu || e.isComposing) return;
      if (e.key === 'Tab') cycleTab(e,menu);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        handler.current(true);
      }
    };
    const outside = (e:PointerEvent) => {
      const node = e.target as Node;
      if (topPicker() === menu && !menu.contains(node) && !key.contains(node)) handler.current(false);
    };
    const placed = nextFrame(position), observer = new ResizeObserver(placed);
    observer.observe(key); observer.observe(menu);    window.addEventListener('resize',resize);
    document.addEventListener('scroll',scroll,true);
    document.addEventListener('keydown',keys,true);
    document.addEventListener('pointerdown',outside,true);
    const entrance = motionAllowed() ? menu.animate([start,{opacity:1,transform:'scale(1)'}],timing('--t-menu-in','--spring')) : null;
    // The popup's own entrance can still be moving the key. Follow those frames only.
    let follow = 0;
    const track = () => {
      position();
      if (key.closest('.sheet')?.getAnimations().some(a => a.playState === 'running')) follow = requestAnimationFrame(track);
    };
    follow = requestAnimationFrame(track);
    return () => {
      openPickers.delete(entry);
      observer.disconnect();
      placed.cancel();
      cancelAnimationFrame(follow);
      window.removeEventListener('resize',resize);
      document.removeEventListener('scroll',scroll,true);
      document.removeEventListener('keydown',keys,true);
      document.removeEventListener('pointerdown',outside,true);
      if (motionAllowed() && menu.matches(':popover-open') && menu.parentElement) {
        const copy = departingFace(menu);
        copy.removeAttribute('data-picker');
        copy.dataset.foldingPicker = '';
        copy.style.pointerEvents = 'none';
        menu.parentElement.append(copy);
        copy.showPopover();
        copy.scrollTop = menu.scrollTop;
        const fold = copy.animate({opacity:[Number(copy.style.opacity),0],transform:[copy.style.transform,small]},timing('--t-menu-out','--ease-fold'));
        folds.set(key,copy);
        fold.onfinish = () => {
          copy.remove();
          if (folds.get(key) === copy) folds.delete(key);
        };
      }
      entrance?.cancel();
      if (menu.matches(':popover-open')) menu.hidePopover();
    };
  },[]);
  return panel;
}
