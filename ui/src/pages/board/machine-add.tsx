import type { ComponentChildren } from 'preact';
import { useRef, useState } from 'preact/hooks';
import { LOCAL_TARGET } from '../../client.ts';
import { Key, RowSurface } from '../../kit/index.ts';
import { call } from '../../page.ts';
import { Refused } from '../../signs/index.tsx';
import { I } from '../../ui.tsx';
import { EnvironmentMark } from '../../workspace/environment-mark.tsx';
import { useMachineChoice } from '../../workspace/machine-choice.tsx';
import { taking } from '../../workspace/form.tsx';
import { open } from '../../workspace/model.ts';
import type { AddPlace, Machine, Places } from '../../workspace/places.ts';
import { folderName } from './machine-map.ts';
import { Fit, MachineField, reason, SandboxMark } from './machine-parts.tsx';

function Pick({ mark, name, detail, selected, disabled, choose }: {
  mark:ComponentChildren; name:string; detail?:string; selected:boolean; disabled?:boolean; choose:()=>void;
}) {
  return <RowSurface as="button" type="button" class="pm-pick" aria-pressed={selected} disabled={disabled} onClick={e => { taking(e); choose(); }}>
    <span>{mark}<Fit text={name}/></span><span>{detail && <Fit text={detail}/>}</span>{selected && <I n="check"/>}
  </RowSurface>;
}

function Destination({ places, machine, adding, done, busy, wait }: {
  places:Places; machine:Machine; adding:boolean; done:(id:string)=>void; busy:boolean; wait:(value:boolean)=>void;
}) {
  const [kind,pick] = useState<AddPlace['kind']>('existing');
  const [path,select] = useState('');
  const [draft,write] = useState('');
  const [error,say] = useState('');
  const next = useRef<HTMLButtonElement>(null);
  // Wait for the selected path to enable the key before moving focus. WebKit
  // can finish focusing the input after the keydown handler returns.
  const focusAdd = () => requestAnimationFrame(() => {
    const key = next.current;
    if (key?.isConnected && !key.disabled) key.focus({focusVisible:true});
  });
  const inactive = !machine.live || busy;
  const folder = kind === 'new' ? draft.trim() : path;
  const sandbox = kind === 'sandbox';
  const ready = !inactive && (sandbox ? !machine.sandboxUnavailable : !!folder);
  const label = sandbox ? 'Sandbox' : folderName(folder,machine.environment.machine?.home);
  const outcome = adding ? label ? `Add this machine with ${label}` : 'Add machine' :
    label ? `Add ${label} to ${machine.name}` : 'Add folder';

  const existing = async () => {
    pick('existing');
    say('');
    const onPick = (value:string) => {
      select(value);
      focusAdd();
    };
    if (machine.id !== LOCAL_TARGET) return open({kind:'remote-folder',target:machine.id,onPick});
    try {
      const value = await call('host.pick',{folder:true});
      if (value) onPick(value);
    } catch (e) { say(reason(e)); }
  };
  const submit = async () => {
    if (!ready) return;
    wait(true);
    say('');
    try {
      await places.add(machine.id,kind === 'sandbox' ? {kind} : {kind,folder});
      done(machine.id);
    } catch (e) { say(reason(e)); }
    finally { wait(false); }
  };
  return <>
    <div class="pm-step">Folder</div>
    <Pick name="Open a folder" mark={<I n="folder"/>} selected={kind === 'existing'} disabled={inactive} choose={existing}/>
    <Pick name="New folder" mark={<I n="plus"/>} selected={kind === 'new'} disabled={inactive}
      choose={() => { pick('new'); say(''); }}/>
    {kind === 'new' && <div class="pm-setting"><span>New folder path</span>
      <MachineField path autoFocus face="code" hint="New folder path" placeholder="~/projects/tapped" value={draft} disabled={inactive}
        onInput={text => { write(text); say(''); }} onKeyDown={e => {
          if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); focusAdd(); }
        }}/>
    </div>}
    <Pick name="Sandbox on this machine" mark={<SandboxMark/>} detail={machine.sandboxUnavailable} selected={sandbox}
      disabled={inactive || !!machine.sandboxUnavailable} choose={() => { pick('sandbox'); say(''); }}/>
    {error && <Refused class="pm-error">{error}</Refused>}
    <div class="pm-finish"><Key ref={next} rank="primary" disabled={!ready} onClick={submit} aria-label={outcome}>
      {folder && !sandbox ? <span class="pm-outcome">{adding ? 'Add this machine with' : 'Add'} <Fit text={label} path/>
        {!adding && ' to ' + machine.name}</span> : outcome}
    </Key></div>
  </>;
}

function PoolChoice({machine:m,selected,busy,choose}: {
  machine:Machine; selected:boolean; busy:boolean; choose:()=>void;
}) {
  const {label,action} = useMachineChoice(m);
  return <>
    <Pick name={m.name} mark={<EnvironmentMark env={m.environment}/>}
      detail={m.kind + (label === 'Connected' ? '' : ' — ' + label)} selected={selected}
      disabled={!m.live || busy} choose={choose}/>
    {action}
  </>;
}

export function AddMachine({ places, pool, parent, done, allUsed, addEnvironment }: {
  places:Places; pool:Machine[]; parent?:Machine; done:(id:string)=>void;
  allUsed:boolean; addEnvironment:()=>void;
}) {
  const [chosen,select] = useState(() => pool.find(m=>m.live)?.id);
  const [busy,wait] = useState(false);
  const machine = parent ?? pool.find(m=>m.id === chosen) ?? pool.find(m=>m.live);
  // Membership may already have moved the last row onto the map while
  // folder metadata is still arriving. Keep the pending form until done.
  const submitting = useRef<Machine | undefined>(undefined);
  if (!busy) submitting.current = machine;
  const destination = busy ? submitting.current : machine;
  if (!parent && !pool.length && !busy) return <div class="pm-empty">
    <span>{allUsed ? 'All environments in this project' : 'No environments'}</span>
    <Key rank="primary" icon={<I n="plus"/>} onClick={addEnvironment}>Add environment</Key>
  </div>;
  return <>
    {!parent && pool.length > 0 && <>
      <div class="pm-step">{pool.every(m=>m.live) ? 'Connected environments' : 'Environments'}</div>
      {pool.map(m => <PoolChoice key={m.id} machine={m} selected={machine?.id === m.id}
        busy={busy} choose={() => select(m.id)}/>)}
    </>}
    {destination && <Destination key={destination.id} machine={destination} places={places} adding={!parent} done={done} busy={busy} wait={wait}/>}
  </>;
}
