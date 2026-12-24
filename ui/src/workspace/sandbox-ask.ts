// `align52 sandbox` (core/src/sandbox/ask.rs): an agent outside a sandbox asked for one. The core only says so, once,
// on the asking session's row (`sandbox_ask`). The workspace window that shows the asking session asks the person at
// the foot of that session's pane, and only the person's yes starts the sandbox, through the window's own path, so the
// host's rule stays true: only a workspace window manages sandboxes. Which window asks, what it holds and when it lets
// go are decided here; nothing here starts anything.
import type { Project, SandboxNetwork, Session } from '../../../core/proto/protocol.ts';
import { canHaveSandbox } from './sandbox.ts';

/** Where a tab of a project is shown (model.ts `placeOf`): this window, the main window, a tab window, or none. */
export type Place = 'here' | 'main' | string | undefined;

/** A request this window holds until the person answers it: the session that asked, its terminal and agent, the
 *  project and the network asked for this one sandbox. */
export type Ask = { id: string; session: string; terminal: string; agent: string; project: string; network: SandboxNetwork };

export type AskWindow = {
  /** The window shows this computer. A request is read only from this computer's core, never an environment's. */
  local: boolean;
  project: (id: string) => Project | undefined;
  placeOf: (project: string, terminal: string) => Place;
  /** This window keeps the project's tabs that no window shows: its main window, or its own window when it is out. */
  keeps: (project: string) => boolean;
};

/** Maximum number of seen request ids retained to deduplicate session updates without unbounded growth. */
export const SEEN_LIMIT = 100;

/** Network reach ordered from narrowest to widest: a waiting ask is never replaced in place by a wider one. */
const NETWORK_WIDTH: Record<SandboxNetwork, number> = { none: 0, providers: 1, full: 2 };

/** The requests this window holds, one per asking session. A request stays until the person opens the sandbox, closes
 *  the request, or the asking session ends: never by time or at a keypress, since the person may be typing to their
 *  agent meanwhile. Held, it shows whenever its terminal's pane is shown. */
export class SandboxAsks {
  /** Request ids this page has seen: each is taken up once, here or in another window. A row keeps its request until
   *  its next change, so one seen while the window was elsewhere is not taken up on the way back. Bounded to
   *  `SEEN_LIMIT` newest entries. */
  private readonly seen = new Set<string>();
  private readonly held = new Map<string, Ask>();

  private remember(id: string) {
    if (this.seen.has(id)) return;
    this.seen.add(id);
    while (this.seen.size > SEEN_LIMIT) {
      const oldest = this.seen.values().next().value;
      if (oldest === undefined) break;
      this.seen.delete(oldest);
    }
  }

  /** Takes up the new requests on these rows that this window is the one to ask about, and lets go of those whose
   *  session ended. A second request from a session replaces a waiting one only when it does not widen the requested
   *  network. Starts nothing. */
  hear(sessions: Iterable<Session>, w: AskWindow) {
    const rows = [...sessions];
    for (const session of rows) {
      const ask = session.sandbox_ask;
      if (!ask || this.seen.has(ask.id)) continue;
      this.remember(ask.id);
      if (!w.local) continue;
      const existing = this.held.get(session.id);
      if (existing && NETWORK_WIDTH[ask.network] > NETWORK_WIDTH[existing.network]) continue;
      // The newer request stands for the session, whichever window asks about it.
      this.held.delete(session.id);
      const terminal = session.terminal_id;
      const project = w.project(session.project_id);
      if (!terminal || !session.agent.trim() || !canHaveSandbox(project)) continue;
      const at = w.placeOf(project.id, terminal);
      if (at === 'here' || (at === undefined && w.keeps(project.id))) {
        this.held.set(session.id, { id: ask.id, session: session.id, terminal, agent: session.agent, project: project.id, network: ask.network });
      }
    }
    // Only this computer's rows say whether a session still runs: away on an environment, nothing is let go.
    if (!w.local) return;
    const live = new Map(rows.map((s) => [s.id, s]));
    for (const id of [...this.held.keys()]) {
      const session = live.get(id);
      if (!session || session.state === 'ended') this.held.delete(id);
    }
  }

  /** The request held for this terminal, shown at the foot of its pane. */
  at(terminal: string): Ask | undefined {
    for (const ask of this.held.values()) if (ask.terminal === terminal) return ask;
    return undefined;
  }

  /** The person closed the request: it goes, and nothing was started. */
  close(ask: Ask): boolean {
    if (this.held.get(ask.session)?.id !== ask.id) return false;
    this.held.delete(ask.session);
    return true;
  }

  /** The person agreed: the request goes and `start` opens its sandbox. The only way a request starts one. */
  open(ask: Ask, start: (ask: Ask) => void) {
    if (this.close(ask)) start(ask);
  }
}

/** The project as the sandbox starts it: with the network asked for this one sandbox. Only a copy changes: the
 *  project's own setting stays as it is. */
export const withNetwork = (project: Project, network: SandboxNetwork): Project => ({ ...project, sandbox_network: network });

const REACH: Record<SandboxNetwork, string> = { none: 'No network', providers: 'Model providers only', full: 'Full network' };

/** What Settings says of Full network (sandbox.ts, `sandboxNetworkHint`), said again where an agent asks for it. */
export const FULL_NETWORK_RISK = 'A program in the sandbox could then send your sandbox sign-in anywhere.';

/** The ask's words, readable on their own: who asks for what, what the sandbox would reach, where the request came
 *  from, and what each key does. */
export function askWords(agent: string, project: string, network: SandboxNetwork) {
  const reach = `${REACH[network]}. Asked from this session on this computer.`;
  return {
    title: `${agent} asks for a sandbox for ${project}`,
    sub: network === 'full' ? `${reach} ${FULL_NETWORK_RISK}` : reach,
    open: 'Open the sandbox',
    openHint: `Start a sandbox for ${project} with ${REACH[network].toLowerCase()} and go there, where ${agent} starts.`,
    close: 'No sandbox',
  };
}
