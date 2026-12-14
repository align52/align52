// An agent's limits account by account (docs: design/agent-setup/NOTES.md, "Two accounts for one agent"). A core gives
// one entry per account (`AgentLimits.account`; an entry without one is its agent's only one), and the window gathers
// entries from every machine it is connected to (far-limits.ts). Pure: no page state, so node's test runner reads it
// as it is.
import type { AgentLimits, UsageLimit } from '../../../core/proto/protocol.ts';

/** An entry as the window gathered it: `from` names the machine another core answered for, as the app names it
 *  ("devbox", "this computer"); absent for the core the window is on. The UI knows which client answered. */
export type Placed = AgentLimits & { from?: string };

/** One account as the window shows it: each window at its newest reading from any machine; `current` only where the
 *  agent on the machine the window is on is signed in to it now; `on`, the other machines whose agent is signed in to
 *  it now, where this one is not. */
export type Account = AgentLimits & { on?: string[] };

/** One agent and its accounts, one entry per account in the order they first came. More than one only where the
 *  service told accounts apart: an agent with one account is never named or grouped by it. */
export type AgentAccounts = { agent: string; accounts: Account[] };

/** When an entry was read: its newest window's reading. */
export const readOf = (l: AgentLimits) => l.windows.reduce((at, w) => Math.max(at, Number(w.read) || 0), 0);

/** A window's identity within one account: its kind and the provider's name for it. */
const windowKey = (w: UsageLimit) => w.kind + ':' + w.name;

/** The entries grouped by agent, then by account: two entries with the same account's key (from two machines, or a
 *  repeat) are one account, joined window by window: for each window the newer reading wins, and a window only one of
 *  them knows stays. The share used on "this device" and "elsewhere" is one core's estimate about its own machine, so a
 *  window whose winning reading came from another machine keeps its share and loses that split. The machine the window
 *  is on shows its own entries as they are; another machine's entry joins only when it names its account and this
 *  machine's entries for the agent do too (or this machine has none): a nameless far figure belongs to nobody anyone
 *  can say, so it is left out. "Signed in" (`current`) is this machine's; a far sign-in is kept in `on` by the
 *  machine's name, unless this machine is signed in to the account too. The agent-wide facts (plan, whether a reading
 *  is under way) are this machine's where it has the account, else the newest. The agents and accounts keep the order
 *  they first came, this machine's first. */
export function byAgent(entries: readonly Placed[] | undefined): AgentAccounts[] {
  const all = [...(entries ?? [])].sort((a, b) => Number(a.from !== undefined) - Number(b.from !== undefined));
  const nameless = new Set(all.filter((e) => e.from === undefined && !e.account).map((e) => e.agent));
  type Joined = { base: Placed; windows: Map<string, { w: UsageLimit; far: boolean }>; current: boolean; on: Set<string> };
  const agents = new Map<string, Map<string, Joined>>();
  for (const e of all) {
    if (e.from !== undefined && (!e.account || nameless.has(e.agent))) continue;
    const accounts = agents.get(e.agent) ?? agents.set(e.agent, new Map()).get(e.agent)!;
    const key = e.account?.key ?? '', far = e.from !== undefined;
    const was = accounts.get(key) ?? { base: e, windows: new Map(), current: false, on: new Set<string>() };
    if (was.base.from !== undefined && (!far || readOf(e) > readOf(was.base))) was.base = e;
    for (const w of e.windows) {
      const had = was.windows.get(windowKey(w));
      if (!had || Number(w.read) > Number(had.w.read)) was.windows.set(windowKey(w), { w, far });
    }
    if (e.current && !far) was.current = true;
    if (e.current && far) was.on.add(e.from!);
    accounts.set(key, was);
  }
  return [...agents].map(([agent, accounts]) => ({
    agent,
    accounts: [...accounts.values()].map(({ base, windows, current, on }): Account => {
      const { from: _from, ...entry } = base;
      return {
        ...entry,
        windows: [...windows.values()].map(({ w, far }) => {
          if (!far || w.elsewhere === undefined) return w;
          const { elsewhere: _elsewhere, ...alone } = w;
          return alone;
        }),
        current,
        ...(!current && on.size ? { on: [...on] } : {}),
      };
    }),
  }));
}
/** The weekly reading a session started on a machine runs on: the account that machine's agent is signed in to now
 *  (`here`, that machine's own entries), named only where more than one account of the agent is known on any machine
 *  (`elsewhere`, the other machines' entries), as everywhere a figure is per account. */
export function sessionWeekly(agent: string, here: readonly AgentLimits[] | undefined, elsewhere: readonly Placed[] = []) {
  const mine = here?.filter((l) => l.agent === agent) ?? [];
  const entry = mine.find((l) => l.current) ?? mine[0];
  const week = entry?.windows.find((w) => w.kind === 'weekly' && w.state.state === 'used')?.state;
  if (!entry || week?.state !== 'used') return undefined;
  const keys = new Set([...mine, ...elsewhere.filter((l) => l.agent === agent)].map((l) => l.account?.key).filter((k) => !!k));
  return { percent: week.percent, account: keys.size > 1 ? entry.account?.name : undefined };
}
