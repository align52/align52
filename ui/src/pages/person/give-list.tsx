import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Field, Key, Mark, PlainName, type GiveSession } from '../../kit/index.ts';
import { I } from '../../ui.tsx';
import { spell } from '../../keys.ts';
import { MenuChip } from '../../workspace/form.tsx';
import { SUPPORTED_AGENTS, copyPagePrompt, giveToNewSession, giveToSession, type SessionPromptBridge, type SupportedAgentId } from './give.ts';

export interface PersonGiveProps {
  project: string;
  name?: string;
  title?: string;
  face?: ComponentChildren;
  sessions: GiveSession[];
  agents: readonly SupportedAgentId[];
  bridge: SessionPromptBridge;
  close?: () => void;
}

export function PersonGive(props: PersonGiveProps) {
  return props.name ? <Compose key={props.name} {...props} name={props.name}/> : null;
}

function Compose({project, name, title, face, sessions, agents, bridge, close}: PersonGiveProps & {name:string}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sentence, write] = useState(''), [choice, choose] = useState('');
  const [feedback, say] = useState(''), [error, fail] = useState(''), [busy, lock] = useState(false);
  const ordered = [...sessions].sort((a,b) => a.by.localeCompare(b.by) || (a.works ?? a.by).localeCompare(b.works ?? b.by) || a.id.localeCompare(b.id));
  const options = [
    ...ordered.map(s => ({value:s.id, label:s.works ?? s.by, maker:s.maker, group:s.by, state:s.state,
      action:'Send to ' + s.by, send:() => giveToSession(bridge,s.id,name,sentence)})),
    ...SUPPORTED_AGENTS.filter(a => agents.includes(a.id)).sort((a,b) => a.name.localeCompare(b.name)).map(a => ({
      value:'new:'+a.id, label:a.name, maker:a.id, group:'New session', state:'New session',
      action:'Start ' + a.name + ' and send', send:() => giveToNewSession(bridge,project,a.id,name,sentence)}))
  ];
  const target = options.find(o => o.value === choice) ?? options.find(o => o.state === 'idle') ?? options[0];
  const send = async () => {
    if (!target || busy) return;
    lock(true); fail('');
    try { await target.send(); close?.(); say('Page sent.'); }
    catch (e) { fail(String(e)); }
    finally { lock(false); }
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('textarea')?.focus();
    return () => el.close();
  }, []);
  return <dialog ref={dialog} class="kit-compose" aria-label={'Send ' + name + ' to agent'}
    onCancel={e => { if (close) {e.preventDefault(); close();} }}
    onKeyDown={e => { e.stopPropagation(); if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void send(); } }}>
    <header><span class="kit-token">{face && <span class="kit-miniature">{face}</span>}<strong>{title ?? name}</strong>{title && <PlainName name={name}/>}</span></header>
    <div class="kit-raster"/>
    <Field hint="Note to the agent" lines value={sentence} onInput={write}/>
    <div class="kit-raster"/>
    <div class="kit-destination"><MenuChip name="Destination" value={target?.value ?? ''} label={target ? target.label + '　' + target.state : 'No sessions available'}
      mark={target && <Mark maker={target.maker}/>} choose={choose}
      options={options.map(o => ({...o, content:<span class="kit-destination-entry" data-maker={o.maker}><Mark maker={o.maker}/><span>{o.label}</span><small>{o.state}</small></span>}))}/>
    </div>
    {error && <p role="alert">{error}</p>}{feedback && <p role="status">{feedback}</p>}
    <footer><Key rank="quiet" cap="esc" onClick={() => close ? close() : dialog.current?.close()}>Close</Key>
      <Key rank="quiet" icon={<I n="copy"/>} onClick={() => void copyPagePrompt(bridge,name,sentence).then(() => say('Prompt copied.'), e => fail(String(e)))}>Copy as a prompt</Key>
      <Key rank="primary" cap={spell('⌘↩')} aria-label={target?.action ?? 'Send to agent'} disabled={!target || busy} onClick={() => void send()}>{target?.action ?? 'Send to agent'}</Key></footer>
  </dialog>;
}
