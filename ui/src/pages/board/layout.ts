// The board's order: each area sorts its cards into buckets by state (Waiting on you, Being built, Built), newest
// first or in the order the person dragged them to, with the pages of one topic (a page shown on another with --on,
// and that page) side by side. Every card takes the next free spot of its bucket's flow, so no two cards overlap; an
// area the person moved as a whole starts its flow where he put it. The collision test is the workspace canvas's
// (ui/src/workspace/part-canvas.ts).
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { freeSpot, overlaps, type Box, type XY } from '../../workspace/part-canvas.ts';
import { BUCKETS, bucketOf, pageAddress, threadTargets, type BoardState, type Bucket } from './model.ts';

/** Kit tile nominal dimensions (kit.css `--kit-tile-w` = 264, thumbnail 165 + words 72). */
export const TILE_W = 264;
export const TILE_H = 237;
/** One note count (`.pb-byline`, --settings-row) fits between a face and the next row's gap. */
export const BYLINE_H = 36;
/** The board's dotted ground pitch (tokens.css `--sp5`). */
export const GRID = 24;
/** Cards stand 24 apart, a topic 48 apart from the cards beside it, rows of cards 48. */
export const CARD_GAP = 24;
export const GROUP_GAP = 48;
export const ROW_GAP = 48;
/** Buckets sharing a line stand 72 apart; lines of buckets 48. */
export const LINE_GAP_X = 72;
export const LINE_GAP_Y = 48;
/** A bucket heading's block: its 24 px line sits 12 px in, and 12 px above the cards. */
export const HEAD_H = 48;
export const HEAD_INSET = 12;
export const HEAD_W = 216;
/** A topic's name line above its cards (14 px of text and 10 px of air). */
export const TOPIC_H = 24;
const LINK_LINE = 20;
/** The fold of older built pages: small stills 120 wide, one key that says its outcome. */
export const MINI_W = 120;
export const MINI_H = 96;
export const MINI_STEP = 144;
export const FOLD_KEY_W = 144;
export const KEY_H = 24;
export const FOLD_GAP = 24;
/** Built keeps its two newest pages as cards. */
export const BUILT_CARDS = 2;
/** An area is at least four cards wide and grows toward a square as it fills. */
export const MIN_COLS = 4;
/** Padding around the cards of a named area region (HEAD leaves room for the area name above). */
export const AREA_PAD = 24;
export const AREA_HEAD = 48;
/** Spacing between area regions, and the width at which a row of areas wraps. */
export const AREA_GAP_X = 96;
export const AREA_GAP_Y = 72;
export const TILE_GAP_X = AREA_GAP_X;
const ROW_LIMIT = 3000;

/** Zoom threshold (with hysteresis) switching between full tiles and the zoomed-out board of stills. */
export const OVERVIEW_ENTER = 0.45;
export const OVERVIEW_LEAVE = 0.49;

export type DetailLevel = 'near' | 'overview';

export function nextDetailLevel(current: DetailLevel, zoom: number): DetailLevel {
  if (current === 'near') return zoom <= OVERVIEW_ENTER + 1e-9 ? 'overview' : 'near';
  return zoom >= OVERVIEW_LEAVE - 1e-9 ? 'near' : 'overview';
}

export interface TileSize {
  w: number;
  /** Visible card including any count. The reader floats outside this box. */
  h: number;
  /** Height without the count, when different. */
  faceH?: number;
}

export interface AreaRegion {
  name: string;
  box: Box;
  /** Where the area's flow of cards starts: the top-left of its first bucket. */
  origin: XY;
  truth: number;
  draft: number;
  changed: number;
  total: number;
}

export interface TopLevelRegion {
  address: string;
  title: string;
  state: 'draft' | 'truth';
  changed: boolean;
  box: Box;
}

/** A bucket's heading: its word and count, on a 24 px line. */
export interface BucketHead {
  area: string;
  bucket: Bucket;
  count: number;
  box: Box;
}

/** A topic's name above the first of its cards in a row. */
export interface TopicLabel {
  area: string;
  name: string;
  box: Box;
}

/** One bucket's cards in their order: the cards shown, item by item (a topic's pages together), then the folded. */
export interface BucketOrder {
  area: string;
  bucket: Bucket;
  items: { topic?: string; pages: string[] }[];
  folded: string[];
}

/** Built's older pages: folded, a row of small stills and the key that unfolds them; open, the key that folds them. */
export interface FoldRow {
  area: string;
  open: boolean;
  pages: string[];
  minis: { address: string; box: Box }[];
  key: Box;
}

export interface BoardLayout {
  positions: Map<string, XY>;
  boxes: Map<string, Box>;
  areas: AreaRegion[];
  topLevel: TopLevelRegion[];
  heads: BucketHead[];
  topics: TopicLabel[];
  folds: FoldRow[];
  /** Pages folded into a fold row: no card of their own. */
  folded: Set<string>;
  orders: BucketOrder[];
  bounds: Box;
  groups?: { personal?: Box; published: Box };
}

export type StoredPositions = Readonly<Record<string, XY>>;

export interface LayoutOptions {
  /** Keep a binned card's place this visit, without counting or ordering it. */
  vacant?: ReadonlySet<string>;
  /** Measurements of cards on the plane, before zoom. */
  sizes?: Readonly<Record<string, TileSize>>;
  /** Cards that name the page they are shown on in a line of their own, for the estimate. */
  links?: ReadonlySet<string>;
  /** Ranks that stand in for the pages' own: an order being dragged, or one the service has not confirmed yet. */
  ranks?: ReadonlyMap<string, number>;
  /** The state a leaving card had, so it dissolves in its own bucket. */
  priorStates?: ReadonlyMap<string, BoardState>;
  /** Areas whose older built pages are unfolded. */
  open?: ReadonlySet<string>;
}

const snapUp = (v: number) => Math.ceil(v / GRID - 1e-9) * GRID;
const union = (boxes: readonly Box[]): Box | null => {
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
};

/** Topics: within an area, a page shown on another page (`--on`) and that page belong together, transitively. The
 *  topic is named by the page the others are shown on. Pages linked by nothing are in no topic; names are never
 *  compared. Returns each topic member's address with its topic's root address. */
export function topicsOf(pages: readonly BoardPage[]): Map<string, string> {
  const targets = threadTargets(pages);
  const byAddr = new Map(pages.map((p) => [pageAddress(p), p]));
  const parent = (addr: string): string | undefined => {
    const page = byAddr.get(addr)!;
    if (!page.area) return undefined;
    for (const raw of page.threads) {
      const to = targets.get(raw);
      if (to && to !== addr && byAddr.get(to)?.area === page.area) return to;
    }
    return undefined;
  };
  const roots = new Map<string, string>();
  for (const addr of byAddr.keys()) {
    if (!byAddr.get(addr)!.area) continue;
    const seen: string[] = [];
    let at: string | undefined = addr;
    while (at !== undefined && !seen.includes(at)) {
      seen.push(at);
      at = parent(at);
    }
    // A cycle has no page the others are shown on: its least address names it.
    const root = at === undefined ? seen.at(-1)! : seen.slice(seen.indexOf(at)).sort()[0]!;
    roots.set(addr, root);
  }
  const size = new Map<string, number>();
  for (const root of roots.values()) size.set(root, (size.get(root) ?? 0) + 1);
  return new Map([...roots].filter(([, root]) => size.get(root)! > 1));
}

interface Item {
  topic?: string;
  pages: string[];
}

/** Cards of one bucket in order: newest first, a topic's pages together at the place of its newest. */
function itemsOf(addrs: readonly string[], topicOf: ReadonlyMap<string, string>): Item[] {
  const items: Item[] = [];
  const topics = new Map<string, Item>();
  for (const addr of addrs) {
    const topic = topicOf.get(addr);
    if (!topic) {
      items.push({ pages: [addr] });
      continue;
    }
    let item = topics.get(topic);
    if (!item) {
      item = { topic, pages: [] };
      topics.set(topic, item);
      items.push(item);
    }
    item.pages.push(addr);
  }
  return items;
}

interface BucketPlan {
  bucket: Bucket;
  count: number;
  items: Item[];
  fold?: { open: boolean; pages: string[] };
}

interface Flowed {
  cards: Map<string, Box>;
  heads: BucketHead[];
  topics: TopicLabel[];
  folds: FoldRow[];
  block: Box | null;
}

/** The widest a fold row may be: as many small stills as fit beside its key. */
function foldShown(count: number, limit: number) {
  return Math.max(0, Math.min(count, Math.floor((limit - FOLD_KEY_W) / MINI_STEP)));
}

/** Lay one bucket from the origin, at most limit wide. */
function flowBucket(
  area: string, plan: BucketPlan, origin: XY, limit: number, heading: boolean,
  sizeOf: (addr: string) => TileSize, topicName: (root: string) => string, vacant?: ReadonlySet<string>,
): Flowed {
  const out: Flowed = { cards: new Map(), heads: [], topics: [], folds: [], block: null };
  const parts: Box[] = [];
  let top = 0;
  if (heading) {
    const box = { x: origin.x, y: origin.y + top + HEAD_INSET, w: HEAD_W, h: GRID };
    out.heads.push({ area, bucket: plan.bucket, count: plan.count, box });
    parts.push(box);
    top += HEAD_H;
  }
  const off = plan.items.some((i) => i.topic) ? TOPIC_H : 0;
  let rowTop = top, x = 0, rowH = 0, used = false, any = false, lastTopic = false;
  const newRow = () => {
    rowTop = snapUp(rowTop + off + rowH + ROW_GAP);
    x = 0;
    rowH = 0;
    used = false;
    lastTopic = false;
  };
  for (const item of plan.items) {
    let labelRow = NaN;
    item.pages.forEach((addr, j) => {
      const size = sizeOf(addr);
      const gap = used ? (j === 0 && (item.topic || lastTopic) ? GROUP_GAP : CARD_GAP) : 0;
      if (used && x + gap + size.w > limit) newRow();
      else x += gap;
      const labelled = !!item.topic && labelRow !== rowTop;
      const box = { x: origin.x + x, y: origin.y + rowTop + off, w: size.w, h: size.h };
      // Only placement uses the full pitch. Dragging, drop slots and the area outline
      // use the actual card, which ends at the face until a count is present.
      const pitch = (size.faceH ?? size.h) + BYLINE_H;
      if (labelled) {
        const label = { x: box.x, y: origin.y + rowTop, w: size.w, h: TOPIC_H };
        parts.push(label);
        if (!vacant?.has(addr)) {
          out.topics.push({ area, name: topicName(item.topic!), box: label });
          labelRow = rowTop;
        }
      }
      out.cards.set(addr, box);
      parts.push({...box, h:pitch});
      lastTopic = !!item.topic;
      x += size.w;
      used = true;
      any = true;
      rowH = Math.max(rowH, pitch);
    });
  }
  if (plan.fold) {
    const { open, pages } = plan.fold;
    const y = any ? snapUp(rowTop + off + rowH + FOLD_GAP) : rowTop;
    const shown = open ? 0 : foldShown(pages.length, limit);
    const minis = pages.slice(0, shown).map((address, i) => ({
      address, box: { x: origin.x + i * MINI_STEP, y: origin.y + y, w: MINI_W, h: MINI_H },
    }));
    const key = { x: origin.x + shown * MINI_STEP, y: origin.y + y + (open ? 0 : GRID), w: FOLD_KEY_W - GRID, h: KEY_H };
    out.folds.push({ area, open, pages, minis, key });
    parts.push(...minis.map((m) => m.box), key);
  }
  out.block = union(parts);
  if (out.block) out.block = { x: origin.x, y: origin.y, w: out.block.x + out.block.w - origin.x, h: out.block.y + out.block.h - origin.y };
  return out;
}

interface Group {
  key: string;
  framed: boolean;
  pages: BoardPage[];
  vacant?: ReadonlySet<string>;
  /** Where the person moved the area as a whole. */
  marker?: XY;
}

/** Lay a group's buckets from `origin`: two buckets share a line when both fit in the area's width. */
function flowGroup(
  group: Group, origin: XY, sizeOf: (addr: string) => TileSize,
  bucketOfAddr: (addr: string) => Bucket, keyOf: (addr: string) => number, topicOf: ReadonlyMap<string, string>,
  open: ReadonlySet<string>,
): Flowed & { folded: string[]; orders: BucketOrder[]; outline: Box | null } {
  const newest = (a: string, b: string) => keyOf(b) - keyOf(a) || a.localeCompare(b);
  const topicName = (root: string) => root.slice(root.lastIndexOf('/') + 1);
  const plans: BucketPlan[] = [];
  const folded: string[] = [];
  const orders: BucketOrder[] = [];
  for (const bucket of BUCKETS) {
    const flow = group.pages.map(pageAddress).filter((a) => bucketOfAddr(a) === bucket).sort(newest);
    if (!flow.length) continue;
    const plan: BucketPlan = { bucket, count: flow.length, items: [] };
    if (bucket === 'built' && group.framed && flow.length > BUILT_CARDS) {
      const isOpen = open.has(group.key);
      const cards = isOpen ? flow : flow.slice(0, BUILT_CARDS);
      const older = flow.slice(BUILT_CARDS);
      plan.items = itemsOf(cards, topicOf);
      plan.fold = { open: isOpen, pages: older };
      if (!isOpen) folded.push(...older);
    } else {
      plan.items = itemsOf(flow, topicOf);
    }
    plans.push(plan);
    orders.push({ area: group.key, bucket, items: plan.items, folded: plan.fold && !plan.fold.open ? plan.fold.pages : [] });
  }
  const cards = group.pages.length - folded.length;
  const cols = Math.max(MIN_COLS, Math.ceil(Math.sqrt(cards)));
  const limit = cols * TILE_W + (cols - 1) * GROUP_GAP;
  const heading = group.framed && plans.length > 1;
  const out: Flowed & { folded: string[]; orders: BucketOrder[] } = { cards: new Map(), heads: [], topics: [], folds: [], block: null, folded, orders };
  let lineX = 0, lineY = 0, lineH = 0, lineUsed = false;
  for (const plan of plans) {
    const natural = flowBucket(group.key, plan, { x: 0, y: 0 }, limit, heading, sizeOf, topicName).block!;
    let bx = lineUsed ? lineX + LINE_GAP_X : 0;
    if (lineUsed && bx + natural.w > limit) {
      lineY = snapUp(lineY + lineH + LINE_GAP_Y);
      lineX = 0;
      lineH = 0;
      bx = 0;
    }
    const placed = flowBucket(group.key, plan, { x: origin.x + bx, y: origin.y + lineY }, limit - bx, heading,
      sizeOf, topicName, group.vacant);
    for (const [k, v] of placed.cards) out.cards.set(k, v);
    out.heads.push(...placed.heads);
    out.topics.push(...placed.topics);
    out.folds.push(...placed.folds);
    lineX = bx + placed.block!.w;
    lineH = Math.max(lineH, placed.block!.h);
    lineUsed = true;
  }
  const parts = [...out.cards.values(), ...out.heads.map((h) => h.box), ...out.topics.map((t) => t.box),
    ...out.folds.flatMap((f) => [f.key, ...f.minis.map((m) => m.box)])];
  // Keep the last line's unused count space outside the painted area, but inside
  // its collision bounds so a new note cannot push another area down the board.
  const outline = union(parts);
  out.block = outline && {...outline, h:origin.y + lineY + lineH - outline.y};
  return {...out, outline};
}

/** Lay out the board: areas in a row that wraps, each sorted into its buckets. An area moved as a whole stores one
 *  place, shared by its pages: the start of its flow. */
export function computeBoardLayout(
  pages: readonly BoardPage[],
  stored: StoredPositions = {},
  options: LayoutOptions = {},
): BoardLayout {
  const empty: BoardLayout = {
    positions: new Map(), boxes: new Map(), areas: [], topLevel: [], heads: [], topics: [], folds: [],
    folded: new Set(), orders: [], bounds: { x: 0, y: 0, w: 0, h: 0 },
  };
  if (!pages.length) return empty;
  const { sizes = {}, links, ranks, priorStates, open = new Set<string>(), vacant } = options;
  const byAddr = new Map(pages.map((p) => [pageAddress(p), p]));
  const sizeOf = (addr: string): TileSize => (Object.hasOwn(sizes, addr) ? sizes[addr] : undefined)
    ?? { w: TILE_W, h: TILE_H + (links?.has(addr) ? LINK_LINE : 0) };
  const stateOf = (addr: string): BoardState => {
    const page = byAddr.get(addr)!;
    return page.state === 'idea_bin' ? (priorStates?.get(addr) ?? 'draft') : page.state;
  };
  const bucketOfAddr = (addr: string) => bucketOf(stateOf(addr)) ?? 'wait';
  const keyOf = (addr: string) => ranks?.get(addr) ?? rankOf(byAddr.get(addr)!);
  const topicOf = topicsOf(pages);

  const groups = new Map<string, Group>();
  for (const page of pages) {
    const key = page.area ?? '';
    let group = groups.get(key);
    if (!group) {
      group = { key, framed: !!page.area, pages: [], vacant };
      groups.set(key, group);
    }
    group.pages.push(page);
  }
  for (const group of groups.values()) {
    if (!group.framed) continue;
    // The pages of a moved area share its place; the one most of them hold wins while a move is under way.
    const count = new Map<string, number>();
    const hasLive = group.pages.some(p => !vacant?.has(pageAddress(p)));
    for (const page of group.pages) {
      const addr = pageAddress(page), at = Object.hasOwn(stored, addr) ? stored[addr] : undefined;
      if (hasLive && vacant?.has(addr)) continue;
      if (at) count.set(at.x + ',' + at.y, (count.get(at.x + ',' + at.y) ?? 0) + 1);
    }
    const shared = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (shared) {
      const [x, y] = shared[0].split(',').map(Number);
      group.marker = { x: x!, y: y! };
    }
  }

  const positions = new Map<string, XY>();
  const boxes = new Map<string, Box>();
  const padOf = (g: Group) => (g.framed ? { l: AREA_PAD, t: AREA_HEAD, r: AREA_PAD, b: AREA_PAD } : { l: 0, t: 0, r: 0, b: 0 });
  const padded = (g: Group, b: Box): Box => {
    const p = padOf(g);
    return { x: b.x - p.l, y: b.y - p.t, w: b.w + p.l + p.r, h: b.h + p.t + p.b };
  };

  // Areas the person moved lay out first and never move; the rest follow in a row of areas, each at the nearest spot
  // clear of every region already there.
  const names = [...groups.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a.localeCompare(b)));
  const order = [...names.filter((k) => groups.get(k)!.marker), ...names.filter((k) => !groups.get(k)!.marker)];
  const regions = new Map<string, Box>();
  const taken: Box[] = [];
  const heads: BucketHead[] = [], topics: TopicLabel[] = [], folds: FoldRow[] = [], orders: BucketOrder[] = [];
  const folded = new Set<string>();
  const origins = new Map<string, XY>();
  let cursor = { x: 0, y: 0 }, rowBottom = 0;
  for (const key of order) {
    const g = groups.get(key)!, pad = padOf(g);
    const anchor = g.marker;
    let origin = anchor ?? { x: cursor.x + pad.l, y: cursor.y + pad.t };
    let flowed = flowGroup(g, origin, sizeOf, bucketOfAddr, keyOf, topicOf, open);
    for (let tries = 0; !anchor && flowed.block && tries < 12; tries++) {
      const region = padded(g, flowed.block);
      if (!taken.some((t) => overlaps(region, t, AREA_GAP_Y - 1))) break;
      const spot = freeSpot(region, taken, [], AREA_GAP_Y, GRID, region);
      origin = { x: origin.x + spot.x - region.x, y: origin.y + spot.y - region.y };
      flowed = flowGroup(g, origin, sizeOf, bucketOfAddr, keyOf, topicOf, open);
    }
    for (const [addr, box] of flowed.cards) {
      positions.set(addr, { x: box.x, y: box.y });
      boxes.set(addr, box);
    }
    flowed.folded.forEach((a) => folded.add(a));
    heads.push(...flowed.heads);
    topics.push(...flowed.topics);
    folds.push(...flowed.folds);
    orders.push(...flowed.orders);
    origins.set(key, origin);
    const region = flowed.block ? padded(g, flowed.block) : { x: origin.x - pad.l, y: origin.y - pad.t, w: TILE_W + pad.l + pad.r, h: pad.t + pad.b };
    taken.push(region);
    regions.set(key, flowed.outline ? padded(g, flowed.outline) : region);
    if (!anchor && flowed.block) {
      cursor = { x: region.x + region.w + AREA_GAP_X, y: cursor.y };
      rowBottom = Math.max(rowBottom, region.y + region.h);
      if (cursor.x > ROW_LIMIT) cursor = { x: 0, y: snapUp(rowBottom + AREA_GAP_Y) };
    }
  }

  const areas: AreaRegion[] = [];
  for (const name of names.filter((k) => k !== '')) {
    const g = groups.get(name)!;
    let truth = 0, draft = 0, changed = 0;
    for (const p of g.pages) {
      if (p.state === 'idea_bin' || vacant?.has(pageAddress(p))) continue;
      if (p.state === 'truth') truth++;
      else draft++;
      if (p.described_files_changed) changed++;
    }
    areas.push({ name, box: regions.get(name)!, origin: origins.get(name)!, truth, draft, changed, total: truth + draft });
  }

  // Reserve the geometry only. The visible counts, fold keys and drag orders must agree
  // with the live index, including when a whole topic or the last member of a bucket goes.
  if (vacant?.size) {
    const live = (name:string) => !vacant.has(name);
    for (const order of orders) {
      order.items = order.items.map(item => ({...item,pages:item.pages.filter(live)})).filter(item => item.pages.length);
      order.folded = order.folded.filter(live);
      const head = heads.find(h => h.area === order.area && h.bucket === order.bucket);
      if (head) head.count = order.items.reduce((n,item) => n + item.pages.length, order.folded.length);
    }
    for (const fold of folds) {
      fold.pages = fold.pages.filter(live);
      fold.minis = fold.minis.filter(mini => live(mini.address));
    }
    for (const name of vacant) {
      boxes.delete(name);
      positions.delete(name);
      folded.delete(name);
    }
  }

  const topLevel: TopLevelRegion[] = pages
    .filter((p) => !p.area && p.state !== 'idea_bin' && boxes.has(pageAddress(p)))
    .map((p) => ({
      address: pageAddress(p),
      title: p.title,
      state: p.state === 'truth' ? 'truth' : 'draft',
      changed: p.described_files_changed,
      box: boxes.get(pageAddress(p))!,
    }));

  const all = [...boxes.values(), ...areas.map((a) => a.box), ...heads.map((h) => h.box),
    ...folds.flatMap((f) => [f.key, ...f.minis.map((m) => m.box)])];
  return { positions, boxes, areas, topLevel, heads:heads.filter(h => h.count), topics,
    folds:folds.filter(f => f.pages.length), folded, orders, bounds: union(all) ?? empty.bounds };
}

/** Keep the personal camera coordinates, area placements and drag orders intact.
 * Repository copies never enter a personal bucket or participate in an edit. */
export function includePublished(layout: BoardLayout, copies: readonly BoardPage[], sizes: Record<string, TileSize>): BoardLayout {
  if (!copies.length) return layout;
  const frame = (b:Box) => ({x:b.x-17, y:b.y-45, w:b.w+34, h:b.h+62});
  const personal = layout.bounds.w ? frame(layout.bounds) : undefined;
  const x = personal ? personal.x + personal.w + 32 + 17 : 0;
  let left = x, y = layout.bounds.y, row = 0;
  const boxes = new Map(layout.boxes), positions = new Map(layout.positions);
  const added: Box[] = [];
  const cols = Math.max(2, Math.ceil(Math.sqrt(copies.length)));
  for (const [i, page] of [...copies].sort((a,b) => b.time - a.time).entries()) {
    if (i && i % cols === 0) { left = x; y += row + 16; row = 0; }
    const name = pageAddress(page);
    const {w,h} = sizes[name] ?? {w:TILE_W,h:224};
    const box = {x:left,y,w,h};
    boxes.set(name,box);
    positions.set(name,{x:left,y});
    added.push(box);
    left += w + 16;
    row = Math.max(row,h);
  }
  const published = frame(union(added)!);
  return {...layout, boxes, positions, groups:{personal,published}, bounds:personal ? union([personal,published])! : published};
}

/** The key a card sorts by in its bucket, highest first: the rank the person gave it by dragging, else its time. */
export const rankOf = (page: BoardPage) => page.rank ?? page.time;

/** The index retains an area's name while its last page is in the bin. Give it a plain
 * region at its former place if this window knew it, or in free space beside the board. */
export function includeEmptyAreas(layout: BoardLayout, names: readonly string[], pages: readonly BoardPage[],
  stored: StoredPositions): BoardLayout {
  const active = new Set(layout.areas.map(area => area.name));
  const missing = names.filter(name => !active.has(name));
  if (!missing.length) return layout;
  const areas = [...layout.areas];
  const occupied = [...areas.map(area => area.box), ...layout.topLevel.map(page => page.box)];
  let bounds = layout.bounds;
  for (const name of missing) {
    const former = pages.find(page => page.area === name && Object.hasOwn(stored,pageAddress(page)));
    const at = former && stored[pageAddress(former)];
    const want = {x:at ? at.x-AREA_PAD : bounds.x+bounds.w+(occupied.length ? AREA_GAP_X : 0),
      y:at ? at.y-AREA_HEAD : bounds.y, w:TILE_W+2*AREA_PAD, h:AREA_HEAD+AREA_PAD};
    const box = {...want,...freeSpot(want,occupied,[],AREA_PAD,GRID)};
    const left = occupied.length ? Math.min(bounds.x,box.x) : box.x;
    const top = occupied.length ? Math.min(bounds.y,box.y) : box.y;
    bounds = {x:left,y:top,w:Math.max(bounds.x+bounds.w,box.x+box.w)-left,
      h:Math.max(bounds.y+bounds.h,box.y+box.h)-top};
    occupied.push(box);
    areas.push({name,box,origin:{x:box.x+AREA_PAD,y:box.y+AREA_HEAD},truth:0,draft:0,changed:0,total:0});
  }
  return {...layout,areas,bounds};
}
