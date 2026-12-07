// Pure optimistic placement state for dragging tiles and areas on the project board.
// Keeps dragged coordinates in place from the frame of release until the service confirms or refuses,
// ignoring stale mid-flight snapshots without blocking subsequent drags or take-backs.
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import type { StoredPositions } from './layout.ts';
import { pageAddress } from './model.ts';

export type XY = { x: number; y: number };
export interface PendingPlace {
  readonly op: number;
  readonly place: XY;
  readonly prior: XY | undefined;
  readonly settled: boolean;
}
export type PendingPlaces = ReadonlyMap<string, PendingPlace>;

const samePoint = (a: XY | null | undefined, b: XY | null | undefined) =>
  Boolean(a && b && a.x === b.x && a.y === b.y);

/** Record one or more optimistically dropped tile coordinates under operation token `op`. */
export function beginPlacement(
  pending: PendingPlaces,
  currentPositions: StoredPositions,
  op: number,
  places: StoredPositions,
): Map<string, PendingPlace> {
  const next = new Map(pending);
  for (const [address, place] of Object.entries(places)) {
    const existing = next.get(address);
    const prior = existing ? existing.prior : currentPositions[address];
    next.set(address, { op, place: { x: place.x, y: place.y }, prior: prior ? { ...prior } : undefined, settled: false });
  }
  return next;
}

/** Mark operation `op` as accepted by `pages.edit`; drop entries whose place is already reflected in `pages`. */
export function confirmPlacement(
  pending: PendingPlaces,
  pages: readonly BoardPage[],
  op: number,
): Map<string, PendingPlace> {
  const byAddress = new Map(pages.map((p) => [pageAddress(p), p]));
  const next = new Map<string, PendingPlace>();
  for (const [address, entry] of pending) {
    if (entry.op !== op) {
      next.set(address, entry);
      continue;
    }
    const page = byAddress.get(address);
    if (!page || page.state === 'idea_bin' || samePoint(page.place, entry.place)) continue;
    next.set(address, { ...entry, settled: true });
  }
  return next;
}

/** Roll back only the entries still owned by refused operation `op`, returning restored prior positions. */
export function revertPlacement(
  pending: PendingPlaces,
  op: number,
): { pending: Map<string, PendingPlace>; restored: StoredPositions } {
  const next = new Map<string, PendingPlace>();
  const restored: Record<string, XY> = {};
  for (const [address, entry] of pending) {
    if (entry.op !== op) {
      next.set(address, entry);
    } else if (entry.prior) {
      restored[address] = entry.prior;
    }
  }
  return { pending: next, restored };
}

/** Reconcile pending placements against an incoming `pages.list` snapshot. */
export function reconcilePlacement(
  pending: PendingPlaces,
  pages: readonly BoardPage[],
): Map<string, PendingPlace> {
  if (!pending.size) return new Map();
  const byAddress = new Map(pages.map((p) => [pageAddress(p), p]));
  const next = new Map<string, PendingPlace>();
  for (const [address, entry] of pending) {
    const page = byAddress.get(address);
    if (!page || page.state === 'idea_bin') continue;
    if (samePoint(page.place, entry.place)) continue;
    if (entry.settled) continue;
    next.set(address, entry);
  }
  return next;
}
