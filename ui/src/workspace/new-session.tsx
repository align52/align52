import { RowSurface } from '../kit/rows.tsx';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Glyph, I, Key, madeAt } from '../ui.tsx';
import { shortcut, tip } from '../keys.ts';
import { usePicker } from '../picker.ts';
import type { Project } from '../../../core/proto/protocol.ts';
import { takeWindowRequest } from '../capture.tsx';
import { uuid7 } from '../client.ts';
import { startAgent } from './deck.tsx';
import { agentName, call, fail, projectWindow, records, runs, show, ui } from './model.ts';

const leaf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
const matches = (word: string, filter: string) => word.toLocaleLowerCase().includes(filter.toLocaleLowerCase());

// A detached plan has no terminals. Its owning workspace consumes the one-use
// request and starts the same session as the terminal tab's agent menu.
const requestPrefix = 'align52.newSession.';
export async function receiveSession(request: string) {
  const {project, agent} = await takeWindowRequest<{project: string; agent: string}>(requestPrefix + request);
  const folder = records.projects.get(project);
  if (folder && runs(records.agents.get(agent))) void startProjectSession(folder, agent).catch(fail);
}

async function startProjectSession(project: Project, agent: string) {
  if (!project.open) await call('project.add', {id: project.id, folder: project.folder});
  if (ui.out.has(project.id) || projectWindow || (ui.only && ui.only !== project.id)) {
    const request = uuid7(), key = requestPrefix + request, at = 'new-session:' + request;
    localStorage.setItem(key, JSON.stringify({project:project.id, agent}));
    try {
      if (ui.out.has(project.id)) await call('host.window', {do: 'front', project:project.id, at});
      else await call('host.show', {surface:'workspace', at});
    } catch (error) {
      localStorage.removeItem(key);
      throw error;
    }
    return;
  }
  show(project.id);
  startAgent(project.id, agent);
}

function SessionMenu({ anchor, close }: { anchor: HTMLButtonElement; close: (restore: boolean) => void }) {
  const panel = usePicker(() => anchor, close);
  const projects = [...records.projects.values()].filter(p => p.kind === 'folder' && p.available);
  const used = new Map(projects.map(p => [p.id, Number(localStorage.getItem('align52.visited.' + p.id))]));
  for (const card of records.cards.values()) {
    if (card.project_id && card.used) used.set(card.project_id, Math.max(card.used, used.get(card.project_id) ?? 0));
  }
  for (const session of records.sessions.values()) {
    used.set(session.project_id, Math.max(madeAt(session.id), used.get(session.project_id) ?? 0));
  }
  const front = projects.some(p => p.id === ui.view) ? ui.view : localStorage.getItem('align52.lastProject');
  projects.sort((a,b) => Number(b.id === front) - Number(a.id === front) || (used.get(b.id) ?? 0) - (used.get(a.id) ?? 0) || a.name.localeCompare(b.name));
  const [picked, pick] = useState(front);
  const project = projects.find(p => p.id === picked) ?? projects[0];
  const [choosing, choose] = useState(false);
  const [filter, filterBy] = useState('');
  const [active, activate] = useState('');
  const lastStarted = new Map<string, number>();
  for (const s of records.sessions.values()) {
    lastStarted.set(s.agent, Math.max(lastStarted.get(s.agent) ?? 0, madeAt(s.id)));
  }
  const lastAgent = localStorage.getItem('align52.lastSessionAgent');
  if (lastAgent) lastStarted.set(lastAgent, Math.max(lastStarted.get(lastAgent) ?? 0, Number(localStorage.getItem('align52.lastSessionTime'))));
  const agents = [...records.agents.values()].filter(runs).sort((a,b) =>
    (lastStarted.get(b.id) ?? 0) - (lastStarted.get(a.id) ?? 0) || agentName(a.id).localeCompare(agentName(b.id)));
  const folders = projects.filter(p => matches(p.name, filter) || matches(leaf(p.folder), filter));
  const choices = agents.filter(a => matches(agentName(a.id), filter) || matches(a.id,filter));
  const rows = !agents.length || !project ? [] : choosing ? folders.map(p => p.id) : ['project', ...choices.map(a => a.id)];
  const current = rows.includes(active) ? active : choosing ? folders[0]?.id : choices[0]?.id;
  useLayoutEffect(() => {
    const row = [...panel.current!.querySelectorAll<HTMLButtonElement>('button')].find(el => el.value === current);
    (row ?? panel.current)?.focus({ preventScroll: true });
    row?.scrollIntoView({block:'nearest'});
  }, [current, choosing, filter]);
  const switchList = (next: boolean) => { choose(next); filterBy(''); activate(''); };
  const keys = (e: KeyboardEvent) => {
    if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey || !agents.length || !project) return;
    if (e.key === 'ArrowRight' && !choosing) switchList(true);
    else if (e.key === 'ArrowLeft' && choosing) switchList(false);
    else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && rows.length) {
      activate(rows[(rows.indexOf(current ?? '') + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]!);
    } else if (e.key === 'Backspace') { filterBy([...filter].slice(0,-1).join('')); activate(''); }
    else if (e.key.length === 1 && (e.key !== ' ' || filter)) { filterBy(filter + e.key); activate(''); }
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return <div ref={panel} id="session-menu" popover="manual" data-picker role="menu" aria-label={choosing ? 'Choose project' : 'New session'}
    tabIndex={-1} class="cap-list agent-list session-menu" onKeyDown={keys}
    onFocusIn={e => { if (e.target instanceof HTMLButtonElement) activate(e.target.value); }}>
    {!agents.length ? <span class="session-message">No agent command found on this machine</span> : !project ?
      <span class="session-message">No project available</span> : <>
      {choosing ? <div class="session-heading">Projects <small>{filter}</small></div> :
        <RowSurface as="button" type="button" value="project" role="menuitem" class="session-project" onClick={() => switchList(true)}>
          {project.name}<small>{leaf(project.folder)}</small><small class="session-query">{filter}</small><I n="chev" />
        </RowSurface>}
      {choosing ? folders.map(p => <RowSurface as="button" key={p.id} type="button" value={p.id} role="menuitem" aria-current={p.id === project.id || undefined}
        onClick={() => { pick(p.id); switchList(false); }}>{p.name}<small>{leaf(p.folder)}</small></RowSurface>) :
        choices.map(a => <RowSurface as="button" key={a.id} type="button" value={a.id} role="menuitem" onClick={() => {
          close(false);
          void startProjectSession(project, a.id).catch(fail);
        }}><Glyph agent={a.id} size={16}/>{agentName(a.id)}</RowSurface>)}
    </>}
  </div>;
}

export function NewSession() {
  const button = useRef<HTMLButtonElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const [expanded, expand] = useState(false);
  useLayoutEffect(() => { if (ui.sheet) expand(false); }, [ui.sheet]);
  const close = (restore: boolean) => {
    expand(false);
    if (restore) (previous.current?.isConnected && previous.current !== document.body ? previous.current : button.current)?.focus();
  };
  return <><button type="button" ref={button} class="newt" aria-label="New session" aria-haspopup="menu" aria-expanded={expanded}
    aria-controls={expanded ? 'session-menu' : undefined} aria-keyshortcuts={shortcut('⌘N')} title={tip('New session', '⌘N')}
    onMouseDown={e => e.preventDefault()} onClick={() => {
      if (expanded) return close(true);
      previous.current = document.activeElement as HTMLElement;
      expand(true);
    }}><span><I n="plus"/><span class="new-session-label">New session</span></span><Key k="⌘N"/></button>
    {expanded && button.current && <SessionMenu anchor={button.current} close={close}/>}</>;
}
