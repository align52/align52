import { Key as ActionKey } from '../kit/key.tsx';
import { Failed } from '../signs/index.tsx';
import { waitingTerminals } from '../terminal-notices.ts';
// The sidebar lists open projects and the sessions in each one. A row focuses its
// terminal, or resumes an ended resumable session. Its menus are the system's.
import { agentStarts } from './deck.tsx';
import * as L from './layout.ts';
import { command } from './main.tsx';
import { type Item, popup } from './menu.ts';
import {
  LOOSE, core, page, closeTab, closeWorkspace, cue, focusSession, label, layout, newTerminal, offersResume, open, popOut, pref, questionOf,
  records, redraw, rowAction, selectTab, sessionOf, show, showTerminals, thoughtOf, ui, workspaces,
} from './model.ts';
import { type Checkout, memberKey, projectGroups } from './project-members.ts';
import { pageLive } from './target-pages.ts';
import { LOCAL_TARGET, recordKey } from '../client.ts';
import { type SessionEnvPresentation, envStore } from './environments.ts';
import { isRemoteTab, tabTargetOf } from './environments-live.ts';
import { pageWaits, reopenPage } from './page-strips.tsx';
import { BrandMark, I, Key, Ring, Seat, madeAt, when } from '../ui.tsx';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Clock, Shimmer, fontOf, roomBeside, wholeWords } from '../craft/index.tsx';
import { spell, tip } from '../keys.ts';
import { mac } from '../system.ts';
import { MenuButton } from './chrome.tsx';
import { serves } from '../page.ts';
import type { AgentLimits } from '../../../core/proto/protocol.ts';
import { type FootFit, foldLines, footFit, footRings, waitHint, waitWords } from './sidebar-foot.ts';
import { StatisticsIcon, useUsageView } from './statistics.tsx';
import { makerName } from './statistics-usage.ts';
import { notice, UpdateNotice } from './update.tsx';

const ORDER = { asks: 0, working: 1, ready: 2, failed: 3, ended: 4, shell: 5 } as Record<string, number>;

/** “Craft”: an agent's task in at most two lines of its row, broken between words; longer, its second line ends after
 *  its last whole word that fits, and the whole task shows in its column while the pointer or the keyboard is on the
 *  row (craft/cut.ts). Measured on the next frame after the row's width changes. */
function Task({ text, lines = 2 }: { text: string; lines?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, show] = useState(text);
  useLayoutEffect(() => {
    const el = ref.current, row = el?.parentElement;
    if (!el || !row) return;
    let frame = 0;
    const fit = () => show(wholeWords(text, Math.max(0, el.getBoundingClientRect().width - 1), fontOf(getComputedStyle(el)), lines));
    fit();
    const room = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); });
    room.observe(row);
    return () => { room.disconnect(); cancelAnimationFrame(frame); };
  }, [text, lines]);
  return <span ref={ref} class="task" data-name data-full={text} aria-label={shown === text ? undefined : text}>{shown}</span>;
}

/** The words of a row's facts line, on that one line before its time: whole, or cut after their last whole word that
 *  fits, then “…”, and shown whole while the pointer or the keyboard is on them (craft/cut.ts). Measured again on the
 *  next frame when the line or the time beside the words changes its width. */
function FactWords({ words, kind }: { words: string; kind?: 'waits' | 'work' }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, show] = useState(words);
  useLayoutEffect(() => {
    const el = ref.current, line = el?.parentElement;
    if (!el || !line) return;
    let frame = 0;
    const fit = () => show(wholeWords(words, roomBeside(el, line, line.getBoundingClientRect().width), fontOf(getComputedStyle(el)), 1));
    fit();
    const room = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); });
    room.observe(line);
    for (const c of line.children) if (c !== el) room.observe(c);
    return () => { room.disconnect(); cancelAnimationFrame(frame); };
  }, [words]);
  return <span ref={ref} class="told-words" data-tint={kind === 'waits' ? 'waits' : undefined} data-reveal data-name data-full={words}
    aria-label={shown === words ? undefined : words}>{kind === 'work' ? <Shimmer>{shown}</Shimmer> : shown}</span>;
}

/** What a session's row says under its task, on one line: while it works, where it writes (“Writes in Rehearsal timer”)
 *  shimmering; while it waits on the person, that, in amber and still; otherwise its state in words. */
function Told({ target, id, envPres }: { target: string; id: string; envPres: SessionEnvPresentation }) {
  if (envPres.offline) {
    return (
      <p class="craft-facts told-facts env-offline-facts">
        <span>Offline</span>
        {envPres.lastSeenLabel && <span class="env-last-seen">{envPres.lastSeenLabel}</span>}
      </p>
    );
  }
  if (envPres.stateLabel) {
    return <p class="craft-facts told-facts"><FactWords words={envPres.stateLabel} /></p>;
  }
  const c = cue(id, target);
  if (c.s === 'asks') return <p class="craft-facts told-facts"><FactWords kind="waits" words={c.words === 'Prompt waiting' ? c.words : 'Waits on you'} /></p>;
  if (c.s === 'working') {
    return <p class="craft-facts told-facts"><FactWords kind="work" words={c.words} /></p>;
  }
  return <p class="craft-facts told-facts"><FactWords words={c.words} /></p>;
}

/** The time or running duration at the right of a two-line session row, vertically centred across both lines. */
function ToldTime({ id, target }: { id: string; target: string }) {
  const c = cue(id, target), s = sessionOf(id, target), t = thoughtOf(s, target), q = questionOf(s, target);
  if (c.s === 'asks') return q ? <span class="told-time">{when(madeAt(q.id))}</span> : null;
  if (c.s === 'working') return t ? <span class="told-time"><Clock since={t.created} form="words" /></span> : null;
  return t ? <span class="told-time">{when(t.updated)}</span> : null;
}

const COMPACT_STATE: Record<string, string> = { asks: 'Waits', working: 'Working', ready: 'Ready', failed: 'Failed', ended: 'Ended' };

/** The short state word in the fixed trailing column of a one-line compact session row. */
function CompactState({ id, target, envPres }: { id: string; target: string; envPres: SessionEnvPresentation }) {
  if (envPres.offline) return <span class="compact-state" data-tint="quiet">Offline</span>;
  if (envPres.reconnecting) return <span class="compact-state">Reconnecting</span>;
  if (envPres.missingAgent) return <span class="compact-state" data-tint="quiet">No agent</span>;
  const c = cue(id, target), word = c.words === 'Prompt waiting' ? c.words : COMPACT_STATE[c.s] ?? c.words;
  const tint = c.s === 'asks' ? 'waits' : c.s === 'failed' ? 'failed' : c.s === 'ended' ? 'quiet' : undefined;
  return <span class="compact-state" data-tint={tint}>{c.s === 'working' ? <Shimmer>{word}</Shimmer> : word}</span>;
}

function Session({ project, id, bg, source = records.activeTarget }: { project: string; id: string; bg: boolean; source?: string }) {
  const here = source === records.activeTarget;
  const target = here ? tabTargetOf(id) : source;
  const c = cue(id, source);
  const slice = records.forTarget(source);
  envStore.recordLiveCue(target, id, c);
  const envPres = envStore.sessionPresentation(target, id, c);
  const remoteTab = here && isRemoteTab(id);
  const s = sessionOf(id, source);
  const t = thoughtOf(s, source);
  const term = slice.terminals.get(id);
  const shell = c.s === 'shell' && !envPres.missingAgent && !envPres.offline && !envPres.reconnecting;
  const name = label(id, source);
  const selected = here && ui.view === project && L.selectedPane(layout(project))?.active === id;
  // An agent's row follows Settings › Appearance › Session rows (two lines by default, or one compact line); a shell is one line.
  const hasRemoteState = envPres.offline || envPres.reconnecting || envPres.missingAgent;
  const agentRow = (!shell && !!s) || hasRemoteState;
  const compact = agentRow && pref('session_rows') === 'one_line';
  const told = agentRow && !compact;
  const time = shell || agentRow ? '' : when(t?.updated ?? Date.now());
  // ⌘W closes the terminal in front, which is this row's when it is selected.
  const shut = selected ? tip('Close tab', '⌘W') : 'Close tab';
  const hasTerm = !!term;
  const available = !envPres.offline && !envPres.reconnecting && (remoteTab || pageLive(source));
  const live = available && term?.state === 'running' && (!here || !ui.stopping.has(id));
  const resumable = available && offersResume(s, source);
  const act = (action: Parameters<typeof rowAction>[3]) => () => rowAction(source, project, id, action);
  const primary = remoteTab || envPres.missingAgent ? () => selectTab(project, id) :
    resumable ? act('resume') : hasTerm && available ? (here && !envStore.hasRemoteEnvironments() ? () => focusSession(id) : act('open')) : undefined;
  const menu: Item[] = [
    ...(resumable ? [{ text: 'Resume session', do: act('resume') }] :
      hasTerm ? [{ text: 'Open terminal', do: act('open') }] : []),
    ...(s ? [{ text: 'Session details', do: act('details') }] : []),
    ...(live && !bg ? [{ text: 'Move to sidebar', do: act('background') }] : []),
    ...(live ? [{ text: 'Stop session', do: act('stop') }] : []),
    '-' as const, { text: 'Close tab', ...(selected ? { key: '⌘W' } : {}), do: act('close') },
  ];
  // A page a program asked for waits in this session: a quiet sign on the row, and choosing the row shows its strip again.
  const pageAsks = pageWaits(target, id);
  const choose = pageAsks ? () => (reopenPage(target, id), primary?.()) : primary;
  const seatState = envPres.missingAgent || remoteTab
    ? 'shell' as const
    : envPres.offline && envPres.lastSeenState
      ? envPres.lastSeenState
      : c.s;
  const agent = envPres.missingAgent || remoteTab ? undefined : s?.agent;
  const started = envPres.missingAgent || remoteTab ? undefined : term?.agent ?? (here ? ui.starting.get(id)?.agent : undefined);
  const selectedAgent = selected && seatState !== 'shell' && (agent || started);
  const seatLabel = envPres.offline
    ? [envPres.stateLabel, envPres.lastSeenLabel].filter(Boolean).join(', ')
    : envPres.stateLabel ?? `${c.words}${bg ? ', in background' : ''}`;
  // The cross stands in the row's trailing place, over its time or compact state, on hover and focus: a sibling of
  // the row's button, so neither holds the other, and the row's words and mark stay where they are.
  return (
    <><div class="srow" data-id={id} data-target={target !== LOCAL_TARGET ? target : undefined}>
      <button type="button" class={`row s${selected ? ' sel' : ''}${bg ? ' bg' : ''}${shell ? ' shl' : ''}${told ? ' told' : ''}${compact ? ' compact' : ''}${envPres.offline ? ' offline' : ''}`}
        data-s={seatState} data-offline={envPres.offline || undefined} data-remote-state={hasRemoteState || undefined} data-id={id} disabled={!available && !remoteTab} onClick={choose}
        data-reveal={told ? 'down' : undefined}
        onContextMenu={(e) => available && popup(e, menu)} onKeyDown={(e) => {
          if (available && s && e.key.toLowerCase() === 'i' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); act('details')(); }
        }}>
        {selectedAgent ? <i class="st selected-agent" data-s={seatState} role="img" aria-label={seatLabel} title={seatLabel}>
          <Ring agent={selectedAgent} size={20} s={seatState === 'working' || seatState === 'asks' ? seatState : ''}
            tone={seatState === 'asks' ? 'asks' : seatState === 'failed' ? 'fail' : undefined} />
        </i> : <Seat agent={agent} started={started} s={seatState} bg={bg} size={told ? 26 : 16} label={seatLabel} />}
        {told ? (
          <span class="lbl">
            {envPres.tag
              ? <span class="s-head"><span class="task" title={name}>{name}</span><span class="env-tag">{envPres.tag}</span></span>
              : <Task text={name} />}
            <Told target={source} id={id} envPres={envPres} />
          </span>
        ) : (
          <span class="lbl" title={name}>{name}</span>
        )}
        {!told && envPres.tag && <span class="env-tag">{envPres.tag}</span>}
        {pageAsks && <span class="page-asks" role="img" aria-label="Asks to open a page" title="Asks to open a page. Choose the session to see which, and to open it or not." />}
        {bg && <span class="bgi" title="Running in background"><I n="bg" /></span>}
        {told && !hasRemoteState && !envPres.tag && <ToldTime target={source} id={id} />}
        {compact && <CompactState target={source} id={id} envPres={envPres} />}
        {time && <span class="meta">{time}</span>}
      </button>
      {available && <ActionKey square rank="quiet" type="button" class="x" title={shut} aria-label={`Close ${name}`} onClick={remoteTab ? () => closeTab(project, id) : act('close')}><I n="x" /></ActionKey>}
    </div></>
  );
}

function Workspace({ id, name, folder, loose = false, members }: { id: string; name: string; folder?: string; loose?: boolean; members?: Checkout[] }) {
  const first = members?.[0];
  const foldKey = first && first.target !== LOCAL_TARGET ? memberKey(first) : id;
  const folded = ui.folded.has(foldKey);
  const sources = members?.map(m => ({ project: m.project_id, source: m.target })) ??
    (loose ? [id, LOOSE] : [id]).map(project => ({project, source: records.activeTarget}));
  if (first && loose) sources.push({ project: LOOSE, source: first.target });
  const waiting = new Map<string,string>();
  if (folded) for (const {project, source} of sources) {
    if (!pageLive(source)) continue;
    const slice = records.forTarget(source);
    for (const [id, question] of waitingTerminals(source)) {
      const term = slice.terminals.get(id);
      const target = source === records.activeTarget ? tabTargetOf(id) : source;
      if ((term?.project_id ?? LOOSE) !== project || envStore.isTargetOffline(target) || envStore.isTargetReconnecting(target)) continue;
      const agent = slice.sessions.get(question.session_id ?? '')?.agent ?? term?.agent;
      waiting.set(recordKey(source,id), agent ?? 'external');
    }
  }
  const rows = sources.flatMap(({project, source}) => {
    const slice = records.forTarget(source), here = source === records.activeTarget;
    const l = here ? layout(project) : L.normalize(slice.layouts.get(project)?.tree);
    const tabs = L.tabs(l).filter(t => t !== L.PROJECT && !t.startsWith('result:') && !t.startsWith('sandbox-diff:') && !L.isPageTab(t) && !slice.previews.has(t));
    if (!here) for (const t of slice.terminals.values()) {
      if ((t.project_id ?? LOOSE) === project && t.state === 'running' && !tabs.includes(t.id) && !l.background.includes(t.id)) tabs.push(t.id);
    }
    return [...tabs.map(t => ({t, project, source, bg: false})), ...l.background.map(t => ({t, project, source, bg: true}))];
  });
  const order = (r: typeof rows[number]) => {
    const target = r.source === records.activeTarget ? tabTargetOf(r.t) : r.source;
    if (envStore.isTargetOffline(target)) return 1.5;
    if (envStore.isTargetReconnecting(target)) return 1.6;
    if (envStore.missingAgents.has(recordKey(target, r.t))) return 1.7;
    return ORDER[cue(r.t, r.source).s] ?? 9;
  };
  rows.sort((a,b) => order(a) - order(b) || Number(a.bg) - Number(b.bg));
  const selected = sources.some(m => m.source === records.activeTarget && m.project === ui.view);
  const member = members?.find(m => m.target === records.activeTarget) ?? members?.find(m => pageLive(m.target)) ?? first;
  const here = !member || member.target === records.activeTarget;
  const activeId = member?.project_id ?? id;
  const out = here && ui.out.has(activeId);
  const menu: Item[] = !here ? [{ text: 'Open project', do: () => rowAction(member!.target, activeId, '', 'project') }] : out ? [
    { text: 'Show window', do: () => show(activeId) },
    '-' as const, { text: 'Close project', do: () => closeWorkspace(activeId) },
  ] : [
    { text: 'New terminal', do: () => newTerminal(activeId) },
    ...(id === LOOSE ? [] : agentStarts(activeId)),
    ...(id === LOOSE ? [] : [{ text: 'Open project in new window', ...(selected ? { key: '⇧⌘N' } : {}), do: () => popOut(activeId) }, '-' as const, { text: 'Close project', do: () => closeWorkspace(activeId) }]),
  ];
  return (
    <section class="ws" data-workspace={id} data-environment={first?.target}>
      <div class={`row w${selected ? ' on' : ''}${out ? ' out' : ''}`} onContextMenu={(e) => (!member || pageLive(member.target)) && popup(e, menu)}>
        <button type="button" class="fold" aria-expanded={!folded} aria-label={`${folded ? 'Show' : 'Hide'} the sessions of ${name}`}
          onClick={() => (folded ? ui.folded.delete(foldKey) : ui.folded.add(foldKey), redraw())}>
          <I n="chev" />
        </button>
        <button type="button" class="name" title={folder} aria-current={selected ? 'page' : undefined} disabled={!!member && !pageLive(member.target)} onClick={() => here ? showTerminals(activeId) : rowAction(member!.target, activeId, '', 'project')}>
          <span class="lbl">{name}</span>{waiting.size > 0 && <span class="project-wait" role="img" aria-label={waiting.size === 1 ? 'A terminal waits' : waiting.size + ' terminals wait'}>
            <Ring agent={waiting.values().next().value!} s="asks" tone="asks" size={20}/>{waiting.size > 1 && waiting.size}
          </span>}{out && <span class="mark"><I n="window" /></span>}
        </button>
        {here && !out && (!member || pageLive(member.target)) && id !== LOOSE && <ActionKey square rank="quiet" type="button" class="pop" title="Open project in new window" aria-label="Open project in new window" onClick={() => popOut(activeId)}><I n="window" /></ActionKey>}
      </div>
      {!folded && rows.map(({ t, bg, project, source }) => <Session key={recordKey(source,t)} source={source} project={project} id={t} bg={bg} />)}
    </section>
  );
}

/** The sessions that wait on the person, the one whose question is oldest first and those that wait at their own
 *  prompt after them, using the same scoped records as the tree. */
export function footWaits() {
  const waits = [];
  for (const target of records.targets()) {
    if (!pageLive(target)) continue;
    const waiting = waitingTerminals(target);
    for (const term of records.forTarget(target).terminals.values()) {
      if (term.state !== 'running') continue;
      const source = target === records.activeTarget ? tabTargetOf(term.id) : target;
      if (envStore.isTargetOffline(source) || envStore.isTargetReconnecting(source)) continue;
      if (!(sessionOf(term.id,target)?.agent ?? term.agent)) continue;
      const question = waiting.get(term.id);
      if (!question && cue(term.id,target).s !== 'asks') continue;
      waits.push({target, id:term.id, project:term.project_id ?? LOOSE, name:label(term.id,target), since:question ? madeAt(question.id) : Number.MAX_SAFE_INTEGER});
    }
  }
  return waits.sort((a,b) => a.since - b.since);
}

/** An agent as Statistics names it; one the person added, by the name they gave it. */
const agentName = (agent: string) => {
  const maker = makerName(agent);
  return maker !== agent ? maker : records.agents.get(agent)?.name ?? agent;
};
// The last readings, so a foot shown again draws its rings at once while the next read is under way.
let lastLimits: AgentLimits[] | undefined;

/** The foot's one row as its parts measure (sidebar-foot.ts footFit): the width inside its padding less Settings and
 *  the gap before it, and the waits key with its words and with its count alone, both laid out (the one not shown
 *  stands out of the row, unseen), so the answer is the same whatever form is drawn. */
function measureFoot(foot: HTMLElement, rings: number): FootFit {
  const style = getComputedStyle(foot), gap = parseFloat(style.columnGap) || 0;
  const keys = foot.querySelector<HTMLElement>(':scope>.foot-keys');
  const room = foot.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - (keys ? keys.offsetWidth + gap : 0);
  const key = foot.querySelector<HTMLElement>('.foot-waits');
  const words = key?.querySelector<HTMLElement>('.w-words'), count = key?.querySelector<HTMLElement>('.w-count');
  if (!key || !words || !count) return footFit(rings, room, null);
  // The key as drawn, less the form in its row, plus each form: its padding and the ink's own fitting (key-ink.ts) are
  // counted whichever form is drawn, and a word's fractions of a pixel too, which offsetWidth rounds away.
  const width = (e: HTMLElement) => e.getBoundingClientRect().width;
  const rest = width(key) - width(key.dataset.short ? count : words);
  return footFit(rings, room, [Math.ceil(rest + width(words) + gap), Math.ceil(rest + width(count) + gap)]);
}

/** The sidebar's foot: one ring per agent with a weekly reading, filled to the share of its week used, and each the
 *  way into Statistics; “1 waits” only while a session waits on the person, the way to it; Settings. A bar-chart key
 *  opens Statistics while no agent has a reading. A new version's notice stands above the foot, never in its place. */
export function SidebarFoot() {
  const live = ui.ready && core.in && !page.error;
  const reading = useUsageView(undefined, undefined, undefined, live);
  if (reading.view) lastLimits = reading.view.limits;
  const at = Date.now(), zone = -new Date(at).getTimezoneOffset(), limits = reading.view?.limits ?? lastLimits;
  const rings = live && serves('usage.read') ? footRings(limits, at, zone, agentName) : [];
  // Before the first answer the foot cannot tell whether an agent has a reading: it draws no bar-chart key that would
  // leave again under the pointer a moment later.
  const statKey = live && serves('usage.read') && !rings.length && (limits !== undefined || reading.error !== undefined);
  const waits = live ? footWaits() : [];
  const first = waits[0], waitsHint = waitHint(waits.map(w => w.name));
  // The rings are marked together while Statistics is the page in front, the way a selected row is.
  const shown = ui.view === 'statistics' ? 'page' as const : undefined;
  // One row at every width and count: measured before the first paint, and again when a part's width changes (the
  // person's text size).
  const foot = useRef<HTMLElement>(null);
  const [fit, setFit] = useState<FootFit | null>(null);
  const parts = rings.map(r => r.agent).join(' ') + '|' + (first ? waits.length : '');
  useLayoutEffect(() => {
    const el = foot.current;
    if (!el) return;
    const measure = () => setFit(was => {
      const next = measureFoot(el, rings.length);
      return was && was.close === next.close && was.short === next.short && was.shown === next.shown ? was : next;
    });
    measure();
    const watch = new ResizeObserver(measure);
    for (const part of el.querySelectorAll(':scope>.foot-keys,.foot-waits>span')) watch.observe(part);
    return () => watch.disconnect();
  }, [parts]);
  const size = fit?.close ? 20 : 22, drawn = fit ? rings.slice(0, fit.shown) : rings, folded = rings.slice(drawn.length);
  return <>
    {!page.error && core.in && notice() && <UpdateNotice/>}
    <footer class="side-foot" ref={foot} data-close={fit?.close || undefined}>
      {page.error ? <span class="foot-error" title={page.error}><Failed as="span">{page.error}</Failed></span> :
        !core.in ? <span role="status">Starting…</span> : <>
          {rings.length > 0 && <div class="foot-limits">{drawn.map(r =>
            <span class="foot-key" data-agent={r.agent} data-used={r.used === null ? undefined : Math.round(r.used)} key={r.agent}>
              <ActionKey square rank="quiet" aria-label={[r.name, ...r.lines].join(', ')} aria-current={shown} onClick={() => show('statistics')}>
                <Ring agent={r.agent} s="" size={size} used={r.used}/>
              </ActionKey>
              <span class="foot-hint lines" aria-hidden="true"><b>{r.name}</b>{r.lines.map(line => <span key={line}>{line}</span>)}</span>
            </span>)}
            {folded.length > 0 && <span class="foot-key foot-more">
              <ActionKey rank="quiet" aria-label={foldLines(folded).join(', ')} aria-current={shown} onClick={() => show('statistics')}>{'+' + folded.length}</ActionKey>
              <span class="foot-hint lines" aria-hidden="true">{foldLines(folded).map(line => <span key={line}>{line}</span>)}</span>
            </span>}
          </div>}
          {first && <span class="foot-key" data-terminal={first.id}>
            <ActionKey rank="quiet" class="foot-waits" data-short={fit?.short || undefined} aria-label={waitsHint} onClick={() => rowAction(first.target,first.project,first.id,'open')}>
              <span class="w-words">{waitWords(waits.length)}</span><span class="w-count">{waits.length}</span>
            </ActionKey>
            <span class="foot-hint cut" aria-hidden="true"><span>{waitsHint}</span></span>
          </span>}
        </>}
      <span class="foot-keys">
        {statKey && <span class="foot-key">
          <ActionKey square rank="quiet" aria-label="Statistics" aria-current={shown} onClick={() => show('statistics')}><StatisticsIcon/></ActionKey>
          <span class="foot-hint" aria-hidden="true">Statistics</span>
        </span>}
        <span class="foot-key foot-settings">
          <ActionKey square rank="quiet" disabled={!ui.ready} aria-label="Settings" title={'Settings ' + spell('⌘,')} onClick={() => command('settings')}><I n="sliders"/></ActionKey>
          <span class="foot-hint" aria-hidden="true">Settings<Key k="⌘,"/></span>
        </span>
      </span>
    </footer>
  </>;
}

export function Sidebar() {
  const open_ = workspaces().filter((p) => p.kind === 'folder' || L.tabs(layout(p.id)).length + layout(p.id).background.length > 0);
  const scratch = [...records.projects.values()].find((p) => p.kind === 'scratch');
  const sidebarAction = ui.slide === 'out' ? 'Show sidebar' : 'Hide sidebar';
  return (
    <aside class="side" id="sidebar" aria-label="Sidebar">
      <div class="side-top" data-tauri-drag-region>
        {!mac && <MenuButton run={command} />}
        <span class="side-brand" aria-hidden="true"><BrandMark size={16} /></span>
        <ActionKey rank="quiet" square type="button" class="ib" title={tip(sidebarAction, '⌃⌘S')} aria-label={sidebarAction} onClick={() => command('sidebar')}><I n="sidebar" /></ActionKey>
      </div>
      <nav class="tree" aria-label="Projects">
        <div class="sec"><span>Projects</span></div>
        {envStore.hasRemoteEnvironments() ? projectGroups().map(members => {
          const first = members[0]!;
          return <Workspace key={memberKey(first)} id={first.project_id} name={first.name} folder={first.checkout} members={members} />;
        }) : open_.filter((p) => p.kind === 'folder').map((p) => <Workspace key={p.id} id={p.id} name={p.name} folder={p.folder} />)}
        <ActionKey rank="quiet" type="button" class="new-project" title={tip('New project', '⌘O')} onClick={() => open({ kind: 'open-workspace' })}><I n="plus" /><span class="lbl">New project</span></ActionKey>
        {records.allRecords('projects').filter(({target,row}) => target !== records.activeTarget && row.kind === 'scratch' &&
          [...records.forTarget(target).terminals.values()].some(t => t.project_id === row.id || t.project_id == null)).map(({target,row}) =>
          <Workspace key={recordKey(target,row.id)} id={row.id} name={row.name} loose
            members={[{target, project_id:row.id, checkout:row.folder, name:row.name}]} />)}
        <Workspace id={scratch?.id ?? LOOSE} name={scratch?.name ?? 'Scratch'} loose={!!scratch} />
      </nav>
      <SidebarFoot />
    </aside>
  );
}