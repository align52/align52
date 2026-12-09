import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Field, Key, Mark, PlainName, type GiveSession } from '../../kit/index.ts';
import { I } from '../../ui.tsx';
import { spell } from '../../keys.ts';
import { MenuChip } from '../../workspace/form.tsx';
import { copyPagePrompt, defaultGiveDestination, giveDestinations, type SessionPromptBridge, type SupportedAgentId } from './give.ts';

export interface PersonGiveProps {
  project: string;
  name?: string;
  title?: string;
  /** A note has no name for the person apart from its title, so its head shows the title alone. */
  note?: boolean;
  face?: ComponentChildren;
  sessions: GiveSession[];
  agents: readonly SupportedAgentId[];
  bridge: SessionPromptBridge;
  close?: () => void;
}

export function PersonGive(props: PersonGiveProps) {
  return props.name ? <Compose key={props.name} {...props} name={props.name}/> : null;
}

function Compose({project, name, title, note, face, sessions, agents, bridge, close}: PersonGiveProps & {name:string}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sentence, write] = useState(''), [choice, choose] = useState('');
  const [feedback, say] = useState(''), [error, fail] = useState(''), [busy, lock] = useState(false);
  const options = giveDestinations(project, sessions, agents, bridge);
  const target = defaultGiveDestination(options, choice);
  const send = async () => {
    if (!target || busy) return;
    lock(true); fail('');
    try { await target.send(name, sentence); close?.(); say(note ? 'Note sent.' : 'Page sent.'); }
    catch (e) { fail(String(e)); }
    finally { lock(false); }
  };
  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    el.querySelector('textarea')?.focus();
    return () => {
      const hadFocus = el.contains(document.activeElement);
      el.close();
      if (hadFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} class="kit-compose" aria-label={'Send ' + (note && title || name) + ' to agent'}
    onCancel={e => { if (close) {e.preventDefault(); close();} }}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && close) { e.preventDefault(); close(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void send(); }
    }}>
    <header><span class="kit-token">{face && <span class="kit-miniature">{face}</span>}<strong>{title ?? name}</strong>{title && !note && <PlainName name={name}/>}</span></header>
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
