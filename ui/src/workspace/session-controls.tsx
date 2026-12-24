import { useRef, useState } from 'preact/hooks';
import type { AgentLimits } from '../../../core/proto/protocol.ts';
import { pref, records, serves } from '../page.ts';
import { sessionWeekly, type Placed } from './accounts.ts';
import { useFarLimits } from './far-limits.ts';
import type { PickerPlacement } from '../picker.ts';
import { I } from '../ui.tsx';
import { MenuChip, pendingPref } from './form.tsx';
import { sessionChoice, modelList, nearestPoint, shownChoice, sliderPlace, switchModel, type AgentChoices, type ModelOption, type SessionPick } from './session-choice.ts';
import { useUsageView } from './statistics.tsx';
import { percent } from './statistics-read.ts';
import './session-controls.css';

export function sessionDefaults() {
  const edit = pendingPref('session_defaults');
  return edit?.id === 'session_defaults' ? edit.patch : pref('session_defaults');
}

function selectionFor(agent: string, choices: AgentChoices | undefined, saved: SessionPick | undefined, picked: SessionPick, write: (pick: SessionPick) => void) {
  const state = sessionChoice(choices, saved, picked);
  return {...state, agent, choices, saved, picked,
    chooseModel: (id: string) => choices && write(id ? switchModel(choices, id, state, picked) : {}),
    chooseEffort: (effort: string) => write({...picked, effort}),
  };
}

/** The New session sheet offers the agent started last first. */
export function rememberStart(agent: string) {
  localStorage.setItem('align52.lastSessionAgent', agent);
  localStorage.setItem('align52.lastSessionTime', String(Date.now()));
}

export function useSessionChoice(agent: string, persist?: (pick: SessionPick) => void, useDefaults = true, initial: Record<string, SessionPick> = {},
  destination?: {choices: AgentChoices; saved?: SessionPick}) {
  const choices = destination?.choices ?? records.agents.get(agent)?.choices;
  const [drafts, setDrafts] = useState<Record<string, SessionPick>>(initial);
  const saved = destination ? destination.saved : useDefaults ? sessionDefaults().find(row => row.agent === agent) : undefined;
  const picked = persist ? saved ?? {} : drafts[agent] ?? {};
  const s = selectionFor(agent, choices, saved, picked, persist ?? (pick => setDrafts(rows => ({...rows, [agent]:pick}))));
  // With no inventory from the destination (e.g. a new sandbox), only explicit picks travel there.
  return shownChoice(s, picked, useDefaults || !!destination);
}

export type Selection = ReturnType<typeof selectionFor>;
export const effortName = (s: string) => s === 'xhigh' ? 'XHigh' : s.slice(0,1).toUpperCase() + s.slice(1);
const ink = (agent: string) => ({'--session-ink': `var(--data-${agent}, var(--fg))`});
// Not a model id: the service's ids have no leading space.
const MORE = ' more';

type ModelChoice = {selection: Selection; settings?: boolean; locked?: boolean; placement?: PickerPlacement; rest?: Parameters<typeof MenuChip>[0]['rest']};
export function ModelChip(props: ModelChoice) {
  const [revealed, reveal] = useState(false);
  return modelChip(props, revealed, reveal);
}
/** For an owner that keeps the state of the rows under More models itself. */
export function modelChip({selection: s, settings = false, locked, placement, rest}: ModelChoice, revealed: boolean, reveal: (open: boolean) => void) {
  const {choices} = s;
  if (!choices?.models.length) return null;
  const list = modelList(choices, revealed, s.model);
  const option = (m: ModelOption) => ({value:m.id, label:m.label, content:
    <span class="session-model-option">{m.label}</span>});
  const options: Parameters<typeof MenuChip>[0]['options'] = list.main.map(option);
  if (list.more.length) options.push({value:MORE, label:'More models', expanded:list.open,
    content:<span class="session-model-option session-more">More models<I n="chev"/></span>}, ...list.more.map(m => ({...option(m), collapsed:!list.open})));
  const own = (records.agents.get(s.agent)?.name ?? s.agent) + '’s own';
  const usual = choices.models.find(m => m.id === choices.default_model)?.label;
  if (settings) options.unshift({value:'', label:own, content:<span class="session-model-option">{own}{usual && <small>{usual}</small>}</span>});
  const label = choices.models.find(m => m.id === s.model)?.label ?? own, source = label.lastIndexOf('/') + 1;
  return <MenuChip placement={placement} rest={rest} menuClass="session-models" name={settings ? 'Default model' : 'Model'} label={label}
    face={source ? <><span>{label.slice(0,source)}</span><span>{label.slice(source)}</span></> : undefined}
    value={settings && !s.saved?.model ? '' : s.model ?? ''} options={options} choose={id => id === MORE ? reveal(!list.open) : s.chooseModel(id)} locked={locked}/>;
}

// The last readings of each machine, so a control opened again shows its limit at once while the next read is under
// way, and never another machine's.
const lastLimits = new Map<string, AgentLimits[]>();
/** The limit readings the statistics view reads, once per open control rather than once per highlighted agent: those
 *  of the machine the window is on, where a session started from the control runs, and the other machines' (only to
 *  know whether more than one account of an agent is known). */
export function useLimits(target: string): Limits {
  const enabled = [...records.forTarget(target).agents.values()].some(a => !!a.choices?.models.length);
  const reading = useUsageView(undefined, undefined, undefined, enabled, undefined, target);
  const limits = reading.fresh ? reading.view?.limits : undefined;
  if (limits) lastLimits.set(target, limits);
  const far = useFarLimits(enabled && serves('usage.read'), records.glance?.usage ?? 0);
  return { here: limits ?? lastLimits.get(target), far };
}
export type Limits = { here?: AgentLimits[]; far: Placed[] };

export function WeeklyLimit({agent, limits}: {agent: string; limits?: Limits}) {
  // The account the agent is signed in to now where the session runs, named where more than one account is known.
  const week = sessionWeekly(agent, limits?.here, limits?.far);
  if (!week) return null;
  return <small class="session-weekly">Weekly <i aria-hidden="true" style={{'--used': week.percent+'%'}}/>{percent(week.percent)}
    {week.account && <span class="session-account" title={week.account}>{week.account}</span>}</small>;
}

export function stepEffort(s: Selection, key: string) {
  if (!s.levels.length) return false;
  const index = s.levels.indexOf(s.effort ?? '');
  const next = key === 'ArrowLeft' || key === 'ArrowDown' ? index - 1 : key === 'ArrowRight' || key === 'ArrowUp' ? index + 1 :
    key === 'Home' ? 0 : key === 'End' ? s.levels.length - 1 : undefined;
  if (next === undefined) return false;
  s.chooseEffort(s.levels[Math.max(0, Math.min(s.levels.length - 1, next))]!);
  return true;
}

/** The effort slider: one point per level the model offers, evenly along a track in the agent's colour. A press
 * anywhere on it takes the nearest point, a drag carries the thumb and lets go on the nearest point, ← → step. */
export function EffortSlider({selection: s, locked}: {selection: Selection; locked?: boolean}) {
  const track = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [drag, dragTo] = useState<number>();
  if (!s.levels.length) return null;
  const count = s.levels.length, at = s.levels.indexOf(s.effort ?? '');
  const span = Math.max(1, count - 1);
  const place = (e: PointerEvent) => {
    const box = track.current!.getBoundingClientRect();
    return sliderPlace(e.clientX, box.left, box.width);
  };
  // The thumb stands on the chosen point, or under the pointer while it drags; the track is lit up to it.
  const pos = drag ?? (at < 0 ? 0 : at / span), lit = drag !== undefined || at >= 0;
  const target = drag === undefined ? -1 : nearestPoint(drag, count);
  const release = (e: PointerEvent) => {
    if (!dragging.current) return;
    dragging.current = false;
    dragTo(undefined);
    s.chooseEffort(s.levels[nearestPoint(place(e), count)]!);
  };
  return <div ref={track} class="effort-slider" role="slider" aria-label="Effort" tabIndex={locked ? -1 : 0} data-agent={s.agent}
    aria-disabled={locked || undefined} inert={locked || undefined}
    data-dragging={drag !== undefined || undefined} data-chosen={at >= 0 || undefined}
    aria-valuemin={1} aria-valuemax={count} aria-valuenow={at < 0 ? undefined : at + 1} aria-valuetext={s.effort ? effortName(s.effort) : undefined}
    style={{...ink(s.agent), '--n': count, '--pos': pos}}
    onPointerDown={e => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.dataset.pointer = '';
      e.currentTarget.focus({preventScroll:true});
      dragging.current = true;
      dragTo(place(e));
    }}
    onPointerMove={e => { if (dragging.current) dragTo(place(e)); }}
    onPointerUp={release}
    onLostPointerCapture={() => { if (dragging.current) { dragging.current = false; dragTo(undefined); } }}
    onBlur={e => { delete e.currentTarget.dataset.pointer; }}
    onKeyDown={e => {
      if (e.metaKey || e.ctrlKey || e.altKey || !stepEffort(s, e.key)) return;
      delete e.currentTarget.dataset.pointer;
      e.stopPropagation();
      e.preventDefault();
    }}>
    {s.levels.slice(1).map((level, k) => <i key={level} class="effort-run" aria-hidden="true"
      style={{'--k': k, '--fill': lit ? Math.max(0, Math.min(1, pos * span - k)) : 0, '--dot': Math.min(2.5, 1 + k * .5) + 'px'}}/>)}
    {s.levels.map((level, k) => <span key={level} class="effort-point" style={{'--k': k}}
      data-lit={lit && k <= pos * span + 1e-6 || undefined} data-chosen={k === at || undefined} data-target={k === target || undefined}>
      <i/><b>{effortName(level)}</b>
    </span>)}
    <div class="effort-thumb" aria-hidden="true"><i/></div>
  </div>;
}
