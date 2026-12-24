import { useContext } from 'preact/hooks';
import { InKey, Key as ActionKey } from './kit/key.tsx';
import { Dots, Turning, TurningSign, turnOf } from './craft/sign.tsx';
// The small parts both pages draw (parts.css): the icon set, the state mark with its words, Align52's mark, key caps,
// an answer, a diffstat, and the words for times.
import type { Workdir } from '../../core/proto/protocol.ts';
import type { ComponentChildren } from 'preact';
import { BrandMark } from './brand.tsx';
import { hasMark, MARK_FILES, markHref, MARKS } from './marks.ts';
export { BrandMark };
import { spell } from './keys.ts';
import { ownName, records } from './page.ts';
import { letters, lettersOf } from './way.ts';

/** One owned set of icons on a 16 px grid, drawn as strokes. */
const icons = {
  play: () => <path d="M4.5 2.75 12.5 8l-8 5.25z"/>,
  copy: () => <><rect x="5.75" y="5.75" width="7.5" height="7.5" rx="1.75"/><path d="M10 3H3v7"/></>,
  bin: () => <path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 5.5l.75 7.5h5.5l.75-7.5"/>,
  board: () => <><rect x="2" y="2" width="5" height="5" rx="1"/><rect x="9" y="2" width="5" height="5" rx="1"/><rect x="2" y="9" width="5" height="5" rx="1"/><rect x="9" y="9" width="5" height="5" rx="1"/></>,
  list: () => <path d="M2 3h2m2 0h8M2 8h2m2 0h8M2 13h2m2 0h8"/>,
  chart: () => <path d="M2 13h12M4 10V7m4 3V3m4 7V5"/>,
  reload: () => <path d="M13 3v4H9m3.3-.9A4.9 4.9 0 1 0 13 10"/>,
  external: () => <path d="M9 2.5h4.5V7m0-4.5L7 9m-1-5H3v9h9v-3"/>,
  window: () => <><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" /><path d="M1.75 6.25h12.5" /></>,
  /** Settings: two sliders, things one can adjust. */
  sliders: () => <><path d="M2 5h5.25M11.25 5H14M2 11h2.75M8.75 11H14"/><circle cx="9.25" cy="5" r="2"/><circle cx="6.75" cy="11" r="2"/></>,
  sidebar: () => <><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" /><path d="M5.75 2.75v10.5" /></>,
  splitr: () => <><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" /><path d="M8 2.75v10.5" /></>,
  splitd: () => <><rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2.25" /><path d="M1.75 8h12.5" /></>,
  plus: () => <path d="M8 3.25v9.5M3.25 8h9.5" />,
  x: () => <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
  chev: () => <path d="M6 3.75L10.25 8 6 12.25" />,
  home: () => <path d="M2.5 7.25L8 2.75l5.5 4.5M3.75 6.5v6.75h8.5V6.5" />,
  arrow: () => <path d="M2.75 8h10M9 4l4 4-4 4" />,
  term: () => <path d="M3 4.75L6.25 8 3 11.25M8.25 11.5h4.75" />,
  bg: () => <><rect x="5.75" y="2.25" width="8" height="8" rx="1.75" opacity=".45" /><rect x="2.25" y="5.75" width="8" height="8" rx="1.75" /></>,
  search: () => <><circle cx="7" cy="7" r="4.25" /><path d="M10.25 10.25l3 3" /></>,
  folder: () => <path d="M2.25 4.25h4l1.5 1.75h6v6.75H2.25z" />,
  /** The Scratchpad: a pad of paper with its two rings. */
  pad: () => <><rect x="3.25" y="3" width="9.5" height="10.5" rx="1.75" /><path d="M6 1.75v2.5M10 1.75v2.5M5.75 7.25h4.5M5.75 10h3" /></>,
  ret: () => <path d="M12.75 3.5v4.75H3.5M6.75 5L3.5 8.25l3.25 3.25" />,
  down: () => <path d="M8 2.75v10M4 9l4 4 4-4" />,
  up: () => <path d="M8 13.25v-10M4 7l4-4 4 4" />,
  check: () => <path d="M3.25 8.25l3 3 6.5-6.5" />,
  dash: () => <path d="M3.5 8h9" />,
  draw: () => <path d="M2.5 12c2.4-6.3 4.4-7.3 5.5-4s2.2 3.1 3.4-.2 2.1-4.1 3.1-3.8" />,
  clip: () => <path d="M11 5.5 5.6 11a2 2 0 0 1-2.8-2.8l6.1-6.1a3.1 3.1 0 0 1 4.4 4.4L6.6 13.2a4.1 4.1 0 0 1-5.8-5.8L6 2.2" transform="translate(1 1) scale(.91)" />,
  you: () => <><circle cx="8" cy="5" r="2.6" /><path d="M3 14a5 5 0 0 1 10 0" /></>,
  view: () => <><path d="M1.75 8S4 3.75 8 3.75 14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8z" /><circle cx="8" cy="8" r="1.75" /></>,
  menu: () => <path d="M2.75 4.75h10.5M2.75 8h10.5M2.75 11.25h10.5" />,
  mic: () => <><rect x="6" y="2.25" width="4" height="7.5" rx="2" /><path d="M3.75 7.75a4.25 4.25 0 0 0 8.5 0M8 12v1.75" /></>,
  computer: () => <path d="M2 3h12v8.5H2zM8 11.5v2M5 13.5h6" />,
  host: () => <path d="M2.25 2.5h11.5V8H2.25zM2.25 9.5h11.5v4H2.25zM4 5.25h1M4 11.5h1" />,
} as const;
export type IconName = keyof typeof icons;

const keyGlyphs = {
  chev: ['0 0 5 8', 'M.75 .75 4.25 4 .75 7.25'],
  'chev-down': ['0 0 8 5', 'M.75 .75 4 4.25 7.25 .75'],
  plus: ['0 0 8 8', 'M4 .75v6.5M.75 4h6.5'],
  play: ['0 0 7 8', 'M.85 .9v6.2L6.2 4z'],
} as const;

export function I({ n }: { n: IconName | "chev-down" }) {
  return icon(n, useContext(InKey));
}

export function keyIcon(n:IconName | 'chev-down') { return icon(n,true); }

function icon(n:IconName | 'chev-down', inside:boolean) {
  if ((inside || n === "chev-down") && n in keyGlyphs) {
    const [box, path] = keyGlyphs[n as keyof typeof keyGlyphs];
    return <svg class="i" data-icon={n} viewBox={box} aria-hidden="true"><path d={path}/></svg>;
  }
  return <svg class="i" data-icon={inside ? n : undefined} viewBox="0 0 16 16" aria-hidden="true">{icons[n as IconName]()}</svg>;
}

/** What a mark can say: a thought's or a terminal's state. */
export type State = 'working' | 'asks' | 'ready' | 'failed' | 'ended' | 'shell';
const WORDS: Record<State, string> = {
  working: 'Working', asks: 'Asks', ready: 'Result ready', failed: 'Failed', ended: 'Ended', shell: 'Shell',
};
export const said = (s: State, bg = false) => `${WORDS[s]}${bg ? ', in background' : ''}`;

/** A terminal without an agent uses its own state sign. Its tooltip names the state. */
const TONES: Partial<Record<State, RingTone>> = { asks: 'asks', ready: 'lit', failed: 'fail' };
export function Mark({ s, bg = false, label }: { s: State; bg?: boolean; label?: string }) {
  const words = label ?? said(s, bg);
  const named = words ? { role: 'img' as const, 'aria-label': words, title: words } : { 'aria-hidden': true };
  if (s === 'shell') return <i class="st" data-s="shell" {...named}><I n="term" /></i>;
  if (s === 'asks') return <i class="st" data-s={s} {...named}><I n="term" /></i>;
  // A terminal at work that no agent's mark stands for: the nine dots of a run that is nobody's.
  if (s === 'working') return <i class="st" data-s={s} {...named}><Dots /></i>;
  return (
    <i class={`st${bg ? ' bgd' : ''}`} data-s={s} {...named}>
      <svg class="ring-o" viewBox="0 0 24 24" aria-hidden="true" data-tone={TONES[s]}>
        {s === 'ready' && lit()}
        <circle cx="12" cy="12" r="11" pathLength="100" />
        <circle class="pip" cx="12" cy="12" r="4" />
      </svg>
    </i>
  );
}

/** A session's seat: its agent's plain mark carrying the state it is in, in the sidebar and in tabs, so that a session looks like itself everywhere. The mark moves gently while it works, is the
 *  attention colour while it asks, white while its result is new, the failure colour when it failed, and quiet once seen
 *  (parts.css .st.of). A terminal with no agent, and a thought no agent has run, keep the mark. */
export function Seat({ agent, s, bg = false, label, size = 16, started }: { agent?: string | null; s: State; bg?: boolean; label?: string; size?: number; started?: string | null }) {
  if (!agent && started) {
    const words = label ?? said(s, bg);
    const named = words ? { role: 'img' as const, 'aria-label': words, title: words } : { 'aria-hidden': true };
    return <i class={`st of${bg ? ' bgd' : ''}`} data-s={s} style={{ '--seat': size }} {...named}><Glyph agent={started} size={size} /></i>;
  }
  if (!agent || s === 'shell') return <Mark s={s} bg={bg} label={label} />;
  const words = label ?? said(s, bg);
  const named = words ? { role: 'img' as const, 'aria-label': words, title: words } : { 'aria-hidden': true };
  return <i class={`st of${bg ? ' bgd' : ''}`} data-s={s} style={{ '--seat': size }} {...named}><Glyph agent={agent} size={size} working={s === 'working'} /></i>;
}

/** The voice meter pairs the flat A mark with a responsive halo behind it (way.css). */
export type MarkSize = 14 | 24 | 28;
export function Level({ l, size = 24 }: { l: number; size?: MarkSize }) {
  return (
    <span class="brand-m lvl" style={{ '--m': `${size}px`, '--l': String(Math.max(0, Math.min(1, l))) }} aria-hidden="true">
      <i class="halo" /><BrandMark size={size} />
    </span>
  );
}

/** A key, wherever one is shown: on a metal cap (`cap`: the key that answers) or as a hint after a label, written as
 *  the Mac has it and shown as this system writes its own key for it (keys.ts `spell`). One role for both
 *  (tokens.css --f-key), so none is smaller than another; Return is the icon set's own arrow, as large as the
 *  letters beside it. */
export function Key({ k, cap = false }: { k: string; cap?: boolean }) {
  return <kbd class={cap ? 'keycap' : undefined}>{spell(k)}</kbd>;
}

/** An agent's own mark, on a 24 px grid; older entries without a named product use a neutral dot (way.ts: `letters`, and
 *  `lettersOf`, which keeps them apart where two agents would show the same). */
export { letters };
/** What a ring says about its agent: nothing (it can run), it is not signed in, its sessions work, one of them asks. */
export type RingState = '' | 'off' | 'working' | 'asks';
/** An agent's ring: its mark in a fine circle on a 24 px grid. The circle is whole when the agent can run and open
 *  when it is not signed in; a second arc turns on it while its sessions work. With `used`, a share of a limit from 0
 *  to 100, a brighter arc lies on the circle from its top, that share of a turn long (the sidebar's foot).
 *  What stands around a ring gives it these and reaches for nothing inside it: `size`, its width in px (22 where none
 *  is given; a place may also set `--ring-px`), at which its circle is drawn at the icons' weight; `tone`, what its
 *  circle says of a session (it asks, its result is new, it failed); and whether its mark is `one` letter, which a
 *  ring under 20 px shows, since two are cramped there. */
export type RingTone = 'asks' | 'lit' | 'fail';
/** The lit ring's colours, as the metal's light has them. */
const lit = () => (
  <linearGradient id="ring-lit" x1="0" y1="1" x2="1" y2="0">
    <stop offset="0" stop-color="#b98a5e" /><stop offset=".3" stop-color="#edcda6" /><stop offset=".5" stop-color="#f7f8fa" /><stop offset=".72" stop-color="#a9c0df" /><stop offset="1" stop-color="#7b92c4" />
  </linearGradient>
);
/** An agent's mark as the ring and the plain mark both draw it: its glyph, or the two letters its name gives (one in a
 *  box too small for two), in the colour of whatever it stands in. One the person added is lettered by the name they
 *  gave it: its id is Align52's and says nothing. */
/** The product an agent's name stands for: its id, or the name itself; none for an unknown writer. Files written by
 *  an outside agent can carry the product's display name. */
function productOf(agent: string) {
  const name = agent.trim().toLowerCase();
  if (!name || name === 'external' || name === 'unknown') return '';
  const id = [...records.agents.values()].find(row => row.name.toLowerCase() === name)?.id ?? name;
  if (id === 'claude code') return 'claude';
  if (id === 'antigravity') return 'agy';
  return id;
}
/** One paint for a product everywhere its mark appears, including registered display names. */
export function agentColor(agent: string) {
  const product = productOf(agent);
  return /^[a-z0-9-]+$/.test(product) ? 'var(--agent-' + product + ', var(--fg))' : 'var(--fg)';
}
function glyph(agent: string, one: boolean) {
  const product = productOf(agent);
  if (!product) return <circle cx="12" cy="12" r="3" fill="currentColor"/>;
  const file = MARK_FILES[product];
  if (file) return <image href={markHref(file.href)} data-mark={file.href} x={file.x} y={file.y} width={file.size} height={file.size} />;
  const paint = { fill: agentColor(product) };
  const word = (id: string) => ownName(id) ?? id;
  const lettered = [...records.agents.keys()].filter((id) => !hasMark(productOf(id))).map(word);
  return MARKS[product] ? <path style={paint} d={MARKS[product]} transform="translate(5.5 5.5) scale(.542)" /> : <text style={paint} class={one ? 'one' : undefined} x="12" y={one ? 17 : 15.6} text-anchor="middle">{lettersOf(lettered, one).get(word(agent)) ?? letters(word(agent)).slice(0, one ? 1 : 2)}</text>;
}
export function Ring({ agent, s, turns = s === 'working', size, tone, one = (size ?? 22) < 20, used }: {
  agent: string; s: RingState; turns?: boolean; size?: number; tone?: RingTone; one?: boolean; used?: number | null;
}) {
  return (
    <svg class="ring-o" viewBox="0 0 24 24" aria-hidden="true" data-tone={tone} data-sign={turns && s !== 'asks' ? 'working' : undefined} style={size ? { '--ring-px': size } : undefined}>
      {lit()}
      <circle cx="12" cy="12" r="11" pathLength="100" />
      {used != null && used > 0 && <circle class="used" cx="12" cy="12" r="11" pathLength="100" style={{ '--arc': Math.min(1, used / 100) }} />}
      {turns && s !== 'asks' ? <Turning bounds={turnOf(productOf(agent))} draw={() => <g>{glyph(agent, one)}</g>} /> : <g>{glyph(agent, one)}</g>}
    </svg>
  );
}
/** What the plain mark says of its agent, in tone: it failed or was stopped (`fail`), it asks (`asks`), it is signed out
 *  or not here (`quiet`); `working` is the work sign (craft/sign.tsx): its parts lit in turn, on the window's one clock. */
export type GlyphTone = 'asks' | 'fail' | 'quiet';
/** An agent's plain mark: its glyph with no circle, `size` px wide. The ring (Ring) is for where its arc shows the
 *  agent's remaining usage; everywhere else an agent is this. */
export function Glyph({ agent, size = 18, tone, working = false }: { agent: string; size?: number; tone?: GlyphTone; working?: boolean }) {
  if (working && !tone)
    return <TurningSign class="amark craft-sign" size={size} bounds={turnOf(productOf(agent))} draw={() => glyph(agent, size < 16)} />;
  return plainGlyph(agent,size,tone);
}

export function plainGlyph(agent:string, size:number, tone?:GlyphTone) {
  return <svg class="amark" viewBox="4 4 16 16" aria-hidden="true" data-tone={tone} style={{ '--g': size }}>{glyph(agent, size < 16)}</svg>;
}

/** An answer: its key cap and its label; `lead` is the mark of what it is, `more` a few quiet words about it. */
export function Answer({ k, label, primary = false, danger = false, onClick, cls = 'ans', lead, more, title, disabled }: {
  k: string; label: string; primary?: boolean; danger?: boolean; onClick: () => void; cls?: string; lead?: ComponentChildren; more?: string; title?: string; disabled?: boolean;
}) {
  return (
    <ActionKey rank={primary ? "ordinary" : "quiet"} type="button" disabled={disabled} class={`${cls}${primary ? ' primary' : ''}${danger ? ' danger' : ''}`} title={title} onClick={onClick}>
      <Key k={k} cap />{lead}<span>{label}</span>{more && <i>{more}</i>}
    </ActionKey>
  );
}

/** "3 files +14 −3". */
export function Diffstat({ w }: { w: Pick<Workdir, 'files' | 'insertions' | 'deletions'> }) {
  return (
    <span class="diff">
      {w.files} {w.files === 1 ? 'file' : 'files'} <i class="p">+{w.insertions}</i> <i class="m">−{w.deletions}</i>
    </span>
  );
}

/** “Words”. Events follow the person's clock. Running work shows its elapsed time. */
const eventClock = new Intl.DateTimeFormat(undefined, {hour:'numeric', minute:'2-digit'});
export const when = (ms: number) => eventClock.format(ms);
export function elapsed(since: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - since) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min` : `${Math.floor(s / 3600)} h`;
}
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** When a record with a UUID v7 id was made: its first 48 bits are milliseconds. */
export const madeAt = (id: string) => Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16) || Date.now();
/** How long ago: just now, 2 min ago, 3 h ago, then the time. */
export function ago(ms: number, now = Date.now()) {
  const m = Math.round((now - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 360 ? `${Math.round(m / 60)} h ago` : when(ms);
}