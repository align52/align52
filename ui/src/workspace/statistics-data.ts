import type { UsageView } from '../../../core/proto/protocol.ts';
import {
  HOUR,
  DAY,
  MINUTE,
  dayStartAt,
  dayLabel,
  perDay,
  periodDays,
  reportsSubAgents,
  STAT_MAKERS,
} from './statistics-read.ts';
export type Range = 'week' | 'day' | 'month';
export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const clock = (at: number, zone: number) => new Date(at + zone * MINUTE).toISOString().slice(11, 16);
export function monthPeriod(day: string, offset: number) {
  const d = new Date(day + 'T12:00:00Z');
  const iso = (delta: number, date: number) =>
    new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset + delta, date)).toISOString().slice(0, 10);
  return { from: iso(0, 1), to: iso(1, 0) };
}
export const monthName = (day: string) =>
  new Date(day + 'T12:00:00Z').toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export function rangeData(view: UsageView, range: Range, zone: number, project?: string) {
  const days = perDay(view, project).days;
  const rows = view.days.filter(
    (d) => d.day >= view.period.from && d.day <= view.period.to && (!project || d.project === project),
  );
  const ids = new Set([
    ...view.sources.map((s) => s.agent),
    ...rows.map((r) => r.agent),
    ...view.limits.map((l) => l.agent),
  ]);
  const agents = Object.keys(STAT_MAKERS)
    .filter((id) => ids.has(id))
    .map((agent) => {
      const mine = rows.filter((r) => r.agent === agent);
      return {
        agent,
        short: view.sources.some((s) => s.agent === agent && s.short),
        value: sum(mine.map((r) => r.tokens.total)),
        sub: reportsSubAgents(view, agent) ? sum(mine.map((r) => r.sub_agents.total)) : null,
      };
    });
  const start = dayStartAt(view.period.from, zone);
  const daily = range === 'month',
    length = periodDays(view.period).length * (daily ? 1 : 24);
  const series = Array.from({ length }, (_, i) => {
    const at = start + i * (daily ? DAY : HOUR),
      day = days[daily ? i : Math.floor(i / 24)]!;
    const bands = agents.map(({ agent }) => ({
      agent,
      value: daily
        ? (day.parts.find((p) => p.agent === agent)?.tokens ?? 0)
        : (view.instrument?.hours[agent]?.[i] ?? 0),
    }));
    return {
      at,
      label: dayLabel(day.day) + (daily ? '' : ' ' + clock(at, zone)),
      bands,
      total: sum(bands.map((b) => b.value)),
    };
  });
  return { days, agents, series, total: sum(agents.map((a) => a.value)) };
}
