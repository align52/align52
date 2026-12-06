// Pure transition tracker for tiles leaving the board for the idea bin.
// A page first shown already in `idea_bin` is never placed on the board; only a page that transitions from
// `draft` or `truth` to `idea_bin` stays on the board long enough to play the kit's dissolve once.
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { pageAddress } from './model.ts';

export interface LeavingTile {
  page: BoardPage;
  /** The tile's state before leaving, so a leaving draft keeps its loosened edge during the dissolve. */
  priorState: 'draft' | 'truth';
}

export interface LeavingUpdate {
  leaving: Map<string, LeavingTile>;
  /** Addresses that just started leaving on this snapshot. */
  started: string[];
  /** Addresses whose dissolve was cancelled (renewed, built, or taken back out of the index). */
  cancelled: string[];
}

/** Snapshot of currently visible board pages keyed by qualified address. */
export function visibleStateMap(pages: readonly BoardPage[]): Map<string, 'draft' | 'truth'> {
  const map = new Map<string, 'draft' | 'truth'>();
  for (const page of pages) {
    if (page.state === 'draft' || page.state === 'truth') {
      map.set(pageAddress(page), page.state);
    }
  }
  return map;
}

/** Reconcile leaving tiles when a new `pages.list` snapshot arrives. */
export function reconcileLeaving(
  prevVisible: ReadonlyMap<string, 'draft' | 'truth'>,
  nextPages: readonly BoardPage[],
  current: ReadonlyMap<string, LeavingTile>,
): LeavingUpdate {
  const nextByAddr = new Map(nextPages.map((p) => [pageAddress(p), p]));
  const leaving = new Map<string, LeavingTile>();
  const started: string[] = [];
  const cancelled: string[] = [];

  for (const [addr, entry] of current) {
    const next = nextByAddr.get(addr);
    if (next && next.state === 'idea_bin') {
      leaving.set(addr, { ...entry, page: next });
    } else {
      cancelled.push(addr);
    }
  }

  for (const [addr, priorState] of prevVisible) {
    const next = nextByAddr.get(addr);
    if (next && next.state === 'idea_bin' && !leaving.has(addr)) {
      leaving.set(addr, { page: next, priorState });
      started.push(addr);
    }
  }

  return { leaving, started, cancelled };
}
