import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { UsageView } from '../../../core/proto/protocol.ts';
import { call, records, serves } from '../page.ts';
import { Failed, Loading } from '../signs/index.tsx';
import { Key } from '../kit/index.ts';
import { Dashboard, type Names } from './statistics-dashboard.tsx';
import { LOCAL_TARGET } from '../client.ts';
import type { Placed } from './accounts.ts';
import { envStore } from './environments.ts';
import { useFarViews, type FarAnswer } from './far-limits.ts';
import { joinViews, machineView, projectOf, uncountedWords } from './statistics-join.ts';
import { sessionOf, thoughtOf } from './model.ts';
import {
  MINUTE, askedOf, dayOf, homePath, makerName, monthOf, periodOf, rowsIn, type NowRow, type Selection,
} from './statistics-usage.ts';

export function StatisticsIcon() {
  return (
    <svg class="i" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.25 12.75V8M8 12.75V3.25M12.75 12.75v-6.5M1.75 12.75h12.5" />
    </svg>
  );
}

/** One `usage.read`, asked again whenever the service says the figures changed. While a new period is read the last
 *  one stays in view, so the figures change once, when the new ones arrive. */
export function useUsageView(project?: string, from?: string, to?: string, enabled = true, day?: string) {
  const [got, set] = useState<{ view?: UsageView; zone: number; error?: string; ask?: string }>({ zone: 0 });
  const [attempt, again] = useState(0);
  const asked = useRef(false);
  const notice = records.glance?.usage ?? 0;
  const ask = JSON.stringify([project ?? null, from ?? null, to ?? null, day ?? null]);
  useEffect(() => {
    if (!enabled || !serves('usage.read')) return;
    let here = true;
    const zone = -new Date().getTimezoneOffset();
    const read = (refresh: boolean) =>
      call('usage.read', { day: day ?? null, zone, refresh, project: project ?? null, from: from ?? null, to: to ?? null });
    void read(false).then(
      (view) => {
        if (!here) return;
        set({ view, zone, ask });
        const oldest = Math.min(...view.limits.flatMap((l) => l.windows.map((w) => w.read)));
        if (!asked.current && Number.isFinite(oldest) && Date.now() - oldest > 5 * MINUTE) {
          asked.current = true;
          void read(true).then((v) => here && set({ view: v, zone, ask }), () => {});
        }
      },
      (e) => {
        if (!here) return;
        const error = String(e instanceof Error ? e.message : e).replace(/^Error:\s*/, '');
        set((previous) => ({ ...previous, error, ask }));
      },
    );
    return () => {
      here = false;
    };
  }, [ask, notice, attempt, enabled]);
  return {
    view: enabled ? got.view : undefined,
    fresh: got.ask === ask,
    zone: got.zone,
    error: got.ask === ask ? got.error : undefined,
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

const firstLine = (text?: string) => text?.trim().split('\n', 1)[0] || undefined;
function names(view: UsageView | undefined, far: FarAnswer[] = []): Names {
  const sessions = [...records.sessions.values()];
  // A far machine's project is named by its own core's records, with the machine's name after it.
  const farName = (key: string) => far.find((a) => a.target === key)?.name ?? key;
  return {
    project: (id) => {
      if (id === null) return 'Other folders';
      const at = projectOf(id);
      if (!at.key) return records.projects.get(id)?.name ?? 'Removed project';
      return (records.forTarget(at.key).projects.get(at.id)?.name ?? 'Removed project') + ' on ' + farName(at.key);
    },
    folder: (id) => {
      const at = projectOf(id);
      const folder = (at.key ? records.forTarget(at.key) : records).projects.get(at.id)?.folder;
      return folder ? homePath(folder) : undefined;
    },
    session: (agent, session, terminal) => {
      const s = sessions.find((x) => x.agent === agent && x.resume === session) ?? (terminal ? sessionOf(terminal) : undefined);
      return s?.name || firstLine(thoughtOf(s)?.text) || (terminal ? records.terminals.get(terminal)?.title : undefined) || makerName(agent);
    },
    live: (n: NowRow) => {
      const s = records.sessions.get(n.session);
      const name = s?.name || firstLine(thoughtOf(s)?.text) || (n.terminal ? records.terminals.get(n.terminal)?.title : undefined) || makerName(n.agent);
      const model = s?.model || view?.sessions.find((x) => x.agent === n.agent && x.session === n.agent_session)?.models.at(-1);
      return { name, model: model || undefined };
    },
  };
}

/** What the window's own machine is called beside the others. */
const hereName = () =>
  records.activeTarget === LOCAL_TARGET ? 'This computer' : envStore.environments.find((e) => e.id === records.activeTarget)?.name ?? 'This machine';

function StatisticsPage({ project: fixed }: { project?: string }) {
  const [{ sel, picking }, set] = useState<{ sel: Selection; picking: boolean }>({ sel: { range: 'month', offset: 0 }, picking: false });
  const [opened, open] = useState<string | undefined>();
  const [machine, pick] = useState<string | undefined>();
  const project = fixed ?? opened;
  // A far machine's project is read from the joined figures: this core is asked for all of its own.
  const farOpened = opened !== undefined && projectOf(opened).key !== '';
  const [at, tick] = useState(() => Date.now());
  const zone = -new Date(at).getTimezoneOffset();
  const today = dayOf(at, zone);
  const period = periodOf(sel, today), asked = askedOf(period, today);
  const day = sel.range === 'day' ? asked.from : undefined;
  const reading = useUsageView(farOpened ? undefined : project, asked.from, asked.to, true, day);
  // Every other online machine's figures for the same period, joined with this core's as they arrive; their limits go
  // to the Limits panel, joined there by account.
  const farOn = fixed === undefined && (opened === undefined || farOpened) && serves('usage.read');
  const farViews = useFarViews(farOn, records.glance?.usage ?? 0, { from: asked.from, to: asked.to, day: day ?? null });
  const joined = useMemo(() => reading.view && joinViews({ key: '', name: hereName(), view: reading.view },
    farViews.answers.flatMap((a) => (a.view ? [{ key: a.target, name: a.name, view: a.view }] : []))), [reading.view, farViews.answers]);
  const machines = joined && joined.counted.length > 1 ? joined.counted : undefined;
  const alone = machines?.find((m) => m.key === machine);
  const view = useMemo(() => {
    if (!joined || !alone) return joined?.view;
    const v = alone.key ? farViews.answers.find((a) => a.target === alone.key)?.view : reading.view;
    return v ? machineView({ key: alone.key, name: alone.name, view: v }) : joined.view;
  }, [joined, alone?.key]);
  const far = useMemo(() => farViews.answers.flatMap((a) => (a.view?.limits ?? []).map((l): Placed => ({ ...l, from: a.name }))), [farViews.answers]);
  // What the total leaves out: only where it is so, and never while one machine is looked at alone.
  const note = alone ? undefined : uncountedWords([
    ...farViews.offline.map((name) => ({ name, why: 'offline' as const })),
    ...farViews.answers.flatMap((a) => (a.why ? [{ name: a.name, why: a.why }] : [])),
  ], joined?.unpriced ?? []);
  const earliest = view?.instrument?.earliest_month;
  const ranged = picking || sel.range === 'range';
  const end = sel.range === 'range' && sel.to ? (period.to < today ? period.to : today) : today;
  const [m1, m2] = [monthOf(end, -1), monthOf(end)];
  const c1 = useUsageView(project, m1.from, m1.to, ranged && !!earliest && m1.from >= earliest);
  const c2 = useUsageView(project, m2.from, m2.to, ranged && (!earliest || m2.from >= earliest));
  const totals = useMemo(() => {
    const out = new Map<string, number>();
    for (const [v, m] of [[c1.view, m1], [c2.view, m2]] as const)
      if (v) for (const r of rowsIn(v, m, project)) out.set(r.day, (out.get(r.day) ?? 0) + r.tokens.total);
    return out;
  }, [c1.view, c2.view, project, m1.from, m2.from]);
  const live = view?.now.some((n) => n.state === 'working' || n.state === 'waiting');
  // Running lanes reach to now: the clock moves while a session runs, and a new reading brings it to now.
  useEffect(() => tick(Date.now()), [view]);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => tick(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [live]);
  const change = (s: Selection, p = false) => set({ sel: s, picking: p });
  return (
    <section class="statistics" aria-label="Statistics">
      {reading.error && <ReadFailure error={reading.error} retry={reading.retry} />}
      {view?.read != null && !view.instrument ? (
        <Failed>Update the service to read dashboard figures.</Failed>
      ) : view ? (
        <Dashboard view={view} sel={sel} picking={picking} change={change} today={today} zone={reading.zone} at={at}
          project={project} back={fixed === undefined && opened !== undefined ? () => open(undefined) : undefined}
          open={fixed === undefined ? open : undefined} names={names(view, farViews.answers)} totals={totals} far={far}
          note={note} machines={machines} machine={alone?.key} pick={pick} />
      ) : (
        !reading.error && <Loading label="Reading the figures" />
      )}
    </section>
  );
}
export const Statistics = () => <StatisticsPage />;
export const ProjectStatistics = ({ project }: { project: string }) => <StatisticsPage key={project} project={project} />;
