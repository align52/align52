// Pure search, ranking, highlight, and List-filtering logic for the project board.
// Zero DOM dependencies so Node unit tests run directly against it.
import type { BoardNote, BoardPage, PageState as WirePageState } from '../../../../core/proto/protocol.ts';
import { BUCKETS, boardNotes, bucketOf, makerLabel, pageAddress, pieceAddress, type BinnedItem } from './model.ts';
import { noteTitle } from './note-text.ts';

export type BoardStateWord = 'Draft' | 'Being built' | 'Built' | 'Idea bin';

export function boardStateWord(state: WirePageState): BoardStateWord {
  if (state === 'truth') return 'Built';
  if (state === 'chosen') return 'Being built';
  if (state === 'idea_bin') return 'Idea bin';
  return 'Draft';
}

export function stateSearchWords(state: WirePageState): string[] {
  if (state === 'truth') return ['built', 'truth'];
  if (state === 'chosen') return ['being built', 'chosen', 'draft'];
  if (state === 'idea_bin') return ['idea bin', 'bin', 'binned'];
  return ['draft', 'waiting on you'];
}

export function pageChangeTime(page: Pick<BoardPage, 'time' | 'touched'>): number {
  return page.touched ?? page.time;
}

export type PageFindHit = {
  kind: 'page';
  id: string;
  address: string;
  page: BoardPage;
  piece?: string;
  tier: number;
  time: number;
};

export type AreaFindHit = {
  kind: 'area';
  id: string;
  address: string;
  area: string;
  total: number;
  draft: number;
  tier: number;
  time: number;
};

export type NoteFindHit = {
  kind: 'note';
  id: string;
  address: string;
  note: BoardNote;
  /** Holding card address for a page or piece note; undefined for a project note. */
  holder?: string;
  excerpt: string;
  tier: number;
  time: number;
};

export type BinFindHit = {
  kind: 'bin';
  id: string;
  address: string;
  item: BinnedItem;
  tier: number;
  time: number;
};

export type FindHit = PageFindHit | AreaFindHit | NoteFindHit | BinFindHit;

export interface SearchInput {
  areas: readonly string[];
  pages: readonly BoardPage[];
  notes: readonly BoardNote[];
  bin: readonly BinnedItem[];
}

export interface SearchResult {
  query: string;
  recent: PageFindHit[];
  live: (PageFindHit | AreaFindHit | NoteFindHit)[];
  bin: BinFindHit[];
  tally: string;
}

const RECENT_LIMIT = 6;

function normalize(text: string): string {
  return text.trim().toLowerCase();
}

function tokenize(query: string): string[] {
  return normalize(query).split(/\s+/).filter(Boolean);
}

/** Collapse a note's text to one clean line for search excerpts and List rows. */
export function singleLineNote(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim().replace(/^(?:-\s+|\[[ xX]\]\s+)/, ''))
    .filter(Boolean);
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

/** Pick the first matching line (or title line) of a note so a match is visible in one line. */
export function noteExcerpt(text: string, query: string): string {
  const tokens = tokenize(query);
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim().replace(/^(?:-\s+|\[[ xX]\]\s+)/, ''))
    .filter(Boolean);
  if (!lines.length) return '';
  if (tokens.length) {
    const hit = lines.find((line) => {
      const lower = line.toLowerCase();
      return tokens.some((tok) => lower.includes(tok));
    });
    if (hit) return hit;
  }
  return noteTitle(text) || lines[0]!;
}

/** Rank tiers (lower is better):
 *  0: exact address, page name, area name, or live piece name
 *  1: prefix of page name, area name, piece name, or qualified address (when query has "/" or page has no area)
 *  2: substring in page name, piece name, or area name
 *  3: title match
 *  4: note text match
 *  5: page metadata match (area, maker, state, or multi-token cross-field match)
 *  6: note metadata match (note maker or cross-field match)
 */
function rankPage(page: BoardPage, q: string, tokens: readonly string[]): { tier: number; piece?: string } | null {
  const address = pageAddress(page).toLowerCase();
  const name = page.name.toLowerCase();
  const area = (page.area ?? '').toLowerCase();
  const title = page.title.toLowerCase();
  const makerId = page.maker.agent.toLowerCase();
  const maker = makerLabel(page.maker.agent).toLowerCase();
  const copy = page.publication;
  const states = copy?.foreign ? ['read only'] : stateSearchWords(page.state);
  if (copy) states.push('published', copy.publisher.toLowerCase(), copy.path.toLowerCase());
  const pieces = page.pieces
    .filter((p) => p.state !== 'idea_bin')
    .map((p) => ({ raw: p.name, name: p.name.toLowerCase(), addr: pieceAddress(page, p.name).toLowerCase() }));

  // Check single phrase matches first for sharp priority.
  if (address === q || name === q) return { tier: 0 };
  const exactPiece = pieces.find((p) => p.name === q || p.addr === q);
  if (exactPiece) return { tier: 0, piece: exactPiece.raw };

  const slashOrBare = q.includes('/') || !area;
  if (name.startsWith(q) || (slashOrBare && address.startsWith(q))) return { tier: 1 };
  const prefixPiece = pieces.find((p) => p.name.startsWith(q) || (q.includes('/') && p.addr.startsWith(q)));
  if (prefixPiece) return { tier: 1, piece: prefixPiece.raw };

  if (name.includes(q) || (q.includes('/') && address.includes(q))) return { tier: 2 };
  const subPiece = pieces.find((p) => p.name.includes(q) || (q.includes('/') && p.addr.includes(q)));
  if (subPiece) return { tier: 2, piece: subPiece.raw };

  if (title.includes(q)) return { tier: 3 };

  // Metadata single-phrase checks: area, maker, state.
  if (
    (area && area.includes(q)) ||
    makerId.includes(q) ||
    maker.includes(q) ||
    states.some((word) => word.includes(q))
  ) {
    return { tier: 5 };
  }

  // Multi-token fallback: every token must match at least one searchable field.
  if (tokens.length > 1) {
    const fields = [address, name, area, title, makerId, maker, ...states, ...pieces.flatMap((p) => [p.name, p.addr])];
    if (tokens.every((tok) => fields.some((field) => field.includes(tok)))) {
      if (tokens.every((tok) => title.includes(tok) || name.includes(tok))) return { tier: 3 };
      return { tier: 5 };
    }
  }
  return null;
}

function rankArea(area: string, q: string, tokens: readonly string[]): number | null {
  const lower = area.toLowerCase();
  if (lower === q) return 0;
  if (lower.startsWith(q)) return 1;
  if (lower.includes(q)) return 2;
  if (tokens.length > 1 && tokens.every((tok) => lower.includes(tok))) return 2;
  return null;
}

function rankNote(note: BoardNote, holder: string | undefined, q: string, tokens: readonly string[]): number | null {
  const text = singleLineNote(note.text).toLowerCase();
  const makerId = note.maker.agent.toLowerCase();
  const maker = makerLabel(note.maker.agent).toLowerCase();
  if (text.includes(q)) return 4;
  if (tokens.length > 1 && tokens.every((tok) => text.includes(tok))) return 4;
  if (makerId.includes(q) || maker.includes(q)) return 6;
  const holderLower = (holder ?? 'project').toLowerCase();
  if (tokens.length > 1) {
    const fields = [text, makerId, maker, holderLower];
    if (tokens.every((tok) => fields.some((field) => field.includes(tok)))) return 6;
  }
  return null;
}

function rankBinItem(item: BinnedItem, q: string, tokens: readonly string[]): number | null {
  const address = item.address.toLowerCase();
  const pageName = (item.page?.name ?? item.address.split('/').at(-1) ?? '').toLowerCase();
  const piece = (item.piece ?? '').toLowerCase();
  const area = (item.area ?? '').toLowerCase();
  const title = item.title.toLowerCase();
  const noteText = item.note ? singleLineNote(item.note.text).toLowerCase() : '';
  const makerId = item.maker.toLowerCase();
  const maker = makerLabel(item.maker).toLowerCase();
  const states = stateSearchWords('idea_bin');
  const reason = (item.binnedReason ?? '').toLowerCase();

  if (item.kind !== 'note') {
    if (address === q || pageName === q || (piece && piece === q)) return 0;
    const slashOrBare = q.includes('/') || !area;
    if (pageName.startsWith(q) || (piece && piece.startsWith(q)) || (slashOrBare && address.startsWith(q))) return 1;
    if (pageName.includes(q) || (piece && piece.includes(q)) || (q.includes('/') && address.includes(q))) return 2;
    if (title.includes(q)) return 3;
  } else {
    if (noteText.includes(q)) return 4;
  }

  if (
    (area && area.includes(q)) ||
    makerId.includes(q) ||
    maker.includes(q) ||
    states.some((word) => word.includes(q)) ||
    (reason && reason.includes(q))
  ) {
    return 5;
  }

  if (tokens.length > 1) {
    const fields = [address, pageName, piece, area, title, noteText, makerId, maker, ...states, reason].filter(Boolean);
    if (tokens.every((tok) => fields.some((field) => field.includes(tok)))) {
      if (item.kind === 'note' && tokens.every((tok) => noteText.includes(tok))) return 4;
      if (item.kind !== 'note' && tokens.every((tok) => title.includes(tok) || pageName.includes(tok))) return 3;
      return 5;
    }
  }
  return null;
}

function compareHits(a: FindHit, b: FindHit): number {
  return (
    a.tier - b.tier ||
    b.time - a.time ||
    a.address.localeCompare(b.address) ||
    a.id.localeCompare(b.id)
  );
}

/** Search live pages, areas, live notes, and Idea bin entries in the spec's exact rank and tie order. */
export function searchBoard(query: string, input: SearchInput): SearchResult {
  const q = normalize(query);
  const tokens = tokenize(query);
  const livePages = input.pages.filter((p) => p.state !== 'idea_bin');

  const recent: PageFindHit[] = [...livePages]
    .sort((a, b) => pageChangeTime(b) - pageChangeTime(a) || pageAddress(a).localeCompare(pageAddress(b)))
    .slice(0, RECENT_LIMIT)
    .map((page) => {
      const address = pageAddress(page);
      return { kind: 'page', id: 'page:' + address, address, page, tier: 0, time: pageChangeTime(page) };
    });

  if (!q) {
    return { query, recent, live: [], bin: [], tally: '' };
  }

  const live: (PageFindHit | AreaFindHit | NoteFindHit)[] = [];

  // 1. Live pages
  for (const page of livePages) {
    const matched = rankPage(page, q, tokens);
    if (!matched) continue;
    const address = pageAddress(page);
    live.push({
      kind: 'page',
      id: 'page:' + address,
      address,
      page,
      piece: matched.piece,
      tier: matched.tier,
      time: pageChangeTime(page),
    });
  }

  // 2. Areas (every named area on the board)
  const areaNames = new Set<string>(input.areas.filter(Boolean));
  for (const page of livePages) if (page.area) areaNames.add(page.area);
  for (const area of areaNames) {
    const tier = rankArea(area, q, tokens);
    if (tier === null) continue;
    const members = livePages.filter((p) => p.area === area);
    if (!members.length && !input.areas.includes(area)) continue;
    let draft = 0;
    let latest = 0;
    for (const p of members) {
      if (p.state !== 'truth') draft++;
      latest = Math.max(latest, pageChangeTime(p));
    }
    live.push({
      kind: 'area',
      id: 'area:' + area,
      address: area,
      area,
      total: members.length,
      draft,
      tier,
      time: latest,
    });
  }

  // 3. Live notes (card notes and project notes)
  const held = boardNotes(input.notes, input.pages);
  for (const [holder, notes] of held.cards) {
    for (const note of notes) {
      const tier = rankNote(note, holder, q, tokens);
      if (tier === null) continue;
      live.push({
        kind: 'note',
        id: 'note:' + note.id,
        address: holder,
        note,
        holder,
        excerpt: noteExcerpt(note.text, query),
        tier,
        time: note.time,
      });
    }
  }
  for (const note of held.project) {
    const tier = rankNote(note, undefined, q, tokens);
    if (tier === null) continue;
    live.push({
      kind: 'note',
      id: 'note:' + note.id,
      address: 'Project',
      note,
      holder: undefined,
      excerpt: noteExcerpt(note.text, query),
      tier,
      time: note.time,
    });
  }

  // 4. Idea bin entries (kept separate and folded last)
  const bin: BinFindHit[] = [];
  for (const item of input.bin) {
    const tier = rankBinItem(item, q, tokens);
    if (tier === null) continue;
    bin.push({
      kind: 'bin',
      id: 'bin:' + item.address,
      address: item.address,
      item,
      tier,
      time: item.time,
    });
  }

  live.sort(compareHits);
  bin.sort(compareHits);

  let tally: string;
  if (live.length === 0 && bin.length === 0) tally = '0 hits';
  else if (live.length === 1 && live[0]!.kind === 'area' && bin.length === 0) tally = '1 area';
  else if (live.length > 0) tally = `${live.length} live`;
  else tally = `${bin.length} in bin`;

  return { query, recent, live, bin, tally };
}

/** Order pages inside one List area: Waiting on you (draft) -> Being built (chosen) -> Built (truth),
 *  newest/rank first within each state, then address. */
export function sortAreaPages(pages: readonly BoardPage[]): BoardPage[] {
  const bucketRank = (p: BoardPage) => {
    const b = bucketOf(p.state);
    return b ? BUCKETS.indexOf(b) : 3;
  };
  return [...pages].sort((a, b) => {
    return (
      bucketRank(a) - bucketRank(b) ||
      (b.rank ?? b.time) - (a.rank ?? a.time) ||
      pageAddress(a).localeCompare(pageAddress(b))
    );
  });
}

export interface ListAreaGroup {
  /** Area name, or empty string "" for the "No area" group after named areas. */
  key: string;
  label: string;
  pages: BoardPage[];
  /** Pages whose notes matched the active filter (so their notes unfold automatically). */
  matchedNotes: Map<string, BoardNote[]>;
}

export interface FilteredList {
  filtering: boolean;
  areas: ListAreaGroup[];
  projectNotes: BoardNote[];
  bin: BinFindHit[];
  tally: string;
  empty: boolean;
}

/** Build the Continuous Outline List groups, either unfiltered or filtered in place by `query`. */
export function buildListGroups(query: string, input: SearchInput): FilteredList {
  const livePages = input.pages.filter((p) => p.state !== 'idea_bin');
  const held = boardNotes(input.notes, input.pages);
  const q = normalize(query);
  const shared = livePages.some(p => p.publication?.foreign);
  const group = (p: BoardPage) => p.publication?.foreign ? 'published:' : p.area ?? '';
  const label = (key:string) => key === 'published:' ? 'Published' : key || (shared ? 'My pages' : 'No area');

  if (!q) {
    const byArea = new Map<string, BoardPage[]>();
    for (const page of livePages) {
      const key = group(page);
      const list = byArea.get(key) ?? [];
      list.push(page);
      byArea.set(key, list);
    }
    const named = [...byArea.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
    const keys = [...named.filter(k => k !== 'published:'), ...['','published:'].filter(k => byArea.has(k))];
    const areas: ListAreaGroup[] = keys.map((key) => ({
      key,
      label: label(key),
      pages: sortAreaPages(byArea.get(key)!),
      matchedNotes: new Map(),
    }));
    return { filtering: false, areas, projectNotes: [], bin: [], tally: '', empty: false };
  }

  const result = searchBoard(query, input);
  const matchedPageAddrs = new Map<string, number>();
  const matchedAreas = new Set<string>();
  const matchedCardNotes = new Map<string, BoardNote[]>();
  const projectNotes: BoardNote[] = [];

  for (const hit of result.live) {
    if (hit.kind === 'page') {
      matchedPageAddrs.set(hit.address, hit.tier);
    } else if (hit.kind === 'area') {
      matchedAreas.add(hit.area);
    } else if (hit.kind === 'note') {
      if (hit.holder) {
        const list = matchedCardNotes.get(hit.holder) ?? [];
        list.push(hit.note);
        matchedCardNotes.set(hit.holder, list);
      } else {
        projectNotes.push(hit.note);
      }
    }
  }

  // Group all matching live pages (direct page match, note-holder match, or member of a matched area).
  const byArea = new Map<string, BoardPage[]>();
  for (const page of livePages) {
    const addr = pageAddress(page);
    const areaKey = group(page);
    if (!matchedPageAddrs.has(addr) && !matchedCardNotes.has(addr) && !(page.area && matchedAreas.has(page.area))) {
      continue;
    }
    const list = byArea.get(areaKey) ?? [];
    list.push(page);
    byArea.set(areaKey, list);
  }

  // Sort pages within each filtered area: best match tier first, then natural board order.
  const named = [...byArea.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  const keys = [...named.filter(k => k !== 'published:'), ...['','published:'].filter(k => byArea.has(k))];
  const areas: ListAreaGroup[] = keys.map((key) => {
    const pages = sortAreaPages(byArea.get(key)!).sort((a, b) => {
      const ta = matchedPageAddrs.get(pageAddress(a)) ?? (matchedCardNotes.has(pageAddress(a)) ? 4 : 5);
      const tb = matchedPageAddrs.get(pageAddress(b)) ?? (matchedCardNotes.has(pageAddress(b)) ? 4 : 5);
      return ta - tb;
    });
    const matchedNotes = new Map<string, BoardNote[]>();
    for (const p of pages) {
      const addr = pageAddress(p);
      const notes = matchedCardNotes.get(addr);
      if (notes?.length) matchedNotes.set(addr, notes);
      else if (held.cards.has(addr)) {
        // Keep note map empty unless a note specifically matched.
      }
    }
    return { key, label: label(key), pages, matchedNotes };
  });

  const empty = areas.length === 0 && projectNotes.length === 0 && result.bin.length === 0;
  return { filtering: true, areas, projectNotes, bin: result.bin, tally: result.tally, empty };
}

/** Split `text` into non-overlapping spans marking every case-insensitive match of the query tokens. */
export function highlightMatches(text: string, query: string): { text: string; hit: boolean }[] {
  const tokens = tokenize(query).sort((a, b) => b.length - a.length);
  if (!text || !tokens.length) return text ? [{ text, hit: false }] : [];
  const lower = text.toLowerCase();
  const spans: [number, number][] = [];
  for (const tok of tokens) {
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(tok, from);
      if (idx < 0) break;
      spans.push([idx, idx + tok.length]);
      from = idx + tok.length;
    }
  }
  if (!spans.length) return [{ text, hit: false }];
  spans.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of spans) {
    const prev = merged.at(-1);
    if (prev && start <= prev[1]) prev[1] = Math.max(prev[1], end);
    else merged.push([start, end]);
  }
  const out: { text: string; hit: boolean }[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) out.push({ text: text.slice(cursor, start), hit: false });
    out.push({ text: text.slice(start, end), hit: true });
    cursor = end;
  }
  if (cursor < text.length) out.push({ text: text.slice(cursor), hit: false });
  return out;
}

export interface SlashShortcutContext {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  isComposing: boolean;
  inEditable: boolean;
  inTerminal: boolean;
  inDialogOrPopover: boolean;
  inStatistics: boolean;
  inLocalTab: boolean;
  writingNote: boolean;
  boardEmpty: boolean;
  insideBoard: boolean;
}

/** True only when pressing "/" should open board search. */
export function shouldOpenBoardSearch(ctx: SlashShortcutContext): boolean {
  if (ctx.key !== '/') return false;
  if (ctx.metaKey || ctx.ctrlKey || ctx.altKey) return false;
  if (ctx.repeat || ctx.defaultPrevented || ctx.isComposing) return false;
  if (!ctx.insideBoard || ctx.boardEmpty) return false;
  if (ctx.inEditable || ctx.inTerminal || ctx.inDialogOrPopover) return false;
  if (ctx.inStatistics || ctx.inLocalTab || ctx.writingNote) return false;
  return true;
}
