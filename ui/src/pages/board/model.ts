// Pure types and projections over the portable pages wire types (docs/build/pages-contract.md).
// Nothing here touches the DOM, Tauri, or workspace singletons, so unit tests run directly under Node.
import type { BoardPage, PagePiece, PageState as WirePageState } from '../../../../core/proto/protocol.ts';
import type { PageState as KitPageState } from '../../kit/state.tsx';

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

/** Qualified address of a piece inside a page: `area/page/piece` or `page/piece`. */
export function pieceAddress(page: Pick<BoardPage, 'area' | 'name'>, piece: string): string {
  return `${pageAddress(page)}/${piece}`;
}

/** Map wire state (`idea_bin`) to the kit's state word (`bin`). */
export function toKitState(state: WirePageState): KitPageState {
  return state === 'idea_bin' ? 'bin' : state;
}

/** Normalize one address segment per docs/build/pages-contract.md: lowercase Unicode letters and digits,
 *  runs of other characters joined by one hyphen, leading and trailing hyphens dropped, empty -> `element`. */
export function normalizeSegment(raw: string): string {
  const clean = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return clean || 'element';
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

/** One entry listed in the idea bin pane: either a whole binned page or a binned piece of an active page. */
export interface BinnedItem {
  kind: 'page' | 'piece';
  address: string;
  pageAddress: string;
  title: string;
  piece?: string;
  area: string | null;
  maker: string;
  time: number;
  version: string;
  page: BoardPage;
}

/** Collect binned pages and archived/unselected pieces of visible pages, newest first then by address. */
export function binnedItems(pages: readonly BoardPage[]): BinnedItem[] {
  const out: BinnedItem[] = [];
  for (const page of pages) {
    const addr = pageAddress(page);
    if (page.state === 'idea_bin') {
      out.push({
        kind: 'page',
        address: addr,
        pageAddress: addr,
        title: page.title,
        area: page.area ?? null,
        maker: page.maker.agent,
        time: page.time,
        version: page.version,
        page,
      });
      continue;
    }
    for (const piece of page.pieces) {
      if (piece.state !== 'idea_bin') continue;
      out.push({
        kind: 'piece',
        address: pieceAddress(page, piece.name),
        pageAddress: addr,
        title: page.title,
        piece: piece.name,
        area: page.area ?? null,
        maker: page.maker.agent,
        time: page.time,
        version: page.version,
        page,
      });
    }
  }
  out.sort((a, b) => b.time - a.time || a.address.localeCompare(b.address));
  return out;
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
export function boardCounts(pages: readonly BoardPage[]): BoardCounts {
  let truth = 0;
  let draft = 0;
  let changed = 0;
  for (const page of pages) {
    if (page.state === 'idea_bin') continue;
    if (page.state === 'truth') truth++;
    else draft++;
    if (page.described_files_changed) changed++;
  }
  const bin = binnedItems(pages).length;
  return { truth, draft, changed, bin, visible: truth + draft, empty: pages.length === 0 };
}

/** Find the board page matching a qualified page address or one of its piece addresses. */
export function findBoardPage(pages: readonly BoardPage[], address: string): BoardPage | undefined {
  return pages.find((p) => pageAddress(p) === address)
    ?? pages.find((p) => p.pieces.some((piece) => pieceAddress(p, piece.name) === address));
}

/** Pieces addressable when reading a page: non-binned pieces on an active page, or all pieces on a binned page. */
export function addressablePieces(page: BoardPage): PagePiece[] {
  if (page.state === 'idea_bin') return page.pieces;
  return page.pieces.filter((p) => p.state !== 'idea_bin');
}
