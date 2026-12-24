import type { SessionPick } from '../../workspace/session-choice.ts';
// Device writes and prompt delivery use the workspace's existing connection and terminal engines.
import type { Session, Terminal, Thought } from '../../../../core/proto/protocol.ts';
import { envStore } from '../../workspace/environments.ts';
import { sandboxStore } from '../../workspace/sandbox.ts';
import { targetOf, LOCAL_TARGET, recordKey, uuid7 } from '../../client.ts';
import { isSupportedAgent, sanitizePaste, supportedAgentName, toGiveSessions, type SendableThing, type SessionPromptBridge, type SupportedAgentId } from './give.ts';
import type { PagesCaller } from './store.ts';

export function createWorkspacePagesCaller(): PagesCaller {
  return {
    upload: async args => (await import('../../page.ts')).call('pages.upload', args),
    edit: async args => (await import('../../page.ts')).call('pages.edit', args),
  };
}

type Destination = { session: string } | { resume: string } | { agent: SupportedAgentId; pick?: SessionPick };
type GiveRequest = { project: string; to: Destination; text: string };
type Target = { project: string; text: string } & ({ session: string } | { launch: string; agent: SupportedAgentId });
type SessionRow = Pick<Session, 'id' | 'project_id' | 'terminal_id' | 'state' | 'agent' | 'resume'>;
type Snapshot = {
  sessions: ReadonlyMap<string, SessionRow>;
  thoughts: ReadonlyMap<string, Pick<Thought, 'session_id' | 'phase'>>;
  terminals: ReadonlyMap<string, Pick<Terminal, 'state'>>;
};

/** A launch is identified by its capture receipt even when two identical agents start together. */
export function promptTarget(target: Target, records: Snapshot): SessionRow | undefined {
  const launch = 'launch' in target ? records.thoughts.get(target.launch) : undefined;
  if (launch?.phase === 'failed') throw Error('The new session could not start.');
  const id = 'session' in target ? target.session : launch?.session_id;
  const session = id ? records.sessions.get(id) : undefined;
  if (!session && 'launch' in target) return;
  if (!session || session.project_id !== target.project || session.state === 'ended' ||
    !isSupportedAgent(session.agent) || ('agent' in target && session.agent !== target.agent)) {
    throw Error('That session is no longer available.');
  }
  if (!session.terminal_id) return;
  const terminal = records.terminals.get(session.terminal_id);
  if (!terminal) return;
  if (terminal.state !== 'running') throw Error('The session’s terminal has closed.');
  return session;
}

const pending = new Set<Target>();
const prefix = 'align52.personGive.';
type Model = typeof import('../../workspace/model.ts');

/** The terminal a request goes to, when it names a session that has one. */
function terminalOf(model: Model, request: GiveRequest) {
  if (!('session' in request.to)) return undefined;
  const [target, sid] = request.to.session.split('\0');
  if (sid && envStore.isSandboxTarget(target)) {
    return model.records.forTarget(target).sessions.get(sid)?.terminal_id ?? undefined;
  }
  return model.records.sessions.get(request.to.session)?.terminal_id ?? undefined;
}
/** Whether the window that shows the request's terminal, or the project's main window for a new session, is another. */
function elsewhere(model: Model, request: GiveRequest) {
  return model.shownElsewhere(request.project, terminalOf(model, request));
}

// Mirror the one-use window request used by new-session.tsx. Only a random key crosses the host focus route.
async function handoff(model: Model, request: GiveRequest) {
  const id = uuid7(), key = prefix + id, at = 'person-give:' + id;
  localStorage.setItem(key, JSON.stringify(request));
  try {
    await model.sendTo(request.project, terminalOf(model, request), at);
  } catch (error) {
    localStorage.removeItem(key);
    throw error;
  }
}

/** Mount on the workspace arrive(at) route, after the window's initial snapshot. */
export async function receivePersonGive(id: string) {
  if (!/^[\da-f-]{36}$/i.test(id)) throw Error('Unknown session request.');
  const { takeWindowRequest } = await import('../../page.ts');
  const request = await takeWindowRequest<GiveRequest>(prefix + id);
  await deliverRequest(request);
}

/** Run after workspace redraws, including model.attach completion, even when the board is no longer mounted. */
export async function flushPendingGives() {
  await drain();
}

async function drain(direct?: Target) {
  if (!pending.size) return;
  const model = await import('../../workspace/model.ts');
  const { engines } = await import('../../workspace/terminal.ts');
  for (const target of pending) {
    if (envStore.isTargetOffline(targetOf(model.records.projects.get(target.project)))) continue;
    try {
      if (!model.records.projects.get(target.project)?.open) throw Error('The project has closed.');
      const session = promptTarget(target, model.records);
      if (!session?.terminal_id) continue;
      const terminal = session.terminal_id;
      const failure = model.ui.openErrors.get(terminal) || model.ui.full.get(terminal);
      if (failure || model.ui.stopping.has(terminal)) throw Error(failure || 'The session is stopping.');
      const engine = engines.get(terminal);
      if (!engine?.attached) {
        // attach() deduplicates in-flight attachments and redraws when the stream opens or fails.
        void model.attach(terminal);
        continue;
      }
      if (!pending.delete(target)) continue;
      model.focusSession(session.id);
      await model.call('pages.give', {
        project_id: target.project, session_id: session.id, text: target.text,
        bracketed: engine.term.modes.bracketedPasteMode,
      });
      model.focusTerminal(terminal);
    } catch (error) {
      pending.delete(target);
      model.fail(error);
      if (target === direct) throw error;
    }
  }
}

async function deliverRequest(request: GiveRequest): Promise<'queued' | 'pasted'> {
  const model = await import('../../workspace/model.ts');
  const { project, to } = request;
  if (!model.records.projects.get(project)?.open) throw Error('The project has closed.');
  if (elsewhere(model, request)) {
    await handoff(model, request);
    return 'queued';
  }
  const text = sanitizePaste(request.text);
  let target: Target;
  if ('session' in to) {
    const [sbTarget, sbSessionId] = to.session.split('\0');
    if (sbTarget && sbSessionId && envStore.isSandboxTarget(sbTarget)) {
      const { pageClient, pageLive } = await import('../../workspace/target-pages.ts');
      const { engines } = await import('../../workspace/terminal.ts');
      const conn = pageClient(sbTarget);
      if (!conn || !pageLive(sbTarget)) throw Error('The sandbox is no longer connected.');
      const slice = model.records.forTarget(sbTarget);
      const session = slice.sessions.get(sbSessionId);
      const terminal = session?.terminal_id ? slice.terminals.get(session.terminal_id) : undefined;
      if (!session || session.state === 'ended' || !isSupportedAgent(session.agent) || !session.terminal_id || terminal?.state !== 'running') {
        throw Error('That session is no longer available.');
      }
      model.openSandboxSession(project, sbTarget, session.terminal_id);
      const engine = engines.get(session.terminal_id);
      await conn.call('pages.give', {
        project_id: session.project_id,
        session_id: session.id,
        text,
        bracketed: Boolean(engine?.term.modes.bracketedPasteMode),
      });
      model.focusTerminal(session.terminal_id);
      return 'pasted';
    }
    target = { project, session: to.session, text };
    promptTarget(target, model.records);
    model.focusSession(to.session);
  } else if ('resume' in to) {
    const session = model.records.sessions.get(to.resume);
    const agent = session?.agent.trim().toLowerCase();
    const health = agent ? model.records.agents.get(agent) : undefined;
    if (!session || session.project_id !== project || session.state !== 'ended' || !session.resume?.trim() ||
      !agent || !isSupportedAgent(agent) || !health?.resume || !model.runs(health)) {
      throw Error('That session can no longer be resumed.');
    }
    const launch = uuid7();
    model.show(project);
    const cancel = model.awaitAgentTab(launch, project);
    try {
      await model.call('thought.capture', { id: launch, project_id: project, session_id: to.resume, source: 'typed', text, strokes: [] });
    } catch (error) {
      cancel();
      throw error;
    }
    return 'queued';
  } else {
    if (!isSupportedAgent(to.agent) || !model.runs(model.records.agents.get(to.agent))) {
      throw Error('This agent is unavailable in this project.');
    }
    const launch = uuid7();
    model.show(project);
    const cancel = model.awaitAgentTab(launch, project);
    try {
      // The same empty capture as the workspace's managed New session. Never put the draft into a task.
      await model.call('thought.capture', { id: launch, project_id: project, ...to.pick, agent: to.agent, source: 'typed', text: '', strokes: [] });
    } catch (error) {
      cancel();
      throw error;
    }
    target = { project, launch, agent: to.agent, text };
  }
  pending.add(target);
  await drain(target);
  return pending.has(target) ? 'queued' : 'pasted';
}

export function createWorkspacePromptBridge(project: string): SessionPromptBridge {
  return {
    pasteIntoSession: (session, text) => deliverRequest({ project, to: { session }, text }),
    resumeSession: (projectId, session, text) => deliverRequest({ project: projectId, to: { resume: session }, text }),
    startSessionWithPaste: (projectId, agent, text, pick) => deliverRequest({ project: projectId, to: { agent, pick }, text }),
    async writeClipboard(text) {
      await (await import('../../page.ts')).call('host.clipboard', { text });
    },
  };
}

export async function readWorkspaceSessions(project: string, thing?: SendableThing) {
  const { records, ui } = await import('../../workspace/model.ts');
  const { pageLive } = await import('../../workspace/target-pages.ts');
  const local = toGiveSessions(project, records.sessions.values(), records.terminals, records.thoughts, ui.stopping, {
    thing,
    agents: records.agents,
  });
  if (targetOf(records.projects.get(project)) !== LOCAL_TARGET) return local;
  const sandboxIds = new Set<string>();
  for (const sb of sandboxStore.forProject(project)) if (sb.state === 'running') sandboxIds.add(sb.id);
  for (const env of envStore.environments) if (env.sandbox && env.sandbox_project_id === project) sandboxIds.add(env.id);
  const sandboxRows: ReturnType<typeof toGiveSessions> = [];
  for (const sbId of sandboxIds) {
    if (!pageLive(sbId)) continue;
    const slice = records.forTarget(sbId);
    const sb = sandboxStore.byId(sbId);
    for (const s of slice.sessions.values()) {
      const agent = s.agent.trim().toLowerCase();
      if (!isSupportedAgent(agent) || s.state === 'ended' || !s.terminal_id || ui.stopping.has(s.terminal_id)) continue;
      if (slice.terminals.get(s.terminal_id)?.state !== 'running') continue;
      const by = supportedAgentName(agent);
      const thought = s.thought_id ? slice.thoughts.get(s.thought_id) : undefined;
      const firstLine = thought?.text.trim().split(/\r?\n/, 1)[0]?.trim();
      const rawWorks = s.name?.trim() || firstLine || sb?.title?.trim();
      const works = rawWorks && rawWorks !== by ? rawWorks : undefined;
      sandboxRows.push({
        id: recordKey(sbId, s.id),
        maker: agent,
        by,
        works,
        state: 'Sandbox',
      });
    }
  }
  return [...local, ...sandboxRows];
}
