// The sidebar's foot (sidebar.tsx), read from what the app already has: one ring per agent with a known weekly figure,
// in the words of Statistics' Limits panel (statistics-usage.ts), and how the foot keeps to its one row.
// Pure: no page state, so node's test runner reads it as it is.
import { byAgent, type Account, type Placed } from './accounts.ts';
import { limitRows, makerName, points, resetWords, type LimitRow } from './statistics-usage.ts';

/** One limit in a ring's card: its name as the service gives it, the share used ("59 %"), when it resets, and the
 *  figures its meter draws (meter.tsx, as Statistics' Limits panel): the share used, 0 to 100, and where the service
 *  tells them apart, the share used here and elsewhere. */
export type FootLimit = { label: string; percent: string; resets: string | null; used: number; here?: number; elsewhere?: number };
/** One account of an agent in its card, where the service told more than one apart: its name, whether this machine's
 *  agent is signed in to it now, the other machines whose agent is (`on`, by name, only where this one is not), and its
 *  limits with a known figure, the week first where it is known. */
export type FootAccount = { key: string; name: string; current: boolean; on: string[]; week: FootLimit | null; others: FootLimit[] };
/** An agent's ring in the foot: its name, the share of its week used (0 to 100), the week as its card shows it first,
 *  every other limit the service knows a figure for, and all of them in one line each (weekly first) for the words a
 *  key and the "+N" key say. With more than one account these are the figures of the account the ring shows, and
 *  `accounts` holds every account, that one first; with one account there is no `accounts`. */
export type FootRing = { agent: string; name: string; used: number; week: FootLimit; others: FootLimit[]; lines: string[]; accounts?: FootAccount[] };

const limit = (label: string, row: LimitRow, at: number, zone: number): FootLimit =>
  ({ label, percent: points(row.used), resets: row.resets === undefined ? null : resetWords(row.resets, at, zone), used: row.used,
    ...(row.here !== undefined ? { here: row.here } : {}), ...(row.elsewhere !== undefined ? { elsewhere: row.elsewhere } : {}) });
/** "Weekly 59 % · resets 21 Dec 00:40"; without the reset where the agent named none. */
export const limitLine = (l: FootLimit) => `${l.label} ${l.percent}${l.resets === null ? '' : ' · resets ' + l.resets}`;

/** An account's figures as the foot reads them: its known rows, the week among them, and when the week resets. */
type Read = { entry: Account; rows: LimitRow[]; week: LimitRow | undefined };
const read = (entry: Account): Read => {
  const rows = limitRows(entry).filter((r) => Number.isFinite(r.used));
  return { entry, rows, week: rows.find((r) => r.key.startsWith('weekly:')) };
};

/** Which of an agent's accounts its ring shows, by the owner's rule: the one with the highest known weekly share below
 *  100 %, so a person watches the account used most; when that one reaches 100 % the next takes its place; when every
 *  account is at 100 % the ring stays full on the one that resets first. An account without a known weekly figure never
 *  holds the ring. Ties go to the account signed in now, then to the service's order. The index into `weeks`, or -1. */
export function ringAccount(weeks: readonly { used?: number; resets?: number; current?: boolean }[]): number {
  let best = -1;
  const full = (u: number) => u >= 100;
  const better = (a: (typeof weeks)[number], b: (typeof weeks)[number]) => {
    if (full(a.used!) !== full(b.used!)) return !full(a.used!);
    if (!full(a.used!) && a.used !== b.used) return a.used! > b.used!;
    if (full(a.used!) && a.resets !== b.resets) return (a.resets ?? Infinity) < (b.resets ?? Infinity);
    return !!a.current && !b.current;
  };
  weeks.forEach((w, i) => { if (w.used !== undefined && Number.isFinite(w.used) && (best < 0 || better(w, weeks[best]!))) best = i; });
  return best;
}

/** One ring per agent whose weekly figure is known, in the service's order: never one per session, so one ring is one
 *  agent. Its card gives the week, then each other limit with a known figure under its own name (the five hours, a
 *  model's own week). An agent whose figures are still being read, one with no weekly figure, and one without a weekly
 *  limit (an API key) have no ring: a ring stands only for a figure, and Statistics shows the rest. With more than one
 *  account (accounts.ts) the ring shows the one `ringAccount` chooses, and its card every account with a known figure. */
export function footRings(limits: readonly Placed[] | undefined, at: number, zone: number, name: (agent: string) => string = makerName): FootRing[] {
  return byAgent(limits, at).flatMap(({ agent, accounts }): FootRing[] => {
    const reads = accounts.map(read);
    const shown = ringAccount(reads.map((r) => ({ used: r.week?.used, resets: r.week?.resets, current: r.entry.current })));
    if (shown < 0) return [];
    const figures = (r: Read) => ({ week: r.week ? limit('Weekly', r.week, at, zone) : null, others: r.rows.filter((x) => x !== r.week).map((x) => limit(x.label, x, at, zone)) });
    const it = reads[shown]!, { week, others } = figures(it), first = week!;
    // An account with nothing known (the one signed in now, before its first reading) holds no ring and makes no group.
    const known = reads.filter((r) => r.rows.length);
    const several = known.length > 1 ? [it, ...known.filter((r) => r !== it)].map((r): FootAccount =>
      ({ key: r.entry.account?.key ?? '', name: r.entry.account?.name ?? '', current: !!r.entry.current, on: r.entry.on ?? [], ...figures(r) })) : undefined;
    return [{ agent, name: name(agent), used: Math.min(100, it.week!.used), week: first, others, lines: [first, ...others].map(limitLine),
      ...(several ? { accounts: several } : {}) }];
  });
}

/** Where an account is signed in now, in the quiet words of its group line: "signed in" on the machine the window is
 *  on, else "signed in on WSL Ubuntu" with the other machines by name; nothing where none is. */
export const signedIn = (current: boolean | undefined, on: readonly string[] | undefined) =>
  current ? 'signed in' : on?.length ? 'signed in on ' + on.join(', ') : '';

/** The account a ring shows, where its agent has more than one: in its card first, and named in its words. */
export const shownAccount = (r: FootRing) => r.accounts?.[0];

/** The order Statistics lists an agent's accounts in, the same as the card's: the account its ring shows first, then
 *  the rest in the service's order. */
export function accountOrder(accounts: readonly Account[]): Account[] {
  const shown = ringAccount(accounts.map((a) => { const w = read(a).week; return { used: w?.used, resets: w?.resets, current: a.current }; }));
  return shown < 0 ? [...accounts] : [accounts[shown]!, ...accounts.filter((_, i) => i !== shown)];
}
/** What a ring's key says to assistive technology, in one sentence: the card's facts and where it leads. */
export const ringWords = (r: FootRing) => `${r.name}${shownAccount(r) ? ', ' + shownAccount(r)!.name : ''}: ${r.lines.join('; ')}. Opens Statistics.`;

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
