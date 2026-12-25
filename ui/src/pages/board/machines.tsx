import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { redraw } from '../../page.ts';
import { LOCAL_TARGET, recordKey } from '../../client.ts';
import { nextFrame } from '../../frame.ts';
import { Key, Mark, Tile } from '../../kit/index.ts';
import { cycleTab } from '../../picker.ts';
import { Failed, Loading } from '../../signs/index.tsx';
import { I } from '../../ui.tsx';
import { AddEnvironment } from '../../workspace/environments-pane.tsx';
import { EnvironmentMark } from '../../workspace/environment-mark.tsx';
import { MachineAnswer } from '../../workspace/machine-choice.tsx';
import { MachineState } from '../../workspace/place-key.tsx';
import { managingProjects, ui } from '../../workspace/model.ts';
import { Places, type ProjectMachine } from '../../workspace/places.ts';
import { projectOwner } from '../../workspace/project-members.ts';
import { AddMachine } from './machine-add.tsx';
import { MachineSettings, ProjectSettings } from './machine-settings.tsx';
import { folders, machineMap } from './machine-map.ts';
import { Fit, Folder, Sessions, reason } from './machine-parts.tsx';
import { pageAddress, toKitState } from './model.ts';
import { Thumbnail } from './thumbnail.tsx';
import type { BoardStills } from './wire.ts';
import './machines.css';

type Board = { pages: BoardPage[]; stills: BoardStills };
type Screen = 'map' | 'project' | 'add' | 'environment' | { id: string; adding?: boolean };
const box = ({ x,y,w,h }: { x:number; y:number; w:number; h:number }) => ({left:x,top:y,width:w,height:h});

function BoardPicture({ pages, stills }: Board) {
  const visible = pages.filter(p => p.state !== 'idea_bin');
  return <>
    <div class="pm-picture kit-ground" inert>
      {visible.slice(0,6).map(page => <div key={pageAddress(page)}><Tile editing
        title={page.title} name={pageAddress(page)} state={toKitState(page.state)} maker={page.maker.agent} by="" date=""
        face={<Thumbnail page={page} stills={stills}/>}
        caption={<span class="pm-caption"><Mark maker={page.maker.agent}/><Fit text={page.title}/></span>}/></div>)}
    </div>
    <span class="pm-count"><b>My board</b>{visible.length} {visible.length === 1 ? 'page' : 'pages'}</span>
  </>;
}

/** Without machines they are still being read: the board stands at once beside the outline of a machine. */
const UNREAD = [{live:true,pending:0,places:[{sessions:[]}]}];
function MapView({ machines: read, pages, stills, visit }: Board & { machines?: ProjectMachine[]; visit: (next: Screen) => void }) {
  const machines = read ?? [];
  const port = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({width:0,height:0});
  useLayoutEffect(() => {
    const node = port.current!;
    const measure = () => {
      const width = node.clientWidth, height = node.clientHeight;
      if (width && height) resize({width,height});
    };
    const update = nextFrame(measure);
    const watch = new ResizeObserver(update);
    watch.observe(node);
    measure();
    return () => { watch.disconnect(); update.cancel(); };
  }, []);
  const map = machineMap(read ?? UNREAD,size.width,size.height);
  return <>
    {machines.map(m => !m.live && !m.removed && <MachineAnswer key={m.id} machine={m} offer={false}/>)}
    <div ref={port} class="pm-map kit-ground" inert={!read} onKeyDown={e => {
    const card = e.target as HTMLElement;
    if (!card.matches('.pm-card') || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) card.click();
      return;
    }
    const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
    const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
    if (!dx && !dy) return;
    e.preventDefault();
    // Tab follows document order. Arrows follow the map, including a vertical pair.
    const center = (el:HTMLElement) => [el.offsetLeft + el.offsetWidth/2,el.offsetTop + el.offsetHeight/2] as const;
    const [x,y] = center(card);
    let next: HTMLElement | undefined, nearest = Infinity;
    for (const other of e.currentTarget.querySelectorAll<HTMLElement>('.pm-card')) {
      const [a,b] = center(other);
      const along = (a-x)*dx + (b-y)*dy;
      const across = Math.abs((a-x)*dy - (b-y)*dx);
      if (along > 0 && along + 2*across < nearest) {
        next = other;
        nearest = along + 2*across;
      }
    }
    next?.focus({focusVisible:true});
  }}>
    <div class="pm-plane" style={{width:map.w,height:map.h,transform:`translate(-50%,-50%) scale(${map.scale})`}}>
      <svg width={map.w} height={map.h} aria-hidden="true">
        {map.cards.map((card,i) => <path key={machines[i]?.id ?? i} d={card.path}
          stroke-dasharray={machines[i]?.live ? undefined : '4 3'}/>)}
      </svg>
      {!read && <div class="pm-unread" style={box(map.cards[0]!)}><i/><i/><i/></div>}
      {machines.map((machine,i) => {
        const card = map.cards[i]!;
        const rows = folders(machine.places);
        const marks = Math.min(48,Math.max(1,...rows.map(p=>p.sessions.length))*20-4);
        return <div key={machine.id} role="button" tabIndex={0} class="pm-card" data-machine={machine.id} data-away={!machine.live || undefined}
          style={{...box(card),'--marks':marks+'px'}} onClick={() => visit({id:machine.id})}>
          <span class="pm-identity" data-removed={machine.removed || undefined}><EnvironmentMark env={machine.environment} size={24}/>
            <span><b><Fit text={machine.name}/></b>{machine.kind}</span><MachineState machine={machine} card/>
          </span>
          {rows.map(place => <span class="pm-folder" key={recordKey(place.target,place.project_id)}>
            <Folder place={place} home={machine.environment.machine?.home} cardRoom={card.w - marks}/>
            <span class="pm-branch">{!place.sandbox && <Fit text={place.info?.branch ?? ''}/>}</span>
            <Sessions place={place}/>
          </span>)}
        </div>;
      })}
      <div role="button" tabIndex={0} data-machine="project" class="pm-card pm-board" style={box(map.board)}
        onClick={() => visit('project')}><BoardPicture pages={pages} stills={stills}/></div>
      {map.cards.map((card,i) => card.label && <span key={i} class="pm-waiting" data-vertical={map.vertical || undefined}
        style={{left:card.lx,top:card.ly}}>{card.label}</span>)}
    </div>
  </div></>;
}

export function Machines({ project, viewSwitch, ...board }: Board & { project:string; viewSwitch:ComponentChildren }) {
  useLayoutEffect(() => {
    managingProjects.add(project);
    redraw();
    return () => { managingProjects.delete(project); redraw(); };
  }, [project]);
  const owner = projectOwner(project);
  const [places,setPlaces] = useState<Places>();
  const [view,update] = useState<ReturnType<Places['read']>>();
  const [failure,fail] = useState('');
  const [attempt,retry] = useState(0);
  const [screen,visit] = useState<Screen>('map');
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<Screen>('map');
  useLayoutEffect(() => {
    let current = true, dispose: (() => void) | undefined;
    fail('');
    setPlaces(undefined);
    update(undefined);
    void Places.open(owner, error => { if (current) fail(reason(error)); }).then(observer => {
      if (!current) return observer.close();
      const stop = observer.subscribe(update);
      dispose = () => { stop(); observer.close(); };
      setPlaces(observer);
    }, error => { if (current) fail(reason(error)); });
    return () => { current = false; dispose?.(); };
  }, [owner.target,owner.project_id,attempt]);

  const machine = typeof screen === 'object' && view?.machines.find(m => m.id === screen.id);
  const adding = typeof screen === 'object' && screen.adding;
  const added = useRef('');
  const back = () => visit(screen === 'environment' ? 'add' : typeof screen === 'object' && adding ? {id:screen.id} : 'map');
  useLayoutEffect(() => {
    if (!view) return;
    if (typeof screen === 'object' && !machine) { visit('map'); return; }
    const before = previous.current;
    previous.current = screen;
    if (!root.current || before === screen && !added.current) return;
    const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector);
    if (screen === 'map') {
      if (added.current) {
        const card = find(`[data-machine="${CSS.escape(added.current)}"]`);
        if (!card) return; // A concurrent membership refresh can finish later.
        added.current = '';
        card.focus({focusVisible:true});
        return;
      }
      const id = typeof before === 'object' ? before.id : before;
      (find(`[data-machine="${CSS.escape(id)}"]`) ?? find('[data-machine="add"]'))?.focus();
    } else {
      added.current = '';
      (before === 'environment' && find('.pm-empty button') ||
        typeof before === 'object' && before.adding && find('.pm-add-folder') || find('.pm-back'))?.focus();
    }
  }, [screen,view,!!machine]);

  useLayoutEffect(() => {
    if (screen === 'map') return;
    // Refusals can replace the focused key, leaving focus on the document.
    const escape = (e:KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || ui.sheet ||
        !root.current?.getClientRects().length || root.current.closest('.pane:not(.focus)') ||
        document.querySelector('[data-picker]:popover-open')) return;
      e.preventDefault();
      back();
    };
    document.addEventListener('keydown',escape);
    return () => document.removeEventListener('keydown',escape);
  }, [screen]);

  return <div ref={root} class="pm" onKeyDown={e => {
    if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || ui.sheet) return;
    if (e.key === 'Tab') cycleTab(e,e.currentTarget,false,'step');
    const row = e.target as HTMLElement;
    if (!row.matches('.pm-pick')) return;
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('.pm-pick:enabled')];
    const i = rows.indexOf(row);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 :
      e.key === 'ArrowDown' ? (i + 1) % rows.length : e.key === 'ArrowUp' ? (i + rows.length - 1) % rows.length : -1;
    if (next >= 0) { e.preventDefault(); rows[next]?.focus({focusVisible:true}); }
  }}>
    {screen === 'map' && <header class="pb-line pm-switch">
      {view && <Key data-machine="add" rank="primary" icon={<I n="plus"/>} onClick={() => visit('add')}>Add machine</Key>}
      {viewSwitch}
    </header>}
    {failure && <div class="pm-error"><Failed>{failure}</Failed><Key onClick={() => { visit('map'); retry(n=>n+1); }}>Read machines again</Key></div>}
    {!places || !view ? !failure && (screen === 'map' ? <>
      <span class="sr" role="status">Reading machines</span><MapView visit={visit} {...board}/>
    </> : <Loading label="Reading machines"/>) :
      screen === 'map' ? <MapView machines={view.machines} visit={visit} {...board}/> :
      <div class="pm-detail">
        <header class="pm-head">
          <div class="pm-crumb"><Key class="pm-back" rank="quiet" onClick={() => visit('map')}>Machines</Key><I n="chev"/>
            {machine && <EnvironmentMark env={machine.environment}/>}
            <Fit text={machine ? machine.name : screen === 'add' ? 'Add machine' : screen === 'environment' ? 'Add environment' : view.name}/>
          </div>
          {machine && <><span>{machine.kind}</span><MachineState machine={machine} card/></>}
          {machine && !adding && <MachineSettings.Actions machine={machine} places={places} name={view.name}
            add={() => visit({id:machine.id,adding:true})} back={back}/>}
        </header>
        {machine && !machine.live && <MachineAnswer machine={machine} offer={false}/>}
        {screen === 'project' ? <ProjectSettings places={places} view={view}/> :
          screen === 'environment' ? <div class="env-pane">
            <AddEnvironment added={() => { visit('add'); void places.refresh().catch(e=>fail(reason(e))); }}/>
            <div class="pm-finish"><Key onClick={back}>Cancel</Key></div>
          </div> :
          screen === 'add' || adding ? <AddMachine places={places} pool={view.pool} parent={machine || undefined}
            allUsed={view.machines.some(m=>!m.removed && m.id !== LOCAL_TARGET)} addEnvironment={()=>visit('environment')}
            done={id => {
              if (adding) visit({id});
              else { added.current = id; visit('map'); }
            }}/> :
          machine && <MachineSettings project={project} places={places} machine={machine} owner={view.owner}/>}
      </div>}
  </div>;
}
