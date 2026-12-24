// “Craft”, one clock for everything that shows work (docs/build/craft-foundation.md).
//
// The running clocks: every clock of the window (“0:42” after “Running since 4:13 PM”) is written by one timer, four
// times a second (so that each clock turns within a quarter second of its own second, whenever it started), while at
// least one clock is on screen and the window is shown; a clock's text is only written when it changes. With none on
// screen the timer stops, and a clock that comes back into view is right at once.
//
// The signs: every motion of work (a sign's parts, a shimmering word) starts at the document timeline's origin, so any
// number of places stand at the same phase; and a sign or word that is off screen holds still (`data-away` on its
// host) until it comes back, when it starts again in step.
const NAMES = new Set(['craft-turn', 'craft-dot', 'craft-glint', 'craft-glint-text']);
const HOSTS = 'svg, .craft-sign, .craft-shimmer';

const QUARTER = 250;
export type ClockForm = 'clock' | 'words';
const clocks = new Map<Element, { since: number; form: ClockForm }>();
const shown = new Set<Element>();
let timer = 0;
let ticks = 0;

/** Elapsed time as a running clock says it: “0:42”, “12:05”, “1:02:03”. */
export function clockWords(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? h + ':' + two(m) + ':' + two(r) : m + ':' + two(r);
}

/** Elapsed duration in words that never read as a clock time: “42 s”, “12 min”, “1 h 4 min”. */
export function elapsedWords(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return h + ' h' + (m ? ' ' + m + ' min' : '');
  if (m) return m + ' min';
  return s + ' s';
}

function write(el: Element, now = Date.now()) {
  const entry = clocks.get(el);
  const elapsed = now - (entry?.since ?? now);
  const words = entry?.form === 'words' ? elapsedWords(elapsed) : clockWords(elapsed);
  if (el.textContent !== words) el.textContent = words;
}

function tick() {
  timer = 0;
  ticks++;
  const now = Date.now();
  for (const el of shown) write(el, now);
  schedule();
}

function schedule() {
  const run = shown.size > 0 && !document.hidden;
  if (!run) {
    clearTimeout(timer);
    timer = 0;
    return;
  }
  if (!timer) timer = window.setTimeout(tick, QUARTER - (Date.now() % QUARTER) + 2);
}

let seen: IntersectionObserver | null = null;
let away: IntersectionObserver | null = null;
let installed = false;

function install() {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  if (typeof IntersectionObserver !== 'undefined') {
    seen = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (e.isIntersecting && clocks.has(e.target)) {
          shown.add(e.target);
          write(e.target);
        } else shown.delete(e.target);
      }
      schedule();
    });
    away = new IntersectionObserver((entries) => {
      for (const e of entries) e.target.toggleAttribute('data-away', !e.isIntersecting);
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) for (const el of shown) write(el);
    schedule();
  });
  // One phase: each motion of work starts at the timeline's origin, whenever and wherever it starts.
  document.addEventListener('animationstart', (event) => {
    if (!NAMES.has(event.animationName)) return;
    const target = event.target as Element;
    const host = target.closest(HOSTS);
    if (host && away) away.observe(host);
    for (const a of target.getAnimations({ subtree: true })) {
      // A finite signal starts with its event. Only repeating work shares the global phase.
      if (a instanceof CSSAnimation && NAMES.has(a.animationName) && a.startTime !== 0 &&
          a.effect?.getTiming().iterations === Infinity) a.startTime = 0;
    }
  }, true);
}

/** Starts counting `el` from `since` (ms since the epoch); returns the stop. */
export function count(el: Element, since: number, form: ClockForm = 'clock') {
  install();
  clocks.set(el, { since, form });
  write(el);
  if (seen) seen.observe(el);
  else {
    shown.add(el);
    schedule();
  }
  return () => {
    clocks.delete(el);
    shown.delete(el);
    seen?.unobserve(el);
    schedule();
  };
}

/** Installs the one phase for signs, words and lights; the components call it, once per window. */
export const installWork = install;

/** For the page checks: whether the clocks' timer runs, how many clocks there are and how many are on screen, and how
 *  often the timer has written them. */
export const clockState = () => ({ running: !!timer, clocks: clocks.size, shown: shown.size, ticks });
Object.assign(globalThis, { __craft: { clockState } });
