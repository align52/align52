// “Twelve rules of craft”, Origin and Timing. A picker opens at its key,
// stays on the chosen side while filtering, and scrolls within the free room.
import { useLayoutEffect, useRef } from 'preact/hooks';
import { nextFrame } from './frame.ts';
import { token } from './motion/timing.ts';

export const topPicker = () => [...document.querySelectorAll<HTMLElement>('[data-picker]:popover-open:not([inert], [inert] *)')].at(-1);

export function cycleTab(e: KeyboardEvent, root: HTMLElement | HTMLElement[], allButtons = true, mode: 'cycle' | 'step' = 'cycle') {
  const roots = Array.isArray(root) ? root : [root];
  const controls = roots.flatMap(el => [...el.querySelectorAll<HTMLElement>('button,input,textarea,select,a[href],[tabindex],[contenteditable=true]')])
    .filter(el => (el.tabIndex >= 0 || allButtons && el.matches('button')) && !el.matches(':disabled,[aria-disabled=true]:not([data-tells])') && !el.closest('[inert]') &&
      el.getClientRects().length && getComputedStyle(el).visibility === 'visible');
  const i = controls.indexOf(document.activeElement as HTMLElement);
  // Use step for views that share the window's tab order.
  if (mode === 'step' && (i < 0 || (e.shiftKey ? i === 0 : i === controls.length - 1))) return;
  const next = e.shiftKey ? (i <= 0 ? controls.length - 1 : i - 1) : (i + 1) % controls.length;
  e.preventDefault();
  e.stopImmediatePropagation();
  (controls[next] ?? roots[0])?.focus({focusVisible:true});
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
  // A dismissed sheet never keeps a floating menu.
  copy.querySelectorAll('[popover]').forEach(el => el.remove());
  // Scroll offsets become writable when the copy joins the document.
  if (scrolled.length) queueMicrotask(() => {
    for (const {el,left,top} of scrolled) { el.scrollLeft = left; el.scrollTop = top; }
  });
  copy.inert = true;
  copy.removeAttribute('role');
  copy.setAttribute('aria-hidden', 'true');
  return copy;
}

// Measure the largest set of rows before the first paint, including fractional borders.
// The viewport can still limit the box. Subsequent choices scroll inside it.
export function sizeMenu(menu: HTMLElement) {
  const box = menu.getBoundingClientRect();
  menu.style.width = box.width + 'px';
  menu.style.height = box.height + 'px';
  return box;
}

// Only one floating picker stands open at a time: opening another (e.g. New session over the path menu) closes the earlier one.
const openPickers = new Set<{ menu: HTMLElement; close: () => void }>();
export type PickerPlacement = (anchor: DOMRect, width: number, panel: HTMLElement) => {bottom:number; left:number; maxHeight:number; top?:number};
export function usePicker(trigger: (menu: HTMLElement) => HTMLElement | null, close: (cancel:boolean) => void, preferAbove = false, preferRight = false, placement?: PickerPlacement, restoreOutside = false) {
  const panel = useRef<HTMLDivElement>(null);
  const handler = useRef(close);
  handler.current = close;
  useLayoutEffect(() => {
    const menu = panel.current, key = menu && trigger(menu);
    if (!menu || !key) return;
    for (const other of [...openPickers]) if (!other.menu.contains(key)) other.close();
    const entry = { menu, close: () => handler.current(false) };
    openPickers.add(entry);
    menu.showPopover();
    const gap = parseFloat(token('--sp1'));
    const initial = key.getBoundingClientRect();
    menu.style.setProperty('--picker-key-width', initial.width + 'px');
    menu.style.maxHeight = 'none';
    const size = sizeMenu(menu);
    let above: boolean;
    const position = (resize = false) => {
      const at = key.getBoundingClientRect();
      if (!at.width) { handler.current(false); return; }
      if (placement) {
        const {bottom, left, maxHeight, top} = placement(at, size.width, menu);
        menu.style.maxHeight = Math.max(0, maxHeight) + 'px';
        menu.style.left = Math.max(gap, Math.min(left, innerWidth - Math.round(size.width) - gap)) + 'px';
        menu.style.top = (top ?? bottom - Math.min(size.height, Math.max(0, maxHeight))) + 'px';
        return;
      }
      const upper = at.top - gap * 2;
      const lower = innerHeight - at.bottom - gap * 2;
      if (above === undefined || resize) {
        const height = size.height;
        above = preferAbove && upper >= height || lower < height && upper > lower;
      }
      menu.style.maxHeight = Math.max(0,above ? upper : lower) + 'px';
      const width = size.width, height = Math.min(size.height, Math.max(0, above ? upper : lower));
      const wantLeft = preferRight ? at.right - width : at.left;
      const left = Math.max(gap,Math.min(wantLeft,innerWidth - width - gap));
      menu.style.left = left + 'px';
      menu.style.top = (above ? at.top - gap - height : at.bottom + gap) + 'px';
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
      if (topPicker() !== menu || menu.contains(node) || key.contains(node)) return;
      // A press on bare workspace returns to the opener. Let an actual
      // control (including the other head key) take focus normally.
      const restore = restoreOutside && !(node instanceof Element && node.closest('button,input,textarea,select,a,[tabindex],[contenteditable]'));
      if (restore) e.preventDefault();
      handler.current(restore);
    };
    const placed = nextFrame(position), observer = new ResizeObserver(placed);
    observer.observe(key);
    window.addEventListener('resize',resize);
    document.addEventListener('scroll',scroll,true);
    document.addEventListener('keydown',keys,true);
    document.addEventListener('pointerdown',outside,true);
    return () => {
      openPickers.delete(entry);
      observer.disconnect();
      placed.cancel();
      window.removeEventListener('resize',resize);
      document.removeEventListener('scroll',scroll,true);
      document.removeEventListener('keydown',keys,true);
      document.removeEventListener('pointerdown',outside,true);
      if (menu.matches(':popover-open')) menu.hidePopover();
    };
  },[]);
  return panel;
}
