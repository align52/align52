// Giving any selected tile, piece, sketch or note to an open session, a new session, or the clipboard.
// Supported agents in 4.0: Claude Code, Antigravity (agy), Codex, OpenCode and Pi.
import type { Session, Terminal, Thought } from '../../../../core/proto/protocol.ts';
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

const STATE_ORDER: Record<string, number> = { idle: 0, working: 1, starting: 2 };

function firstLine(text: string | undefined): string | undefined {
  const line = text?.trim().split(/\r?\n/, 1)[0]?.trim();
  return line || undefined;
}

/** Build the project's open GiveSession rows from live core records (only supported running agents). */
export function toGiveSessions(
  projectId: string,
  sessions: Iterable<Pick<Session, 'id' | 'project_id' | 'agent' | 'terminal_id' | 'state' | 'name' | 'thought_id'>>,
  terminals: ReadonlyMap<string, Pick<Terminal, 'state'>>,
  thoughts?: ReadonlyMap<string, Pick<Thought, 'text'>>,
  stopping?: ReadonlySet<string>,
): GiveSession[] {
  const live: { sort: number; id: string; row: GiveSession }[] = [];
  for (const s of sessions) {
    if (s.project_id !== projectId || s.state === 'ended' || !s.terminal_id) continue;
    const agent = s.agent.trim().toLowerCase();
    if (!isSupportedAgent(agent)) continue;
    if (stopping?.has(s.terminal_id)) continue;
    if (terminals.get(s.terminal_id)?.state !== 'running') continue;
    const by = supportedAgentName(agent);
    const rawWorks = s.name?.trim() || firstLine(s.thought_id ? thoughts?.get(s.thought_id)?.text : undefined);
    const works = rawWorks && rawWorks !== by ? rawWorks : undefined;
    live.push({
      sort: STATE_ORDER[s.state] ?? 3,
      id: s.id,
      row: { id: s.id, maker: agent, by, works, state: s.state },
    });
  }
  live.sort((a, b) => a.sort - b.sort || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0));
  return live.map((x) => x.row);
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

export interface SessionPromptBridge {
  /** Paste `text` into the live terminal prompt of `sessionId` and press Enter. */
  pasteIntoSession(sessionId: string, text: string): Promise<'pasted' | 'queued'>;
  /** Start a new session for `agent` in `projectId` and paste `text` once the session reaches its first prompt. */
  startSessionWithPaste(projectId: string, agent: SupportedAgentId, text: string): Promise<'pasted' | 'queued'>;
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
): Promise<string> {
  const prompt = formatCopyPrompt(name, sentence);
  await bridge.writeClipboard(prompt);
  return prompt;
}

export async function giveToSession(
  bridge: Pick<SessionPromptBridge, 'pasteIntoSession'>,
  sessionId: string,
  name: string,
  sentence = '',
): Promise<{ text: string; status: 'pasted' | 'queued' }> {
  const text = formatGiveText(name, sentence);
  const status = await bridge.pasteIntoSession(sessionId, text);
  return { text, status };
}

export async function giveToNewSession(
  bridge: Pick<SessionPromptBridge, 'startSessionWithPaste'>,
  projectId: string,
  agent: SupportedAgentId,
  name: string,
  sentence = '',
): Promise<{ text: string; status: 'pasted' | 'queued' }> {
  const text = formatGiveText(name, sentence);
  const status = await bridge.startSessionWithPaste(projectId, agent, text);
  return { text, status };
}
