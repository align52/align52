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

/** Bounds enforced on limits reported by another machine: count, text length, and clock skew. */
export const MAX_FAR_ENTRIES = 16;
export const MAX_FAR_WINDOWS = 16;
export const MAX_ACCOUNT_NAME = 320;
const MAX_ACCOUNT_KEY = 64;
const MAX_AGENT_ID = 64;
const MAX_WINDOW_NAME = 64;
const MAX_META_TEXT = 64;
const MAX_WHY_TEXT = 160;
export const FUTURE_SKEW_MS = 5 * 60_000;

const BAD_ACCOUNT_CHAR = /[\s\p{Cc}\p{Cf}]/u;
const STRIP_CONTROL_FORMAT = /[\p{Cc}\p{Cf}]/gu;

/** Whether an account name is non-empty, within length, and free of whitespace, control, or format/bidi characters. */
export function validAccountName(name: unknown): name is string {
  return typeof name === 'string' && name.length > 0 && name.length <= MAX_ACCOUNT_NAME && !BAD_ACCOUNT_CHAR.test(name);
}

const cleanText = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(STRIP_CONTROL_FORMAT, '').trim().slice(0, max) : '';

/** The other non-sandbox machines a window may ask for usage or limits. Sandboxes are ephemeral and untrusted,
 *  so they are never asked. */
export function selectFarMachines(
  environments: readonly { id: string; name: string; sandbox?: boolean }[],
  origin: string,
  localTarget: string,
  live: (target: string) => boolean,
): { target: string; name: string }[] {
  const nonSandbox = environments.filter((e) => !e.sandbox);
  const byId = new Map(nonSandbox.map((e) => [e.id, e.name]));
  const ids = new Set([localTarget, ...byId.keys()]);
  ids.delete(origin);
  return [...ids].filter(live).map((target) => ({
    target,
    name: target === localTarget ? 'this computer' : byId.get(target) ?? target,
  }));
}

/** Validates and bounds limits reported by another machine: caps entry and window counts, refuses bad account names,
 *  strips control/format characters and overlong labels, drops future readings beyond small clock skew, and clamps
 *  small skew to `now` so a far machine can never lock out future local readings. */
export function boundFarLimits(limits: readonly AgentLimits[] | undefined, from: string, now = Date.now()): Placed[] {
  if (!Array.isArray(limits)) return [];
  const out: Placed[] = [];
  for (const e of limits) {
    if (out.length >= MAX_FAR_ENTRIES) break;
    if (!e || typeof e.agent !== 'string' || !e.agent || e.agent.length > MAX_AGENT_ID || BAD_ACCOUNT_CHAR.test(e.agent)) continue;
    if (!e.account || typeof e.account.key !== 'string' || !e.account.key || e.account.key.length > MAX_ACCOUNT_KEY || BAD_ACCOUNT_CHAR.test(e.account.key)) continue;
    if (!validAccountName(e.account.name)) continue;
    const windows: UsageLimit[] = [];
    for (const w of Array.isArray(e.windows) ? e.windows : []) {
      if (windows.length >= MAX_FAR_WINDOWS) break;
      const name = cleanText(w?.name, MAX_WINDOW_NAME);
      if (!name) continue;
      const read = Number(w.read);
      if (!Number.isFinite(read) || read < 0 || read > now + FUTURE_SKEW_MS) continue;
      const clampedRead = Math.min(read, now);
      let state = w.state;
      if (!state || typeof state !== 'object') continue;
      if (state.state === 'used') {
        if (!Number.isFinite(state.percent)) continue;
        const resets = state.resets === null ? null : Number(state.resets);
        if (resets !== null && (!Number.isFinite(resets) || resets < 0)) continue;
        state = { state: 'used', percent: state.percent, resets };
      } else if (state.state === 'unknown') {
        state = { state: 'unknown', why: cleanText(state.why, MAX_WHY_TEXT) };
      }
      windows.push({ ...w, name, read: clampedRead, state });
    }
    if (!windows.length) continue;
    const plan = e.plan === null ? null : (cleanText(e.plan, MAX_META_TEXT) || null);
    const provider = e.provider === null ? null : (cleanText(e.provider, MAX_META_TEXT) || null);
    out.push({ ...e, plan, provider, account: { key: e.account.key, name: e.account.name }, windows, from });
  }
  return out;
}

/** A window's identity within one account: its kind and the provider's name for it. */
const windowKey = (w: UsageLimit) => w.kind + ':' + w.name;

/** Bounds every remote entry (`from !== undefined`) grouped by its source machine while leaving local entries intact. */
function sanitizeEntries(entries: readonly Placed[] | undefined, now: number): Placed[] {
  const local: Placed[] = [];
  const byMachine = new Map<string, Placed[]>();
  for (const e of entries ?? []) {
    if (e.from === undefined) local.push(e);
    else {
      const list = byMachine.get(e.from) ?? [];
      list.push(e);
      byMachine.set(e.from, list);
    }
  }
  const far: Placed[] = [];
  for (const [from, list] of byMachine) far.push(...boundFarLimits(list, from, now));
  return [...local, ...far];
}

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
export function byAgent(entries: readonly Placed[] | undefined, now = Date.now()): AgentAccounts[] {
  const all = sanitizeEntries(entries, now);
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
export function sessionWeekly(agent: string, here: readonly AgentLimits[] | undefined, elsewhere: readonly Placed[] = [], now = Date.now()) {
  const mine = here?.filter((l) => l.agent === agent) ?? [];
  const entry = mine.find((l) => l.current) ?? mine[0];
  const week = entry?.windows.find((w) => w.kind === 'weekly' && w.state.state === 'used')?.state;
  if (!entry || week?.state !== 'used') return undefined;
  const bounded = sanitizeEntries(elsewhere, now).filter((l) => l.agent === agent);
  const keys = new Set([...mine, ...bounded].map((l) => l.account?.key).filter((k) => !!k));
  return { percent: week.percent, account: keys.size > 1 ? entry.account?.name : undefined };
}
