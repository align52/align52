import '../../kit/kit.css';
import '../../tokens.css';
import '../../parts.css';
import '../../draw/draw.css';
import '../../craft/craft.css';
import './gallery.css';
import { options, render, type VNode } from 'preact';
import { useState } from 'preact/hooks';
import type { AgentLimits, ProjectUsage, Tokens, UsageNow, UsageSpent, UsageView } from '../../../../core/proto/protocol.ts';
import { Dashboard, type Names } from '../statistics-dashboard.tsx';
import { Detail, UsageGroup, UsagePanel, UsageSlot } from '../statistics-panels.tsx';
import {
  DAY, HOUR, MINUTE, askedOf, daysOf, groupsOf, makerName, periodOf, rowsIn, usageRows, type DayRow, type Group,
  type LimitWindow, type NowRow,
  type Period, type Selection, type SessionRow,
} from '../statistics-usage.ts';

// Invented readings for layout review, shaped like the chosen draft. No fixture reads a provider or a project.
const today = '2026-12-09', midnight = Date.parse(today + 'T00:00Z'), at = midnight + 16 * HOUR + 40 * MINUTE;
const params = new URLSearchParams(location.search), scenario = params.get('case') ?? 'month';
const empty = scenario === 'empty', sparse = scenario === 'sparse', one = scenario === 'one', large = scenario === 'large';
const MODELS: Record<string, [string, number][]> = {
  claude: [['claude-opus-5-5', 0.82], ['claude-fable-5-2', 0.18]],
  codex: [['gpt-6.2-astra', 0.73], ['gpt-6.2-sol', 0.27]],
  agy: [['gemini-4-neon', 1]],
  pi: [['gpt-6.1-sol', 1]],
  opencode: [['gemini-4-hydrogen', 1]],
};
const RATE: Record<string, number> = { claude: 1.13, codex: 1.42, agy: 0.65, pi: 0.4, opencode: 0.36 };
const SHARE: Record<string, number> = { claude: 0.49, codex: 0.25, agy: 0.1, pi: 0.09, opencode: 0.06 };
const agents = sparse ? ['claude'] : one ? ['codex'] : ['claude', 'codex', 'agy', 'pi', 'opencode'];
const PROJECTS: [string, string, string, string[], number][] = [
  ['p-align52', 'align52', '/Users/sam/projects/align52', ['claude', 'codex', 'pi', 'agy'], 0.58],
  ['p-site', 'align52-site', '/Users/sam/projects/align52-site', ['claude', 'agy'], 0.14],
  ['p-scripts', 'work-scripts', '/Users/sam/projects/work-scripts', ['codex', 'claude'], 0.11],
  ['p-recipes', 'recipes-app', '/Users/sam/code/recipes-app', ['opencode', 'claude'], 0.08],
  ['p-lab', 'home-lab', '/Users/sam/code/home-lab', ['pi', 'codex'], 0.05],
  ['p-thesis', 'thesis-notes', '/Users/sam/Documents/thesis-notes', ['claude'], 0.04],
];
const projects = sparse ? PROJECTS.slice(0, 1) : PROJECTS;
const wave = (day: string, k: number) => {
  const d = Date.parse(day + 'T00:00Z') / DAY, weekday = new Date(Date.parse(day + 'T12:00Z')).getUTCDay();
  return (0.55 + 0.45 * Math.cos(d * 0.9 + k) ** 2) * (weekday === 0 || weekday === 6 ? 0.42 : 1) * (day === today ? 0.62 : 1);
};
function tokens(total: number, input = false): Tokens {
  total = Math.round(total);
  if (sparse || input) return { input: total, output: null, reasoning: null, cache_write: null, cache_read: null, total };
  const i = Math.round(total * 0.015), o = Math.round(total * 0.012), r = Math.round(total * 0.004), w = Math.round(total * 0.034);
  return { input: i, output: o, reasoning: r, cache_write: w, cache_read: total - i - o - w, total };
}
const days: DayRow[] = empty ? [] : daysOf({ from: '2026-11-01', to: today }).flatMap((day) =>
  projects.flatMap(([id, , , mine, weight], pk) => mine.filter((a) => agents.includes(a)).flatMap((agent, k) =>
    MODELS[agent]!.map(([model, part]) => {
      const total = (large ? 41e9 : 300e6) * weight * SHARE[agent]! * part * wave(day, k + pk) * (one ? 4 : 1);
      return {
        day, agent, model, project: id, tokens: tokens(total), sub_agents: tokens(total * 0.3), known: 'measured' as const,
        // One row without a value takes every value away.
        ...(sparse || (scenario === 'novalue' && day === '2026-12-03' && agent === 'pi') ? {} : { value_usd: Math.round(total * RATE[agent]!) / 1e6 }),
      };
    }))));
const NAMES: Record<string, string> = {
  s1: 'board order join', s2: 'statistics package', s3: 'landing strand', s4: 'fable review', s5: 'backup rotation', s6: 'recipe import',
};
const t = (h: number, m = 0) => midnight + h * HOUR + m * MINUTE;
const live = (session: string, agent: string, project: string, state: UsageNow['state'], since: number, total: number, spans: [number, number | null][]): NowRow => ({
  session, agent, agent_session: session, project, terminal: null, state, since, tokens: tokens(total), tokens_at: at, worker: false,
  spans: spans.map(([start, end]) => ({ start, end })),
});
const now: NowRow[] = empty || sparse ? [] : [
  live('s1', 'claude', 'p-align52', 'working', t(15, 50), 48_218_807, [[t(14, 58), t(15, 25)], [t(15, 28), t(15, 55)], [t(15, 57), null]]),
  live('s2', 'codex', 'p-align52', 'working', t(16, 2), 12_904_553, [[t(16, 2), t(16, 17)], [t(16, 18), null]]),
  live('s3', 'agy', 'p-site', 'waiting', t(16, 21), 9_118_240, [[t(15, 45), t(16, 8)], [t(16, 10), t(16, 21)]]),
  live('s4', 'claude', 'p-align52', 'working', t(16, 28), 3_402_118, [[t(16, 28), null]]),
  live('s5', 'pi', 'p-lab', 'waiting', t(16, 29), 1_884_902, [[t(16, 16), t(16, 29)]]),
  live('s6', 'opencode', 'p-recipes', 'working', t(15, 49), 6_204_881, [[t(15, 49), t(16, 9)], [t(16, 11), null]]),
].filter((n) => agents.includes(n.agent));
const limit = (kind: 'weekly' | 'five_hour' | 'model', name: string, percent: number, elsewhere: number | undefined, resets: number): LimitWindow => ({
  kind, name, state: { state: 'used', percent, resets }, read: t(16, 34), source: 'get_usage', ...(elsewhere === undefined ? {} : { elsewhere }),
});
const split = !sparse;
const limits: AgentLimits[] = empty ? [] : ([
  { agent: 'claude', plan: 'max', limited: true, reading: false, provider: null, windows: [
    limit('weekly', 'seven_day', 59, split ? 12 : undefined, midnight + 7 * DAY + 40 * MINUTE),
    limit('five_hour', 'five_hour', 67, split ? 6 : undefined, t(18, 40)),
    limit('model', 'Fable', 22, split ? 0 : undefined, midnight + 7 * DAY + 40 * MINUTE),
  ] },
  { agent: 'codex', plan: 'pro', limited: true, reading: false, provider: null, windows: [
    limit('weekly', 'codex', 34, 4, midnight + 5 * DAY + 9 * HOUR + 10 * MINUTE), limit('five_hour', 'codex', 42, 0, t(19, 5)),
    { kind: 'other', name: 'bucket', state: { state: 'unknown', why: 'The agent named no share used.' }, read: t(16, 34), source: 'rollout' },
  ] },
  { agent: 'agy', plan: null, limited: null, reading: false, provider: null, windows: [
    limit('weekly', 'weekly', 21, 12, midnight + 6 * DAY + 2 * HOUR), limit('five_hour', 'five_hour', 29, 0, t(17, 52)),
  ] },
] as AgentLimits[]).filter((l) => agents.includes(l.agent));
const SESSION_NAMES = ['range picker', 'usage table package', 'flake hunt', 'marks audit', 'board order join', 'windows proxy', 'release 4.1 notes', 'statistics package', 'site copy', 'limits probe'];
function spent(project: string | undefined, p: Period): UsageSpent[] {
  const mine = rowsIn({ days } as UsageView, p, project);
  const total = mine.reduce((n, r) => n + r.tokens.total, 0);
  return SESSION_NAMES.map((_, i) => {
    const agent = agents[i % agents.length]!, share = total * 0.14 * 0.78 ** i, first = at - (i * 19 + 3) * HOUR;
    return { agent, session: 'x' + i, terminal: null, worker: false, first, last: first + (5.2 - i * 0.45) * HOUR,
      tokens: tokens(share), main: tokens(share * 0.69), sub_agents: [{ id: 'a' + i, name: null, models: [], tokens: Math.round(share * 0.31) }], more_sub_agents: 0 };
  });
}
function view(p: Period, project?: string): UsageView {
  const shown = days.filter((d) => d.day >= p.from && d.day <= p.to);
  const hours: Record<string, number[]> = {};
  if (p.from === p.to) for (const a of agents) {
    const sumDay = shown.filter((d) => d.agent === a).reduce((n, r) => n + r.tokens.total, 0);
    hours[a] = Array.from({ length: 24 }, (_, h) => (t(h) > at ? 0 : Math.round(sumDay * Math.max(0, Math.sin(((h - 6) / 17) * Math.PI)) ** 2 / 7.6)));
  }
  // The service gives the sessions of the day or range asked for.
  const sessions: SessionRow[] = empty ? [] : spent(project, p).map((s, i) => ({
    agent: s.agent, session: s.session, terminal: null, folder: null, project: project ?? projects[i % projects.length]![0], models: [MODELS[s.agent]![0]![0]],
    first: s.first, last: s.last, tokens: s.tokens, sub_agents: tokens(s.tokens.total * 0.31), agent_cost_usd: null, known: 'measured', note: null, unread: 0,
    read: at, turns: [], more_turns: 0, waits: [], worker: false,
    ...(sparse || (scenario === 'novalue' && i === 3) ? {} : { value_usd: Math.round(s.tokens.total * RATE[s.agent]!) / 1e6 }),
  }));
  const shares = projects.map(([id]) => {
    const mine = shown.filter((d) => d.project === id);
    return { project: id, tokens: tokens(mine.reduce((n, r) => n + r.tokens.total, 0)), sub_agents: tokens(0), sessions: mine.length ? Math.round(mine.length * 1.7) : 0 };
  });
  return {
    period: p, days, sessions, read: at, reading: false, now: now as unknown as UsageNow[], limits, projects: shares,
    sources: agents.map((agent) => ({ agent, tokens: 'measured', turns: true, limits: 'measured', note: null, sub_agents: 'measured', short: false })),
    project: project ? ({ project, parts: [], lines: [], lines_known: 'measured', lines_note: null, lines_read: null, sessions: spent(project, p), more_sessions: 110, registry: false } as unknown as ProjectUsage) : null,
    instrument: { hours, previous: 0, earliest_month: '2025-12-01', areas: [], page_writes: 0, lines_incomplete: false },
  };
}
const names: Names = {
  project: (id) => (id === null ? 'Other folders' : PROJECTS.find((p) => p[0] === id)?.[1] ?? 'Removed project'),
  folder: (id) => PROJECTS.find((p) => p[0] === id)?.[2].replace(/^\/Users\/[^/]+/, '~'),
  session: (agent, session) => SESSION_NAMES[Number(session.slice(1))] ?? makerName(agent),
  live: (n) => ({ name: NAMES[n.session] ?? makerName(n.agent), model: MODELS[n.agent]?.[n.session === 's4' ? 1 : 0]?.[0] }),
};
function Gallery() {
  const start: Selection = scenario === 'week' ? { range: 'week', offset: 0 } : scenario === 'day' ? { range: 'day', offset: 0 }
    : scenario === 'range' ? { range: 'range', offset: 0, from: '2026-11-24', to: '2026-12-04' } : { range: 'month', offset: 0 };
  const [sel, request] = useState(start);
  const [picking, setPicking] = useState(scenario === 'range' || scenario === 'choosing');
  const [project, open] = useState<string | undefined>(scenario === 'project' ? 'p-align52' : undefined);
  const asked = askedOf(periodOf(sel, today), today);
  const totals = new Map<string, number>();
  for (const d of days) if (!project || d.project === project) totals.set(d.day, (totals.get(d.day) ?? 0) + d.tokens.total);
  // The check reads the figures it shows, to sum them itself.
  const reading = view(asked, project);
  (window as unknown as { reading: UsageView }).reading = reading;
  return (
    <main class="statistics" aria-label="Statistics">
      <Dashboard view={reading} sel={sel} request={request} picking={picking} setPicking={setPicking}
        today={today} zone={0} at={at} project={project} back={project ? () => open(undefined) : undefined} open={open} names={names} totals={totals} />
    </main>
  );
}
// Exercise the real panel with a full month and a long list, leaving the app's
// eight sessions and "more" policy alone.
function LongUsage() {
  const [group, choose] = useState<Group>('day');
  const period = { from: '2026-11-01', to: '2026-11-30' };
  const reading = view(period);
  const sessions = reading.sessions;
  reading.sessions = Array.from({ length: 400 }, (_, i) => {
    const s = sessions[i % sessions.length]!, first = Date.parse(period.to) - i * HOUR;
    const total = 18_000_000 - i * 31_303;
    return { ...s, session: 'x' + i, first, last: first + 20 * MINUTE, tokens: tokens(total), sub_agents: tokens(total / 4) };
  });
  const rows = usageRows(reading, period, group, today, names, undefined, reading.sessions.length);
  return (
    <main class="statistics"><div class="st-tab"><div class="st-pg">
      <UsagePanel scope="november" rows={rows} group={group} groups={groupsOf(reading, period)} choose={choose} zone={0} />
    </div></div></main>
  );
}

// Count component calls, including children of the slot, and rows diffed even
// when shouldComponentUpdate passed them over.
const emptyCounts = () => ({ rows: [] as string[], diffed: 0, table: 0, slot: 0, detail: 0, inside: 0, other: 0 });
let drawn = emptyCounts(), slot: VNode | null = null;
const hooks = options as typeof options & { __r?: (v: VNode) => void };
const before = hooks.__r, after = options.diffed;
hooks.__r = (v) => {
  const type: unknown = v.type;
  if (type === UsageSlot) { slot = v; drawn.slot++; }
  else if (type === Detail) drawn.detail++;
  else if (type === UsageGroup) drawn.rows.push((v.props as unknown as { r: { key: string } }).r.key);
  else if (type === UsagePanel) drawn.table++;
  else if (slot) drawn.inside++;
  else drawn.other++;
  before?.(v);
};
options.diffed = (v) => {
  if (v === slot) slot = null;
  if ((v.type as unknown) === UsageGroup) drawn.diffed++;
  after?.(v);
};
(window as unknown as { drawn: () => typeof drawn }).drawn = () => {
  const now = drawn;
  drawn = emptyCounts();
  return now;
};
render(scenario === 'long' ? <LongUsage /> : <Gallery />, document.body);
