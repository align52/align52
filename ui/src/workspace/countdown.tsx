import { Key as ActionKey } from '../kit/key.tsx';
import { LOCAL_TARGET } from '../client.ts';
import { records } from '../page.ts';
import { terminalTabId } from './environments-live.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cancelEnding, countdowns, finishEnding, isScratchWorkspace, label, layout, projectName, scratchWorkspaceId, ui } from './model.ts';
import { Failed } from '../signs/index.tsx';
import { paneOf } from './layout.ts';
import { I } from '../ui.tsx';
import { receipt } from './terminal-motion.ts';

// A project, background process or hidden pane has no visible tab to own its controls.
function inTab(id: string) {
  const request = countdowns.get(id)?.request;
  if (!request || request.kind === 'close-workspace' || request.project !== ui.view) return false;
  const tree = layout(ui.view), pane = paneOf(tree, id);
  return !!pane && (!tree.focus || pane.id === tree.selected);
}

/** Count of live terminals and running sandboxes named in a project close key, row status, and countdown. */
export function closeCountWords(terminals: number, sandboxes: number) {
  const parts: string[] = [];
  if (terminals > 0) parts.push(`${terminals} ${terminals === 1 ? 'terminal' : 'terminals'}`);
  if (sandboxes > 0) parts.push(`${sandboxes} ${sandboxes === 1 ? 'sandbox' : 'sandboxes'}`);
  return parts.join(', ');
}

function visible(id: string) {
  const pending = countdowns.get(id);
  if (!pending) return false;
  const { request, phase } = pending;
  const idle = request.kind === 'close-workspace'
    ? (request.sandboxes?.length ?? 0) === 0 && request.busy.every(t => t.runs.state === 'idle')
    : request.runs?.state === 'idle';
  return !(idle && phase === 'sending');
}

export function EndingRows() {
  const rows = [...countdowns].filter(([id]) => visible(id) && !inTab(id));
  if (!rows.length) return null;
  // A background session or a whole project borrows the title's slot. Even
  // a refusal or a second deadline must leave the entire deck to the panes.
  return <div class="window-endings">
    {rows.map(([id, pending]) => <EndingRow key={id} id={id} deadline={pending.deadline} />)}
  </div>;
}

export function hasTabEnding(id: string) {
  return visible(id) && inTab(id);
}

export function TabEnding({ id }: { id: string }) {
  const pending = countdowns.get(id);
  return pending && visible(id) && inTab(id) ? <EndingRow id={id} deadline={pending.deadline} docked /> : null;
}

function EndingRow({ id, deadline, docked }: { id: string; deadline: number; docked?: boolean }) {
  const left = () => Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
  const [seconds, show] = useState(left);
  useEffect(() => {
    // Align the next change to the deadline even if the pane was just moved.
    let timer: number;
    const tick = () => {
      const remaining = left();
      show(remaining);
      if (remaining) timer = window.setTimeout(tick, deadline - Date.now() - (remaining - 1) * 1000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [deadline]);
  const pending = countdowns.get(id);
  const endButton = useRef<HTMLButtonElement>(null);
  const sentFromButton = useRef(false);
  useLayoutEffect(() => {
    // “Before ending a running session”. Replacing the sending row with its
    // refusal can blur the button in WebKit. Keep the retry under the keyboard
    // unless the person moved focus elsewhere while the call was outstanding.
    if (pending?.phase !== 'failed' || !sentFromButton.current) return;
    sentFromButton.current = false;
    if (document.activeElement === document.body) endButton.current?.focus({preventScroll:true});
  }, [pending?.phase]);
  if (!pending) return null;
  const request = pending.request;
  const project = request.kind === 'close-workspace';
  const scratchClose = project && !!request.scratch;
  const name = project ? projectName(request.project) : label(id);
  const verb = scratchClose ? 'End' : request.kind === 'discard' ? 'Discard' : request.kind === 'stop' ? 'Stop' : 'Close';
  const sandboxes = project ? (request.sandboxes ?? []) : [];
  const count = project ? Math.max(request.total ?? 0, request.busy.length) : 0;
  const what = scratchClose
    ? `${verb} ${count} ${name} ${count === 1 ? 'terminal' : 'terminals'}`
    : verb + ' ' + name;
  const countWords = project && !scratchClose ? closeCountWords(count, sandboxes.length) : '';
  const details = scratchClose
    ? (request.terminals ?? request.busy.map(t => t.id)).map(tid => label(tid)).join(', ')
    : project
      ? countWords
      : request.runs?.what.join(', ');
  const programs = project
    ? [...request.busy.map(t => [label(t.id), ...t.runs.what].join(' — ')), ...sandboxes.map(s => s.name)].join(', ')
    : details;
  const description = project
    ? [what, countWords, programs].filter(Boolean).join(' — ')
    : (details ? what + ' — ' + details : what);
  const failed = pending.phase === 'failed', sending = pending.phase === 'sending';
  const action = verb + (failed ? ' again' : sending ? '…' : ' now');
  if (docked) {
    return <div class="ending-row ending-tab" data-ending={id} role="group" aria-label={description}
      title={failed ? what + ' failed. ' + pending.reason : description}>
      <button ref={endButton} type="button" class="end-now" aria-label={action} title={failed ? action + ' — ' + pending.reason : action + ' — ' + description} aria-disabled={sending}
        onClick={e => { e.currentTarget.focus(); if (!sending) { sentFromButton.current = true; void finishEnding(request); } }}>
        <I n={failed ? 'ret' : 'x'} />
      </button>
      {failed ? <Failed as="span">{pending.reason}</Failed> :
        <span class="ending-what">{name}{sending ? '…' : ''}</span>}
      {!sending && <button type="button" class="undo-tab" aria-label={failed ? 'Dismiss' : 'Undo'} onClick={e => {
        if (!failed) receipt(e.currentTarget.closest('.tabw')!, 'undo-ink', e.currentTarget);
        cancelEnding(id, true);
      }}>{failed ? 'Dismiss' : <>Undo <span role="timer" aria-label={`in ${seconds} s`}>{seconds}</span></>}</button>}
    </div>;
  }
  return <div class="ending-row" data-ending={id} role="group" aria-label={description}
    title={failed ? what + ' failed. ' + pending.reason : description}>
    {failed ? <Failed as="span"><span>{what} failed. {pending.reason}</span></Failed> :
      <span class="ending-what" tabIndex={0} aria-label={description}>{what}{sending ? '…' : ''}</span>}
    {pending.phase === 'countdown' && <><span class="ending-time" role="timer">in {seconds} s</span>
      {details && <span class="ending-program">{details}</span>}</>}
    {!sending && <ActionKey key="undo" type="button" class="btn" onClick={() => cancelEnding(id, true)}>{failed ? 'Dismiss' : 'Undo'}</ActionKey>}
    <ActionKey key="end" ref={endButton} type="button" class={sending ? 'btn danger is-off' : 'btn danger'} aria-disabled={sending}
      aria-label={action} title={action} icon={<I n={failed ? 'ret' : 'x'} />}
      onClick={e => { e.currentTarget.focus(); if (!sending) { sentFromButton.current = true; void finishEnding(request); } }}>{action}</ActionKey>
  </div>;
}

/** The row itself, the focused sidebar target, or the focused pane owns Esc.
 * A pane can have several closing tabs. Its active tab gets first refusal. */
export function endingAt(target: Element | null) {
  const row = target?.closest<HTMLElement>('.srow');
  const exact = target?.closest<HTMLElement>('[data-ending],.srow,.tab')?.dataset;
  const id = exact?.ending ?? (row && exact?.id ? terminalTabId(row.dataset.target ?? LOCAL_TARGET, exact.id) : exact?.id);
  if (id && countdowns.has(id)) return id;
  const project = target?.closest<HTMLElement>('section.ws')?.dataset.workspace;
  if (project && countdowns.has(project)) return project;
  const pane = target?.closest('.pane');
  if (pane) {
    const active = pane.querySelector<HTMLElement>('.tabw.on .tab')?.dataset.id;
    if (active && countdowns.has(active)) return active;
    const sibling = [...countdowns.keys()].find(key => paneOf(layout(ui.view),key)?.id === pane.getAttribute('data-pane'));
    return sibling ??
      (countdowns.has(ui.view) ? ui.view : undefined);
  }
  // A native project menu or an unmounted row × can return focus to the window instead of a tab.
  if (target === document.body || target?.closest('.bar')) {
    if (countdowns.get(ui.view)?.request.kind === 'close-workspace') return ui.view;
    if (isScratchWorkspace(ui.view)) {
      const sid = scratchWorkspaceId();
      if (countdowns.get(sid)?.request.kind === 'close-workspace') return sid;
    }
    const closing = [...countdowns].find(([, c]) => c.request.kind === 'close-workspace');
    if (closing) return closing[0];
  }
  return undefined;
}
