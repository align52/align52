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
  kind: 'opened' | 'asks' | 'held' | 'settled';
  host?: string | null;
  program?: string | null;
  environment?: string;
  sandbox?: boolean;
  why?: 'behind' | 'sandbox' | 'off' | 'many';
  ask?: string;
  not_https?: boolean;
  local?: boolean;
  failed?: boolean;
  /** Only for a page that was not opened: what “Copy address” copies. */
  address?: string;
  /** Only for a page that opened: its sign-in's answer cannot come back by itself to the port it names, because another
   *  program on this computer has that port (`taken`) or the environment cannot take it (host answer.rs). */
  paste?: PastePort | null;
};

export type PastePort = { port: number; taken: boolean };

/** A page strip as the pane draws it. */
export type PageStrip = {
  tone: 'done' | 'asks';
  title: string;
  sub: string;
  /** The key that opens a page that waits, and the host it opens. */
  ask?: string;
  host?: string;
  /** The key that copies a page that was not opened. */
  address?: string;
  /** “Stop opening pages from {environment}” is offered. */
  stop?: { target: string; environment: string };
  /** It says what the person has to do: it stays until they type in the session or close it. */
  keep?: boolean;
  /** For a page that waits: what the host said, so that the strip can say what became of it once opened. */
  said?: PageSaid;
};

/** The second line of an opened page whose sign-in's answer has to be pasted. */
const pasteWords = (paste: PastePort, where: string) => (paste.taken
  ? `Port ${paste.port} is in use on this computer, so the sign-in’s answer cannot come back by itself.`
  : `The sign-in’s answer cannot come back to ${where} by itself.`) + ' Paste the code the page shows into the session.';

const why = (said: PageSaid, where: string) => {
  switch (said.why) {
    case 'sandbox': return 'It asked in a sandbox, which never opens a page by itself. Nothing was opened.';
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
  const program = said.program || 'A program';
  if (said.kind === 'opened') {
    const who = said.program ? `${said.program} asked for it` : 'A program asked for it';
    const stop = { target: said.target, environment: where };
    if (said.paste) return { tone: 'done', title: `Opened ${host} in your browser`, sub: pasteWords(said.paste, where), stop, keep: true };
    return { tone: 'done', title: `Opened ${host} in your browser`, sub: `${who} in this session on ${where}.`, stop };
  }
  if (said.kind === 'asks' && said.ask) {
    return { tone: 'asks', title: `${program} on ${where} wants to open ${host}`, sub: why(said, where), ask: said.ask, host, said };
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
 *  key (or is doing what that key started); `key` names it while it is due. */
export type FootLine<T> = { key: string; waits: boolean; value: T };

/** When each foot line was first due on screen, in order: of two that wait, the one shown first stays. */
const firstDue = new Map<string, number>();
let dueCount = 0;

/** The one line a pane's foot shows: never two stacked. What waits wins over what only tells; of two that wait, the
 *  one that was due first shows until it is answered or closed, then the next; of two that only tell, the newer. */
export function footLine<T>(lines: (FootLine<T> | undefined | null | false)[], seen: Map<string, number> = firstDue): T | undefined {
  const due = lines.filter((line): line is FootLine<T> => !!line);
  for (const line of due) if (!seen.has(line.key)) seen.set(line.key, dueCount++);
  // Lines that were answered long ago are forgotten, oldest first.
  for (const key of [...seen.keys()].slice(0, Math.max(0, seen.size - 256))) seen.delete(key);
  const waiting = due.filter((line) => line.waits);
  const order = (line: FootLine<T>) => seen.get(line.key) ?? dueCount;
  if (waiting.length) return waiting.reduce((a, b) => (order(b) < order(a) ? b : a)).value;
  return due.length ? due.reduce((a, b) => (order(b) > order(a) ? b : a)).value : undefined;
}

/** The key a session's strip is kept under. */
export const stripKey = (target: string, terminal: string) => `${target}/${terminal}`;
