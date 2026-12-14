// `align52 sandbox` (core/src/sandbox/ask.rs): an agent outside a sandbox asked for one. The core only says so, once,
// on the asking session's row (`sandbox_ask`); a workspace window starts the sandbox, as it does for the person, so
// the host's rule stays true: only a workspace window manages sandboxes. Which window, and for what, is decided here.
import type { Project, SandboxAsk, SandboxNetwork, Session } from '../../../core/proto/protocol.ts';
import { hasSandboxImage } from './sandbox.ts';

/** Where a tab of a project is shown (model.ts `placeOf`): this window, the main window, a tab window, or none. */
export type Place = 'here' | 'main' | string | undefined;

/** A request this window answers: the session that asked, in which terminal, for which project and network. */
export type Answer = { ask: SandboxAsk; session: Session; terminal: string; project: Project; network: SandboxNetwork };

export type AskWindow = {
  /** The window shows this computer. A request is read only from this computer's core, never an environment's. */
  local: boolean;
  project: (id: string) => Project | undefined;
  placeOf: (project: string, terminal: string) => Place;
  /** This window keeps the project's tabs that no window shows: its main window, or its own window when it is out. */
  keeps: (project: string) => boolean;
};

/** The requests on these rows this window answers now. Each request is answered once: its id goes into `seen` here,
 *  whether this window answers it or another one does. */
export function asksToAnswer(sessions: Iterable<Session>, seen: Set<string>, w: AskWindow): Answer[] {
  const out: Answer[] = [];
  for (const session of sessions) {
    const ask = session.sandbox_ask;
    if (!ask || seen.has(ask.id)) continue;
    // Seen while the window is elsewhere, it is not taken up on the way back: a row keeps its request until its next change.
    seen.add(ask.id);
    if (!w.local) continue;
    const terminal = session.terminal_id;
    const project = w.project(session.project_id);
    if (!terminal || !session.agent.trim() || !project || project.kind !== 'folder' || !hasSandboxImage(project)) continue;
    const at = w.placeOf(project.id, terminal);
    if (at === 'here' || (at === undefined && w.keeps(project.id))) {
      out.push({ ask, session, terminal, project, network: ask.network });
    }
  }
  return out;
}

/** The project as the sandbox starts it: with the network asked for this one sandbox. Only a copy changes: the
 *  project's own setting stays as it is. */
export const withNetwork = (project: Project, network: SandboxNetwork): Project => ({ ...project, sandbox_network: network });

/** The notice's second line, in the mockup's words (design/agent-setup/index.html, `viewSandbox`, `agent`). */
export function reachWords(network: SandboxNetwork): string {
  const reach = network === 'none' ? 'No network' : network === 'full' ? 'Full network' : 'Model providers only';
  return `${reach}. Asked from this session on this computer.`;
}
