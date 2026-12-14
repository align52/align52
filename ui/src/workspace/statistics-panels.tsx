import { Key as ActionKey } from '../kit/key.tsx';
// The Statistics tab's pieces in direction A “Instrument”: Total, Running now, Limits, Agents, Tokens over time, Usage and
// Projects. A piece with nothing to show is not drawn; a column without figures has no heading.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Component, type ComponentChildren } from 'preact';
import type { ProjectId } from '../../../core/proto/protocol.ts';
import { Mark } from '../kit/mark.tsx';
import { Count, PixelFigure, figureWidth } from '../kit/stat-figure.tsx';
import {
  clock, exact, laneWindow, limitRows, makerName, pct, points, ran, resetWords, startWords, TYPES, typesIn, usd,
  type Column, type Group, type LaneBlock, type Parts, type ProjectRow, type Total, type UsageRow,
} from './statistics-usage.ts';

import { ink, LimitMeter } from './meter.tsx';
import { byAgent, type Placed } from './accounts.ts';
import { accountOrder, signedIn } from './sidebar-foot.ts';

export { ink };
const left = <svg width="5" height="8" viewBox="0 0 5 8" aria-hidden="true"><path d="M4.25 .75 .75 4 4.25 7.25" /></svg>;
const right = <svg width="5" height="8" viewBox="0 0 5 8" aria-hidden="true"><path d="M.75 .75 4.25 4 .75 7.25" /></svg>;
export const Chevron = ({ back = false }: { back?: boolean }) => (back ? left : right);
const AgentMark = ({ agent, size = 14 }: { agent: string; size?: number }) => (
  <span class="st-mk" style={{ '--s': size + 'px' }}><Mark maker={agent} size={size} label={makerName(agent)} /></span>
);

export function Panel({ title, className = '', head, caps, children, style }: {
  title: string; className?: string; head?: ComponentChildren; caps?: ComponentChildren; children: ComponentChildren; style?: Record<string, string | number>;
}) {
  return (
    <section class={'st-pn ' + className} aria-label={title} style={style}>
      <div class="st-ph">
        <h3>{title}</h3>
        {head}
        <span class="st-sp" />
        {caps && <span class="st-caps">{caps}</span>}
      </div>
      {children}
    </section>
  );
}
export const Swatch = ({ cls }: { cls: string }) => <i class={'st-sw ' + cls} />;
/** The width an element is drawn at, measured again when it changes. */
function useWidth<T extends HTMLElement>() {
  const box = useRef<T>(null);
  const [width, measure] = useState(0);
  useLayoutEffect(() => {
    const el = box.current!;
    const size = () => measure(el.clientWidth);
    size();
    const ro = new ResizeObserver(() => requestAnimationFrame(size));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [box, width] as const;
}

// ——— Total ———

/** The composition bar under the figures, with a line from each part to its exact count. */
function Callout({ parts }: { parts: Parts }) {
  const [box, width] = useWidth<HTMLDivElement>();
  const types = typesIn(parts), n = types.length, whole = types.reduce((a, t) => a + parts[t.key], 0);
  const gap = 2, room = Math.max(0, width - gap * (n - 1));
  // Every part keeps at least two pixels; the largest gives them up.
  const raw = types.map((t) => (room * parts[t.key]) / (whole || 1)), small = raw.map((w) => Math.max(2, w));
  const largest = raw.indexOf(Math.max(...raw));
  if (largest >= 0) small[largest] = Math.max(2, small[largest]! - (small.reduce((a, b) => a + b, 0) - room));
  let x = 0;
  const segs = types.map((t, i) => {
    const s = { ...t, x, w: small[i]! };
    x += s.w + gap;
    return s;
  });
  // The bar and its lines draw again when the parts change, not when only the room for them does.
  const drawnParts = types.map((t) => ':' + parts[t.key]).join('');
  const H = 44, label = (i: number) => (n > 1 ? (i / (n - 1)) * 0.78 * width : 0);
  // Labels closer than a count is wide stand in rows instead, without lines; closer than a label with its share, without the share.
  const spacing = n > 1 && width > 0 ? (0.78 * width) / (n - 1) : Infinity;
  let routed = 0;
  const lines = segs.map((s, i) => {
    const lx = label(i) + 4, cx = s.x + s.w / 2;
    if (Math.abs(cx - lx) < 64 && cx >= label(i)) return `M${cx} ${H}L${cx} 0`;
    if (lx >= s.x && lx <= s.x + s.w) return `M${lx} ${H}L${lx} 0`;
    const y = 12 + 10 * routed++, dir = lx > cx ? 1 : -1;
    return `M${cx} ${H}L${cx} ${y + 6}Q${cx} ${y} ${cx + 6 * dir} ${y}L${lx - 6 * dir} ${y}Q${lx} ${y} ${lx} ${y - 6}L${lx} 0`;
  });
  return (
    <div class={'st-callout' + (spacing < 112 ? ' stack' : spacing < 140 ? ' tight' : '')} ref={box}>
      <div class="st-clabs">
        {segs.map((s, i) => (
          <span key={s.key} style={{ left: label(i) + 'px' }} data-type={s.key}>
            <em><Swatch cls={s.cls} />{s.label}<s>{pct(parts[s.key], whole)}</s></em>
            <Count class="md" text={exact(parts[s.key])} />
          </span>
        ))}
      </div>
      {width > 0 && (
        <svg class="st-cl" width={width} height={H} viewBox={`0 0 ${width} ${H}`} aria-hidden="true">
          {lines.map((d, i) => <path key={i + drawnParts} d={d} />)}
        </svg>
      )}
      <div class="st-mainbar">
        {segs.map((s) => <i key={s.key + drawnParts} class={'st-pseg st-gw ' + s.cls} style={{ width: s.w + 'px' }} />)}
      </div>
    </div>
  );
}
/** A strip of the agents' shares in their own colours, with each agent's exact figure under it. */
function AgentStrip({ items }: { items: { agent: string; value: number; words: string }[] }) {
  return (
    <div class="st-vag">
      <span class="st-agstrip st-gw" key={items.map((a) => a.agent + a.value).join()}>
        {items.map((a) => <i key={a.agent} class={a.agent === 'opencode' ? 'half' : ''} style={{ flexGrow: a.value, '--c': ink(a.agent) }} />)}
      </span>
      <span class="st-agline">
        {items.map((a) => <span key={a.agent} data-agent={a.agent}><AgentMark agent={a.agent} size={13} /><Count text={a.words} /></span>)}
      </span>
    </div>
  );
}
/** Up to six projects by their value, the rest summed in one row. */
const SHOWN_PROJECTS = 6;
export function TotalPanel({ total, words, share, stacked = false, projects, name, note }: {
  total: Total; words: string; share?: string; stacked?: boolean; projects?: ProjectRow[]; name: (id: ProjectId) => string;
  /** What the total leaves out, where something is left out: a machine offline, silent or too old, tokens without a price. */
  note?: string;
}) {
  const value = total.value;
  const priced = (projects ?? []).filter((r) => r.value !== undefined && r.value > 0).sort((a, b) => b.value! - a.value! || b.total - a.total);
  const shown = priced.slice(0, SHOWN_PROJECTS), rest = priced.slice(SHOWN_PROJECTS);
  const top = Math.max(0.01, ...shown.map((r) => r.value!));
  const agentsByValue = total.agents.filter((a) => a.value !== undefined && a.value > 0).sort((a, b) => b.value! - a.value!);
  return (
    <Panel title="Total" className={'st-total' + (stacked ? ' st-rt' : '') + (value === undefined ? ' one' : '')} caps={<>
      <span>{words}</span>
      {total.sessions > 0 && <span>{exact(total.sessions)} {total.sessions === 1 ? 'session' : 'sessions'}</span>}
      {share && <span>{share} of all projects</span>}
      {note && <span class="st-left st-ell" title={note}>{note}</span>}
    </>}>
      {/* Tokens on the left, their value at list prices on the right; without a value the tokens take the card. Where
          the halves stand one above the other, the value's figure shrinks by as much as the tokens' does. */}
      <div class="st-hv" style={value !== undefined ? { '--fit': figureWidth(usd(value), 8) / figureWidth(exact(total.total), 8) } : undefined}>
        <div class="st-half tok">
          <h4>Tokens</h4>
          <div class="st-hero"><div class="st-fig"><PixelFigure text={exact(total.total)} cell={value === undefined ? 12 : 8} /></div></div>
          <AgentStrip items={total.agents.map((a) => ({ agent: a.agent, value: a.total, words: exact(a.total) }))} />
          <Callout parts={total.parts} />
        </div>
        {value !== undefined && (
          <div class="st-half val">
            <h4>API value at list prices</h4>
            <div class="st-hero"><div class="st-fig"><PixelFigure text={usd(value)} cell={8} /></div></div>
            {agentsByValue.length > 0 && <AgentStrip items={agentsByValue.map((a) => ({ agent: a.agent, value: a.value!, words: usd(a.value!) }))} />}
            {shown.length > 0 && (
              <div class="st-vlist">
                <div class="st-vhd"><span>Project</span><span /><span class="r">API value</span></div>
                {shown.map((r, i) => (
                  <div class="st-vrow st-rw" key={r.project} style={{ '--i': i }} data-project={r.project}>
                    <span class="st-ell">{name(r.project)}</span>
                    <span class="st-bw"><i key={r.value! / top} class={'st-vbar st-gw' + tip((r.value! / top) * 100)} style={{ width: (r.value! / top) * 100 + '%', '--i': i }} /></span>
                    <span class="st-num"><Count text={usd(r.value!)} /></span>
                  </div>
                ))}
                {rest.length > 0 && (
                  <div class="st-vrow more">
                    <span class="st-ell">{exact(rest.length)} more {rest.length === 1 ? 'project' : 'projects'}</span>
                    <span />
                    <span class="st-num"><Count text={usd(rest.reduce((n, r) => n + r.value!, 0))} /></span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

// ——— Running now ———

export type RunLane = {
  key: string; agent: string; name: string; project?: string; model?: string; state: 'working' | 'waiting' | 'starting';
  blocks: LaneBlock[]; tokens: number | null; from: number;
};
const STATE = { working: 'Working', waiting: 'Waits on you', starting: 'Starting' } as const;
export function RunningPanel({ lanes, at, zone, compact = false }: { lanes: RunLane[]; at: number; zone: number; compact?: boolean }) {
  const [axis, axisWidth] = useWidth<HTMLSpanElement>();
  // Clock words keep apart: none closer than about five characters to its neighbour or to now.
  const win = laneWindow(lanes.flatMap((l) => l.blocks.map((b) => b.start)), at, axisWidth ? 46 / axisWidth : 0.06);
  const x = (t: number) => (Math.max(0, Math.min(1, (t - win.start) / (win.end - win.start))) * 100).toFixed(3) + '%';
  const tokens = lanes.some((l) => l.tokens !== null);
  return (
    <Panel title="Running now" className="st-running" caps={<span>{lanes.length} {lanes.length === 1 ? 'session' : 'sessions'}</span>}>
      <div class={'st-lanes' + (compact ? ' compact' : '') + (tokens ? '' : ' no-tokens')}>
        <div class="st-lhd">
          <span>Session</span>
          <span class="st-axis" ref={axis}>
            {win.ticks.map((t) => <em key={t} style={{ left: x(t) }}>{clock(t, zone)}</em>)}
            <em class="now" style={{ left: '100%' }}>{clock(at, zone)}</em>
          </span>
          <span>State</span>
          <span class="r">Running for</span>
          {tokens && <span class="r">Tokens</span>}
        </div>
        {lanes.map((l, i) => (
          <div class="st-lrow st-rw" key={l.key} style={{ '--i': i }} data-agent={l.agent} data-state={l.state}>
            <span class="st-lab">
              <AgentMark agent={l.agent} />
              <span><b class="st-ell">{l.name}</b>{(l.project || l.model) && <em class="st-ell">{l.project}{l.project && l.model && <s />}{l.model}</em>}</span>
            </span>
            <span class="st-lane" style={{ '--c': ink(l.agent) }}>
              <span class="st-grid">{win.ticks.map((t) => <b key={t} style={{ left: x(t) }} />)}</span>
              <span class="st-lanein">
                {l.blocks.map((b, j) => (
                  <i key={j} class={'st-blk' + (b.kind === 'wait' ? ' wait' : b.live ? ' cur' : '')} style={{ left: x(b.start), width: `calc(${x(b.end)} - ${x(b.start)})`, '--j': j }} />
                ))}
              </span>
              {l.state === 'working' && <span class="st-ld">{Array.from({ length: 8 }, (_, n) => <i key={n} style={{ '--n': n }} />)}</span>}
            </span>
            <span class={l.state === 'waiting' ? 'st-asks' : 'st-stw'}>{STATE[l.state]}</span>
            <span class="st-num">{ran(at - l.from)}</span>
            {tokens && <span class="st-num">{l.tokens !== null && <Count text={exact(l.tokens)} />}</span>}
          </div>
        ))}
      </div>
    </Panel>
  );
}

// ——— Limits ———

export function LimitsPanel({ limits, at, zone, running }: { limits: Placed[]; at: number; zone: number; running: Set<string> }) {
  // An agent's accounts, where the service told more than one apart (accounts.ts): each its own group of rows under a
  // quiet line with its name, the account the foot's ring shows first. With one account nothing is grouped or named.
  const agents = byAgent(limits).map(({ agent, accounts }) => {
    // An account with nothing known makes no group; with one account known nothing is grouped or named.
    const known = accounts.filter((a) => limitRows(a).length), several = known.length > 1;
    const groups = (several ? accountOrder(known) : known).map((a) => ({ account: several ? a.account : undefined, current: several && !!a.current, on: several ? a.on ?? [] : [], rows: limitRows(a) })).filter((g) => g.rows.length);
    return { agent, groups, rows: groups.flatMap((g) => g.rows) };
  }).filter((a) => a.rows.length);  if (!agents.length) return null;
  const split = agents.some((a) => a.rows.some((r) => r.elsewhere !== undefined));
  const read = Math.max(...agents.flatMap((a) => a.rows.map((r) => r.read)));
  return (
    <Panel title="Limits" className="st-limits" caps={<>
      {split && <><span><Swatch cls="st-mtsw this" />This device</span><span><Swatch cls="st-mtsw else" />Elsewhere</span></>}
      <span><em>Read</em>{clock(read, zone)}</span>
    </>}>
      <div class="st-l3s">
        {agents.map(({ agent, groups, rows }) => {
          const both = rows.some((r) => r.elsewhere !== undefined);
          return (
            <div class={'st-l3' + (both ? ' split' : '')} key={agent} data-agent={agent} style={{ '--c': ink(agent) }}>
              <div class="st-l3h"><AgentMark agent={agent} /><b>{makerName(agent)}</b></div>
              <div class="st-l3hd">
                <span>Window</span><span />
                <span class="r">Used</span>
                {both && <><span class="r" role="img" aria-label="This device"><Swatch cls="st-mtsw this" /></span><span class="r" role="img" aria-label="Elsewhere"><Swatch cls="st-mtsw else" /></span></>}
                <span class="r">Resets</span>
              </div>
              {groups.map((g, gi) => {
                const first = groups.slice(0, gi).reduce((n, x) => n + x.rows.length, 0);
                const rowsOf = g.rows.map((r, j) => {
                  const i = first + j;
                  const here = r.here ?? r.used;
                  return (
                    <div class="st-l3row st-rw" key={r.key} style={{ '--i': i }} data-window={r.key}>
                      <span class="st-ell">{r.label}</span>
                      <LimitMeter here={here} elsewhere={r.elsewhere} running={running.has(agent)} />
                      <span class="st-num"><Count text={points(r.used)} /></span>
                      {both && <span class="st-num">{r.here !== undefined && <Count text={points(r.here)} />}</span>}
                      {both && <span class="st-num">{r.elsewhere !== undefined && <Count text={points(r.elsewhere)} />}</span>}
                      <span class="st-num">{r.resets !== undefined && resetWords(r.resets, at, zone)}</span>
                    </div>
                  );
                });
                return g.account ? <div class="st-l3g" key={g.account.key} data-account={g.account.key}>
                  <div class="st-l3a"><span class="st-ell">{g.account.name}</span>{(g.current || g.on.length > 0) && <em>{signedIn(g.current, g.on)}</em>}</div>
                  {rowsOf}
                </div> : rowsOf;
              })}
            </div>
          );
        })}
      </div>
    </Panel>
  );
}

// ——— Agents of one project ———

export function AgentsPanel({ total }: { total: Total }) {
  const max = Math.max(1, ...total.agents.map((a) => a.total));
  const value = total.agents.some((a) => a.value !== undefined);
  return (
    <Panel title="Agents" className="st-agents" caps={<span>{total.agents.length} {total.agents.length === 1 ? 'agent' : 'agents'}</span>}>
      <div class={'st-agl' + (value ? '' : ' no-value')}>
        {total.agents.map((a, i) => (
          <div class="st-agrow st-rw" key={a.agent} style={{ '--i': i }} data-agent={a.agent}>
            <span class="st-lab"><AgentMark agent={a.agent} /><span><b>{makerName(a.agent)}</b>{a.models.length > 0 && <em class="st-ell">{a.models.join('  ')}</em>}</span></span>
            <span class="st-bw"><i key={a.total / max} class={'st-mbar st-gw' + tip((a.total / max) * 100)} style={{ width: (a.total / max) * 100 + '%', '--c': ink(a.agent), '--i': i }} /></span>
            <span class="st-num"><Count text={exact(a.total)} /></span>
            {value && <span class="st-num">{a.value !== undefined && <Count text={usd(a.value)} />}</span>}
          </div>
        ))}
      </div>
    </Panel>
  );
}
/** Short bars keep a shorter pixel tip, or none, so the clean body still reads. */
const tip = (percent: number) => (percent < 22 ? ' notip' : percent < 55 ? ' tip16' : '');

// ——— Tokens over time ———

export function TokensPanel({ columns, agents, hours, live }: { columns: Column[]; agents: { agent: string; total: number }[]; hours: boolean; live: boolean }) {
  const [pointed, point] = useState<number | null>(null);
  const max = Math.max(1, ...columns.map((c) => c.total));
  const peak = columns.reduce<Column | null>((best, c) => (c.total > (best?.total ?? 0) ? c : best), null);
  const shown = pointed !== null ? columns[pointed] : undefined;
  return (
    <Panel title="Tokens over time" className="st-tokens"
      head={<span class="st-lgline">{agents.map((a) => (
        <span key={a.agent} data-agent={a.agent}><AgentMark agent={a.agent} size={13} />{makerName(a.agent)}<b><Count text={exact(a.total)} /></b></span>
      ))}</span>}
      caps={shown && shown.total > 0 ? <span class="st-pointed">{shown.words} {exact(shown.total)}</span> : peak && <span><em>{hours ? 'Peak hour' : 'Peak day'}</em>{peak.words} {exact(peak.total)}</span>}>
      <div class={'st-stacks' + (live ? ' live' : '')} style={{ '--n': columns.length }} data-columns={columns.length} onPointerLeave={() => point(null)}>
        <div class="st-cols">
          {columns.map((c, j) => (
            <span key={c.key} class={'st-col' + (c.future ? ' fut' : '') + (c.today ? ' today' : '')} style={{ '--j': j }}
              onPointerEnter={() => point(j)} data-column={c.key} aria-label={c.total > 0 ? c.words + ' ' + exact(c.total) : undefined} role={c.total > 0 ? 'img' : undefined}>
              {c.total > 0 && (
                <span class="st-stk" key={c.total / max + c.bands.map((b) => ':' + b.value).join('')} style={{ height: (c.total / max) * 100 + '%' }}>
                  {c.bands.map((b) => <i key={b.agent} class={b.agent === 'opencode' ? 'half' : ''} style={{ flexGrow: b.value, '--c': ink(b.agent) }} />)}
                </span>
              )}
            </span>
          ))}
        </div>
        <div class={'st-dlab' + (columns.length > 14 ? ' many' : '')}>
          {columns.map((c, j) => <em key={c.key} class={(c.today ? 'tdy' : '') + (pointed === j ? ' on' : '') + (/\D/.test(c.label) ? ' wk' : '')}>{c.label}</em>)}
        </div>
      </div>
    </Panel>
  );
}

// ——— Usage ———

const GROUP_WORDS: Record<Group, string> = { day: 'Day', model: 'Model', session: 'Session', project: 'Project' };
/** What every usage row of one table shares. */
type UsageLook = { group: Group; types: ReturnType<typeof typesIn>; max: number; models: boolean; live: boolean; zone: number };
/** How long the pointer rests on a row before the row opens: a sweep across the table opens nothing. */
export const REST_MS = 180;

/** One usage row and, while it is the open one, its exact parts and models. It draws again only when its own row,
 *  the table's look or its being open changes, so the pointer moving across the table touches no other row. */
type GroupProps = { r: UsageRow; look: UsageLook; open: boolean; i: number };
export class UsageGroup extends Component<GroupProps> {
  override shouldComponentUpdate(next: GroupProps) {
    return next.r !== this.props.r || next.look !== this.props.look || next.open !== this.props.open || next.i !== this.props.i;
  }
  override render() {
    const { r, open, i, look: { group, types, max, models, live, zone } } = this.props;
    const session = group === 'session';
    return (
      <div class={'st-ug' + (r.today ? ' today' : '') + (r.more ? ' more' : '') + (open ? ' open' : '')} style={{ '--i': i }}
        tabIndex={r.more ? undefined : 0} data-row={r.key}>
        <div class="st-urow st-rw">
          {session ? (
            <>
              <span class="st-lab">{r.agents[0] && <AgentMark agent={r.agents[0]} size={12} />}<b class="st-ell">{r.label}</b></span>
              {models && <span class="st-mono st-h st-ell">{r.models.join('  ')}</span>}
              <span class="st-mono st-h">{r.started !== undefined && startWords(r.started, zone)}</span>
              <span class="st-mono">{r.ran !== undefined && ran(r.ran)}</span>
            </>
          ) : (
            <>
              <span class="st-ell">{r.label}</span>
              <span class="st-mks">{r.agents.map((a) => <AgentMark key={a} agent={a} size={12} />)}</span>
              {group !== 'model' && <span class="st-mono st-h st-ell">{r.models.join('  ')}</span>}
            </>
          )}
          <span class="st-bw">
            {!r.more && (
              <span key={r.total / max + TYPES.map((t) => ':' + r.parts[t.key]).join('')} class={'st-pbar st-gw' + tip((r.total / max) * 100) + (r.today && live ? ' livetip' : '')} style={{ width: (r.total / max) * 100 + '%' }}>
                {types.map((t) => r.parts[t.key] > 0 && <i key={t.key} class={'st-pseg ' + t.cls} style={{ flexGrow: r.parts[t.key] }} />)}
              </span>
            )}
          </span>
          <span class="st-num"><Count text={exact(r.total)} /></span>
        </div>
        {open && !r.more && (
          <div class="st-det">
            <div class="st-drow parts">
              <span class="st-sub">{r.sub !== undefined && <><em>Sub-agents<s>{pct(r.sub, r.total)}</s></em><span class="st-num l">{exact(r.sub)}</span></>}</span>
              <span class="st-pcols">
                {types.map((t) => r.parts[t.key] > 0 && (
                  <span key={t.key} data-type={t.key}><em><Swatch cls={t.cls} />{t.label}</em><span class="st-num l">{exact(r.parts[t.key])}</span></span>
                ))}
              </span>
            </div>
            {r.detail.map((d) => {
              const width = (d.total / (r.detail[0]?.total || 1)) * 100;
              return (
                <div class="st-drow" key={d.key} data-agent={d.agent}>
                  {group === 'model' ? (
                    <><span class="st-mono st-h st-ell">{d.label}</span><span class="st-mks"><AgentMark agent={d.agent} size={12} /></span></>
                  ) : (
                    <><span /><span class="st-mks"><AgentMark agent={d.agent} size={12} /></span><span class="st-mono st-h st-ell">{d.label}</span></>
                  )}
                  <span class="st-bw"><i class={'st-mbar' + tip(width)} style={{ width: width + '%', '--c': ink(d.agent) }} /></span>
                  <span class="st-num">{exact(d.total)}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }
}

export function UsagePanel({ rows, group, groups, choose, live, zone }: {
  rows: UsageRow[]; group: Group; groups: Group[]; choose: (g: Group) => void; live: boolean; zone: number;
}) {
  const parts = rows.reduce((p, r) => { for (const t of TYPES) p[t.key] += r.parts[t.key]; return p; },
    { input: 0, output: 0, reasoning: 0, cache_write: 0, cache_read: 0, total: 0 } as Parts);
  const types = typesIn(parts);
  const max = Math.max(1, ...rows.filter((r) => !r.more).map((r) => r.total));
  const session = group === 'session';
  // A column the rows have nothing for has no heading either.
  const models = rows.some((r) => r.models.length > 0);
  const look = useMemo<UsageLook>(() => ({ group, types, max, models, live, zone }),
    [group, types.map((t) => t.key).join(), max, models, live, zone]);
  // The open row: the one the pointer rested on, or the one the keyboard is on.
  const [open, setOpen] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const rest = useRef<{ key: string | null; timer: number }>({ key: null, timer: 0 });
  // Where the row that opens stood, so the row stays under the pointer while the one open before it closes.
  const held = useRef<{ key: string; top: number } | null>(null);
  const rowAt = (key: string) => list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
  const openRow = (key: string | null) => {
    const el = key && rowAt(key);
    held.current = el && key ? { key, top: el.getBoundingClientRect().top } : null;
    setOpen(key);
  };
  useLayoutEffect(() => {
    const h = held.current, el = h && rowAt(h.key);
    held.current = null;
    if (!h || !el) return;
    const moved = el.getBoundingClientRect().top - h.top, scroller = el.closest<HTMLElement>('.statistics');
    if (moved && scroller) scroller.scrollTop += moved;
  }, [open]);
  useEffect(() => () => clearTimeout(rest.current.timer), []);
  useEffect(() => setOpen(null), [group]);
  const keyAt = (t: EventTarget | null) => {
    const el = t instanceof Element ? t.closest<HTMLElement>('.st-ug') : null;
    return el && !el.classList.contains('more') ? el.dataset.row ?? null : null;
  };
  const move = (e: PointerEvent) => {
    const key = keyAt(e.target), r = rest.current;
    if (key === r.key) return;
    clearTimeout(r.timer);
    r.key = key;
    if (key && key !== open) r.timer = window.setTimeout(() => openRow(key), REST_MS);
  };
  const leave = () => {
    clearTimeout(rest.current.timer);
    rest.current.key = null;
    if (!list.current?.contains(document.activeElement)) setOpen(null);
  };
  return (
    <Panel title="Usage" className="st-usage-pn"
      head={<span class="st-seg sm" role="group" aria-label="Group usage by">{groups.map((g) => (
        <ActionKey rank={g === group ? "ordinary" : "quiet"} type="button" key={g} class={g === group ? 'on' : ''} aria-pressed={g === group} onClick={() => choose(g)}>{GROUP_WORDS[g]}</ActionKey>
      ))}</span>}>
      <div class={'st-usage by-' + group + (models ? '' : ' no-models')}>
        <div class="st-uhead">
          <span>{GROUP_WORDS[group]}</span>
          {session ? <>{models && <span>Model</span>}<span>Started</span><span>Ran</span></> : group === 'model' ? <span>Agent</span> : <><span>Agents</span><span>Models</span></>}
          <span class="st-lgs">{types.map((t) => <span class="st-lg" key={t.key} data-type={t.key}><Swatch cls={t.cls} />{t.label}</span>)}</span>
          <span class="r">Total</span>
        </div>
        <div class="st-ulist" ref={list} onPointerMove={move} onPointerLeave={leave}
          onFocusIn={(e) => { const key = keyAt(e.target); if (key) openRow(key); }}
          onFocusOut={(e) => { if (!list.current?.contains(e.relatedTarget as Node | null) && rest.current.key === null) setOpen(null); }}>
          {rows.map((r, i) => <UsageGroup key={group + r.key} r={r} look={look} open={open === r.key} i={i} />)}
        </div>
      </div>
    </Panel>
  );
}

// ——— Projects ———

export function ProjectsPanel({ rows, name, folder, open }: {
  rows: ProjectRow[]; name: (id: ProjectId) => string; folder: (id: ProjectId) => string | undefined; open: (id: ProjectId) => void;
}) {
  if (!rows.length) return null;
  const max = Math.max(1, ...rows.map((r) => r.total));
  const value = rows.some((r) => r.value !== undefined);
  return (
    <Panel title="Projects" className="st-projects-pn" caps={<span>{rows.length} {rows.length === 1 ? 'project' : 'projects'}</span>}>
      <div class={'st-projects' + (value ? '' : ' no-value')}>
        <div class="st-phd"><span>Project</span><span>Agents</span><span class="r">Sessions</span><span /><span class="r">Total</span>{value && <span class="r">API value</span>}<span /></div>
        {rows.map((r, i) => {
          const width = (r.total / max) * 100;
          return (
            <button type="button" class="st-prow st-rw" key={r.project} style={{ '--i': i }} onClick={() => open(r.project)}
              aria-label={'Show ' + name(r.project) + ' statistics'} data-project={r.project}>
              <span class="st-pn2"><b class="st-ell">{name(r.project)}</b>{folder(r.project) && <em class="st-ell">{folder(r.project)}</em>}</span>
              <span class="st-mks">{r.agents.map((a) => <AgentMark key={a.agent} agent={a.agent} size={13} />)}</span>
              <span class="st-num">{r.sessions > 0 && exact(r.sessions)}</span>
              <span class="st-bw">
                <span key={width + r.agents.map((a) => ':' + a.total).join('')} class={'st-abar st-gw' + tip(width)} style={{ width: width + '%', '--i': i }}>
                  {r.agents.map((a) => <i key={a.agent} class={'st-aseg' + (a.agent === 'opencode' ? ' half' : '')} style={{ flexGrow: a.total, '--c': ink(a.agent) }} />)}
                </span>
              </span>
              <span class="st-num"><Count text={exact(r.total)} /></span>
              {value && <span class="st-num">{r.value !== undefined && <Count text={usd(r.value)} />}</span>}
              <span class="st-k st-ar st-go">{right}</span>
            </button>
          );
        })}
      </div>
    </Panel>
  );
}
