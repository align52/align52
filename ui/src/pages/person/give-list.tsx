import { useSessionChoice, useLimits, ModelChip, EffortSlider, WeeklyLimit, rememberStart } from '../../workspace/session-controls.tsx';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { Field, Key, Mark, PlainName, type GiveSession } from '../../kit/index.ts';
import { call, records } from '../../page.ts';
import { targetOf, recordKey } from '../../client.ts';
import { envStore } from '../../workspace/environments.ts';
import { I } from '../../ui.tsx';
import { spell } from '../../keys.ts';
import { MenuChip } from '../../workspace/form.tsx';
import { supportedAgentName, copyPagePrompt, defaultGiveDestination, giveDestinations, type SessionPromptBridge, type SupportedAgentId } from './give.ts';

export interface PersonGiveProps {
  project: string;
  name?: string;
  title?: string;
  version?: string;
  /** A note has no name for the person apart from its title, so its head shows the title alone. */
  note?: boolean;
  face?: ComponentChildren;
  /** Flat leading mark beside the title (no nested pill), used by sandbox diff review. */
  mark?: ComponentChildren;
  /** Quiet right-hand label in the header (for example the project name). */
  aside?: string;
  /** Placeholder text for the composer textarea. */
  hint?: string;
  /** Quiet right-hand label in the destination row (for example "This computer"). */
  destinationAside?: string;
  /** Restrict destinations strictly to this computer (never query remote environments). */
  localOnly?: boolean;
  /** Optional prefilled editable text (used when answering a page). */
  initialSentence?: string;
  /** Optional sketch attachments shown under the prompt field. */
  attachments?: readonly { label: string; file: string; svg?: string }[];
  /** Custom formatter for the sent and copied prompt text. */
  formatPrompt?: (name: string, sentence?: string) => string;
  /** Status message announced after sending. */
  sentLabel?: string;
  sessions: GiveSession[];
  agents: readonly SupportedAgentId[];
  bridge: SessionPromptBridge;
  close?: () => void;
}

export function PersonGive(props: PersonGiveProps) {
  return props.name ? <Compose key={props.name} {...props} name={props.name}/> : null;
}

function Compose({
  project, name, title, version, note, face, mark, aside, hint, destinationAside, localOnly, initialSentence, attachments, formatPrompt, sentLabel,
  sessions, agents, bridge, close,
}: PersonGiveProps & {name:string}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [sentence, write] = useState(initialSentence ?? ''), [choice, choose] = useState('');
  const [feedback, say] = useState(''), [error, fail] = useState(''), [busy, lock] = useState(false);
  const [remote, setRemote] = useState<GiveSession[]>([]);
  const origin = targetOf(records.projects.get(project));
  useEffect(() => {
    let current = true;
    setRemote([]);
    if (!localOnly && version && envStore.hasRemoteEnvironments()) {
      void call('host.environment_board_sessions', {target:origin, project_id:project}).then(rows => {
        if (current) setRemote(rows.map(row => ({id:recordKey(row.target,row.id), maker:row.agent, by:supportedAgentName(row.agent),
          works:row.name || supportedAgentName(row.agent), state:envStore.environmentById(row.target)?.name ?? row.state})));
      }, e => { if (current) fail(String(e)); });
    }
    return () => {current=false;};
  }, [origin, project, version, localOnly]);
  const options = giveDestinations(project, localOnly ? sessions : [...sessions,...remote], agents, {
    ...bridge,
    async pasteIntoSession(id,text) {
      const [target, session] = id.split('\0');
      if (!session || envStore.isSandboxTarget(target)) return bridge.pasteIntoSession(id,text);
      await call('pages.give', {project_id:project, target, session_id:session, page:name, version, text, bracketed:false});
      return 'pasted';
    }
  }, formatPrompt);
  const target = defaultGiveDestination(options, choice);
  const selection = useSessionChoice(target?.value.startsWith('new:') ? target.maker : '');
  const limits = useLimits(origin);
  const send = async () => {
    if (!target || busy) return;
    lock(true); fail('');
    try {
      await target.send(name, sentence, selection.args);
      if (target.value.startsWith('new:')) rememberStart(target.maker);
      close?.(); say(sentLabel ?? (note ? 'Note sent.' : 'Page sent.'));
    }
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
  return <dialog ref={dialog} class="kit-compose" data-answered={initialSentence ? '' : undefined} aria-label={'Send ' + ((mark || note) && title || name) + ' to agent'}
    onCancel={e => { if (close) {e.preventDefault(); close();} }}
    onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && close) { e.preventDefault(); close(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); void send(); }
    }}>
    <header class={mark ? 'kit-compose-head' : undefined}>
      {mark ? (
        <>
          {mark}
          <strong>{title ?? name}</strong>
          {aside && <span class="kit-compose-aside">{aside}</span>}
        </>
      ) : (
        <span class="kit-token">{face && <span class="kit-miniature">{face}</span>}<strong>{title ?? name}</strong>{title && !note && <PlainName name={name}/>}</span>
      )}
    </header>
    <div class="kit-raster"/>
    <Field hint={hint ?? 'Note to the agent'} lines value={sentence} onInput={write}/>
    {!!attachments?.length && (
      <div class="kit-compose-attachments" aria-label="Attached sketches">
        {attachments.map((item) => (
          <div key={`${item.label}:${item.file}`} class="kit-compose-attachment">
            {item.svg && <div class="kit-compose-attachment-thumb" aria-hidden="true" dangerouslySetInnerHTML={{ __html: item.svg }} />}
            <span class="kit-compose-attachment-meta">
              <I n="clip" />
              <strong>{item.label}</strong>
              <span class="kit-compose-attachment-file">{item.file}</span>
            </span>
          </div>
        ))}
      </div>
    )}
    <div class="kit-raster"/>
    <div class="kit-destination"><MenuChip name="Destination" menuClass="session-destinations" value={target?.value ?? ''} label={target ? target.label + '　' + target.state : 'No sessions available'}
      mark={target && <Mark maker={target.maker}/>} choose={choose}
      options={options.map(o => ({...o, ariaLabel:`${o.label}, ${o.state}`, content:<span class="kit-destination-entry" data-maker={o.maker}><Mark maker={o.maker}/><span>{o.label}</span><small>{o.state}</small></span>}))}/>
      <ModelChip selection={selection}/>
      {!!selection.choices?.models.length && <WeeklyLimit agent={selection.agent} limits={limits}/>}
      {destinationAside && !selection.choices?.models.length && <span class="kit-compose-aside">{destinationAside}</span>}
    </div>
    <EffortSlider key={selection.agent} selection={selection}/>
    {error && <p role="alert">{error}</p>}{feedback && <p role="status">{feedback}</p>}
    <footer><Key rank="quiet" cap="esc" onClick={() => close ? close() : dialog.current?.close()}>Close</Key>
      <Key aria-label="Copy as a prompt" onClick={() => void copyPagePrompt(bridge,name,sentence,formatPrompt).then(() => say('Prompt copied.'), e => fail(String(e)))}>Copy as a prompt</Key>
      <Key rank="primary" cap={spell('⌘↩')} aria-label={target?.action ?? 'Send to agent'} disabled={!target || busy} onClick={() => void send()}>{target?.action ?? 'Send to agent'}</Key></footer>
  </dialog>;
}
