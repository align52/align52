// An agent's limits account by account (docs: design/agent-setup/NOTES.md, "Two accounts for one agent"). The core
// gives one entry per agent today; with more than one account it gives one entry per account, and later the window
// may gather entries from more than one machine. Pure: no page state, so node's test runner reads it as it is.
import type { AgentLimits } from '../../../core/proto/protocol.ts';

/** One entry of the core's limits, with the account it was read for. `account` absent: the agent's only entry, as
 *  today. `key` is the same for one account on every machine; `name` is what a person knows it by (for Claude Code an
 *  email). `current`: the account this machine's agent is signed in to now.
 *  DROP AT THE JOIN: these two fields come into core/proto/protocol.ts AgentLimits; then this type is AgentLimits. */
export type Limits = AgentLimits & { account?: { key: string; name: string }; current?: boolean };

/** One agent and its accounts, one entry per account in the order they first came. More than one only where the
 *  service told accounts apart: an agent with one account is never named or grouped by it. */
export type AgentAccounts = { agent: string; accounts: Limits[] };

/** When an entry was read: its newest window's reading. */
export const readOf = (l: AgentLimits) => l.windows.reduce((at, w) => Math.max(at, Number(w.read) || 0), 0);

/** The entries grouped by agent, then by account: two entries with the same account's key (from two machines, or a
 *  repeat) are one account, and the newer reading wins, while the entry signed in now on this machine stays marked so.
 *  An entry without an account is the agent's one account. The agents and accounts keep the order they first came. */
export function byAgent(entries: readonly Limits[] | undefined): AgentAccounts[] {
  const agents = new Map<string, Map<string, Limits>>();
  for (const e of entries ?? []) {
    const accounts = agents.get(e.agent) ?? agents.set(e.agent, new Map()).get(e.agent)!;
    const key = e.account?.key ?? '', was = accounts.get(key);
    if (!was) { accounts.set(key, e); continue; }
    const newer = readOf(e) > readOf(was) ? e : was;
    accounts.set(key, { ...newer, ...(e.current || was.current ? { current: true } : {}) });
  }
  return [...agents].map(([agent, accounts]) => ({ agent, accounts: [...accounts.values()] }));
}
