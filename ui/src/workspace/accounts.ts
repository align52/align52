// An agent's limits account by account (docs: design/agent-setup/NOTES.md, "Two accounts for one agent"). The core
// gives one entry per agent today; with more than one account it gives one entry per account, and later the window
// may gather entries from more than one machine. Pure: no page state, so node's test runner reads it as it is.
import type { AgentLimits } from '../../../core/proto/protocol.ts';

/** One entry of the core's limits, with the account it was read for. `account` absent: the agent's only entry, as
 *  today. `key` is the same for one account on every machine; `name` is what a person knows it by (for Claude Code an
 *  email). `current`: the account this machine's agent is signed in to now.
 *  DROP AT THE JOIN: these two fields come into core/proto/protocol.ts AgentLimits; then this type is AgentLimits. */
export type Limits = AgentLimits & { account?: { key: string; name: string }; current?: boolean };

/** An entry as the window gathered it: `from` names the machine another core answered for, as the app names it
 *  ("WSL Ubuntu", "this computer"); absent for the core the window is on. The UI knows which client answered. */
export type Placed = Limits & { from?: string };

/** One account as the window shows it: the newest reading of it from any machine; `current` only where the agent on
 *  the machine the window is on is signed in to it now; `on`, the other machines whose agent is signed in to it now,
 *  where this one is not. */
export type Account = Limits & { on?: string[] };

/** One agent and its accounts, one entry per account in the order they first came. More than one only where the
 *  service told accounts apart: an agent with one account is never named or grouped by it. */
export type AgentAccounts = { agent: string; accounts: Account[] };

/** When an entry was read: its newest window's reading. */
export const readOf = (l: AgentLimits) => l.windows.reduce((at, w) => Math.max(at, Number(w.read) || 0), 0);

/** The entries grouped by agent, then by account: two entries with the same account's key (from two machines, or a
 *  repeat) are one account, and the newer reading wins. The machine the window is on shows its own entries as they
 *  are; another machine's entry joins only when it names its account and this machine's entries for the agent do too
 *  (or this machine has none): a nameless far figure belongs to nobody anyone can say, so it is left out. "Signed in"
 *  (`current`) is this machine's; a far sign-in is kept in `on` by the machine's name, unless this machine is signed in
 *  to the account too. The agents and accounts keep the order they first came, this machine's first. */
export function byAgent(entries: readonly Placed[] | undefined): AgentAccounts[] {
  const all = [...(entries ?? [])].sort((a, b) => Number(a.from !== undefined) - Number(b.from !== undefined));
  const nameless = new Set(all.filter((e) => e.from === undefined && !e.account).map((e) => e.agent));
  const agents = new Map<string, Map<string, { best: Placed; current: boolean; on: Set<string> }>>();
  for (const e of all) {
    if (e.from !== undefined && (!e.account || nameless.has(e.agent))) continue;
    const accounts = agents.get(e.agent) ?? agents.set(e.agent, new Map()).get(e.agent)!;
    const key = e.account?.key ?? '', was = accounts.get(key) ?? { best: e, current: false, on: new Set<string>() };
    if (readOf(e) > readOf(was.best)) was.best = e;
    if (e.current && e.from === undefined) was.current = true;
    if (e.current && e.from !== undefined) was.on.add(e.from);
    accounts.set(key, was);
  }
  return [...agents].map(([agent, accounts]) => ({
    agent,
    accounts: [...accounts.values()].map(({ best, current, on }): Account => {
      const { from: _from, current: _current, ...entry } = best;
      return { ...entry, ...(current ? { current: true } : {}), ...(!current && on.size ? { on: [...on] } : {}) };
    }),
  }));
}
