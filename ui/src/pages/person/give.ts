import type { SessionPick } from '../../workspace/session-choice.ts';
// Giving any selected tile, piece, sketch or note to an open session, a resumed creator session, a new session, or the clipboard.
// Supported agents in 4.0: Claude Code, Antigravity (agy), Codex, OpenCode and Pi.
import type { AgentHealth, PageMaker, Session, Terminal, Thought } from '../../../../core/proto/protocol.ts';
import type { GiveSession } from '../../kit/rows.tsx';

export const SUPPORTED_AGENTS = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'agy', name: 'Antigravity' },
  { id: 'codex', name: 'Codex' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'pi', name: 'Pi' },
] as const;

export type SupportedAgentId = (typeof SUPPORTED_AGENTS)[number]['id'];

const AGENT_MAP = new Map<string, string>(SUPPORTED_AGENTS.map((a) => [a.id, a.name]));

export function isSupportedAgent(id: string): id is SupportedAgentId {
  return AGENT_MAP.has(id);
}

export function supportedAgentName(id: string): string {
  return AGENT_MAP.get(id.trim().toLowerCase()) ?? id;
}

export type SendableThing = { maker?: PageMaker | null } | null | undefined;

/** Read the maker recorded on whatever board thing is being sent (a page, a piece's page, or a note). */
export function makerOf(thing: SendableThing): PageMaker | undefined {
  return thing?.maker ?? undefined;
}

export type GiveSessionSource = Pick<
  Session,
  'id' | 'project_id' | 'agent' | 'terminal_id' | 'state' | 'name' | 'thought_id'
> & { resume?: string | null };

export type GiveAgentCapabilities = Pick<AgentHealth, 'resume'> & Partial<Pick<AgentHealth, 'installed' | 'supported'>>;

export interface CreatorContext {
  /** The board thing being sent (page, piece's page, or note); its maker is read through `makerOf`. */
  thing?: SendableThing;
  /** Detected agent capabilities on this machine (`records.agents`), checked for `.resume`. */
  agents?: ReadonlyMap<string, GiveAgentCapabilities>;
}

const STATE_ORDER: Record<string, number> = { idle: 0, working: 1, starting: 2 };

function firstLine(text: string | undefined): string | undefined {
  const line = text?.trim().split(/\r?\n/, 1)[0]?.trim();
  return line || undefined;
}

function sessionWorks(
  s: Pick<Session, 'name' | 'thought_id'>,
  by: string,
  thoughts?: ReadonlyMap<string, Pick<Thought, 'text'>>,
): string | undefined {
  const rawWorks = s.name?.trim() || firstLine(s.thought_id ? thoughts?.get(s.thought_id)?.text : undefined);
  return rawWorks && rawWorks !== by ? rawWorks : undefined;
}

function canResumeAgent(health: GiveAgentCapabilities | undefined): boolean {
  return Boolean(health?.resume) && health?.installed !== false && health?.supported !== false;
}

/** Build the project's GiveSession rows from core records: the thing's creator session first when live or resumable,
 *  followed by the remaining open supported sessions. */
export function toGiveSessions(
  projectId: string,
  sessions: Iterable<GiveSessionSource>,
  terminals: ReadonlyMap<string, Pick<Terminal, 'state'>>,
  thoughts?: ReadonlyMap<string, Pick<Thought, 'text'>>,
  stopping?: ReadonlySet<string>,
  creator?: CreatorContext,
): GiveSession[] {
  const creatorId = makerOf(creator?.thing)?.session?.trim() || undefined;
  let creatorRow: GiveSession | undefined;
  const live: { sort: number; id: string; row: GiveSession }[] = [];
  for (const s of sessions) {
    if (s.project_id !== projectId) continue;
    const agent = s.agent.trim().toLowerCase();
    if (!isSupportedAgent(agent)) continue;
    const by = supportedAgentName(agent);
    const isCreator = creatorId !== undefined && s.id === creatorId;
    const isLive =
      s.state !== 'ended' &&
      Boolean(s.terminal_id) &&
      !stopping?.has(s.terminal_id!) &&
      terminals.get(s.terminal_id!)?.state === 'running';
    if (isLive) {
      const works = sessionWorks(s, by, thoughts);
      const row: GiveSession = isCreator
        ? { id: s.id, maker: agent, by, works, state: s.state, creator: true }
        : { id: s.id, maker: agent, by, works, state: s.state };
      if (isCreator) {
        creatorRow = row;
      } else {
        live.push({ sort: STATE_ORDER[s.state] ?? 3, id: s.id, row });
      }
      continue;
    }
    if (isCreator && s.state === 'ended' && Boolean(s.resume?.trim()) && canResumeAgent(creator?.agents?.get(agent))) {
      creatorRow = {
        id: s.id,
        maker: agent,
        by,
        works: sessionWorks(s, by, thoughts),
        state: 'Resumes',
        creator: true,
        resumes: true,
      };
    }
  }
  live.sort((a, b) => a.sort - b.sort || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0));
  const rows = live.map((x) => x.row);
  return creatorRow ? [creatorRow, ...rows] : rows;
}

/** Collapse newlines and control characters so pasted text can never accidentally submit a prompt. */
export function sanitizePaste(text: string): string {
  return text.replace(/[\r\n]+/g, ' ').replace(/\s+/gu, ' ').replace(/\p{Cc}/gu, '').trim();
}

/** Format the page/piece address and optional person's sentence for submission to a session's prompt. */
export function formatGiveText(name: string, sentence = ''): string {
  const cleanName = sanitizePaste(name);
  const cleanSentence = sanitizePaste(sentence);
  return cleanSentence ? `${cleanName}: ${cleanSentence}` : cleanName;
}

/** Copy exactly the line the session would receive. */
export const formatCopyPrompt = formatGiveText;

/** Format the short prompt asking a local session to review an ended sandbox via `align52 sandbox diff <name>`. */
export function formatSandboxReviewPrompt(sandboxName: string, projectName: string, question = ''): string {
  const cleanName = sanitizePaste(sandboxName);
  const cleanProject = sanitizePaste(projectName);
  const cleanQuestion = sanitizePaste(question);
  const head = `Review ${cleanName} in ${cleanProject}.`;
  const read = `Read the changes with \`align52 sandbox diff ${cleanName}\`.`;
  return cleanQuestion ? `${head} ${cleanQuestion} ${read}` : `${head} ${read}`;
}

export interface SessionPromptBridge {
  /** Paste `text` into the live terminal prompt of `sessionId` and press Enter. */
  pasteIntoSession(sessionId: string, text: string): Promise<'pasted' | 'queued'>;
  /** Resume an ended session in `projectId` carrying `text`. */
  resumeSession(projectId: string, sessionId: string, text: string): Promise<'pasted' | 'queued'>;
  /** Start a new session for `agent` in `projectId` and paste `text` once the session reaches its first prompt. */
  startSessionWithPaste(projectId: string, agent: SupportedAgentId, text: string, pick?: SessionPick): Promise<'pasted' | 'queued'>;
  /** Copy plain text to the system clipboard (host.clipboard or navigator.clipboard). */
  writeClipboard(text: string): Promise<void>;
}

export async function copyPageName(bridge: Pick<SessionPromptBridge, 'writeClipboard'>, name: string): Promise<string> {
  const clean = sanitizePaste(name);
  await bridge.writeClipboard(clean);
  return clean;
}

export async function copyPagePrompt(
  bridge: Pick<SessionPromptBridge, 'writeClipboard'>,
  name: string,
  sentence = '',
  format: (name: string, sentence?: string) => string = formatCopyPrompt,
): Promise<string> {
  const prompt = format(name, sentence);
  await bridge.writeClipboard(prompt);
  return prompt;
}

export async function giveToSession(
  bridge: Pick<SessionPromptBridge, 'pasteIntoSession'>,
  sessionId: string,
  name: string,
  sentence = '',
  format: (name: string, sentence?: string) => string = formatGiveText,
): Promise<{ text: string; status: 'pasted' | 'queued' }> {
  const text = format(name, sentence);
  const status = await bridge.pasteIntoSession(sessionId, text);
  return { text, status };
}

export async function giveToResumedSession(
  bridge: Pick<SessionPromptBridge, 'resumeSession'>,
  projectId: string,
  sessionId: string,
  name: string,
  sentence = '',
  format: (name: string, sentence?: string) => string = formatGiveText,
): Promise<{ text: string; status: 'pasted' | 'queued' }> {
  const text = format(name, sentence);
  const status = await bridge.resumeSession(projectId, sessionId, text);
  return { text, status };
}

export async function giveToNewSession(
  bridge: Pick<SessionPromptBridge, 'startSessionWithPaste'>,
  projectId: string,
  agent: SupportedAgentId,
  name: string,
  sentence = '',
  pick?: SessionPick,
  format: (name: string, sentence?: string) => string = formatGiveText,
): Promise<{ text: string; status: 'pasted' | 'queued' }> {
  const text = format(name, sentence);
  const status = await bridge.startSessionWithPaste(projectId, agent, text, pick);
  return { text, status };
}

export interface GiveDestination {
  value: string;
  label: string;
  maker: string;
  group: string;
  state: string;
  action: string;
  creator?: boolean;
  resumes?: boolean;
  send: (name: string, sentence?: string, pick?: SessionPick) => Promise<{ text: string; status: 'pasted' | 'queued' }>;
}

/** Build the ordered destinations for Send to agent: the creator session first when eligible, then the remaining
 *  live sessions sorted by agent and name, then New session entries per runnable agent. */
export function giveDestinations(
  project: string,
  sessions: readonly GiveSession[],
  agents: readonly SupportedAgentId[],
  bridge: Pick<SessionPromptBridge, 'pasteIntoSession' | 'resumeSession' | 'startSessionWithPaste'>,
  format: (name: string, sentence?: string) => string = formatGiveText,
): GiveDestination[] {
  const ordered = [...sessions].sort(
    (a, b) =>
      Number(Boolean(b.creator)) - Number(Boolean(a.creator)) ||
      a.by.localeCompare(b.by) ||
      (a.works ?? a.by).localeCompare(b.works ?? b.by) ||
      a.id.localeCompare(b.id),
  );
  return [
    ...ordered.map((s): GiveDestination => ({
      value: s.id,
      label: s.works ?? s.by,
      maker: s.maker,
      group: s.by,
      state: s.state,
      action: s.resumes ? `Resume ${s.by} and send` : `Send to ${s.by}`,
      ...(s.creator ? { creator: true } : {}),
      ...(s.resumes ? { resumes: true } : {}),
      send: (name, sentence = '') =>
        s.resumes
          ? giveToResumedSession(bridge, project, s.id, name, sentence, format)
          : giveToSession(bridge, s.id, name, sentence, format),
    })),
    ...SUPPORTED_AGENTS
      .filter((a) => agents.includes(a.id))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((a): GiveDestination => ({
        value: 'new:' + a.id,
        label: a.name,
        maker: a.id,
        group: 'New session',
        state: 'New session',
        action: `Start ${a.name} and send`,
        send: (name, sentence = '', pick) => giveToNewSession(bridge, project, a.id, name, sentence, pick, format),
      })),
  ];
}

/** Pick the active destination: the person's choice, else the creator session, else the first idle session, else the first option. */
export function defaultGiveDestination(
  options: readonly GiveDestination[],
  choice = '',
): GiveDestination | undefined {
  return (
    options.find((o) => o.value === choice) ??
    options.find((o) => o.creator) ??
    options.find((o) => o.state === 'idle') ??
    options[0]
  );
}
