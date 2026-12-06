import { useMemo } from 'preact/hooks';
import type { UsageView } from '../../../core/proto/protocol.ts';
import { Key } from '../kit/key.tsx';
import { Areas, History, Limits, PeriodFigure, Sessions, Shares, Today } from './statistics-panels.tsx';
import { monthName, monthPeriod, rangeData, type Range } from './statistics-data.ts';
import { periodWords } from './statistics-read.ts';
import './statistics.css';

export type Selection = { range: Range; offset: number };
export function RangeKeys({
  selection,
  change,
  today,
  earliest,
}: {
  selection: Selection;
  change: (s: Selection) => void;
  today: string;
  earliest?: string;
}) {
  const { range, offset } = selection,
    month = monthPeriod(today, offset);
  return (
    <div class="stat-controls">
      <div class="stat-dates">
        {range === 'month'
          ? monthName(month.from)
          : range === 'day'
            ? periodWords({ from: today, to: today })
            : 'Last seven days'}
      </div>
      {range === 'month' && (
        <div class="kit-view-switch stat-month-keys" role="group" aria-label="Choose month">
          <Key
            disabled={earliest !== undefined && month.from <= earliest}
            onClick={() => change({ range, offset: offset - 1 })}
          >
            Previous month
          </Key>
          <Key disabled={!offset} onClick={() => change({ range, offset: offset + 1 })}>
            Next month
          </Key>
          <Key disabled={!offset} onClick={() => change({ range, offset: 0 })}>
            Back to now
          </Key>
        </div>
      )}
      <div class="kit-view-switch" role="group" aria-label="Statistics range">
        {(['day', 'week', 'month'] as const).map((r) => (
          <Key
            key={r}
            rank={range === r ? 'ordinary' : 'quiet'}
            aria-pressed={range === r}
            onClick={() => change({ range: r, offset: 0 })}
          >
            {'Show ' + r}
          </Key>
        ))}
      </div>
    </div>
  );
}
export function Dashboard({
  week,
  view,
  zone,
  at,
  selection,
  project,
}: {
  week: UsageView;
  view: UsageView;
  zone: number;
  at: number;
  selection: Selection;
  project?: string;
}) {
  const weekly = useMemo(() => rangeData(week, 'week', zone, project), [week, zone, project]);
  const data = useMemo(
    () => (view === week ? weekly : rangeData(view, selection.range, zone, project)),
    [view, week, weekly, selection.range, zone, project],
  );
  const isMonth = selection.range === 'month',
    headline = isMonth ? view : week;
  // Highlight the existing ink without rebuilding a chart on pointer movement.
  const inspect = (root: HTMLElement, target: EventTarget | null) => {
    root.dataset.focus =
      target instanceof Element ? (target.closest<HTMLElement>('[data-agent]')?.dataset.agent ?? '') : '';
  };
  return (
    <div
      class="stat-dashboard"
      onPointerOver={(e) => inspect(e.currentTarget, e.target)}
      onPointerLeave={(e) => inspect(e.currentTarget, null)}
      onFocusIn={(e) => inspect(e.currentTarget, e.target)}
      onFocusOut={(e) => inspect(e.currentTarget, e.relatedTarget)}
    >
      <div class="stat-band stat-headlines">
        <Today days={weekly.days} zone={zone} at={at} />
        <PeriodFigure
          view={headline}
          data={isMonth ? data : weekly}
          month={isMonth}
          current={!selection.offset}
          project={project}
        />
        <Limits view={week} agents={weekly.agents} at={at} zone={zone} />
      </div>
      <History key={selection.range + view.period.from} data={data} range={selection.range} at={at} zone={zone} />
      <div class="stat-band stat-breakdowns">
        <Shares data={data} />
        <Areas view={view} />
        <Areas view={view} lines />
      </div>
      <Sessions view={week} at={at} zone={zone} project={project} />
    </div>
  );
}
