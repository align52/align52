// Placement of pages, area regions, page threads, and zoomed-out area thread bundles.
// Reuses the workspace canvas collision, free-spot and grid-snap primitives from ui/src/workspace/part-canvas.ts.
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import type { ThreadKind } from '../../kit/threads.tsx';
import { freeSpot, overlaps, snapPoint, type Box, type XY } from '../../workspace/part-canvas.ts';
import { pageAddress, threadTargets } from './model.ts';

/** Kit tile nominal dimensions (kit.css `--kit-tile-w` = 264, thumbnail 165 + words 72). */
export const TILE_W = 264;
export const TILE_H = 237;
/** The board's dotted ground pitch (tokens.css `--sp5`). */
export const GRID = 24;
/** Spacing between tiles inside an area (multiples of GRID; horizontal gap matches kit gallery). */
export const TILE_GAP_X = 96;
export const TILE_GAP_Y = 48;
/** Padding around tiles inside a named area region (HEAD leaves room for the area name above the first row). */
export const AREA_PAD = 24;
export const AREA_HEAD = 48;
/** Spacing between distinct area regions (and top-level pages). */
export const AREA_GAP_X = 96;
export const AREA_GAP_Y = 72;
/** Perpendicular offset separating bidirectional area bundles (`A -> B` and `B -> A`). */
const BUNDLE_SHIFT = 14;

/** Zoom threshold (with hysteresis) switching between full tiles and plain zoomed-out area regions. */
export const OVERVIEW_ENTER = 0.45;
export const OVERVIEW_LEAVE = 0.49;

export type DetailLevel = 'near' | 'overview';

export function nextDetailLevel(current: DetailLevel, zoom: number): DetailLevel {
  if (current === 'near') return zoom <= OVERVIEW_ENTER + 1e-9 ? 'overview' : 'near';
  return zoom >= OVERVIEW_LEAVE - 1e-9 ? 'near' : 'overview';
}

export interface TileSize {
  w: number;
  h: number;
}

export interface AreaRegion {
  name: string;
  box: Box;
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

export interface PageThread {
  key: string;
  from: string;
  to: string;
  fromBox: Box;
  toBox: Box;
  kind: ThreadKind;
  crossArea: boolean;
}

export interface AreaThreadBundle {
  key: string;
  fromId: string;
  toId: string;
  from: Box;
  to: Box;
  count: number;
  truthCount: number;
  draftCount: number;
  kind: ThreadKind;
}

export interface BoardLayout {
  positions: Map<string, XY>;
  boxes: Map<string, Box>;
  areas: AreaRegion[];
  topLevel: TopLevelRegion[];
  threads: PageThread[];
  bundles: AreaThreadBundle[];
  bounds: Box;
}

export type StoredPositions = Readonly<Record<string, XY>>;

/** Compute dependency depth within a subset of pages (cycles broken safely). */
function localDepths(
  addresses: readonly string[],
  targetsOf: (addr: string) => readonly string[],
): Map<string, number> {
  const member = new Set(addresses);
  const memo = new Map<string, number>();
  const visiting = new Set<string>();
  const depth = (addr: string): number => {
    const cached = memo.get(addr);
    if (cached !== undefined) return cached;
    if (visiting.has(addr)) return 0;
    visiting.add(addr);
    let best = 0;
    for (const t of targetsOf(addr)) {
      if (member.has(t) && t !== addr) best = Math.max(best, depth(t) + 1);
    }
    visiting.delete(addr);
    memo.set(addr, best);
    return best;
  };
  for (const addr of addresses) depth(addr);
  return memo;
}

/** Pick the nearest grid-aligned spot next to `anchor` that stays clear of `taken`. */
function placeNextTo(
  anchor: Box,
  size: TileSize,
  taken: readonly Box[],
  minY = -Infinity,
  toward?: XY,
): XY {
  const candidates: XY[] = [
    { x: anchor.x + anchor.w + TILE_GAP_X, y: anchor.y },
    { x: anchor.x + anchor.w + TILE_GAP_X, y: anchor.y + anchor.h + TILE_GAP_Y },
    { x: anchor.x, y: anchor.y + anchor.h + TILE_GAP_Y },
    { x: anchor.x + anchor.w + TILE_GAP_X, y: anchor.y - size.h - TILE_GAP_Y },
    { x: anchor.x - size.w - TILE_GAP_X, y: anchor.y },
  ];
  if (toward) candidates.sort((a,b) =>
    Math.hypot(a.x-toward.x, a.y-toward.y) - Math.hypot(b.x-toward.x,b.y-toward.y));
  const pad = TILE_GAP_Y - 1;
  for (const c of candidates) {
    const snapped = snapPoint(c, GRID);
    if (snapped.y < minY) continue;
    const box: Box = { x: snapped.x, y: snapped.y, w: size.w, h: size.h };
    if (!taken.some((t) => overlaps(box, t, pad))) return snapped;
  }
  const want: Box = {
    x: snapPoint({ x: anchor.x + anchor.w + TILE_GAP_X, y: Math.max(minY, anchor.y) }, GRID).x,
    y: snapPoint({ x: anchor.x, y: Math.max(minY, anchor.y) }, GRID).y,
    w: size.w,
    h: size.h,
  };
  return snapPoint(freeSpot(want, [...taken], [], TILE_GAP_Y, GRID, want), GRID);
}

/** Compute local `(0, 0)`-based coordinates for a group of pages (one area, or top-level pages). */
function layoutGroupLocally(
  pages: readonly BoardPage[],
  targetsOf: (addr: string) => readonly string[],
  sizeOf: (addr: string) => TileSize,
): Map<string, XY> {
  const byAddr = new Map(pages.map((p) => [pageAddress(p), p]));
  const addrs = [...byAddr.keys()];
  const depths = localDepths(addrs, targetsOf);
  const member = new Set(addrs);

  const ordered = [...addrs].sort((a, b) => {
    const da = depths.get(a) ?? 0;
    const db = depths.get(b) ?? 0;
    if (da !== db) return da - db;
    const pa = byAddr.get(a)!;
    const pb = byAddr.get(b)!;
    return pa.time - pb.time || a.localeCompare(b);
  });

  const roots = ordered.filter((a) => (depths.get(a) ?? 0) === 0);
  const hasChains = ordered.some((a) => (depths.get(a) ?? 0) > 0);
  // Standalone areas with no internal chains wrap into a balanced grid instead of one tall strip.
  const rootCols = !hasChains && roots.length >= 4 ? Math.ceil(Math.sqrt(roots.length)) : 1;

  const placed = new Map<string, XY>();
  const boxes: Box[] = [];
  let rootIndex = 0;

  for (const addr of ordered) {
    const size = sizeOf(addr);
    const parent = targetsOf(addr).find((t) => member.has(t) && placed.has(t));
    let at: XY;
    if (parent) {
      const pPos = placed.get(parent)!;
      const pSize = sizeOf(parent);
      at = placeNextTo({ x: pPos.x, y: pPos.y, w: pSize.w, h: pSize.h }, size, boxes, 0);
    } else {
      const col = rootIndex % rootCols;
      const row = Math.floor(rootIndex / rootCols);
      rootIndex++;
      const want: Box = {
        x: col * (TILE_W + TILE_GAP_X),
        y: row * (TILE_H + TILE_GAP_Y),
        w: size.w,
        h: size.h,
      };
      at = boxes.some((b) => overlaps(want, b, TILE_GAP_Y - 1))
        ? snapPoint(freeSpot(want, boxes, [], TILE_GAP_Y, GRID, want), GRID)
        : { x: want.x, y: want.y };
    }
    placed.set(addr, at);
    boxes.push({ x: at.x, y: at.y, w: size.w, h: size.h });
  }

  const minX = Math.min(...[...placed.values()].map((p) => p.x));
  const minY = Math.min(...[...placed.values()].map((p) => p.y));
  if (minX !== 0 || minY !== 0) {
    for (const [k, p] of placed) placed.set(k, { x: p.x - minX, y: p.y - minY });
  }
  return placed;
}

function boxOfPoints(addrs: readonly string[], at: ReadonlyMap<string, XY>, sizeOf: (addr: string) => TileSize): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const addr of addrs) {
    const p = at.get(addr)!;
    const s = sizeOf(addr);
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x + s.w);
    maxY = Math.max(maxY, p.y + s.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Shift a pair of boxes slightly perpendicular to their centre-to-centre line so opposing bundles stay distinct. */
function shiftPerpendicular(from: Box, to: Box, amount: number): { from: Box; to: Box } {
  if (!amount) return { from, to };
  const dx = to.x + to.w / 2 - (from.x + from.w / 2);
  const dy = to.y + to.h / 2 - (from.y + from.h / 2);
  const len = Math.hypot(dx, dy) || 1;
  const nx = Math.round((-dy / len) * amount);
  const ny = Math.round((dx / len) * amount);
  return {
    from: { ...from, x: from.x + nx, y: from.y + ny },
    to: { ...to, x: to.x + nx, y: to.y + ny },
  };
}

/** Bundle cross-area (and top-level) page threads into one thread per ordered `(from, to)` region pair. */
export function bundleAreaThreads(
  threads: readonly PageThread[],
  areaOf: ReadonlyMap<string, string | null>,
  areaBoxes: ReadonlyMap<string, Box>,
  pageBoxes: ReadonlyMap<string, Box>,
): AreaThreadBundle[] {
  const grouped = new Map<string, { fromId: string; toId: string; truthCount: number; draftCount: number }>();
  const nodeId = (addr: string) => {
    const area = areaOf.get(addr);
    return area ? `area:${area}` : `page:${addr}`;
  };
  const nodeBox = (id: string) => (id.startsWith('area:') ? areaBoxes.get(id.slice(5)) : pageBoxes.get(id.slice(5)));

  for (const t of threads) {
    const fromId = nodeId(t.from);
    const toId = nodeId(t.to);
    if (fromId === toId) continue;
    const key = `${fromId}->${toId}`;
    let entry = grouped.get(key);
    if (!entry) {
      entry = { fromId, toId, truthCount: 0, draftCount: 0 };
      grouped.set(key, entry);
    }
    if (t.kind === 'draft') entry.draftCount++;
    else entry.truthCount++;
  }

  const out: AreaThreadBundle[] = [];
  for (const [key, entry] of grouped) {
    const rawFrom = nodeBox(entry.fromId);
    const rawTo = nodeBox(entry.toId);
    if (!rawFrom || !rawTo) continue;
    const reciprocal = grouped.has(`${entry.toId}->${entry.fromId}`);
    const shifted = reciprocal ? shiftPerpendicular(rawFrom, rawTo, BUNDLE_SHIFT) : { from: rawFrom, to: rawTo };
    out.push({
      key,
      fromId: entry.fromId,
      toId: entry.toId,
      from: shifted.from,
      to: shifted.to,
      count: entry.truthCount + entry.draftCount,
      truthCount: entry.truthCount,
      draftCount: entry.draftCount,
      kind: entry.truthCount > 0 ? 'builds-on' : 'draft',
    });
  }
  out.sort((a, b) => a.key.localeCompare(b.key));
  return out;
}

/** Lay out visible (and currently dissolving) pages, their area regions, threads, and zoomed-out bundles.
 *  Stored positions are preserved verbatim; newly arriving pages are placed next to what they build on inside
 *  their area, clear of all existing tiles using the workspace's `overlaps` and `freeSpot`. */
export function computeBoardLayout(
  pages: readonly BoardPage[],
  stored: StoredPositions = {},
  sizes: Readonly<Record<string, TileSize>> = {},
  priorStates?: ReadonlyMap<string, 'draft' | 'truth'>,
): BoardLayout {
  if (!pages.length) {
    return {
      positions: new Map(),
      boxes: new Map(),
      areas: [],
      topLevel: [],
      threads: [],
      bundles: [],
      bounds: { x: 0, y: 0, w: 0, h: 0 },
    };
  }

  const sizeOf = (addr: string): TileSize => (Object.hasOwn(sizes, addr) ? sizes[addr] : undefined) ?? { w: TILE_W, h: TILE_H };
  const destinations = threadTargets(pages);
  const areaOf = new Map<string, string | null>();
  const resolvedTargets = new Map<string, string[]>();

  for (const page of pages) {
    const addr = pageAddress(page);
    areaOf.set(addr, page.area ?? null);
    const seen = new Set<string>();
    const list: string[] = [];
    for (const raw of page.threads) {
      const target = destinations.get(raw);
      if (target && target !== addr && !seen.has(target)) {
        seen.add(target);
        list.push(target);
      }
    }
    resolvedTargets.set(addr, list);
  }
  const targetsOf = (addr: string) => resolvedTargets.get(addr) ?? [];

  // Area names are single segments. A leading slash gives each ungrouped page
  // its own layout group without creating a visible frame.
  const groupOf = (address: string) => areaOf.get(address) ?? '/' + address;
  const isArea = (group: string) => !group.startsWith('/');
  const groups = new Map<string, BoardPage[]>();
  for (const page of pages) {
    const key = groupOf(pageAddress(page));
    const list = groups.get(key) ?? [];
    list.push(page);
    groups.set(key, list);
  }

  const groupKeys = [...groups.keys()];
  const groupTargets = new Map<string, string[]>();
  for (const key of groupKeys) {
    const deps = new Set<string>();
    for (const p of groups.get(key)!) {
      for (const t of targetsOf(pageAddress(p))) {
        const targetGroup = groupOf(t);
        if (targetGroup !== key) deps.add(targetGroup);
      }
    }
    groupTargets.set(key, [...deps]);
  }
  // Place an area next to its first cross-area dependency. Secondary cross-links
  // connect its neighbours without pushing every area into one long row.
  const groupDepth = localDepths(groupKeys, (g) => (groupTargets.get(g) ?? []).slice(0, 1));
  groupKeys.sort((a, b) => {
    const da = groupDepth.get(a) ?? 0;
    const db = groupDepth.get(b) ?? 0;
    if (da !== db) return da - db;
    if (isArea(a) !== isArea(b)) return isArea(a) ? 1 : -1;
    return a.localeCompare(b);
  });

  const positions = new Map<string, XY>();
  const allPlacedBoxes: Box[] = [];
  const fixedGroupBoxes: Box[] = [];

  for (const page of pages) {
    const addr = pageAddress(page);
    const saved = Object.hasOwn(stored, addr) && stored[addr];
    if (saved) {
      positions.set(addr, { x: saved.x, y: saved.y });
      const s = sizeOf(addr);
      allPlacedBoxes.push({ x: saved.x, y: saved.y, w: s.w, h: s.h });
    }
  }

  for (const key of groupKeys) {
    const placedAddrs = groups.get(key)!.map(pageAddress).filter((a) => positions.has(a));
    if (!placedAddrs.length) continue;
    const raw = boxOfPoints(placedAddrs, positions, sizeOf);
    fixedGroupBoxes.push(
      isArea(key)
        ? { x: raw.x - AREA_PAD, y: raw.y - AREA_HEAD, w: raw.w + AREA_PAD * 2, h: raw.h + AREA_HEAD + AREA_PAD }
        : raw,
    );
  }

  const hasAnyStored = fixedGroupBoxes.length > 0;
  const unstoredGroups = groupKeys.filter((k) => groups.get(k)!.every((p) => !positions.has(pageAddress(p))));

  if (!hasAnyStored) {
    const columns = new Map<number, string[]>();
    for (const key of unstoredGroups) {
      const d = groupDepth.get(key) ?? 0;
      const list = columns.get(d) ?? [];
      list.push(key);
      columns.set(d, list);
    }
    const sortedDepths = [...columns.keys()].sort((a, b) => a - b);
    let colX = 0;
    for (const d of sortedDepths) {
      const keys = columns.get(d)!;
      let colY = 0;
      let colW = 0;
      for (const key of keys) {
        const members = groups.get(key)!;
        const local = layoutGroupLocally(members, targetsOf, sizeOf);
        const addrs = members.map(pageAddress);
        const inner = boxOfPoints(addrs, local, sizeOf);
        const padLeft = isArea(key) ? AREA_PAD : 0;
        const padTop = isArea(key) ? AREA_HEAD : 0;
        const padBottom = isArea(key) ? AREA_PAD : 0;
        const padRight = isArea(key) ? AREA_PAD : 0;
        for (const [addr, p] of local) {
          const abs = snapPoint({ x: colX + padLeft + p.x, y: colY + padTop + p.y }, GRID);
          positions.set(addr, abs);
          const s = sizeOf(addr);
          allPlacedBoxes.push({ x: abs.x, y: abs.y, w: s.w, h: s.h });
        }
        const regionW = inner.w + padLeft + padRight;
        const regionH = inner.h + padTop + padBottom;
        colW = Math.max(colW, regionW);
        colY = snapPoint({ x: 0, y: colY + regionH + AREA_GAP_Y }, GRID).y;
      }
      colX = snapPoint({ x: colX + colW + AREA_GAP_X, y: 0 }, GRID).x;
    }
  } else {
    for (const key of groupKeys) {
      const members = groups.get(key)!;
      const memberAddrs = members.map(pageAddress);
      const memberSet = new Set(memberAddrs);
      const pending = members.filter((p) => !positions.has(pageAddress(p)));
      if (!pending.length || pending.length === members.length) continue;

      const depths = localDepths(memberAddrs, targetsOf);
      pending.sort((a, b) => {
        const aa = pageAddress(a);
        const ab = pageAddress(b);
        return (depths.get(aa) ?? 0) - (depths.get(ab) ?? 0) || a.time - b.time || aa.localeCompare(ab);
      });

      // Also reserve the space between the tiles of neighbouring areas. A cross-area
      // dependency should put a new tile on the facing side of its own area.
      const neighbours = groupKeys.filter(other => isArea(other) && other !== key).flatMap(other => {
        const ids = groups.get(other)!.map(pageAddress).filter(id => positions.has(id));
        if (!ids.length) return [];
        const b = boxOfPoints(ids, positions, sizeOf);
        return [{x:b.x-AREA_PAD, y:b.y-AREA_HEAD, w:b.w+2*AREA_PAD, h:b.h+AREA_HEAD+AREA_PAD}];
      });
      for (const page of pending) {
        const addr = pageAddress(page);
        const size = sizeOf(addr);
        const targets = targetsOf(addr).filter(t => positions.has(t));
        const same = targets.find(t => memberSet.has(t));
        const foreign = targets.find(t => !memberSet.has(t));
        const toward = foreign ? positions.get(foreign) : undefined;
        const placed = memberAddrs.filter(a => positions.has(a));
        if (toward && !same) {
          const distance = (id: string) => {
            const p = positions.get(id)!;
            return Math.hypot(p.x-toward.x,p.y-toward.y);
          };
          placed.sort((a,b) => distance(a)-distance(b));
        }
        const anchor = same ?? placed[0]!;
        const box = {...positions.get(anchor)!, ...sizeOf(anchor)};
        const at = placeNextTo(box, size, [...allPlacedBoxes, ...neighbours], -Infinity, toward);
        positions.set(addr, at);
        allPlacedBoxes.push({ x: at.x, y: at.y, w: size.w, h: size.h });
      }
    }

    const takenGroups: Box[] = [];
    const groupBoxByKey = new Map<string, Box>();
    for (const key of groupKeys) {
      const placedAddrs = groups.get(key)!.map(pageAddress).filter((a) => positions.has(a));
      if (!placedAddrs.length) continue;
      const raw = boxOfPoints(placedAddrs, positions, sizeOf);
      const box = isArea(key)
        ? { x: raw.x - AREA_PAD, y: raw.y - AREA_HEAD, w: raw.w + AREA_PAD * 2, h: raw.h + AREA_HEAD + AREA_PAD }
        : raw;
      takenGroups.push(box);
      groupBoxByKey.set(key, box);
    }

    for (const key of unstoredGroups) {
      const members = groups.get(key)!;
      const local = layoutGroupLocally(members, targetsOf, sizeOf);
      const addrs = members.map(pageAddress);
      const inner = boxOfPoints(addrs, local, sizeOf);
      const padLeft = isArea(key) ? AREA_PAD : 0;
      const padTop = isArea(key) ? AREA_HEAD : 0;
      const regionW = inner.w + padLeft * 2;
      const regionH = inner.h + padTop + (isArea(key) ? AREA_PAD : 0);

      const depKey = (groupTargets.get(key) ?? []).find((d) => groupBoxByKey.has(d));
      const ref = depKey !== undefined ? groupBoxByKey.get(depKey)! : takenGroups[0];
      const want: Box = ref
        ? { x: ref.x + ref.w + AREA_GAP_X, y: ref.y, w: regionW, h: regionH }
        : { x: 0, y: 0, w: regionW, h: regionH };
      const spot = snapPoint(freeSpot(want, takenGroups, [], Math.min(AREA_GAP_X, AREA_GAP_Y), GRID, want), GRID);
      const placedRegion: Box = { x: spot.x, y: spot.y, w: regionW, h: regionH };
      takenGroups.push(placedRegion);
      groupBoxByKey.set(key, placedRegion);

      for (const [addr, p] of local) {
        const abs = snapPoint({ x: spot.x + padLeft + p.x, y: spot.y + padTop + p.y }, GRID);
        positions.set(addr, abs);
        const s = sizeOf(addr);
        allPlacedBoxes.push({ x: abs.x, y: abs.y, w: s.w, h: s.h });
      }
    }
  }

  const boxes = new Map<string, Box>();
  for (const page of pages) {
    const addr = pageAddress(page);
    const p = positions.get(addr)!;
    const s = sizeOf(addr);
    boxes.set(addr, { x: p.x, y: p.y, w: s.w, h: s.h });
  }

  const areaBoxes = new Map<string, Box>();
  const areas: AreaRegion[] = [];
  const sortedAreaNames = groupKeys.filter(isArea).sort((a, b) => a.localeCompare(b));
  for (const name of sortedAreaNames) {
    const members = groups.get(name)!;
    const addrs = members.map(pageAddress);
    const inner = boxOfPoints(addrs, positions, sizeOf);
    const box: Box = {
      x: inner.x - AREA_PAD,
      y: inner.y - AREA_HEAD,
      w: inner.w + AREA_PAD * 2,
      h: inner.h + AREA_HEAD + AREA_PAD,
    };
    let truth = 0;
    let draft = 0;
    let changed = 0;
    for (const p of members) {
      if (p.state === 'idea_bin') continue;
      if (p.state === 'truth') truth++;
      else draft++;
      if (p.described_files_changed) changed++;
    }
    areaBoxes.set(name, box);
    areas.push({ name, box, truth, draft, changed, total: truth + draft });
  }

  const topLevel: TopLevelRegion[] = pages
    .filter((p) => !p.area && p.state !== 'idea_bin')
    .map((p) => {
      const addr = pageAddress(p);
      return {
        address: addr,
        title: p.title,
        state: p.state === 'truth' ? 'truth' : 'draft',
        changed: p.described_files_changed,
        box: boxes.get(addr)!,
      };
    });

  const threads: PageThread[] = [];
  for (const page of pages) {
    const from = pageAddress(page);
    const fromBox = boxes.get(from);
    if (!fromBox) continue;
    const effectiveState = page.state === 'idea_bin' ? (priorStates?.get(from) ?? 'draft') : page.state;
    const kind: ThreadKind = effectiveState === 'draft' ? 'draft' : 'builds-on';
    for (const to of targetsOf(from)) {
      const toBox = boxes.get(to);
      if (!toBox) continue;
      threads.push({
        key: `${from}->${to}`,
        from,
        to,
        fromBox,
        toBox,
        kind,
        crossArea: (areaOf.get(from) ?? '') !== (areaOf.get(to) ?? ''),
      });
    }
  }

  const bundles = bundleAreaThreads(threads, areaOf, areaBoxes, boxes);

  const allBounds = [...boxes.values(), ...areas.map((a) => a.box)];
  const minX = Math.min(...allBounds.map((b) => b.x));
  const minY = Math.min(...allBounds.map((b) => b.y));
  const maxX = Math.max(...allBounds.map((b) => b.x + b.w));
  const maxY = Math.max(...allBounds.map((b) => b.y + b.h));

  return {
    positions,
    boxes,
    areas,
    topLevel,
    threads,
    bundles,
    bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
  };
}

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
    areas.push({name,box,truth:0,draft:0,changed:0,total:0});
  }
  return {...layout,areas,bounds};
}
