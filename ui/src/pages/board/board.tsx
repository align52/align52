import { BrandMark, I } from '../../ui.tsx';
import type { ComponentChildren } from 'preact';
import { Thumbnail } from './thumbnail.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useReducer, useState } from 'preact/hooks';
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { call } from '../../page.ts';
import { BinCount, Key, Mark, Name, StateSign } from '../../kit/index.ts';
import { startDevServer, useDevPreview } from '../../workspace/dev-preview.tsx';
import { PageTabView } from '../pane.tsx';
import { PageCanvas } from './canvas.tsx';
import { computeBoardLayout, type StoredPositions } from './layout.ts';
import { reconcileLeaving, visibleStateMap, type LeavingTile } from './leaving.ts';
import { binnedItems, boardCounts, findBoardPage, pageAddress, toKitState } from './model.ts';
import { beginPlacement, confirmPlacement, reconcilePlacement, revertPlacement, type PendingPlaces } from './placement.ts';
import { IdeaBinPane } from './panes.tsx';
import { BoardStills, subscribeBoard, offersPageBoard } from './wire.ts';
import { type Tool } from '../../kit/index.ts';
import { records, rememberProjectPages, runs, serves, ui } from '../../workspace/model.ts';
import { PersonRail, PersonGive, personToolShortcut, createWorkspacePagesCaller, createWorkspacePromptBridge, toGiveSessions, SUPPORTED_AGENTS } from '../person/index.ts';
import '../../workspace/board.css';
import './board.css';

type State = {
  areas: string[];
  pages: BoardPage[];
  tiles: BoardPage[];
  positions: StoredPositions;
  pending: PendingPlaces;
  leaving: Map<string, LeavingTile>;
};
type Action =
  | { type: 'snapshot'; areas: string[]; pages: BoardPage[] }
  | { type: 'dissolved'; name: string }
  | { type: 'place'; op: number; places: StoredPositions }
  | { type: 'confirm-place'; op: number }
  | { type: 'revert-place'; op: number };

function savedPositions(
  tiles: readonly BoardPage[],
  previous: StoredPositions,
  pending: PendingPlaces,
  restored: StoredPositions = {},
): StoredPositions {
  return Object.fromEntries(tiles.flatMap((page) => {
    const name = pageAddress(page);
    const held = pending.get(name)?.place;
    const at = held ?? (Object.hasOwn(restored, name) ? page.place ?? restored[name] : page.place ?? (Object.hasOwn(previous, name) ? previous[name] : undefined));
    return at ? [[name, at]] : [];
  }));
}

function update(state: State, action: Action): State {
  if (action.type === 'dissolved') {
    if (!state.leaving.has(action.name)) return state;
    const leaving = new Map(state.leaving);
    leaving.delete(action.name);
    return { ...state, leaving, tiles: state.tiles.filter((p) => pageAddress(p) !== action.name) };
  }
  if (action.type === 'place') {
    const pending = beginPlacement(state.pending, state.positions, action.op, action.places);
    const saved = savedPositions(state.tiles, state.positions, pending);
    const positions = Object.fromEntries(computeBoardLayout(state.tiles, saved).positions);
    return { ...state, pending, positions };
  }
  if (action.type === 'confirm-place') {
    return { ...state, pending: confirmPlacement(state.pending, state.pages, action.op) };
  }
  if (action.type === 'revert-place') {
    const { pending, restored } = revertPlacement(state.pending, action.op);
    const saved = savedPositions(state.tiles, state.positions, pending, restored);
    const positions = Object.fromEntries(computeBoardLayout(state.tiles, saved).positions);
    return { ...state, pending, positions };
  }
  const pages = action.pages;
  const { leaving } = reconcileLeaving(visibleStateMap(state.pages), pages, state.leaving);
  const old = new Map(state.tiles.map((p) => [pageAddress(p), p]));
  const tiles = pages.flatMap((p) =>
    p.state !== 'idea_bin' ? [p] : leaving.has(pageAddress(p)) ? [old.get(pageAddress(p)) ?? p] : [],
  );
  const pending = reconcilePlacement(state.pending, pages);
  const saved = savedPositions(tiles, state.positions, pending);
  const positions = Object.fromEntries(computeBoardLayout(tiles, saved).positions);
  return { areas: action.areas, pages, tiles, positions, pending, leaving };
}

export type PageBoardProps = {
  project: string;
  projectName: string;
  /** Open a page (or piece) as a tab in the host workspace multiplexer. When omitted, a local tab bar is shown. */
  openPage?: (address: string) => void;
  statistics?: (open: boolean) => void;
  statisticsView?: ComponentChildren;
};

function SelectionActions({page, stills, remove, copy, send}: {page:BoardPage; stills:BoardStills; remove?:()=>void; copy:(text:string)=>void; send:()=>void}) {
  const [note, setNote] = useState<string>();
  const [sketch, setSketch] = useState(false);
  useEffect(() => {
    let active = true;
    if (page.maker.agent === 'you') void stills.get(page).then(content => {
      if (!active) return;
      if ('note' in content) setNote(content.note);
      else if (page.form === 'svg') setSketch(!!new DOMParser().parseFromString(content.markup,'text/html').querySelector('svg.align52-sketch'));
    }, () => {});
    return () => {active = false;};
  }, [page.version, stills]);
  const personal = page.maker.agent === 'you' && page.state === 'draft';
  return <><Key icon={<I n="arrow"/>} onClick={send}>Send to agent</Key>
    <Key icon={<I n="copy"/>} rank="quiet" onClick={() => copy(note ?? pageAddress(page))}>{note !== undefined ? 'Copy text' : 'Copy name'}</Key>
    {remove && <Key icon={<I n="bin"/>} rank="quiet" onClick={remove}>{personal ? 'Delete ' + (note !== undefined ? 'note' : sketch ? 'sketch' : 'page') : 'Move to idea bin'}</Key>}</>;
}

// A page with an explicit place always uses the project record. Remember the
// remaining coordinates so reopening the board does not lay out old tiles as new arrivals.
function automaticPositions(key: string): StoredPositions {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    return Object.fromEntries(Object.entries(saved).filter(([, point]) =>
      point && typeof point === 'object' && 'x' in point && 'y' in point &&
      Number.isFinite(point.x) && Number.isFinite(point.y))) as StoredPositions;
  } catch { return {}; }
}

function ProjectPages({project, projectName, openPage, statistics, statisticsView}: PageBoardProps) {
  const placementKey = 'align52.boardPositions.' + project;
  const initialPositions = useMemo(() => automaticPositions(placementKey), [placementKey]);
  const [state, dispatch] = useReducer(update, initialPositions, positions => ({
    areas:[], pages:[], tiles:[], leaving:new Map(), pending:new Map(), positions,
  }));
  useLayoutEffect(() => {
    if (state.positions === initialPositions) return;
    const automatic = Object.fromEntries(state.tiles.filter(p => !p.place && !state.pending.has(pageAddress(p))).map(p => {
      const name = pageAddress(p);
      return [name,state.positions[name]];
    }));
    try {
      const saved = JSON.stringify(automatic);
      if (saved === '{}') localStorage.removeItem(placementKey);
      else if (localStorage.getItem(placementKey) !== saved) localStorage.setItem(placementKey,saved);
    } catch { /* The in-memory positions still work when local storage is unavailable. */ }
  }, [placementKey, initialPositions, state.tiles, state.positions]);
  const preview = useDevPreview();
  const [selected, select] = useState('');
  const [compose, sendTo] = useState('');
  const [receipt, setReceipt] = useState<{record:string; title:string}>();
  const deletions = useRef<string[]>([]);
  const pending = useRef(false);
  const placeOp = useRef(0);
  const scope = useRef<HTMLElement>(null);
  const act = async (work: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true;
    try { await work(); } catch (reason) { fail(String(reason)); } finally { pending.current = false; }
  };
  const boardFocus = () => scope.current?.querySelector<HTMLElement>('.pb-port')?.focus({preventScroll:true});
  const remove = (page:BoardPage) => act(async () => {
    const record = await caller.edit({project_id:project, edit:{kind:'remove_from_board',name:pageAddress(page),version:page.version}});
    select(''); setBinOpen(false); boardFocus();
    if (page.maker.agent === 'you' && page.state === 'draft') {
      deletions.current.push(record);
      setReceipt({record,title:page.title});
    }
  });
  const undo = () => act(async () => {
    const record = deletions.current.at(-1);
    if (!record) return;
    await call('pages.take_back',{project_id:project,record});
    deletions.current.pop();
    setReceipt(undefined); boardFocus();
  });
  const [binOpen, setBinOpen] = useState(false);
  const [localTabs, setLocalTabs] = useState<string[]>([]);
  const [localActive, setLocalActive] = useState<string | null>(null);
  const [failure, fail] = useState('');
  const [attempt, retry] = useState(0);
  const stills = useMemo(() => new BoardStills(project), [project]);
  useEffect(() => subscribeBoard(project, {
    onSnapshot: snapshot => {
      fail('');
      rememberProjectPages(project, snapshot.pages);
      dispatch({type:'snapshot', areas:snapshot.areas, pages:snapshot.pages});
    },
    onError: e => fail(String(e)),
  }), [project, attempt]);
  useEffect(() => { stills.retain(state.tiles); }, [stills, state.tiles]);
  useEffect(() => () => stills.retain([]), [stills]);

  const [tool, setTool] = useState<Tool>('select');
  const caller = useMemo(createWorkspacePagesCaller, []);
  const bridge = useMemo(() => createWorkspacePromptBridge(project), [project]);
  const writable = serves('pages.upload') && serves('pages.edit');
  const addresses = useMemo(() => state.pages.flatMap(p => [pageAddress(p), ...p.pieces.map(piece => pageAddress(p) + '/' + piece.name)]), [state.pages]);
  const picked = state.pages.find(p => selected === pageAddress(p) || p.pieces.some(piece => pageAddress(p) + '/' + piece.name === selected));
  const chooseTool = (next: Tool) => { preview.close(); setTool(next); setBinOpen(false); };
  const counts = useMemo(() => boardCounts(state.pages), [state.pages]);
  const bin = useMemo(() => binnedItems(state.pages), [state.pages]);
  const open = (address: string) => {
    preview.close();
    select(address);
    setBinOpen(false);
    if (openPage) {
      openPage(address);
      return;
    }
    setLocalTabs(prev => prev.includes(address) ? prev : [address, ...prev]);
    setLocalActive(address);
  };
  const closeLocalTab = (address: string) => {
    setLocalTabs(prev => prev.filter(item => item !== address));
    setLocalActive(prev => prev === address ? null : prev);
    requestAnimationFrame(boardFocus);
  };
  const showBin = binOpen && !counts.empty;
  useEffect(() => {
    if (binOpen && counts.empty) setBinOpen(false);
  }, [binOpen, counts.empty]);
  useEffect(() => {
    if (openPage || !localTabs.length) return;
    const valid = localTabs.filter(addr => findBoardPage(state.pages, addr));
    if (valid.length !== localTabs.length) {
      setLocalTabs(valid);
      if (localActive && !valid.includes(localActive)) setLocalActive(null);
    }
  }, [openPage, localTabs, localActive, state.pages]);
  const board = () => { statistics?.(false); };
  useEffect(() => {
    const escape = (e:KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open], [role=dialog], [data-picker]:popover-open')) return;
      if (localActive) return;
      if (statisticsView) board();
      else if (preview.address) preview.close();
      else if (binOpen) setBinOpen(false);
      else return;
      e.preventDefault(); boardFocus();
    };
    document.addEventListener('keydown',escape);
    return () => document.removeEventListener('keydown',escape);
  }, [statisticsView, binOpen, localActive, preview.address]);
  const localPage = !openPage && localActive ? findBoardPage(state.pages, localActive) : undefined;
  const workspaceEl = <section ref={scope} class="pb-workspace" hidden={!!localActive} onClickCapture={e => {
      if (!(e.target as Element).closest('.pb-receipt')) setReceipt(undefined);
    }} onKeyDown={event => {
      if (event.defaultPrevented || event.isComposing || (event.target as Element).closest('input,textarea,[contenteditable],[role=textbox],dialog')) return;
      if (deletions.current.length && (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault(); void undo(); return;
      }
      if (writable && picked && selected === pageAddress(picked) && picked.state !== 'idea_bin' && tool === 'select'
          && !binOpen && !event.repeat && ['Delete','Backspace'].includes(event.key)) {
        event.preventDefault(); setReceipt(undefined); void remove(picked); return;
      }
      if (receipt && !['Tab','Shift','Meta','Control','Alt'].includes(event.key) && !(event.target as Element).closest('.pb-receipt')) setReceipt(undefined);
      const shortcut = writable && personToolShortcut(event);
      if (shortcut) { event.preventDefault(); chooseTool(shortcut); }
    }} data-side={showBin || undefined} aria-label="Board of pages">
      <header class="pb-line" aria-label="Project page counts">
        {!counts.empty && <><span><b>{counts.visible}</b> {counts.visible === 1 ? 'page' : 'pages'}</span>
        <span><b>{counts.draft}</b> {counts.draft === 1 ? 'draft' : 'drafts'}</span>
        <BinCount count={counts.bin} form="line" onPress={() => {board(); preview.close(); setTool('select'); setBinOpen(true);}}/></>}
        {[...new Set(preview.info?.servers.map(s=>s.address))].map(address=>
          <span key={address} class="kit-server"><Name name={address} copyLabel="Copy preview address" onCopy={bridge.writeClipboard}/>
          <Key rank="quiet" icon={<I n="view"/>} onClick={()=>{board();setTool('select');setBinOpen(false);preview.open(address);}}>Open preview</Key></span>)}
        {preview.info?.command && !preview.info.servers.length &&
          <Key icon={<I n="play"/>} onClick={()=>startDevServer(project,preview.info!.command!)}>Start dev server</Key>}
        {receipt && <span class="pb-receipt" role="status">{receipt.title} deleted<Key rank="quiet" onClick={undo}>Bring back</Key></span>}
        {statistics && <div class="kit-view-switch" role="group" aria-label="Project view">
          <Key icon={<I n="board"/>} cap={statisticsView ? "esc" : undefined} aria-label="Board" rank={statisticsView ? 'quiet' : 'ordinary'} aria-pressed={!statisticsView} onClick={board}>Board</Key>
          <Key icon={<I n="chart"/>} rank={statisticsView ? 'ordinary' : 'quiet'} aria-pressed={!!statisticsView} onClick={() => {preview.close();setBinOpen(false);statistics(true);}}>Statistics</Key>
        </div>}
      </header>
    {statisticsView || <div class="pb-body"><div class="pb-main">
      {failure && <div class="pb-line" role="alert">{failure}<Key onClick={() => retry(n => n+1)}>Reload board</Key></div>}
      <div class="pb-canvas">
      {writable && <div class="pb-tools"><PersonRail tool={tool} onTool={chooseTool}/></div>}
      <PageCanvas project={project} areas={state.areas} index={state.pages} pages={state.tiles} positions={state.positions} leaving={state.leaving}
        selectionKeys={picked && !binOpen && !preview.address && tool === 'select' && <SelectionActions key={picked.version} page={picked} stills={stills}
          copy={text=>void bridge.writeClipboard(text).catch(e=>fail(String(e)))} send={()=>sendTo(selected)} remove={writable ? ()=>void remove(picked) : undefined}/>}
        sendArea={sendTo} selected={selected} select={select} open={open} stills={stills} tool={tool} caller={writable ? caller : undefined}
        addresses={addresses} report={fail} finishDrawing={() => setTool('select')}
        dropArea={(area,places) => {
          const op = ++placeOp.current;
          dispatch({ type: 'place', op, places });
          void caller.edit({project_id:project, edit:{kind:'place_area',area,places}})
            .then(() => dispatch({ type: 'confirm-place', op }), e => { dispatch({ type: 'revert-place', op }); fail(String(e)); });
        }}
        drop={(name,place) => {
          const op = ++placeOp.current;
          dispatch({ type: 'place', op, places: { [name]: place } });
          void caller.edit({project_id: project, edit:{kind:'place', name, place}})
            .then(() => dispatch({ type: 'confirm-place', op }), e => { dispatch({ type: 'revert-place', op }); fail(String(e)); });
        }} dissolved={name => dispatch({type:'dissolved',name})}/>
      </div>
    </div>
    {showBin && <IdeaBinPane items={bin} stills={stills} change={writable ? (item,kind) => act(async () => {
      await caller.edit({project_id:project,edit:{kind,name:item.address,version:item.version}});
    }) : undefined} close={() => setBinOpen(false)} open={open}/>}
    </div>}
    {compose && <PersonGive project={project} name={compose} title={picked && compose === pageAddress(picked) ? picked.title : undefined}
      face={picked && compose === pageAddress(picked) && <Thumbnail page={picked} stills={stills}/>} bridge={bridge} close={()=>sendTo('')}
      sessions={toGiveSessions(project,records.sessions.values(),records.terminals,records.thoughts,ui.stopping)}
      agents={SUPPORTED_AGENTS.filter(a => runs(records.agents.get(a.id))).map(a => a.id)}/>}
  </section>;

  if (openPage || !localTabs.length) return workspaceEl;
  return <div class="page-local-deck">
    <div class="tabs" role="tablist" aria-label="Project pages">
      <div class={`tabw project-tab${!localActive ? ' on' : ''}`} data-surface="page">
        <button type="button" role="tab" class="tab" data-id="project" aria-selected={!localActive}
          onClick={() => setLocalActive(null)}>
          <i class="st project-tab-icon" aria-hidden="true"><BrandMark size={14} class="projectTab-mark"/></i>
          <span class="lbl">Project</span>
        </button>
      </div>
      {localTabs.map(addr => {
        const p = findBoardPage(state.pages, addr);
        const active = localActive === addr;
        const tabTitle = p?.title ?? addr;
        return <div key={addr} class={`tabw page-tab${active ? ' on' : ''}`} data-surface="page">
          <button type="button" role="tab" class="tab" data-id={'page:' + addr} aria-selected={active}
            onClick={() => setLocalActive(addr)}>
            <i class="st" aria-hidden="true">{p && p.maker.agent !== 'you' ? <Mark maker={p.maker.agent} size={14}/> : <I n="pad"/>}</i>
            <span class="lbl">{tabTitle}</span>
            {p && p.state !== 'truth' && <StateSign state={toKitState(p.state)}/>}
          </button>
          <button type="button" class="x" aria-label={`Close ${tabTitle}`} onClick={() => closeLocalTab(addr)}><I n="x"/></button>
        </div>;
      })}
    </div>
    {workspaceEl}
    {localActive && <PageTabView key={localActive} project={project} projectName={projectName} address={localActive}
      page={localPage} onOpenPage={open} onArea={area => {
        setLocalActive(null);
        requestAnimationFrame(() => window.dispatchEvent(new CustomEvent('align52-board-frame', { detail: { project, area } })));
      }} onClose={() => closeLocalTab(localActive)} onRefreshRun={p => stills.refresh(p)}/>}
  </div>;
}

/** Mount once for the active folder board, after the device welcome. Each project owns its own subscription. */
export function PageBoard(props: PageBoardProps) {
  return offersPageBoard() ? <ProjectPages key={props.project} {...props}/> : null;
}
