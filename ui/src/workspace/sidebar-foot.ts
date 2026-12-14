// The sidebar's foot (sidebar.tsx), read from what the app already has: one ring per agent with a weekly reading, in the
// words of Statistics' Limits panel (statistics-usage.ts), and the words for the sessions that wait on the person.
// Pure: no page state, so node's test runner reads it as it is.
import type { AgentLimits } from '../../../core/proto/protocol.ts';
import { limitRows, makerName, points, resetWords, type LimitRow } from './statistics-usage.ts';

/** An agent's ring in the foot: its name, the share of its week used (0 to 100; null while its first figure is being
 *  read), and the lines of its hint under its name. */
export type FootRing = { agent: string; name: string; used: number | null; lines: string[] };

/** "Weekly 59 % · resets 21 Dec 00:40"; without the reset where the agent named none. */
const line = (label: string, row: LimitRow, at: number, zone: number) =>
  `${label} ${points(row.used)}${row.resets === undefined ? '' : ' · resets ' + resetWords(row.resets, at, zone)}`;

/** One ring per agent that has a weekly reading, in the service's order: never one per session, so one ring is one
 *  subscription. Its hint gives the week and, where it has such a reading, the five hours. An agent whose figures are
 *  being read for the first time has an empty ring that says so; one without a weekly limit (an API key) has none. */
export function footRings(limits: AgentLimits[] | undefined, at: number, zone: number, name: (agent: string) => string = makerName): FootRing[] {
  return (limits ?? []).flatMap((l): FootRing[] => {
    const rows = limitRows(l);
    const week = rows.find((r) => r.key.startsWith('weekly:')), five = rows.find((r) => r.key.startsWith('five_hour:'));
    if (!week) return l.reading && !l.windows.length && l.limited !== false ? [{ agent: l.agent, name: name(l.agent), used: null, lines: ['Reading the figures'] }] : [];
    return [{ agent: l.agent, name: name(l.agent), used: Math.min(100, week.used),
      lines: [line('Weekly', week, at, zone), ...(five ? [line('Five hours', five, at, zone)] : [])] }];
  });
}

/** The width of a ring's key in the foot (window.css .side-foot): 28 px with a 22 px ring, and 24 px, the smallest
 *  target (docs/ui-rules.md), with a 20 px ring when the rings stand closer. 20 px is the smallest ring that keeps an
 *  added agent's two letters (ui.tsx Ring: one letter under 20) and a maker's mark larger than the tree's rows show it.
 *  The "+N" key that stands for folded rings is as wide as a square key. */
export const RING_KEY = 28, CLOSE_KEY = 24, MORE_KEY = 28;

/** How the foot keeps to its one row: the rings `close` (closer and smaller), the waits key `short` (its count alone),
 *  and the first `shown` rings drawn, the rest folded into one "+N" key. */
export type FootFit = { close: boolean; short: boolean; shown: number };

/** The foot's one row, given the width `room` left for the rings and the waits key once Settings, the gaps and the
 *  padding are taken, and the waits key's width with its words and with its count alone (each with the gap before it;
 *  null while nothing waits). It gives way in this order: the rings stand closer and smaller; the waits key shows its
 *  count alone; the last rings fold into "+N". Never a second row, never a ring cut off, the rings in their order. */
export function footFit(rings: number, room: number, waits: readonly [words: number, count: number] | null): FootFit {
  const words = waits?.[0] ?? 0, count = waits?.[1] ?? 0;
  if (rings * RING_KEY + words <= room) return { close: false, short: false, shown: rings };
  if (rings * CLOSE_KEY + words <= room) return { close: true, short: false, shown: rings };
  const left = room - count;
  if (rings * CLOSE_KEY <= left) return { close: true, short: waits !== null, shown: rings };
  let shown = rings - 1;
  while (shown > 0 && shown * CLOSE_KEY + MORE_KEY > left) shown--;
  return { close: true, short: waits !== null, shown };
}

/** The hint of the "+N" key: each folded agent by name, with its weekly reading. */
export const foldLines = (rings: FootRing[]) => rings.map((r) => `${r.name} · ${r.lines[0] ?? ''}`);

/** What the foot says while sessions wait on the person: "1 waits", "3 wait". */
export const waitWords = (n: number) => `${n} ${n === 1 ? 'waits' : 'wait'}`;
/** The hint of those words: the one session by its name, or how many there are. */
export const waitHint = (names: string[]) => (names.length === 1 ? `${names[0]} waits on you` : `${names.length} sessions wait on you`);
