import { connectionTarget } from '../page.ts';
import { Key as ActionKey } from '../kit/key.tsx';
import { RowSurface } from '../kit/rows.tsx';
import { dragWords } from './board-drag.ts';
import { Failed } from '../signs/index.tsx';
// A session's details, to read: what it is at a glance (its agent and state, the folder or the copy it runs in, with
// what became of the copy's changes), what can be done with it, and its history, newest turn first. A turn is the
// thought that began it, in the person's words, with the brief if one was written and how it came by its place; then,
// in their order, what was asked and how that was answered, and what came back. All of it is from records the page
// holds; turns that left the live set are read from the core's history (past.ts), as many pages as it takes to find them.
import type { Question, Session, Thought, TurnResult } from '../../../core/proto/protocol.ts';
import { useEffect, useRef } from 'preact/hooks';
import { pending, Status, Told } from '../changes.tsx';
import { plain as unmarked } from './markdown.ts';
import { Glyph, I, Mark, madeAt, plural, when } from '../ui.tsx';
import { plain, shownPath } from '../system.ts';
import { briefOf } from '../way.ts';
import { type TargetId } from '../client.ts';
import { terminalTabId } from './environments-live.ts';
import { pageLive } from './target-pages.ts';
import { groupOf } from './project-members.ts';
import { type Cue, agentName, closeTerminal, cue, dismiss, focusSession, label, offersResume, open, projectOf, records, resumeSession, rowAction, sandboxProjectId, sessionOf, thoughtOf, ui, why } from './model.ts';
import { envStore } from './environments.ts';
import { older, past } from './past.ts';
import { type Act, Frame } from './sheets.tsx';

/** How a question ended, in words. */
function answered(q: Question): string {
  if (q.state === 'open') return 'Waiting in its terminal';
  if (q.state === 'answered') return 'Answered in its terminal';
  return 'Withdrawn before it was answered';
}

/** One turn: the thought, then what was asked and what came back, in their order. One set of columns for every line:
 *  the time, the mark, the words. */
function Turn({ t, s, questions, results }: { t: Thought; s: Session; questions: Question[]; results: TurnResult[] }) {
  const brief=briefOf(t);
  const events = [...questions.map((q) => ({ at: madeAt(q.id), q })), ...results.map((r) => ({ at: madeAt(r.id), r }))].sort((a, b) => a.at - b.at);
  const runs = s.thought_id === t.id && t.status === 'working';
  return (
    <RowSurface as="section" class="tn" data-thought={t.id}>
      <time title={new Date(t.created).toLocaleString()}>{when(t.created)}</time>{t.source === 'voice' ? <I n="mic" /> : <span />}
      <p class="tn-t">{t.text}</p>
      {brief && <p class="way-b"><span>Brief{t.route?.title && <b>{t.route.title}</b>}</span>{brief}</p>}
      {events.map((e) => 'q' in e ? (
        <>
          <time>{when(e.at)}</time><Mark s={e.q.state === 'open' ? 'asks' : 'ended'} label="" />
          <p class="tn-q">{e.q.prompt}</p>
          <p class="way-w">{e.q.answered && <span>Answered {when(e.q.answered)}</span>}{answered(e.q)}</p>
        </>
      ) : (
        <>
          <time>{when(e.at)}</time><Mark s={e.r.kind === 'failure' ? 'failed' : 'ready'} label="" />
          {e.r.kind === 'failure' ? <Failed class="tn-r" hasMark>{why(t)}{e.r.summary && `. ${unmarked(e.r.summary)}`}</Failed> : <p class="tn-r" draggable onDragStart={event => dragWords(event, e.r.summary, s.agent)}>{unmarked(e.r.summary)}</p>}
        </>
      ))}
      {runs && <><time /><Mark s="working" label="" /><p class="tn-r">{s.activity.at(-1) ?? 'Working'}</p></>}
      {!runs && t.status === 'failed' && !results.some((r) => r.kind === 'failure') && <><time>{when(t.updated)}</time><Mark s="failed" label="" /><Failed class="tn-r" hasMark>{why(t)}</Failed></>}
    </RowSurface>
  );
}

export function SessionSheet({ id, target = connectionTarget() }: { id: string; target?: TargetId }) {
  const slice = records.forTarget(target);
  const s = slice.sessions.get(id);
  const seen = new Set<string>();
  const isLocalSlice = target === connectionTarget();
  const sessionThoughts = [...slice.thoughts.values(), ...(isLocalSlice ? past.thoughts : [])]
    .filter((t) => t.session_id === id && !seen.has(t.id) && (seen.add(t.id), true)).sort((a, b) => b.created - a.created);
  const turns = sessionThoughts.filter((t) => t.text.trim() || t.strokes.length);
  // Turns the page does not hold are further back in the core's history: read on until they are found or it ends.
  const pages = useRef(0);
  const missing = isLocalSlice && !!s && turns.length < s.turn && past.more;
  useEffect(() => {
    if (missing && !past.loading && !past.error && pages.current < 12) (pages.current++, void older());
  });
  if (!s) return <Frame title="This session is gone" acts={[{ k: 'esc', label: 'Close', do: dismiss }]} />;
  const term = s.terminal_id ?? '';
  const terminalRow = term ? slice.terminals.get(term) : undefined;
  const tab = terminalTabId(target, term);
  const linked = groupOf({target, project_id: s.project_id, checkout: ''});
  const hasTerm = !!terminalRow && pageLive(target);
  const live = hasTerm && terminalRow.state === 'running' && !ui.stopping.has(tab);
  const act = (action: 'open' | 'stop') => {
    dismiss();
    if (linked) return rowAction(target, s.project_id, term, action);
    if (action === 'open') return void focusSession(tab);
    return closeTerminal(projectOf(tab), tab, 'stop');
  };
  const resumable = isLocalSlice && offersResume(s, target);
  const c: Cue = s.state === 'ended' && (!hasTerm || live)
    ? { s: 'ended', words: s.lost ? 'Not running' : s.exit === null ? 'Stopped' : s.exit === 0 ? 'Exited' : `Exited (${s.exit})` }
    : cue(term, target);
  const isSandbox = envStore.isSandboxTarget(target);
  const realProjectId = isSandbox ? sandboxProjectId(target) : undefined;
  const project = realProjectId ? records.projects.get(realProjectId) : slice.projects.get(s.project_id);
  const home = (path: string) => shownPath(path);
  // The copy it works in is its thoughts': the newest that has one says what became of the changes.
  const copy = sessionThoughts.find((t) => t.workdir), w = copy?.workdir;
  const place = project?.name ?? 'the project folder';
  const folder = isSandbox ? `Sandbox of ${place}` : w ? `A copy of ${place}` : place;
  const branch = isSandbox ? home(project?.folder || '') : w ? `${w.branch}${w.destination ? ` → ${w.destination}` : ''}` : home(s.cwd || project?.folder || '');
  const changes = isLocalSlice ? sessionThoughts.find((t) => pending(t)) : undefined;
  const all = (t: Thought) => [...slice.questions.values(), ...(isLocalSlice ? past.questions.values() : [])].filter((q, i, a) => q.thought_id === t.id && a.findIndex((x) => x.id === q.id) === i);
  const acts: Act[] = [
    ...(resumable
      ? [{ k: '↩', label: 'Resume session', kind: 'primary' as const, do: () => (dismiss(), void resumeSession(id)) }]
      : hasTerm
        ? [{ k: '↩', label: 'Open terminal', kind: 'primary' as const, do: () => act('open') }]
        : []),
    ...(changes ? [{ k: 'R', label: 'Review changes', do: () => open({ kind: 'review', thought: changes.id }) }] : []),
    ...(live && s.state !== 'ended' ? [{ k: '⌘⌫', label: 'Stop session', kind: 'danger' as const, do: () => act('stop') }] : []),
  ];
  const heading = hasTerm && sessionOf(term, target)?.id === s.id
    ? label(term, target)
    : s.name || thoughtOf(s, target)?.text.trim().split('\n', 1)[0] || agentName(s.agent, target);
  return (
    <Frame size="md" title={heading} acts={acts}>
      <div class="sx">
        <div class="list">
        <RowSurface class="line">
          <Glyph agent={s.agent} />
          <span class="t">{agentName(s.agent, target)}</span>
          <span class="x"><span class="sx-s" title={c.words}><Mark s={c.s} label="" />{c.words}</span>{c.activity && c.s === 'working' && <span class="sx-m">{c.activity}</span>}</span>
          <span class="x sx-turns">{plural(s.turn, 'turn', 'turns')}</span>
        </RowSurface>
        {s.model && (
          <RowSurface class="line">
            <Glyph agent="own" size={16} tone="quiet" />
            <span class="t">Model</span>
            <span class="x" title={s.model}>{s.model}</span>
          </RowSurface>
        )}
        <RowSurface class="line">
          <I n={w ? 'bg' : 'folder'} />
          <span class="t" title={folder}>{folder}</span>
          <span class="x mono" title={w ? branch + " — " + plain(w.path) : plain(s.cwd || project?.folder || '')}>{branch}</span>
          <span class="x sx-d">{copy && w && <Status t={{ ...copy, workdir: w }} />}</span>
        </RowSurface>
        </div>
        {changes && <Told t={changes} />}
        {turns.map((t) => <Turn key={t.id} t={t} s={s} questions={all(t)} results={[...slice.results.values()].filter((r) => r.thought_id === t.id)} />)}
        {missing && past.error && <Failed>{past.error} <ActionKey class="btn" onClick={() => void older()}>Read earlier turns again</ActionKey></Failed>}
        {missing && !past.error && (past.loading || pages.current < 12 ? <p class="sx-n" role="status">Reading its earlier turns…</p>
          : <ActionKey rank="quiet" type="button" class="more" onClick={() => ((pages.current = 0), void older())}>Read further back<I n="chev" /></ActionKey>)}
      </div>
    </Frame>
  );
}
