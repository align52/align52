import { NeedsYou } from '../signs/index.tsx';
import { waitingTerminals } from '../terminal-notices.ts';
// The sidebar lists open projects and the sessions in each one. A row focuses its
// terminal, or resumes an ended resumable session. Its menus are the system's.
import { agentStarts } from './deck.tsx';
import * as L from './layout.ts';
import { command } from './main.tsx';
import { type Item, popup } from './menu.ts';
import {
  LOOSE, closeTerminal, closeTab, closeWorkspace, cue, details, focusSession, keepInBackground, label, layout, newTerminal, offersResume, open, popOut, pref, questionOf,
  records, redraw, resumeSession, sessionOf, show, showTerminals, thoughtOf, ui, workspaces,
} from './model.ts';
import { BrandMark, I, Seat, madeAt, when } from '../ui.tsx';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Clock, Shimmer, fontOf, roomBeside, wholeWords } from '../craft/index.tsx';
import { tip } from '../keys.ts';
import { mac } from '../system.ts';
import { MenuButton } from './chrome.tsx';
import { serves } from '../page.ts';
import { StatisticsIcon } from './statistics.tsx';
import { UpdateNotice } from './update.tsx';

const ORDER = { asks: 0, working: 1, ready: 2, failed: 3, ended: 4, shell: 5 } as Record<string, number>;

/** “Craft”: an agent's task in at most two lines of its row, broken between words; longer, its second line ends after
 *  its last whole word that fits, and the whole task shows in its column while the pointer or the keyboard is on the
 *  row (craft/cut.ts). Measured on the next frame after the row's width changes. */
function Task({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, show] = useState(text);
  useLayoutEffect(() => {
    const el = ref.current, row = el?.parentElement;
    if (!el || !row) return;
    let frame = 0;
    const fit = () => show(wholeWords(text, Math.max(0, el.getBoundingClientRect().width - 1), fontOf(getComputedStyle(el)), 2));
    fit();
    const room = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit); });
    room.observe(row);
    return () => { room.disconnect(); cancelAnimationFrame(frame); };
  }, [text]);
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
function Told({ project, id }: { project: string; id: string }) {
  const c = cue(id);
  if (c.s === 'asks') return <p class="craft-facts told-facts"><FactWords kind="waits" words="Waits on you" /></p>;
  if (c.s === 'working') {
    return <p class="craft-facts told-facts"><FactWords kind="work" words={c.words} /></p>;
  }
  return <p class="craft-facts told-facts"><FactWords words={c.words} /></p>;
}

/** The time or running duration at the right of a two-line session row, vertically centred across both lines. */
function ToldTime({ id }: { id: string }) {
  const c = cue(id), s = sessionOf(id), t = thoughtOf(s), q = questionOf(s);
  if (c.s === 'asks') return q ? <span class="told-time">{when(madeAt(q.id))}</span> : null;
  if (c.s === 'working') return t ? <span class="told-time"><Clock since={t.created} form="words" /></span> : null;
  return t ? <span class="told-time">{when(t.updated)}</span> : null;
}

const COMPACT_STATE: Record<string, string> = { asks: 'Waits', working: 'Working', ready: 'Ready', failed: 'Failed', ended: 'Ended' };

/** The short state word in the fixed trailing column of a one-line compact session row. */
function CompactState({ id }: { id: string }) {
  const c = cue(id), word = COMPACT_STATE[c.s] ?? c.words;
  const tint = c.s === 'asks' ? 'waits' : c.s === 'failed' ? 'failed' : c.s === 'ended' ? 'quiet' : undefined;
  return <span class="compact-state" data-tint={tint}>{c.s === 'working' ? <Shimmer>{word}</Shimmer> : word}</span>;
}

function Session({ project, id, bg }: { project: string; id: string; bg: boolean }) {
  const c = cue(id);
  const s = sessionOf(id);
  const t = thoughtOf(s);
  const term = records.terminals.get(id);
  const shell = c.s === 'shell';
  const name = label(id);
  const selected = ui.view === project && L.selectedPane(layout(project))?.active === id;
  // An agent's row follows Settings › Appearance › Session rows (two lines by default, or one compact line); a shell is one line.
  const agentRow = !shell && !!s && !s.local_server;
  const compact = agentRow && pref('session_rows') === 'one_line';
  const told = agentRow && !compact;
  const time = shell || agentRow ? '' : when(t?.updated ?? Date.now());
  // ⌘W closes the terminal in front, which is this row's when it is selected.
  const shut = selected ? tip('Close tab', '⌘W') : 'Close tab';
  const hasTerm = !!term;
  const live = term?.state === 'running' && !ui.stopping.has(id);
  const resumable = offersResume(s);
  const primary = resumable
    ? () => void resumeSession(s!.id)
    : hasTerm
      ? () => focusSession(id)
      : undefined;
  const menu: Item[] = [
    ...(resumable
      ? [{ text: 'Resume session', do: () => void resumeSession(s!.id) }]
      : hasTerm
        ? [{ text: 'Open terminal', do: () => focusSession(id) }]
        : []),
    ...(s ? [{ text: 'Session details', do: () => void details(id) }] : []),
    ...(live && !bg ? [{ text: 'Move to sidebar', do: () => keepInBackground(project, id) }] : []),
    ...(live ? [{ text: 'Stop session', do: () => closeTerminal(project, id, 'stop') }] : []),
    '-' as const, { text: 'Close tab', ...(selected ? { key: '⌘W' } : {}), do: () => closeTab(project, id) },
  ];
  // The cross stands in the row's trailing place, over its time or compact state, on hover and focus: a sibling of
  // the row's button, so neither holds the other, and the row's words and mark stay where they are.
  return (
    <><div class="srow" data-id={id}>
      <button type="button" class={`row s${selected ? ' sel' : ''}${bg ? ' bg' : ''}${shell ? ' shl' : ''}${told ? ' told' : ''}${compact ? ' compact' : ''}`} data-s={c.s} data-local={s?.local_server ? true : undefined} data-id={id} onClick={primary}
        data-reveal={told ? 'down' : undefined}
        onContextMenu={(e) => popup(e, menu)} onKeyDown={(e) => e.key.toLowerCase() === 'i' && !e.metaKey && !e.ctrlKey && details(id) && e.preventDefault()}>
        <Seat agent={s?.agent} started={records.terminals.get(id)?.agent ?? ui.starting.get(id)?.agent} s={c.s} bg={bg} size={told ? 26 : 16} label={`${c.words}${bg ? ', in background' : ''}`} />
        {told ? <span class="lbl"><Task text={name} /><Told project={project} id={id} /></span>
          : compact ? <span class="lbl" title={name}>{name}</span>
          : <span class="lbl" title={s?.local_server ? name + (s.model ? `, ${s.model}` : '') : name}>{s?.local_server
          ? <><span class="session-name">{name}</span><span class="model-name" title={s.model ?? undefined}>{s.model}</span></>
          : name}</span>}
        {bg && <span class="bgi" title="Running in background"><I n="bg" /></span>}
        {told && <ToldTime id={id} />}
        {compact && <CompactState id={id} />}
        {time && <span class="meta">{time}</span>}
      </button>
      <button type="button" class="x" title={shut} aria-label={`Close ${name}`} onClick={() => closeTab(project, id)}><I n="x" /></button>
    </div></>
  );
}

function Workspace({ id, name, folder, waits, loose = false }: { id: string; name: string; folder?: string; waits: boolean; loose?: boolean }) {
  const folded = ui.folded.has(id);
  const rows = (loose ? [id, LOOSE] : [id]).flatMap((project) => {
    const l = layout(project);
    return [...L.tabs(l).filter((t) => t !== L.PROJECT && !t.startsWith('result:') && !L.isPageTab(t) && !records.previews.has(t)).map((t) => ({ t, project, bg: false })),
      ...l.background.map((t) => ({ t, project, bg: true }))];
  })
    .sort((a, b) => (ORDER[cue(a.t).s] ?? 9) - (ORDER[cue(b.t).s] ?? 9) || Number(a.bg) - Number(b.bg));
  const out = ui.out.has(id);
  // A workspace that is out is arranged in its own window: here its row brings that window forward, or closes the workspace.
  const menu: Item[] = out ? [
    { text: 'Show window', do: () => show(id) },
    '-' as const, { text: 'Close project', do: () => closeWorkspace(id) },
  ] : [
    { text: 'New terminal', do: () => newTerminal(id) },
    ...(id === LOOSE ? [] : agentStarts(id)),
    ...(id === LOOSE ? [] : [{ text: 'Open project in new window', ...(ui.view === id ? { key: '⇧⌘N' } : {}), do: () => popOut(id) }, '-' as const, { text: 'Close project', do: () => closeWorkspace(id) }]),
  ];
  return (
    <section class="ws" data-workspace={id}>
      <div class={`row w${ui.view === id ? ' on' : ''}${out ? ' out' : ''}`} onContextMenu={(e) => popup(e, menu)}>
        <button type="button" class="fold" aria-expanded={!folded} aria-label={`${folded ? 'Show' : 'Hide'} the sessions of ${name}`}
          onClick={() => (folded ? ui.folded.delete(id) : ui.folded.add(id), redraw())}>
          <I n="chev" />
        </button>
        <button type="button" class="name" title={folder} aria-current={ui.view === id ? 'page' : undefined} onClick={() => showTerminals(id)}>
          <span class="lbl">{name}</span>{waits && <span title="A terminal waits" role="img" aria-label="A terminal waits"><NeedsYou/></span>}{out && <span class="mark"><I n="window" /></span>}
        </button>
        {!out && id !== LOOSE && <button type="button" class="pop" title="Open project in new window" aria-label="Open project in new window" onClick={() => popOut(id)}><I n="window" /></button>}
      </div>
      {!folded && rows.map(({ t, bg, project }) => <Session key={t} project={project} id={t} bg={bg} />)}
    </section>
  );
}

export function Sidebar() {
  const open_ = workspaces().filter((p) => p.kind === 'folder' || L.tabs(layout(p.id)).length + layout(p.id).background.length > 0);
  const scratch = [...records.projects.values()].find((p) => p.kind === 'scratch');
  const waiting = new Set([...waitingTerminals().keys()].map(id => records.terminals.get(id)?.project_id ?? LOOSE));
  const sidebarAction = ui.slide === 'out' ? 'Show sidebar' : 'Hide sidebar';
  return (
    <aside class="side" id="sidebar" aria-label="Sidebar">
      <div class="side-top" data-tauri-drag-region>
        {!mac && <MenuButton run={command} />}
        <span class="side-brand" aria-hidden="true"><BrandMark size={16} /></span>
        <button type="button" class="ib" title={tip(sidebarAction, '⌃⌘S')} aria-label={sidebarAction} onClick={() => command('sidebar')}><I n="sidebar" /></button>
      </div>
      <nav class="tree" aria-label="Projects">
        {serves('usage.read') && <button type="button" class={`row stat-place${ui.view === 'statistics' ? ' sel' : ''}`} aria-current={ui.view === 'statistics' ? 'page' : undefined}
          onClick={() => show('statistics')}><StatisticsIcon/><span class="lbl">Statistics</span></button>}
        <div class="sec"><span>Projects</span></div>
        {open_.filter((p) => p.kind === 'folder').map((p) => <Workspace key={p.id} id={p.id} name={p.name} folder={p.folder} waits={waiting.has(p.id)} />)}
        <button type="button" class="row new-project" title={tip('New project', '⌘O')} onClick={() => open({ kind: 'open-workspace' })}><I n="plus" /><span class="lbl">New project</span></button>
        <Workspace id={scratch?.id ?? LOOSE} name={scratch?.name ?? 'Scratch'} loose={!!scratch} waits={waiting.has(scratch?.id ?? LOOSE) || waiting.has(LOOSE)} />
      </nav>
      <UpdateNotice />
    </aside>
  );
}