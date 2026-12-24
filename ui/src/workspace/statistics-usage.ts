// Statistics, direction A “Instrument”: what `usage.read` gives read into the tab's pieces. Exact counts only; a type,
// an agent, a value or a window the service does not report has no row, entry or column. Pure: no page state, so node's
// test runner reads it as it is.
import type {
  AgentLimits, ProjectId, Tokens, UsageDay, UsageLimit, UsageNow, UsageSession, UsageSpent, UsageView,
} from '../../../core/proto/protocol.ts';

// Fields the service adds beside this view; each is absent until it reports them.
/** `value_usd`: what the day's tokens cost at the providers' list prices. */
export type DayRow = UsageDay & { value_usd?: number | null };
export type SessionRow = UsageSession & { value_usd?: number | null };
/** `elsewhere`: the percentage points of `used` spent on other devices. */
export type LimitWindow = UsageLimit & { elsewhere?: number | null };
export type Span = { start: number; end: number | null };
/** `tokens`: the session's tokens so far, as parts or as one count; `spans`: its working stretches today, the last one
 *  open while it works. */
export type NowRow = Omit<UsageNow, 'tokens' | 'spans'> & { tokens: Tokens | number | null; spans?: Span[] | null };
/** A live session's tokens so far; none counted is no figure. */
export const nowTokens = (n: NowRow) => {
  const t = typeof n.tokens === 'number' ? n.tokens : n.tokens?.total ?? 0;
  return t > 0 ? t : null;
};

export const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const N = new Intl.NumberFormat('en-US');
const ONE = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const NB = ' ';
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
/** "2,276,159,139". */
export const exact = (n: number) => N.format(Math.round(n));
/** "$2,759.81". */
export const usd = (n: number) => USD.format(n);
/** "1.5 %". */
export const pct = (part: number, whole: number) => ONE.format(whole > 0 ? (part / whole) * 100 : 0) + NB + '%';
const TENTH = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
/** A limit's share as the service gives it: "59 %", "24.9 %". */
export const points = (p: number) => TENTH.format(Math.round(p * 10) / 10) + NB + '%';
/** A duration in its two largest units: "7 d 15 h", "20 h 30 min", "38 min". */
export function ran(ms: number) {
  const m = Math.max(0, Math.floor(ms / MINUTE)), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d) return d + NB + 'd' + NB + (h % 24) + NB + 'h';
  return h ? h + NB + 'h' + NB + (m % 60) + NB + 'min' : m + NB + 'min';
}
export const clock = (at: number, zone: number) => new Date(at + zone * MINUTE).toISOString().slice(11, 16);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** When a session started, in the zone asked with: "29 Nov 11:59". Written out by hand, since an engine's own date
 *  words differ ("Sun 29 Nov at 11:59" in WebKit). */
export function startWords(at: number, zone: number) {
  const d = new Date(at + zone * MINUTE);
  return d.getUTCDate() + NB + MONTHS[d.getUTCMonth()] + NB + clock(at, zone);
}
/** Local midnight of a day, in the zone the service was asked with. */
export const dayStart = (day: string, zone: number) => Date.parse(day + 'T00:00:00Z') - zone * MINUTE;
export const dayOf = (at: number, zone: number) => new Date(at + zone * MINUTE).toISOString().slice(0, 10);

// ——— Token types ———

export const TYPES = [
  { key: 'input', label: 'Input', cls: 't-in' },
  { key: 'output', label: 'Output', cls: 't-out' },
  { key: 'reasoning', label: 'Reasoning', cls: 't-re' },
  { key: 'cache_write', label: 'Cache write', cls: 't-cw' },
  { key: 'cache_read', label: 'Cache read', cls: 't-cr' },
] as const;
export type TypeKey = (typeof TYPES)[number]['key'];
export type Parts = Record<TypeKey, number> & { total: number };
export const noParts = (): Parts => ({ input: 0, output: 0, reasoning: 0, cache_write: 0, cache_read: 0, total: 0 });
/** The five parts of a count. Reasoning is the part of the output the agent counts as reasoning, so Output is the rest
 *  and the five parts add up to what the agent counted. */
export function partsOf(t: Tokens): Parts {
  const reasoning = Math.max(0, t.reasoning ?? 0);
  return {
    input: t.input ?? 0,
    output: Math.max(0, (t.output ?? 0) - reasoning),
    reasoning,
    cache_write: t.cache_write ?? 0,
    cache_read: t.cache_read ?? 0,
    total: t.total,
  };
}
export function addTokens(into: Parts, t: Tokens) {
  const p = partsOf(t);
  for (const { key } of TYPES) into[key] += p[key];
  into.total += p.total;
  return into;
}
export const partsSum = (p: Parts) => sum(TYPES.map(({ key }) => p[key]));
/** The types that carry tokens, in their fixed order; a type at zero or never reported has no entry. */
export const typesIn = (p: Parts) => TYPES.filter(({ key }) => p[key] > 0);

// ——— Periods ———

export type Range = 'day' | 'week' | 'month' | 'range';
export type Period = { from: string; to: string };
/** What the tab shows: a period of its kind `offset` steps from the current one; a range steps by its own length. */
export type Selection = { range: Range; offset: number; from?: string; to?: string };
export const sameSelection = (a: Selection, b: Selection) =>
  a.range === b.range && a.offset === b.offset && a.from === b.from && a.to === b.to;

/** Only complete readings enter history. Keep one step back for a reversal, scoped to the same
 *  machine, project and service revision. A late reply cannot replace a newer choice. */
export function readingHistory<T extends { sel: Selection; scope: string }>(
  history: T[], scope: string, requested: Selection, reply?: T,
): T[] {
  const matches = (entry: T) => entry.scope === scope && sameSelection(entry.sel, requested);
  const next = reply && matches(reply) ? reply : history.find(matches);
  if (!next || next === history[0]) return history;
  const previous = history.find((entry) => entry.scope === scope && !matches(entry));
  return previous ? [next, previous] : [next];
}
const at12 = (day: string) => Date.parse(day + 'T12:00:00Z');
export const addDays = (day: string, n: number) => new Date(at12(day) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string) => Math.round((at12(b) - at12(a)) / DAY);
export function monthOf(day: string, offset = 0): Period {
  const d = new Date(at12(day));
  const iso = (m: number, date: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m, date)).toISOString().slice(0, 10);
  return { from: iso(offset, 1), to: iso(offset + 1, 0) };
}
/** Monday to Sunday. */
export function weekOf(day: string, offset = 0): Period {
  const monday = addDays(day, -((new Date(at12(day)).getUTCDay() + 6) % 7) + 7 * offset);
  return { from: monday, to: addDays(monday, 6) };
}
export function periodOf(s: Selection, today: string): Period {
  if (s.range === 'day') { const d = addDays(today, s.offset); return { from: d, to: d }; }
  if (s.range === 'week') return weekOf(today, s.offset);
  if (s.range === 'range' && s.from && s.to) {
    const length = daysBetween(s.from, s.to) + 1;
    return { from: addDays(s.from, s.offset * length), to: addDays(s.to, s.offset * length) };
  }
  return monthOf(today, s.offset);
}
/** What the service is asked for: it counts no day after today, except in a whole calendar month. */
export function askedOf(p: Period, today: string): Period {
  const month = monthOf(p.from);
  return month.from === p.from && month.to === p.to ? p : { from: p.from, to: p.to < today ? p.to : today };
}
export const daysOf = (p: Period) => Array.from({ length: daysBetween(p.from, p.to) + 1 }, (_, i) => addDays(p.from, i));
/** Whether the arrows can step: no period starts after today or before the oldest retained month. */
export function canStep(s: Selection, by: -1 | 1, today: string, earliest?: string) {
  const p = periodOf({ ...s, offset: s.offset + by }, today);
  return by > 0 ? p.from <= today : !earliest || p.from >= earliest;
}
/** The current period: no way back is needed. A chosen range is never the current period. */
export const isNow = (s: Selection) => s.range !== 'range' && s.offset === 0;
export const BACK: Record<Range, string> = { day: 'Back to today', week: 'Back to this week', month: 'Back to this month', range: 'Back to this month' };
const fmt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: 'UTC' });
const F_MONTH = fmt({ month: 'long', year: 'numeric' }), F_DAY = fmt({ weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const F_DM = fmt({ day: 'numeric', month: 'short' }), F_WD = fmt({ weekday: 'short', day: 'numeric' }), F_WDM = fmt({ weekday: 'short', day: 'numeric', month: 'short' });
/** "December 2026"; "Mon 7 Dec 2026"; "7 to 13 Dec 2026"; "24 Nov to 4 Dec 2026". */
export function periodName(s: Selection, p: Period) {
  if (s.range === 'month') return F_MONTH.format(at12(p.from)).replace(',', '');
  if (s.range === 'day') return F_DAY.format(at12(p.from)).replace(',', '');
  return spanWords(p, true);
}
export function spanWords(p: Period, year = false) {
  const [a, b] = [new Date(at12(p.from)), new Date(at12(p.to))];
  const y = year ? ' ' + b.getUTCFullYear() : '';
  if (p.from === p.to) return F_WDM.format(at12(p.from)).replace(',', '') + y;
  if (a.getUTCFullYear() !== b.getUTCFullYear()) return F_DM.format(a) + (year ? ' ' + a.getUTCFullYear() : '') + ' to ' + F_DM.format(b) + y;
  if (a.getUTCMonth() === b.getUTCMonth()) return a.getUTCDate() + ' to ' + F_DM.format(b) + y;
  return F_DM.format(a) + ' to ' + F_DM.format(b) + y;
}
/** "Wed 9 Dec". */
export const dayWords = (day: string) => F_WDM.format(at12(day)).replace(',', '');
/** "Tue 1" for a column that starts a run or a week, else "2". */
export const columnWords = (day: string, first: boolean) =>
  first || new Date(at12(day)).getUTCDay() === 1 ? F_WD.format(at12(day)).replace(',', '') : String(new Date(at12(day)).getUTCDate());
/** A chosen span: in order, none after today and none before the oldest retained day. */
export function chooseSpan(a: string, b: string, today: string, earliest?: string): Period {
  let [from, to] = a <= b ? [a, b] : [b, a];
  if (to > today) to = today;
  if (earliest && from < earliest) from = earliest;
  return { from, to };
}
/** A month laid out Monday first: blanks, then its days. */
export function monthGrid(first: string) {
  const { to } = monthOf(first);
  const pad = (new Date(at12(first)).getUTCDay() + 6) % 7;
  return [...Array.from({ length: pad }, () => null), ...daysOf({ from: first, to })];
}

// ——— Slicing and value ———

export const rowsIn = (view: UsageView, p: Period, project?: ProjectId) =>
  (view.days as DayRow[]).filter((d) => d.day >= p.from && d.day <= p.to && (project === undefined || d.project === project) && d.tokens.total > 0);
/** A value shows only where every row of the shown range has one: one row without a value takes every value away. */
/** Whether any of the rows has a value at list prices. */
export const priced = (rows: { value_usd?: number | null }[]) => rows.some((r) => typeof r.value_usd === 'number');
/** The value of rows at list prices: the sum of those that have one, so a model without a list price takes nothing
 *  away from the rest; none where no row has one. */
export const valueOf = (rows: { value_usd?: number | null }[]) => (priced(rows) ? sum(rows.map((r) => r.value_usd ?? 0)) : undefined);

export const STAT_MAKERS = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', pi: 'Pi', opencode: 'OpenCode' } as const;
export const makerName = (id: string) => (Object.hasOwn(STAT_MAKERS, id) ? STAT_MAKERS[id as keyof typeof STAT_MAKERS] : id);

// A joined reading may include capped lists from several machines. Its shares
// still count every session in each project, including those without details.
function missingSessions(view: UsageView, project?: ProjectId) {
  if (!view.more_sessions) return 0;
  if (project === undefined) return view.more_sessions;
  const count = view.projects.find(s => s.project === project)?.sessions ?? 0;
  return Math.max(0, count - view.sessions.filter(s => s.project === project).length);
}

export type Total = { missing?: number; parts: Parts; total: number; value?: number; sessions: number; agents: { agent: string; total: number; value?: number; models: string[] }[] };
export function totalOf(view: UsageView, p: Period, project?: ProjectId): Total {
  const rows = rowsIn(view, p, project), parts = noParts();
  for (const r of rows) addTokens(parts, r.tokens);
  const agents = ranked(rows, (r) => r.agent).map(([agent, mine]) => ({
    agent, total: sum(mine.map((r) => r.tokens.total)), value: valueOf(mine),
    models: ranked(mine.filter((r) => r.model), (r) => r.model!).map(([m]) => m),
  }));
  const shares = view.projects.filter((s) => project === undefined || s.project === project);
  const missing = missingSessions(view, project);
  return { ...(missing ? {missing} : {}), parts, total: parts.total, value: valueOf(rows), sessions: sum(shares.map((s) => s.sessions)), agents };
}
/** Rows grouped by a key, the largest total first. */
export function ranked<T extends { tokens: Tokens }>(rows: T[], key: (r: T) => string) {
  const groups = new Map<string, T[]>();
  for (const r of rows) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
  return [...groups].map(([k, mine]) => [k, mine, sum(mine.map((r) => r.tokens.total))] as const)
    .sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0])).map(([k, mine]) => [k, mine] as const);
}

// ——— Usage, grouped ———

export type Group = 'day' | 'model' | 'session' | 'project';
export type Detail = { key: string; agent: string; label: string; total: number; value?: number };
export type UsageRow = {
  key: string; label: string; agents: string[]; models: string[]; parts: Parts; total: number; value?: number;
  detail: Detail[]; today?: boolean; started?: number; ran?: number;
  /** The part sub-agents used, where the agent reports it. */
  sub?: number; more?: boolean;
};
/** A pointer or focus preview temporarily takes precedence over a held row. Keys
 *  survive reordering, including the empty project key and models containing NUL. */
export type Inspection = { preview: string | null; held: string | null };
export type InspectAction =
  | { preview: string | null }
  | { toggle: string }
  | { release: true }
  | { available: ReadonlyMap<string, unknown> };

export function inspectUsage(state: Inspection, action: InspectAction): Inspection {
  let { preview, held } = state;
  if ('preview' in action) preview = action.preview;
  else if ('toggle' in action) held = held === action.toggle ? null : action.toggle;
  else if ('release' in action) held = null;
  else {
    if (preview !== null && !action.available.has(preview)) preview = null;
    if (held !== null && !action.available.has(held)) held = null;
  }
  return preview === state.preview && held === state.held ? state : { preview, held };
}

/** The inspector uses the legend's space. Reserve enough lines for any selectable row
 *  in this grouping, before the pointer or keyboard reaches it. */
export function usageLegend(rows: UsageRow[]) {
  const types = TYPES.filter(t => rows.some(r => r.parts[t.key] > 0));
  const extra = rows.reduce((n, r) => r.more ? n : Math.max(n, r.detail.length + Number(r.sub !== undefined)), 0);
  return { types, lines: types.length + extra };
}
type Names = { project: (id: ProjectId | null) => string; session: (agent: string, session: string, terminal: string | null) => string };
const byModel = (rows: DayRow[]): Detail[] =>
  ranked(rows, (r) => r.agent + '\u0000' + (r.model ?? '')).map(([k, mine]) => {
    const [agent, model] = k.split('\u0000') as [string, string];
    return { key: k, agent, label: model || makerName(agent), total: sum(mine.map((r) => r.tokens.total)), value: valueOf(mine) };
  });
function rowOf(key: string, label: string, mine: DayRow[], detail: Detail[]): UsageRow {
  const parts = noParts();
  for (const r of mine) addTokens(parts, r.tokens);
  return {
    key, label, parts, total: parts.total, value: valueOf(mine), detail,
    agents: ranked(mine, (r) => r.agent).map(([a]) => a),
    models: ranked(mine.filter((r) => r.model), (r) => r.model!).map(([m]) => m),
  };
}
/** The sessions a view counts over its period: the service's sessions of the day or range asked for, with their
 *  values, or else a project's list of its largest sessions. */
export function sessionsOf(view: UsageView, project?: ProjectId): (UsageSpent | SessionRow)[] | undefined {
  const mine = (view.sessions as SessionRow[]).filter((s) => project === undefined || s.project === project);
  if (mine.length) return mine;
  if (view.project && project !== undefined && view.project.sessions.length) return view.project.sessions;
  return undefined;
}
export function usageRows(view: UsageView, p: Period, by: Group, today: string, names: Names, project?: ProjectId, limit = 8): UsageRow[] {
  const rows = rowsIn(view, p, project);
  if (by === 'day')
    return ranked(rows, (r) => r.day).sort((a, b) => b[0].localeCompare(a[0]))
      .map(([day, mine]) => ({ ...rowOf(day, dayWords(day), mine, byModel(mine)), today: day === today }));
  if (by === 'model')
    return ranked(rows, (r) => r.agent + '\u0000' + (r.model ?? '')).map(([k, mine]) => {
      const [agent, model] = k.split('\u0000') as [string, string];
      const detail = ranked(mine, (r) => r.project ?? '').map(([id, of]) => ({
        key: id, agent, label: names.project(id || null), total: sum(of.map((r) => r.tokens.total)), value: valueOf(of),
      }));
      return { ...rowOf(k, model || makerName(agent), mine, detail), agents: [agent] };
    });
  if (by === 'project')
    return ranked(rows, (r) => r.project ?? '').map(([id, mine]) => rowOf(id, names.project(id || null), mine, byModel(mine)));
  const sessions = sessionsOf(view, project);
  if (!sessions) return [];
  const all = sessions.filter((s) => s.tokens.total > 0).sort((a, b) => b.tokens.total - a.tokens.total);
  const out: UsageRow[] = all.slice(0, limit).map((s) => {
    const parts = partsOf(s.tokens);
    const models = 'models' in s ? s.models : [];
    const sub = s.sub_agents;
    const subTotal = Array.isArray(sub) ? sum(sub.map((a) => a.tokens)) : sub.total;
    return {
      key: s.agent + ':' + s.session, label: names.session(s.agent, s.session, s.terminal), agents: [s.agent], models, parts,
      total: s.tokens.total, value: valueOf([s as SessionRow]), detail: [],
      started: s.first, ran: s.last - s.first, sub: subTotal > 0 ? subTotal : undefined,
    };
  });
  const rest = all.slice(limit);
  // Sessions the service left out of its list still count: the rest is the period's total less the rows shown.
  const unlisted = view.project && project !== undefined && sessions === view.project.sessions ? view.project.more_sessions : missingSessions(view, project);
  if (rest.length || unlisted) {
    const parts = noParts();
    if (unlisted) {
      for (const r of rows) addTokens(parts, r.tokens);
      for (const s of all.slice(0, limit)) {
        const shown = partsOf(s.tokens);
        for (const { key } of TYPES) parts[key] = Math.max(0, parts[key] - shown[key]);
        parts.total = Math.max(0, parts.total - shown.total);
      }
    } else for (const s of rest) addTokens(parts, s.tokens);
    out.push({
      key: 'more', label: N.format(rest.length + unlisted) + ' more sessions', agents: [], models: [], parts, total: parts.total, more: true, detail: [],
      // Unlisted sessions are worth the period's value less the rows shown.
      value: unlisted ? unlistedValue(valueOf(rows), out) : valueOf(rest as SessionRow[]),
    });
  }
  return out;
}
const unlistedValue = (whole: number | undefined, shown: UsageRow[]) =>
  whole === undefined ? undefined : Math.max(0, whole - sum(shown.map((r) => r.value ?? 0)));
/** The groupings that have rows: a session key only where the view counts sessions over its period. */
export const groupsOf = (view: UsageView, p: Period, project?: ProjectId): Group[] =>
  sessionsOf(view, project)?.some((s) => s.tokens.total > 0) ? ['day', 'model', 'session', 'project'] : ['day', 'model', 'project'];

// ——— Projects ———

export type ProjectRow = { project: ProjectId; agents: { agent: string; total: number }[]; sessions: number; total: number; value?: number };
export function projectRows(view: UsageView, p: Period): ProjectRow[] {
  const rows = rowsIn(view, p);
  return view.projects.filter((s): s is typeof s & { project: ProjectId } => s.project !== null && s.tokens.total > 0).map((s) => {
    const mine = rows.filter((r) => r.project === s.project);
    return {
      project: s.project, sessions: s.sessions, total: s.tokens.total, value: valueOf(mine),
      agents: ranked(mine, (r) => r.agent).map(([agent, of]) => ({ agent, total: sum(of.map((r) => r.tokens.total)) })),
    };
  }).sort((a, b) => b.total - a.total);
}
/** "~/projects/align52". */
export const homePath = (folder: string) => folder.replace(/^\/(?:Users|home)\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');

// ——— Tokens over time ———

export type Column = { key: string; label: string; today: boolean; future: boolean; bands: { agent: string; value: number }[]; total: number; words: string };
export function columnsOf(view: UsageView, p: Period, range: Range, today: string, zone: number, at: number, project?: ProjectId): Column[] {
  const rows = rowsIn(view, p, project);
  const agents = ranked(rows, (r) => r.agent).map(([a]) => a);
  if (range === 'day') {
    const start = dayStart(p.from, zone), hours = view.instrument?.hours ?? {};
    // The service counts a day's hours for the project it was asked for.
    if (!rows.length || Object.keys(hours).length && (project === undefined || view.project?.project === project))
      return Array.from({ length: 24 }, (_, i) => {
        const bands = agents.map((agent) => ({ agent, value: hours[agent]?.[i] ?? 0 })).filter((b) => b.value > 0);
        const t = start + i * HOUR;
        return { key: String(i), label: i % 3 ? '' : clock(t, zone), today: t <= at && at < t + HOUR, future: t > at, bands, total: sum(bands.map((b) => b.value)), words: clock(t, zone) };
      });
  }
  return daysOf(p).map((day, i) => {
    const mine = rows.filter((r) => r.day === day);
    const bands = agents.map((agent) => ({ agent, value: sum(mine.filter((r) => r.agent === agent).map((r) => r.tokens.total)) })).filter((b) => b.value > 0);
    return { key: day, label: columnWords(day, i === 0), today: day === today, future: day > today, bands, total: sum(bands.map((b) => b.value)), words: dayWords(day) };
  });
}

// ——— Limits ———

export type LimitRow = { key: string; label: string; used: number; here?: number; elsewhere?: number; resets?: number; read: number };
const KIND_LABEL: Partial<Record<UsageLimit['kind'], string>> = { five_hour: 'Five hours', weekly: 'Weekly', spend: 'Usage credits' };
const ORDER = { weekly: 0, five_hour: 1, model: 2, other: 3, spend: 4 } as const;
/** An agent's windows in use: Used, and where the service tells them apart, This device (Used less Elsewhere) and
 *  Elsewhere. An absent or unknown window has no row. */
export function limitRows(l: AgentLimits): LimitRow[] {
  const windows = (l.windows as LimitWindow[]).filter((w) => w.state.state === 'used');
  return [...windows].sort((a, b) => ORDER[a.kind] - ORDER[b.kind]).map((w) => {
    const state = w.state as { percent: number; resets: number | null };
    const multiple = windows.some((o) => o !== w && o.kind === w.kind);
    const label = !KIND_LABEL[w.kind] || (multiple && w.source === 'status_payload') ? w.name : KIND_LABEL[w.kind] + (multiple ? ' ' + w.name : '');
    const used = Math.max(0, state.percent);
    const split = typeof w.elsewhere === 'number' ? Math.min(used, Math.max(0, w.elsewhere)) : undefined;
    return {
      key: w.kind + ':' + w.name, label, used, read: w.read, resets: state.resets ?? undefined,
      ...(split === undefined ? {} : { here: used - split, elsewhere: split }),
    };
  });
}
/** "18:40" within a day, else "16 Dec 00:40". */
export function resetWords(t: number, at: number, zone: number) {
  const local = new Date(t + zone * MINUTE);
  return t - at < DAY ? clock(t, zone) : F_DM.format(local) + ' ' + clock(t, zone);
}

// ——— Running now ———

export type LaneBlock = { start: number; end: number; kind: 'work' | 'wait'; live: boolean };
export type RunLane = {
  key: string; agent: string; agentSession?: string | null; name: string; project?: string; model?: string;
  state: 'working' | 'waiting' | 'starting' | 'finished';
  blocks: LaneBlock[]; tokens: number | null; from: number; end?: number; lastSeen?: boolean;
};
export const runDuration = (ms: number) => ms >= HOUR ? ran(ms) :
  Math.floor(Math.max(0, ms) / MINUTE) + 'm' + NB + String(Math.floor(Math.max(0, ms) / 1000) % 60).padStart(2, '0') + 's';

/** Reuse vacated slots for new runs. A prompt or a final turn can tell us when work stopped.
 *  If a session disappeared entirely, freeze the last observation, never the later refresh time. */
export function retainRuns(previous: RunLane[], live: RunLane[], view: UsageView, observed: number): RunLane[] {
  const slots = previous.length - live.length;
  if (slots <= 0) return live;
  const ended = previous.filter((l) => !live.some((n) => n.key === l.key)).slice(-slots);
  return [...live, ...ended.map((l): RunLane => {
    if (l.end !== undefined) return l;
    const prompt = view.now.find((n) => n.session === l.key && n.state === 'prompt');
    const session = l.agentSession && view.sessions.find((s) => s.agent === l.agent && s.session === l.agentSession);
    const reported = prompt?.since ?? prompt?.spans?.at(-1)?.end ?? (session ? session.last : undefined);
    const known = reported != null && reported >= (l.blocks.at(-1)?.start ?? l.from);
    const end = known ? reported : observed;
    const blocks = l.blocks.filter((b) => b.start <= end).map((b) => ({
      ...b, live: false, end: b.live ? end : Math.min(b.end, end),
    }));
    return { ...l, state: 'finished', blocks, end, lastSeen: !known, tokens: prompt ? nowTokens(prompt) ?? l.tokens : l.tokens };
  })].sort((a, b) => a.from - b.from);
}
/** A live session's stretches: the spans the service gives, else the stretches its turns show, else from when it was
 *  seen; a session that waits on the person waits from `since`. */
export function laneBlocks(n: NowRow, turns: LaneBlock[] | undefined, at: number): LaneBlock[] {
  const blocks: LaneBlock[] = n.spans?.length
    ? n.spans.map((s) => ({ start: s.start, end: s.end ?? at, kind: 'work', live: s.end === null }))
    : turns?.length ? turns.map((b) => ({ ...b })) : n.state === 'working' && n.since !== null ? [{ start: n.since, end: at, kind: 'work', live: true }] : [];
  if (n.state === 'waiting' && n.since !== null && !blocks.some((b) => b.kind === 'wait' && b.live)) {
    for (const b of blocks) if (b.end > n.since) b.end = Math.max(b.start, n.since);
    blocks.push({ start: n.since, end: at, kind: 'wait', live: true });
  }
  return blocks.filter((b) => b.end > b.start || b.live).sort((a, b) => a.start - b.start);
}
/** The lanes' clock: from the earliest stretch shown, at most eight hours back, to now, with ticks a few apart. */
export function laneWindow(starts: number[], at: number, room = 0.06) {
  const first = Math.max(at - 8 * HOUR, Math.min(at - HOUR, ...starts));
  const span = at - first;
  const step = [15, 30, 60, 120, 180].map((m) => m * MINUTE).find((s) => span / s <= 5) ?? 3 * HOUR;
  const start = Math.floor(first / (10 * MINUTE)) * 10 * MINUTE;
  const ticks: number[] = [];
  for (let t = Math.ceil(start / step) * step; t < at; t += step) if ((at - t) / (at - start) > room && (!ticks.length || (t - ticks.at(-1)!) / (at - start) > room)) ticks.push(t);
  return { start, end: at, ticks };
}
