import type { Thought } from '../../core/proto/protocol.ts';
/** The two letters of an agent the app has no mark for, from its id, which is what a person types to start it: the
 *  initials of its first two words, or the first two letters of its one. */
export const letters = (id: string) => {
  const w = id.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return w.length > 1 ? (w[0]![0]! + w[1]![0]!).toUpperCase() : (w[0] ?? '?').slice(0, 2).replace(/^./, (c) => c.toUpperCase());
};
/** The letters of each of `ids`, no two alike: two, or the `one` a ring too small for two shows. They are taken in
 *  the order given, the core's: where an agent's own are taken by one before it, it keeps its first letter and takes
 *  the next letter of its id that makes a pair still free (as one letter: its next letter that is free); with none
 *  free it shows its own, twice seen. */
export function lettersOf(ids: string[], one = false) {
  const taken = new Set<string>(), all = new Map<string, string>();
  for (const id of ids) {
    const two = letters(id), own = one ? two[0]! : two, rest = [...id.replace(/[^\p{L}\p{N}]/gu, '')].slice(1);
    const free = taken.has(own) ? rest.map((c) => (one ? c.toUpperCase() : own[0] + c.toLowerCase())).find((mark) => !taken.has(mark)) : own;
    all.set(id, free ?? own);
    taken.add(free ?? own);
  }
  return all;
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The brief, when it says the person's words differently (case, punctuation and spacing aside, as the core compares
 *  them): then both are shown, since both are sent. */
export const briefOf = (t: Pick<Thought, 'text' | 'brief'>) => (t.brief && plain(t.brief) !== plain(t.text) ? t.brief : null);

export const middle = (name: string, most = 24) => {
  const all = [...name];
  if (all.length <= most) return name;
  const head = Math.ceil((most - 1) / 2);
  return `${all.slice(0, head).join('')}…${all.slice(all.length - (most - 1 - head)).join('')}`;
};

export function ring(
  a: { id: string; signed_in: boolean | null }, thoughts: Iterable<Pick<Thought, 'agent' | 'status' | 'mode'>>, asking: (agent: string) => boolean,
): { n: number; s: '' | 'off' | 'working' | 'asks' } {
  const n = [...thoughts].filter((t) => t.agent === a.id && t.mode !== 'note' && t.status === 'working').length;
  return { n, s: a.signed_in === false ? 'off' : asking(a.id) ? 'asks' : n ? 'working' : '' };
}

/** What an agent's row in Settings says of it: whether it is here and signed in, in the words of what its own
 *  commands said and when (`ago`, how long ago that was). Nothing is shown as known now that was not said now: an
 *  answer a core before this one kept, or one that stands because the agent could not say this time, has its age.
 *  `looking`: the core is asking it right now. An agent whose commands cannot say is never asked. */
export function agentState(
  a: { supported: boolean; installed: boolean; checks: boolean; signed_in: boolean | null; stale: boolean; checked: number }, looking: boolean, ago: string,
): string {
  if (!a.supported) return 'does not run on this system yet';
  if (!a.installed) return 'not installed';
  if (!a.checks) return 'sign-in not checked';
  if (a.signed_in === null) return looking ? 'checking…' : a.checked ? 'sign-in could not be checked' : 'not checked yet';
  return `${a.signed_in ? 'signed in' : 'not signed in'}${a.stale ? ` when last checked, ${ago}` : ''}`;
}

/** The agents the Composer's list offers for a thought (rings.tsx), in the core's order: every one installed and on
 *  this system, also one signed out (its row says so and leads to where it is signed in); with `find`, those whose
 *  name or id has what is typed in it. No row of rings and no "+n": every agent is a row of one list. */
export function listed<A extends { id: string; installed: boolean; supported: boolean }>(agents: A[], name: (a: A) => string, find = ''): A[] {
  const words = find.trim().toLocaleLowerCase();
  const here = agents.filter((a) => a.installed && a.supported);
  if (!words) return here;
  // What is typed is the start of a name first ("co": Codex), then of a word in it (Claude Code), then anywhere in it
  // or in its id; in the core's order within each.
  const rank = (a: A) => {
    const n = name(a).toLocaleLowerCase();
    return n.startsWith(words) ? 0 : n.split(/[\s\-_.]+/).some((w) => w.startsWith(words)) ? 1 : n.includes(words) || a.id.includes(words) ? 2 : 3;
  };
  return here.map((a, i) => ({ a, i, r: rank(a) })).filter((x) => x.r < 3).sort((x, y) => x.r - y.r || x.i - y.i).map((x) => x.a);
}

const mss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** The time a recording shows: nothing for the first seconds, then how long it has run, and the limit once it is
 *  half a minute away. */
export function clock(seconds: number, limit: number): string {
  if (seconds < 5) return '';
  return seconds >= limit - 30 ? `${mss(Math.min(seconds, limit))} of ${mss(limit)}` : mss(seconds);
}

/** Heard words placed at the caret of a field, set off by a space from what is beside them. */
export function into(value: string, start: number, end: number, words: string): { text: string; caret: number } {
  const before = value.slice(0, start), after = value.slice(end);
  const head = before + (before && !/\s$/.test(before) ? ' ' : '') + words.trim();
  return { text: head + (after && !/^[\s.,;:!?)]/.test(after) ? ' ' : '') + after, caret: head.length };
}
