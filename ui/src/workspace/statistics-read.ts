// “Many views”, Statistics: what `usage.read` gives (docs/build/many-views-statistics-service.md) read into what the two
// windows draw, across projects and inside one. Every figure keeps how it is known: measured, estimated, unknown, the
// provider's own; nothing unknown becomes a zero. Pure: no page state, so node's test runner reads it as it is.
import type {
  AgentLimits, Known, UsageLimit, UsageNow, UsagePeriod, UsageSession, UsageView,
  WaitSource,
} from '../../../core/proto/protocol.ts';

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const N = new Intl.NumberFormat('en-US');
const ONE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const NB = '\u00a0';

/** A count of tokens in a row: "954", "12 k", "4.2 M", "2,945 M". */
export function tokens(n: number) {
  if (n >= 9_950_000) return N.format(Math.round(n / 1e6)) + NB + 'M';
  if (n >= 999_500) return ONE.format(n / 1e6) + NB + 'M';
  if (n >= 9_950) return N.format(Math.round(n / 1e3)) + NB + 'k';
  if (n >= 1_000) return ONE.format(n / 1e3) + NB + 'k';
  return N.format(n);
}
/** A share: "58 %", "24.9 %", "0.4 %". */
export const percent = (p: number) => ONE.format(Math.round(p * 10) / 10) + NB + '%';
/** A whole share for a row that compares: "58 %"; below one, "under 1 %" rather than a zero that is not. */
export const share = (part: number, whole: number) => {
  if (whole <= 0) return '';
  const p = (part / whole) * 100;
  return p > 0 && p < 0.5 ? 'under 1' + NB + '%' : N.format(Math.round(p)) + NB + '%';
};
export const count = (n: number) => N.format(n);

/** Whether the service says an agent's figures name its sub-agents (`UsageSource.sub_agents`). Another agent's, or one
 *  the service does not list, are not reported: unknown, never none. */
export const subAgentsKnown = (view: UsageView, agent: string): Known => view.sources.find((s) => s.agent === agent)?.sub_agents ?? 'unknown';
export const reportsSubAgents = (view: UsageView, agent: string) => subAgentsKnown(view, agent) !== 'unknown';
/** The words beside an agent's figure where the service says its own count can run short (`UsageSource.short`). */
export const shortWords = (view: UsageView, agent: string) => (view.sources.find((s) => s.agent === agent)?.short ? 'can be short' : undefined);

// ——— Limits ———

export type Meter = {
  key: string; label: string; kind: UsageLimit['kind']; state: 'used' | 'unknown';
  /** The figure as shown: "24.9 %" or "unknown". */
  value: string;
  /** How full, 0 to 1, for a window in use. */
  fraction?: number;
  /** How much of the window's time has gone, 0 to 1, where its length is known (five hours, a week). */
  elapsed?: number;
  /** "of the week" or "of the five hours". */
  span?: string;
  resets?: number;
  /** The service's words in place of a missing figure. */
  words?: string;
  read: number;
};
const SPAN: Partial<Record<UsageLimit['kind'], [number, string]>> = { five_hour: [5 * HOUR, 'of the five hours'], weekly: [7 * DAY, 'of the week'] };
const KIND_LABEL: Partial<Record<UsageLimit['kind'], string>> = { five_hour: 'Five hours', weekly: 'Weekly', spend: 'Usage credits' };

export function meters(l: AgentLimits, at: number): Meter[] {
  const order = { five_hour: 1, weekly: 0, model: 2, other: 3, spend: 4 } as const;
  return [...l.windows].sort((a, b) => order[a.kind] - order[b.kind]).flatMap((w): Meter[] => {
    if (w.state.state === 'absent') return [];
    const multiple = l.windows.some(o => o !== w && o.kind === w.kind && o.state.state !== 'absent');
    // A window of a known kind is called by its kind; a terminal's own bucket name stands only where it has to tell two of a kind apart.
    const label = !KIND_LABEL[w.kind] || (multiple && w.source === 'status_payload') ? w.name : KIND_LABEL[w.kind] + (multiple ? ', ' + w.name : '');
    const base = { key: w.kind + ':' + w.name, label, kind: w.kind, read: w.read };
    if (w.state.state === 'unknown') return [{ ...base, state: 'unknown', value: 'unknown', words: w.state.why }];
    const { percent: p, resets } = w.state;
    const span = SPAN[w.kind];
    const elapsed = span && resets ? Math.min(1, Math.max(0, 1 - (resets - at) / span[0])) : undefined;
    return [{ ...base, state: 'used', value: percent(p), fraction: Math.min(1, Math.max(0, p / 100)), resets: resets ?? undefined,
      ...(elapsed !== undefined ? { elapsed, span: span![1] } : {}) }];
  });
}
// ——— The period ———

/** Every day of the period, oldest first. */
export function periodDays(p: UsagePeriod) {
  const out: string[] = [];
  for (let t = Date.parse(p.from + 'T12:00:00Z'), end = Date.parse(p.to + 'T12:00:00Z'); t <= end && out.length < 31; t += DAY) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
const DAY_LABEL = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', timeZone: 'UTC' });
const DAY_MONTH = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** "Tue 24". */
export const dayLabel = (day: string) => DAY_LABEL.format(Date.parse(day + 'T12:00:00Z'));
/** "24 to 30 November", "28 November to 4 December". */
export function periodWords(p: UsagePeriod) {
  const [a, b] = [DAY_MONTH.format(Date.parse(p.from + 'T12:00:00Z')), DAY_MONTH.format(Date.parse(p.to + 'T12:00:00Z'))];
  if (p.from === p.to) return b;
  return a.split(' ')[1] === b.split(' ')[1] ? a.split(' ')[0] + ' to ' + b : a + ' to ' + b;
}

/** Agents in the order the service lists its sources, then any other. */
function agentOrder(view: UsageView, agents: Iterable<string>) {
  const order = view.sources.map((s) => s.agent);
  return [...new Set(agents)].sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));
}

export type DayStack = { day: string; total: number; parts: { agent: string; tokens: number }[] };
/** Tokens per day of the period, by agent; `project` narrows to one project's rows. */
export function perDay(view: UsageView, project?: string) {
  const days = periodDays(view.period);
  const rows = view.days.filter((d) => days.includes(d.day) && (project === undefined || d.project === project));
  const agents = agentOrder(view, rows.filter((r) => r.tokens.total > 0).map((r) => r.agent));
  const stacks: DayStack[] = days.map((day) => {
    const parts = agents.map((agent) => ({ agent, tokens: rows.filter((r) => r.day === day && r.agent === agent).reduce((n, r) => n + r.tokens.total, 0) }));
    return { day, total: parts.reduce((n, p) => n + p.tokens, 0), parts };
  });
  const totals = agents.map((agent) => ({
    agent, tokens: rows.filter((r) => r.agent === agent).reduce((n, r) => n + r.tokens.total, 0),
    sub: rows.filter((r) => r.agent === agent).reduce((n, r) => n + r.sub_agents.total, 0),
    known: view.sources.find((s) => s.agent === agent)?.tokens ?? (rows.find((r) => r.agent === agent)?.known ?? 'measured'),
  }));
  return { days: stacks, agents: totals, max: Math.max(0, ...stacks.map((s) => s.total)) };
}

export const STAT_MAKERS = {
  claude: 'Claude Code',
  codex: 'Codex',
  agy: 'Antigravity',
  opencode: 'OpenCode',
  pi: 'Pi',
} as const;
export const makerName = (id: string) => Object.hasOwn(STAT_MAKERS, id) ? STAT_MAKERS[id as keyof typeof STAT_MAKERS] : undefined;

/** Match the fixed offset supplied with usage.read, even if the UI offset changes before its reply arrives. */
export const dayStartAt = (day: string, zone: number) => Date.parse(day + 'T00:00:00Z') - zone * MINUTE;

// ——— Who did what today ———

export type Tick = { time: number; byTime: boolean };
export type Block = {
  kind: 'work' | 'wait'; start: number; end: number;
  /** Still under way: a working stretch or a wait that reaches now. */
  live: boolean;
  /** The part written to most, by its name; absent where the stretch wrote nothing. */
  label: string | null;
  /** Every write of the part that names the block was tied to its turn by time, not by its session. */
  byTime: boolean;
  parts: number; ticks: Tick[]; tokens: number; writes: number; timed: number; turns: number;
  source?: WaitSource;
};
export type Lane = {
  key: string; agent: string; session: string | null;
  /** The day's tokens of its turns, sub-agents included; null while none was read. */
  tokens: number | null;
  /** Some turns of the day were left out of the answer, so `tokens` is at least this. */
  more: boolean;
  state: UsageNow['state'] | null;
  blocks: Block[];
};
/** Turns closer than this run on as one working stretch. */
export const GAP = 5 * MINUTE;

/** One lane per session of the day: its working stretches named by the part they wrote to, a tick for each plan write,
 *  its waits on the person, and what runs now reaching to `at`. */
export function lanes(sessions: UsageSession[], now: UsageNow[], names: Map<string, string>, at: number, dayStart: number) {
  const out: Lane[] = [];
  const matched = new Set<string>();
  for (const s of sessions) {
    const live = now.find((n) => n.agent === s.agent && n.agent_session === s.session);
    if (live) matched.add(live.session);
    const turns = [...s.turns].sort((a, b) => a.time - b.time);
    const blocks: Block[] = [];
    let cur: (Block & { counts: Map<string, { n: number; time: number }> }) | undefined;
    for (const t of turns) {
      if (!cur || t.time - cur.end > GAP) {
        cur = { kind: 'work', start: t.time, end: t.end, live: false, label: null, byTime: false, parts: 0, ticks: [], tokens: 0, writes: 0, timed: 0, turns: 0, counts: new Map() };
        blocks.push(cur);
      }
      cur.end = Math.max(cur.end, t.end);
      cur.tokens += t.tokens.total;
      if (!t.sub_agent) cur.turns++;
      for (const w of t.writes) {
        cur.ticks.push({ time: w.time, byTime: w.joined === 'time' });
        cur.writes++;
        if (w.joined === 'time') cur.timed++;
        if (w.part) {
          const c = cur.counts.get(w.part) ?? { n: 0, time: 0 };
          c.n++; if (w.joined === 'time') c.time++;
          cur.counts.set(w.part, c);
        }
      }
    }
    for (const b of blocks as (Block & { counts?: Map<string, { n: number; time: number }> })[]) {
      const ranked = [...(b.counts ?? new Map()).entries()].sort((x, y) => y[1].n - x[1].n);
      if (ranked[0]) {
        b.label = names.get(ranked[0][0]) ?? ranked[0][0];
        b.byTime = ranked[0][1].time === ranked[0][1].n;
      }
      b.parts = ranked.length;
      b.ticks.sort((x, y) => x.time - y.time);
      delete b.counts;
    }
    const lane: Lane = { key: s.agent + ':' + s.session, agent: s.agent, session: s.session, tokens: turns.reduce((n, t) => n + t.tokens.total, 0), more: s.more_turns > 0, state: live?.state ?? null, blocks };
    reach(lane, live, at);
    for (const w of s.waits) {
      const end = w.end ?? at;
      if (end < dayStart) continue;
      lane.blocks.push({ kind: 'wait', start: Math.max(w.start, dayStart), end, live: w.end === null, label: null, byTime: false, parts: 0, ticks: [], tokens: 0, writes: 0, timed: 0, turns: 0, source: w.source });
    }
    if (live?.state === 'waiting' && !s.waits.some((w) => w.end === null))
      lane.blocks.push({ kind: 'wait', start: live.since ?? at, end: at, live: true, label: null, byTime: false, parts: 0, ticks: [], tokens: 0, writes: 0, timed: 0, turns: 0 });
    out.push(lane);
  }
  // A live session whose turns the service has not read yet still has a lane, from when it was seen.
  for (const n of now) {
    if (matched.has(n.session) || (n.state !== 'working' && n.state !== 'waiting')) continue;
    const lane: Lane = { key: n.agent + ':' + n.session, agent: n.agent, session: n.agent_session, tokens: n.tokens, more: false, state: n.state, blocks: [] };
    if (n.state === 'waiting') lane.blocks.push({ kind: 'wait', start: n.since ?? at, end: at, live: true, label: null, byTime: false, parts: 0, ticks: [], tokens: 0, writes: 0, timed: 0, turns: 0 });
    else reach(lane, n, at);
    out.push(lane);
  }
  for (const l of out) l.blocks.sort((a, b) => a.start - b.start || Number(a.kind === 'wait') - Number(b.kind === 'wait'));
  out.sort((a, b) => (a.blocks[0]?.start ?? at) - (b.blocks[0]?.start ?? at));
  const first = Math.min(at - HOUR, ...out.flatMap((l) => l.blocks.map((b) => b.start)));
  const start = Math.max(dayStart, Math.floor(first / HOUR) * HOUR);
  const end = at + Math.max(10 * MINUTE, (at - start) * 0.05);
  const span = (at - start) / HOUR, step = span <= 8 ? 1 : span <= 16 ? 2 : 3;
  const hours: number[] = [];
  for (let h = Math.ceil(start / HOUR) * HOUR; h <= at; h += step * HOUR) hours.push(h);
  return { lanes: out, start, end, hours };
}
/** What runs now reaches to `at`: a working session's last stretch, or a new one from when it began working. */
function reach(lane: Lane, live: UsageNow | undefined, at: number) {
  if (live?.state !== 'working') return;
  const work = lane.blocks.filter((b) => b.kind === 'work');
  const last = work.at(-1);
  const from = live.since ?? last?.end ?? at;
  if (last && from - last.end <= GAP) {
    last.end = Math.max(last.end, at);
    last.live = true;
  } else {
    const label = null;
    lane.blocks.push({ kind: 'work', start: Math.min(from, at), end: at, live: true, label, byTime: false, parts: label ? 1 : 0, ticks: [], tokens: 0, writes: 0, timed: 0, turns: 0 });
  }
}
