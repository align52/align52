import { Key as ActionKey } from '../kit/key.tsx';
import { LOCAL_TARGET } from '../client.ts';
import { records } from '../page.ts';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cancelEnding, countdowns, finishEnding, label, layout, projectName, ui } from './model.ts';
import { Failed } from '../signs/index.tsx';
import { paneOf, type Rect } from './layout.ts';

/** A pending close follows its pane through tab moves and splits. A project
 * or session with no visible pane has its row directly under the window bar. */
export function EndingRows({ pane, sizes }: { pane?: string; sizes?: ReadonlyMap<string,Rect> }) {
  const rows = [...countdowns].filter(([id, {request, phase}]) => {
    // Package 31 closes an idle terminal without a countdown. Its refusal still belongs here.
    const idle = request.kind === 'close-workspace' ? request.busy.every(t => t.runs.state === 'idle') : request.runs?.state === 'idle';
    if (idle && phase === 'sending') return false;
    const tree = layout(request.project);
    const place = request.kind !== 'close-workspace' && request.project === ui.view ? paneOf(tree, id)?.id : undefined;
    const visible = tree.focus && place !== tree.selected ? undefined : place;
    // “Ending running work”. When the split cannot fit both keys, its row belongs to the window.
    // Both locations read the same measured geometry, so exactly one renders each countdown.
    const fits = visible && (sizes?.get(visible)?.w ?? 0) >= 180;
    return pane === (fits ? visible : undefined);
  });
  const contents = rows.map(([id, pending]) => <EndingRow key={id} id={id} deadline={pending.deadline} />);
  if (!pane) return <div class="ending-rows window-endings">{contents}</div>;
  if (!rows.length) return null;
  return <div class="ending-rows">{contents}</div>;
}

function EndingRow({ id, deadline }: { id: string; deadline: number }) {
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
  const name = project ? projectName(request.project) : label(id);
  const verb = request.kind === 'discard' ? 'Discard' : request.kind === 'stop' ? 'Stop' : 'Close';
  const what = verb + ' ' + name;
  const details = project ? request.busy.map(t => [label(t.id), ...t.runs.what].join(' — ')).join(', ') : request.runs?.what.join(', ');
  const description = details ? what + ' — ' + details : what;
  const failed = pending.phase === 'failed', sending = pending.phase === 'sending';
  return <div class="ending-row" data-ending={id} role="group" data-description={description} aria-label={description}>
    {failed ? <Failed as="span"><span>{what} failed. {pending.reason}</span></Failed> :
      <span class="ending-what" tabIndex={0} aria-label={description}>{what}{sending ? '…' : ''}</span>}
    {pending.phase === 'countdown' && <><span class="ending-time" role="timer">in {seconds} s</span>
      {details && <span class="ending-program">{details}</span>}</>}
    {!sending && <ActionKey key="undo" type="button" class="btn" onClick={() => cancelEnding(id, true)}>{failed ? 'Dismiss' : 'Undo'}</ActionKey>}
    <ActionKey key="end" ref={endButton} type="button" class={sending ? 'btn danger is-off' : 'btn danger'} aria-disabled={sending}
      onClick={e => { e.currentTarget.focus(); if (!sending) { sentFromButton.current = true; void finishEnding(request); } }}>{verb}{failed ? ' again' : sending ? '…' : ' now'}</ActionKey>
  </div>;
}

/** The row itself, the focused sidebar target, or the focused pane owns Esc.
 * A pane can have several closing tabs. Its active tab gets first refusal. */
export function endingAt(target: Element | null) {
  const row = target?.closest<HTMLElement>('.srow');
  if (row && (row.dataset.target ?? LOCAL_TARGET) !== records.activeTarget) return undefined;
  const exact = target?.closest<HTMLElement>('[data-ending],.srow,.tab')?.dataset;
  const id = exact?.ending ?? exact?.id;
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
  // A native project menu can return focus to the window instead of a tab.
  if ((target === document.body || target?.closest('.bar')) && countdowns.get(ui.view)?.request.kind === 'close-workspace') return ui.view;
  return undefined;
}
