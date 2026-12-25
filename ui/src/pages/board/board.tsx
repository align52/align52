import { BrandMark, I } from '../../ui.tsx';
import type { ComponentChildren } from 'preact';
import { Thumbnail } from './thumbnail.tsx';
import { useLayoutEffect, useEffect, useMemo, useRef, useReducer, useState } from 'preact/hooks';
import type { BinDisk, BoardNote, BoardPage, BoardTidy } from '../../../../core/proto/protocol.ts';
import { call } from '../../page.ts';
import { BinCount, Key, Mark, Name, StateSign } from '../../kit/index.ts';
import { startDevServer, useDevPreview } from '../../workspace/dev-preview.tsx';
import { PageTabView } from '../pane.tsx';
import { BinReading } from './receipt.tsx';
import { PageCanvas, type CanvasJump } from './canvas.tsx';
import { BoardFindPanel } from './find-panel.tsx';
import { shouldOpenBoardSearch, type FindHit } from './find.ts';
import { Machines } from './machines.tsx';
import { BoardList, readListState, writeListState } from './list.tsx';
import type { StoredPositions } from './layout.ts';
import { reconcileLeaving, visibleStateMap, type LeavingTile } from './leaving.ts';
import { binArrivals, binnedItems, boardCounts, boardNotes, emptyBinVersions, findBoardPage, pageAddress, toKitState, type BinnedItem } from './model.ts';
import { beginPlacement, confirmPlacement, reconcilePlacement, revertPlacement, type PendingPlaces } from './placement.ts';
import { useNoteEditor } from './note.tsx';
import { IdeaBinPane, NotesPane } from './panes.tsx';
import { boardConnection, BoardStills, reloadBoard, subscribeBoard, offersPageBoard } from './wire.ts';
import { type Tool } from '../../kit/index.ts';
import { records, rememberProjectPages, runs, serves, ui } from '../../workspace/model.ts';
import { PersonRail, PersonGive, personToolShortcut, createWorkspacePagesCaller, createWorkspacePromptBridge, toGiveSessions, SUPPORTED_AGENTS, giveDestinations, defaultGiveDestination, type SendableThing } from '../person/index.ts';
import { noteTitle } from './note-text.ts';
import '../../workspace/board.css';
import '../../workspace/settings.css';
import './board.css';

type State = {
  areas: string[];
  pages: BoardPage[];
  notes: BoardNote[];
  /** Layout keeps the last live version of a retired card until it returns or leaves the index. */
  tiles: BoardPage[];
  vacant: Set<string>;
  binDisk: BinDisk | null;
  tidy: BoardTidy | null;
  positions: StoredPositions;
  pending: PendingPlaces;
  leaving: Map<string, LeavingTile>;
};
type Action =
  | { type: 'snapshot'; areas: string[]; pages: BoardPage[]; notes: BoardNote[]; binDisk: BinDisk | null; tidy: BoardTidy | null }
  | { type: 'dissolved'; name: string }
  | { type: 'place'; op: number; places: StoredPositions }
  | { type: 'confirm-place'; op: number }
  | { type: 'revert-place'; op: number };

/** The places the person gave: where the person moved an area as a whole, shared by its pages. Every card takes its place
 *  from the board's order, so nothing else is remembered. */
function savedPositions(tiles: readonly BoardPage[], pending: PendingPlaces): StoredPositions {
  return Object.fromEntries(tiles.flatMap((page) => {
    const name = pageAddress(page);
    const at = pending.get(name)?.place ?? page.place;
    return at ? [[name, at]] : [];
  }));
}

function update(state: State, action: Action): State {
  if (action.type === 'dissolved') {
    if (!state.leaving.has(action.name)) return state;
    const leaving = new Map(state.leaving);
    leaving.delete(action.name);
    return { ...state, leaving, vacant:new Set(state.vacant).add(action.name) };
  }
  if (action.type === 'place') {
    const pending = beginPlacement(state.pending, state.positions, action.op, action.places);
    return { ...state, pending, positions: savedPositions(state.tiles, pending) };
  }
  if (action.type === 'confirm-place') {
    return { ...state, pending: confirmPlacement(state.pending, state.pages, action.op) };
  }
  if (action.type === 'revert-place') {
    const { pending } = revertPlacement(state.pending, action.op);
    return { ...state, pending, positions: savedPositions(state.tiles, pending) };
  }
  const pages = action.pages;
  const { leaving } = reconcileLeaving(visibleStateMap(state.pages), pages, state.leaving);
  const old = new Map(state.tiles.map((p) => [pageAddress(p), p]));
  const vacant = new Set<string>();
  const tiles = pages.flatMap(p => {
    if (p.state !== 'idea_bin') return [p];
    const name = pageAddress(p), before = old.get(name);
    if (!before) return [];
    if (!leaving.has(name)) vacant.add(name);
    return [before];
  });
  const pending = reconcilePlacement(state.pending, pages);
  const positions = savedPositions(tiles, pending);
  return { areas: action.areas, pages, notes: action.notes, tiles, vacant, binDisk: action.binDisk, tidy: action.tidy, positions, pending, leaving };
}

export type PageBoardProps = {
  project: string;
  projectName: string;
  /** Open a page (or piece) as a tab in the host workspace multiplexer. When omitted, a local tab bar is shown. */
  openPage?: (address: string) => void;
  statistics?: (open: boolean) => void;
  statisticsView?: ComponentChildren;
};

function SelectionActions({page, stills, remove, copy, send}: {page:BoardPage; stills:BoardStills; remove?:()=>void; copy:(text:string)=>void; send?:()=>void}) {
  const [sketch, setSketch] = useState(false);
  useEffect(() => {
    let active = true;
    if (page.maker.agent === 'you' && page.form === 'svg') void stills.get(page).then(content => {
      if (active && 'markup' in content) setSketch(!!new DOMParser().parseFromString(content.markup,'text/html').querySelector('svg.align52-sketch'));
    }, () => {});
    return () => {active = false;};
  }, [page.version, stills]);
  const personal = page.maker.agent === 'you' && page.state === 'draft';
  return <>{send && <Key trailing={<I n="chev"/>} onClick={send}>Send to agent</Key>}
    <Key rank="quiet" onClick={() => copy(pageAddress(page))}>Copy name</Key>
    {remove && <Key rank="quiet" onClick={remove}>{personal ? 'Delete ' + (sketch ? 'sketch' : 'page') : 'Move to idea bin'}</Key>}</>;
}

function storedBinSeen(key: string): number {
  try {
    const raw = Number(localStorage.getItem(key));
    return Number.isFinite(raw) && raw > 0 ? raw : 0;
  } catch { return 0; }
}

function ProjectPages({project, projectName, openPage, statistics, statisticsView}: PageBoardProps) {
  const binSeenKey = 'align52.binSeen.' + project;
  const [state, dispatch] = useReducer(update, null, () => ({
    areas:[], pages:[], notes:[], tiles:[], vacant:new Set<string>(), binDisk:null, tidy:null, leaving:new Map(), pending:new Map(), positions:{},
  }));
  const preview = useDevPreview();
  const [selected, choose] = useState('');
  const [selectedNote, chooseNote] = useState('');
  const select = (name: string) => { choose(name); if (name) chooseNote(''); };
  const selectNote = (id: string) => { chooseNote(id); if (id) choose(''); };
  const [compose, sendTo] = useState('');
  const [receipt, setReceipt] = useState<{title:string; note?:boolean; page?:string; version?:string}>();
  /** What Bring back undoes: a record to take back, or a note to bring back from the idea bin. */
  const deletions = useRef<(string | {note:string; version:string} | {page:string; version:string})[]>([]);
  const localMoves = useRef(new Set<string>());
  const binStep = useRef<((step:number) => void) | null>(null);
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
    select(''); closePane(); boardFocus();
    if (page.maker.agent === 'you' && page.state === 'draft') {
      deletions.current.push(record);
      setReceipt({title:page.title});
    } else localMoves.current.add(record);
  });
  const binNote = (note: BoardNote) => act(async () => {
    const version = await caller.edit({project_id:project, edit:{kind:'bin_note', id:note.id, version:note.version}});
    selectNote(''); boardFocus();
    deletions.current.push({note:note.id, version});
    setReceipt({title:noteTitle(note.text), note:true});
  });
  const undo = () => act(async () => {
    const last = deletions.current.at(-1);
    if (!last) return;
    if (typeof last === 'string') await call('pages.take_back',{project_id:project,record:last});
    else if ('page' in last) {
      // Take back our own single-card edit exactly, including its drag rank. A remote
      // record might cover an entire area, so restore only the named version there.
      if (localMoves.current.has(last.version) && serves('pages.take_back'))
        await call('pages.take_back',{project_id:project,record:last.version});
      else await caller.edit({project_id:project, edit:{kind:'restore_page',name:last.page,version:last.version}});
      localMoves.current.delete(last.version);
    } else await caller.edit({project_id:project, edit:{kind:'restore_note', id:last.note, version:last.version}});
    deletions.current = deletions.current.filter(entry => entry !== last);
    setReceipt(undefined); boardFocus();
  });
  const [side, setSide] = useState<'bin' | 'notes'>();
  const [priced, setPriced] = useState(false);
  const wantsBin = side === 'bin';
  const binOpen = wantsBin && priced;
  const [viewMode, setViewMode] = useState(() => readListState(project).view);
  const [searchOpen, setSearchOpen] = useState(false);
  const [boardQuery, setBoardQuery] = useState('');
  const [listQuery, setListQuery] = useState(() => readListState(project).filter);
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const [canvasJump, setCanvasJump] = useState<CanvasJump>();
  const [binJump, setBinJump] = useState<{ address: string; seq: number }>();
  const jumpSeq = useRef(0);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const held = useMemo(() => boardNotes(state.notes, state.pages), [state.notes, state.pages]);
  const [binSeenAt, setBinSeenAt] = useState(() => storedBinSeen(binSeenKey));
  const [openedBinSince, setOpenedBinSince] = useState<number | null>(null);
  const [localTabs, setLocalTabs] = useState<string[]>([]);
  const [localActive, setLocalActive] = useState<string | null>(null);
  const [failure, fail] = useState('');
  const disconnected = boardConnection();
  const [tool, setTool] = useState<Tool>('select');
  const stills = useMemo(() => new BoardStills(project), [project]);
  const projectOpen = !!records.projects.get(project)?.open;
  useLayoutEffect(() => {
    if (!projectOpen) return;
    return subscribeBoard(project, {
      onSnapshot: snapshot => {
        fail('');
        setPriced(!snapshot.canvasOnly);
        rememberProjectPages(project, snapshot.pages);
        dispatch({type:'snapshot', areas:snapshot.areas, pages:snapshot.pages, notes:snapshot.notes ?? [], binDisk:snapshot.bin_disk ?? null, tidy:snapshot.tidy ?? null});
      },
      onError: e => fail(String(e)),
    }, wantsBin);
  }, [project, projectOpen, wantsBin]);
  useLayoutEffect(() => stills.listenForRuns(), [stills]);
  useEffect(() => { stills.retain(state.tiles.filter(p => !state.vacant.has(pageAddress(p)))); }, [stills, state.tiles, state.vacant]);
  useLayoutEffect(() => {
    const tab = scope.current?.closest('[data-board-tab]');
    const park = () => {
      if (!tab?.hasAttribute('hidden')) return;
      choose('');
      chooseNote('');
      setSearchOpen(false);
      setBoardQuery('');
      setSide(undefined);
      setReceipt(undefined);
      setTool('select');
      sendTo('');
    };
    const observer = new MutationObserver(park);
    if (tab) observer.observe(tab,{attributeFilter:['hidden']});
    return () => { observer.disconnect(); stills.retain([]); };
  }, [stills]);

  const caller = useMemo(createWorkspacePagesCaller, []);
  const bridge = useMemo(() => createWorkspacePromptBridge(project), [project]);
  const writable = !disconnected && serves('pages.upload') && serves('pages.edit');
  // Only a confirmed, versioned move can be undone. An external restore, replacement or
  // permanent deletion invalidates that exact version, including its keyboard shortcut.
  const previous = useRef(state.leaving);
  useLayoutEffect(() => {
    const versions = new Map(state.pages.filter(p => p.state === 'idea_bin').map(p => [pageAddress(p),p.version]));
    deletions.current = deletions.current.filter(item => {
      if (typeof item === 'string' || !('page' in item) || versions.get(item.page) === item.version) return true;
      localMoves.current.delete(item.version);
      return false;
    });
    if (receipt?.page && versions.get(receipt.page) !== receipt.version) setReceipt(undefined);
    for (const [name, {page}] of state.leaving) {
      if (!writable || previous.current.has(name) || page.binned?.automatic) continue;
      deletions.current.push({page:name,version:page.version});
      setReceipt({title:page.title,page:name,version:page.version});
    }
    previous.current = state.leaving;
  }, [state.pages]);
  const picked = state.pages.find(p => p.state !== 'idea_bin' &&
    (selected === pageAddress(p) || p.pieces.some(piece => pageAddress(p) + '/' + piece.name === selected)));
  const chooseTool = (next: Tool) => { preview.close(); setTool(next); closePane(); };
  const counts = useMemo(() => boardCounts(state.pages, state.notes), [state.pages, state.notes]);
  const bin = useMemo(() => binnedItems(state.pages, state.binDisk, state.notes, state.tidy?.due), [state.pages, state.binDisk, state.notes, state.tidy]);
  const pickedNote = state.notes.find(n => n.id === selectedNote && !n.binned);
  const agents = SUPPORTED_AGENTS.filter(a => runs(records.agents.get(a.id))).map(a => a.id);
  /** Where Send to agent offers a thing: its creator session first when that session is live or resumes. */
  const sessionsFor = (thing: SendableThing) =>
    toGiveSessions(project,records.sessions.values(),records.terminals,records.thoughts,ui.stopping,{thing,agents:records.agents});
  const giveTo = pickedNote && defaultGiveDestination(giveDestinations(project, sessionsFor(pickedNote), agents, bridge));
  const composedNote = compose && !findBoardPage(state.pages, compose) ? state.notes.find(n => n.id === compose) : undefined;
  const composedPage = picked && compose === pageAddress(picked) ? picked : undefined;
  const arrivals = useMemo(() => binArrivals(bin, binSeenAt), [bin, binSeenAt]);
  const markBinSeen = (at: number) => {
    setBinSeenAt(at);
    try { localStorage.setItem(binSeenKey, String(at)); } catch { /* ignore storage errors */ }
  };
  const closePane = () => {
    if (held.project.some(n => n.id === selectedNote)) chooseNote('');
    setSide(undefined);
    setOpenedBinSince(null);
  };
  const openBin = () => {
    board();
    preview.close();
    setTool('select');
    if (wantsBin) {
      closePane();
      return;
    }
    setOpenedBinSince(binSeenAt);
    markBinSeen(Math.max(Date.now(), arrivals.latest));
    selectNote('');
    setSide('bin');
  };
  useEffect(() => {
    if (binOpen && arrivals.latest > binSeenAt) {
      markBinSeen(Math.max(Date.now(), arrivals.latest));
    }
  }, [binOpen, arrivals.latest, binSeenAt]);
  const open = (address: string) => {
    preview.close();
    select(address);
    closePane();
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
  const editor = useNoteEditor(project, state.notes, writable ? caller : undefined, tool,
    id => { select(''); selectNote(id); }, () => { setTool('select'); boardFocus(); }, binNote, fail);
  const writingProject = !!editor.draft && !editor.draft.on;
  const hasNotes = held.project.length > 0 || writingProject || editor.saving;
  const notesOpen = side === 'notes' && hasNotes;
  useLayoutEffect(() => {
    if (writingProject) setSide('notes');
    else if (side === 'notes' && !hasNotes) setSide(undefined);
  }, [writingProject, side, hasNotes]);
  const toggleNotes = () => {
    board();
    preview.close();
    setTool('select');
    closePane();
    if (!notesOpen) { select(''); selectNote(''); setSide('notes'); }
  };
  const noteKeys = !disconnected && pickedNote && !binOpen && !preview.address && tool === 'select' && <>
    {writable && <Key onClick={() => editor.start(held.holder.get(pickedNote.id), pickedNote)}>Edit note</Key>}
    <Key icon={giveTo ? <Mark maker={giveTo.maker} size={14}/> : <I n="arrow"/>} onClick={() => sendTo(pickedNote.id)}>
      {'Send to ' + (giveTo ? giveTo.group === 'New session' ? giveTo.label : giveTo.group : 'agent')}</Key>
    {writable && <Key rank="quiet" onClick={() => void binNote(pickedNote)}>Move to idea bin</Key>}</>;
  useEffect(() => {
    if (openPage || !localTabs.length) return;
    const valid = localTabs.filter(addr => findBoardPage(state.pages, addr));
    if (valid.length !== localTabs.length) {
      setLocalTabs(valid);
      if (localActive && !valid.includes(localActive)) setLocalActive(null);
    }
  }, [openPage, localTabs, localActive, state.pages]);
  const board = () => { statistics?.(false); };
  const hasBoardContent = !counts.empty || binOpen || hasNotes;
  const searchActive = !statisticsView && (viewMode === 'board' ? searchOpen : (searchOpen || listQuery.trim().length > 0));
  const searchInput = useMemo(() => ({ areas: state.areas, pages: state.pages, notes: state.notes, bin }), [state.areas, state.pages, state.notes, bin]);

  useEffect(() => {
    writeListState(project, { view: viewMode });
  }, [project, viewMode]);

  // Breadcrumb or tab menu "Show area on board" must switch back from List or Statistics first.
  useEffect(() => {
    const onFrame = (event: Event) => {
      const detail = (event as CustomEvent<{ project: string; area: string }>).detail;
      if (!detail || detail.project !== project) return;
      if (statisticsView) statistics?.(false);
      if (viewMode !== 'board') {
        setSearchOpen(false);
        setBoardQuery('');
        setViewMode('board');
        setCanvasJump({ kind: 'area', area: detail.area, seq: ++jumpSeq.current });
      }
    };
    window.addEventListener('align52-board-frame', onFrame);
    return () => window.removeEventListener('align52-board-frame', onFrame);
  }, [project, viewMode, statisticsView, statistics]);

  const restoreFocus = () => {
    const prev = returnFocusRef.current;
    returnFocusRef.current = null;
    // The person may have gone on since the search closed, by a click that closed it or by the keyboard.
    const at = document.activeElement;
    if (at && at !== document.body && !at.closest('.pb-find,.pb-find-key')) return;
    if (prev && prev.isConnected && prev.getClientRects().length) {
      prev.focus({ preventScroll: true });
      return;
    }
    const fallback = viewMode === 'list'
      ? scope.current?.querySelector<HTMLElement>('.pb-list-scroll')
      : scope.current?.querySelector<HTMLElement>('.pb-port');
    fallback?.focus({ preventScroll: true });
  };

  const openSearch = (rememberFocus = true) => {
    if (!hasBoardContent || statisticsView) return;
    if (rememberFocus && !searchOpen) {
      const active = document.activeElement;
      returnFocusRef.current = active instanceof HTMLElement ? active : null;
    }
    setSearchOpen(true);
    setSearchFocusSeq((n) => n + 1);
  };

  const closeSearch = (clearList = false) => {
    setSearchOpen(false);
    setBoardQuery('');
    if (clearList) {
      setListQuery('');
      writeListState(project, { filter: '' });
    }
    requestAnimationFrame(restoreFocus);
  };

  const toggleSearch = () => {
    if (statisticsView) {
      statistics?.(false);
      if (hasBoardContent) {
        const active = document.activeElement;
        returnFocusRef.current = active instanceof HTMLElement ? active : null;
        setSearchOpen(true);
        setSearchFocusSeq((n) => n + 1);
      }
      return;
    }
    if (viewMode === 'list') {
      if (searchOpen || listQuery.trim()) closeSearch(true);
      else openSearch(true);
    } else if (searchOpen) {
      closeSearch(false);
    } else {
      openSearch(true);
    }
  };

  const showBoard = () => {
    setSearchOpen(false);
    setBoardQuery('');
    setViewMode('board');
    board();
  };

  const showList = () => {
    preview.close();
    setSearchOpen(false);
    setBoardQuery('');
    setViewMode('list');
    board();
  };

  const openProjectNote = (noteId: string) => {
    preview.close();
    setTool('select');
    select('');
    selectNote(noteId);
    setSide('notes');
  };

  const openBinItem = (item: BinnedItem) => {
    preview.close();
    setTool('select');
    setOpenedBinSince(binSeenAt);
    markBinSeen(Math.max(Date.now(), arrivals.latest));
    selectNote('');
    setSide('bin');
    setBinJump({ address: item.address, seq: ++jumpSeq.current });
  };

  const handleBoardFindChoose = (hit: FindHit) => {
    setSearchOpen(false);
    setBoardQuery('');
    returnFocusRef.current = null;
    if (hit.kind === 'page') {
      preview.close();
      closePane();
      setTool('select');
      setCanvasJump({ kind: 'page', address: hit.address, seq: ++jumpSeq.current });
    } else if (hit.kind === 'area') {
      preview.close();
      closePane();
      setTool('select');
      setCanvasJump({ kind: 'area', area: hit.area, seq: ++jumpSeq.current });
    } else if (hit.kind === 'note') {
      if (hit.holder) {
        preview.close();
        closePane();
        setTool('select');
        setCanvasJump({ kind: 'page', address: hit.holder, noteId: hit.note.id, seq: ++jumpSeq.current });
      } else {
        openProjectNote(hit.note.id);
      }
    } else {
      openBinItem(hit.item);
    }
  };

  const handleShowOnBoard = (address: string) => {
    preview.close();
    closePane();
    setTool('select');
    setSearchOpen(false);
    setBoardQuery('');
    setViewMode('board');
    board();
    setCanvasJump({ kind: 'page', address, seq: ++jumpSeq.current });
  };

  useEffect(() => {
    const onSlash = (event: KeyboardEvent) => {
      const root = scope.current;
      if (viewMode === 'machines' || !root || !root.getClientRects().length) return;
      const target = event.target instanceof Element ? event.target : null;
      const active = document.activeElement instanceof Element ? document.activeElement : null;
      const probe = target ?? active;
      const insideBoard =
        (!!probe && root.contains(probe)) ||
        (probe === document.body && !document.querySelector('.xterm'));
      const inEditable = !!probe?.closest('input,textarea,select,[contenteditable],[role=textbox]');
      const inTerminal = !!probe?.closest('.xterm') || !!active?.closest('.xterm');
      const inDialogOrPopover = !!document.querySelector('dialog[open],[role=dialog],[popover]:popover-open,.sheet');
      if (!shouldOpenBoardSearch({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        repeat: event.repeat,
        defaultPrevented: event.defaultPrevented,
        isComposing: event.isComposing,
        inEditable,
        inTerminal,
        inDialogOrPopover,
        inStatistics: !!statisticsView,
        inLocalTab: !!localActive,
        writingNote: !!editor.draft,
        boardEmpty: !hasBoardContent,
        insideBoard,
      })) return;
      event.preventDefault();
      openSearch(true);
    };
    document.addEventListener('keydown', onSlash);
    return () => document.removeEventListener('keydown', onSlash);
  }, [statisticsView, localActive, editor.draft, hasBoardContent, searchOpen, viewMode]);

  useLayoutEffect(() => {
    const escape = (e:KeyboardEvent) => {
      if (!scope.current?.getClientRects().length || e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open], [role=dialog], [data-picker]:popover-open')) return;
      if (localActive) return;
      if (!statisticsView && (searchOpen || (viewMode === 'list' && listQuery.trim()))) {
        e.preventDefault();
        closeSearch(viewMode === 'list');
        return;
      }
      if (statisticsView) board();
      else if (preview.address) preview.close();
      else if (wantsBin || notesOpen) closePane();
      else return;
      e.preventDefault();
      if (viewMode === 'list') scope.current?.querySelector<HTMLElement>('.pb-list-scroll')?.focus({preventScroll:true});
      else boardFocus();
    };
    document.addEventListener('keydown',escape);
    return () => document.removeEventListener('keydown',escape);
  }, [statisticsView, wantsBin, notesOpen, selectedNote, held, localActive, preview.address, searchOpen, viewMode, listQuery]);
  const refreshRun = useMemo(() => (page:BoardPage) => stills.refresh(page), [stills]);
  const localPage = !openPage && localActive ? findBoardPage(state.pages, localActive) : undefined;
  const managing = !statisticsView && viewMode === 'machines';
  const returnToSwitch = useRef(false);
  useLayoutEffect(() => {
    if (!returnToSwitch.current) return;
    returnToSwitch.current = false;
    scope.current?.querySelector<HTMLElement>('.kit-view-switch [aria-pressed=true]')?.focus();
  },[managing]);
  const viewSwitch = <div class="kit-view-switch" role="group" aria-label="Project view" onClickCapture={e => {
    // Switching to or from the map replaces the header. Restore focus before
    // the next keystroke, even when WebKit didn't focus the clicked button.
    const button = (e.target as Element).closest('button');
    if (!button) return;
    const machines = button.getAttribute('aria-label') === 'Machines';
    if (machines !== managing) returnToSwitch.current = true;
    else if (machines) button.focus();
  }}>
    <Key icon={<I n="board"/>} cap={statisticsView ? "esc" : undefined} aria-label="Board" rank={!statisticsView && viewMode === 'board' ? 'ordinary' : 'quiet'} aria-pressed={!statisticsView && viewMode === 'board'} onClick={showBoard}>Board</Key>
    <Key icon={<I n="list"/>} aria-label="List" rank={!statisticsView && viewMode === 'list' ? 'ordinary' : 'quiet'} aria-pressed={!statisticsView && viewMode === 'list'} onClick={showList}>List</Key>
    <Key icon={<I n="host"/>} aria-label="Machines" rank={managing ? 'ordinary' : 'quiet'} aria-pressed={managing}
      onClick={() => { preview.close(); closePane(); setSearchOpen(false); setBoardQuery(''); setTool('select'); setViewMode('machines'); board(); }}>Machines</Key>
    {statistics && <Key icon={<I n="chart"/>} rank={statisticsView ? 'ordinary' : 'quiet'} aria-pressed={!!statisticsView} onClick={() => {preview.close();closePane();setSearchOpen(false);setBoardQuery('');statistics(true);}}>Statistics</Key>}
  </div>;
  const workspaceEl = <section ref={scope} class="pb-workspace" hidden={!!localActive} onClickCapture={e => {
      if (!(e.target as Element).closest('.pb-receipt')) setReceipt(undefined);
    }} onKeyDown={event => {
      if (managing || event.defaultPrevented || event.isComposing || (event.target as Element).closest('input,textarea,[contenteditable],[role=textbox],dialog')) return;
      if (writable && deletions.current.length && (event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === 'z') {
        event.preventDefault(); void undo(); return;
      }
      if (viewMode === 'board' && !searchOpen && !statisticsView) {
        if (writable && picked && !picked.publication?.foreign && selected === pageAddress(picked) && picked.state !== 'idea_bin' && tool === 'select'
            && !binOpen && !event.repeat && ['Delete','Backspace'].includes(event.key)) {
          event.preventDefault(); setReceipt(undefined); void remove(picked); return;
        }
        if (writable && pickedNote && tool === 'select' && !binOpen && !event.repeat && ['Delete','Backspace'].includes(event.key)) {
          event.preventDefault(); setReceipt(undefined); void binNote(pickedNote); return;
        }
      }
      if (receipt && !['Tab','Shift','Meta','Control','Alt'].includes(event.key) && !(event.target as Element).closest('.pb-receipt')) setReceipt(undefined);
      const shortcut = viewMode === 'board' && !searchOpen && !statisticsView && writable && personToolShortcut(event);
      if (shortcut) { event.preventDefault(); chooseTool(shortcut); }
    }} data-side={binOpen || notesOpen || undefined} aria-label="Board of pages">
    {managing ? <Machines project={project} pages={state.pages} stills={stills} viewSwitch={viewSwitch}/> : <>
      <header class="pb-line" aria-label="Project page counts">
        {hasBoardContent && <><span><b>{counts.visible}</b> {counts.visible === 1 ? 'page' : 'pages'}</span>
        <span class="pb-drafts-count"><b>{counts.draft}</b> {counts.draft === 1 ? 'draft' : 'drafts'}</span>
        <BinCount count={counts.bin} arrived={binOpen ? 0 : arrivals.count} arrivedBy={binOpen ? [] : arrivals.agents} active={binOpen} form="line" onPress={openBin}>
          <BinReading count={counts.bin} stepRef={binStep}/>
        </BinCount>
        {hasNotes && <Key class="kit-bin" rank="quiet" data-form="line" aria-label={`Notes ${held.project.length}`} aria-pressed={notesOpen} onClick={toggleNotes}>
          <I n="pad"/><span>Notes</span><b>{held.project.length}</b></Key>}
        <Key rank={searchActive ? 'ordinary' : 'quiet'} square class="pb-find-key" aria-label="Find on board" aria-keyshortcuts="/"
          aria-expanded={searchActive} aria-pressed={searchActive} onClick={toggleSearch}><I n="search"/></Key></>}
        {[...new Set(preview.info?.servers.map(s=>s.address))].map(address=>
          <span key={address} class="kit-server"><Name name={address} copyLabel="Copy preview address" onCopy={bridge.writeClipboard}/>
          <Key rank="quiet" icon={<I n="view"/>} onClick={()=>{board();setTool('select');closePane();preview.open(address);}}>Open preview</Key></span>)}
        {preview.info?.command && !preview.info.servers.length &&
          <Key icon={<I n="play"/>} onClick={()=>startDevServer(project,preview.info!.command!)}>Start dev server</Key>}
        <span class="pb-receipt pb-undo" style={{visibility:writable && receipt?.page ? 'visible' : 'hidden'}}>
          <Key rank="quiet" title={receipt?.page && 'Bring back ' + receipt.title} onClick={undo}>Undo</Key></span>
        {writable && receipt && !receipt.page && <span class="pb-receipt" role="status">{receipt.note ? receipt.title : receipt.title + ' deleted'}<Key rank="quiet" onClick={undo}>Bring back</Key></span>}
        {viewSwitch}
      </header>
    {statisticsView || <div class="pb-body"><div class="pb-main">
      {disconnected ? <div class="pb-line" role="status">{disconnected}</div> :
        failure && <div class="pb-line" role="alert">{failure}<Key onClick={() => reloadBoard(project)}>Reload board</Key></div>}
      {viewMode === 'list' ? (
        <BoardList
          project={project} projectName={projectName}
          input={searchInput}
          heldCards={held.cards}
          stills={stills}
          tidy={state.tidy}
          searchOpen={searchOpen}
          focusSeq={searchFocusSeq}
          query={listQuery}
          onQuery={setListQuery}
          onCloseSearch={() => closeSearch(true)}
          onClearSearch={() => { setListQuery(''); writeListState(project, { filter: '' }); }}
          onOpenPage={open}
          onShowOnBoard={handleShowOnBoard}
          onOpenProjectNote={openProjectNote}
          onOpenBinItem={openBinItem}
        />
      ) : (
        <div class="pb-canvas">
        {writable && <div class="pb-tools"><PersonRail tool={tool} onTool={chooseTool}/></div>}
        <PageCanvas project={project} projectName={projectName} areas={state.areas} index={state.pages} pages={state.tiles} vacant={state.vacant} binStep={binStep} positions={state.positions} leaving={state.leaving} tidy={state.tidy}
          selectionKeys={picked && !binOpen && !preview.address && tool === 'select' && <SelectionActions key={picked.version} page={picked} stills={stills}
            copy={text=>void bridge.writeClipboard(text).catch(e=>fail(String(e)))} send={disconnected || picked.publication?.foreign ? undefined : ()=>sendTo(selected)} remove={writable && !picked.publication?.foreign ? ()=>void remove(picked) : undefined}/>}
          sendArea={disconnected ? undefined : sendTo} selected={selected} select={select} open={open} stills={stills} tool={tool} caller={writable ? caller : undefined}
          held={held.cards} editor={editor} selectedNote={selectedNote} selectNote={selectNote} noteKeys={noteKeys}
          report={fail} finishDrawing={() => setTool('select')} jumpTarget={canvasJump}
          dropArea={(area,places) => {
            const op = ++placeOp.current;
            dispatch({ type: 'place', op, places });
            void caller.edit({project_id:project, edit:{kind:'place_area',area,places}})
              .then(() => dispatch({ type: 'confirm-place', op }), e => { dispatch({ type: 'revert-place', op }); fail(String(e)); });
          }} dissolved={name => dispatch({type:'dissolved',name})}/>
        {searchOpen && (
          <BoardFindPanel
            query={boardQuery}
            onQuery={setBoardQuery}
            input={searchInput}
            stills={stills}
            onChoose={handleBoardFindChoose}
            onClose={() => closeSearch(false)}
            onClear={() => setBoardQuery('')}
            focusSeq={searchFocusSeq}
          />
        )}
        </div>
      )}
    </div>
    {notesOpen && <NotesPane notes={held.project} editor={editor} selected={selectedNote} keys={noteKeys} close={closePane}/>}
    {binOpen && <IdeaBinPane items={bin} disk={state.binDisk} unseenSince={openedBinSince} selectedAddress={binJump} stills={stills} change={writable ? (item,kind) => act(async () => {
      await caller.edit({project_id:project,edit:kind === 'restore_note' || kind === 'delete_note' ? {kind,id:item.address,version:item.version}
        : {kind,name:item.address,version:item.version}});
      if (item.note) deletions.current = deletions.current.filter(entry => typeof entry === 'string' || !('note' in entry) || entry.note !== item.address);
    }) : undefined} emptyBin={writable && bin.length > 0 ? () => act(async () => {
      await caller.edit({project_id:project,edit:{kind:'empty_bin',versions:emptyBinVersions(bin)}});
      deletions.current = deletions.current.filter(entry => typeof entry === 'string');
      localMoves.current.clear();
    }) : undefined} close={closePane} open={open}/>}
    </div>}
    </>}
    {compose && <PersonGive project={project} name={compose} version={composedNote?.version ?? composedPage?.version}
      title={composedNote ? noteTitle(composedNote.text) : composedPage?.title} note={!!composedNote}
      face={composedPage && <Thumbnail page={composedPage} stills={stills}/>} bridge={bridge} close={()=>sendTo('')}
      sessions={sessionsFor(composedNote ?? composedPage)} agents={agents}/>}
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
      }} onClose={() => closeLocalTab(localActive)} onRefreshRun={refreshRun}/>}
  </div>;
}

/** Mount once for the active folder board, after the device welcome. Each project owns its own subscription. */
export function PageBoard(props: PageBoardProps) {
  return offersPageBoard() ? <ProjectPages key={props.project} {...props}/> : null;
}
