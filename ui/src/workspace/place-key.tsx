import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { usePicker } from '../picker.ts';
import { windowRevision } from '../page.ts';
import { Shimmer } from '../craft/index.tsx';
import { keyFace, useKeyInk } from '../kit/key.tsx';
import { COMMANDS } from '../keys.ts';
import { motionAllowed, onMotionStop } from '../motion/timing.ts';
import { shownPath } from '../system.ts';
import { LOCAL_TARGET } from '../client.ts';
import { Glyph, I, Key, keyIcon } from '../ui.tsx';
import { EnvironmentMark, keyEnvironmentMark } from './environment-mark.tsx';
import { useMachineChoice, type OfferedMachine } from './machine-choice.tsx';
import { pageLive } from './target-pages.ts';
import { envStore, environmentStateLabel, LOCAL_ENVIRONMENT } from './environments.ts';
import { FolderPath } from './folder-path.tsx';
import { placeKey } from './new-session-state.ts';
import { ANY_SANDBOX } from './sandbox.ts';
import { destinations, type TabPlace, type ProjectMachine } from './places.ts';
import { machineName, stepMachine, visitPlace, workspacePlaces } from './model.ts';

// A sandbox that runs is a place like a folder: shown by its mark, and told from the next by what is done in it.
export const PlaceBox = ({doing}: {doing?:string}) =>
  <span class="place-box">{keyEnvironmentMark(ANY_SANDBOX)}<span class="path">Sandbox</span>{doing && <small>{doing}</small>}</span>;

const short = (path:string) => shownPath(path).replace(/^\/home\/[^/]+(?=\/|$)/, '~');
type DraftDestination = {
  places:TabPlace[]; machines:ProjectMachine[]; locked:boolean; state?:string; name?:string;
  choose:(place:TabPlace)=>void; step:(direction:1|-1)=>void;
};

// The head and the fallback sheet share ordering, addresses and occupancy.
// Only starting a session adds Scratch.
export function placeRows(project:string, selected:TabPlace, offered?:TabPlace[], view = destinations(workspacePlaces(project).read())) {
  const places = view.flatMap(m => m.places);
  const routes = new Map(places.map(p => [placeKey(p),p]));
  const list:TabPlace[] = offered ?? places;
  return list.map(place => {
    const route = routes.get(placeKey(place));
    const target = route?.machine ?? place.target;
    const member = view.find(m => m.id === target);
    const env = member?.environment ?? (target === LOCAL_TARGET ? LOCAL_ENVIRONMENT : envStore.environmentById(target));
    // Scratch offers saved environments even without a project membership.
    const machine = member ?? (env && {id:target,name:env.name,state:environmentStateLabel(env),live:!env.removal && pageLive(target)});
    const box = !!route?.sandbox;
    const sandbox = envStore.environmentById(place.target);
    const source = sandbox?.sandbox_source ?? sandbox?.sandbox_project_id;
    const folder = source && places.find(p => p.target === target && p.project_id === source);
    return {
      place, route, target, env, box, machine,
      name:machine?.name ?? machineName(target),
      value:placeKey(place),
      title:box ? 'Sandbox' : short(place.checkout) || 'Scratch',
      path:short(folder ? folder.checkout : place.checkout) || 'Scratch',
      doing:box ? route.sessions[0]?.name : undefined,
      agents:[...new Set(route?.sessions.map(s => s.agent))],
      selected:placeKey(place) === placeKey(selected),
    };
  });
}
type Rows = ReturnType<typeof placeRows>;

// A connect attempt can start while another place is selected. Both
// the sidebar and an already open place menu own the status they show.
export function MachineState({machine, card}: {machine:ProjectMachine; card?:boolean}) {
  const {label} = useMachineChoice(machine, !!card);
  return <span key={label} class={card ? undefined : 'machine-state'}>{label}</span>;
}

function OfflineHeading({machine,env}: {machine:OfferedMachine; env:Rows[number]['env']}) {
  const {label,action} = useMachineChoice(machine);
  return <>
    <div class="place-heading kit-menu-group">{env && <EnvironmentMark env={env}/>}{machine.name}<small>{label}</small></div>
    {action}
  </>;
}

export function placeHeading({env,name,machine}: Rows[number]) {
  return machine && !machine.live ? <OfflineHeading key={machine.id} machine={machine} env={env}/> :
    <div class="place-heading kit-menu-group">{env && <EnvironmentMark env={env}/>}{name}</div>;
}

function PlacesMenu({ project, rows, draft, anchor, close }: {
  project:string; rows:Rows; draft?:DraftDestination; anchor:HTMLButtonElement; close:(restore:boolean)=>void;
}) {
  const panel = usePicker(() => anchor,close,false,false,undefined,true);
  const search = useRef({prefix:'',time:0});
  useLayoutEffect(() => {
    const menu = panel.current!;
    (menu.querySelector<HTMLButtonElement>('[aria-checked=true]') ?? menu.querySelector('button'))?.focus({focusVisible:false});
    const dismiss = () => close(true);
    window.addEventListener('blur', dismiss);
    return () => window.removeEventListener('blur', dismiss);
  }, []);
  const keys = (e: KeyboardEvent) => {
    if (e.defaultPrevented || (e.target as Element).closest('.rt-prompt')) return;
    const rows = [...panel.current!.querySelectorAll<HTMLElement>('button:enabled,input:enabled')];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    let next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 :
      e.key === 'ArrowDown' ? (at + 1) % rows.length : e.key === 'ArrowUp' ? (at + rows.length - 1) % rows.length : -1;
    if (e.key.length === 1 && e.key !== ' ' && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing) {
      const prefix = (e.timeStamp - search.current.time < 700 ? search.current.prefix : '') + e.key.toLowerCase();
      search.current = {prefix,time:e.timeStamp};
      next = rows.findIndex(row => [row.getAttribute('aria-label'),row.innerText,row.querySelector('.path')?.textContent?.split('/').pop()]
        .some(word => word?.toLowerCase().startsWith(prefix)));
    }
    if (next < 0) return;
    rows[next]!.focus({focusVisible:true});
    e.preventDefault();
    e.stopPropagation();
  };
  const step = (direction:1|-1) => {
    if (draft) draft.step(direction);
    else stepMachine(project,direction);
    close(true);
  };
  const groups = [...new Set(rows.map(r => r.target))];
  return <div class={'surface-menu places-menu' + (draft ? ' session-folders' : '')} role="menu" data-picker aria-label="Switch places" popover="manual" ref={panel} onKeyDown={keys}>
    {groups.map(target => {
      const group = rows.filter(r => r.target === target);
      const {name} = group[0]!;
      return <div key={target} role="group" aria-label={name}>
        {placeHeading(group[0]!)}
        {group.map(row => <button type="button" key={row.value} role="menuitemradio" aria-checked={row.selected}
          tabIndex={-1} title={row.place.checkout} aria-label={[name,row.title,row.doing].filter(Boolean).join(', ')}
          onClick={() => {
            if (draft) draft.choose(row.place);
            else if (row.route) visitPlace(project,row.route);
            close(true);
          }}>
          {row.box ? <PlaceBox doing={row.doing}/> : <FolderPath path={row.title}/>}
          {row.selected && <I n="check"/>}
          <span class="place-marks">{row.agents.map(agent => agent ? <Glyph key={agent} agent={agent} size={16}/> : <I n="term"/>)}</span>
        </button>)}
      </div>;
    })}
    {groups.length > 1 && <div class="place-steps">
      <button role="menuitem" type="button" tabIndex={-1} onClick={() => step(1)}>Next machine<Key k={COMMANDS['next-machine']!}/></button>
      <button role="menuitem" type="button" tabIndex={-1} onClick={() => step(-1)}>Previous<Key k={COMMANDS['previous-machine']!}/></button>
    </div>}
  </div>;
}

export function PlaceKey({project, place, draft}: {project:string; place:TabPlace; draft?:DraftDestination}) {
  const rows = placeRows(project,place,draft?.places,draft?.machines);
  const current = rows.find(row=>row.selected);
  const id = current?.target;
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, toggle] = useState(false);
  // A new name is lit on its first render. Clear the decoration when
  // its animation ends without replaying it on inventory updates.
  const previous = useRef(id);
  const [, refresh] = useState(0);
  const lit = !!previous.current && !!id && previous.current !== id && motionAllowed();
  const settle = () => { previous.current = id; refresh(n => n+1); };
  useLayoutEffect(() => {
    if (!lit) { previous.current = id; return; }
    return onMotionStop(settle);
  }, [lit,id]);
  useLayoutEffect(() => toggle(false), [project, place.target, place.project_id, draft?.locked]);
  useKeyInk(anchor, true, draft ? '--f-code' : '--f-num');
  const path = (draft ? current?.path : current?.title) ?? short(place.checkout);
  const box = !!current?.box, doing = draft && current?.doing;
  const folder = useMemo(() => box ? <PlaceBox doing={doing}/> : <FolderPath path={path} inKey/>, [box, doing, path, windowRevision, project, id]);
  const symbol = useMemo(() => current?.env && keyEnvironmentMark(current.env),
    [id,current?.env?.hops,current?.env?.name]);
  if (!draft && (rows.length < 2 || !current)) return null;
  const close = (restore: boolean) => {
    toggle(false);
    if (restore) {
      // The draft keeps its head. A second restore would undo a quick Tab.
      if (draft) return anchor.current?.focus({preventScroll:true});
      // Choosing an empty place from a working tab mounts a new draft head.
      requestAnimationFrame(() => (anchor.current ?? document.querySelector<HTMLElement>('.draft-head .place-key'))?.focus({preventScroll:true}));
    }
  };
  return <>
    <button ref={anchor} {...keyFace(draft ? 'place-key surface-chip' : 'place-key','quiet')} disabled={draft?.locked}
      aria-label="Machine and folder" aria-description={[current?.name ?? draft?.name,draft?.state,box && draft && 'Sandbox',box && doing,path].filter(Boolean).join(', ')}
      aria-expanded={open} aria-haspopup="menu" title={path !== place.checkout ? place.checkout || undefined : undefined} onClick={() => toggle(!open)}
      onPointerEnter={e => {
        const name = e.currentTarget.querySelector<HTMLElement>('.machine-name');
        if (name && !name.offsetWidth) e.currentTarget.title = e.currentTarget.getAttribute('aria-description') ?? '';
        else if (path !== place.checkout && place.checkout) e.currentTarget.title = place.checkout;
        else e.currentTarget.removeAttribute('title');
      }}
      onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); toggle(true); } }}>
      <span class="machine" key={id} onAnimationEnd={e => { if (e.animationName === 'craft-glint') settle(); }}>
        {symbol}
        <span class="machine-name">{lit && current ? <Shimmer>{current.name}</Shimmer> : current?.name ?? draft?.name}</span>
        {draft?.state && <small data-reserve={draft.state === 'Offline' ? 'Connecting' : undefined}>{draft.state}</small>}
      </span>
      {folder}
      {keyIcon('chev-down')}
    </button>
    {open && anchor.current && <PlacesMenu project={project} rows={rows} draft={draft} anchor={anchor.current} close={close}/>}
  </>;
}
