import { Key as ActionKey } from '../kit/key.tsx';
// The Statistics tab in direction A “Instrument”: the period bar, then Total, Running now, Limits, Tokens over time, Usage
// and Projects; a project's view puts its Agents beside Running now and leads back to all projects.
import type { RefObject } from 'preact';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { reveal } from '../kit/stat-motion.ts';
import type { ProjectId, UsageNow, UsageView } from '../../../core/proto/protocol.ts';
import {
  AgentsPanel, Chevron, LimitsPanel, ProjectsPanel, RunningPanel, TokensPanel, TotalPanel, UsagePanel,
} from './statistics-panels.tsx';
import { lanes } from './statistics-read.ts';
import {
  BACK, askedOf, canStep, chooseSpan, columnsOf, dayStart, exact, groupsOf, isNow, laneBlocks, monthGrid, monthOf, nowTokens,
  pct, periodName, periodOf, projectRows, retainRuns, sameSelection, spanWords, totalOf, usageRows, type Group, type NowRow, type Period, type Range, type RunLane,
  type Selection,
} from './statistics-usage.ts';
import './statistics.css';
import type { Placed } from './accounts.ts';

export type Names = {
  project: (id: ProjectId | null) => string;
  folder: (id: ProjectId) => string | undefined;
  session: (agent: string, session: string, terminal: string | null) => string;
  live: (n: NowRow) => { name: string; model?: string };
};
const RANGES: Range[] = ['day', 'week', 'month', 'range'];
const RANGE_WORDS: Record<Range, string> = { day: 'Day', week: 'Week', month: 'Month', range: 'Range' };
const UNIT: Record<Range, string> = { day: 'day', week: 'week', month: 'month', range: 'range' };

/** The machines with figures in the period, when more than one has: the figures are all of them together, or one alone. */
/** `none`: the machine has no figures in the shown period; it stays in the list, its name set back. */
export type MachinePick = { machines: { key: string; name: string; none?: boolean }[]; machine?: string; pick: (key?: string) => void };

type PeriodControls = { request: (s: Selection) => void; picking: boolean; setPicking: (open: boolean) => void };

export function PeriodBar({ sel, requested, loading, paired, picking, setPicking, request, today, earliest, project, back, machines }: PeriodControls & {
  sel: Selection; requested: Selection; loading: boolean; paired?: boolean; today: string; earliest?: string;
  project?: { name: string; folder?: string }; back?: () => void; machines?: MachinePick;
}) {
  const heading = periodName(sel, periodOf(sel, today));
  const destination = periodName(requested, periodOf(requested, today));
  const changing = !sameSelection(sel, requested);
  const short = requested.range === 'month'
    ? destination.slice(0, 3) + (destination.slice(-4) === today.slice(0, 4) ? '' : destination.slice(-5))
    : destination;
  const pending = changing ? short + ' pending' : loading ? 'Reading the figures' : '';
  const status = useRef<HTMLSpanElement>(null);
  const previous = useRef(heading);
  useLayoutEffect(() => {
    const changed = previous.current !== heading;
    previous.current = heading;
    if (changing) return reveal(status.current!, 'data-request', 'st-request');
    if (changed && paired) return reveal(status.current!, 'data-resolved', 'st-resolved');
  }, [heading, pending, changing]);
  const step = (by: -1 | 1) => request({ ...requested, offset: requested.offset + by });
  const select = (range: Range) => {
    if (range === 'range') return setPicking(!picking);
    request({ range, offset: 0 });
    setPicking(false);
  };
  const prev = canStep(requested, -1, today, earliest), next = canStep(requested, 1, today, earliest);
  return (
    <div class={'st-hd' + (project ? ' pjv' : '')}>
      {back && <ActionKey type="button" class="st-k st-back" onClick={back}><Chevron back />All projects</ActionKey>}
      {project && <span class="st-pj"><b class="st-ell">{project.name}</b>{project.folder && <em class="st-ell">{project.folder}</em>}</span>}
      {project && <span class="st-br" />}
      {project && <span class="st-gap16" />}
      {/* The arrows stand together before the period's name, so a longer or shorter name never moves them under the
          pointer: a run of clicks on one arrow lands on it every time. */}
      <span class="st-nav">
        <ActionKey square type="button" class={'st-k st-ar' + (prev ? '' : ' off')} disabled={!prev} aria-label={'Previous ' + UNIT[requested.range]} onClick={() => step(-1)}><Chevron back /></ActionKey>
        <ActionKey square type="button" class={'st-k st-ar' + (next ? '' : ' off')} disabled={!next} aria-label={'Next ' + UNIT[requested.range]} onClick={() => step(1)}><Chevron /></ActionKey>
        <span class="st-period">
          <span class="st-pname st-ell" title={heading}>{heading}</span>
          <span class="st-status" ref={status} role="status">
            {pending && <span class="st-pending st-ell" key={destination} title={pending}>
              {changing && <i aria-hidden="true" />}{pending}
            </span>}
            <span class="st-ready">✓ Both replies</span>
          </span>
        </span>
        {!isNow(requested) && (requested.range !== 'range' || requested.from) && (
          <ActionKey rank="primary" type="button" class="st-k st-main" onClick={() => select(requested.range === 'range' ? 'month' : requested.range)}>{BACK[requested.range]}</ActionKey>
        )}
      </span>
      <span class="st-sp" />
      {machines && (
        <span class="st-seg st-mach" role="group" aria-label="Machines">
          {[{ key: undefined, name: 'All machines', none: false }, ...machines.machines].map((m) => {
            const on = machines.machine === m.key;
            return (
              <ActionKey rank={on ? 'ordinary' : 'quiet'} type="button" key={m.key ?? '*'} class={(on ? 'on' : '') + (m.none ? ' none' : '')} aria-pressed={on}
                onClick={() => machines.pick(m.key)}>{m.name}</ActionKey>
            );
          })}
        </span>
      )}
      <span class="st-seg" role="group" aria-label="Period">
        {RANGES.map((r) => {
          const on = sel.range === r;
          return (
            <ActionKey rank={on ? "ordinary" : "quiet"} type="button" key={r} class={on ? 'on' : ''} aria-pressed={on}
              aria-expanded={r === 'range' ? picking : undefined}
              onClick={() => select(r)}>{RANGE_WORDS[r]}</ActionKey>
          );
        })}
      </span>
    </div>
  );
}

const F_MONTH = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
/** Two months of days, each with its own usage. The first click sets one end and the second the other, in either order,
 *  with the span drawn up to the day under the pointer between them; a drag over either month picks it in one go; Escape
 *  lets go of a first click. The chosen span is one band per week row with a cap at each end. */
export function RangeCalendar({ end, chosen, totals, today, earliest, choose, dismiss }: {
  end: string; chosen?: Period; totals: Map<string, number>; today: string; earliest?: string; choose: (p: Period) => void; dismiss: () => void;
}) {
  const [anchor, setAnchor] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  // A button held from one day to another is a drag; one let go on its own day is the first click.
  const drag = useRef<{ from: string; moved: boolean } | null>(null);
  const box = useRef<HTMLElement>(null);
  const months = [monthOf(end, -1).from, monthOf(end).from];
  const max = Math.max(1, ...totals.values());
  const live = anchor ? chooseSpan(anchor, hover ?? anchor, today, earliest) : chosen;
  const usable = (d: string) => d <= today && (!earliest || d >= earliest);
  const reset = () => { setAnchor(null); setHover(null); drag.current = null; };
  const commit = (a: string, b: string) => { choose(chooseSpan(a, b, today, earliest)); reset(); };
  useLayoutEffect(() => {
    const calendar = box.current!, header = calendar.closest('.st-tab')!.querySelector('.st-hd')!;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (anchor) reset();
      else {
        dismiss();
        header.querySelector<HTMLButtonElement>('[aria-expanded]')?.focus({ preventScroll: true });
      }
    };
    const outside = (e: Event) => {
      // Committing a span can unmount the clicked month before pointerdown
      // reaches document. Its original path still includes this calendar.
      const path = e.composedPath();
      if (!path.includes(calendar) && !path.includes(header)) dismiss();
    };
    document.addEventListener('keydown', key);
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [anchor, dismiss]);
  // The day under the pointer, found by place: a held button keeps the pointer's events on the calendar.
  const dayAt = (e: PointerEvent) => {
    const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLButtonElement>('[data-day]');
    return el && !el.disabled && box.current?.contains(el) ? el.dataset.day : undefined;
  };
  const pick = (d: string) => (anchor ? commit(anchor, d) : (setAnchor(d), setHover(d)));
  const down = (e: PointerEvent) => {
    const d = dayAt(e);
    if (!d || e.button !== 0) return;
    e.preventDefault();
    if (anchor) return commit(anchor, d);
    setAnchor(d); setHover(d);
    drag.current = { from: d, moved: false };
    box.current?.setPointerCapture?.(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!anchor) return;
    const d = dayAt(e);
    if (!d) return;
    if (d !== hover) setHover(d);
    if (drag.current && d !== drag.current.from) drag.current.moved = true;
  };
  const up = (e: PointerEvent) => {
    const held = drag.current;
    drag.current = null;
    if (held?.moved && anchor) commit(anchor, dayAt(e) ?? hover ?? anchor);
  };
  return (
    <section class={'st-pn st-cal' + (anchor ? ' choosing' : '')} aria-label="Choose a range" ref={box}
      onPointerDown={down} onPointerMove={move} onPointerUp={up}>
      <div class="st-mgs">
        {months.map((first) => {
          const grid = monthGrid(first), last = grid[grid.length - 1];
          return (
            <div class="st-mg" key={first}>
              <div class="st-mgh">{F_MONTH.format(Date.parse(first + 'T12:00:00Z'))}</div>
              <div class="st-wdh">{WEEKDAYS.map((w) => <span key={w}>{w}</span>)}</div>
              <div class="st-cds">
                {grid.map((d, i) => {
                  if (!d) return <span class="st-cd pad" key={'p' + i} />;
                  const total = totals.get(d) ?? 0;
                  const inside = !!live && d >= live.from && d <= live.to;
                  // The band rounds where the span or the row begins and ends; a month's first and last day end a row.
                  const cls = ['st-cd', total ? '' : 'none', inside ? 'in' : '', live && d === live.from ? 's' : '', live && d === live.to ? 'e' : '',
                    i % 7 === 0 || d === first ? 'rs' : '', i % 7 === 6 || d === last ? 're' : '', anchor && d === anchor ? 'a' : ''];
                  return (
                    <button type="button" key={d} data-day={d} disabled={!usable(d)} aria-pressed={inside}
                      class={cls.filter(Boolean).join(' ')} aria-label={d + (total ? ' ' + exact(total) : '')}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(d); } }}>
                      <em>{Number(d.slice(8))}</em>
                      {total > 0 && <i style={{ width: Math.max(4, Math.round((total / max) * 32)) + 'px' }} />}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** The page can get shorter while it is scrolled: a period with fewer rows, another grouping. It then keeps just enough
 *  room to hold its position, until that room is out of view. No other scrolling touches the layout. */
function useHeldPosition(tab: RefObject<HTMLDivElement | null>) {
  const view = tab.current?.closest<HTMLElement>('.statistics');
  // Where the page stands before this drawing changes it; a page pulled past its end counts as at its end.
  const top = view ? Math.min(view.scrollTop, view.scrollHeight - view.clientHeight) : 0;
  const release = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const el = tab.current!;
    if (!view?.clientHeight || (top <= 0 && !release.current)) return;
    const origin = () => view.getBoundingClientRect().top - view.scrollTop;
    const end = () => el.lastElementChild!.getBoundingClientRect().bottom - origin();
    const bottom = top + view.clientHeight;
    if (end() >= bottom - .5) return release.current?.();
    el.style.minHeight = bottom - (el.getBoundingClientRect().top - origin()) + 'px';
    if (view.scrollTop !== top) view.scrollTop = top;
    if (release.current) return;
    const passed = () => { if (view.scrollTop + view.clientHeight <= end()) release.current?.(); };
    view.addEventListener('scroll', passed, { passive: true });
    release.current = () => {
      view.removeEventListener('scroll', passed);
      el.style.minHeight = '';
      release.current = null;
    };
  });
  useLayoutEffect(() => () => release.current?.(), []);
}

/** Whether the Statistics were drawn in this window already: a closed window comes back as a new page. */
let drawn = false;

type DashboardProps = PeriodControls & {
  view?: UsageView; now?: UsageView['now']; sel: Selection; requested?: Selection; paired?: boolean; today: string; zone: number; at: number;
  project?: ProjectId; back?: () => void; open?: (id: ProjectId) => void; names: Names; totals?: Map<string, number>;
  /** Other machines' limits (far-limits.ts), for the Limits panel, joined there by account. */
  far?: Placed[];
  /** What the total leaves out (statistics-join.ts uncountedWords), said beside it. */
  note?: string;
  /** The machines with figures, when more than one has, and the one looked at alone. */
  machines?: { key: string; name: string; none?: boolean }[]; machine?: string; pick?: (key?: string) => void;
};

export function Dashboard(props: DashboardProps) {
  const { view, sel, requested = sel, picking, setPicking, request, today, project, back, names, totals, machines, machine, pick } = props;
  const [group, setGroup] = useState<Group>('day');
  const earliest = view?.instrument?.earliest_month;
  const period = periodOf(sel, today);
  const tab = useRef<HTMLDivElement>(null);
  useHeldPosition(tab);
  const first = useRef({ quick: drawn, sel, project, group, picking, machine }).current;
  const browsing = useRef(false);
  if (!sameSelection(requested, first.sel) || project !== first.project || group !== first.group || picking !== first.picking || machine !== first.machine)
    browsing.current = true;
  // Only the first complete reading builds up. A cancelled entrance (including Still)
  // is consumed too, so changing preferences cannot play it back.
  useLayoutEffect(() => {
    if (!view) return;
    drawn = true;
    if (!browsing.current) return reveal(tab.current!, 'data-enter', 'st-pxin');
  }, [!!view, browsing.current]);
  return (
    <div ref={tab} class={'st-tab' + (first.quick ? ' quick' : '') + (browsing.current ? ' browsing' : '')}>
      <PeriodBar sel={sel} requested={requested} loading={!view} paired={props.paired} picking={picking} setPicking={setPicking} request={request} today={today} earliest={earliest}
        project={project !== undefined ? { name: names.project(project), folder: names.folder(project) } : undefined} back={back}
        machines={machines && pick ? { machines, machine, pick } : undefined} />
      <div class="st-pg">
        {picking && (
          <RangeCalendar end={sel.range === 'range' && sel.to ? period.to : today} chosen={sel.range === 'range' && sel.from ? period : undefined}
            totals={totals ?? new Map()} today={today} earliest={earliest} choose={(p) => request({ range: 'range', offset: 0, ...p })}
            dismiss={() => setPicking(false)} />
        )}
        {view && <Panels {...props} view={view} group={group} setGroup={setGroup} />}
      </div>
    </div>
  );
}

function Panels({ view, now, sel, today, zone, at, project, open, names, far = [], note, machine, group, setGroup }:
  DashboardProps & { view: UsageView; group: Group; setGroup: (group: Group) => void }) {
  const period = periodOf(sel, today), asked = askedOf(period, today);
  const total = useMemo(() => totalOf(view, asked, project), [view, asked.from, asked.to, project]);
  const all = useMemo(() => (project !== undefined ? totalOf(view, asked).total : 0), [view, asked.from, asked.to, project]);
  const running = useMemo(() => runLanes(view, today, zone, at, names, project), [view, at, project, today, zone, names]);
  const scope = JSON.stringify([project, machine, sel.range, period.from, period.to]);
  const runs = useRef({ scope, lanes: running, at });
  const lanes = runs.current.scope === scope ? retainRuns(runs.current.lanes, running, view, runs.current.at) : running;
  runs.current = { scope, lanes, at };
  const groups = groupsOf(view, asked, project), by = groups.includes(group) ? group : 'day';
  // The rows stay the same objects while their period does, so a row draws again only when its own figures change.
  const rows = useMemo(() => usageRows(view, asked, by, today, { project: names.project, session: names.session }, project),
    [view, asked.from, asked.to, by, today, project]);
  // Limits describe now. Keep the service order and reuse the panel across identical readings.
  const limits = [...view.limits, ...far];
  const active = now ? now.filter(isRunning).map(n => n.agent) : running.map(l => l.agent);
  const limitsPanel = useMemo(() => <LimitsPanel limits={limits} at={at} zone={zone} running={new Set(active)} />,
    [JSON.stringify(limits), active.join(), Math.floor(at / 60000), zone]);
  const columns = columnsOf(view, period, sel.range, today, zone, at, project);
  const shareWords = project !== undefined && all > 0 && total.total < all ? pct(total.total, all) : undefined;
  const words = spanWords({ from: asked.from, to: asked.to < today ? asked.to : today });
  // Keep the priced half in an empty period when this source has supplied prices.
  const priced = useRef(false);
  if (total.value !== undefined) priced.current = true;
  const figures = !total.total && priced.current ? { ...total, value: 0 } : total;
  const projects = useMemo(() => (project === undefined ? projectRows(view, asked) : undefined), [view, asked.from, asked.to, project]);
  const totalPanel = <TotalPanel total={figures} words={words} share={shareWords} projects={projects} name={names.project} note={note} />;
  const slots = Math.max(active.length, lanes.length);
  const runningPanel = slots > 0 && <RunningPanel slots={slots} lanes={lanes} at={at} zone={zone} compact={project !== undefined} />;
  const tokensPanel = <TokensPanel columns={columns} agents={total.agents} hours={sel.range === 'day' && columns.length === 24} live={running.length > 0} />;
  const usagePanel = <UsagePanel scope={scope} rows={rows} group={by} groups={groups} choose={setGroup} zone={zone} />;
  return (
    <>
      {totalPanel}
      {project !== undefined ? (
        <div class={'st-g75' + (runningPanel ? '' : ' one')}>{runningPanel}<AgentsPanel total={total} /></div>
      ) : runningPanel}
      {project === undefined && limitsPanel}
      {tokensPanel}
      {usagePanel}
      {projects && open && <ProjectsPanel rows={projects} name={names.project} folder={names.folder} open={open} />}
    </>
  );
}

const isRunning = (n: { state: string }) => n.state === 'working' || n.state === 'waiting' || n.state === 'starting';

/** The live sessions as lanes: working, waiting or starting; the rest have left the running list. */
export function runLanes(view: UsageView, today: string, zone: number, at: number, names: Names, project?: ProjectId): RunLane[] {
  const live = (view.now as unknown as NowRow[]).filter((n) => isRunning(n) && (project === undefined || n.project === project));
  if (!live.length) return [];
  const turns = new Map(lanes(view.sessions, live as unknown as UsageNow[], new Map(), at, dayStart(today, zone)).lanes.map((l) => [l.key, l.blocks]));
  return live.map((n) => {
    const blocks = laneBlocks(n, n.agent_session ? turns.get(n.agent + ':' + n.agent_session) : undefined, at);
    const { name, model } = names.live(n);
    return {
      key: n.session, agent: n.agent, agentSession: n.agent_session, name, model, project: project === undefined ? names.project(n.project) : undefined,
      state: n.state as RunLane['state'], blocks, tokens: nowTokens(n), from: Math.min(blocks[0]?.start ?? n.since ?? at, n.since ?? at),
    };
  }).sort((a, b) => a.from - b.from);
}
