import { RunMark } from '../run-receipt.tsx';
import type { ComponentChildren, RefObject } from 'preact';
import { memo } from 'preact/compat';
import { SelectionTray } from './selection.tsx';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardNote, BoardPage, BoardTidy } from '../../../../core/proto/protocol.ts';
import { Field, Tile, Key, Mark, type Tool } from '../../kit/index.ts';
import { STATE_WORDS } from '../../kit/state.tsx';
import { I } from '../../ui.tsx';
import { CardLeaf } from './leaf.tsx';
import { foldsLeaf } from './leaf-layout.ts';
import { GONE } from '../../kit/dither.ts';
import { ZoomControl } from '../../workspace/board-keys.tsx';
import { consumePendingAreaFrame } from '../../workspace/model.ts';
import { useBoardView } from '../../workspace/board-view.ts';
import { snapPoint, worldPosition, type Box, type XY } from '../../workspace/part-canvas.ts';
import { computeBoardLayout, includeEmptyAreas, includePublished, GRID, TILE_W, TILE_H, nextDetailLevel, rankOf, type DetailLevel, type StoredPositions, type TileSize } from './layout.ts';
import { BUCKET_WORDS, binCountdown, cardLinks, changedFileCount, pageAddress, makerLabel, formatPageDate, toKitState, type BoardState } from './model.ts';
import { dropOrder, orderOf, ranksFor } from './order.ts';
import type { LeavingTile } from './leaving.ts';
import { Thumbnail } from './thumbnail.tsx';
import { SketchDialog } from '../person/sketch-dialog.tsx';
import { readFile } from './wire.ts';
import type { Paper } from '../person/paper.tsx';
import type { PagesCaller } from '../person/store.ts';
import type { BoardStills } from './wire.ts';
import type { NoteEditor } from './note.tsx';
import { nextFrame } from '../../frame.ts';
import { motionAllowed, onMotionStop } from '../../motion/timing.ts';
export type CanvasJump =
  | { kind: 'page'; address: string; noteId?: string; seq: number }
  | { kind: 'area'; area: string; seq: number };
type Hand = {id: number; key?: string; area?:string; start: XY; origin: XY; moved: boolean};
/** What the hand carries: one card to a point, lifted over the gap its bucket opens where it would land; or a whole
 *  area by an offset. */
type Moving = {key: string; at: XY} | {area: string; delta: XY};
type CanvasProps = {
  project: string; projectName:string; areas: string[]; index: BoardPage[]; pages: BoardPage[]; positions: StoredPositions; leaving: Map<string, LeavingTile>;
  vacant: Set<string>; binStep: RefObject<((step:number) => void) | null>;
  tool: Tool; caller?: PagesCaller; report: (message:string) => void;
  held: Map<string, BoardNote[]>; editor: NoteEditor; selectedNote: string; selectNote: (id: string) => void; noteKeys?: ComponentChildren;
  selectionKeys?: ComponentChildren; sendArea?:(area:string)=>void; selected: string; select: (name: string) => void; open: (name: string) => void;
  finishDrawing: () => void; dropArea:(area:string,places:Record<string,XY>) => void;
  dissolved: (name: string) => void; stills: BoardStills; tidy?: BoardTidy | null;
  jumpTarget?: CanvasJump;
};
const boxStyle = (b: Box) => ({...worldPosition(b), width: b.w + 'px', height: b.h + 'px'});

const shifted = (b: Box, d: XY | undefined) => d ? {...b, x:b.x + d.x, y:b.y + d.y} : b;
const sameSizes = (a: Record<string, TileSize>, b: Record<string, TileSize>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(b).every(([k, v]) => a[k]?.w === v.w && a[k]?.h === v.h && a[k]?.faceH === v.faceH);

// The outline, camera and tab order always have every position. Outside a
// small board's worth of faces, mount the card only around the camera.
// A border of one card buys the next frame without fetching its document.
function useFaces(view: ReturnType<typeof useBoardView>, layout: ReturnType<typeof computeBoardLayout>) {
  const [faces, setFaces] = useState<Set<string>>();
  const boxes = useMemo(() => new Map([...layout.boxes,
    ...layout.folds.flatMap(f => f.minis.map(m => [m.address,m.box] as const))]), [layout]);
  const large = boxes.size > 24;
  useLayoutEffect(() => {
    if (!large) { setFaces(undefined); return; }
    const port = view.port.current!;
    let width = port.clientWidth, height = port.clientHeight;
    const update = () => {
      if (!width || !height) return;
      const {x,y,z} = view.camera.current;
      const pad = TILE_W * z;
      const active = document.activeElement?.closest<HTMLElement>('[data-board-key]')?.dataset.boardKey;
      const next = new Set<string>();
      for (const [name,b] of boxes) {
        if (name === active || (b.x*z+x < width+pad && (b.x+b.w)*z+x > -pad &&
            b.y*z+y < height+pad && (b.y+b.h)*z+y > -pad)) next.add(name);
      }
      setFaces(prev => prev && prev.size === next.size && [...next].every(name => prev.has(name)) ? prev : next);
    };
    const remeasure = nextFrame(() => {
      width = port.clientWidth;
      height = port.clientHeight;
      update();
    });
    const resize = new ResizeObserver(remeasure);
    resize.observe(port);
    port.addEventListener('boardview',update);
    update();
    return () => { resize.disconnect(); remeasure.cancel(); port.removeEventListener('boardview',update); };
  },[boxes,large]);
  return useMemo(() => (key:string) => !large || faces?.has(key), [large,faces]);
}

// Keep the event handlers current without rebuilding a face when another
// card is selected, or when a hand moves the card's outer box.
type Actions = {press:(name:string)=>void; open:(page:BoardPage)=>void; jump:(address:string)=>void};
const CardFace = memo(function Face({page, grouped, stills, selected, prior, free, soon, on, title, missing, actions, date, time}: {
  page:BoardPage; grouped:boolean; stills:BoardStills; selected:boolean; prior?:LeavingTile; free:boolean; soon?:string;
  on?:string; title?:string; missing:boolean; actions:{current:Actions}; date:string; time:string;
}) {
  const name = pageAddress(page);
  const copy = page.publication;
  const label = copy ? copy.foreign ? copy.publisher : 'Published' : STATE_WORDS[toKitState(page.state)];
  const caption = (copy || grouped) && !prior ? <div class="pb-public-caption">
    <strong>{page.title}</strong>
    <span>{copy && !copy.foreign && <I n="check"/>}{label}</span>
    {copy?.foreign && <code>{copy.path}</code>}
    {on && <LinkLine title={title ?? on} missing={missing} jump={() => actions.current.jump(on)}/>}
  </div> : undefined;
  return <Tile caption={caption} captionLabel={caption ? [page.title,label,copy?.path ?? name].join(', ') : undefined} runMark={page.runnable && <RunMark page={page}/>} title={page.title} name={name} maker={page.maker.agent}
    by={free ? 'Free' : makerLabel(page.maker.agent)} free={free}
    state={toKitState(prior?.priorState ?? page.state)}
    date={soon ?? date} dateTime={time} dateNew={!!soon} changed={page.described_files_changed}
    fileCount={changedFileCount(page)} selected={selected} leaving={!!prior}
    onPress={() => actions.current.press(name)} onOpen={() => actions.current.open(page)}
    notes={on && <LinkLine title={title ?? on} missing={missing} jump={() => actions.current.jump(on)}/>}
    face={<Thumbnail key={page.version} page={page} stills={stills}/>}/>;
});

export function PageCanvas({project, projectName, areas, index, pages, vacant, binStep, positions, leaving, selected, selectionKeys, sendArea, select, open, dropArea, finishDrawing, dissolved, stills, tool, caller, report,
  held, editor, selectedNote, selectNote, noteKeys, tidy, jumpTarget}: CanvasProps) {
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
  const detail = useRef<DetailLevel>('near');
  const [moving, move] = useState<Moving>();
  const [sizes, setSizes] = useState<Record<string, TileSize>>({});
  /** An area can stay unfolded, but only one card at a time has an open leaf. */
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set());
  const [reading, read] = useState('');
  const [trayAbove, setTrayAbove] = useState(true);
  const [arriving, setArriving] = useState('');
  const [noteScroll, setNoteScroll] = useState<{ address: string; id: string; seq: number }>();
  const dragged = useRef(false);
  const expanded = editor.draft?.on ?? reading;
  useEffect(() => onMotionStop(() => setArriving('')), []);
  useEffect(() => { if (arriving && selected !== arriving) setArriving(''); }, [arriving, selected]);
  useLayoutEffect(() => {
    // At very high zoom the card itself can fill the pane. Make room for a first line when opening.
    if (!expanded || !editor.draft) return;
    const port = view.port.current!;
    const card = port.querySelector<HTMLElement>('[data-board-key="'+CSS.escape(expanded)+'"] > .kit-tile');
    if (!card) return;
    const pane = port.getBoundingClientRect(), box = card.getBoundingClientRect();
    const strip = card.parentElement!.querySelector('.pb-open .pb-byline');
    if (strip && Math.max(box.top - pane.top, pane.bottom - box.bottom) < 2 * strip.getBoundingClientRect().height) {
      view.fit(expanded,false,true);
    }
  },[expanded, editor.draft]);
  const fold = () => {
    if (held.get(reading)?.some(note => note.id === selectedNote)) selectNote('');
    read('');
  };
  useLayoutEffect(() => {
    if (!reading) return;
    if (editor.draft || !held.has(reading)) { read(''); return; }
    const key = (e:KeyboardEvent) => {
      if (!view.port.current?.getClientRects().length || !foldsLeaf(e) || document.querySelector('dialog[open],[role=dialog],[data-picker]:popover-open')) return;
      e.preventDefault();
      fold();
    };
    const start = () => { dragged.current = false; };
    const away = (e:MouseEvent) => {
      const target = e.target as Element;
      const inside = target.closest<HTMLElement>('[data-board-key]')?.dataset.boardKey === reading ||
        !!target.closest('.pb-selection,.board-zoom,dialog');
      if (foldsLeaf({inside, dragged:dragged.current && !!e.detail})) fold();
    };
    document.addEventListener('keydown',key,true);
    document.addEventListener('pointerdown',start,true);
    document.addEventListener('click',away,true);
    return () => {
      document.removeEventListener('keydown',key,true);
      document.removeEventListener('pointerdown',start,true);
      document.removeEventListener('click',away,true);
    };
  },[reading, editor.draft, held, selectedNote]);
  const flip = (set: ReadonlySet<string>, key: string) => { const next = new Set(set); if (!next.delete(key)) next.add(key); return next; };
  const hand = useRef<Hand | null>(null);
  useEffect(() => {
    if (!selectedNote) return;
    setArea('');
    // Saving an older note can close its reader. A hidden note must not keep the Delete key.
    if ([...held].some(([name, list]) => name !== expanded && list.some((n,i) => i > 0 && n.id === selectedNote))) selectNote('');
  }, [selectedNote, expanded, held]);

  const empty = pages.length === vacant.size && !areas.length;

  useLayoutEffect(() => {
    const plane = view.plane.current!;
    const changed = () => {
      const zoom = view.camera.current.z;
      const level = nextDetailLevel(detail.current, zoom);
      if (level === detail.current) return;
      detail.current = level;
      plane.toggleAttribute('data-overview',level === 'overview');
      plane.dispatchEvent(new Event('boarddetail'));
    };
    changed();
    plane.addEventListener('boardzoom', changed);
    return () => plane.removeEventListener('boardzoom', changed);
  }, []);
  const firstLayout = useRef(true);
  useLayoutEffect(() => {
    const frameArea = (area: string) => {
      const members = pages.filter(p => p.area === area && !vacant.has(pageAddress(p))).map(pageAddress);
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
  const tiles = useMemo(() => new Map(pages.map(p => [pageAddress(p), p])), [pages]);
  const previous = useRef({held,tiles});
  useLayoutEffect(() => { previous.current = {held,tiles}; }, [held,tiles]);
  const links = useMemo(() => cardLinks(pages), [pages]);
  /** Ranks of an order the person dropped, until the board reports them. */
  const [ordered, setOrdered] = useState<ReadonlyMap<string, number>>(new Map());
  const options = {
    sizes, vacant, links:new Set(links.on.keys()), open:unfolded,
    priorStates:new Map(Array.from(leaving, ([key, tile]) => [key, tile.priorState as BoardState])),
  };
  const layoutWith = (ranks:ReadonlyMap<string,number>) => {
    const personal = pages.filter(p => !p.publication?.foreign);
    const own = includeEmptyAreas(computeBoardLayout(personal, positions, {...options, ranks}), areas, index, positions);
    return includePublished(own, pages.filter(p => p.publication?.foreign), sizes);
  };
  const rest = useMemo(() => layoutWith(ordered),
    [pages, positions, leaving, vacant, areas, index, sizes, links, unfolded, ordered]);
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
    return ranks?.size ? layoutWith(new Map([...ordered, ...ranks])) : rest;
  }, [rest, proposed]);
  const hasFace = useFaces(view,layout);
  const focusAfterMount = useRef('');
  useLayoutEffect(() => {
    const name = focusAfterMount.current;
    if (!name) return;
    const tile = view.plane.current?.querySelector<HTMLElement>('[data-board-key="'+CSS.escape(name)+'"] > .kit-tile');
    if (tile) {
      focusAfterMount.current = '';
      tile.focus({preventScroll:true});
    }
  });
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
  // Pointer feedback belongs to the tile. Only a page with actual links
  // needs to change its neighbours. Avoid diffing every card on each crossing.
  const hovered = useRef<string | undefined>(undefined);
  const light = () => {
    const plane = view.plane.current;
    if (!plane) return;
    const focus = card ? undefined : hovered.current ?? (tiles.has(selected) ? selected : undefined);
    const neighbours = focus && !vacant.has(focus) ? links.linked.get(focus) : undefined;
    const lit = neighbours && [...neighbours].some(key => !vacant.has(key)) ? neighbours : undefined;
    if (!lit && !plane.hasAttribute('data-lighting')) return;
    plane.toggleAttribute('data-lighting', !!lit);
    for (const tile of plane.querySelectorAll<HTMLElement>('.pb-tile,.pb-mini')) {
      const key = tile.dataset.boardKey ?? tile.dataset.miniKey!;
      tile.toggleAttribute('data-lit', !!lit?.has(key));
      tile.toggleAttribute('data-dim', !!lit && key !== focus && !lit.has(key));
    }
  };
  useLayoutEffect(light);
  const hover = (name?:string) => { hovered.current = name; light(); };
  const pointing = (name: string) => ({onPointerEnter:() => { if (!hand.current?.moved) hover(name); },
    onPointerLeave:() => { if (hovered.current === name) hover(); }});
  /** A link line jumps to its page as Show on board does; a folded page unfolds first. */
  const jumping = useRef<string | undefined>(undefined);
  const pendingJump = useRef<CanvasJump | undefined>(undefined);
  const handledJumpSeq = useRef(0);
  const frame = (name: string) => { setArea(''); selectNote(''); view.fit(name); select(name); };
  const performJump = (target: CanvasJump) => {
    if (target.kind === 'area') {
      select('');
      selectNote('');
      read('');
      setArea('');
      setArriving('');
      setNoteScroll(undefined);
      view.glide({ area: target.area }, true);
      view.port.current?.focus({ preventScroll: true });
      return;
    }
    const page = tiles.get(target.address);
    if (!page) return;
    if (layout.folded.has(target.address)) {
      pendingJump.current = target;
      setUnfolded((set) => new Set(set).add(page.area ?? ''));
      return;
    }
    setArea('');
    select(target.address);
    if (target.noteId) {
      read(target.address);
      setNoteScroll({ address: target.address, id: target.noteId, seq: target.seq });
    } else {
      read('');
      selectNote('');
      setNoteScroll(undefined);
    }
    setArriving(motionAllowed() ? target.address : '');
    view.glide(target.address, true);
    const tileEl = view.plane.current?.querySelector<HTMLElement>(
      '[data-board-key="' + CSS.escape(target.address) + '"] > .kit-tile',
    );
    if (tileEl) tileEl.focus({ preventScroll: true });
    else {
      focusAfterMount.current = target.address;
      view.port.current?.focus({ preventScroll: true });
    }
  };
  const jump = (name: string) => {
    const page = tiles.get(name);
    if (!page) return;
    if (layout.folded.has(name)) {
      jumping.current = name;
      setUnfolded(set => new Set(set).add(page.area ?? ''));
    } else frame(name);
  };
  useLayoutEffect(() => {
    if (jumpTarget && jumpTarget.seq !== handledJumpSeq.current) {
      const ready = jumpTarget.kind === 'area' ? layout.areas.length > 0 : tiles.has(jumpTarget.address);
      if (ready) {
        firstLayout.current = false;
        handledJumpSeq.current = jumpTarget.seq;
        performJump(jumpTarget);
      }
    }
    const pending = pendingJump.current;
    if (pending && pending.kind === 'page' && layout.positions.has(pending.address)) {
      pendingJump.current = undefined;
      performJump(pending);
    }
    const name = jumping.current;
    if (name && layout.positions.has(name)) { jumping.current = undefined; frame(name); }
  }, [layout, jumpTarget, tiles]);
  useLayoutEffect(() => {
    if (!leaving.size) { binStep.current?.(GONE); return; }
    const plane = view.plane.current!;
    const finish = () => {
      let step = GONE;
      for (const [name] of leaving) {
        const tile = plane.querySelector('[data-board-key="' + CSS.escape(name) + '"] > .kit-tile');
        const at = Number(tile?.getAttribute('data-step') ?? GONE);
        if (detail.current === 'overview' || layout.folded.has(name) || at === GONE) dissolved(name);
        else step = Math.min(step,at);
      }
      // The count reads the tile's own clock, including interrupted and overlapping removals.
      binStep.current?.(step);
    };
    const observer = new MutationObserver(finish);
    observer.observe(plane, {subtree:true, attributes:true, attributeFilter:['data-step']});
    plane.addEventListener('boarddetail',finish);
    finish();
    return () => { observer.disconnect(); plane.removeEventListener('boarddetail',finish); };
  }, [leaving, layout.folded]);
  // The face sets row spacing. The tile includes a count only when it occupies space
  // below the face. Keep the last measurements of a vacant slot for this visit.
  useLayoutEffect(() => {
    const plane = view.plane.current!;
    const measure = nextFrame(() => {
      if (!plane.getClientRects().length) return;
      const next: Record<string, TileSize> = {};
      for (const el of plane.querySelectorAll<HTMLElement>(':scope > .pb-tile[data-board-key]')) {
        const face = el.firstElementChild as HTMLElement;
        const byline = plane.hasAttribute('data-overview') ? el.querySelector<HTMLElement>('.pb-closed') : null;
        next[el.dataset.boardKey!] = {w:el.offsetWidth, h:el.offsetHeight + (byline?.offsetHeight ?? 0), faceH:face.offsetHeight};
      }
      setSizes(all => {
        for (const name of tiles.keys()) if (!Object.hasOwn(next,name) && Object.hasOwn(all,name)) next[name] = all[name]!;
        return sameSizes(all, next) ? all : next;
      });
    });
    measure();
    const observer = new ResizeObserver(measure);
    for (const el of plane.querySelectorAll(':scope > .pb-tile')) observer.observe(el);
    return () => { observer.disconnect(); measure.cancel(); };
  }, [pages, vacant, layout.folded, hasFace]);
  /** The offset of an area the hand is carrying, which everything of that area follows. */
  const offsetOf = (area: string | null | undefined) => moving && 'area' in moving && moving.area === area ? moving.delta : undefined;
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
        const {bytes} = await readFile(project,name,page);
        const source = new TextDecoder().decode(bytes);
        if (new DOMParser().parseFromString(source,'image/svg+xml').documentElement.classList.contains('align52-sketch')) {
          setSketch({id:++serial.current,tool:'draw',place:layout.positions.get(name)!,area:page.area ?? undefined,source,page,original:name});
          return;
        }
      } catch (reason) { report(String(reason)); return; }
    }
    open(name);
  };
  const actions: Actions = {
    press(name) {
      if (tool !== 'select' || leaving.has(name)) return;
      setArea('');
      view.stopFollowing();
      select(name);
    },
    open(page) {
      if (tool === 'select' && !leaving.has(pageAddress(page))) void openTile(page);
    },
    jump,
  };
  const handlers = useRef(actions);
  handlers.current = actions;
  const down = (e: PointerEvent) => {
    if (hand.current || (e.button !== 0 && e.button !== 1) || !(e.target instanceof Element) ||
        e.target.closest('.board-zoom,.pb-selection,.pb-entry[data-writing],.pb-note-box,.kit-edit-name,.pb-fold-key,.pb-notes-key,dialog')) return;
    if (editor.outside.current === e) { e.preventDefault(); return; }
    const key = e.button === 0 ? e.target.closest<HTMLElement>('[data-board-key]')?.dataset.boardKey : undefined;
    if (e.button === 0) lastClick.current = view.world(view.local(e.clientX,e.clientY));
    if (key && (leaving.has(key) || tiles.get(key)?.publication?.foreign)) return;
    if (e.button === 0 && tool === 'write' && caller) {
      e.preventDefault();
      view.stopFollowing();
      chooseArea('');
      if (key && detail.current === 'overview') view.fit(key, false, true);
      editor.start(key);
      return;
    }
    const frame = !key && e.button === 0 && caller ? e.target.closest<HTMLElement>('[data-area]') : null;
    const rect = frame?.getBoundingClientRect();
    const onFrame = rect && Math.min(e.clientX-rect.left,rect.right-e.clientX,e.clientY-rect.top,rect.bottom-e.clientY) <= 5;
    const region = (onFrame || e.target.closest('h2')) ? frame?.dataset.area : undefined;
    const area = region && pages.some(p => p.area === region && !vacant.has(pageAddress(p)) && !leaving.has(pageAddress(p))) ? region : undefined;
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
      dragged.current = true;
      try { view.port.current!.setPointerCapture(e.pointerId); } catch { /* synthetic pointers may not capture */ }
      view.stopFollowing();
      hover(undefined);
    }
    if (held.area) {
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
      if (region) dropArea(held.area, Object.fromEntries(pages.filter(p => p.area === held.area && !vacant.has(pageAddress(p)) && !leaving.has(pageAddress(p)))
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
      if (e.target instanceof Element && e.target.closest('.pb-entry[data-writing]')) return;
      if (e.key.toLowerCase() === 'f' && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); view.fit(); }
    }}>
    <div ref={view.grid} class="pb-grid" aria-hidden="true"/>
    <div class="board-plane" ref={view.plane} data-ordering={card || settling ? '' : undefined}>
      {layout.groups?.personal && <section data-fits class="pb-public-group" aria-label="My pages"
        style={boxStyle(layout.groups.personal)}><h2>My pages</h2></section>}
      {layout.groups && <section data-fits class="pb-public-group" aria-label={'Published in ' + projectName}
        style={boxStyle(layout.groups.published)}><h2>Published in {projectName}<small>Read only</small></h2></section>}
      {layout.areas.map(area => <section key={area.name} data-area={area.name} data-selected={areaKey === area.name || undefined} data-fits class="pb-region" aria-label={area.name}
        style={boxStyle(shifted(area.box, offsetOf(area.name)))}><h2><button onClick={()=>chooseArea(area.name)} aria-pressed={areaKey===area.name}>{area.name}</button>
          <small>{area.total} {area.total === 1 ? 'page' : 'pages'}{area.draft ? '　' + area.draft + (area.draft === 1 ? ' draft' : ' drafts') : ''}</small></h2></section>)}
      {layout.heads.map(head => <h3 key={head.area + ':' + head.bucket} class="pb-bucket" data-bucket={head.bucket}
        style={worldPosition(shifted(head.box, offsetOf(head.area)))}>{BUCKET_WORDS[head.bucket]}<small>{head.count}</small></h3>)}
      {layout.topics.map(topic => <span key={topic.area + ':' + topic.box.x + ':' + topic.box.y} class="pb-topic"
        style={{...worldPosition(shifted(topic.box, offsetOf(topic.area))), width:topic.box.w + 'px'}}>{topic.name}</span>)}
      {layout.folds.map(fold => <div key={fold.area} class="pb-fold" data-open={fold.open || undefined}>
        {fold.minis.map(({address, box}) => {
          if (!hasFace(address)) return null;
          const page = tiles.get(address)!;
          return <div key={address} class="pb-mini" data-mini-key={address} data-state={toKitState(page.state)} aria-hidden="true"
            {...pointing(address)} style={worldPosition(shifted(box, offsetOf(fold.area)))}>
            <div class="pb-mini-face"><div class="kit-thumb pb-mini-thumb"><Thumbnail key={page.version} page={page} stills={stills}/></div></div>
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
        if (vacant.has(name) || layout.folded.has(name)) return null;
        const lifted = card?.key === name;
        const at = lifted ? card.at : shifted({...layout.positions.get(name)!, w:0, h:0}, offsetOf(page.area));
        const prior = leaving.get(name), date = formatPageDate(page.time), list = held.get(name), on = links.on.get(name);
        const free = !!tidy?.free.includes(name), soon = page.state === 'draft' ? binCountdown(tidy?.due[name]) : undefined;
        if (!hasFace(name) && !lifted && name !== expanded && name !== selected && !prior && !offsetOf(page.area)) {
          const label = [page.title,name,STATE_WORDS[toKitState(page.state)],
            ...(page.described_files_changed ? ['described files have changed'] : []),
            free ? 'Free' : makerLabel(page.maker.agent),soon ?? date.label].join(', ');
          return <div key={name} class="pb-anchor" data-board-key={name} role="button" aria-label={label} aria-pressed="false"
            tabIndex={0} style={boxStyle(layout.boxes.get(name)!)} onClick={() => actions.press(name)} onDblClick={() => actions.open(page)}
            onFocus={() => { focusAfterMount.current = name; view.fit(name,false,true); }}
            onKeyDown={e => { if (e.key === 'Enter') actions.open(page); else if (e.key === ' ') { e.preventDefault(); actions.press(name); } }}/>;
        }
        return <div key={name} data-board-key={name} class="pb-tile" data-read-only={page.publication?.foreign || undefined} data-grouped={!!layout.groups || undefined} data-drop={editor.target === name || undefined} data-lifted={lifted || undefined}
          data-arriving={arriving === name && selected === name ? '' : undefined}
          onAnimationEnd={() => setArriving(cur => cur === name ? '' : cur)}
          {...pointing(name)}
          style={worldPosition(at)}>
          <CardFace page={page} grouped={!!layout.groups} stills={stills} selected={selected === name} prior={prior} free={free} soon={soon}
            on={on} title={on ? tiles.get(on)?.title : undefined} missing={!!on && vacant.has(on)}
            actions={handlers} date={date.label} time={date.dateTime}/>
          {!prior && (list || editor.draft?.on === name) && <CardLeaf name={name}
            previousCount={previous.current.tiles.has(name) ? previous.current.held.get(name)?.length ?? 0 : list?.length ?? 0} notes={list ?? []} selected={selectedNote}
            editor={editor} open={expanded === name} port={view.port} setTrayAbove={setTrayAbove}
            scrollToNote={noteScroll?.address === name ? { id: noteScroll.id, seq: noteScroll.seq } : undefined}
            toggle={() => {
              if (expanded === name) return fold();
              if (selected !== name) chooseArea('');
              if (selectedNote && !list?.some(n => n.id === selectedNote)) selectNote('');
              read(name);
            }}/>}
        </div>;
      })}
    </div>
    {selected && selectionKeys && <SelectionTray port={view.port} card trayAbove={expanded === selected ? trayAbove : undefined}
      selector={'[data-board-key="'+CSS.escape(selected)+'"]'}>{selectionKeys}</SelectionTray>}
    {selectedNote && noteKeys && !editor.draft && [...held].some(([key, list]) =>
      !layout.folded.has(key) && list.some((n, i) => n.id === selectedNote && (i === 0 || expanded === key))) &&
      <div class="pb-note-selection"><SelectionTray port={view.port} selector={'[data-note-id="'+CSS.escape(selectedNote)+'"]'}
        trayAbove={held.get(expanded)?.some(n => n.id === selectedNote) ? trayAbove : undefined}>{noteKeys}</SelectionTray></div>}
    {sendArea && areaKey && tool === 'select' && layout.areas.some(a=>a.name===areaKey) &&
      <SelectionTray port={view.port} above selector={'[data-area="'+CSS.escape(areaKey)+'"] h2'}>
        {rename === undefined ? <><Key onClick={()=>sendArea(areaKey)}>Send to agent</Key>
          {caller && <><Key rank="quiet" onClick={()=>setRename(areaKey)}>Rename area</Key>
            <Key rank="quiet" onClick={()=>void changeArea(true)}>Move to idea bin</Key></>}</> :
          <form onSubmit={e=>{e.preventDefault();void changeArea(false);}}><Field autoFocus class="pb-rename-field" hint="Area name" placeholder="Name" value={rename} onInput={setRename}/>
            <Key type="submit" disabled={!rename.trim() || rename===areaKey}>Save name</Key><Key rank="quiet" onClick={()=>setRename(undefined)}>Cancel</Key></form>}
      </SelectionTray>}
    {caller && sketch && <SketchDialog project={project} caller={caller} paper={sketch} close={()=>{setSketch(undefined);finishDrawing();view.port.current?.focus({preventScroll:true});}}/>}
    {!empty && <ZoomControl port={view.port} camera={view.camera} zoomTo={view.zoomTo} fit={() => view.fit()}/>}
  </div>;
}

/** The line of a card shown on another page: it names that page, and a click on it goes there. */
function LinkLine({title, missing, jump}: {title: string; missing:boolean; jump: () => void}) {
  return <><i class="pb-link-mark" aria-hidden="true" style={{visibility:missing ? 'hidden' : undefined}}><svg viewBox="0 0 12 12"><path d="M3 2.5v4.25c0 .7.55 1.25 1.25 1.25H9.5M7.25 5.75 9.5 8l-2.25 2.25"/></svg></i>
    <button type="button" class="pb-link" style={{visibility:missing ? 'hidden' : undefined}} aria-label={'Go to ' + title} onClick={e => { e.stopPropagation(); jump(); }}
      onDblClick={e => e.stopPropagation()}><span>on</span> <u>{title}</u></button></>;
}
