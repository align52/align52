import type { ComponentChildren } from 'preact';
import { SelectionTray } from './selection.tsx';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { Thread, Threads, Tile, Key, type Tool } from '../../kit/index.ts';
import { GONE } from '../../kit/dither.ts';
import { ZoomControl } from '../../workspace/board-keys.tsx';
import { consumePendingAreaFrame } from '../../workspace/model.ts';
import { useBoardView } from '../../workspace/board-view.ts';
import { snapPoint, worldPosition, type Box, type XY } from '../../workspace/part-canvas.ts';
import { computeBoardLayout, includeEmptyAreas, GRID, TILE_W, TILE_H, nextDetailLevel, type DetailLevel, type StoredPositions } from './layout.ts';
import { changedFileCount, pageAddress, makerLabel, formatPageDate } from './model.ts';
import type { LeavingTile } from './leaving.ts';
import { threadRoute } from './route.ts';
import { Thumbnail } from './thumbnail.tsx';
import { SketchDialog } from '../person/sketch-dialog.tsx';
import { readFile } from '../pane.tsx';
import { CanvasPaper, type Paper } from '../person/paper.tsx';
import type { PagesCaller } from '../person/store.ts';
import { possibleNote, type BoardStills } from './wire.ts';

type Hand = {id: number; key?: string; area?:string; members?:StoredPositions; start: XY; origin: XY; moved: boolean};
type CanvasProps = {
  project: string; areas: string[]; index: BoardPage[]; pages: BoardPage[]; positions: StoredPositions; leaving: Map<string, LeavingTile>;
  tool: Tool; caller?: PagesCaller; addresses: string[]; report: (message:string) => void;
  selectionKeys?: ComponentChildren; sendArea:(area:string)=>void; selected: string; select: (name: string) => void; open: (name: string) => void;
  finishDrawing: () => void; dropArea:(area:string,places:Record<string,XY>) => void;
  drop: (name: string, point: XY) => void; dissolved: (name: string) => void; stills: BoardStills;
};
const boxStyle = (b: Box) => ({...worldPosition(b), width: b.w + 'px', height: b.h + 'px'});

const scaledBox = (b: Box, z: number) => ({x:b.x*z, y:b.y*z, w:b.w*z, h:b.h*z});

export function PageCanvas({project, areas, index, pages, positions, leaving, selected, selectionKeys, sendArea, select, open, drop, dropArea, finishDrawing, dissolved, stills, tool, caller, addresses, report}: CanvasProps) {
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

  const [papers, setPapers] = useState<Paper[]>([]);
  const serial = useRef(0);
  const closePaper = (id:number) => {
    const active = document.activeElement;
    if (active === document.body || active?.closest('[data-paper-id]')?.getAttribute('data-paper-id') === String(id))
      view.port.current?.focus({preventScroll:true});
    setPapers(all => all.filter(p => p.id !== id));
  };
  const editNote = async (page:BoardPage, focusName = false) => {
    const id = ++serial.current;
    try {
      const content = await stills.get(page);
      if (id !== serial.current || !('note' in content)) return;
      const original = pageAddress(page);
      if (view.camera.current.z < 1) view.fit(original,false,true);
      setPapers(all => [...all, {id, tool, place:layout.positions.get(original)!, source:content.note,
        original, page, area:page.area ?? undefined, focusName}]);
    } catch (reason) { report(String(reason)); }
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
        e.target.closest('.board-zoom,.pb-selection,.person-paper,.kit-edit-name,dialog')) return;
    const key = e.button === 0 ? e.target.closest<HTMLElement>('[data-board-key]')?.dataset.boardKey : undefined;
    if (e.button === 0) lastClick.current = view.world(view.local(e.clientX,e.clientY));
    if (e.button === 0 && tool === 'write' && caller) {
      if (key) return;
      e.preventDefault();
      view.stopFollowing();
      const pointer = view.local(e.clientX, e.clientY);
      const start = view.world(pointer);
      const region = layout.areas.find(({box}) => start.x >= box.x && start.x <= box.x + box.w &&
        start.y >= box.y && start.y <= box.y + box.h);
      const camera = view.camera.current;
      if (camera.z < 1) {
        Object.assign(camera, {z:1, x:pointer.x-start.x, y:pointer.y-start.y});
        view.draw();
      }
      const z = camera.z, port = view.port.current!;
      const left = Math.max(0, Math.min(pointer.x - 16*z, port.clientWidth-TILE_W*z));
      const top = Math.max(0, Math.min(pointer.y - 16*z, port.clientHeight-TILE_H*z));
      const paper = {id:++serial.current, tool, place:view.world({x:left,y:top}), area:region?.name};
      firstLayout.current = false;
      setPapers(all => [...all, paper]);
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
    if (!key && !area && e.button === 0) chooseArea('');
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
    if (held.area && held.members) {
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
      if (e.target instanceof Element && e.target.closest('.person-paper')) return;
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
        if (papers.some(p => p.original === name)) return null;
        const editable = caller && !prior && page.maker.agent === 'you' && !page.selected && possibleNote(page);
        return <div key={name} data-board-key={name} class="pb-tile" style={worldPosition(at)}>
          <Tile title={page.title} name={name} maker={page.maker.agent} by={makerLabel(page.maker.agent)}
            state={prior?.priorState ?? (page.state === 'truth' ? 'truth' : 'draft')}
            date={date.label} dateTime={date.dateTime} changed={page.described_files_changed} fileCount={changedFileCount(page)}
            selected={selected === name} leaving={!!prior} onPress={() => {
              if (tool === 'write' && editable) void editNote(page);
              else if (tool === 'select' && !prior) {
                setArea('');
                view.stopFollowing();
                select(name);
              }
            }}
            onEditName={editable ? () => void editNote(page,true) : undefined}
            onOpen={() => tool === 'select' && !prior && void openTile(page)}
            face={<Thumbnail key={page.version} page={page} stills={stills}/>}/>
        </div>;
      })}
      {caller && papers.map(paper => <div key={'paper-'+paper.id} data-paper-id={paper.id} class="pb-paper" style={worldPosition(paper.place)}>
        <CanvasPaper project={project} caller={caller} addresses={addresses} paper={paper} tool={tool} close={() => closePaper(paper.id)}/>
      </div>)}
    </div>
    {!far && selected && selectionKeys && <SelectionTray port={view.port} selector={'[data-board-key="'+CSS.escape(selected)+'"]'}>{selectionKeys}</SelectionTray>}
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
