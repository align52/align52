import { Key as ActionKey } from '../kit/key.tsx';
import { past } from './past.ts';
import { cycleTab, departingFace, topPicker } from '../picker.ts';
import { dragWords } from './board-drag.ts';
import { motionAllowed, timing as motionTiming } from '../motion/timing.ts';
import { Failed, Loading } from '../signs/index.tsx';
// “Frames”. A popup holds the keyboard until dismissal and returns it to its opener.
import { resultOf, why } from '../page.ts';
import type { ComponentChildren } from 'preact';
import type { Thought } from '../../../core/proto/protocol.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { type Review, Status, Told, hasResultChanges, review } from '../changes.tsx';
import { Answer, Diffstat, I, Key } from '../ui.tsx';
import { hit, spell } from '../keys.ts';
import { mac } from '../system.ts';
import * as L from './layout.ts';
import {
  discardResult, call, dismiss, fail, focus, focusSession, focusTerminal, label, layout, open,
  QUIET, byPerson, records, setLayout, sheetOpener, title, ui,
} from './model.ts';
import { SpeechSheet } from './consent.tsx';
import { SessionSheet } from './session.tsx';
import { RemoteFolderSheet } from './remote-folder.tsx';
import { RestartSheet } from './restart.tsx';
import { footing, room } from './form.tsx';
import { Settings } from './settings.tsx';

export type Act = { k: string; label: string; do: () => void; kind?: 'primary' | 'danger'; disabled?: boolean };

/** The frame of every sheet. `size`: a quick decision (the default), a form or a list (`md`), a view to read (`lg`).
 *  `choices`: answers that are a list of their own (where to move, where to send), each a row of the body with its
 *  key. `acts`: the foot. The way out (Esc) is always there, "Close" unless the sheet names it. A Return within 600 ms of its answer appearing or changing
 *  by itself is held back and said in the foot, so nothing meant for what was there before lands on it. `hint`: the foot has a place of a fixed height at its left for a line that
 *  comes and goes (null: empty), which Settings fills with the hint of the row pointed at or focused (form.tsx `foot`). Escape, which only puts it away, and a click are the person's at once. */
export function Frame({ title: name, aside, children, choices = [], acts = [], size = 'sm', hint, leading }: {
  title: ComponentChildren; aside?: ComponentChildren; children?: ComponentChildren; choices?: Act[]; acts?: Act[]; size?: 'sm' | 'md' | 'lg'; hint?: ComponentChildren; leading?: ComponentChildren;
}) {
  const [held, hold] = useState('');
  const out = acts.find((x) => x.k === 'esc') ?? { k: 'esc', label: 'Close', do: dismiss };
  const rest = acts.filter((x) => x.k !== 'esc');
  // What Return gives, and since when: from the moment it appears or changes by itself (the core's answer turns "Searching…" into a question), never by the
  // person's own key or click. A Return within 600 ms of that is held back: one meant for what was there before, or
  // pressed twice, never answers what the person has not seen.
  const returns = [...choices, ...rest].find((x) => x.k === '↩')?.label ?? '';
  const since = useRef({ what: returns, at: -Infinity });
  if (since.current.what !== returns) since.current = { what: returns, at: byPerson() ? since.current.at : performance.now() };
  // The answer: the one Return gives, else the only one there is, unless the answers are a list of their own.
  const main = rest.find((x) => x.kind === 'primary') ?? (rest.length === 1 && !choices.length ? rest[0] : undefined);
  // Escape does what the answer does (a sheet that only reports): one key is shown, the answer's; Escape still works.
  const one = !!main && main.do === out.do;
  const keys = (e: KeyboardEvent) => {
    const typing = (e.target as HTMLElement).matches('input, textarea');
    const act = [...choices, ...rest, out].find((x) => matches(x.k, e, typing));
    // Return or Space on a button of it is the browser's press of that button, and held back the same.
    const press = !act && (e.key === 'Enter' || e.key === ' ') && !!(e.target as HTMLElement).closest('button');
    // No Return within 600 ms of its answer appearing or changing by itself.
    const early = e.key === 'Enter' && performance.now() - since.current.at < QUIET;
    if (early && (act ? act !== out : press)) {
      e.preventDefault();
      e.stopPropagation();
      const k = act ? act.k : '↩';
      return hold(`You were typing: press ${said(k)} again${act ? ` to ${toDo(act.label)}` : ''}.`);
    }
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    hold('');
    if (!act.disabled) act.do();
  };
  const answer = (x: Act) => <Answer cls="act" disabled={x.disabled} title={x.label} k={x.k} label={x.label} danger={x.kind === 'danger'} onClick={x.do} />;
  return (
    <div class={`sheet ${size}`} role="dialog" aria-modal="true" aria-labelledby="sheet-title" aria-describedby="sheet-body" tabIndex={-1} data-keys onKeyDown={keys}>
      <header class="sh-h"><h2 id="sheet-title">{name}</h2>{aside}</header>
      <div class="sh-b" id="sheet-body">
        {children}
        {choices.length > 0 && <div class="choices">{choices.map(answer)}</div>}
      </div>
      <footer class="sh-f">
        {leading}
        {hint !== undefined && <div class="sh-say"><p class="sh-room" aria-hidden="true">{room().map((h) => <span>{h}</span>)}</p><p class="sh-hint"><span>{hint}</span></p></div>}
        {rest.filter((x) => x !== main).map(answer)}
        {held && <span class="sh-held" role="status">{held}</span>}
        <span class="sh-r">
          {!one && answer(out)}
          {main && (main.kind !== 'primary' ? answer(main)
            : <ActionKey rank="primary" type="button" class="key" disabled={main.disabled} title={main.label} onClick={main.do}><span>{main.label}</span><Key k={main.k} /></ActionKey>)}
        </span>
      </footer>
    </div>
  );
}
const cancel: Act = { k: 'esc', label: 'Cancel', do: dismiss };
/** Whether a key press is the one a choice's key cap shows. Return never presses a choice while a button or a field
 *  has the keyboard: those take it themselves. */
/** What an answer does, as the end of "press Return again to …": its label as a verb, "close" for one that only
 *  puts the sheet away (Done, Close, OK). */
const toDo = (label: string) => (/^(Done|Close|OK)$/.test(label) ? 'close' : label.replace(/…$/, '').toLowerCase());
/** A key as a sentence says it: Return (Enter off the Mac), Space, Escape, else as its cap spells it. */
const said = (k: string) => (k === '↩' ? (mac ? 'Return' : 'Enter') : k === 'Space' ? 'Space' : k === 'esc' ? 'Escape' : spell(k));
function matches(k: string, e: KeyboardEvent, typing: boolean) {
  if (e.isComposing) return false;
  const on = (e.target as HTMLElement).closest('button');
  if (k === 'esc') return e.key === 'Escape';
  if (k === '↩') return e.key === 'Enter' && !e.shiftKey && !e.metaKey && !on && !typing;
  if (k === '⇧↩') return e.key === 'Enter' && e.shiftKey && !typing;
  // Control-Backspace takes a word out of a field on Windows: there it is the field's while one has the keyboard.
  if (k === '⌘⌫') return hit(k, e) && (mac || !typing);
  if (k.startsWith('⌘')) return hit(k, e);
  return !typing && !e.metaKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === k.toLowerCase();
}
const quote = (s: string) => `“${s}”`;

/** The changes of a thought: its files, then the diff, each line marked by its sign as well as its shade. */
export function ResultPane({ id }: { id: string }) {
  const thought = records.thoughts.get(id) ?? past.thoughts.find(t => t.id === id);
  return thought ? <ResultContents thought={thought}/> : null;
}

function ResultContents({thought}: {thought:Thought}) {
  const answer=resultOf(thought)?.summary;
  const session=records.sessions.get(thought.session_id ?? '');
  const speaker=session?.agent ?? thought.agent;
  const failed=thought.status === 'failed';
  const terminal=session?.terminal_id && records.terminals.has(session.terminal_id) && thought.reason !== 'launch';
  return <section class="result-pane" role="tabpanel" aria-label="Result">
    <header><h1 title={thought.text}>{title(thought)}</h1>
      {thought.workdir && <Diffstat w={thought.workdir}/>}</header>
    {failed && <div class="task-failure"><Failed>{why(thought)}.</Failed>
      {terminal ? <ActionKey class="btn" onClick={()=>focusSession(session.id)}>Open terminal</ActionKey> :
        <ActionKey class="btn" onClick={()=>void call('thought.retry',{id:thought.id}).catch(fail)}>Try again</ActionKey>}
    </div>}
    {thought.workdir ? <ChangeReview t={thought}/> :
      (answer || !failed) && <p class="task-result" draggable={!!answer} onDragStart={e => answer && dragWords(e,answer,speaker)}>{answer ?? records.sessions.get(thought.session_id ?? '')?.activity.at(-1)}</p>}
  </section>;
}
function ChangeReview({ t }: {t:Thought}) {
  const id=t.id;
  const [r, setR] = useState<Review | null>(null);
  const [error, setError] = useState('');
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let here = true;
    setError(''); setR(null);
    void review(id, value => { if (here) setR(value); }).catch(e => { if (here) setError(e instanceof Error ? e.message : String(e)); });
    return () => { here = false; };
  }, [id, attempt]);
  const changes = hasResultChanges(t) ? t : null;
  const go = (path: string) => document.getElementById(`diff-${path}`)?.scrollIntoView({ block: 'start' });
  const discard = () => open({ kind: 'settle', thought: id });
  const acts: Act[] = changes && changes.workdir.changes !== 'discarded' ? [{ k:'D', label:'Discard', kind:'danger', do:discard }] : [];
  return (
    <>
      <div class="review">
        {changes && <><Status t={changes}/><Told t={changes}/></>}
        {error && <Failed class="said">Align52 could not read changes for {title(t)}. {error} <ActionKey class="btn" onClick={() => retry(n => n + 1)}>Read changes again</ActionKey></Failed>}
        {!r && !error && <Loading label="Reading the changes" />}
        {r && (
          <>
            {(r.files.length > 0 || r.more > 0) && <div class="files">
              {r.files.map((f) => (
                <button type="button" class="file" title={f.path} onClick={() => go(f.path)}>
                  <span class="ch">{f.change === 'added' ? 'A' : f.change === 'deleted' ? 'D' : f.change === 'type' ? 'T' : 'M'}</span>
                  <span class="path">{f.path}</span>
                  <span class="diff">{f.insertions === null ? 'binary' : <><i class="p">+{f.insertions}</i> <i class="m">−{f.deletions}</i></>}</span>
                </button>
              ))}
              {r.more > 0 && <p class="said">and {r.more} more {r.more === 1 ? 'file' : 'files'}</p>}
            </div>}
            <div class="code">
              {r.parsed.map((f) => (
                <section id={`diff-${f.path}`}>
                  <h4>{f.path}{f.change !== 'modified' && <span> {f.change}</span>}</h4>
                  {f.binary ? <p class="said">A binary file: no lines to show.</p> : (
                    <table>
                      {f.lines.map((l) => l.k === '@' ? <tr class="h"><td colSpan={3}>{l.t || '⋯'}</td></tr> : (
                        <tr class={l.k === '+' ? 'add' : l.k === '-' ? 'del' : ''}>
                          <td class="n">{l.k === '+' ? '' : l.a}</td><td class="n">{l.k === '-' ? '' : l.b}</td>
                          <td class="t"><span class="sign">{l.k === ' ' ? ' ' : l.k === '+' ? '+' : '−'}</span>{l.t}</td>
                        </tr>
                      ))}
                    </table>
                  )}
                </section>
              ))}
              {!r.cut && r.total > r.shown ? <p class="said cut">Showing {r.shown.toLocaleString()} of {r.total.toLocaleString()} changed lines on <code>{t.workdir?.branch}</code>.</p>
                : r.cut && <p class="said cut">The preview shows the beginning of the diff on <code>{t.workdir?.branch}</code>.</p>}
            </div>
          </>
        )}
      </div>
      <footer class="plan-actions">
        {acts.map((action) => <ActionKey type="button" class={action.kind === 'danger' ? 'btn danger' : 'btn'} onClick={action.do}>{action.label}</ActionKey>)}
      </footer>
    </>
  );
}

function Body({ d }: { d: NonNullable<typeof ui.sheet> }) {
  if (!d) return null;
  switch (d.kind) {
    case 'move': {
      const l = layout(d.project);
      const from = L.paneOf(l, d.id);
      const others = L.panes(l).filter((p) => p !== from);
      return (
        <Frame title={`Move ${quote(label(d.id))}${others.length ? ' to' : ''}`} acts={[cancel]} choices={others.slice(0, 9).map((p, i) => ({ k: String(i + 1), label: p.active ? `Beside ${label(p.active)}` : 'An empty pane', do: () => {
          setLayout(d.project, (cur) => L.move(cur, d.id, p.id));
          dismiss();
          focusTerminal(d.id);
        } }))}>{!others.length && <p>No other pane is open.</p>}</Frame>
      );
    }
    case 'settings':
      return <Frame size="lg" title="Settings" hint={footing()} acts={[{k:'esc',label:'Close',do:dismiss}]}><Settings at={d.at ?? 'general'} /></Frame>;
    case 'remote-folder':
      return <RemoteFolderSheet target={d.target} onPick={d.onPick} />;
    case 'speech':
      return <SpeechSheet />;
    case 'session':
      return <SessionSheet id={d.id} target={d.target} />;
    case 'restart':
      return <RestartSheet />;
    case 'settle': {
      const t = records.thoughts.get(d.thought) ?? past.thoughts.find(t => t.id === d.thought);
      if (!hasResultChanges(t) || t.workdir.changes === 'discarded') return <Frame title="No changes to discard" acts={[cancel]}/>;
      const go = () => { dismiss(); void discardResult(t).catch(fail); };
      return <Frame title={`Discard the changes of ${quote(title(t))}?`} acts={[{k:'⌘⌫',label:'Discard',kind:'danger',do:go},cancel]}>
        <p>{t.workdir.changes === 'kept' ? 'Discard reverses the kept changes in '+(t.workdir.destination ?? 'the project')+'.' :
          'Discard removes the working copy on '+t.workdir.branch+'.'}</p>
      </Frame>;
    }
  }
}

export function Sheets({motion}: {motion: boolean}) {
  const d = ui.sheet;
  // Settings is one sheet whichever of its sections is shown.
  const key = !d ? '' : d.kind === 'settings' ? d.kind : JSON.stringify(d);
  const layer = useRef<HTMLDivElement>(null);
  const previous = useRef('');
  const exit = useRef<HTMLElement | null>(null);
  const animations = useRef<Animation[]>([]);
  const [, finish] = useState(0);
  // “Frames”. Dismiss the live sheet immediately so its shortcuts, timers and
  // microphone stop. Only its last painted content stays for the exit motion.
  if (!d && previous.current && !exit.current && motion) {
    const live = layer.current?.querySelector<HTMLElement>('.sheet');
    if (live) {
      exit.current = departingFace(live);
      // The copy has no live fold transitions to finish. A body already on
      // its way out must leave with the live sheet, even during the fade.
      exit.current.querySelectorAll('.settings-fold:not([data-open]) > div').forEach(body => body.replaceChildren());
    }
  }
  useLayoutEffect(() => {
    const prior = previous.current;
    previous.current = key;
    const layerEl = layer.current;
    const copy = exit.current;
    // The scrim survives either reversal. Read its painted opacity before
    // retiring the old tracks, even if the outgoing face was already inert.
    const veil = layerEl?.querySelector<HTMLElement>('.scrim');
    const interruptedAt = animations.current[0]?.currentTime;
    const from = veil && animations.current.length ? Number(getComputedStyle(veil).opacity) : d && !prior ? 0 : 1;
    for (const a of animations.current) { a.onfinish = null; a.cancel(); }
    animations.current = [];
    if (d && copy) { copy.remove(); exit.current = null; }
    if (!d && copy && !copy.isConnected) layerEl?.append(copy);
    const sheet = layerEl?.querySelector<HTMLElement>('.sheet');
    if (!sheet || !veil) return;
    const complete = () => {
      for (const a of animations.current) { a.onfinish = null; a.cancel(); }
      animations.current = [];
      if (d) sheet.dataset.sheetState = 'open';
      else if (!ui.sheet) {
        copy?.remove();
        exit.current = null;
        finish(n => n + 1);
      }
    };
    const to = d ? 1 : 0;
    if (motion && motionAllowed() && from !== to) {
      sheet.dataset.sheetState = d ? 'opening' : 'closing';
      const options = {...motionTiming('--t-settle-short', d ? '--ease' : '--ease-glide'), fill:'both' as const};
      // A reversal travels only the time already spent leaving.
      if (copy && d && typeof interruptedAt === 'number') options.duration = interruptedAt;
      animations.current = [sheet, veil].map(el => el.animate({opacity:[from, to]}, options));
      const light = d?.kind === 'settings' && sheet.querySelector<HTMLElement>('.settings-light');
      if (light && !copy) {
        const button = sheetOpener()?.closest('button') ?? document.querySelector('.foot-settings button');
        if (button) {
          const key = button.getBoundingClientRect(), face = light.getBoundingClientRect();
          light.style.setProperty('--from-key', Math.round(key.left + key.width / 2 - face.left) + 'px ' +
            Math.round(key.top + key.height / 2 - face.top) + 'px');
          animations.current.push(light.animate({opacity:[1,0]}, options));
        }
      }
      animations.current[0]!.onfinish = complete;
    } else complete();
    if (!d || prior === key) return;
    // The sheet takes the keyboard at once, without the ring a key press would show: the first thing a person would
    // use where there is one (a field, the first answer, Settings' open section), else the sheet, whose keys then act.
    focus(sheet?.querySelector<HTMLElement>('[role=tab][aria-selected=true]') ?? sheet);
  }, [key, motion]);
  // Tab stays inside the sheet, from the moment it is there; the trap of the sheet before goes the same moment (one
  // that came by itself would give Shift-Tab to what is behind this one).
  useLayoutEffect(() => {
    if (!d) return undefined;
    const trap = (e: KeyboardEvent) => {
      const sheet = layer.current?.querySelector<HTMLElement>('[role=dialog]');
      if (!sheet || topPicker()) return;
      // Settings groups use arrow keys within the group. Other popups tab through every enabled answer.
      if (e.key === 'Tab') cycleTab(e, sheet, d.kind !== 'settings');
      if (e.key === 'Escape' && !sheet.contains(e.target as Node)) {
        // A removed or disabled field can leave focus on the window between renders.
        e.preventDefault();
        e.stopImmediatePropagation();
        sheet.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true, cancelable:true}));
      }
    };
    document.addEventListener('keydown', trap, true);
    return () => document.removeEventListener('keydown', trap, true);
  }, [key]);
  if (!d && !exit.current) return null;
  return (
    <div class="popup-layer" ref={layer} inert={!d}>
      <div class="scrim" onPointerDown={dismiss} />
      {d && <Body d={d} />}
    </div>
  );
}
