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

/** Heard words placed at the caret of a field, set off by a space from what is beside them. */
export function into(value: string, start: number, end: number, words: string): { text: string; caret: number } {
  const before = value.slice(0, start), after = value.slice(end);
  const head = before + (before && !/\s$/.test(before) ? ' ' : '') + words.trim();
  return { text: head + (after && !/^[\s.,;:!?)]/.test(after) ? ' ' : '') + after, caret: head.length };
}
