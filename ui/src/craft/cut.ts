// “Craft”, the cut and its whole form (docs/build/craft-foundation.md): one mechanism for everything that is cut to
// fit its place and shown whole. Sentences are never cut. A machine string (a command, a path, a file, a key) is cut
// on one line at the letter by the browser (`.craft-cut`, the `Cut` component); a name that stands alone or beside
// others but not under them (a step of a flow in a part's List, a board's name over its picture) is cut after its last
// whole word that fits, then “…” (`wholeWords`); names that stand under each other in a column are cut by the browser
// at the letter, so that the column's edge stays even.
//
// Whatever is cut shows whole while the pointer rests on it or the keyboard is on it: in place, its text starting where
// the cut one starts, bright, on the pop-over surface (`.name-reveal`), on a layer of its own over the window, so that
// nothing in the view moves or changes its box, and inside the pane it belongs to; gone when the pointer or the
// keyboard leaves.
//
// A view marks the thing the pointer or the keyboard is on with `data-reveal`, and the cut words in it with
// `data-name`; words the window cut itself carry their whole form in `data-full`, words the browser cuts at the letter
// need nothing more. `data-reveal="down"` keeps the whole form in the words' own column, wrapped, growing downwards: a
// step of a flow, whose neighbours to the right show where the flow goes. Otherwise the whole form runs on to the right
// as far as the pane allows, as a cell of a column does over the rest of its row.
const ELLIPSIS = '…';
let ruler: CanvasRenderingContext2D | null = null;

/** The font a canvas measures an element's words in. */
export function fontOf(look: CSSStyleDeclaration) {
  return look.fontStyle + ' ' + look.fontWeight + ' ' + look.fontSize + ' ' + look.fontFamily;
}

function measure(font: string) {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return null;
  ruler.font = font;
  return (text: string) => ruler!.measureText(text).width;
}

/** The name in at most `lines` lines of `room`: whole, or broken between words with its last line cut after a whole
 *  word, then “…”. A first word wider than its room stays whole here, and the browser cuts it. */
export function wholeWords(name: string, room: number, font: string, lines = 1): string {
  const wide = measure(font);
  if (!wide || !(room > 0)) return name;
  const words = name.trim().split(/\s+/);
  const rows: string[][] = [[]];
  for (const word of words) {
    const row = rows.at(-1)!;
    if (!row.length || wide([...row, word].join(' ')) <= room) row.push(word);
    else rows.push([word]);
  }
  if (rows.length <= lines && rows.every((r) => wide(r.join(' ')) <= room)) return name;
  const before = rows.slice(0, lines - 1).map((r) => r.join(' '));
  const last = rows.slice(lines - 1).flat();
  for (let n = last.length - 1; n > 0; n--) {
    const kept = last.slice(0, n).join(' ').replace(/[,;:.]+$/, '') + ELLIPSIS;
    if (wide(kept) <= room) return [...before, kept].join(' ');
  }
  return name;
}

/** The room a name has in its row: the row's width less what stands beside the name and the gaps between them. */
export function roomBeside(name: Element, row: Element, width: number) {
  const look = getComputedStyle(row);
  const laid = [...row.children].filter((c) => getComputedStyle(c).position !== 'absolute');
  const beside = laid.filter((c) => c !== name).reduce((sum, c) => sum + (c as HTMLElement).offsetWidth, 0);
  const gaps = (parseFloat(look.columnGap) || 0) * (laid.length - 1);
  return width - parseFloat(look.paddingLeft) - parseFloat(look.paddingRight) - gaps - beside - 1;
}

let pointer: Element | null = null;
let keyboard: Element | null = null;
let shown: { host: Element; layer: HTMLElement } | null = null;

const hostOf = (target: EventTarget | null) => (target instanceof Element ? target.closest('[data-reveal]') : null);
const nameOf = (host: Element) => (host.matches('[data-name]') ? host : host.querySelector('[data-name]')) as HTMLElement | null;

/** The whole words, when what shows of them is cut. */
function cut(name: HTMLElement): string | null {
  const full = name.dataset.full ?? name.textContent ?? '';
  if (name.dataset.full !== undefined) return name.textContent !== full ? full : null;
  return name.scrollWidth > name.clientWidth + 0.5 ? full : null;
}

function hide() {
  shown?.layer.remove();
  shown = null;
}

function show(host: Element) {
  if (shown?.host === host && shown.layer.isConnected) return;
  hide();
  const name = nameOf(host);
  const full = name && host.isConnected ? cut(name) : null;
  if (!name || !full) return;
  const look = getComputedStyle(name), at = name.getBoundingClientRect();
  const pane = (host.closest('.pane') ?? document.documentElement).getBoundingClientRect();
  const layer = document.createElement('div');
  layer.className = 'name-reveal';
  layer.setAttribute('aria-hidden', 'true');
  layer.textContent = full;
  Object.assign(layer.style, { font: look.font, letterSpacing: look.letterSpacing, fontVariantNumeric: look.fontVariantNumeric });
  document.body.append(layer);
  // The layer's text starts where the cut text starts; its padding is the room round it.
  const pad = parseFloat(getComputedStyle(layer).paddingLeft) || 0, padTop = parseFloat(getComputedStyle(layer).paddingTop) || 0;
  const left = Math.max(pane.left, at.left - pad);
  const room = Math.max(at.width + 2 * pad, pane.right - left);
  layer.style.left = left + 'px';
  layer.style.maxWidth = (host.getAttribute('data-reveal') === 'down' ? at.width + 2 * pad : room) + 'px';
  if (host.getAttribute('data-reveal') === 'down') layer.style.width = at.width + 2 * pad + 'px';
  const height = layer.getBoundingClientRect().height;
  layer.style.top = Math.max(pane.top, Math.min(at.top - padTop, pane.bottom - height)) + 'px';
  shown = { host, layer };
}

function update() {
  const host = [pointer, keyboard].find((h) => h?.isConnected);
  if (host) show(host);
  else hide();
}

let installed = false;
/** Follows the pointer and the keyboard over the whole window, once. */
export function installReveal() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  document.addEventListener('pointerover', (e) => { pointer = hostOf(e.target); update(); }, true);
  document.addEventListener('pointerout', (e) => { if (!hostOf(e.relatedTarget)) { pointer = null; update(); } }, true);
  document.addEventListener('focusin', (e) => { keyboard = hostOf(e.target); update(); }, true);
  document.addEventListener('focusout', (e) => { keyboard = hostOf(e.relatedTarget); update(); }, true);
  // What scrolls or resizes under a shown form takes it away; the next pointer move brings it back where it now stands.
  document.addEventListener('scroll', () => { pointer = null; hide(); requestAnimationFrame(update); }, true);
  window.addEventListener('resize', hide);
}
