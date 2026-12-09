import type { ComponentChildren } from 'preact';
import { SelectionTray } from './selection.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardNote, BoardPage } from '../../../../core/proto/protocol.ts';
import { Thread, Threads, Tile, Key, type Tool } from '../../kit/index.ts';
import { GONE } from '../../kit/dither.ts';
import { ZoomControl } from '../../workspace/board-keys.tsx';
import { consumePendingAreaFrame } from '../../workspace/model.ts';
import { useBoardView } from '../../workspace/board-view.ts';
import { snapPoint, worldPosition, type Box, type XY } from '../../workspace/part-canvas.ts';
import { computeBoardLayout, includeEmptyAreas, GRID, TILE_W, TILE_H, TILE_GAP_X, nextDetailLevel, type DetailLevel, type StoredPositions } from './layout.ts';
import { changedFileCount, pageAddress, makerLabel, formatPageDate } from './model.ts';
import type { LeavingTile } from './leaving.ts';
import { threadRoute } from './route.ts';
import { Thumbnail } from './thumbnail.tsx';
import { SketchDialog } from '../person/sketch-dialog.tsx';
import { readFile } from '../pane.tsx';
import type { Paper } from '../person/paper.tsx';
import type { PagesCaller } from '../person/store.ts';
import type { BoardStills } from './wire.ts';
import { BoardNoteCard, NoteWriter } from './note.tsx';
import { nextFrame } from '../../frame.ts';
import { noteText, noteTie, toggleCheck, type NoteTie } from './note-text.ts';

type Hand = {id: number; key?: string; area?:string; members?:StoredPositions; note?: string; start: XY; origin: XY; moved: boolean};
/** A note being written: a new one at the click, or one already on the board. */
type Writing = {key: number; id?: string; version?: string; text: string; original: string; place?: XY; point?: XY; tool: boolean};
type NotePlace = {place: XY; on: string | null};
/** The tile column's width, and the gap a note keeps beside the element it is on. */
const NOTE_W = TILE_W, NOTE_GAP = 48;
/** How long the trace of a binned note stays: as long as its fade in board.css. */
const GONE_MS = 900;
type CanvasProps = {
  project: string; areas: string[]; index: BoardPage[]; pages: BoardPage[]; positions: StoredPositions; leaving: Map<string, LeavingTile>;
  tool: Tool; caller?: PagesCaller; report: (message:string) => void;
  notes: BoardNote[]; selectedNote: string; selectNote: (id: string) => void; noteKeys?: ComponentChildren; binNote: (note: BoardNote) => void;
  selectionKeys?: ComponentChildren; sendArea:(area:string)=>void; selected: string; select: (name: string) => void; open: (name: string) => void;
  finishDrawing: () => void; dropArea:(area:string,places:Record<string,XY>) => void;
  drop: (name: string, point: XY) => void; dissolved: (name: string) => void; stills: BoardStills;
};
const boxStyle = (b: Box) => ({...worldPosition(b), width: b.w + 'px', height: b.h + 'px'});

const scaledBox = (b: Box, z: number) => ({x:b.x*z, y:b.y*z, w:b.w*z, h:b.h*z});

export function PageCanvas({project, areas, index, pages, positions, leaving, selected, selectionKeys, sendArea, select, open, drop, dropArea, finishDrawing, dissolved, stills, tool, caller, report,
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
  const [bundleScale, setBundleScale] = useState(1);
  const [moving, move] = useState<StoredPositions>();
  const layout = useMemo(() => includeEmptyAreas(computeBoardLayout(pages,
    moving ? {...positions, ...moving} : positions, {},
    new Map(Array.from(leaving, ([key, tile]) => [key, tile.priorState]))), areas, index, positions),
    [pages, positions, moving, leaving, areas, index]);
  const routes = useMemo(() => layout.threads.map(t => {
    const owners = pages.filter(p => [t.from,t.to].includes(pageAddress(p))).map(p => p.area);
    const obstacles = [...layout.boxes].filter(([name]) => name !== t.from && name !== t.to).map(([,box]) => box);
    obstacles.push(...layout.areas.filter(a => !owners.includes(a.name)).map(a => a.box));
    return threadRoute(t.fromBox,t.toBox,obstacles);
  }), [layout,pages]);
  const overviewRoutes = useMemo(() => {
    const nodes = [...layout.areas.map(a => ({id:'area:'+a.name, box:a.box})),
      ...layout.topLevel.map(p => ({id:'page:'+p.address, box:p.box}))];
    return layout.bundles.map(bundle => {
      const blocks = nodes.filter(n => n.id !== bundle.fromId && n.id !== bundle.toId).map(n => n.box);
      // The kit draws overview fibres at screen size. Reserve their clearance in
      // the same units. In a tighter corridor scale the strand with the board.
      const wide = threadRoute(bundle.from, bundle.to, blocks, Math.ceil(12 / bundleScale));
      const scale = wide.length ? bundleScale : 1;
      const path = wide.length ? wide : threadRoute(bundle.from, bundle.to, blocks);
      return { bundle, scale, route: path.map(p => ({x:p.x * scale, y:p.y * scale})) };
    });
  }, [layout, bundleScale]);
  const hand = useRef<Hand | null>(null);
  const far = detail === 'overview';
  const empty = !pages.length && !areas.length;

  useLayoutEffect(() => {
    const plane = view.plane.current!;
    const changed = () => {
      const zoom = view.camera.current.z;
      setDetail(level => nextDetailLevel(level, zoom));
      if (zoom < .5) setBundleScale(zoom);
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

  useLayoutEffect(() => {
    if (!leaving.size) return;
    const plane = view.plane.current!;
    const finish = () => {
      for (const [name] of leaving) {
        const tile = plane.querySelector('[data-board-key="' + CSS.escape(name) + '"] > .kit-tile');
        if (far || tile?.getAttribute('data-step') === String(GONE)) dissolved(name);
      }
    };
    const observer = new MutationObserver(finish);
    observer.observe(plane, {subtree:true, attributes:true, attributeFilter:['data-step']});
    finish();
    return () => observer.disconnect();
  }, [leaving, far]);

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
  /** The tile a note is on, if that page or piece is on the board. */
  const targetOf = (on: string) => {
    if (tiles.has(on) && layout.positions.has(on)) return {key:on, piece:false};
    const cut = on.lastIndexOf('/');
    const parent = on.slice(0, cut), leaf = on.slice(cut + 1);
    if (cut > 0 && layout.positions.has(parent) && tiles.get(parent)?.pieces.some(p => p.name === leaf)) return {key:parent, piece:true};
  };
  /** The tile a note placed in this box would sit against. */
  const against = (box: Box) => {
    let best: {key: string; at: XY} | undefined, near = NOTE_GAP + 1;
    for (const [key, at] of layout.positions) {
      if (!tiles.has(key)) continue;
      const dx = Math.max(at.x - box.x - box.w, box.x - at.x - TILE_W, 0), dy = Math.max(at.y - box.y - box.h, box.y - at.y - TILE_H, 0);
      const d = Math.hypot(dx, dy);
      if (d < near) { near = d; best = {key, at}; }
    }
    return best;
  };
  const placed = useMemo(() => {
    const out = new Map<string, {at: XY; tie?: NoteTie}>();
    const stacks = new Map<string, number>();
    let loose = 0;
    const tie = (at: XY, h: number, on: string | null) => {
      const target = on ? targetOf(on) : undefined;
      const tile = target && layout.positions.get(target.key)!;
      return tile && noteTie({...at, w:NOTE_W, h}, {...tile, w:TILE_W, h:TILE_H}, target.piece);
    };
    for (const note of [...notes].sort((a, b) => a.time - b.time || a.id.localeCompare(b.id))) {
      if (note.binned) continue;
      const h = heights[note.id] ?? 74, moved = moves[note.id];
      const on = moved ? moved.on : note.on ?? null, place = moved ? moved.place : note.place;
      if (dragged?.id === note.id) {
        const near = against({...dragged.at, w:NOTE_W, h});
        const keep = on && near && targetOf(on)?.key === near.key ? on : near?.key ?? null;
        out.set(note.id, {at:dragged.at, tie:tie(dragged.at, h, keep)});
        continue;
      }
      if (on) {
        const target = targetOf(on);
        if (!target) continue;
        const tile = layout.positions.get(target.key)!;
        let at: XY;
        if (place) at = {x:tile.x + place.x, y:tile.y + place.y};
        else {
          const y = stacks.get(target.key) ?? 0;
          at = {x:tile.x + TILE_W + NOTE_GAP, y:tile.y + y};
          stacks.set(target.key, y + h + GRID);
        }
        out.set(note.id, {at, tie:tie(at, h, on)});
      } else if (place) out.set(note.id, {at:place});
      else {
        out.set(note.id, {at:{x:layout.bounds.x + layout.bounds.w + TILE_GAP_X, y:layout.bounds.y + loose}});
        loose += h + GRID;
      }
    }
    return out;
  }, [notes, moves, dragged, heights, layout, tiles]);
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
        e.target.closest('.board-zoom,.pb-selection,.pb-note[data-writing],.kit-edit-name,dialog')) return;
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
    const members = region && Object.fromEntries(pages.filter(p=>p.area===region && !leaving.has(pageAddress(p)))
      .map(p=>[pageAddress(p),layout.positions.get(pageAddress(p))!]));
    const area = members && Object.keys(members).length ? region : undefined;
    if (!key && !area && e.button === 0) { chooseArea(''); selectNote(''); }
    const origin = key ? layout.positions.get(key)! : view.camera.current;
    hand.current = {id:e.pointerId, key, area, members:members || undefined, start:{x:e.clientX, y:e.clientY}, origin:{...origin}, moved:false};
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
    }
    if (held.note) {
      const z = view.camera.current.z;
      setDragged({id:held.note, at:{x:held.origin.x + dx/z, y:held.origin.y + dy/z}});
    } else if (held.area && held.members) {
      const z = view.camera.current.z;
      move(Object.fromEntries(Object.entries(held.members).map(([name,p])=>[name,{x:p.x+dx/z,y:p.y+dy/z}])));
    } else if (held.key) {
      const z = view.camera.current.z;
      move({[held.key]:{x:held.origin.x + dx/z, y:held.origin.y + dy/z}});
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
      const near = against({...at, w:NOTE_W, h:heights[note.id] ?? 74});
      const on = near ? (note.on && targetOf(note.on)?.key === near.key ? note.on : near.key) : null;
      const move = {on, place:near ? {x:at.x - near.at.x, y:at.y - near.at.y} : at};
      setMoves(all => ({...all, [note.id]:move}));
      caller.edit({project_id:project, edit:{kind:'place_note', id:note.id, ...move}}).catch(reason => {
        setMoves(all => { const {[note.id]:_, ...rest} = all; return rest; });
        report(String(reason));
      });
      return;
    }
    if (commit && held.key && held.moved && layout.positions.has(held.key)) {
      const z = view.camera.current.z;
      drop(held.key, snapPoint({x:held.origin.x+(e.clientX-held.start.x)/z,
        y:held.origin.y+(e.clientY-held.start.y)/z}, GRID));
    }
    if (commit && held.area && !held.moved) chooseArea(held.area);
    if (commit && held.area && held.members && held.moved) {
      const z=view.camera.current.z;
      const delta=snapPoint({x:(e.clientX-held.start.x)/z,y:(e.clientY-held.start.y)/z},GRID);
      dropArea(held.area,Object.fromEntries(Object.entries(held.members).map(([name,p])=>[name,{x:p.x+delta.x,y:p.y+delta.y}])));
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
    <div class="board-plane" ref={view.plane} data-overview={far || undefined}>
      <Threads width={Math.max(1,layout.bounds.w)} height={Math.max(1,layout.bounds.h)}>
        {far ? overviewRoutes.map(({bundle, scale, route}) =>
          <g key={bundle.key} transform={`scale(${1/scale})`}>
            <Thread single route={route} from={scaledBox(bundle.from,scale)} to={scaledBox(bundle.to,scale)} kind={bundle.kind}/>
          </g>)
          : layout.threads.map((t,i) => <Thread single route={routes[i]} key={t.key} from={t.fromBox} to={t.toBox} kind={t.kind}/>)}
      </Threads>
      {layout.areas.map(area => <section key={area.name} data-area={area.name} data-selected={areaKey === area.name || undefined} data-fits class="pb-region" aria-label={area.name}
        style={boxStyle(area.box)}><h2><button onClick={()=>chooseArea(area.name)} aria-pressed={areaKey===area.name}>{area.name}</button>
          <small>{area.total} {area.total === 1 ? 'page' : 'pages'}　{area.draft} {area.draft === 1 ? 'draft' : 'drafts'}</small></h2>{far && <>
          {pages.filter(p => p.area === area.name).map(p => {
            const box = layout.boxes.get(pageAddress(p))!;
            return <i class="pb-cell" key={pageAddress(p)} data-state={p.state} style={{left:(box.x-area.box.x+box.w/2)+"px",top:(box.y-area.box.y+box.h/2)+"px", width:box.w/3+"px",height:box.h/3+"px"}}><Thumbnail page={p} stills={stills} miniature/></i>;
          })}
        </>}</section>)}
      {far ? layout.topLevel.map(p => <div data-fits data-board-key={p.address} key={p.address} class="pb-region" style={boxStyle(p.box)}>
        <h2>{p.address}</h2></div>) : pages.map(page => {
        const name = pageAddress(page), at = layout.positions.get(name)!;
        const prior = leaving.get(name), date = formatPageDate(page.time);
        return <div key={name} data-board-key={name} class="pb-tile" style={worldPosition(at)}>
          <Tile title={page.title} name={name} maker={page.maker.agent} by={makerLabel(page.maker.agent)}
            state={prior?.priorState ?? (page.state === 'truth' ? 'truth' : 'draft')}
            date={date.label} dateTime={date.dateTime} changed={page.described_files_changed} fileCount={changedFileCount(page)}
            selected={selected === name} leaving={!!prior} onPress={() => {
              if (tool === 'select' && !prior) {
                setArea('');
                view.stopFollowing();
                select(name);
              }
            }}
            onOpen={() => tool === 'select' && !prior && void openTile(page)}
            face={<Thumbnail key={page.version} page={page} stills={stills}/>}/>
        </div>;
      })}
      {!far && notes.map(note => {
        const spot = placed.get(note.id);
        if (!spot) return null;
        const editing = writing?.id === note.id ? writing : undefined;
        return <BoardNoteCard key={note.id} id={note.id} text={textOf(note)} maker={note.maker.agent} at={spot.at} tie={spot.tie}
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
    {!far && selectedNote && noteKeys && placed.has(selectedNote) && !writing &&
      <SelectionTray port={view.port} selector={'.pb-note[data-note-id="'+CSS.escape(selectedNote)+'"]'}>{noteKeys}</SelectionTray>}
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
