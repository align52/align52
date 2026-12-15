// The strips at the foot of a session's pane (design/agent-setup: `tellStrip`, `askStrip`), and the words of a page a
// program on an environment asked for (host/src/targets/pages.rs). No DOM here: the pane draws `FootStrip`
// (strip.tsx) from what this keeps.
//
// A strip that only tells leaves by itself after about six seconds, or at once when the person types in its session.
// A strip that asks waits until it is answered. It can be closed: then it is gone from the pane, the session's row in
// the sidebar keeps a quiet sign, and choosing the row brings it back.

/** How long a telling strip stays. */
export const TELL_MS = 6000;

type Entry<T> = { value: T; asks: boolean; closed: boolean; until: number };

/** What is shown at the foot of each session's pane, by a key of its own (`target/terminal`). One strip per session:
 *  a newer one takes the place of the one before. */
export class Strips<T> {
  private readonly items = new Map<string, Entry<T>>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  onchange: () => void = () => {};

  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Shows a strip that only tells; it leaves by itself, unless `keep`: then it stays until the person types in the
   *  session or closes it, for a line that says what they have to do. */
  tell(key: string, value: T, keep = false) {
    this.items.set(key, { value, asks: false, closed: false, until: keep ? Infinity : this.now() + TELL_MS });
    this.wake();
    this.onchange();
  }

  /** Shows a strip that asks; it waits. */
  ask(key: string, value: T) {
    this.items.set(key, { value, asks: true, closed: false, until: Infinity });
    this.onchange();
  }

  /** The person typed in the session: what only tells there leaves at once. */
  typed(key: string) {
    if (this.items.get(key)?.asks === false) this.drop(key);
  }

  /** The close key: a question goes from the pane and keeps its sign on the row; anything else leaves. */
  close(key: string) {
    const e = this.items.get(key);
    if (!e) return;
    if (!e.asks) return this.drop(key);
    e.closed = true;
    this.onchange();
  }

  /** The session's row was chosen: a closed question shows again. */
  reopen(key: string) {
    const e = this.items.get(key);
    if (e?.asks && e.closed) (e.closed = false, this.onchange());
  }

  drop(key: string) {
    if (this.items.delete(key)) this.onchange();
  }

  /** Drops every strip `gone` says is answered elsewhere. */
  dropWhere(gone: (value: T, key: string) => boolean) {
    let changed = false;
    for (const [key, e] of this.items) if (gone(e.value, key)) (this.items.delete(key), (changed = true));
    if (changed) this.onchange();
  }

  /** The strip the pane shows for `key`, if one does. */
  shown(key: string): { value: T; asks: boolean } | undefined {
    const e = this.items.get(key);
    if (!e || e.closed || e.until <= this.now()) return undefined;
    return { value: e.value, asks: e.asks };
  }

  /** Whether a question waits for `key`, shown or closed: the row's quiet sign. */
  waits(key: string): boolean {
    return this.items.get(key)?.asks === true;
  }

  /** Lets go of telling strips whose time is up. */
  expire() {
    const now = this.now();
    let changed = false;
    for (const [key, e] of this.items) if (!e.asks && e.until <= now) (this.items.delete(key), (changed = true));
    if (changed) this.onchange();
    this.wake();
  }

  private wake() {
    clearTimeout(this.timer);
    const next = Math.min(...[...this.items.values()].filter(e => !e.asks).map(e => e.until));
    if (!Number.isFinite(next)) return;
    this.timer = setTimeout(() => this.expire(), Math.max(0, next - this.now()) + 20);
    // Outside a page (the tests) a timer keeps nothing running.
    (this.timer as { unref?: () => void }).unref?.();
  }
}

/** What the host says about a page a program on an environment asked for (`environment_page`). */
export type PageSaid = {
  target: string;
  terminal: string;
  kind: 'opened' | 'asks' | 'held' | 'settled' | 'released';
  host?: string | null;
  program?: string | null;
  environment?: string;
  sandbox?: boolean;
  why?: 'behind' | 'sandbox' | 'off' | 'many' | 'port';
  ask?: string;
  /** Only for `why: 'port'`: the page's return port, carried now for a sign-in on `holder` (host answer.rs). */
  port?: number;
  holder?: string;
  /** The sign-in that waits is on the asker's own environment, as the host knows by id. */
  own?: boolean;
  /** It waits through its route's own forwarding (WSL), which Align52 cannot end; `takes`: the key can still take the
   *  port in front of it for this page, whose answer is carried. */
  direct?: boolean;
  takes?: boolean;
  not_https?: boolean;
  local?: boolean;
  failed?: boolean;
  /** Only for a page that was not opened: what “Copy address” copies. */
  address?: string;
  /** Only for a page that opened: its sign-in's answer cannot come back by itself to the port it names, because another
   *  program on this computer has that port (`taken`) or the environment cannot take it (host answer.rs). */
  paste?: PastePort | null;
  /** Only for a page a sandbox asked for that names a return address on its own machine: its answer would not reach
   *  the sandbox (host answer.rs `Withheld`). */
  withheld?: boolean;
  /** Only for such a page that is the sign-in page of a coding agent Align52 knows, by that agent's name: its answer is
   *  carried into the sandbox (host pages.rs `SandboxPage::SignIn`), or, in a sandbox with no network, it cannot finish
   *  there (`offline`, withheld as well). */
  signin?: string;
  offline?: string;
  /** With `signin`: where the person logs that sign-in out, as its maker's documentation names it ("in claude.ai Settings ›
   *  Account"), or `at {maker}` (host answer.rs `SignIn::logout`). */
  logout?: string;
  /** Only for such a page in a sandbox whose agent runs on the API key through Align52, which refuses a sign-in of the
   *  agent's own: withheld as well (host pages.rs `SandboxPage::Keyed`). */
  keyed?: string;
};

/** `sandbox`: the page was asked for in a sandbox, and its answer is never carried there. `many`: four other terminals
 *  of the environment have their pages' answers carried already, the most at once (host answer.rs `Refused::Many`). */
export type PastePort = { port: number; taken: boolean; sandbox?: boolean; many?: boolean; elsewhere?: boolean; closing?: boolean };

/** A page strip as the pane draws it. */
export type PageStrip = {
  tone: 'done' | 'asks';
  title: string;
  sub: string;
  /** The key that opens a page that waits, and the host it opens. */
  ask?: string;
  host?: string;
  /** That key's words and hint, when it does more than open the page. */
  key?: string;
  keyHint?: string;
  /** The key that copies a page that was not opened. */
  address?: string;
  /** “Stop opening pages from {environment}” is offered. */
  stop?: { target: string; environment: string };
  /** It says what the person has to do: it stays until they type in the session or close it. */
  keep?: boolean;
  /** For a page that waits: what the host said, so that the strip can say what became of it once opened. */
  said?: PageSaid;
};

/** The one way out of every line that says a page's answer does not come back by itself. */
const PASTE = 'If the page shows a code, paste it into the session.';

/** The second line of an opened page whose answer is not carried back: one family, each true for its own reason, each
 *  ending in the same way out. */
const pasteWords = (paste: PastePort, where: string) => `${paste.sandbox
  ? 'Its answer does not reach the sandbox.'
  : paste.many
  ? `Its answer does not reach ${where} while four other pages wait for theirs.`
  : paste.elsewhere
  ? `Its answer does not reach ${where}: port ${paste.port} here waits for another sign-in, which gets it.`
  : paste.closing
  ? `Its answer does not reach ${where}: an earlier sign-in had not let go of port ${paste.port} yet.`
  : paste.taken
  ? `Its answer does not reach ${where}: another program on this computer holds port ${paste.port} and gets it.`
  : `Its answer does not reach ${where}: the Align52 there cannot take it on port ${paste.port}.`} ${PASTE}`;

/** Whose sign-in waits on the port a page's answer comes back on: another environment's, or another of its own. */
const waitsFor = (said: PageSaid, where: string) =>
  said.own ? `another sign-in on ${where}` : `a sign-in on ${said.holder || 'another environment'}`;

const why = (said: PageSaid, where: string) => {
  switch (said.why) {
    case 'port': return `Its answer comes back on port ${said.port} here, which now waits for ${waitsFor(said, where)}.`;
    case 'sandbox': return said.signin
      ? `The sign-in page of ${said.signin}: its answer goes to the program in the sandbox that asked.`
      : said.offline
      ? `The sign-in page of ${said.offline}, which cannot finish in a sandbox with no network.`
      : said.keyed
      ? `The sign-in page of ${said.keyed}: this sandbox uses the API key, and its answer does not reach it.`
      : said.withheld
      ? `Asked in a sandbox: its answer will not reach it. ${PASTE}`
      : 'It asked in a sandbox, which never opens a page by itself. Nothing was opened.';
    case 'off': return `It asked while opening pages from ${where} is switched off. Nothing was opened.`;
    case 'many': return 'It asked for several pages at once. Nothing was opened.';
    default: return 'It asked while this session was not in front. Nothing was opened.';
  }
};

/** The words of a page's strip; undefined for what shows nothing. Every key's line names who asks (the program and the
 *  environment), the page's host, and what the key does. */
export function pageStrip(said: PageSaid): PageStrip | undefined {
  const where = said.environment || 'the environment';
  const host = said.host || 'a page';
  // A program in a sandbox names itself and could take any name: a sandbox's lines never say it (the host sends none).
  const program = said.sandbox ? 'A program' : said.program || 'A program';
  if (said.kind === 'opened') {
    const who = said.program && !said.sandbox ? `${said.program} asked for it` : 'A program asked for it';
    const stop = { target: said.target, environment: where };
    const title = `Opened ${host} in your browser`;
    if (said.offline && said.paste?.sandbox) {
      return { tone: 'done', title, sub: `Its answer does not reach ${where}, which has no network: the sign-in of ${said.offline} cannot finish there.` };
    }
    if (said.keyed && said.paste?.sandbox) {
      return { tone: 'done', title, sub: `Its answer does not reach ${where}, which uses the API key.` };
    }
    if (said.paste) return { tone: 'done', title, sub: pasteWords(said.paste, where), stop, keep: true };
    // A coding agent's sign-in, whose answer is carried into the sandbox that asked.
    if (said.signin) return { tone: 'done', title, sub: `When you finish there, its answer goes to the program in ${where} that asked.` };
    return { tone: 'done', title, sub: `${who} in this session on ${where}.`, stop };
  }
  if (said.kind === 'asks' && said.ask) {
    const title = said.sandbox ? `A program in ${where} wants to open ${host}` : `${program} on ${where} wants to open ${host}`;
    // The other sign-in waits through its own environment's forwarding (WSL): Align52 cannot end that wait.
    if (said.why === 'port' && said.direct) {
      const waits = `Its answer comes back on port ${said.port} here, where ${waitsFor(said, where)} waits that only ends in its own tab.`;
      // This page's answer would not be carried: no key can make the port this page's, so none is offered.
      if (!said.takes) return { tone: 'asks', title, sub: `${waits} Finish or stop it there, then ask for the page again.`, keep: true };
      return {
        tone: 'asks', title, sub: waits, ask: said.ask, host, said, key: 'Take the port and open',
        keyHint: `Align52 cannot end the wait of ${waitsFor(said, where)}. If this computer can listen on port ${said.port}, this opens ${host} in the browser on this computer and its answer comes back to ${where}; that sign-in then gets no answer from this browser, and if its page is still open, finishing it would send its answer to ${where} too. If the port cannot be taken, nothing opens: finish or stop that sign-in first.`,
      };
    }
    const strip: PageStrip = { tone: 'asks', title, sub: why(said, where), ask: said.ask, host, said };
    if (said.signin) strip.keyHint = `Opens ${host} in the browser on this computer. When you finish there, its answer goes to the program in ${where} that asked, and any program there can use this sign-in until you log it out ${said.logout || 'at its maker’s'}.`;
    if (said.keyed) strip.keyHint = `Opens ${host} in the browser on this computer. Its answer does not reach ${where}, which uses the API key.`;
    if (said.offline) strip.keyHint = `Opens ${host} in the browser on this computer. Its answer does not reach ${where}, which has no network.`;
    // Its key ends the other wait as well, and says so; what that does to the other sign-in is said beside it.
    if (said.why === 'port') {
      strip.key = 'End that wait and open';
      strip.keyHint = `Ends the wait of ${waitsFor(said, where)} on port ${said.port}: that sign-in gets no answer and has to start again. Then opens ${host} in the browser on this computer${said.sandbox && !said.signin
        ? '; its answer does not reach the sandbox. If that sign-in’s page is still open in your browser, finishing it would reach nothing.'
        : `, and its answer comes back to ${where}. If that sign-in’s page is still open in your browser, finishing it would send its answer to ${where} too.`}`;
    }
    return strip;
  }
  if (said.kind === 'held' && said.address) {
    const reason = said.failed ? 'this computer could not open it.'
      : said.not_https && said.local ? 'it is not https and points into the local network.'
        : said.not_https ? 'it is not https.'
          : 'it points to a machine’s own address or into the local network.';
    return { tone: 'asks', title: `Not opened: ${said.address}`, sub: `${program} on ${where} asked for it; ${reason}`, address: said.address };
  }
  return undefined;
}

/** What “Stop opening pages from …” leaves in its place. */
export const stopped = (environment: string): PageStrip => ({
  tone: 'done', title: `Pages from ${environment} now wait for you`,
  sub: 'They open only when you choose Open in my browser. Settings › Agents turns this back on.',
});

/** A line that may stand at the foot of a pane: the sandbox ask, the offer to sign an agent in on its environment, the
 *  offer to bring a setup, a page's strip, the Windows-drive notice. `waits` for an ask or an offer that waits for a
 *  key, and for what such a key started while it runs: the person started it and it is not finished. `key` names the
 *  line and its stage while it is due, so that a line that comes back in another stage counts as new. `behind`: the
 *  key of a line it gives way to while that one is due. */
export type FootLine<T> = { key: string; waits: boolean; value: T; behind?: string };

/** The order in which foot lines first came due, across panes. */
let dueCount = 0;
/** Each pane's lines that are due, with when each first came due. */
const panes = new Map<string, Map<string, number>>();
/** The memory of `pane`'s foot, for `footLine`. */
export function paneFoot(pane: string): Map<string, number> {
  let seen = panes.get(pane);
  if (!seen) panes.set(pane, (seen = new Map()));
  return seen;
}

/** Whether a pane holds back the offers and notices at its foot (the offer to sign an agent in, the offer to bring a
 *  setup, the Windows-drive notice): over a project page, a result, a difference or another tab that is no terminal,
 *  and while the pane shows that its environment connects, asks to sign in, lacks the agent or rolls out. A sandbox's
 *  ask and a page's strip belong to the session in front and are not held back. */
export const holdsOffers = (pane: { special: boolean; remote: boolean }) => pane.special || pane.remote;

/** The one line a pane's foot shows: never two stacked. What waits wins over what only tells; of two that wait, the
 *  one that was due first shows until it is answered or closed, then the next; of two that only tell, the newer. Lines
 *  that come due together are taken in the order given. A line that stands `behind` another gives way to it while that
 *  one is due, which then stands in its turn, and takes its place back when it has left. A line no longer due is
 *  forgotten: when it comes back, it counts as new, after what came up meanwhile. `seen` is the pane's own. */
export function footLine<T>(lines: (FootLine<T> | undefined | null | false)[], seen: Map<string, number>): T | undefined {
  const due = lines.filter((line): line is FootLine<T> => !!line);
  const keys = new Set(due.map((line) => line.key));
  for (const key of [...seen.keys()]) if (!keys.has(key)) seen.delete(key);
  for (const line of due) if (!seen.has(line.key)) seen.set(line.key, dueCount++);
  const shown = due.filter((line) => !line.behind || !keys.has(line.behind));
  const order = (line: FootLine<T>) => seen.get(line.key) ?? dueCount;
  // A line that another gives way to stands in that one's turn, and waits when it waits.
  const backs = (line: FootLine<T>) => due.filter((other) => other.behind === line.key);
  const turn = (line: FootLine<T>) => Math.min(order(line), ...backs(line).map(order));
  const waiting = shown.filter((line) => line.waits || backs(line).some((other) => other.waits));
  if (waiting.length) return waiting.reduce((a, b) => (turn(b) < turn(a) ? b : a)).value;
  return shown.length ? shown.reduce((a, b) => (order(b) > order(a) ? b : a)).value : undefined;
}

/** The key a session's strip is kept under. */
export const stripKey = (target: string, terminal: string) => `${target}/${terminal}`;
