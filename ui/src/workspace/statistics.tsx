import { useEffect, useRef, useState } from 'preact/hooks';
import type { UsageView } from '../../../core/proto/protocol.ts';
import { call, records, serves } from '../page.ts';
import { Failed, Loading } from '../signs/index.tsx';
import { Key } from '../kit/index.ts';
import { Dashboard, RangeKeys, type Selection } from './statistics-dashboard.tsx';
import { monthPeriod } from './statistics-data.ts';
import { MINUTE } from './statistics-read.ts';

export function StatisticsIcon() {
  return (
    <svg class="i" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.25 12.75V8M8 12.75V3.25M12.75 12.75v-6.5M1.75 12.75h12.5" />
    </svg>
  );
}

function useUsageView(project?: string, from?: string, to?: string, enabled = true) {
  const [got, set] = useState<{
    view?: UsageView;
    zone: number;
    error?: string;
    project?: string;
    from?: string;
    to?: string;
  }>({ zone: 0 });
  const [attempt, again] = useState(0);
  const asked = useRef(false);
  const notice = records.glance?.usage ?? 0;
  useEffect(() => {
    if (!enabled || !serves('usage.read')) return;
    let here = true;
    const zone = -new Date().getTimezoneOffset();
    const ask = (refresh: boolean) =>
      call('usage.read', { day: null, zone, refresh, project: project ?? null, from: from ?? null, to: to ?? null });
    void ask(false).then(
      (view) => {
        if (!here) return;
        set({ view, zone, project, from, to });
        const oldest = Math.min(...view.limits.flatMap((l) => l.windows.map((w) => w.read)));
        if (!from && !asked.current && Number.isFinite(oldest) && Date.now() - oldest > 5 * MINUTE) {
          asked.current = true;
          void ask(true).then(
            (v) => here && set({ view: v, zone, project, from, to }),
            () => {},
          );
        }
      },
      (e) => {
        if (!here) return;
        const error = String(e instanceof Error ? e.message : e).replace(/^Error:\s*/, '');
        set((previous) =>
          previous.project === project && previous.from === from && previous.to === to
            ? { ...previous, error }
            : { project, zone, error, from, to },
        );
      },
    );
    return () => {
      here = false;
    };
  }, [project, notice, attempt, from, to, enabled]);
  return {
    view: got.project === project && got.from === from && got.to === to ? got.view : undefined,
    zone: got.zone,
    error: got.project === project && got.from === from && got.to === to ? got.error : undefined,
    retry: () => again((n) => n + 1),
  };
}

function ReadFailure({ error, retry }: { error: string; retry: () => void }) {
  return (
    <Failed>
      {error} <Key onClick={retry}>Read figures again</Key>
    </Failed>
  );
}

function StatisticsPage({ project }: { project?: string }) {
  const [selection, change] = useState<Selection>({ range: 'week', offset: 0 });
  const week = useUsageView(project),
    today = week.view?.period.to;
  const period =
    today && selection.range !== 'week'
      ? selection.range === 'month'
        ? monthPeriod(today, selection.offset)
        : { from: today, to: today }
      : undefined;
  const selected = useUsageView(project, period?.from, period?.to, !!period);
  const reading = period ? selected : week;
  const error = week.error ? week : reading;
  return (
    <section class="statistics" aria-label="Statistics">
      <div class="stat-page">
        {today && (
          <RangeKeys
            selection={selection}
            change={change}
            today={today}
            earliest={week.view?.instrument?.earliest_month}
          />
        )}
        {error.error && <ReadFailure error={error.error} retry={error.retry} />}
        {reading.view?.read != null && !reading.view.instrument ? (
          <Failed>Update the service to read dashboard figures.</Failed>
        ) : week.view?.read != null && reading.view?.read != null ? (
          <Dashboard
            week={week.view}
            view={reading.view}
            zone={week.zone}
            at={Date.now()}
            selection={selection}
            project={project}
          />
        ) : (
          !error.error && <Loading label="Reading the figures" />
        )}
      </div>
    </section>
  );
}
export const Statistics = () => <StatisticsPage />;
export const ProjectStatistics = ({ project }: { project: string }) => <StatisticsPage key={project} project={project} />;
