// “The workspace”. One agent can ask several questions in a single terminal.
// A terminal contributes one prompt mark until its last open question is answered.
import { connectionTarget, openQuestions, records } from './page.ts';

export function waitingTerminals(target = connectionTarget()) {
  const prompts = new Map<string, ReturnType<typeof openQuestions>[number]>();
  const slice = records.forTarget(target);
  for (const q of openQuestions(target)) {
    const terminal = slice.sessions.get(q.session_id ?? '')?.terminal_id;
    if (terminal && slice.terminals.get(terminal)?.state === 'running' && !prompts.has(terminal)) prompts.set(terminal, q);
  }
  return prompts;
}
