import { RunMark } from '../run-receipt.tsx';
import { Key as ActionKey } from '../../kit/key.tsx';
import { Fragment, type ComponentChildren } from 'preact';
import { SelectionTray } from './selection.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardNote, BoardPage } from '../../../../core/proto/protocol.ts';
import { Tile, Key, Mark, type Tool } from '../../kit/index.ts';
import { I } from '../../ui.tsx';
import { GONE } from '../../kit/dither.ts';
import { ZoomControl } from '../../workspace/board-keys.tsx';
import { consumePendingAreaFrame } from '../../workspace/model.ts';
import { useBoardView } from '../../workspace/board-view.ts';
import { snapPoint, worldPosition, type Box, type XY } from '../../workspace/part-canvas.ts';
import { computeBoardLayout, includeEmptyAreas, GRID, TILE_W, TILE_H, AREA_GAP_X, nextDetailLevel, rankOf, type DetailLevel, type StoredPositions, type TileSize } from './layout.ts';
import { BUCKET_WORDS, cardLinks, cardNotes, changedFileCount, pageAddress, makerLabel, formatPageDate, toKitState, type BoardState } from './model.ts';
import { dropOrder, orderOf, ranksFor } from './order.ts';
import type { LeavingTile } from './leaving.ts';
import { Thumbnail } from './thumbnail.tsx';
import { SketchDialog } from '../person/sketch-dialog.tsx';
import { readFile } from '../pane.tsx';
import type { Paper } from '../person/paper.tsx';
import type { PagesCaller } from '../person/store.ts';
import type { BoardStills } from './wire.ts';
import { BoardNoteCard, NoteWriter } from './note.tsx';
import { nextFrame } from '../../frame.ts';
import { noteText, toggleCheck } from './note-text.ts';

type Hand = {id: number; key?: string; area?:string; note?: string; start: XY; origin: XY; moved: boolean};
/** What the hand carries: one card to a point, lifted over the gap its bucket opens where it would land; or a whole
 *  area by an offset. */
type Moving = {key: string; at: XY} | {area: string; delta: XY};
/** A note being written: a new one at the click, or one already on the board. */
type Writing = {key: number; id?: string; version?: string; text: string; original: string; place?: XY; point?: XY; tool: boolean};
type NotePlace = {place: XY; on: string | null};
/** The tile column's width. */
const NOTE_W = TILE_W;
/** How long the trace of a binned note stays: as long as its fade in board.css. */
const GONE_MS = 900;
type CanvasProps = {
  project: string; areas: string[]; index: BoardPage[]; pages: BoardPage[]; positions: StoredPositions; leaving: Map<string, LeavingTile>;
  tool: Tool; caller?: PagesCaller; report: (message:string) => void;
  notes: BoardNote[]; selectedNote: string; selectNote: (id: string) => void; noteKeys?: ComponentChildren; binNote: (note: BoardNote) => void;
  selectionKeys?: ComponentChildren; sendArea:(area:string)=>void; selected: string; select: (name: string) => void; open: (name: string) => void;
  finishDrawing: () => void; dropArea:(area:string,places:Record<string,XY>) => void;
  dissolved: (name: string) => void; stills: BoardStills;
};
const boxStyle = (b: Box) => ({...worldPosition(b), width: b.w + 'px', height: b.h + 'px'});

const shifted = (b: Box, d: XY | undefined) => d ? {...b, x:b.x + d.x, y:b.y + d.y} : b;
const sameSizes = (a: Record<string, TileSize>, b: Record<string, TileSize>) =>
  Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => a[k]?.w === v.w && a[k]?.h === v.h);

export function PageCanvas({project, areas, index, pages, positions, leaving, selected, selectionKeys, sendArea, select, open, dropArea, finishDrawing, dissolved, stills, tool, caller, report,
  notes, selectedNote, selectNote, noteKeys, binNote}: CanvasProps) {
  const view = useBoardView(project, 'pages');
  const [areaKey, setArea] = useState('');
  const [rename, setRename] = useState<string>();
  const chooseArea = (name:string) => { select(''); setArea(name); setRename(undefined); };
  const changeArea = async (bin:boolean) => {
    if (!caller) return;
    const versions = Object.fromEntries(index.filter(p=>p.area === areaKey).map(p=>[pageAddress(p),p.version]));
    try {
      await caller.edit({project_id:project, edit:bin ? {kind:'bin_area',area:areaKey,versions} : {kind:'rename_area',area:areaKey,name:rename!,versions}});
      chooseArea('');
    } catch (e) { report(String(e)); }
  };
  const [detail, setDetail] = useState<DetailLevel>('near');
  const [moving, move] = useState<Moving>();
  const [sizes, setSizes] = useState<Record<string, TileSize>>({});
  /** Areas whose older built pages are unfolded, and cards whose notes are open. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [openNotes, setOpenNotes] = useState<ReadonlySet<string>>(new Set());
  const flip = (set: ReadonlySet<string>, key: string) => { const next = new Set(set); if (!next.delete(key)) next.add(key); return next; };
  const hand = useRef<Hand | null>(null);
  const far = detail === 'overview';
  const empty = !pages.length && !areas.length;

  useLayoutEffect(() => {
    const plane = view.plane.current!;
    const changed = () => {
      const zoom = view.camera.current.z;
      setDetail(level => nextDetailLevel(level, zoom));
    };
    changed();
    plane.addEventListener('boardzoom', changed);
    return () => plane.removeEventListener('boardzoom', changed);
  }, []);
  const firstLayout = useRef(true);
  useLayoutEffect(() => {
    const frameArea = (area: string) => {
      const members = pages.filter(p => p.area === area).map(pageAddress);
      if (members.length) view.fit(members, false, true);
    };
    const pending = !empty ? consumePendingAreaFrame(project) : undefined;
    if (pending) {
      firstLayout.current = false;
      frameArea(pending);
    } else if (!empty && firstLayout.current) {
      firstLayout.current = false;
      // The camera hook restores a previous visit. Fit the first async snapshot only on a fresh camera.
      if (!view.plane.current?.dataset.zoom) view.fit(undefined, true);
    }
    const onFrame = (event: Event) => {
      const detail = (event as CustomEvent<{ project: string; area: string }>).detail;
      if (!detail || detail.project !== project) return;
      consumePendingAreaFrame(project);
      frameArea(detail.area);
    };
    window.addEventListener('align52-board-frame', onFrame);
    return () => window.removeEventListener('align52-board-frame', onFrame);
  }, [empty, pages, project]);


  const serial = useRef(0);
  const [writing, setWriting] = useState<Writing>();
  const written = useRef<Writing | undefined>(undefined);
  const swallow = useRef<Event | undefined>(undefined);
  const [shown, show] = useState<Record<string, {text: string; base: string}>>({});
  const [fresh, setFresh] = useState<{id?: string; text: string; place: XY}>();
  const [moves, setMoves] = useState<Record<string, NotePlace>>({});
  const [dragged, setDragged] = useState<{id: string; at: XY}>();
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [gone, setGone] = useState<{id: string; at: XY; h: number}[]>([]);
  const tiles = useMemo(() => new Map(pages.map(p => [pageAddress(p), p])), [pages]);
  const textOf = (note: BoardNote) => shown[note.id]?.base === note.version ? shown[note.id]!.text : note.text;
  /** A note is on a card (its page or a piece of it) or stands free where the person wrote it. */
  const onOf = (note: BoardNote) => moves[note.id] ? moves[note.id]!.on : note.on ?? null;
  const held = useMemo(() => cardNotes(notes.map(n => moves[n.id] ? {...n, on:moves[n.id]!.on} : n), pages), [notes, moves, pages]);
  const handNotes = useMemo(() => notes.flatMap(note => {
    const place = moves[note.id]?.place ?? note.place;
    return !note.binned && !onOf(note) && place ? [{x:place.x, y:place.y, w:NOTE_W, h:heights[note.id] ?? 74}] : [];
  }), [notes, moves, heights]);
  const links = useMemo(() => cardLinks(pages), [pages]);
  /** Ranks of an order the person dropped, until the board reports them. */
  const [ordered, setOrdered] = useState<ReadonlyMap<string, number>>(new Map());
  const options = {
    sizes, notes:new Map([...held].map(([key, list]) => [key, list.length])), links:new Set(links.on.keys()), open:unfolded,
    obstacles:handNotes, priorStates:new Map(Array.from(leaving, ([key, tile]) => [key, tile.priorState as BoardState])),
  };
  const rest = useMemo(() => includeEmptyAreas(computeBoardLayout(pages, positions, {...options, ranks:ordered}), areas, index, positions),
    [pages, positions, leaving, areas, index, sizes, held, links, unfolded, handNotes, ordered]);
  /** Where a dragged card would land: its bucket's order with the card in its new place, from the cards at rest. */
  const card = moving && 'key' in moving ? moving : undefined;
  const proposal = useMemo(() => {
    const order = card && orderOf(rest.orders, card.key);
    if (!card || !order) return undefined;
    const size = rest.boxes.get(card.key) ?? {w:TILE_W, h:TILE_H};
    return dropOrder(order, card.key, {x:card.at.x + size.w / 2, y:card.at.y + size.h / 2}, rest.boxes);
  }, [card, rest]);
  const proposed = proposal?.join('\n');
  const layout = useMemo(() => {
    const ranks = proposal && ranksFor(pages, proposal, ordered);
    return ranks?.size ? includeEmptyAreas(computeBoardLayout(pages, positions, {...options, ranks:new Map([...ordered, ...ranks])}), areas, index, positions) : rest;
  }, [rest, proposed]);
  // A dropped order holds until the board reports it.
  useEffect(() => {
    const byAddr = new Map(pages.map(p => [pageAddress(p), p]));
    setOrdered(all => {
      const left = [...all].filter(([name, rank]) => byAddr.has(name) && rankOf(byAddr.get(name)!) !== rank);
      return left.length === all.size ? all : new Map(left);
    });
  }, [pages]);
  /** A card dropped settles into its place: the cards slide while it does, and only then. */
  const [settling, settle] = useState(0);
  useEffect(() => { if (!settling) return; const t = setTimeout(() => settle(0), 260); return () => clearTimeout(t); }, [settling]);
  /** The card the pointer is on, or the selected one: the cards it is linked with light up, the rest dim a little. */
  const [hovered, hover] = useState<string>();
  const focus = card ? undefined : hovered ?? (tiles.has(selected) ? selected : undefined);
  const lit = focus ? links.linked.get(focus) : undefined;
  const glow = (name: string) => lit ? {'data-lit':lit.has(name) || undefined, 'data-dim':name !== focus && !lit.has(name) || undefined} : {};
  const pointing = (name: string) => ({onPointerEnter:() => { if (!hand.current?.moved) hover(name); },
    onPointerLeave:() => hover(h => h === name ? undefined : h)});
  /** A link line jumps to its page as Show on board does; a folded page unfolds first. */
  const jumping = useRef<string | undefined>(undefined);
  const frame = (name: string) => { setArea(''); selectNote(''); view.fit(name); select(name); };
  const jump = (name: string) => {
    const page = tiles.get(name);
    if (!page) return;
    if (layout.folded.has(name)) {
      jumping.current = name;
      setUnfolded(set => new Set(set).add(page.area ?? ''));
    } else frame(name);
  };
  useLayoutEffect(() => {
    const name = jumping.current;
    if (name && layout.positions.has(name)) { jumping.current = undefined; frame(name); }
  }, [layout]);
  useLayoutEffect(() => {
    if (!leaving.size) return;
    const plane = view.plane.current!;
    const finish = () => {
      for (const [name] of leaving) {
        const tile = plane.querySelector('[data-board-key="' + CSS.escape(name) + '"] > .kit-tile');
        if (far || layout.folded.has(name) || tile?.getAttribute('data-step') === String(GONE)) dissolved(name);
      }
    };
    const observer = new MutationObserver(finish);
    observer.observe(plane, {subtree:true, attributes:true, attributeFilter:['data-step']});
    finish();
    return () => observer.disconnect();
  }, [leaving, far, layout.folded]);
  // Cards grow with their notes: the order makes room for each card at its measured size.
  useLayoutEffect(() => {
    const plane = view.plane.current!;
    const measure = nextFrame(() => {
      const next: Record<string, TileSize> = {};
      for (const el of plane.querySelectorAll<HTMLElement>(':scope > .pb-tile[data-board-key]')) next[el.dataset.boardKey!] = {w:el.offsetWidth, h:el.offsetHeight};
      setSizes(all => sameSizes(all, next) ? all : next);
    });
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of plane.querySelectorAll(':scope > .pb-tile')) observer.observe(el);
    return () => { observer.disconnect(); measure.cancel(); };
  }, [pages, held, openNotes, layout.folded, detail]);
  /** A card under a point of the board, where a note let go goes in. */
  const cardAt = (p: XY) => [...layout.boxes].find(([key, b]) => tiles.has(key) && !leaving.has(key) &&
    p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h)?.[0];
  /** The offset of an area the hand is carrying, which everything of that area follows. */
  const offsetOf = (area: string | null | undefined) => moving && 'area' in moving && moving.area === area ? moving.delta : undefined;
  const placed = useMemo(() => {
    const out = new Map<string, {at: XY}>();
    let loose = 0;
    for (const note of [...notes].sort((a, b) => a.time - b.time || a.id.localeCompare(b.id))) {
      if (note.binned || onOf(note)) continue;
      const h = heights[note.id] ?? 74, place = moves[note.id]?.place ?? note.place;
      if (dragged?.id === note.id) out.set(note.id, {at:dragged.at});
      else if (place) out.set(note.id, {at:place});
      else {
        out.set(note.id, {at:{x:layout.bounds.x + layout.bounds.w + AREA_GAP_X, y:layout.bounds.y + loose}});
        loose += h + GRID;
      }
    }
    return out;
  }, [notes, moves, dragged, heights, layout]);
  // A moved note keeps its new place until the board reports it.
  useEffect(() => {
    setMoves(all => {
      const left = Object.fromEntries(Object.entries(all).filter(([id, m]) => {
        const note = notes.find(n => n.id === id);
        return !!note && ((note.on ?? null) !== m.on || note.place?.x !== m.place.x || note.place?.y !== m.place.y);
      }));
      return Object.keys(left).length === Object.keys(all).length ? all : left;
    });
    if (fresh?.id && notes.some(n => n.id === fresh.id)) setFresh(undefined);
  }, [notes]);
  // A note that went to the idea bin leaves a dithered trace where it stood for as long as its fade lasts, or until it
  // comes back. The trace goes on a timer, since with effects off the fade never runs and never ends.
  const lastPlaced = useRef(placed);
  useEffect(() => {
    const left = [...lastPlaced.current].filter(([id]) => notes.find(n => n.id === id)?.binned).map(([id, {at}]) => ({id, at, h:heights[id] ?? 74}));
    lastPlaced.current = placed;
    setGone(all => {
      const kept = all.filter(g => !placed.has(g.id));
      return left.length || kept.length !== all.length ? [...kept, ...left] : all;
    });
    if (left.length) setTimeout(() => setGone(all => all.filter(g => !left.includes(g))), GONE_MS);
  }, [placed]);
  const plane = view.plane;
  useLayoutEffect(() => {
    const cards = [...plane.current!.querySelectorAll<HTMLElement>('.pb-note[data-note-id]')];
    const measure = nextFrame(() => {
      const next: Record<string, number> = {};
      for (const card of cards) next[card.dataset.noteId!] = card.offsetHeight;
      setHeights(all => Object.entries(next).some(([id, h]) => all[id] !== h) ? {...all, ...next} : all);
    });
    const observer = new ResizeObserver(measure);
    for (const card of cards) observer.observe(card);
    return () => { observer.disconnect(); measure.cancel(); };
  }, [notes.map(n => n.id).join('\n'), writing?.key, fresh?.id]);

  const write = (next?: Writing) => { written.current = next; setWriting(next); };
  const startWriting = (note: BoardNote, point: XY | undefined, viaTool: boolean) => {
    if (!caller) return;
    const text = textOf(note);
    selectNote('');
    write({key:++serial.current, id:note.id, version:note.version, text, original:text, point, tool:viaTool});
  };
  const finishWriting = async (how: 'escape' | 'away') => {
    const w = written.current;
    if (!w || !caller) return;
    write(undefined);
    if (w.tool) finishDrawing();
    if (how === 'escape' || document.activeElement === document.body) view.port.current?.focus({preventScroll:true});
    const text = noteText(w.text);
    try {
      if (!w.id) {
        if (!text) return;
        setFresh({text, place:w.place!});
        const id = await caller.edit({project_id:project, edit:{kind:'save_note', id:null, version:null, text,
          place:{x:Math.round(w.place!.x), y:Math.round(w.place!.y)}, on:null}});
        setFresh(f => f && !f.id ? {...f, id} : f);
        return;
      }
      const note = notes.find(n => n.id === w.id);
      if (!text) { if (note) binNote({...note, version:w.version!}); return; }
      if (text !== noteText(w.original)) {
        show(all => ({...all, [w.id!]:{text, base:w.version!}}));
        await caller.edit({project_id:project, edit:{kind:'save_note', id:w.id, version:w.version!, text, place:null, on:null}});
      }
      if (how === 'escape') selectNote(w.id);
    } catch (reason) {
      setFresh(undefined);
      if (w.id) show(all => { const {[w.id!]:_, ...rest} = all; return rest; });
      report(String(reason));
    }
  };
  useLayoutEffect(() => {
    if (!writing) return;
    const outside = (e: PointerEvent) => {
      if (e.target instanceof Element && e.target.closest('.pb-note[data-writing]')) return;
      if (written.current?.tool) swallow.current = e;
      void finishWriting('away');
    };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [writing?.key]);
  useLayoutEffect(() => { if (writing?.tool && tool !== 'write') void finishWriting('away'); }, [tool]);
  const tick = (note: BoardNote, line: number) => {
    if (!caller) return;
    const text = toggleCheck(textOf(note), line);
    show(all => ({...all, [note.id]:{text, base:note.version}}));
    caller.edit({project_id:project, edit:{kind:'save_note', id:note.id, version:note.version, text, place:null, on:null}})
      .catch(reason => { show(all => { const {[note.id]:_, ...rest} = all; return rest; }); report(String(reason)); });
  };
  const lastClick = useRef<XY | undefined>(undefined);
  const [sketch, setSketch] = useState<Paper>();
  const areaAt = (at:XY) => layout.areas.find(({box}) => at.x >= box.x && at.x <= box.x+box.w && at.y >= box.y && at.y <= box.y+box.h)?.name;
  useLayoutEffect(() => {
    if (tool !== 'draw' || !caller) return;
    const port = view.port.current!;
    const place = lastClick.current ?? view.world({x:port.clientWidth/2,y:port.clientHeight/2});
    setSketch({id:++serial.current,tool,place,area:areaAt(place)});
  },[tool]);
  const openTile = async (page:BoardPage) => {
    const name = pageAddress(page);
    if (caller && page.form === 'svg' && page.maker.agent === 'you' && !page.selected) {
      try {
        const {bytes} = await readFile(project,name,page.version);
        const source = new TextDecoder().decode(bytes);
        if (new DOMParser().parseFromString(source,'image/svg+xml').documentElement.classList.contains('align52-sketch')) {
          setSketch({id:++serial.current,tool:'draw',place:layout.positions.get(name)!,area:page.area ?? undefined,source,page,original:name});
          return;
        }
      } catch (reason) { report(String(reason)); return; }
    }
    open(name);
  };
  const down = (e: PointerEvent) => {
    if (hand.current || (e.button !== 0 && e.button !== 1) || !(e.target instanceof Element) ||
        e.target.closest('.board-zoom,.pb-selection,.pb-note[data-writing],.kit-edit-name,.pb-fold-key,.pb-notes-key,dialog')) return;
    if (swallow.current === e) { e.preventDefault(); return; }
    const key = e.button === 0 ? e.target.closest<HTMLElement>('[data-board-key]')?.dataset.boardKey : undefined;
    if (e.button === 0) lastClick.current = view.world(view.local(e.clientX,e.clientY));
    const noteId = e.button === 0 ? e.target.closest<HTMLElement>('.pb-note[data-note-id]')?.dataset.noteId : undefined;
    const note = noteId ? notes.find(n => n.id === noteId) : undefined;
    if (note && tool === 'write' && caller) {
      e.preventDefault();
      startWriting(note, {x:e.clientX, y:e.clientY}, true);
      return;
    }
    if (note && tool === 'select') {
      const at = placed.get(note.id)?.at;
      if (!at) return;
      setArea('');
      hand.current = {id:e.pointerId, note:note.id, start:{x:e.clientX, y:e.clientY}, origin:{...at}, moved:false};
      return;
    }
    if (e.button === 0 && tool === 'write' && caller) {
      if (key) return;
      e.preventDefault();
      view.stopFollowing();
      const pointer = view.local(e.clientX, e.clientY);
      const start = view.world(pointer);
      const camera = view.camera.current;
      if (camera.z < 1) {
        Object.assign(camera, {z:1, x:pointer.x-start.x, y:pointer.y-start.y});
        view.draw();
      }
      // The caret starts where the click was: the note's text begins 16 px in and half a line down.
      const at = view.world(pointer);
      firstLayout.current = false;
      selectNote('');
      select('');
      write({key:++serial.current, text:'', original:'', place:{x:at.x - 16, y:at.y - 24}, tool:true});
      return;
    }
    if (key && leaving.has(key)) return;
    const frame = !key && e.button === 0 && caller ? e.target.closest<HTMLElement>('[data-area]') : null;
    const rect = frame?.getBoundingClientRect();
    const onFrame = rect && Math.min(e.clientX-rect.left,rect.right-e.clientX,e.clientY-rect.top,rect.bottom-e.clientY) <= 5;
    const region = (onFrame || e.target.closest('h2')) ? frame?.dataset.area : undefined;
    const area = region && pages.some(p => p.area === region && !leaving.has(pageAddress(p))) ? region : undefined;
    if (!key && !area && e.button === 0) { chooseArea(''); selectNote(''); }
    // A card is dragged within its bucket where the board can be changed; elsewhere the hand moves the board.
    const card = key && caller && layout.positions.has(key) ? key : undefined;
    const origin = card ? layout.positions.get(card)! : view.camera.current;
    hand.current = {id:e.pointerId, key:card, area, start:{x:e.clientX, y:e.clientY}, origin:{...origin}, moved:false};
    if (!key) view.port.current?.focus({preventScroll:true});
  };
  const drag = (e: PointerEvent) => {
    const held = hand.current;
    if (!held || e.pointerId !== held.id) return;
    const dx = e.clientX - held.start.x, dy = e.clientY - held.start.y;
    if (!held.moved && Math.hypot(dx, dy) < 4) return;
    if (!held.moved) {
      held.moved = true;
      try { view.port.current!.setPointerCapture(e.pointerId); } catch { /* synthetic pointers may not capture */ }
      view.stopFollowing();
      hover(undefined);
    }
    if (held.note) {
      const z = view.camera.current.z;
      setDragged({id:held.note, at:{x:held.origin.x + dx/z, y:held.origin.y + dy/z}});
    } else if (held.area) {
      const z = view.camera.current.z;
      move({area:held.area, delta:{x:dx/z, y:dy/z}});
    } else if (held.key) {
      const z = view.camera.current.z;
      move({key:held.key, at:{x:held.origin.x + dx/z, y:held.origin.y + dy/z}});
    } else {
      Object.assign(view.camera.current, {x:held.origin.x+dx, y:held.origin.y+dy});
      view.draw(); view.gestured();
    }
  };
  const end = (e: PointerEvent, commit: boolean) => {
    const held = hand.current;
    if (!held || e.pointerId !== held.id) return;
    hand.current = null;
    if (held.note) {
      setDragged(undefined);
      if (view.port.current?.hasPointerCapture(e.pointerId)) view.port.current.releasePointerCapture(e.pointerId);
      const note = notes.find(n => n.id === held.note);
      if (!commit || !note || !caller) return;
      if (!held.moved) {
        if (selectedNote === note.id) startWriting(note, {x:e.clientX, y:e.clientY}, false);
        else { view.stopFollowing(); selectNote(note.id); }
        return;
      }
      const z = view.camera.current.z;
      const at = snapPoint({x:held.origin.x + (e.clientX-held.start.x)/z, y:held.origin.y + (e.clientY-held.start.y)/z}, GRID);
      // Let go over a card, a note goes into that card; anywhere else it stands where it was let go.
      const card = cardAt(view.world(view.local(e.clientX, e.clientY)));
      const move = card ? {on:card, place:{x:0, y:0}} : {on:null, place:at};
      setMoves(all => ({...all, [note.id]:move}));
      caller.edit({project_id:project, edit:{kind:'place_note', id:note.id, ...move}}).catch(reason => {
        setMoves(all => { const {[note.id]:_, ...rest} = all; return rest; });
        report(String(reason));
      });
      return;
    }
    if (held.key && held.moved) {
      // The card settles where the gap opened; the order the drop made is the bucket's from now on.
      const ranks = commit && proposal ? ranksFor(pages, proposal, ordered) : new Map<string, number>();
      if (ranks.size && caller) {
        setOrdered(all => new Map([...all, ...ranks]));
        caller.edit({project_id:project, edit:{kind:'order', names:proposal!}}).catch(reason => {
          setOrdered(all => new Map([...all].filter(([name]) => !ranks.has(name))));
          report(String(reason));
        });
      }
      settle(n => n + 1);
    }
    if (commit && held.area && !held.moved) chooseArea(held.area);
    if (commit && held.area && held.moved) {
      const z=view.camera.current.z;
      const delta=snapPoint({x:(e.clientX-held.start.x)/z,y:(e.clientY-held.start.y)/z},GRID);
      const region = layout.areas.find(a => a.name === held.area);
      // The area's pages share one place: the new start of its order.
      if (region) dropArea(held.area, Object.fromEntries(pages.filter(p => p.area === held.area && !leaving.has(pageAddress(p)))
        .map(p => [pageAddress(p), {x:region.origin.x + delta.x, y:region.origin.y + delta.y}])));
    }
    if (view.port.current?.hasPointerCapture(e.pointerId)) view.port.current.releasePointerCapture(e.pointerId);
    move(undefined);
  };
  return <div class="pb-port kit-ground" ref={view.port} role="region" aria-label="Project board" tabIndex={0}
    onPointerDown={down} onPointerMove={drag} onPointerUp={e => end(e, true)}
    onPointerCancel={e => end(e,false)} onLostPointerCapture={e => end(e,false)}
    onPointerLeave={e => { if (!hand.current?.moved) end(e,false); }}
    onKeyDown={e => {
      if (e.target instanceof Element && e.target.closest('.pb-note[data-writing]')) return;
      if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); view.fit(); }
    }}>
    <div class="board-plane" ref={view.plane} data-overview={far || undefined} data-ordering={card || settling ? '' : undefined}
      data-lighting={lit?.size ? '' : undefined}>
      {layout.areas.map(area => <section key={area.name} data-area={area.name} data-selected={areaKey === area.name || undefined} data-fits class="pb-region" aria-label={area.name}
        style={boxStyle(shifted(area.box, offsetOf(area.name)))}><h2><button onClick={()=>chooseArea(area.name)} aria-pressed={areaKey===area.name}>{area.name}</button>
          <small>{area.total} {area.total === 1 ? 'page' : 'pages'}{area.draft ? '　' + area.draft + (area.draft === 1 ? ' draft' : ' drafts') : ''}</small></h2></section>)}
      {layout.heads.map(head => <h3 key={head.area + ':' + head.bucket} class="pb-bucket" data-bucket={head.bucket}
        style={worldPosition(shifted(head.box, offsetOf(head.area)))}>{BUCKET_WORDS[head.bucket]}<small>{head.count}</small></h3>)}
      {layout.topics.map(topic => <span key={topic.area + ':' + topic.box.x + ':' + topic.box.y} class="pb-topic"
        style={{...worldPosition(shifted(topic.box, offsetOf(topic.area))), width:topic.box.w + 'px'}}>{topic.name}</span>)}
      {layout.folds.map(fold => <div key={fold.area} class="pb-fold" data-open={fold.open || undefined}>
        {fold.minis.map(({address, box}) => {
          const page = tiles.get(address)!;
          return <div key={address} class="pb-mini" data-mini-key={address} data-state={toKitState(page.state)} aria-hidden="true"
            {...glow(address)} {...pointing(address)} style={worldPosition(shifted(box, offsetOf(fold.area)))}>
            <div class="pb-mini-face"><div class="kit-thumb pb-mini-thumb"><Thumbnail page={page} stills={stills}/></div></div>
            <span class="pb-mini-title"><Mark maker={page.maker.agent} size={12}/><span>{page.title}</span></span>
          </div>;
        })}
        <span class="pb-fold-key" data-open={fold.open || undefined} style={worldPosition(shifted(fold.key, offsetOf(fold.area)))}>
          <Key rank={fold.open ? 'quiet' : 'ordinary'} icon={<I n="chev"/>} aria-expanded={fold.open}
            onClick={() => setUnfolded(set => flip(set, fold.area))}>{(fold.open ? 'Fold ' : 'Unfold ') + fold.pages.length + ' older'}</Key></span>
      </div>)}
      {card && layout.boxes.has(card.key) && <i class="pb-slot" style={boxStyle(layout.boxes.get(card.key)!)}/>}
      {pages.map(page => {
        const name = pageAddress(page);
        if (layout.folded.has(name)) return null;
        const lifted = card?.key === name;
        const at = lifted ? card.at : shifted({...layout.positions.get(name)!, w:0, h:0}, offsetOf(page.area));
        const prior = leaving.get(name), date = formatPageDate(page.time), list = held.get(name), on = links.on.get(name);
        return <div key={name} data-board-key={name} class="pb-tile" data-lifted={lifted || undefined} {...glow(name)} {...pointing(name)}
          style={worldPosition(at)}>
          <Tile runMark={page.runnable && <RunMark page={page}/>} title={page.title} name={name} maker={page.maker.agent} by={makerLabel(page.maker.agent)}
            state={toKitState(prior?.priorState ?? page.state)}
            date={date.label} dateTime={date.dateTime} changed={page.described_files_changed} fileCount={changedFileCount(page)}
            selected={selected === name} leaving={!!prior} onPress={() => {
              if (tool === 'select' && !prior) {
                setArea('');
                view.stopFollowing();
                select(name);
              }
            }}
            onOpen={() => tool === 'select' && !prior && void openTile(page)}
            notes={(on || list) && <>{on && <LinkLine title={tiles.get(on)?.title ?? on} jump={() => jump(on)}/>}
              {list && <CardNotes list={list} open={openNotes.has(name)} selected={selectedNote} text={textOf}
                toggle={() => setOpenNotes(set => flip(set, name))} pick={id => { if (tool === 'select') { setArea(''); view.stopFollowing(); selectNote(id); } }}/>}</>}
            face={<Thumbnail key={page.version} page={page} stills={stills}/>}/>
        </div>;
      })}
      {!far && notes.map(note => {
        const spot = placed.get(note.id);
        if (!spot) return null;
        const editing = writing?.id === note.id ? writing : undefined;
        return <BoardNoteCard key={note.id} id={note.id} text={textOf(note)} maker={note.maker.agent} at={spot.at}
          selected={selectedNote === note.id && !editing} dragging={dragged?.id === note.id}
          tick={caller ? line => tick(note, line) : undefined}
          writing={editing && <NoteWriter key={editing.key} text={editing.text} point={editing.point}
            change={text => { if (written.current) written.current.text = text; }} end={how => void finishWriting(how)}/>}/>;
      })}
      {!far && fresh && !notes.some(n => n.id === fresh.id) && <BoardNoteCard id="" text={fresh.text} maker="you" at={fresh.place} selected={false}/>}
      {!far && writing && !writing.id && <BoardNoteCard id="" text="" maker="you" at={writing.place!} selected={false}
        writing={<NoteWriter key={writing.key} text="" change={text => { if (written.current) written.current.text = text; }}
          end={how => void finishWriting(how)}/>}/>}
      {gone.map(g => <i key={g.id} class="pb-note-gone" style={{...worldPosition(g.at), height:g.h + 'px'}}/>)}
    </div>
    {!far && selected && selectionKeys && <SelectionTray port={view.port} selector={'[data-board-key="'+CSS.escape(selected)+'"]'}>{selectionKeys}</SelectionTray>}
    {!far && selectedNote && noteKeys && !writing && (placed.has(selectedNote) || [...held].some(([key, list]) =>
      !layout.folded.has(key) && list.some((n, i) => n.id === selectedNote && (i === 0 || openNotes.has(key))))) &&
      <SelectionTray port={view.port} selector={'[data-note-id="'+CSS.escape(selectedNote)+'"]'}>{noteKeys}</SelectionTray>}
    {areaKey && tool === 'select' && layout.areas.some(a=>a.name===areaKey) &&
      <SelectionTray port={view.port} above selector={'[data-area="'+CSS.escape(areaKey)+'"] h2'}>
        {rename === undefined ? <><Key onClick={()=>sendArea(areaKey)}>Send to agent</Key>
          {caller && <><Key rank="quiet" onClick={()=>setRename(areaKey)}>Rename area</Key>
            <Key rank="quiet" onClick={()=>void changeArea(true)}>Move to idea bin</Key></>}</> :
          <form onSubmit={e=>{e.preventDefault();void changeArea(false);}}><input autoFocus aria-label="Area name" value={rename} onInput={e=>setRename(e.currentTarget.value)}/>
            <Key type="submit" disabled={!rename.trim() || rename===areaKey}>Save name</Key><Key rank="quiet" onClick={()=>setRename(undefined)}>Cancel</Key></form>}
      </SelectionTray>}
    {caller && sketch && <SketchDialog project={project} caller={caller} paper={sketch} close={()=>{setSketch(undefined);finishDrawing();view.port.current?.focus({preventScroll:true});}}/>}
    {!empty && <ZoomControl port={view.port} camera={view.camera} zoomTo={view.zoomTo} fit={() => view.fit()}/>}
  </div>;
}

/** The line of a card shown on another page: it names that page, and a click on it goes there. */
function LinkLine({title, jump}: {title: string; jump: () => void}) {
  return <><i class="pb-link-mark" aria-hidden="true"><svg viewBox="0 0 12 12"><path d="M3 2.5v4.25c0 .7.55 1.25 1.25 1.25H9.5M7.25 5.75 9.5 8l-2.25 2.25"/></svg></i>
    <button type="button" class="pb-link" aria-label={'Go to ' + title} onClick={e => { e.stopPropagation(); jump(); }}
      onDblClick={e => e.stopPropagation()}><span>on</span> <u>{title}</u></button></>;
}

/** A card's notes under its title: the newest as one line, the rest behind their count, opened in place. */
function CardNotes({list, open, selected, text, toggle, pick}: {list: BoardNote[]; open: boolean; selected: string;
  text: (note: BoardNote) => string; toggle: () => void; pick: (id: string) => void}) {
  const key = list.length > 1 && <ActionKey type="button" class="pb-notes-key" aria-expanded={open}
    onClick={e => { e.stopPropagation(); toggle(); }} onDblClick={e => e.stopPropagation()}>{list.length} notes<I n="chev"/></ActionKey>;
  return <>{(open ? list : list.slice(0, 1)).map((note, i) => <Fragment key={note.id}>
    <i class="pb-card-note-mark"><Mark maker={note.maker.agent} size={12}/></i>
    <span class="pb-card-note" data-note-id={note.id} data-open={open || undefined} data-selected={selected === note.id || undefined}
      onClick={e => { e.stopPropagation(); pick(note.id); }} onDblClick={e => e.stopPropagation()}>
      {open && i === 0 && key}<span class="pb-card-note-text">{open ? text(note) : text(note).replace(/\s+/g, ' ').trim()}</span>{!open && key}
    </span></Fragment>)}</>;
}
