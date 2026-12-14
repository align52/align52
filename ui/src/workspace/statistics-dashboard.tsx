import { Key as ActionKey } from '../kit/key.tsx';
// The Statistics tab in direction A “Instrument”: the period bar, then Total, Running now, Limits, Tokens over time, Usage
// and Projects; a project's view puts its Agents beside Running now and leads back to all projects.
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ProjectId, UsageNow, UsageView } from '../../../core/proto/protocol.ts';
import {
  AgentsPanel, Chevron, LimitsPanel, ProjectsPanel, RunningPanel, TokensPanel, TotalPanel, UsagePanel, type RunLane,
} from './statistics-panels.tsx';
import { lanes } from './statistics-read.ts';
import {
  BACK, askedOf, canStep, chooseSpan, columnsOf, dayStart, exact, groupsOf, isNow, laneBlocks, monthGrid, monthOf, nowTokens,
  pct, periodName, periodOf, projectRows, spanWords, totalOf, usageRows, type Group, type NowRow, type Period, type Range,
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
export type MachinePick = { machines: { key: string; name: string }[]; machine?: string; pick: (key?: string) => void };

export function PeriodBar({ sel, picking, change, today, earliest, project, back, machines }: {
  sel: Selection; picking: boolean; change: (s: Selection, picking?: boolean) => void; today: string; earliest?: string;
  project?: { name: string; folder?: string }; back?: () => void; machines?: MachinePick;
}) {
  const p = periodOf(sel, today);
  const step = (by: -1 | 1) => change({ ...sel, offset: sel.offset + by }, picking);
  const prev = canStep(sel, -1, today, earliest), next = canStep(sel, 1, today, earliest);
  const ranged = picking || sel.range === 'range';
  return (
    <div class={'st-hd' + (project ? ' pjv' : '')}>
      {back && <ActionKey type="button" class="st-k st-back" onClick={back}><Chevron back />All projects</ActionKey>}
      {project && <span class="st-pj"><b class="st-ell">{project.name}</b>{project.folder && <em class="st-ell">{project.folder}</em>}</span>}
      {project && <span class="st-br" />}
      {project && <span class="st-gap16" />}
      {/* The arrows stand together before the period's name, so a longer or shorter name never moves them under the
          pointer: a run of clicks on one arrow lands on it every time. */}
      <span class="st-nav">
        <ActionKey square type="button" class={'st-k st-ar' + (prev ? '' : ' off')} disabled={!prev} aria-label={'Previous ' + UNIT[sel.range]} onClick={() => step(-1)}><Chevron back /></ActionKey>
        <ActionKey square type="button" class={'st-k st-ar' + (next ? '' : ' off')} disabled={!next} aria-label={'Next ' + UNIT[sel.range]} onClick={() => step(1)}><Chevron /></ActionKey>
        <span class="st-pname">{periodName(sel, p)}</span>
        {!isNow(sel) && (sel.range !== 'range' || sel.from) && (
          <ActionKey rank="primary" type="button" class="st-k st-main" onClick={() => change({ range: sel.range === 'range' ? 'month' : sel.range, offset: 0 }, false)}>{BACK[sel.range]}</ActionKey>
        )}
      </span>
      <span class="st-sp" />
      {machines && (
        <span class="st-seg st-mach" role="group" aria-label="Machines">
          {[{ key: undefined, name: 'All machines' }, ...machines.machines].map((m) => {
            const on = machines.machine === m.key;
            return (
              <ActionKey rank={on ? 'ordinary' : 'quiet'} type="button" key={m.key ?? '*'} class={on ? 'on' : ''} aria-pressed={on}
                onClick={() => machines.pick(m.key)}>{m.name}</ActionKey>
            );
          })}
        </span>
      )}
      <span class="st-seg" role="group" aria-label="Period">
        {RANGES.map((r) => {
          const on = r === 'range' ? ranged : !ranged && sel.range === r;
          return (
            <ActionKey rank={on ? "ordinary" : "quiet"} type="button" key={r} class={on ? 'on' : ''} aria-pressed={on}
              onClick={() => (r === 'range' ? change(sel, true) : change({ range: r, offset: 0 }, false))}>{RANGE_WORDS[r]}</ActionKey>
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
export function RangeCalendar({ end, chosen, totals, today, earliest, choose }: {
  end: string; chosen?: Period; totals: Map<string, number>; today: string; earliest?: string; choose: (p: Period) => void;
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
  useEffect(() => {
    if (!anchor) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); reset(); } };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [anchor]);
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

/** Whether the Statistics were drawn in this window already: a closed window comes back as a new page. */
let drawn = false;

export function Dashboard({ view, sel, picking, change, today, zone, at, project, back, open, names, totals, far = [], note, machines, machine, pick }: {
  view: UsageView; sel: Selection; picking: boolean; change: (s: Selection, picking?: boolean) => void; today: string; zone: number; at: number;
  project?: ProjectId; back?: () => void; open?: (id: ProjectId) => void; names: Names; totals?: Map<string, number>;
  /** Other machines' limits (far-limits.ts), for the Limits panel, joined there by account. */
  far?: Placed[];
  /** What the total leaves out (statistics-join.ts uncountedWords), said beside it. */
  note?: string;
  /** The machines with figures, when more than one has, and the one looked at alone. */
  machines?: { key: string; name: string }[]; machine?: string; pick?: (key?: string) => void;
}) {
  const [group, setGroup] = useState<Group>('day');
  const earliest = view.instrument?.earliest_month;
  const period = periodOf(sel, today), asked = askedOf(period, today);
  const ranged = picking || sel.range === 'range';
  const total = useMemo(() => totalOf(view, asked, project), [view, asked.from, asked.to, project]);
  const all = useMemo(() => (project !== undefined ? totalOf(view, asked).total : 0), [view, asked.from, asked.to, project]);
  const running = useMemo(() => runLanes(view, today, zone, at, names, project), [view, at, project, today, zone, names]);
  const groups = groupsOf(view, asked, project), by = groups.includes(group) ? group : 'day';
  // The rows stay the same objects while their period does, so a row draws again only when its own figures change.
  const rows = useMemo(() => usageRows(view, asked, by, today, { project: names.project, session: names.session }, project),
    [view, asked.from, asked.to, by, today, project]);
  // The figures build up in full the first time the Statistics are drawn in this window; every later browse plays the
  // short build-up, and what is drawn already stays as it is.
  const place = [period.from, period.to, project ?? '', by, ranged].join(' ');
  const motion = useRef({ place, quick: drawn });
  if (motion.current.place !== place) motion.current = { place, quick: true };
  drawn = true;
  const columns = columnsOf(view, period, sel.range, today, zone, at, project);
  const shareWords = project !== undefined && all > 0 && total.total < all ? pct(total.total, all) : undefined;
  const words = spanWords({ from: asked.from, to: asked.to < today ? asked.to : today });
  const has = total.total > 0;
  const projects = useMemo(() => (project === undefined ? projectRows(view, asked) : undefined), [view, asked.from, asked.to, project]);
  const totalPanel = has && <TotalPanel total={total} words={words} share={shareWords} stacked={ranged} projects={projects} name={names.project} note={note} />;
  const runningPanel = running.length > 0 && <RunningPanel lanes={running} at={at} zone={zone} compact={project !== undefined} />;
  const tokensPanel = has && <TokensPanel columns={columns} agents={total.agents} hours={sel.range === 'day' && columns.length === 24} live={running.length > 0} />;
  const usagePanel = rows.length > 0 && <UsagePanel rows={rows} group={by} groups={groups} choose={setGroup} live={running.length > 0} zone={zone} />;
  return (
    <div class={'st-tab' + (motion.current.quick ? ' quick' : '')}>
      <PeriodBar sel={sel} picking={picking} change={change} today={today} earliest={earliest}
        project={project !== undefined ? { name: names.project(project), folder: names.folder(project) } : undefined} back={back}
        machines={machines && pick && project === undefined ? { machines, machine, pick } : undefined} />
      <div class="st-pg">
        {/* The Total keeps its place whether or not the days to choose from stand beside it. */}
        <div class={ranged ? 'st-rgrid' : 'st-rtop'}>
          {ranged && (
            <RangeCalendar end={sel.range === 'range' && sel.to ? period.to : today} chosen={sel.range === 'range' && sel.from ? period : undefined}
              totals={totals ?? new Map()} today={today} earliest={earliest} choose={(p) => change({ range: 'range', offset: 0, ...p }, true)} />
          )}
          {totalPanel}
        </div>
        {project !== undefined ? (
          (runningPanel || total.agents.length > 0) && <div class={'st-g75' + (runningPanel && has ? '' : ' one')}>{runningPanel}{has && <AgentsPanel total={total} />}</div>
        ) : runningPanel}
        {project === undefined && <LimitsPanel limits={byUse([...view.limits, ...far], total.agents)} at={at} zone={zone} running={new Set(running.map((l) => l.agent))} />}
        {project !== undefined ? <>{usagePanel}{tokensPanel}</> : <>{tokensPanel}{usagePanel}</>}
        {projects && open && <ProjectsPanel rows={projects} name={names.project} folder={names.folder} open={open} />}
      </div>
    </div>
  );
}

/** Agents' limits in the order of their tokens in the period, the most used first. */
function byUse<T extends { agent: string }>(rows: T[], agents: { agent: string }[]) {
  const at = (agent: string) => {
    const i = agents.findIndex((a) => a.agent === agent);
    return i < 0 ? agents.length : i;
  };
  return [...rows].sort((a, b) => at(a.agent) - at(b.agent));
}
/** The live sessions as lanes: working, waiting or starting; the rest have left the running list. */
export function runLanes(view: UsageView, today: string, zone: number, at: number, names: Names, project?: ProjectId): RunLane[] {
  const live = (view.now as unknown as NowRow[]).filter((n) => (n.state === 'working' || n.state === 'waiting' || n.state === 'starting') && (project === undefined || n.project === project));
  if (!live.length) return [];
  const turns = new Map(lanes(view.sessions, live as unknown as UsageNow[], new Map(), at, dayStart(today, zone)).lanes.map((l) => [l.key, l.blocks]));
  return live.map((n) => {
    const blocks = laneBlocks(n, n.agent_session ? turns.get(n.agent + ':' + n.agent_session) : undefined, at);
    const { name, model } = names.live(n);
    return {
      key: n.session, agent: n.agent, name, model, project: project === undefined ? names.project(n.project) : undefined,
      state: n.state as RunLane['state'], blocks, tokens: nowTokens(n), from: Math.min(blocks[0]?.start ?? n.since ?? at, n.since ?? at),
    };
  }).sort((a, b) => a.from - b.from);
}
