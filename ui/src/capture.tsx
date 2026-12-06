import { usePicker } from './picker.ts';
import { Failed as Failure, Loading, Refused } from './signs/index.tsx';
import type { Dictation, DictationTarget, Route } from '../../core/proto/protocol.ts';
import { useEffect, useLayoutEffect, useState, useRef } from 'preact/hooks';
import { uuid7 } from './client.ts';
import { hit, keyName, spell } from './keys.ts';
import { type Icon, rows } from './place.ts';
import { talkKey } from './page.ts';

import { AGENT_KEY, AgentControl, AgentList, chosen, open as openAgents } from './rings.tsx';
import { cancel, control, end, follow, mine, needs, place, recoverVoice, setAim, talk, voiced, voiceRecovery } from './speech/record.ts';
import { I, Key, Level, Mark, madeAt } from './ui.tsx';
import { agentName, call, core, coreIn, fail, openQuestions, page, pref, projectName, projects, serves, records, redraw, sessionName } from './page.ts';
import { clock } from './way.ts';
import { Shimmer } from './craft/index.tsx';

// “Routing”: the field, its project and the agent chosen for this one thought.
export const cap = {
  draft:'', dest:undefined as string|undefined, usual:undefined as string|undefined, current:null as string|null,
  agent:undefined as string|undefined, local:undefined as {model:string;local_server:string}|undefined,
  choosing:false,agents:false,findAgent:'',find:'',
  sending:0, sent:null as {id:string;to:string}|null, spoken:'',refused:'',hint:null as {text:string;route:Route}|null,
};
export const routing=()=>cap.sending>0;
const folder=(id?:string)=>id && records.projects.get(id)?.kind==='folder' && records.projects.get(id)?.open ? id : undefined;
const namedProject=(route?:Route)=>route?.confidence==='clear' && 'project' in route.to ? folder(route.to.project) : undefined;
function where(fallback?:string){
  return folder(cap.dest) ?? namedProject(cap.hint?.text===cap.draft.trim()?cap.hint.route:undefined) ?? folder(cap.usual) ?? folder(fallback);
}
function switchProject(id:string){
  cap.usual=id;
  void call('host.show',{surface:'workspace',at:'project:'+id}).catch(fail);
}

export async function takeWindowRequest<T>(key: string): Promise<T> {
  // The host can raise the other web view before WebKit delivers its storage change.
  const stored = localStorage.getItem(key) ?? await new Promise<string>((resolve, reject) => {
    const changed = (event: StorageEvent) => {
      if (event.key !== key || event.newValue === null) return;
      clearTimeout(timer);
      removeEventListener('storage', changed);
      resolve(event.newValue);
    };
    const timer = setTimeout(() => {
      removeEventListener('storage', changed);
      reject(new Error('The request could not be opened in the other window.'));
    }, 10000);
    addEventListener('storage', changed);
  });
  localStorage.removeItem(key);
  return JSON.parse(stored);
}

type Hooks = {
  /** After the folder panel: the workspace takes the keyboard back. */
  picked?: () => void;
  /** The sent thought started; the page may put the capture away. */
  started?: () => void;
  /** An agent that cannot run was chosen: the page shows where it is signed in. */
  agents?: (row:HTMLButtonElement) => void;
  /** Voice is not set up yet: the page leads to where it is (Setup's step in the window, Settings from the workspace). */
  speech?: () => void;
};

async function addProject(hooks: Hooks): Promise<string | undefined> {
  cap.choosing = false;
  try {
    const chosen = await call('host.pick', { folder: true });
    const added = chosen ? await call('project.add', { id: uuid7(), folder: chosen }) : undefined;
    if (added) cap.dest = added;
  } catch (e) {
    fail(e);
  }
  page.focus = '#capture-input';
  hooks.picked?.();
  redraw();
  return folder(cap.dest);
}

async function send(e:Event,hooks:Hooks,session?:string,project?:string){
  e.preventDefault();
  const text=cap.draft.trim();
  if(!text) return;
  const {dest,usual,agent,local}=cap;
  const id=uuid7();
  Object.assign(cap,{draft:'',agent:undefined,local:undefined,dest:undefined,hint:null,refused:'',sending:cap.sending+1});
  redraw();
  try{
    if(!core.in) await coreIn;
    const match=session ? undefined : await call('route.hint',{text});
    const named=namedProject(match);
    const to=folder(dest) ?? named ?? folder(usual) ?? folder(project);
    if(!session && !to) throw new Error('Open a project folder first.');
    if(dest || !(named && match?.confidence==='clear' && !match.brief)){
      const target = session ? records.sessions.get(session)?.project_id : to;
      await call('thought.capture', {
        id, text, strokes:[], source:'typed', agent, ...local,
        ...(session ? {session_id:session} : {project_id:to}),
      });
      cap.sent={id,to:target ?? ''};
    }
    if (to && !session) switchProject(to);
    if(to) hooks.started?.();
  }catch(e){
    if(!cap.draft){Object.assign(cap,{draft:text,dest,agent,local});}else cap.draft=text+'\n'+cap.draft;
    cap.refused = e instanceof Error && e.message ? e.message : typeof e === 'string' && e ? e : 'Align52 could not send the task.';
  }finally{cap.sending--;redraw();}
}

let hintTimer = 0;
/** Asks the core where the text typed so far would go, a moment after typing stops. */
function askRoute() {
  clearTimeout(hintTimer);
  // Before the core has answered nothing is asked (the questions would all go at once when it comes); then once.
  if (!core.in) return;
  const text = cap.draft.trim();
  if (!text) {
    cap.hint = null;
    return redraw();
  }
  hintTimer = window.setTimeout(() => {
    void call('route.hint', { text, current: cap.current, ...(cap.usual ? { view: cap.usual } : {}) }).then((route) => {
      cap.hint = { text, route };
      redraw();
    }, () => {});
  }, 150);
}

let destinationOpener: HTMLElement | null = null;
export function choose(open: boolean, source?:HTMLElement) {
  if (open) destinationOpener = source ?? document.activeElement as HTMLElement;
  cap.choosing = open;
  if (open) cap.agents = false;
  cap.find = '';
  // The field to find a project has the keyboard; the arrows reach the rows under it.
  page.focus = open ? '#cap-find' : '#capture-input';

  redraw();
}

function pick(dest: string) {
  Object.assign(cap, { dest, choosing: false });
  page.focus = '#capture-input';
  redraw();
}

/** The arrows move from the field through the destinations under it and back; Return in the field takes the first,
 *  the browser's Enter and Space press a row; Escape leaves everything as it was. Left and Right stay the field's. */
function arrows(e: KeyboardEvent) {
  const list = e.currentTarget as HTMLElement, field = list.querySelector<HTMLInputElement>('#cap-find');
  const items = [...list.querySelectorAll<HTMLElement>('button')];
  if (e.target === field && e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    e.stopPropagation();
    return items[0]?.click();
  }
  const sideways = e.key === 'ArrowRight' || e.key === 'ArrowLeft';
  const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
  if (!step || (sideways && e.target === field)) return;
  e.preventDefault();
  e.stopPropagation();
  const all = field ? [field, ...items] : items;
  const at = all.indexOf(document.activeElement as HTMLElement);
  all[(at + step + all.length) % all.length]?.focus({ focusVisible: true });
}

/** The open folders, the one a thought last went to first, and the Scratchpad. */
function recent() {
  const last = new Map<string, number>();
  for (const t of records.thoughts.values()) if (t.project_id) last.set(t.project_id, Math.max(last.get(t.project_id) ?? 0, t.updated));
  // The Scratchpad last: a thought goes there only when the person chooses it, so it is there to choose.
  return projects().sort((a, b) => Number(a.kind === 'scratch') - Number(b.kind === 'scratch') || (last.get(b.id) ?? 0) - (last.get(a.id) ?? 0) || a.name.localeCompare(b.name));
}

/** “Routing”. Search the open projects; the anchored list also offers opening a folder. */
function Places({ w, hooks }: { w: ReturnType<typeof where>; hooks: Hooks }) {
  const typed=cap.find.trim().toLowerCase();
  const list=rows({open:recent().filter(p=>[p.name,...p.aliases].some(n=>n.toLowerCase().includes(typed)))});
  const on=(to:string)=>to===w;
  const panel = usePicker(menu => menu.closest('.cap')?.querySelector('#dest-chip') ?? menu.closest('.cap')?.querySelector('textarea') ?? null, cancel => {
    choose(false);
    page.focus = cancel && destinationOpener?.isConnected ? destinationOpener : '';
  });
  return (
    <div key="list" ref={panel} popover="manual" data-picker class="cap-list places-list" role="listbox" aria-label="Choose destination" data-keys onKeyDown={arrows}
      onMouseDown={e => !(e.target as HTMLElement).closest('input') && e.preventDefault()}>
      <label class="cap-find">
        <I n="search" />
        <input id="cap-find" autocomplete="off" spellcheck={false} aria-label="Find a project" placeholder="Project" value={cap.find}
          onInput={(e) => {
            cap.find = e.currentTarget.value;

            redraw();
          }} />
        <Key k="esc" cap />
      </label>
      {/* Nothing found for what is typed: then the list is only Open another folder…, under this line. */}
      {list.map((r) => (r.to === 'add'
        ? <button type="button" onClick={() => void addProject(hooks)}>{icon(r.mark)}<span>{r.name}</span></button>
        : <button type="button" role="option" aria-selected={on(r.to)} data-to={r.to} onClick={() => pick(r.to)}>{icon(r.mark)}<span>{r.name}</span>{r.dim.map((d) => <em>{d}</em>)}</button>))}
    </div>
  );
}
/** A row's or the chip's icon (place.ts). */
const icon = (m: Icon) => <I n={m} />;

// ——— Voice ———

// A new thought when it is spoken into an empty Composer: captured as typing and Return would have, so it names its
// place the same way. Anything else is words for the field: one that holds text, a reply, a thought taken back.
setAim((field):DictationTarget=>{
  if(field?.id!=='capture-input'||field.value.trim()) return {kind:'text'};
  const id=uuid7(),{agent,local,dest,usual}=cap;
  cap.spoken=id;
  return {kind:'thought',id,text:'',strokes:[],source:'voice',agent,...local,
    ...(folder(dest)?{project_id:dest}:{view:folder(usual)})};
});
export function followSpeech(){
  const d=mine();
  if(d?.phase==='heard' && d.target.kind==='thought' && cap.spoken){
    const text=d.text;
    cap.spoken='';
    void call('route.hint',{text}).then(r=>{const p=namedProject(r);if(p)switchProject(p)},fail);
    cancel();return;
  }
  follow();
  const t=cap.spoken && records.thoughts.get(cap.spoken);
  if(t){
    cap.sent={id:t.id,to:t.project_id??''};
    if(t.project_id && t.project_id!==cap.usual) switchProject(t.project_id);
    Object.assign(cap,{spoken:'',dest:undefined,agent:undefined,local:undefined});
  }
}
const here=()=>!talk.field || talk.field.id==='capture-input';
/** What a dictation is doing, in a word. */
const hears = (d: Dictation | undefined) => (d?.phase === 'transcribing' ? 'Transcribing…' : d ? 'Listening' : 'Opening the microphone…');
const sizesField = globalThis.CSS?.supports('field-sizing', 'content');

/** The row while the person speaks and while their words are written down: the mark as loud as the voice, how long it
 *  has run once that matters, what letting go does, the key that ends a new thought as words to edit first (E), the
 *  way out, and the key that ends a recording a click keeps on. In the task field beside the plan (`raised`, “Craft”):
 *  “Listening” shimmering where the words will stand, and at the row's end the level as five bars as loud as the
 *  voice, the microphone in the accent and its key. */
function Hearing({ d, raised, said }: { d: Dictation | undefined; raised: boolean; said: boolean }) {
  const writing = d?.phase === 'transcribing';
  useEffect(() => {
    if (writing) return undefined;
    const timer = setInterval(redraw, 1000);
    return () => clearInterval(timer);
  }, [writing]);
  const time = d && !writing ? clock((Date.now() - madeAt(d.id)) / 1000, 300) : '';
  return (
    <div class="cap-row hear" role="status" data-phase={d?.phase ?? 'opening'}>
      {writing && <Mark s="working" label="" />}
      {!said && <b>{raised && !writing ? <Shimmer>{hears(d)}</Shimmer> : hears(d)}</b>}
      {time && <time>{time}</time>}
      {/* What is written down while the person speaks on (speech on this Mac): the last of it. */}
      {!writing && d?.text && <span class="hear-t">{d.text.slice(-90)}</span>}
      <span class="hear-x">{!writing && !talk.latched && d && (talk.kind === 'thought' ? 'Release to send task' : 'Release to insert words')}</span>
      {!writing && d && talk.kind === 'thought' && <button type="button" class="act" onClick={() => end(true)}><Key k="E" cap /><span>Edit first</span></button>}
      <button type="button" class="act" onClick={cancel}><Key k="esc" cap /><span>Cancel</span></button>
      {raised && !writing && <span class="hear-level" aria-hidden="true">{[.45, .8, 1, .7, .4].map((w, i) => <i key={i} style={{ '--l': String(Math.min(1, ((d?.level ?? 0) / 100) * w * 1.6)) }} />)}</span>}
      {raised && !writing && <span class="hear-mic" aria-hidden="true"><I n="mic" /><Key k={keyName(talkKey())} /></span>}
      {!writing && talk.latched && <button type="button" class={`key${raised ? ' lg' : ''}`} onClick={() => end()}><I n="ret" /><span>Done</span></button>}
    </div>
  );
}

/** A dictation that failed: the core's sentence as it is, what was heard so it can be used, and the way out. */
function Failed({ d }: { d: Dictation }) {
  const dismiss = () => (d.id === talk.id ? cancel() : void call('dictation.cancel', { id: d.id }).catch(fail));
  return (
    <section class="way failed" data-dictation={d.id}>
      <Failure class="way-h"><b>{d.error ?? 'The recording could not be transcribed.'}</b>
        {d.text && <button type="button" class="btn" onClick={() => (place(d.text), dismiss())}>Use these words</button>}
        <button type="button" class="act" onClick={dismiss}><Key k="esc" cap /><span>Dismiss</span></button>
      </Failure>
      {d.text && <p class="way-w"><span>Heard</span>{d.text}</p>}
    </section>
  );
}

/** `line`: the one line the empty field shows where the Composer is a project's (it does not roll there). */
/** `beside`: the field addresses the session of the terminal that Project stands paired with (workspace/model.ts
 *  besideOf): its who-place names the agent and the terminal's `title`, and the words go to that terminal about the
 *  entries `about` names, one chip each, without the board's selection brief. */
export function Capture({ raised = false, line, part, project, session, beside, visibleProject = project, shortcut, ...hooks }: Hooks & { raised?: boolean; line?: string; session?: string; beside?: { title: string; about: string[] }; part?: string; project?: string; visibleProject?: string; shortcut?: string }) {
  // The Composer that owns the microphone opens its voice settings.
  useEffect(() => {
    if (talk.said === 'service' && hooks.speech) {
      talk.said = '';
      hooks.speech();
    }
  });
  const w=session ? records.sessions.get(session)?.project_id ?? where(project) : where(project);
  const chip={name:projectName(w),mark:'folder' as Icon};
  const has=!!cap.draft.trim(),busy=!has&&cap.sending>0;
  const d=mine(),service=voiced(),hearing=here()&&(talk.asking||d?.phase==='recording'||d?.phase==='transcribing'),said=hearing&&!raised&&!cap.draft;
  const does = cap.refused ? 'Send again' : session ? 'Send' : 'Start';
  // Let layout wrap the draft and size its field in one pass. Older webviews need a measured height.
  const area = useRef<HTMLTextAreaElement>(null), fitted = useRef({ text: '', width: -1, size: '' });
  const fit = (width = fitted.current.width) => {
    if (sizesField) return;
    const el = area.current!, size = document.documentElement.dataset.text ?? '';
    if (el.value === fitted.current.text && width === fitted.current.width && size === fitted.current.size) return;
    fitted.current = { text: el.value, width, size };
    el.style.height = '0';
    el.style.height = `${el.scrollHeight}px`;
  };
  useLayoutEffect(() => fit());

  useLayoutEffect(() => {
    if (sizesField) return;
    let frame = 0;
    const watch = new ResizeObserver(([e]) => {
      const width = e!.contentRect.width;
      if (width === fitted.current.width) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit(width));
    });
    watch.observe(area.current!);
    const sized = new MutationObserver(() => fit());
    sized.observe(document.documentElement, { attributes: true, attributeFilter: ['data-text'] });
    return () => (watch.disconnect(), sized.disconnect(), cancelAnimationFrame(frame));
  }, []);
  return (
    <form class={`capture${raised ? ' raised' : ''}${cap.draft ? ' has' : ''}`} aria-busy={cap.sending > 0} data-keys

      onSubmit={(e) => void send(e,hooks,session,project)}
      onKeyDown={(e) => {
        if (hit(AGENT_KEY, e) && !chosen(session).fixed && !hearing) {
          // Who runs it, from anywhere in the Composer (the agent control's key).
          e.preventDefault();
          openAgents(!cap.agents);
        }
      }}>

      {/* Section 4 of the owner's first try: the Composer is one field. A press anywhere in it that is not on one of
          its keys puts the caret in the field. */}
      <div class="cap" onPointerDown={(e) => {
        const at = e.target as Element;
        if (at.closest('button,a,input,textarea,[role=listbox],[popover],.cap-list,label')) return;
        e.preventDefault();
        (e.currentTarget.querySelector<HTMLTextAreaElement>('textarea') ?? undefined)?.focus();
      }}>
        {(!hearing || raised) && <AgentControl session={session} title={undefined} />}
        {!raised && hearing && d?.phase === 'recording' && <Level size={28} l={d.level / 100} />}
        <textarea id="capture-input" data-refused={!!cap.refused} aria-invalid={!!cap.refused} aria-describedby={cap.refused ? "capture-refused" : undefined} ref={area} rows={1} autocomplete="off" spellcheck={false} aria-label="New task" placeholder={said ? hears(d) : hearing && raised ? '' : line ?? 'Task'}
          value={cap.draft}
          onInput={(e) => {
            const first = !cap.draft.trim();
            cap.draft = e.currentTarget.value;
            if (!cap.draft.trim()) cap.refused = '';
            fit();

            askRoute();
            // The first of a thought: the key says at once what Return now does.
            if (first) redraw();
          }}
          onKeyDown={(e) => {
            // Return sends, once however long it is held, and Shift-Return starts a new line; or, as the person set it
            // (`return_sends`), Return starts a new line and Command-Return sends (Control-Return off the Mac).
            const sends = e.key === 'Enter' && !e.isComposing && (pref('return_sends') ? !e.shiftKey : e.metaKey || e.ctrlKey);
            if (sends) e.repeat || void send(e, hooks, session, project);
            else if (!session && hit('⌘K', e)) {
              // The list, from the field: where it goes, chosen without the pointer.
              e.preventDefault();
              choose(true);
            }
          }} />
        {cap.agents && <AgentList signIn={hooks.agents} />}
        {cap.choosing && <Places w={w} hooks={hooks} />}
        {hearing ? <Hearing d={d} raised={raised} said={said} /> : (
          // Foundry changes 13–14 keep the selected place beside the task and leave its full name on the chip.
          <div key="foot" class="cap-row task-actions">
            {!session && w && w !== visibleProject && <button type="button" class="cap-to" id="dest-chip" aria-haspopup="listbox" aria-expanded={cap.choosing} data-starting={!core.in || undefined}
              aria-label={`Choose destination, ${chip.name}`} title="Choose destination" onClick={e => choose(!cap.choosing,e.currentTarget)}
              onKeyDown={(e) => (e.key === 'ArrowDown' || e.key === 'ArrowUp') && (e.preventDefault(), e.stopPropagation(), choose(true,e.currentTarget))}>
              {icon(chip.mark)}<b>{chip.name}</b>
              <I n="chev" />
            </button>}
            {shortcut && !has && <kbd class="cap-shortcut" title={'Type a task (' + shortcut + ')'}>{shortcut}</kbd>}
            <button type="button" class="mic" disabled={!core.in} data-off={(core.in && !service) || undefined} aria-label="Talk"
              title={!core.in ? undefined : service ? 'Hold to record, or click to start and stop recording' : 'Voice needs setting up first'}
              onPointerDown={(e) => control.down(e, area.current)} onClick={(e) => control.key(e, area.current)}>
              <span><I n="mic" /></span><Key k={keyName(talkKey())} />
            </button>
            {/* The dashboard and project line reveal their key when a thought is ready. */}
            {
            <button type="submit" class={`key${raised ? ' lg' : ''}`} disabled={!has} data-empty={!has && !busy || undefined} aria-busy={busy || undefined}>
              <span class="capture-key-face">{busy ? <Loading local label="Sending task" /> : <i class="key-ret">{!pref('return_sends') && spell('⌘↩').replace('↩', '')}<I n="ret" /></i>}
              <span class="capture-action">{does}</span></span>
            </button>}
          </div>
        )}
      </div>
      {talk.said && (talk.said !== 'service' || !hooks.speech) &&
        <Failure>{talk.said === 'service' ? needs() : talk.said}{voiceRecovery() && <button type="button" class="btn" onClick={() => recoverVoice(area.current)}>{voiceRecovery()}</button>}</Failure>}
      {cap.refused && <Refused id="capture-refused">{cap.refused}</Refused>}
      {d?.phase==='failed' && <Failed d={d}/>}
        </form>
  );
}
