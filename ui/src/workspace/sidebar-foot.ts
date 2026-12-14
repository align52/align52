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

/** What the foot says while sessions wait on the person: "1 waits", "3 wait". */
export const waitWords = (n: number) => `${n} ${n === 1 ? 'waits' : 'wait'}`;
/** The hint of those words: the one session by its name, or how many there are. */
export const waitHint = (names: string[]) => (names.length === 1 ? `${names[0]} waits on you` : `${names.length} sessions wait on you`);
