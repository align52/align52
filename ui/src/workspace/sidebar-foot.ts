// The sidebar's foot (sidebar.tsx), read from what the app already has: one ring per agent with a known weekly figure,
// in the words of Statistics' Limits panel (statistics-usage.ts), and how the foot keeps to its one row.
// Pure: no page state, so node's test runner reads it as it is.
import type { AgentLimits } from '../../../core/proto/protocol.ts';
import { limitRows, makerName, points, resetWords, type LimitRow } from './statistics-usage.ts';

/** One limit in a ring's card: its name as the service gives it, the share used ("59 %"), when it resets, and the
 *  figures its meter draws (meter.tsx, as Statistics' Limits panel): the share used, 0 to 100, and where the service
 *  tells them apart, the share used here and elsewhere. */
export type FootLimit = { label: string; percent: string; resets: string | null; used: number; here?: number; elsewhere?: number };
/** An agent's ring in the foot: its name, the share of its week used (0 to 100), the week as its card shows it first,
 *  every other limit the service knows a figure for, and all of them in one line each (weekly first) for the words a
 *  key and the "+N" key say. */
export type FootRing = { agent: string; name: string; used: number; week: FootLimit; others: FootLimit[]; lines: string[] };

const limit = (label: string, row: LimitRow, at: number, zone: number): FootLimit =>
  ({ label, percent: points(row.used), resets: row.resets === undefined ? null : resetWords(row.resets, at, zone), used: row.used,
    ...(row.here !== undefined ? { here: row.here } : {}), ...(row.elsewhere !== undefined ? { elsewhere: row.elsewhere } : {}) });
/** "Weekly 59 % · resets 21 Dec 00:40"; without the reset where the agent named none. */
export const limitLine = (l: FootLimit) => `${l.label} ${l.percent}${l.resets === null ? '' : ' · resets ' + l.resets}`;

/** One ring per agent whose weekly figure is known, in the service's order: never one per session, so one ring is one
 *  subscription. Its card gives the week, then each other limit with a known figure under its own name (the five hours,
 *  a model's own week). An agent whose figures are still being read, one with no weekly figure, and one without a
 *  weekly limit (an API key) have no ring: a ring stands only for a figure, and Statistics shows the rest. */
export function footRings(limits: AgentLimits[] | undefined, at: number, zone: number, name: (agent: string) => string = makerName): FootRing[] {
  return (limits ?? []).flatMap((l): FootRing[] => {
    const rows = limitRows(l).filter((r) => Number.isFinite(r.used));
    const week = rows.find((r) => r.key.startsWith('weekly:'));
    if (!week) return [];
    const first = limit('Weekly', week, at, zone), others = rows.filter((r) => r !== week).map((r) => limit(r.label, r, at, zone));
    return [{ agent: l.agent, name: name(l.agent), used: Math.min(100, week.used), week: first, others, lines: [first, ...others].map(limitLine) }];
  });
}

/** What a ring's key says to assistive technology, in one sentence: the card's facts and where it leads. */
export const ringWords = (r: FootRing) => `${r.name}: ${r.lines.join('; ')}. Opens Statistics.`;

/** The width of a ring's key in the foot (window.css .side-foot): 28 px with a 22 px ring, and 24 px, the smallest
 *  target (docs/ui-rules.md), with a 20 px ring when the rings stand closer. 20 px is the smallest ring that keeps an
 *  added agent's two letters (ui.tsx Ring: one letter under 20) and a maker's mark larger than the tree's rows show it.
 *  The "+N" key that stands for folded rings is as wide as a square key. */
export const RING_KEY = 28, CLOSE_KEY = 24, MORE_KEY = 28;

/** How the foot keeps to its one row: the rings `close` (closer and smaller), and the first `shown` rings drawn, the
 *  rest folded into one "+N" key. */
export type FootFit = { close: boolean; shown: number };

/** The foot's one row, given the width `room` left for the rings once Settings, the gap before it and the padding are
 *  taken. It gives way in this order: the rings stand closer and smaller; the last rings fold into "+N". Never a second
 *  row, never a ring cut off, the rings in their order. The session rows above say which session waits: the foot does
 *  not. */
export function footFit(rings: number, room: number): FootFit {
  if (rings * RING_KEY <= room) return { close: false, shown: rings };
  if (rings * CLOSE_KEY <= room) return { close: true, shown: rings };
  let shown = rings - 1;
  while (shown > 0 && shown * CLOSE_KEY + MORE_KEY > room) shown--;
  return { close: true, shown };
}

/** The hint of the "+N" key: each folded agent by name, with its weekly reading. */
export const foldLines = (rings: Pick<FootRing, 'name' | 'lines'>[]) => rings.map((r) => `${r.name} · ${r.lines[0] ?? ''}`);
