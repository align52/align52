// What the product page is meant to be, written down once for its two checks (verify-pages.cjs, story-check.cjs): the
// curves of the first screen, where the camera and the phone's one window stand, and what every stop shows in every
// state. Nothing here is read from the page or calls its code: a check compares the page with this.
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x)), mix = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const u = clamp((x - a) / (b - a)); return u * u * (3 - 2 * u); };
const glide = (t) => t * t * t * (t * (6 * t - 15) + 10);
// Browsers lay boxes out in sixty-fourths of a pixel: no box stands farther than that from where it is meant to be.
const UNIT = 1 / 64;
const NAV = 64;                            // The bar on a desk; the phone's window begins below 60.

// ── The stops, in the order the camera takes, with the few words each carries.
const stops = [
  ['terminals', 'One window holds every agent.'],
  ['board', 'Agents draw before they build.'],
  ['answer', 'Your answer steers the next draft.'],
  ['publish', 'A finished page joins the repository.'],
  ['plan', 'One board holds the whole project.'],
  ['machines', 'One project runs on every machine.'],
  ['start', 'Any agent starts on any machine.'],
  ['sandbox', 'Your files stay outside the sandbox.'],
  ['usage', 'One view counts every token.'],
];
const isPhone = (width) => width < 1000;

// ── The first screen. The passage is one and a half screens and a little more; `u` is the camera's measure, 0 at the
// first stop. `f` is how much of the way is done.
const PIN = 1.55, LEG = 1.17, START = -1 - (PIN - .62) / LEG;
// Without WebGL there is no glass to go through: the passage is short, and the board comes in over the letter's still.
const STILL = .7;
const way = (u, start = START) => clamp((u - start) / -start);
/** What the glass is asked to show, and how the words leave, at `f`. */
const glass = (f) => ({
  bend: 1 - smooth(.34, .56, f), night: mix(.05, 1, smooth(.44, .56, f)), lift: 1 - smooth(.30, .58, f), glow: 1 - smooth(.10, .40, f), shine: 1 - smooth(.42, .56, f),
  warm: smooth(.30, .52, f) * (1 - smooth(.62, .97, f)), fizz: 1.2 * (1 - smooth(.07, .23, f)), glass: f < .60,
  words: 1 - smooth(.06, .24, f), grown: 1 + .62 * smooth(0, .26, f),
});
/** The letter's place from the measures of site/hero-e.css. */
function letter(W, H) {
  if (W <= 860 || W / H <= 23 / 20) {
    const type = clamp(.0595 * W, 17, 34), size = Math.min((H - NAV - (26 + 2.24 * type + 124)) * .96, W);
    return { size, x: W / 2, y: NAV + (H - NAV - (26 + 2.24 * type + 124)) / 2 };
  }
  const type = clamp(.0296 * W, 26, 42), words = clamp(.042 * W, 20, 64) + 13.9 * type;
  return { size: Math.min(.8 * H, (W - words - 40) * 1.03), x: (W + words) / 2, y: H / 2 + 22 };
}
/** How high the letter stands in front of the eye. */
function near(f, size) {
  const deep = 330 * size / 720 * (1 - smooth(.1, .5, f)), eye = mix(1500 * size / 720, 1500, smooth(.12, .56, f));
  return size * Math.exp(Math.log(26) * Math.pow(clamp((f - .02) / .56), 1.55)) * (1 - deep / eye);
}
/** The board's camera on the way down, from the first screen to `first`, the camera at the first stop. */
function camera(u, first, size, phone, start = START) {
  const f = way(u, start), e = glide(clamp((f - .16) / .84)), bow = Math.sin(Math.PI * e), rest = phone ? { x: 1300, y: 2400, s: .66 } : { x: 3420, y: 1330, s: .72 };
  return { x: mix(rest.x, first.x, e), y: mix(rest.y, first.y, e), s: Math.exp(mix(Math.log(rest.s * size / 720), Math.log(first.s), e) - .10 * bow),
    rx: mix(14, 0, e) + 24 * bow * (1 - e * .4), ry: mix(-12, 0, smooth(.1, 1, e)) * (1 - .2 * bow), rz: mix(-5, 0, smooth(.1, .56, f)) };
}

// ── The desk: every stop's place on the board, and the part of it the camera frames, in the app's own pixels.
const PLACES = {
  terminals: { x: 0, y: 90, w: 1278, h: 740 }, board: { x: 1390, y: 200, w: 1070, h: 520 }, answer: { x: 2570, y: 110, w: 1000, h: 700 },
  publish: { x: 2570, y: 110, w: 1330, h: 700 }, plan: { x: 4040, y: 26, w: 1488, h: 936, look: [0, 0, 1488, 870] },
  machines: { x: 4240, y: 1250, w: 1084, h: 348, room: .1, look: [24, 0, 1036, 348] },
  start: { x: 2860, y: 1110, w: 1132, h: 640 }, sandbox: { x: 1520, y: 1160, w: 1140, h: 540 }, usage: { x: 130, y: 1060, w: 1180, h: 740 },
};
const GAP = 22;
/** Where a stop's surface stands on the screen once the camera rests on it, how large, and its camera. The heading above it
    is laid out on the board, where it is a whole number of pixels high: `high`, where a browser has rounded it already. */
function desk(W, H, name, high) {
  const { x, y, w, h, room, look: [lx, ly, lw, lh] = [0, 0, w, h] } = PLACES[name];
  const side = Math.min(W * mix(.055, .14, smooth(1000, 1400, W)), room ? W * room : Infinity), pad = Math.max(22, H * .032), words = 1.12 * clamp(Math.min(W * .029, H * .05), 26, 50);
  let s = 1, tall = words; for (let i = 0; i < 9; i++) { tall = (high ?? Math.round(words / s)) * s; s = Math.min((W - 2 * side) / lw, (H - NAV - 2 * pad - GAP - tall) / lh, 1.12); }
  const top = NAV + (H - NAV - (tall + GAP + lh * s)) / 2 + tall + GAP, origin = NAV + (H - NAV) / 2;
  return { s, words: words / s, left: W / 2 - lw * s / 2, top, right: W / 2 + lw * s / 2, bottom: top + lh * s, look: [lx, ly, lw, lh], camera: { x: x + lx + lw / 2, y: y + ly + lh / 2 - (top + lh * s / 2 - origin) / s, s } };
}
// The scroll of a desk, in screens after the passage: a stretch to travel, a stretch to stay. 9 is the whole board, 10 the end; a phone has no
// whole board, there the end is 9 (LAST).
const WHOLE = 9, END = 10, LAST = 9, route = [[.55, 0], [1.35, 0]];
for (let i = 1; i < 9; i++) { const from = route.at(-1)[0] + (i === 3 ? .6 : 1.05); route.push([from, i], [from + .8, i]); }
{ const from = route.at(-1)[0]; route.push([from + 1.5, WHOLE], [from + 2.1, WHOLE], [from + 3.7, END], [from + 3.9, END]); }
/** Where to scroll, in screens, for a stop to stand (a whole number: a fifth of a screen into its stay) or for a place on the way. */
function scroll(u, phone) {
  if (phone) return PIN + .8 + .95 * u;
  if (Number.isInteger(u)) return PIN + route.find((r) => r[1] === u)[0] + .2;
  const i = route.findIndex((r) => u <= r[1]), [a, from] = route[i - 1], [b, to] = route[i];
  return PIN + mix(a, b, (u - from) / (to - from));
}

// ── The phone: one window, 448 by 640, as wide as the screen allows and its terminals never smaller than ten pixels.
const WIDE = 448, HIGH = 640, LEAST = 10.1 / 13;
/** `lines`: how many lines the longest of the headings takes at this width. */
function phone(W, H, lines) {
  const size = clamp(.072 * W, 24, 40), pad = clamp(.03 * H, 10, 34), side = clamp((W - WIDE * LEAST) / 2, 4, 16), tall = Math.round(lines * 1.1 * size), room = H - 60 - 2 * pad - tall - 16;
  const s = Math.max(LEAST, Math.min((W - 2 * side) / WIDE, Math.max(room / HIGH, .8), 1.25)), left = Math.max(4, (W - WIDE * s) / 2), top = 60 + pad + Math.max(0, room - Math.min(HIGH * s, H)) / 2 + tall + 16;
  return { s, left, top, right: left + WIDE * s, bottom: top + HIGH * s, camera: { x: 270 - (left - W / 2) / s, y: -(top - NAV - (H - NAV) / 2) / s, s } };
}

// ── What a window shows. A pane is its tabs in order, the one in front, and its terminal; a terminal is its recording and
// the size the recording has there.
const P = 'Project', E = 'Empty window', Z = 'zsh', F = 'Free shortcuts', L = 'Lap rule', N = 'New';
const pane = (tabs, on, cast = null, size = null) => ({ tabs, on, cast, size });
const askedDesk = 'Which keyboard shortcuts are still free in the terminal pane? Read only, change nothing.';
const askedPhone = 'Where does timer.js decide that a lap is slower, and what happens when laps.txt is empty?';
const laps = 'Which laps in laps.txt does timer.js flag as slower, and by how much?';
const remark = 'only while a folder is over the window';
const answerSent = 'Revise app/empty-window and show me the next draft.\nKeep Held and Drop.\nDrop: only while a folder is over the window\nDiscard Resume.';
const agents = ['Claude Code', 'Codex', 'OpenCode', 'Antigravity', 'Pi'];
const answers = (page = pane([P, E], E), sent = pane([P, E, E], E)) => ({ open: [page], 'over-held': [page], held: [page], 'over-drop': [page], drop: [page], remark: [page], 'remark-typed': [page], 'over-resume': [page], answered: [page], compose: [page], sent: [sent], next: [sent] });
const sandboxes = (made = pane([P, N], N)) => ({ new: [made], asked: [made], image: [made], chosen: [made], making: [made], starting: [made], inside: [pane([P, 'Slower laps'], 'Slower laps', 'laps', '52x26')] });
/** Every state of every scene in its order, and the panes in it. Two scenes of the desk have no states of the app: null. */
const windows = {
  desk: {
    terminals: {
      tabs: [pane([P, E, Z, F], E, 'plan', '120x28')], 'over-below': [pane([P, E, Z, F], E, 'plan', '120x28')],
      below: [pane([P, E, F], E, 'plan', '120x18'), pane([Z], Z, 'shell', '120x9')], 'over-beside': [pane([P, E, F], E, 'plan', '120x18'), pane([Z], Z, 'shell', '120x9')],
      beside: [pane([P, E], E, 'plan', '60x18'), pane([F], F, 'explore', '60x18'), pane([Z], Z, 'shell', '120x9')],
    },
    board: { working: [pane([P, E], E, 'board', '84x26')], board: [pane([P, E], P)], hidden: [pane([E], E, 'board', '84x26')], arrived: [pane([E], E, 'board', '84x26')] },
    answer: answers(), publish: { built: [pane([P, E, E], E)], published: [pane([P, E, E], E)] }, plan: null, machines: { map: [pane([P], P)], cut: [pane([P], P)], back: [pane([P], P)] },
    start: {
      here: [pane([P, E, Z], E, 'board', '84x26')], devbox: [pane([P, E, Z], Z, 'tests', '84x9')], new: [pane([P, E, Z, N], N)], agents: [pane([P, E, Z, N], N)],
      codex: [pane([P, E, Z, N], N)], asked: [pane([P, E, Z, N], N)], started: [pane([P, E, Z, F], F, 'devbox', '84x26')],
    },
    sandbox: sandboxes(), usage: null,
  },
  phone: {
    terminals: {
      tabs: [pane([P, E, L, Z], E, 'report', '52x26')], 'over-below': [pane([P, E, L, Z], E, 'report', '52x26')], below: [pane([P, E, L], E, 'report', '52x26'), pane([Z], Z, 'shell52', '52x7')],
      sized: [pane([P, E, L], E, 'report', '52x26'), pane([Z], Z, 'shell52', '52x7')], codex: [pane([P, E, L], L, 'rule', '52x26'), pane([Z], Z, 'shell52', '52x7')],
    },
    board: { working: [pane([P, E], E, 'report', '52x26')], board: [pane([P, E], P)], hidden: [pane([E], E, 'report', '52x26')], arrived: [pane([E], E, 'report', '52x26')], shown: [pane([P, E], P)] },
    answer: answers(), publish: { built: [pane([P, E, E], E)], published: [pane([P, E, E], E)], stamped: [pane([P, E, E], P)] },
    plan: { canvas: [pane([P], P)], finder: [pane([P], P)], typed: [pane([P], P)], found: [pane([P], P)], list: [pane([P], P)] }, machines: { map: [pane([P], P)], cut: [pane([P], P)], back: [pane([P], P)] },
    start: {
      here: [pane([P, E, Z], E, 'report', '52x26')], devbox: [pane([P, E, Z], Z, 'tests52', '52x26')], new: [pane([P, E, Z, N], N)], agents: [pane([P, E, Z, N], N)],
      codex: [pane([P, E, Z, N], N)], asked: [pane([P, E, Z, N], N)], started: [pane([P, E, Z, L], L, 'rule', '52x26')],
    },
    sandbox: sandboxes(), usage: null,
  },
};
/** The head of a window on a desk: the project, the machine and the folder. A phone's head has room for the project alone. */
const heads = { terminals: 'tapped This computer ~/tapped', board: 'tapped This computer ~/tapped', answer: 'tapped This computer ~/tapped', publish: 'tapped This computer ~/tapped', start: 'tapped devbox ~/tapped', sandbox: 'tapped devbox Sandbox' };
/** Every recording with the size it was made at. */
const recordings = { plan: '120x28', 'plan-below': '120x18', 'plan-beside': '60x18', explore: '60x18', shell: '120x9', board: '84x26', devbox: '84x26', laps: '52x26', rule: '52x26', tests: '84x9', tests52: '52x26', shell52: '52x7', report: '52x26' };
const model = { desk: ['GPT-6.2-Sol', 'Medium'], phone: ['GPT-6.3-Astra', 'XHigh'] };
/** The board's pages in the order of its list: address, title, state, who drew it. */
const pages = [
  ['app/empty-window', 'Empty window', 'Published', 'Claude Code'], ['app/session-model', 'Model and effort', 'Built', 'Codex'], ['app/tab-window', 'Tab in its own window', 'Built', 'Antigravity'],
  ['app/terminal-find', 'Find in a terminal', 'Built', 'Claude Code'], ['app/keys-and-shading', 'Keys and shading', 'Built', 'OpenCode'], ['app/settings-rework', 'Settings in six sections', 'Built', 'Codex'],
  ['core/session-states', 'Session states', 'Draft', 'Pi'], ['core/usage-tables', 'Usage tables', 'Built', 'Antigravity'], ['release/update-resume', 'Terminals across an update', 'Built', 'Pi'],
  ['release/sandbox-limits', 'Sandbox limits', 'Built', 'Codex'], ['remote/targets', 'Remote targets', 'Draft', 'Codex'], ['remote/wsl', 'WSL 2 integration', 'Built', 'Claude Code'],
];
const areas = ['app 6 pages', 'core 2 pages 1 draft', 'release 2 pages', 'remote 2 pages 1 draft'];
const machines = { desk: ['This computer', 'devbox', 'Ubuntu', 'api-dev'], phone: ['This computer', 'devbox'] };

module.exports = { clamp, mix, smooth, glide, stops, isPhone, NAV, GAP, UNIT, PIN, LEG, START, STILL, WHOLE, END, LAST, way, glass, letter, near, camera, desk, scroll, phone, LEAST, WIDE, HIGH,
  windows, heads, recordings, model, pages, areas, machines, agents, askedDesk, askedPhone, laps, remark, answerSent };
