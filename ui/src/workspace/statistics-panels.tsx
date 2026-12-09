import { CELL, weave } from '../kit/dither.ts';
import { useState, useCallback } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { UsageView } from '../../../core/proto/protocol.ts';
import { RowSurface } from '../kit/rows.tsx';
import { Mark } from '../kit/mark.tsx';
import { Bar, Numeral, Raster, type Print } from '../kit/stat-raster.tsx';
import {
  count,
  dayLabel,
  dayStartAt,
  HOUR,
  lanes,
  makerName,
  meters,
  percent,
  periodWords,
  share,
  tokens,
} from './statistics-read.ts';
import {
  clock,
  historyBucketAt,
  historyMask,
  historySpan,
  monthName,
  rangeData,
  sum,
  type Range,
} from './statistics-data.ts';

type Data = ReturnType<typeof rangeData>;
const name = (id: string) => makerName(id) ?? id;
const ratio = (value: number, total: number) => share(value, total) || '—';
const pct = (value: number | null, total: number) => (value === null ? 'unknown' : ratio(value, total));
export const Agent = ({ id }: { id: string }) => (
  <span class="stat-agent">
    <Mark maker={id} size={15} />
    {name(id)}
  </span>
);
export function Panel({
  title,
  idle = '',
  legend,
  children,
  className = '',
}: {
  title: string;
  idle?: string;
  legend?: ComponentChildren;
  children: ComponentChildren;
  className?: string;
}) {
  const [reading, read] = useState('');
  const inspect = (target: EventTarget | null) =>
    read(target instanceof Element ? (target.closest<HTMLElement>('[data-read]')?.dataset.read ?? '') : '');
  return (
    <section
      class={'craft-surface stat-panel ' + className}
      aria-label={title}
      onPointerMove={(e) => inspect(e.target)}
      onPointerLeave={() => read('')}
      onFocusIn={(e) => inspect(e.target)}
      onFocusOut={(e) => inspect(e.relatedTarget)}
    >
      <header class="stat-panel-head">
        <h3>{title}</h3>
        {legend}
        <output class="stat-reading">{reading || idle}</output>
      </header>
      {children}
    </section>
  );
}
export function Today({ days, zone, at }: { days: Data['days']; zone: number; at: number }) {
  const today = days.at(-1)!;
  const peak = days.reduce((a, b) => (a.total > b.total ? a : b)),
    average = sum(days.map((d) => d.total)) / days.length;
  const bands = today.parts.map((p) => ({ agent: p.agent, value: p.tokens }));
  return (
    <Panel title="Today" idle={'Now  ' + clock(at, zone)}>
      <Numeral text={tokens(today.total)} label={count(today.total) + ' tokens today'} large />
      <div class="stat-gauge">
        <Bar rows={6} bands={bands} max={peak.total} tick={peak.total ? average / peak.total : undefined} track>
          <div class="stat-band-targets">
            {bands
              .filter((b) => b.value > 0)
              .map((b) => (
                <span
                  key={b.agent}
                  tabIndex={0}
                  data-agent={b.agent}
                  style={{ width: (100 * b.value) / peak.total + '%' }}
                  data-read={name(b.agent) + '   ' + count(b.value) + ' tokens'}
                />
              ))}
          </div>
        </Bar>
        <div class="stat-gauge-labels">
          <span
            style={{ left: 'clamp(8ch, ' + (peak.total ? (average / peak.total) * 100 : 0) + '%, calc(100% - 21ch))' }}
          >
            Average<b>{tokens(average)}</b>
          </span>
          <span>
            Peak{peak.total ? '  ' + dayLabel(peak.day) : ''}
            <b>{tokens(peak.total)}</b>
          </span>
        </div>
      </div>
    </Panel>
  );
}
export function PeriodFigure({
  view,
  data,
  month,
  current,
  project,
}: {
  view: UsageView;
  data: Data;
  month: boolean;
  current: boolean;
  project?: string;
}) {
  const all = sum(view.projects.map((p) => p.tokens.total)),
    rows = view.projects.filter((p) => !project || p.project === project);
  const known = data.agents.filter((a) => a.sub !== null),
    previous = view.instrument?.previous;
  const sub = sum(known.map((a) => a.sub!));
  const unknown = data.agents.some((a) => a.value > 0 && a.sub === null);
  const subShare = known.some((a) => a.value)
    ? (unknown ? '≥ ' : '') + ratio(sub, data.total)
    : data.total
      ? 'unknown'
      : '—';
  const diff = previous ? (100 * (data.total - previous)) / previous : null;
  const title = month ? (current ? 'This month' : monthName(view.period.from)) : 'This week';
  const figures = [
    [month ? 'Last month' : 'Last week', previous === undefined ? 'unknown' : tokens(previous)],
    ['Change', diff === null ? '—' : (diff > 0 ? '+' : '') + percent(diff)],
    ['Share of all projects', ratio(data.total, all)],
    ['Sessions', count(sum(rows.map((r) => r.sessions)))],
    ['Sub-agents', subShare],
    ['Page writes', view.instrument ? count(view.instrument.page_writes) : 'unknown'],
  ];
  return (
    <Panel title={title} idle={periodWords(view.period)}>
      <Numeral text={tokens(data.total)} label={count(data.total) + ' tokens'} />
      <div class="kit-tone-rows stat-list stat-facts">
        {figures.map(([label, value]) => (
          <RowSurface class="stat-row" key={label} data-read={label + '  ' + value}>
            <span>{label}</span>
            <b>{value}</b>
          </RowSurface>
        ))}
      </div>
    </Panel>
  );
}
export function Limits({
  view,
  agents,
  at,
  zone,
}: {
  view: UsageView;
  agents: Data['agents'];
  at: number;
  zone: number;
}) {
  const latest = Math.max(0, ...view.limits.flatMap((l) => l.windows.map((w) => w.read)));
  return (
    <Panel title="Limits" idle={latest ? 'Read  ' + clock(latest, zone) : 'No reading'}>
      <div class="kit-tone-rows stat-list stat-limits">
        {agents.map((a) => {
          const limit = view.limits.find((l) => l.agent === a.agent),
            windows = limit ? meters(limit, at) : [];
          const none =
            limit?.limited === false ||
            (!!limit?.windows.length && limit.windows.every((w) => w.state.state === 'absent'));
          return (
            <RowSurface key={a.agent} class="stat-limit-group" data-agent={a.agent}>
              {windows.length ? (
                windows.map((m, i) => {
                  const when = m.resets ? new Date(m.resets + zone * 60000).toISOString() : '';
                  const reset = when
                    ? (when.slice(0, 10) === new Date(at + zone * 60000).toISOString().slice(0, 10)
                        ? ''
                        : dayLabel(when.slice(0, 10)).split(' ')[0] + ' ') + clock(m.resets!, zone)
                    : '—';
                  return (
                    <div
                      key={m.key}
                      class="stat-limit"
                      tabIndex={0}
                      data-read={name(a.agent) + '  ' + m.label + '  ' + m.value + '   Read ' + clock(m.read, zone)}
                    >
                      <span>{i === 0 && <Agent id={a.agent} />}</span>
                      <span>{m.label}</span>
                      {m.fraction !== undefined ? (
                        <Bar rows={3} bands={[{ agent: a.agent, value: m.fraction }]} max={1} tick={m.elapsed} track />
                      ) : (
                        <span />
                      )}
                      <b>{m.value}</b>
                      <b>{reset}</b>
                    </div>
                  );
                })
              ) : (
                <div class="stat-limit" data-read={name(a.agent) + '  ' + (none ? 'No limit' : 'Limit unknown')}>
                  <Agent id={a.agent} />
                  <span>{none ? 'none' : 'unknown'}</span>
                </div>
              )}
            </RowSurface>
          );
        })}
      </div>
    </Panel>
  );
}
export function History({ data, range, at, zone }: { data: Data; range: Range; at: number; zone: number }) {
  const [index, select] = useState<number | null>(null);
  const { series, agents, days } = data,
    [cols, setCols] = useState(series.length),
    max = Math.max(1, ...series.map((s) => s.total)) * 1.04;
  const draw = useCallback(
    (p: Print) =>
      series.forEach((s, i) => {
        const { x, width } = historySpan(i, series.length, p.cols, range);
        p.stack(x, 0, width, 48, s.bands, max, true);
        for (let dx = 0; dx < width; dx++) p.dot(x + dx, 48, s.at > at ? 'well' : 'floor');
      }),
    [series, range, max, at],
  );
  const chosen = index === null ? null : series[index],
    label = range === 'day' ? 'Day' : range === 'month' ? 'Month' : 'Week';
  const peak = days.reduce((a, b) => (a.total > b.total ? a : b));
  const reading =
    chosen && chosen.at > at
      ? chosen.label + '   Ahead of now'
      : chosen
        ? chosen.label + '   ' + tokens(chosen.total) + ' tokens'
        : label +
          '   ' +
          tokens(data.total) +
          (range === 'week' && peak.total ? '     Peak day   ' + dayLabel(peak.day) : '');
  const legend = (
    <div class="stat-legend">
      {agents.map((a) => (
        <span
          key={a.agent}
          tabIndex={0}
          data-agent={a.agent}
          data-read={name(a.agent) + '   ' + count(a.value) + ' tokens' + (a.short ? '   can be short' : '')}
        >
          <Agent id={a.agent} />
          <b class="stat-legend-value">
            <span aria-hidden="true">{tokens(a.value)}</span>
            <span>{chosen ? tokens(chosen.bands.find((b) => b.agent === a.agent)?.value ?? 0) : tokens(a.value)}</span>
          </b>
        </span>
      ))}
    </div>
  );
  const labels =
    range === 'week'
      ? days.map((d, i) => ({ i: i * 24, label: dayLabel(d.day), value: tokens(d.total) }))
      : series.flatMap((s, i) => {
          const show = range === 'day' ? i % 3 === 0 : i === 0 || (i + 1) % 5 === 0;
          return show ? [{ i, label: range === 'day' ? clock(s.at, zone) : String(i + 1), value: '' }] : [];
        });
  return (
    <Panel title="Tokens over time" idle={reading} legend={legend} className="stat-history">
      <div
        role="slider"
        aria-label="Inspect token stacks"
        aria-valuemin={1}
        aria-valuemax={series.length}
        aria-valuenow={(index ?? 0) + 1}
        aria-valuetext={reading}
        tabIndex={0}
        data-buckets={series.length}
        data-inspecting={index ?? undefined}
        style={
          index === null
            ? undefined
            : (() => {
                const mask = historyMask(index, series.length, cols, range, CELL);
                return { '--from': mask.from, '--to': mask.to };
              })()
        }
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          select(historyBucketAt((e.clientX - r.left) / r.width, series.length, cols));
        }}
        onPointerLeave={() => select(null)}
        onBlur={() => select(null)}
        onKeyDown={(e) => {
          if (e.key === 'Home') select(0);
          else if (e.key === 'End') select(series.length - 1);
          else if (e.key === 'ArrowRight') select(Math.min(series.length - 1, (index ?? -1) + 1));
          else if (e.key === 'ArrowLeft') select(Math.max(0, (index ?? 1) - 1));
          else if (e.key === 'Escape') select(null);
          else return;
          e.preventDefault();
        }}
      >
        <Raster rows={49} minCols={series.length} onCols={setCols} draw={draw}>
          {range === 'day' && (
            <i
              class="stat-tick"
              style={{ left: Math.min(100, Math.max(0, ((at - series[0]!.at) / (24 * HOUR)) * 100)) + '%' }}
            />
          )}
        </Raster>
      </div>
      <div class="stat-axis">
        {labels.map((l) => (
          <span
            key={l.i}
            style={{ left: (historySpan(l.i, series.length, cols, range).x / cols) * 100 + '%' }}
          >
            {l.label}
            {l.value && <b>{l.value}</b>}
          </span>
        ))}
      </div>
    </Panel>
  );
}
export function Shares({ data }: { data: Data }) {
  return (
    <Panel title="Share by agent" idle={tokens(data.total) + ' tokens'}>
      <Bar bands={data.agents} max={data.total} rows={6} track />
      <div class="kit-tone-rows stat-list stat-shares">
        <div class="stat-cols">
          <span>Agent</span>
          <span>Tokens</span>
          <span>Share</span>
          <span>Sub-agents</span>
        </div>
        {data.agents.map((a) => (
          <RowSurface
            key={a.agent}
            class="stat-row"
            tabIndex={0}
            data-agent={a.agent}
            data-read={name(a.agent) + '   ' + count(a.value) + ' tokens' + (a.short ? '   can be short' : '')}
          >
            <Agent id={a.agent} />
            <b>{tokens(a.value)}</b>
            <b>{ratio(a.value, data.total)}</b>
            <b>{pct(a.sub, a.value)}</b>
          </RowSurface>
        ))}
      </div>
    </Panel>
  );
}
export function Areas({ view, lines = false }: { view: UsageView; lines?: boolean }) {
  const areas = (view.instrument?.areas ?? []).map((a) => ({
    ...a,
    value: sum(Object.values(a.by_agent)),
    label: a.name ?? (lines ? 'outside areas' : 'no area written'),
  }));
  const weight = (a: (typeof areas)[number]) => (lines ? a.added + a.removed : a.value);
  const rows = areas
    .filter((a) => weight(a) > 0 || (lines && a.commits))
    .sort((a, b) => Number(!a.name) - Number(!b.name) || weight(b) - weight(a));
  const max = Math.max(1, ...rows.map(weight)),
    total = sum(rows.map((a) => a.value));
  const maxAdded = Math.max(0, ...rows.map((a) => a.added)),
    maxRemoved = Math.max(0, ...rows.map((a) => a.removed));
  return (
    <Panel
      title={lines ? 'Lines by area' : 'Tokens by area'}
      idle={lines && view.instrument?.lines_incomplete ? 'Git coverage incomplete' : ''}
    >
      {rows.length ? (
        <div class={'kit-tone-rows stat-list ' + (lines ? 'stat-lines' : 'stat-areas')}>
          <div class="stat-cols">
            <span>Area</span>
            <span />
            {(lines ? ['Added', 'Removed', 'Commits'] : ['Tokens', 'Share']).map((s) => (
              <span key={s}>{s}</span>
            ))}
          </div>
          {rows.map((a) => (
            <RowSurface
              key={a.label}
              class="stat-row"
              tabIndex={0}
              data-read={
                a.label +
                '   ' +
                (lines
                  ? '+' + count(a.added) + '  −' + count(a.removed) + '   ' + a.commits + ' commits'
                  : count(Math.round(a.value)) + ' tokens')
              }
            >
              <span>{a.label}</span>
              {lines ? (
                <Raster
                  rows={4}
                  draw={(p) => {
                    const scale = (p.cols - 1) / Math.max(1, maxAdded + maxRemoved),
                      zero = Math.round(maxRemoved * scale);
                    p.stack(zero + 1, 0, p.cols - zero - 1, 4, [{ agent: 'added', value: a.added }], maxAdded);
                    for (let x = 0; x < zero; x++)
                      for (let y = 0; y < 4; y++) {
                        if ((x + y) % 2 === 0 && x + weave(x, y) < a.removed * scale) p.dot(zero - 1 - x, y, 'removed');
                      }
                  }}
                />
              ) : (
                <Bar max={max} bands={Object.entries(a.by_agent).map(([agent, value]) => ({ agent, value }))} />
              )}
              {lines ? (
                <>
                  <b>+{count(a.added)}</b>
                  <b>−{count(a.removed)}</b>
                  <b>{count(a.commits)}</b>
                </>
              ) : (
                <>
                  <b>{tokens(a.value)}</b>
                  <b>{ratio(a.value, total)}</b>
                </>
              )}
            </RowSurface>
          ))}
        </div>
      ) : (
        <p class="stat-empty">
          {lines
            ? view.instrument?.lines_incomplete
              ? 'No line counts available.'
              : 'No changed lines in this range.'
            : 'No recorded tokens in this range.'}
        </p>
      )}
    </Panel>
  );
}
export function Sessions({ view, zone, at, project }: { view: UsageView; zone: number; at: number; project?: string }) {
  const live = view.now.filter((n) => !project || n.project === project);
  const start = dayStartAt(view.period.to, zone),
    names = new Map((view.project?.parts ?? []).flatMap((p) => (p.part ? [[p.part, p.name ?? p.part] as const] : [])));
  const result = lanes(view.sessions, live, names, at, start);
  const end = result.end,
    from = result.start,
    position = (t: number) => Math.max(0, Math.min(1, (t - from) / (end - from)));
  const groups = [...new Set(result.lanes.map((l) => l.agent))].map((agent) => {
    const ends: number[] = [];
    const sessions = result.lanes
      .filter((l) => l.agent === agent)
      .map((l) => {
        const first = l.blocks[0]?.start ?? at;
        let track = ends.findIndex((t) => t <= first);
        if (track < 0) track = ends.length;
        ends[track] = Math.max(first, ...l.blocks.map((b) => b.end));
        return { ...l, track, waits: l.blocks.filter((b) => b.kind === 'wait') };
      });
    const daily = view.days.filter(
      (d) => d.agent === agent && d.day === view.period.to && (!project || d.project === project),
    );
    return {
      agent,
      sessions,
      tracks: ends.length,
      tokens: daily.length ? tokens(sum(daily.map((d) => d.tokens.total))) : 'unknown',
    };
  });
  return (
    <Panel
      title="Sessions today"
      idle={
        result.lanes.length +
        ' sessions   ' +
        live.filter((s) => s.state === 'working').length +
        ' running   ' +
        (result.lanes.some((s) => s.more) ? '≥ ' : '') +
        sum(result.lanes.flatMap((s) => s.blocks.map((b) => b.writes))) +
        ' writes'
      }
    >
      {groups.length ? (
        <div class="kit-tone-rows stat-timeline">
          <div class="stat-timeline-head">
            <div class="stat-lane-name">
              <span />
              <small>Sessions</small>
              <small>Tokens</small>
            </div>
            <div class="stat-time-axis">
              {result.hours
                .filter((h) => Math.abs(position(h) - position(at)) > 0.065)
                .map((h) => (
                  <span key={h} style={{ left: position(h) * 100 + '%' }}>
                    {clock(h, zone)}
                  </span>
                ))}
              <b style={{ left: position(at) * 100 + '%' }}>{clock(at, zone)}</b>
            </div>
          </div>
          {groups.map((g) => (
            <RowSurface class="stat-lane" key={g.agent}>
              <div
                class="stat-lane-name"
                data-agent={g.agent}
                data-read={name(g.agent) + '   ' + g.sessions.length + ' sessions'}
              >
                <Agent id={g.agent} />
                <b>{g.sessions.length}</b>
                <b>{g.tokens}</b>
              </div>
              <Raster
                rows={g.tracks * 6 + 2}
                draw={(p) => {
                  for (const h of result.hours)
                    for (let y = 1; y < p.rows; y += 3) p.dot(Math.floor(position(h) * p.cols), y, 'floor');
                  for (const s of g.sessions)
                    for (const b of s.blocks) {
                      const left = Math.min(p.cols - 1, Math.floor(position(b.start) * p.cols)),
                        right = Math.max(left + 1, Math.ceil(position(b.end) * p.cols)),
                        top = s.track * 6 + 3;
                      for (let x = left; x < right; x++) {
                        const t = from + ((x + 0.5) / p.cols) * (end - from);
                        if (b.kind === 'work' && s.waits.some((wait) => wait.start <= t && t < wait.end)) continue;
                        for (let y = top; y < top + 3; y++) {
                          const w = weave(x, y);
                          if ((b.kind === 'wait' && w >= 0.25) || (b.live && right - x <= 6 && w >= (right - x) / 7))
                            continue;
                          p.dot(x, y, g.agent);
                        }
                      }
                      for (const t of b.ticks) p.dot(Math.floor(position(t.time) * p.cols), top - 2, 'numeral');
                    }
                }}
              >
                <i class="stat-tick" style={{ left: position(at) * 100 + '%' }} />
                {g.sessions.flatMap((s) =>
                  s.blocks.map((b, i) => (
                    <span
                      key={s.key + i}
                      tabIndex={0}
                      class="stat-span-hit"
                      style={{
                        left: position(b.start) * 100 + '%',
                        width: Math.max(0.4, (position(b.end) - position(b.start)) * 100) + '%',
                        top: s.track * 24 + 3 + 'px',
                        height: '21px',
                      }}
                      data-read={[
                        name(g.agent),
                        b.kind === 'wait' ? 'Waiting' : (b.label ?? 'Working'),
                        clock(b.start, zone) + '–' + (b.live ? 'now' : clock(b.end, zone)),
                        tokens(b.tokens) + ' tokens',
                        b.writes + ' writes',
                      ].join('   ')}
                    />
                  )),
                )}
              </Raster>
            </RowSurface>
          ))}
        </div>
      ) : (
        <p class="stat-empty">No sessions recorded today.</p>
      )}
    </Panel>
  );
}
