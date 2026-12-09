import type {
  AgentHealth,
  HostUpdate,
  Project,
  Runs,
  Session,
  Terminal,
  Thought,
  UpdateFailureOperation,
} from '../../../core/proto/protocol.ts';
import { shownPath } from '../system.ts';

/** Longest first line of release notes kept as a one-line sidebar headline (matches host/src/update.rs). */
export const MAX_HEADLINE_CHARS = 32;

const UUID7_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type FailureOperation = UpdateFailureOperation | 'restart';

export type UpdateNoticeModel =
  | { mode: 'ready'; version: string; notes: string; headline: string | null }
  | { mode: 'installing'; version: string; percent: number | null; label: string }
  | { mode: 'restart'; version: string | null; source: 'host' | 'core' }
  | {
      mode: 'failed';
      version: string;
      operation: FailureOperation;
      operationLabel: string;
      kind: string;
      why: string;
      details: string;
      running: string | null;
    };

export type RestartStop = {
  id: string;
  kind: 'shell' | 'activity' | 'agent' | 'task';
  agent: string | null;
  command: string;
  code: boolean;
  where: string;
  since: number | null;
};

export type RestartAgent = {
  id: string;
  sessionId: string;
  agent: string;
  name: string;
  where: string;
  state: Session['state'];
};

export type RestartShell = {
  id: string;
  name: string;
  folder: string;
  rawFolder: string;
};

export type RestartPlan = {
  stopping: RestartStop[];
  resuming: RestartAgent[];
  shells: RestartShell[];
};

type TerminalLike = Pick<Terminal, 'id' | 'project_id' | 'kind' | 'title' | 'cwd' | 'state' | 'agent'>;
type SessionLike = Pick<Session, 'id' | 'terminal_id' | 'agent' | 'state' | 'resume' | 'name' | 'thought_id' | 'activity'>;

/** First non-empty line of the release notes when it is short enough to stand on one sidebar line. */
export function headlineFromNotes(notes: string, version: string): string | null {
  const first = notes
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!first) return null;
  const cleaned = first.replace(/^#+\s*/, '');
  if (!cleaned || cleaned.startsWith('- ') || cleaned.startsWith('* ')) return null;
  if (cleaned.replace(/^v/, '') === version) return null;
  if ([...cleaned].length > MAX_HEADLINE_CHARS) return null;
  return cleaned;
}

/** Matches core/src/terminal/relaunch.rs `valid_handle`: non-empty with no control characters. */
export function validResumeHandle(handle: string | null | undefined): handle is string {
  if (!handle) return false;
  for (let i = 0; i < handle.length; i++) {
    const code = handle.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

/** Millisecond timestamp from a UUID v7 identifier, or null when the identifier is not UUID v7. */
export function uuid7Time(id: string): number | null {
  if (!UUID7_RE.test(id)) return null;
  const ms = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function failureOperationLabel(op: FailureOperation): string {
  switch (op) {
    case 'check':
      return 'Check';
    case 'download':
      return 'Download';
    case 'install':
      return 'Install';
    case 'restart':
      return 'Restart';
  }
}

export function fallbackFailureKind(op: FailureOperation): string {
  switch (op) {
    case 'check':
      return 'Check failed';
    case 'download':
      return 'Download failed';
    case 'install':
      return 'Install failed';
    case 'restart':
      return 'Could not start';
  }
}

/** Label on the restart button across sidebar foot, restart window, and Settings › About. */
export function restartLabel(version: string | null | undefined): string {
  return version ? `Restart Align52 ${version}` : 'Restart Align52';
}

/** Folds host updater state and core retirement into the single sidebar notice model (null when absent). */
export function noticeModel(
  hostUpdate: HostUpdate,
  retiring: boolean,
  runningVersion: string | null,
): UpdateNoticeModel | null {
  switch (hostUpdate.state) {
    case 'available': {
      const headline = hostUpdate.headline ?? headlineFromNotes(hostUpdate.notes, hostUpdate.version);
      return { mode: 'ready', version: hostUpdate.version, notes: hostUpdate.notes, headline };
    }
    case 'downloading':
      return {
        mode: 'installing',
        version: hostUpdate.version,
        percent: hostUpdate.percent,
        label: hostUpdate.percent == null ? 'Downloading' : `${hostUpdate.percent}%`,
      };
    case 'installing':
      return { mode: 'installing', version: hostUpdate.version, percent: null, label: 'Installing' };
    case 'installed':
      return { mode: 'restart', version: hostUpdate.version, source: 'host' };
    case 'restarting':
      return { mode: 'installing', version: hostUpdate.version, percent: null, label: 'Restarting' };
    case 'restart_failed':
      return {
        mode: 'failed',
        version: hostUpdate.version,
        operation: 'restart',
        operationLabel: failureOperationLabel('restart'),
        kind: hostUpdate.kind || fallbackFailureKind('restart'),
        why: hostUpdate.why,
        details: hostUpdate.details,
        running: runningVersion,
      };
    case 'failed':
      if (hostUpdate.version) {
        return {
          mode: 'failed',
          version: hostUpdate.version,
          operation: hostUpdate.operation,
          operationLabel: failureOperationLabel(hostUpdate.operation),
          kind: hostUpdate.kind || fallbackFailureKind(hostUpdate.operation),
          why: hostUpdate.why,
          details: hostUpdate.details,
          running: runningVersion,
        };
      }
      break;
    case 'off':
    case 'unknown':
    case 'looking':
    case 'current':
      break;
  }
  if (retiring) return { mode: 'restart', version: runningVersion, source: 'core' };
  return null;
}

function liveSessionsByTerminal(sessions: Iterable<SessionLike>): Map<string, SessionLike> {
  const byTerminal = new Map<string, SessionLike>();
  for (const s of sessions) {
    if (!s.terminal_id || s.state === 'ended') continue;
    const prev = byTerminal.get(s.terminal_id);
    if (!prev || s.id > prev.id) byTerminal.set(s.terminal_id, s);
  }
  return byTerminal;
}

/** The command of an agent's shell-tool activity line ("Bash: npm test" → "npm test"); null for other tools. */
export function commandOfActivity(line: string): string | null {
  const m = /^(?:bash|shell|exec_command|run_shell_command|exec|terminal)\s*:\s*(.+)$/i.exec(line.trim());
  return m?.[1]?.trim() || null;
}

function firstLine(text: string | undefined): string {
  return text?.trim().split('\n', 1)[0]?.trim() ?? '';
}

/** Running plain-shell terminal ids whose foreground/background commands must be read with `terminal.runs`. */
export function plainShellIds(
  terminals: Iterable<Pick<Terminal, 'id' | 'kind' | 'state'>>,
  sessions: Iterable<Pick<Session, 'id' | 'terminal_id' | 'state'>>,
): string[] {
  const live = new Set<string>();
  for (const s of sessions) {
    if (s.terminal_id && s.state !== 'ended') live.add(s.terminal_id);
  }
  const ids: string[] = [];
  for (const t of terminals) {
    if (t.state === 'running' && t.kind === 'shell' && !live.has(t.id)) ids.push(t.id);
  }
  return ids;
}

/** Classifies running terminals into what stops, agents that resume in their panes, and plain shells that reopen. */
export function classifyRestart(input: {
  terminals: Iterable<TerminalLike>;
  sessions: Iterable<SessionLike>;
  agents: ReadonlyMap<string, Pick<AgentHealth, 'id' | 'name' | 'resume'>>;
  projects: ReadonlyMap<string, Pick<Project, 'id' | 'name' | 'folder'>>;
  thoughts: ReadonlyMap<string, Pick<Thought, 'id' | 'text' | 'created'>>;
  runs: ReadonlyMap<string, Pick<Runs, 'state' | 'what'>>;
}): RestartPlan {
  const stopping: RestartStop[] = [];
  const resuming: RestartAgent[] = [];
  const shells: RestartShell[] = [];
  const liveByTerminal = liveSessionsByTerminal(input.sessions);

  for (const t of input.terminals) {
    if (t.state !== 'running') continue;
    const project = t.project_id ? input.projects.get(t.project_id) : undefined;
    const projectName = project?.name ?? 'Scratch';
    const live = liveByTerminal.get(t.id);

    if (live) {
      const thought = live.thought_id ? input.thoughts.get(live.thought_id) : undefined;
      const agentInfo = input.agents.get(live.agent);
      const sessionName =
        live.name?.trim() || firstLine(thought?.text) || agentInfo?.name || live.agent || t.title || 'Terminal';
      const since = thought?.created ?? uuid7Time(live.id) ?? uuid7Time(t.id);
      const lastActivity = live.activity.at(-1)?.trim() || '';
      const lastCommand = lastActivity ? commandOfActivity(lastActivity) : null;
      const canResume = validResumeHandle(live.resume) && agentInfo?.resume === true;

      if (canResume) {
        resuming.push({
          id: t.id,
          sessionId: live.id,
          agent: live.agent,
          name: sessionName,
          where: projectName,
          state: live.state,
        });
        if (live.state === 'working') {
          stopping.push({
            id: t.id,
            kind: 'activity',
            agent: live.agent,
            command: lastCommand ?? (lastActivity || 'Working'),
            code: !!lastCommand,
            where: sessionName,
            since,
          });
        }
      } else if (live.state === 'working' && lastActivity) {
        stopping.push({
          id: t.id,
          kind: 'agent',
          agent: live.agent,
          command: lastCommand ?? lastActivity,
          code: !!lastCommand,
          where: sessionName,
          since,
        });
      } else {
        stopping.push({
          id: t.id,
          kind: 'agent',
          agent: live.agent,
          command: sessionName,
          code: false,
          where: projectName,
          since,
        });
      }
      continue;
    }

    if (t.kind === 'shell') {
      const rawFolder = t.cwd || project?.folder || '';
      const name = t.title || 'Terminal';
      shells.push({
        id: t.id,
        name,
        folder: rawFolder ? shownPath(rawFolder) : '',
        rawFolder,
      });
      const r = input.runs.get(t.id);
      if (r?.state === 'running') {
        const since = uuid7Time(t.id);
        for (const entry of r.what) {
          const cmd = entry.trim();
          if (cmd) {
            stopping.push({
              id: t.id,
              kind: 'shell',
              agent: null,
              command: cmd,
              code: true,
              where: name,
              since,
            });
          }
        }
      }
      continue;
    }

    if (t.kind === 'task') {
      stopping.push({
        id: t.id,
        kind: 'task',
        agent: null,
        command: t.title || 'Task',
        code: true,
        where: projectName,
        since: uuid7Time(t.id),
      });
      continue;
    }

    // Running kind 'agent' terminal with no live session record does not relaunch.
    stopping.push({
      id: t.id,
      kind: 'agent',
      agent: t.agent ?? null,
      command: t.title || 'Terminal',
      code: false,
      where: projectName,
      since: uuid7Time(t.id),
    });
  }

  return { stopping, resuming, shells };
}
