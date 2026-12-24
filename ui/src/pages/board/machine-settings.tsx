import { useEffect, useRef, useState } from 'preact/hooks';
import type { DevPreview, Isolate } from '../../../../core/proto/protocol.ts';
import { LOCAL_TARGET, recordKey } from '../../client.ts';
import { Key } from '../../kit/index.ts';
import { connectionTarget } from '../../page.ts';
import { Failed, Refused } from '../../signs/index.tsx';
import { useDevPreview } from '../../workspace/dev-preview.tsx';
import { Choice, MenuChip } from '../../workspace/form.tsx';
import type { FolderSettings, Place, PlaceRef, Places, ProjectMachine, ProjectPlaces, SharedSettings } from '../../workspace/places.ts';
import { addEnvironment } from '../../workspace/environments-live.ts';
import { open } from '../../workspace/model.ts';
import { SANDBOX_REACH } from '../../workspace/sandbox.ts';
import { pageClient } from '../../workspace/target-pages.ts';
import { folders } from './machine-map.ts';
import { Fit, Folder, MachineField, Sessions, reason } from './machine-parts.tsx';

const longestCopy = 'If work is active or pending';
const isolate: { value:Isolate; label:string }[] = [
  {value:'busy',label:longestCopy}, {value:'always',label:'Always'}, {value:'never',label:'Never'},
];
const copy = 'Agents use a Git copy', server = 'Start server with', address = 'Preview at', publish = 'Write published pages to';

function Edit({ name, value, disabled, save, placeholder, report }: {
  name:string; value:string; disabled:boolean; save:(text:string)=>Promise<void>; placeholder?:string; report?:(message:string)=>void;
}) {
  const [draft,setDraft] = useState<string>();
  const [saving,setSaving] = useState(false);
  const [error,setError] = useState('');
  const commit = async () => {
    if (saving || disabled || draft === undefined) return;
    if (draft === value) { setDraft(undefined); return; }
    setSaving(true);
    try {
      await save(draft);
      setDraft(undefined);
    } catch (error) { setError(reason(error)); report?.(reason(error)); }
    finally { setSaving(false); }
  };
  return <div class="pm-edit">
    <MachineField path={name === publish} hint={name} placeholder={placeholder ?? ''} disabled={disabled} readOnly={saving} face={name === address ? 'text' : 'code'}
      value={draft ?? value} onInput={v => { setDraft(v); setError(''); report?.(''); }}
      onBlur={() => void commit()} refused={!!error}
      onKeyDown={e => {
        if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); void commit(); }
      }}/>
    {error && !report && <Refused>{error}</Refused>}
  </div>;
}

export function ProjectSettings({ places, view }: { places:Places; view:ProjectPlaces }) {
  const [folder,setFolder] = useState<string>();
  const [failed,fail] = useState('');
  const [error,say] = useState<{row:keyof SharedSettings; message:string}>();
  const settings = view.settings;
  const live = !!places.route(view.owner)?.live;
  useEffect(() => {
    let current = true;
    if (live) void places.publishFolder().then(path => {
      if (current) { setFolder(path); fail(''); }
    }, e => { if (current) fail(reason(e)); });
    return () => { current = false; };
  }, [places,live]);

  // A second choice or a tab out of one field may arrive before the first
  // reply. Apply each patch to the last accepted object, in order.
  const writes = useRef(Promise.resolve());
  function row<K extends keyof SharedSettings>(field:K, name:string, all:[SharedSettings[K],string][]) {
    const change = (value:SharedSettings[K]) => {
      writes.current = writes.current.then(async () => {
        const previous = places.read().settings;
        if (!previous || previous[field] === value) return;
        say(undefined);
        await places.setShared({...previous,[field]:value});
      }).catch(e => say({row:field,message:reason(e)}));
    };
    return <div class="pm-setting">
      <span>{name}</span>
      <div>
        {settings && <fieldset disabled={!live}><Choice name={name} value={settings[field]} all={all} set={change}/></fieldset>}
        {error?.row === field && <Refused>{error.message}</Refused>}
      </div>
    </div>;
  }
  return <>
    {row('board_level','Tell agents about the board',[
      ['off','Never'],['mention','At launch'],['remind','At launch and once after edits'],
    ])}
    {row('sandbox_network','Sandboxes can reach',[...SANDBOX_REACH])}
    <div class="pm-setting"><span>{publish}</span>
      {failed ? <Failed>{failed}</Failed> : <Edit name={publish} value={folder ?? ''} disabled={!live || folder === undefined}
        save={async text => setFolder(await places.publishFolder(text))}/>}
    </div>
  </>;
}

// A fresh pages.list for the active pair would evict the board's long poll.
// Read that preview from its subscription, and ask other checkouts once.
function useDetection(project:string, place:Place) {
  const subscribed = useDevPreview().info;
  const current = place.target === connectionTarget() && place.project_id === project;
  const [other,show] = useState<DevPreview | null>();
  const {dev_command,preview_address} = place.info?.settings ?? {};
  useEffect(() => {
    const peer = pageClient(place.target);
    if (current || !place.live || place.sandbox || !peer?.offers('pages.list') || (dev_command && preview_address)) return;
    let active = true;
    void peer.call('pages.list',{project_id:place.project_id,canvas:true}).then(index => {
      if (active) show(index.preview);
    }, () => { if (active) show(null); });
    return () => { active = false; };
  }, [current,place.target,place.project_id,place.live,place.sandbox,dev_command,preview_address]);
  return current ? subscribed : other;
}

type Detail = { places:Places; machine:ProjectMachine; owner:PlaceRef; project:string };
function FolderRow({ places, machine, owner, project, place }: Detail & { place:Place }) {
  const [error,say] = useState('');
  const preview = useDetection(project,place);
  const settings = place.info?.settings;
  const disabled = !machine.live || !place.live;
  const removable = !(place.target === owner.target && place.project_id === owner.project_id) &&
    !(place.sandbox && machine.id === LOCAL_TARGET);
  const writes = useRef(Promise.resolve());
  const save = (patch:Partial<FolderSettings>) => {
    const request = writes.current.then(async () => {
      const current = places.find(place)?.info?.settings;
      if (!current) throw Error('Folder unavailable');
      await places.setFolder(place,{...current,...patch});
    });
    writes.current = request.catch(() => {});
    return request;
  };
  // A row :hover descendant rule restyles every field in both rows.
  // Change only the action at the crossing, without a component update.
  const reveal = (row: HTMLElement, on: boolean) =>
    row.querySelector('.pm-take')?.toggleAttribute('data-pointed', on);
  return <div class="pm-record" role="row" data-sandbox={place.sandbox || undefined}
    onPointerEnter={e => reveal(e.currentTarget,true)} onPointerLeave={e => reveal(e.currentTarget,false)}>
    <div role="cell" class="pm-location">
      <Folder place={place} home={machine.environment.machine?.home}/>
      {removable && !disabled && <Key rank="quiet" class="pm-take" aria-label={`Take out ${place.sandbox ? 'Sandbox' : place.checkout}`}
        onClick={() => { say(''); void places.remove(place.target,place.project_id).catch(e=>say(reason(e))); }}>Take out</Key>}
    </div>
    <div class="pm-branch" role="cell">{!place.sandbox && <Fit text={place.info?.branch ?? ''}/>}</div>
    <div role="cell"><Sessions place={place} size={18}/></div>
    {!place.sandbox && settings && <>
      <div role="cell" class="pm-option"><span>{copy}</span>
        <MenuChip key={disabled ? 'locked' : 'edit'} name={copy} options={isolate} value={settings.isolate} locked={disabled}
          choose={id => { say(''); void save({isolate:id as Isolate}).catch(e=>say(reason(e))); }}/>
      </div>
      <div role="cell" class="pm-option"><span>{server}</span>
        <Edit name={server} placeholder={preview?.command?.join(' ') || 'Detect command'} disabled={disabled} report={say}
          value={settings.dev_command ?? ''} save={text=>save({dev_command:text || null})}/>
      </div>
      <div role="cell" class="pm-option"><span>{address}</span>
        <Edit name={address} placeholder={preview?.servers[0]?.address || 'Detect address'} disabled={disabled} report={say}
          value={settings.preview_address ?? ''} save={text=>save({preview_address:text || null})}/>
      </div>
    </>}
    {error && <Refused>{error}</Refused>}
  </div>;
}

export function MachineSettings(props:Detail) {
  return <div role="table" class="pm-table" aria-label="Folders">
    <div class="pm-record pm-columns" role="row">
      {['Folder','Branch','Sessions',copy,server,address].map(label =>
        <span key={label} role="columnheader" data-widest={label === copy ? longestCopy : undefined}>{label}</span>)}
    </div>
    {folders(props.machine.places).map(place => <FolderRow key={recordKey(place.target,place.project_id)} {...props} place={place}/>)}
  </div>;
}

function DiscardWaiting({ machine, places }: { machine:ProjectMachine; places:Places }) {
  const [armed,arm] = useState<ProjectMachine>();
  const [busy,wait] = useState(false);
  const [error,say] = useState('');
  const n = machine.pending!;
  const label = `${n} waiting board change${n === 1 ? '' : 's'}`;
  const conflicts = machine.outboxes?.flatMap(box => box.edits.flatMap(edit => edit.conflict ? [edit.conflict] : []));
  return <div class="pm-actions pm-discard">
    {error && <Refused>{error}</Refused>}
    {armed && conflicts?.map((message,i) => <Refused key={i}>{message}</Refused>)}
    <Key rank="quiet" tone={armed ? 'gone' : undefined} disabled={busy}
      onMouseDown={e => {
        // Keep WebKit from blurring (and disarming) the key before the second click.
        if (e.button === 0) { e.preventDefault(); e.currentTarget.focus(); }
      }}
      onBlur={() => arm(undefined)} onKeyDown={e => {
        if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault();
        if (armed && e.key === 'Escape') { e.preventDefault(); arm(undefined); }
      }}
      onClick={async e => {
        if (busy || e.detail > 1) return;
        const key = e.currentTarget;
        say('');
        if (!armed) { arm(machine); return; }
        const back = key.closest('.pm-head')?.querySelector<HTMLButtonElement>('.pm-back');
        wait(true);
        try {
          await places.discardWaiting(armed);
          if (document.activeElement === document.body || document.activeElement === key) back?.focus();
        } catch (e) { say(reason(e)); }
        finally { arm(undefined); wait(false); }
      }}>{armed ? 'Permanently discard ' + label : 'Discard ' + label}</Key>
  </div>;
}

MachineSettings.Actions = function Actions({ places, machine, name, add, back }: {
  places:Places; machine:ProjectMachine; name:string; add:()=>void; back:()=>void;
}) {
  const [error,say] = useState('');
  const [busy,wait] = useState(false);
  const running = machine.places.some(p => p.sessions.length);
  useEffect(() => { say(''); }, [running,machine.live]);
  const remove = async () => {
    wait(true);
    try { await places.remove(machine.id); back(); }
    catch (e) { say(reason(e)); }
    finally { wait(false); }
  };
  if (machine.removed) {
    const {hops} = machine.environment;
    const restore = async () => {
      wait(true);
      try { await addEnvironment(machine.name,hops); }
      catch (e) { say(reason(e)); }
      finally { wait(false); }
    };
    return <div class="pm-actions pm-removed">
      {error && <Refused>{error}</Refused>}
      {places.read().owner.target !== machine.id && !machine.pending && !running &&
        <Key rank="quiet" disabled={busy} onClick={remove}>{`Take ${machine.name} out of ${name}`}</Key>}
      {hops.length ? <Key disabled={busy} onClick={restore}>{`Add ${machine.name} again`}</Key> :
        <Key onClick={() => open({kind:'settings',at:'environments'})}>Open Environments</Key>}
    </div>;
  }
  if (!machine.live) return machine.pending
    ? <DiscardWaiting machine={machine} places={places}/> : null;
  return <div class="pm-actions">
    {machine.id !== LOCAL_TARGET && (error ? <Refused>{error}</Refused> :
      <Key rank="quiet" disabled={busy} onClick={remove}>
        <Fit text={`Take ${machine.name} out of ${name}`}/>
      </Key>)}
    <Key class="pm-add-folder" disabled={busy} onClick={add}>Add folder</Key>
  </div>;
};
