// Statistics over every connected machine: this core's `usage.read` and the same question put to every other machine
// that is online, joined into one view the dashboard reads as it reads one core's. Pure: no page state, so node's test
// runner reads it as it is.
//
// What keeps a figure from being counted twice:
// - A day is the same day on every machine: each core is asked with this window's zone, so `YYYY-MM-DD` names the same
//   hours everywhere, and the rows of one day add up.
// - A session is an agent and the agent's own id of it (a Claude Code or Codex session id is made once, on the machine
//   that ran it). Two cores that list the same session read the same history files: a folder shared between Windows
//   and WSL, or an agent's folder pointed at another machine's (`CLAUDE_CONFIG_DIR=/mnt/c/...`). A core reads one
//   folder per agent, so one shared session means that agent's whole history there is the one already counted: that
//   machine's figures for that agent are left out, and its other agents still count.
// - The same account on two machines is not the same use twice: each machine's tokens are its own sessions', so they
//   add up. Only an account's limits are shared, and they are joined by account elsewhere (accounts.ts), never added.
// - Project ids are each core's own: a far machine's are kept apart by the machine's key, so two projects never merge
//   by chance, and a far project is named by its own core.
import type { ProjectId, Tokens, UsageDay, UsageNow, UsageSession, UsageShare, UsageView } from '../../../core/proto/protocol.ts';

/** One machine's answer. `key` is empty for the machine the window is on; a far machine's is its target. */
export type MachineView = { key: string; name: string; view: UsageView };
/** A machine Statistics knows of and did not count: offline now, no answer in time, or a core too old to give figures. */
export type Uncounted = { name: string; why: 'offline' | 'silent' | 'older' };

const SEP = '\u0001';
/** A far machine's project id, kept apart from this core's by the machine's key. */
export const farProject = (key: string, id: ProjectId): ProjectId => (key ? key + SEP + id : id);
/** The machine's key and the core's own id of a project id `farProject` made. */
export function projectOf(id: ProjectId): { key: string; id: ProjectId } {
  const at = id.indexOf(SEP);
  return at < 0 ? { key: '', id } : { key: id.slice(0, at), id: id.slice(at + 1) };
}

export type Joined = {
  view: UsageView;
  /** The machines that have tokens in the period, this one first. */
  counted: { key: string; name: string; total: number }[];
  /** Machines whose tokens carry no value at list prices while this machine's do: their core has no price list. */
  unpriced: { key: string; name: string; tokens: number }[];
  /** The agents whose figures a machine (by key) had left out: its history is one counted before it. */
  left: Record<string, string[]>;
};

const zero = (): Tokens => ({ input: null, output: null, cache_read: null, cache_write: null, reasoning: null, total: 0 });
function less(a: Tokens, b: Tokens): Tokens {
  const d = (x: number | null, y: number | null) => (x === null ? null : Math.max(0, x - (y ?? 0)));
  return { input: d(a.input, b.input), output: d(a.output, b.output), cache_read: d(a.cache_read, b.cache_read),
    cache_write: d(a.cache_write, b.cache_write), reasoning: d(a.reasoning, b.reasoning), total: Math.max(0, a.total - b.total) };
}
function plus(a: Tokens, b: Tokens): Tokens {
  const s = (x: number | null, y: number | null) => (x === null && y === null ? null : (x ?? 0) + (y ?? 0));
  return { input: s(a.input, b.input), output: s(a.output, b.output), cache_read: s(a.cache_read, b.cache_read),
    cache_write: s(a.cache_write, b.cache_write), reasoning: s(a.reasoning, b.reasoning), total: a.total + b.total };
}

/** Folds running sandboxes' usage into this computer's view, remapping each sandbox's `/work` project onto the real
 *  local project it was started from. Account limits stay this computer's alone (never read from a sandbox). A sandbox
 *  whose usage this computer has kept already, as it does before the sandbox's container goes (`usage.keep`, its
 *  sessions named `sandbox-{sandbox}-{session}`), is counted from that alone, never twice. */
export function mergeSandboxViews(
  here: UsageView,
  all: readonly { project: ProjectId; view: UsageView; target?: string }[],
): UsageView {
  const sandboxes = all.filter((s) => !s.target || !here.sessions.some((k) => k.session.startsWith(`sandbox-${s.target}-`)));
  if (!sandboxes.length) return here;
  const days: UsageDay[] = [...here.days];
  const sessions: UsageSession[] = [...here.sessions];
  const seenSessions = new Set(here.sessions.map((s) => s.agent + SEP + s.session));
  const now: UsageNow[] = [...here.now];
  const seenNow = new Set(here.now.map((n) => n.session));
  const projects: UsageShare[] = here.projects.map((p) => ({ ...p }));
  const sources = [...here.sources];
  const hours: Record<string, number[]> = {};
  for (const [agent, row] of Object.entries(here.instrument?.hours ?? {})) hours[agent] = [...row];
  for (const { project, view } of sandboxes) {
    for (const d of view.days) days.push({ ...d, project });
    for (const s of view.sessions) {
      const key = s.agent + SEP + s.session;
      if (seenSessions.has(key)) continue;
      seenSessions.add(key);
      sessions.push({ ...s, project });
    }
    for (const n of view.now) {
      if (seenNow.has(n.session)) continue;
      seenNow.add(n.session);
      now.push({ ...n, project });
    }
    for (const share of view.projects) {
      if (share.tokens.total <= 0) continue;
      const at = projects.findIndex((p) => p.project === project);
      const was = projects[at];
      if (!was) projects.push({ ...share, project });
      else projects[at] = { ...was, tokens: plus(was.tokens, share.tokens), sub_agents: plus(was.sub_agents, share.sub_agents), sessions: was.sessions + share.sessions };
    }
    for (const [agent, row] of Object.entries(view.instrument?.hours ?? {})) {
      const into = (hours[agent] ??= []);
      row.forEach((v, i) => (into[i] = (into[i] ?? 0) + v));
    }
    for (const src of view.sources) if (!sources.some((x) => x.agent === src.agent)) sources.push(src);
  }
  projects.sort((a, b) => b.tokens.total - a.tokens.total);
  days.sort((a, b) => a.day.localeCompare(b.day));
  const more = sandboxes.reduce((n, s) => n + (s.view.more_sessions ?? 0), here.more_sessions ?? 0);
  const instrument = here.instrument && { ...here.instrument, hours };
  return {
    ...here,
    ...(instrument ? { instrument } : {}), ...(more ? { more_sessions: more } : {}),
    days,
    sessions,
    projects,
    now,
    sources,
    reading: here.reading || sandboxes.some((s) => s.view.reading),
  };
}

/** Joins this machine's view with the far machines' answers, in that order: this machine's figures always stand, and
 *  a far machine adds only what no machine before it counted. */
export function joinViews(here: MachineView, far: MachineView[]): Joined {
  // This machine alone: its core's view as it came, so the page is what it was with one machine.
  if (!far.length && !here.key) {
    const total = here.view.days.reduce((t, d) => t + d.tokens.total, 0);
    return { view: here.view, counted: total > 0 ? [{ key: '', name: here.name, total }] : [], unpriced: [], left: {} };
  }
  const seen = new Map<string, Set<string>>();
  const days: UsageDay[] = [], sessions: UsageSession[] = [], projects: UsageShare[] = [], now: UsageNow[] = [];
  const hours: Record<string, number[]> = {};
  const counted: Joined['counted'] = [], unpriced: Joined['unpriced'] = [], left: Joined['left'] = {};
  const herePriced = here.view.days.some((d) => typeof d.value_usd === 'number');
  for (const m of [here, ...far]) {
    const { key, view } = m;
    // The agents whose history this machine shares with one counted before it.
    const twice = new Set(view.sessions.filter((s) => seen.get(s.agent)?.has(s.session)).map((s) => s.agent));
    for (const s of view.sessions) {
      if (!seen.has(s.agent)) seen.set(s.agent, new Set());
      seen.get(s.agent)!.add(s.session);
    }
    if (twice.size) left[key] = [...twice];
    const own = <T extends { agent: string }>(rows: T[]) => rows.filter((r) => !twice.has(r.agent));
    const place = (id: ProjectId | null) => (id === null ? null : farProject(key, id));
    const mine = own(view.days).map((d) => ({ ...d, project: place(d.project) }));
    days.push(...mine);
    sessions.push(...own(view.sessions).map((s) => (key ? { ...s, project: place(s.project), terminal: null } : s)));
    // A machine's own live sessions are its own even when its history is another's: they run there.
    now.push(...view.now.map((n) => (key ? { ...n, session: key + SEP + n.session, project: farProject(key, n.project), terminal: null } : n)));
    for (const [agent, row] of Object.entries(view.instrument?.hours ?? {})) {
      if (twice.has(agent)) continue;
      const into = (hours[agent] ??= []);
      row.forEach((v, i) => (into[i] = (into[i] ?? 0) + v));
    }
    // A project's share, less what an agent left out put in it.
    for (const s of view.projects) {
      const out = view.days.filter((d) => twice.has(d.agent) && d.project === s.project).reduce((t, d) => plus(t, d.tokens), zero());
      const gone = view.sessions.filter((x) => twice.has(x.agent) && x.project === s.project).length;
      const tokens = twice.size ? less(s.tokens, out) : s.tokens;
      if (tokens.total > 0) projects.push({ ...s, project: place(s.project), tokens, sessions: Math.max(0, s.sessions - gone) });
    }
    const total = mine.reduce((t, d) => t + d.tokens.total, 0);
    if (total > 0) counted.push({ key, name: m.name, total });
    if (key && herePriced) {
      const bare = mine.filter((d) => d.tokens.total > 0 && typeof d.value_usd !== 'number').reduce((t, d) => t + d.tokens.total, 0);
      if (bare > 0) unpriced.push({ key, name: m.name, tokens: bare });
    }
  }
  projects.sort((a, b) => b.tokens.total - a.tokens.total);
  days.sort((a, b) => a.day.localeCompare(b.day));
  const sources = [...here.view.sources];
  for (const m of far) for (const s of m.view.sources) if (!sources.some((x) => x.agent === s.agent)) sources.push(s);
  const earliest = [here, ...far].map((m) => m.view.instrument?.earliest_month).filter((e): e is string => !!e).sort()[0];
  // Count missing details after removing shared histories. A machine left
  // out entirely must not add its omitted sessions to another's figures.
  const capped = here.view.more_sessions || far.some(m => m.view.more_sessions);
  const more = capped ? Math.max(0, projects.reduce((n, p) => n + p.sessions, 0) - sessions.length) : 0;
  const instrument = here.view.instrument && { ...here.view.instrument, hours, ...(earliest ? { earliest_month: earliest } : {}) };
  return {
    view: { ...here.view, ...(more ? { more_sessions: more } : {}), ...(instrument ? { instrument } : {}), days, sessions, projects, now, sources, reading: [here, ...far].some((m) => m.view.reading) },
    counted, unpriced, left,
  };
}

/** One machine's figures alone, as its core counts them. */
export const machineView = (m: MachineView): UsageView => joinViews(m, []).view;

/** A project's view of the figures. Every machine was asked over all its projects, so the share of all projects and
 *  the rule that counts a shared history folder once are those of the page over all projects; the machines that hold
 *  the project (`parts`) were asked for the project as well, and give its hours (less the agents a machine had left
 *  out, `left`) and its own view, under the project's id `id`. */
export function projectView(view: UsageView, parts: MachineView[], id: ProjectId, left: Joined['left'] = {}): UsageView {
  const hours: Record<string, number[]> = {};
  for (const p of parts)
    for (const [agent, row] of Object.entries(p.view.instrument?.hours ?? {})) {
      if (left[p.key]?.includes(agent)) continue;
      const into = (hours[agent] ??= []);
      row.forEach((v, i) => (into[i] = (into[i] ?? 0) + v));
    }
  const own = parts.find((p) => p.view.project)?.view.project;
  return { ...view, ...(view.instrument ? { instrument: { ...view.instrument, hours } } : {}), project: own ? { ...own, project: id } : null };
}

/** The far machines a view counts: one counts only when every question the view put to it (`asked`) has its answer
 *  with figures. One whose answer to any of them is still coming, came too late or came from an older core is left out
 *  of the view whole, so the total, the bars and the words beside them speak of the same machines. */
export function wholeAnswers(lists: { asked: string[]; answers: Answer[] }[]): Set<string> {
  const targets = new Set(lists.flatMap((l) => l.asked));
  return new Set([...targets].filter((t) => lists.every((l) => !l.asked.includes(t) || l.answers.some((a) => a.target === t && a.view))));
}

/** Projects the person linked in Project environments, each as the ids the joined figures hold (this machine's as
 *  they are, a far machine's by `farProject`), the one that names them first. */
export type Linked = ProjectId[][];

/** The figures with each group of linked projects counted as one project, under its first id: one row in Projects and
 *  in Usage, one project's Statistics over its machines. Nothing is added twice: each machine's rows stay its own. */
export function asOne(view: UsageView, linked: Linked): UsageView {
  const to = new Map<ProjectId, ProjectId>();
  for (const ids of linked) for (const id of ids.slice(1)) to.set(id, ids[0]!);
  if (!to.size) return view;
  const map = <T extends { project: ProjectId | null }>(r: T): T => (r.project !== null && to.has(r.project) ? { ...r, project: to.get(r.project)! } as T : r);
  const projects: UsageShare[] = [];
  for (const s of view.projects.map(map)) {
    const at = s.project === null ? -1 : projects.findIndex((p) => p.project === s.project);
    const was = projects[at];
    if (!was) projects.push(s);
    else projects[at] = { ...was, tokens: plus(was.tokens, s.tokens), sub_agents: plus(was.sub_agents, s.sub_agents), sessions: was.sessions + s.sessions };
  }
  projects.sort((a, b) => b.tokens.total - a.tokens.total);
  return {
    ...view, days: view.days.map(map), sessions: view.sessions.map(map), now: view.now.map(map), projects,
    project: view.project && to.has(view.project.project) ? { ...view.project, project: to.get(view.project.project)! } : view.project,
  };
}

/** The machines with tokens in one project (its ids as the joined figures hold them, before `asOne`), this one first. */
/** The machines a person chooses among in a view: every machine the view counts, also one without figures in the shown
 *  period (`none`), so a step to another period never takes the choice away. One machine alone is no choice. */
export function machineChoice(answering: { key: string; name: string }[], counted: Joined['counted']) {
  if (answering.length < 2) return undefined;
  return answering.map((m) => ({ key: m.key, name: m.name, none: !counted.some((c) => c.key === m.key) }));
}

export function countedIn(j: Joined, ids: ProjectId[]): Joined['counted'] {
  return j.counted.map((m) => ({
    ...m, total: j.view.days.filter((d) => d.project !== null && ids.includes(d.project) && projectOf(d.project).key === m.key)
      .reduce((t, d) => t + d.tokens.total, 0),
  })).filter((m) => m.total > 0);
}

/** The figures one machine picker choice shows: every machine joined, or one machine alone (`key`, empty for this
 *  one). None while the machine looked at alone has not answered. The limits stay this machine's whatever is picked:
 *  they are an account's, joined by account with the other machines' (accounts.ts byAgent), never one machine's. */
export function shownView(here: MachineView, far: MachineView[], machine?: string): UsageView | undefined {
  if (machine === undefined) return joinViews(here, far).view;
  const one = machine ? far.find((m) => m.key === machine) : here;
  return one && { ...machineView(one), limits: here.view.limits };
}

/** The range calendar's day bars: each day's tokens in the months it shows, joined as the total is joined, so a bar
 *  and the total never count differently. A month whose own machine has not answered yet has no bars. */
export function dayTotals(months: { here?: MachineView; far: MachineView[]; from: string; to: string }[], project?: ProjectId, machine?: string, linked: Linked = []) {
  const out = new Map<string, number>();
  for (const m of months) {
    const shown = m.here && shownView(m.here, m.far, machine);
    const view = shown && asOne(shown, linked);
    for (const d of view?.days ?? [])
      if (d.day >= m.from && d.day <= m.to && (project === undefined || d.project === project) && d.tokens.total > 0)
        out.set(d.day, (out.get(d.day) ?? 0) + d.tokens.total);
  }
  return out;
}

/** A far machine's answer to one of the page's questions, as the page holds it. */
export type Answer = { target: string; name: string; view?: UsageView; why?: 'silent' | 'older' };

/** What the figures on the page leave out, each machine named once: one that is offline, then one that did not answer
 *  or runs an older core in any of the page's questions (the period's, and the calendar's two months while it shows).
 *  A project's figures are its own machines' only (`ids`: the project, and the projects linked with it, as the joined
 *  figures hold them), so in a project's view only those machines are named, and only that project's tokens without a
 *  price: a project on this machine alone leaves nothing out. */
export function leftOut(j: Joined, offline: { target: string; name: string }[], asked: Answer[][], ids?: ProjectId[]) {
  const keys = ids && new Set(ids.map((id) => projectOf(id).key));
  const ours = (target: string) => !keys || keys.has(target);
  const missing = new Map<string, Uncounted>();
  for (const m of offline) if (ours(m.target)) missing.set(m.name, { name: m.name, why: 'offline' });
  for (const list of asked)
    for (const a of list) if (a.why && ours(a.target) && !missing.has(a.name)) missing.set(a.name, { name: a.name, why: a.why });
  const unpriced = !ids ? j.unpriced : j.unpriced.filter((u) => ours(u.key)).map((u) => ({
    ...u, tokens: j.view.days.filter((d) => d.project !== null && ids.includes(d.project) && projectOf(d.project).key === u.key && typeof d.value_usd !== 'number')
      .reduce((t, d) => t + d.tokens.total, 0),
  })).filter((u) => u.tokens > 0);
  return uncountedWords([...missing.values()], unpriced);
}

/** Whether a far core's answer holds the dashboard's figures: an older core answers without them. */
export const hasFigures = (view: UsageView) => !(view.read != null && !view.instrument);

const N = new Intl.NumberFormat('en-US');
const WHY: Record<Uncounted['why'], string> = { offline: 'is offline', silent: 'did not answer', older: 'runs an older Align52' };
/** The quiet line beside the total: what the figures leave out, only where it is so. */
export function uncountedWords(missing: Uncounted[], unpriced: Joined['unpriced']): string | undefined {
  const words = [
    ...missing.map((m) => `${m.name} ${WHY[m.why]}, not counted`),
    ...unpriced.map((u) => `${N.format(u.tokens)} tokens from ${u.name} have no price`),
  ];
  return words.length ? words.join('. ') : undefined;
}

/** A failure or timeout resolves a question too. wholeAnswers decides which machines can contribute. */
export function completeReading(local: boolean[], lists: { asked: string[]; answers: Answer[] }[]): boolean {
  return local.every(Boolean) && lists.every(({ asked, answers }) => asked.every(t => answers.some(a => a.target === t)));
}
