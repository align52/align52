import '../../kit/kit.css';
import '../../tokens.css';
import '../../parts.css';
import '../../draw/draw.css';
import '../../craft/craft.css';
import './gallery.css';
import { render } from 'preact';
import { useState } from 'preact/hooks';
import type { UsageView, UsagePeriod, UsageSession, UsageSource } from '../../../../core/proto/protocol.ts';
import { Dashboard, RangeKeys, type Selection } from '../statistics-dashboard.tsx';
import { monthPeriod, sum } from '../statistics-data.ts';
import { DAY, HOUR, periodDays } from '../statistics-read.ts';

// Invented readings for layout review. No fixture reads a provider or a project.
const today = '2028-03-19',
  midnight = Date.parse(today + 'T00:00Z'),
  at = midnight + (16 * HOUR + 40 * 60_000);
const ids = ['claude', 'codex', 'agy', 'opencode', 'pi'];
const params = new URLSearchParams(location.search),
  scenario = params.get('case') ?? 'week';
const makers = scenario === 'one' ? ['codex'] : ids;
const T = (total: number) => ({
  input: total,
  output: null,
  reasoning: null,
  cache_write: null,
  cache_read: null,
  total,
});
function values(day: string, agent: string) {
  const d = Date.parse(day + 'T00:00Z') / DAY,
    k = ids.indexOf(agent);
  return Array.from({ length: 24 }, (_, h) => {
    if (scenario === 'empty' || d * DAY + h * HOUR > at || (scenario === 'large' && k > 1)) return 0;
    const wave = Math.max(0, Math.sin(((h - 4 - (k % 2)) / 19) * Math.PI));
    const peaks = Math.max(0.08, Math.sin((h + (d % 6)) * 0.8 + k) ** 2);
    return Math.round(
      wave ** 2 *
        (0.18 + 0.82 * peaks) *
        (0.48 + 0.52 * Math.cos(d * 0.8 + k) ** 2) *
        [9, 6, 3, 1.5, 1][k]! *
        (scenario === 'large' ? 48e6 : 9e6),
    );
  });
}
function fixture(period: UsagePeriod): UsageView {
  const dates = periodDays(period),
    hours = Object.fromEntries(makers.map((a) => [a, dates.flatMap((d) => values(d, a))]));
  const days = dates.flatMap((day) =>
    makers.map((agent) => {
      const total = sum(values(day, agent));
      return {
        day,
        agent,
        model: null,
        project: 'sample',
        tokens: T(total),
        sub_agents: T(Math.floor(total * 0.53)),
        known: 'measured' as const,
      };
    }),
  );
  const sessions: UsageSession[] = dates.filter(day => day <= today && scenario !== 'empty').flatMap(day =>
    makers.flatMap((agent, k) =>
      Array.from({ length: k < 2 ? 2 : 1 }, (_, i) => {
        const start = Date.parse(day + 'T00:00Z') + (6.5 + k * 0.65 + i * 1.1) * HOUR,
          id = day + '/' + agent + i;
        const turns = [0, 2.4, 5.1].map((gap, j) => {
          const time = start + gap * HOUR;
          return {
            time,
            end: time + (1.5 - 0.14 * j) * HOUR,
            model: null,
            sub_agent: false,
            tokens: T(Math.round(sum(values(day, agent)) / ((k < 2 ? 2 : 1) * 3))),
            writes: [{ time: time + 0.5 * HOUR, part: 'interface', joined: 'session' as const }],
          };
        });
        return {
          agent,
          session: id,
          terminal: null,
          folder: null,
          project: 'sample',
          models: [],
          first: start,
          last: turns[2]!.end,
          tokens: T(sum(turns.map((t) => t.tokens.total))),
          sub_agents: T(0),
          known: 'measured',
          agent_cost_usd: null,
          note: null,
          unread: 0,
          read: at,
          turns,
          more_turns: 0,
          worker: false,
          waits: i === 0 ? [{ start: turns[0]!.end, end: turns[1]!.time, source: 'question' }] : [],
        };
      }),
    )
  );
  const sources: UsageSource[] = makers.map((a) => ({
    agent: a,
    tokens: 'measured',
    turns: true,
    limits: 'unknown',
    note: null,
    sub_agents: a === 'claude' || a === 'codex' ? 'measured' : 'unknown',
    short: false,
  }));
  const total = sum(days.map((d) => d.tokens.total));
  const previousDates = dates.length > 7
    ? periodDays(monthPeriod(period.from, -1))
    : dates.map(day => new Date(Date.parse(day + 'T00:00Z') - dates.length * DAY).toISOString().slice(0, 10));
  const previous = sum(previousDates.flatMap(day => makers.map(agent => sum(values(day, agent)))));
  const names = scenario === 'large' ? [null] : ['interface', 'storage', 'training', null];
  const areas = names.map((name, i) => {
    const by_agent = Object.fromEntries(
      makers.map((a, k) => [a, sum(hours[a]!) * (names.length === 1 ? 1 : [0.46, 0.29, 0.19, 0.06][(i + k) % 4]!)]),
    );
    return {
      name,
      by_agent,
      added: Math.round(sum(Object.values(by_agent)) / 310000),
      removed: Math.round(sum(Object.values(by_agent)) / 830000),
      commits: total ? i + 2 : 0,
    };
  });
  return {
    period,
    days,
    sessions,
    sources,
    read: at,
    reading: false,
    now: sessions
      .filter((s) => s.session === today + '/claude0' || s.session === today + '/codex0')
      .map((s) => ({
        agent: s.agent,
        session: s.session,
        agent_session: s.session,
        project: 'sample',
        terminal: null,
        state: 'working',
        since: s.turns[2]!.time,
        tokens: s.tokens.total,
        tokens_at: at,
        worker: false,
      })),
    project: null,
    projects: [{ project: 'sample', tokens: T(total), sub_agents: T(0), sessions: sessions.length }],
    limits: makers.map((agent, k) => ({
      agent,
      limited: k < 3,
      plan: null,
      reading: false,
      provider: null,
      windows:
        k < 3
          ? (['five_hour', 'weekly'] as const).map((kind, i) => ({
              kind,
              name: kind,
              source: 'rollout',
              read: at - 6 * 60000,
              state: { state: 'used', percent: ([67, 42, 29][k] ?? 34) - i * 8, resets: at + (i ? 56 : 2) * HOUR },
            }))
          : [],
    })),
    instrument: {
      hours,
      previous,
      earliest_month: '2027-03-01',
      areas,
      page_writes: sum(sessions.flatMap(s => s.turns.map(t => t.writes.length))),
      lines_incomplete: false,
    },
  };
}
function Gallery() {
  const [selection, change] = useState<Selection>({
    range: scenario === 'month' ? 'month' : scenario === 'day' ? 'day' : 'week',
    offset: 0,
  });
  const week = fixture({ from: '2028-03-13', to: today });
  const view =
    selection.range === 'week'
      ? week
      : fixture(selection.range === 'month' ? monthPeriod(today, selection.offset) : { from: today, to: today });
  return (
    <main class="statistics">
      <div class="stat-page">
        <RangeKeys selection={selection} change={change} today={today} earliest={week.instrument!.earliest_month} />
        <Dashboard selection={selection} week={week} view={view} at={at} zone={0} project="sample" />
      </div>
    </main>
  );
}
render(<Gallery />, document.body);
