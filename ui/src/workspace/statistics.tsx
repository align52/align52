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
import {
  asOne, countedIn, dayTotals, farProject, joinViews, leftOut, projectOf, projectView, shownView, wholeAnswers, type Linked,
} from './statistics-join.ts';
import { membership } from './project-members.ts';
import { sessionOf, thoughtOf } from './model.ts';
import {
  MINUTE, askedOf, dayOf, homePath, makerName, monthOf, periodOf, type NowRow, type Selection,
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
  // The machine the window is on is part of the question: another machine's core is asked anew.
  const ask = JSON.stringify([records.activeTarget, project ?? null, from ?? null, to ?? null, day ?? null]);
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

/** The projects the person linked in Project environments (the same repository on more than one machine), as the
 *  joined figures hold their ids: this machine's first, so a linked project is named and opened as this machine's. */
function linkedProjects(): Linked {
  return membership.projects.map((g) => {
    const ids = g.members.map((m) => (m.target === records.activeTarget ? m.project_id : farProject(m.target, m.project_id)));
    return [...ids.filter((id) => !projectOf(id).key), ...ids.filter((id) => projectOf(id).key)];
  }).filter((ids) => ids.length > 1);
}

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
  // This core is asked for its own project only: a far machine's project is read from that machine's figures.
  const own = farOpened ? undefined : project;
  const reading = useUsageView(own, asked.from, asked.to, true, day);
  // A project's view reads this core over all its projects as well: the share of all projects and the rule that counts
  // a shared history folder once need every machine's whole period, as the page over all projects has it.
  const full = useUsageView(undefined, asked.from, asked.to, own !== undefined, day);
  const whole = own === undefined ? reading.view : full.view;
  // Every other online machine's figures for the same period, joined with this core's as they arrive; their limits go
  // to the Limits panel, joined there by account. A project's view joins them too; its own figures are its own
  // machines' (statistics-join.ts leftOut).
  const farOn = serves('usage.read');
  const notice = records.glance?.usage ?? 0;
  const farViews = useFarViews(farOn, notice, { from: asked.from, to: asked.to, day: day ?? null });
  const machinesOf = (answers: FarAnswer[]) => answers.flatMap((a) => (a.view ? [{ key: a.target, name: a.name, view: a.view }] : []));
  // Projects the person linked in Project environments count as one; a project's view counts the machines of its own.
  const linked = linkedProjects(), links = JSON.stringify(linked);
  const ids = project === undefined ? undefined : linked.find((g) => g[0] === project) ?? [project];
  // The other machines that hold the project are asked for it as well, as their own window asks for its project page:
  // its hours and its own view are theirs.
  const members: Record<string, string> = Object.fromEntries((ids ?? []).map(projectOf).filter((p) => p.key).map((p) => [p.key, p.id]));
  const holding = Object.keys(members).length > 0;
  const farHeld = useFarViews(farOn && holding, notice, { from: asked.from, to: asked.to, day: day ?? null, projects: members });
  const earliest = [whole, ...farViews.answers.map((a) => a.view)].map((v) => v?.instrument?.earliest_month).filter((e): e is string => !!e).sort()[0];
  const ranged = picking || sel.range === 'range';
  const end = sel.range === 'range' && sel.to ? (period.to < today ? period.to : today) : today;
  const [m1, m2] = [monthOf(end, -1), monthOf(end)];
  const on1 = ranged && !!earliest && m1.from >= earliest, on2 = ranged && (!earliest || m2.from >= earliest);
  // The calendar's days are every project's, so its months are asked over all projects, of this core and of every
  // other online machine, and its day bars joined as the total is.
  const c1 = useUsageView(undefined, m1.from, m1.to, on1);
  const c2 = useUsageView(undefined, m2.from, m2.to, on2);
  const f1 = useFarViews(farOn && on1, notice, { from: m1.from, to: m1.to, day: null });
  const f2 = useFarViews(farOn && on2, notice, { from: m2.from, to: m2.to, day: null });
  // One truth per machine: a far machine counts in this view only when every question the view put to it has its
  // answer; otherwise it is left out whole, of the total and of the bars, and named beside the total.
  const lists = [farViews, ...(holding ? [farHeld] : []), ...(on1 ? [f1] : []), ...(on2 ? [f2] : [])];
  const counts = wholeAnswers(lists), countKey = [...counts].sort().join('\n');
  const countedOf = (answers: FarAnswer[]) => machinesOf(answers.filter((a) => counts.has(a.target)));
  const parts = useMemo(() => [
    ...(own !== undefined && reading.view ? [{ key: '', name: hereName(), view: reading.view }] : []), ...countedOf(farHeld.answers),
  ], [own, reading.view, farHeld.answers, countKey]);
  const joined = useMemo(() => {
    if (!whole || (own !== undefined && !reading.view)) return undefined;
    const j = joinViews({ key: '', name: hereName(), view: whole }, countedOf(farViews.answers));
    return ids ? { ...j, view: projectView(j.view, parts, ids[0]!, j.left) } : j;
  }, [whole, parts, farViews.answers, countKey, project, links]);
  // The machines with figures, when more than one has: over all projects, or in this project.
  const counted = joined && (ids ? countedIn(joined, ids) : joined.counted);
  const machines = counted && counted.length > 1 ? counted : undefined;
  const alone = machines?.find((m) => m.key === machine);
  const view = useMemo(() => {
    if (!joined) return undefined;
    const one = alone && whole && shownView({ key: '', name: hereName(), view: whole }, countedOf(farViews.answers), alone.key);
    return asOne(one && ids ? projectView(one, parts.filter((p) => p.key === alone!.key), ids[0]!) : one || joined.view, linked);
  }, [joined, alone?.key, links]);
  const far = useMemo(() => farViews.answers.flatMap((a) => (a.view?.limits ?? []).map((l): Placed => ({ ...l, from: a.name }))), [farViews.answers]);
  const totals = useMemo(() => dayTotals([
    { here: c1.view && { key: '', name: hereName(), view: c1.view }, far: countedOf(f1.answers), ...m1 },
    { here: c2.view && { key: '', name: hereName(), view: c2.view }, far: countedOf(f2.answers), ...m2 },
  ], project, alone?.key, linked), [c1.view, c2.view, f1.answers, f2.answers, countKey, project, m1.from, m2.from, alone?.key, links]);
  // What the figures leave out: only where it is so, and never while one machine is looked at alone.
  const note = alone || !joined ? undefined : leftOut(joined, farViews.offline, lists.map((l) => l.answers), ids);  const live = view?.now.some((n) => n.state === 'working' || n.state === 'waiting');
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
