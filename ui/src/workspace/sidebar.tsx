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
import { BrandMark, I, Key, Ring, Seat, madeAt, when } from '../ui.tsx';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Clock, Shimmer, fontOf, roomBeside, wholeWords } from '../craft/index.tsx';
import { spell, tip } from '../keys.ts';
import { mac } from '../system.ts';
import { MenuButton } from './chrome.tsx';
import { serves } from '../page.ts';
import { StatisticsIcon } from './statistics.tsx';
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
        data-s={seatState} data-offline={envPres.offline || undefined} data-remote-state={hasRemoteState || undefined} data-id={id} disabled={!available && !remoteTab} onClick={primary}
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

/** The live sessions in the foot, using the same scoped records as the tree. */
export function footSessions() {
  const active = [];
  for (const target of records.targets()) {
    if (!pageLive(target)) continue;
    const waiting = waitingTerminals(target);
    for (const term of records.forTarget(target).terminals.values()) {
      if (term.state !== 'running') continue;
      const source = target === records.activeTarget ? tabTargetOf(term.id) : target;
      if (envStore.isTargetOffline(source) || envStore.isTargetReconnecting(source)) continue;
      const session = sessionOf(term.id,target), agent = session?.agent ?? term.agent;
      if (!agent) continue;
      const state = waiting.has(term.id) ? 'asks' : cue(term.id,target).s;
      if (state !== 'asks' && state !== 'working') continue;
      active.push({target, id:term.id, project:term.project_id ?? LOOSE, agent, state, name:label(term.id,target)});
    }
  }
  return active.sort((a,b) => ORDER[a.state]! - ORDER[b.state]!);
}

export function SidebarFoot() {
  const gear = <span class="settings-gear"><ActionKey square rank="quiet" icon={<I n="gear"/>} disabled={!ui.ready}
    aria-label="Settings" title={'Settings ' + spell('⌘,')} onClick={() => command('settings')}>Settings</ActionKey><span class="gear-hint" aria-hidden="true">Settings<Key k="⌘,"/></span></span>;
  if (!page.error && core.in && notice()) return <UpdateNotice gear={gear}/>;
  const sessions = ui.ready && !page.error ? footSessions() : [];
  return <footer class="side-foot">
    {page.error ? <span class="foot-error" title={page.error}><Failed as="span">{page.error}</Failed></span> :
      !core.in ? <span role="status">Starting…</span> : sessions.length > 0 && <>
        <div class="foot-sessions">{sessions.map(s => {
          const title = s.name + (s.state === 'asks' ? ', waiting for you' : ', working');
          return <span class="foot-agent" data-terminal={s.id} key={recordKey(s.target,s.id)}><ActionKey square rank="quiet" aria-label={title} title={title}
            icon={<Ring agent={s.agent} s={s.state} size={22} tone={s.state === 'asks' ? 'asks' : undefined}/>}
            onClick={() => rowAction(s.target,s.project,s.id,'open')}>{s.name}</ActionKey></span>;
        })}</div><span class="foot-count">{sessions.length}</span></>}
    {gear}
  </footer>;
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
        {serves('usage.read') && <button type="button" class={`row stat-place${ui.view === 'statistics' ? ' sel' : ''}`} aria-current={ui.view === 'statistics' ? 'page' : undefined}
          onClick={() => show('statistics')}><StatisticsIcon/><span class="lbl">Statistics</span></button>}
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