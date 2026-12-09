// A question under its terminal: stated once and in full, its
// answers as key caps on 1 to 9, a reply in the person's own words on T. One only its terminal can answer offers the
// way there instead. The keys act only while the question's own element has the keyboard, never the terminal's.
import { useState } from 'preact/hooks';
import type { AnswerQuestion, Question } from '../../core/proto/protocol.ts';
import { agentName, records } from './page.ts';
import { call, fail, focus, pref } from './page.ts';
import { control, mine, talk } from './speech/record.ts';
import { Answer, I, Key, Level } from './ui.tsx';

type Response = AnswerQuestion extends infer A ? (A extends { id: string } ? Omit<A, 'id'> : never) : never;

export const reply = (q: Question, r: Response) => call('question.answer', { id: q.id, ...r } as AnswerQuestion).catch(fail);

/** The answers a question offers, by their keys. */
export function answers(q: Question): string[] {
  if (q.reply_via === 'terminal') return [];
  return q.kind === 'choice' ? q.choices : q.kind === 'confirm' ? ['Yes', 'No'] : [];
}
const choose = (q: Question, k: number) =>
  q.kind === 'confirm' ? reply(q, { kind: k === 0 ? 'affirm' : 'deny' }) : reply(q, { kind: 'choice', choice: k });

export function keys(q: Question, e: KeyboardEvent, terminal?: () => void): boolean {
  const target = e.target as HTMLElement;
  if (target.matches('input, textarea') || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return false;
  const k = e.key.toLowerCase(), all = answers(q), n = Number(k);
  if (k === 'arrowdown' || k === 'arrowup') {
    const rows = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('.qa > .ans')];
    const at = rows.indexOf(document.activeElement as HTMLElement), to = k === 'arrowdown' ? (at < 0 ? 0 : at + 1) : at - 1;
    if (to < 0 || to >= rows.length) return false;
    rows[to]!.focus({ focusVisible: true });
  } else if (q.reply_via === 'terminal') {
    if (k !== 'enter' || !terminal || target.closest('button')) return false;
    terminal();
  } else if (k.length === 1 && n >= 1 && n <= Math.min(9, all.length)) void choose(q, n - 1);
  else if (q.kind === 'confirm' && (k === 'y' || k === 'n')) void choose(q, k === 'y' ? 0 : 1);
  else if (k === 't') focus((e.currentTarget as HTMLElement).querySelector<HTMLElement>('.reply input'));
  else return false;
  e.preventDefault();
  e.stopPropagation();
  return true;
}

/** The answers and the reply field. */
function Answers({ q, terminal, who }: { q: Question; terminal?: () => void; who?: string }) {
  const agent = who ?? agentName(records.sessions.get(q.session_id ?? '')?.agent ?? records.thoughts.get(q.thought_id ?? '')?.agent);
  if (q.reply_via === 'terminal')
    return (
      <div class="qa">
        {terminal && <Answer k="↩" label={`Answer in ${agent}’s terminal`} primary onClick={terminal} />}
        {!terminal && <span class="q-detail">Type the answer in {agent}’s terminal.</span>}
      </div>
    );
  // Speech into the reply: its words arrive in the field, and nothing is sent before Return.
  const d = talk.field?.closest<HTMLElement>('[data-question]')?.dataset.question === q.id ? mine() : undefined;
  const hears = d?.phase === 'recording' || d?.phase === 'transcribing';
  const field = (e: Event) => (e.currentTarget as HTMLElement).closest('.reply')!.querySelector('input');
  return (
    <div class="qa">
      {answers(q).map((label, i) => (i < 9 ? <Answer k={String(i + 1)} title={label} label={label} onClick={() => void choose(q, i)} /> : null))}
      <label class="reply" data-hears={hears || undefined}>
        {d?.phase === 'recording' ? <Level size={14} l={d.level / 100} /> : <Key k="T" cap />}
        <input aria-label="Reply" placeholder={d?.phase === 'recording' ? 'Listening' : hears ? 'Transcribing…' : q.kind === 'text' ? 'Your answer' : 'Reply'} autocomplete="off" spellcheck={false}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.isComposing) {
              const text = e.currentTarget.value.trim();
              if (text) void reply(q, { kind: 'text', text });
              e.preventDefault();
            } else if (e.key === 'Escape' && !e.currentTarget.closest('[role=dialog]')) {
              e.preventDefault();
              e.stopPropagation();
              focus(e.currentTarget.closest<HTMLElement>('[data-question]'));
            }
          }} />
        <button type="button" class="mic" data-off={!pref('speech_by') || undefined} aria-label="Talk" title="Hold to record, or click to start and stop recording"
          onPointerDown={(e) => control.down(e, field(e))} onClick={(e) => control.key(e, field(e))}>
          <I n="mic" />
        </button>
      </label>
    </div>
  );
}

export function Ask({ q, terminal, who }: { q: Question; terminal?: () => void; who?: string }) {
  const [expanded, expand] = useState(false);
  return (
    <div class="ask-pane" data-question={q.id} data-keys tabIndex={-1} onKeyDown={(e) => keys(q, e, terminal)}>
      <p class="qp"><button type="button" class="question-toggle" title={q.prompt} aria-expanded={expanded} onClick={()=>expand(!expanded)}><span>{q.prompt}</span></button></p>
      {q.detail && <p class="q-detail">{q.detail}</p>}
      <Answers q={q} terminal={terminal} who={who} />
    </div>
  );
}
