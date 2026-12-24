// Pure types and projections over the portable pages wire types (docs/build/pages-contract.md).
// Nothing here touches the DOM, Tauri, or workspace singletons, so unit tests run directly under Node.
import type { BinDisk, BinFile, BoardNote, BoardPage, PageState as WirePageState } from '../../../../core/proto/protocol.ts';
import type { PageState as KitPageState } from '../../kit/state.tsx';
import { noteTitle } from './note-text.ts';

/** The five supported agents of Align52 4.0 plus device writes (`you`). */
const MAKER_NAMES: Readonly<Record<string, string>> = {
  claude: 'Claude Code',
  agy: 'Antigravity',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  you: 'You',
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

/** Qualified address of a page: `area/page` when it belongs to an area, else `page`. */
export function pageAddress(page: Pick<BoardPage, 'area' | 'name'>): string {
  return page.area ? `${page.area}/${page.name}` : page.name;
}

// A device may act on its own checkout only. In particular a lost connection
// must not offer a write into the next checkout that happens to connect.
export function publicationControls(page: BoardPage, access: {
  local: boolean; connected: boolean; device: boolean; upload: boolean;
}) {
  const available = access.local && access.connected && access.device &&
    page.state !== 'idea_bin' && !page.publication?.foreign;
  return {
    folder: available && access.upload ? page.publish_folder : undefined,
    withdraw: available && !!page.publication,
  };
}

/** Qualified address of a piece inside a page: `area/page/piece` or `page/piece`. */
export function pieceAddress(page: Pick<BoardPage, 'area' | 'name'>, piece: string): string {
  return `${pageAddress(page)}/${piece}`;
}

/** A page's state as the board reads it: a draft, a draft `chosen` and being built, truth, or in the idea bin. */
export type BoardState = WirePageState;

/** Where a card stands in its area: waiting on the person (a draft), being built (chosen), or built (truth). */
export type Bucket = 'wait' | 'building' | 'built';
export const BUCKETS: readonly Bucket[] = ['wait', 'building', 'built'];
export const BUCKET_WORDS: Readonly<Record<Bucket, string>> = { wait: 'Waiting on you', building: 'Being built', built: 'Built' };

/** The bucket of a state; a page in the idea bin has none. */
export function bucketOf(state: BoardState): Bucket | undefined {
  return state === 'draft' ? 'wait' : state === 'chosen' ? 'building' : state === 'truth' ? 'built' : undefined;
}

/** Map wire state (`idea_bin`) to the kit's state word (`bin`); a chosen page still wears the draft's sign. */
export function toKitState(state: BoardState): KitPageState {
  return state === 'idea_bin' ? 'bin' : state === 'chosen' ? 'draft' : state;
}

/** Each live note belongs to one visible card or to the project. Stored coordinates never decide ownership. */
export function boardNotes(notes: readonly BoardNote[], pages: readonly BoardPage[]) {
  const targets = threadTargets(pages.filter(p => p.state !== 'idea_bin'));
  const cards = new Map<string, BoardNote[]>();
  const holder = new Map<string, string>();
  const project: BoardNote[] = [];
  for (const note of [...notes].sort((a,b) => b.time - a.time || a.id.localeCompare(b.id))) {
    if (note.binned) continue;
    const card = note.on && targets.get(note.on);
    if (!card) project.push(note);
    else {
      holder.set(note.id, card);
      const list = cards.get(card) ?? [];
      list.push(note);
      cards.set(card, list);
    }
  }
  return {cards, project, holder};
}

/** Resolve only published addresses. Forward references acquire an edge on their next snapshot. */
export function threadTargets(pages: readonly BoardPage[]): Map<string, string> {
  const targets = new Map<string, string>();
  for (const page of pages) {
    const address = pageAddress(page);
    for (const piece of page.pieces) if (piece.state !== 'idea_bin') targets.set(pieceAddress(page, piece.name), address);
  }
  for (const page of pages) targets.set(pageAddress(page), pageAddress(page));
  return targets;
}

/** Cards linked by `--on`: a card shown on another page names that page in one line, and hovering either lights the
 *  other. `on` holds, for each card shown on another, the first such page on the board; `linked` holds each card's
 *  links in both directions. Only cards on the board count: a page in the idea bin links nothing. */
export function cardLinks(pages: readonly BoardPage[]): { on: Map<string, string>; linked: Map<string, Set<string>> } {
  const shown = pages.filter((p) => p.state !== 'idea_bin');
  const targets = threadTargets(shown);
  const on = new Map<string, string>(), linked = new Map<string, Set<string>>();
  const tie = (a: string, b: string) => {
    if (!linked.has(a)) linked.set(a, new Set());
    linked.get(a)!.add(b);
  };
  for (const page of shown) {
    const address = pageAddress(page);
    for (const raw of page.threads) {
      const to = targets.get(raw);
      if (!to || to === address) continue;
      if (!on.has(address)) on.set(address, to);
      tie(address, to);
      tie(to, address);
    }
  }
  return { on, linked };
}

/** Readable name of a page maker (`claude` -> `Claude Code`, `you` -> `You`). */
export function makerLabel(agent: string, lookup?: (id: string) => string | undefined): string {
  const id = agent.trim().toLowerCase();
  if (!id) return 'Unknown';
  return MAKER_NAMES[id] ?? lookup?.(id) ?? agent.trim();
}

/** Older snapshots only recorded a page-wide flag. A single described file is unambiguous. */
export function changedFileCount(page:BoardPage) {
  const paths = new Set(page.anchors.filter((_,i)=>page.anchor_watch?.[i]?.changed).map(a=>a.path));
  return paths.size || (page.described_files_changed && new Set(page.anchors.map(a=>a.path)).size === 1 ? 1 : undefined);
}

export interface FormattedDate {
  label: string;
  dateTime: string;
}

/** Format a Unix-millisecond timestamp for a tile or page header (“today”, “14 Nov”, or “14 Nov 2025”). */
export function formatPageDate(timeMs: number, nowMs: number = Date.now(), utc = false): FormattedDate {
  const d = new Date(timeMs);
  const now = new Date(nowMs);
  if (Number.isNaN(d.getTime())) return { label: '', dateTime: '' };
  const year = utc ? d.getUTCFullYear() : d.getFullYear();
  const month = utc ? d.getUTCMonth() : d.getMonth();
  const day = utc ? d.getUTCDate() : d.getDate();
  const nowYear = utc ? now.getUTCFullYear() : now.getFullYear();
  const nowMonth = utc ? now.getUTCMonth() : now.getMonth();
  const nowDay = utc ? now.getUTCDate() : now.getDate();
  const dateTime = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (year === nowYear && month === nowMonth && day === nowDay) return { label: 'today', dateTime };
  const short = `${day} ${MONTHS[month]!}`;
  return { label: year === nowYear ? short : `${short} ${year}`, dateTime };
}

/** One entry listed in the idea bin pane: a page, a piece or a note. */
export interface BinnedItem {
  kind: 'page' | 'piece' | 'note';
  address: string;
  pageAddress: string;
  title: string;
  piece?: string;
  area: string | null;
  maker: string;
  time: number;
  version: string;
  page?: BoardPage;
  note?: BoardNote;
  noteCard?: string;
  binnedBy?: string;
  binnedSession?: string | null;
  binnedReason?: string | null;
  binnedAt?: number;
  binnedAutomatic?: boolean;
  /** When time deletes the entry for good; none while the bin keeps it. */
  leaves?: number;
  files: BinFile[];
  bytes: number;
}

/** Collect binned pages and archived/unselected pieces of visible pages, newest first then by address. */
export function binnedItems(pages: readonly BoardPage[], binDisk?: BinDisk | null, notes: readonly BoardNote[] = [],
  due: Readonly<Record<string, number | undefined>> = {}): BinnedItem[] {
  const diskByAddress = new Map(binDisk?.entries.map((entry) => [entry.address, entry]) ?? []);
  const out: BinnedItem[] = [];
  for (const page of pages) {
    const addr = pageAddress(page);
    if (page.state === 'idea_bin') {
      const info = page.binned ?? undefined;
      const disk = diskByAddress.get(addr);
      out.push({
        kind: 'page',
        address: addr,
        pageAddress: addr,
        title: page.title,
        area: page.area ?? null,
        maker: page.maker.agent,
        time: info?.at ?? page.time,
        version: page.version,
        page,
        ...(info ? {
          binnedBy: info.by.agent,
          binnedSession: info.by.session ?? null,
          binnedReason: info.reason ?? null,
          binnedAt: info.at,
          binnedAutomatic: info.automatic ?? false,
        } : {}),
        files: disk?.files ?? [],
        bytes: disk?.bytes ?? 0,
      });
      continue;
    }
    for (const piece of page.pieces) {
      if (piece.state !== 'idea_bin') continue;
      const pieceAddr = pieceAddress(page, piece.name);
      const info = piece.binned ?? undefined;
      const disk = diskByAddress.get(pieceAddr);
      out.push({
        kind: 'piece',
        address: pieceAddr,
        pageAddress: addr,
        title: page.title,
        piece: piece.name,
        area: page.area ?? null,
        maker: page.maker.agent,
        time: info?.at ?? page.time,
        version: page.version,
        page,
        ...(info ? {
          binnedBy: info.by.agent,
          binnedSession: info.by.session ?? null,
          binnedReason: info.reason ?? null,
          binnedAt: info.at,
          binnedAutomatic: info.automatic ?? false,
        } : {}),
        files: disk?.files ?? [],
        bytes: disk?.bytes ?? 0,
      });
    }
  }
  const targets = threadTargets(pages.filter(p => p.state !== 'idea_bin'));
  for (const note of notes) {
    const info = note.binned;
    if (!info) continue;
    out.push({
      kind: 'note',
      address: note.id,
      pageAddress: 'note:' + note.id,
      title: noteTitle(note.text),
      area: null,
      maker: note.maker.agent,
      time: info.at,
      version: note.version,
      note,
      noteCard: note.on ? targets.get(note.on) : undefined,
      binnedBy: info.by.agent,
      binnedSession: info.by.session ?? null,
      binnedReason: info.reason ?? null,
      binnedAt: info.at,
      binnedAutomatic: info.automatic ?? false,
      files: [],
      bytes: 0,
    });
  }
  for (const item of out) {
    const leaves = due[item.kind === 'note' ? item.pageAddress : item.address];
    if (leaves !== undefined) item.leaves = leaves;
  }
  out.sort((a, b) => b.time - a.time || a.address.localeCompare(b.address));
  return out;
}

const DAY = 86_400_000;
/** Calendar days from `now` to `at`, 0 when `at` is today or past. */
function daysUntil(at: number, now: number, utc: boolean): number {
  const day = (t: number) => {
    const d = new Date(t);
    return utc ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) : Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return Math.max(0, Math.round((day(at) - day(now)) / DAY));
}
const inDays = (n: number) => n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`;

/** A draft's date place in the last three days before time moves it to the idea bin ("to the bin in 2 days"). */
export function binCountdown(due: number | undefined, nowMs: number = Date.now(), utc = false): string | undefined {
  if (due === undefined || due - nowMs > 3 * DAY) return undefined;
  return 'to the bin ' + inDays(daysUntil(due, nowMs, utc));
}

/** When an idea bin entry leaves for good ("leaves in 29 days", "leaves tomorrow"). */
export function leavesIn(due: number | undefined, nowMs: number = Date.now(), utc = false): string | undefined {
  return due === undefined ? undefined : 'leaves ' + inDays(daysUntil(due, nowMs, utc));
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The idea bin's counts in words, kinds at zero left out ("10 pages, 1 note, 18 version files"). */
export function binCountWords(pages: number, pieces: number, notes: number, files: number): string {
  return [
    pages && counted(pages, 'page', 'pages'),
    pieces && counted(pieces, 'piece', 'pieces'),
    notes && counted(notes, 'note', 'notes'),
    files && counted(files, 'version file', 'version files'),
  ].filter(Boolean).join(', ');
}

/** The idea bin head's second line ("11 items, 2.1 MB"). */
export function binHeadLine(items: number, bytes: number): string {
  if (items === 0) return 'Empty';
  return counted(items, 'item', 'items') + (bytes > 0 ? ', ' + formatBytes(bytes) : '');
}

/** Count entries binned by agents since the person last opened the idea bin, with their unique agent ids. */
export function binArrivals(items: readonly BinnedItem[], seenAt: number): {
  count: number;
  agents: string[];
  latest: number;
} {
  let count = 0;
  let latest = 0;
  const agents: string[] = [];
  const seenAgents = new Set<string>();
  for (const item of items) {
    if (item.binnedAt !== undefined && item.binnedAt > latest) latest = item.binnedAt;
    if (item.binnedAt === undefined || item.binnedAt <= seenAt) continue;
    if (item.binnedBy === 'you') continue;
    count++;
    if (item.binnedBy && !seenAgents.has(item.binnedBy)) {
      seenAgents.add(item.binnedBy);
      agents.push(item.binnedBy);
    }
  }
  return { count, agents, latest };
}

/** Format a byte count for the idea bin ("412 KB", "1.3 MB"). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** Short display path for a content-addressed version file ("pages/files/3f9a…c21"). */
export function formatDigestPath(digest: string): string {
  return digest.length > 8 ? `pages/files/${digest.slice(0, 4)}…${digest.slice(-3)}` : `pages/files/${digest}`;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

/** Format a bin entry timestamp ("2 min", "9:12 AM", "Yesterday", "Mon", "2 Dec"). */
export function formatBinTime(timeMs: number, nowMs: number = Date.now(), utc = false): string {
  const d = new Date(timeMs);
  const now = new Date(nowMs);
  if (Number.isNaN(d.getTime())) return '';
  const diffMs = nowMs - timeMs;
  if (diffMs >= 0 && diffMs < 60 * 60 * 1000) {
    return `${Math.max(1, Math.floor(diffMs / 60_000))} min`;
  }
  const year = utc ? d.getUTCFullYear() : d.getFullYear();
  const month = utc ? d.getUTCMonth() : d.getMonth();
  const day = utc ? d.getUTCDate() : d.getDate();
  const nowYear = utc ? now.getUTCFullYear() : now.getFullYear();
  const nowMonth = utc ? now.getUTCMonth() : now.getMonth();
  const nowDay = utc ? now.getUTCDate() : now.getDate();
  if (year === nowYear && month === nowMonth && day === nowDay) {
    const hours24 = utc ? d.getUTCHours() : d.getHours();
    const minutes = utc ? d.getUTCMinutes() : d.getMinutes();
    const period = hours24 >= 12 ? 'PM' : 'AM';
    const hours12 = hours24 % 12 || 12;
    return `${hours12}:${String(minutes).padStart(2, '0')} ${period}`;
  }
  const startOfDay = (y: number, m: number, dt: number) => Date.UTC(y, m, dt);
  const dayDiff = Math.round((startOfDay(nowYear, nowMonth, nowDay) - startOfDay(year, month, day)) / 86_400_000);
  if (dayDiff === 1) return 'Yesterday';
  if (dayDiff > 1 && dayDiff < 7) {
    return WEEKDAYS[utc ? d.getUTCDay() : d.getDay()]!;
  }
  const short = `${day} ${MONTHS[month]!}`;
  return year === nowYear ? short : `${short} ${year}`;
}

/** Label for the whole-bin final deletion key ("Delete all 11 for good"; one entry by its kind). */
export function emptyBinLabel(pages: number, pieces: number, notes = 0): string {
  const all = pages + pieces + notes;
  if (all === 1) return `Delete 1 ${pages ? 'page' : pieces ? 'piece' : 'note'} for good`;
  return all > 1 ? `Delete all ${all} for good` : 'Delete for good';
}

/** Map of page addresses to versions guarding an EmptyBin edit against concurrent changes. */
export function emptyBinVersions(items: readonly BinnedItem[]): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const item of items) versions[item.pageAddress] = item.version;
  return versions;
}

export interface BoardCounts {
  truth: number;
  draft: number;
  changed: number;
  bin: number;
  visible: number;
  empty: boolean;
}

/** Summary counts for the board's header line. */
export function boardCounts(pages: readonly BoardPage[], notes: readonly BoardNote[] = []): BoardCounts {
  let truth = 0;
  let draft = 0;
  let changed = 0;
  for (const page of pages) {
    if (page.state === 'idea_bin') continue;
    if (page.state === 'truth') truth++;
    else draft++;
    if (page.described_files_changed) changed++;
  }
  const bin = binnedItems(pages, null, notes).length;
  return { truth, draft, changed, bin, visible: truth + draft, empty: pages.length === 0 && notes.length === 0 };
}

/** Find the board page matching a qualified page address or one of its piece addresses. */
export function findBoardPage(pages: readonly BoardPage[], address: string): BoardPage | undefined {
  return pages.find((p) => pageAddress(p) === address)
    ?? pages.find((p) => p.pieces.some((piece) => pieceAddress(p, piece.name) === address));
}
