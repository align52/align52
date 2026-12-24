// Personal sidebar order of projects, saved on this machine in the window's stored settings (`localStorage`).
// Pure ordering functions stay DOM-free so Node tests verify initial alphabetical fallback, drag moves, keyboard
// steps, new-folder appending, closed-project place retention and linked-group alias resolution directly.

export const PROJECT_ORDER_KEY = 'align52.projectOrder';

export interface OrderableProject {
  key: string;
  name: string;
  /** Earlier keys that referred to this same project (e.g. a local project ID before linking into an environment group). */
  previousKeys?: readonly string[];
}

export interface OrderStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Parses a stored order list, keeping only unique non-empty keys in their saved order. */
export function readOrder(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string' || !item || seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  } catch {
    return [];
  }
}

/** Serializes an order list, deduplicating while preserving first occurrence. */
export function serializeOrder(order: readonly string[]): string {
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const id of order) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    clean.push(id);
  }
  return JSON.stringify(clean);
}

function rankIn(item: OrderableProject, indexByKey: ReadonlyMap<string, number>): number {
  const direct = indexByKey.get(item.key);
  if (direct !== undefined) return direct;
  if (item.previousKeys) {
    for (const alias of item.previousKeys) {
      const hit = indexByKey.get(alias);
      if (hit !== undefined) return hit;
    }
  }
  return Infinity;
}

function compareAlpha(a: OrderableProject, b: OrderableProject): number {
  return a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
}

/** Orders `items` by `saved`: known items keep their saved order (matching by key or alias), and new items go to the
 *  end in alphabetical order. With an empty saved list, items start alphabetically. */
export function orderProjects<T extends OrderableProject>(items: readonly T[], saved: readonly string[]): T[] {
  const indexByKey = new Map<string, number>();
  for (let i = 0; i < saved.length; i++) {
    const k = saved[i]!;
    if (k && !indexByKey.has(k)) indexByKey.set(k, i);
  }
  return [...items].sort((a, b) => {
    const ra = rankIn(a, indexByKey);
    const rb = rankIn(b, indexByKey);
    if (ra !== rb) return ra - rb;
    return compareAlpha(a, b);
  });
}

/** Merges currently open `items` into `saved`: keeps closed IDs in their saved slots so reopening restores their place,
 *  migrates matched keys in place to the current group key so linked environment groups keep their position, and
 *  appends newly opened projects to the end. */
export function syncOrder(
  items: readonly OrderableProject[],
  saved: readonly string[],
): { order: string[]; changed: boolean; appended: boolean; migrated: boolean } {
  const next = [...saved];
  let migrated = false;
  let appended = false;

  // 1. Migrate any alias entry to its current key in place (e.g. a local project linked into an environment group).
  for (const item of items) {
    if (next.includes(item.key) || !item.previousKeys?.length) continue;
    const aliasIdx = next.findIndex((k) => item.previousKeys!.includes(k));
    if (aliasIdx >= 0) {
      next[aliasIdx] = item.key;
      migrated = true;
    }
  }

  // Remove any leftover alias duplicates when both the canonical key and an alias existed.
  const canonicalKeys = new Set(items.map((item) => item.key));
  const redundantAliases = new Set<string>();
  for (const item of items) {
    if (!item.previousKeys) continue;
    for (const alias of item.previousKeys) {
      if (alias !== item.key && !canonicalKeys.has(alias)) redundantAliases.add(alias);
    }
  }
  if (redundantAliases.size) {
    for (let i = next.length - 1; i >= 0; i--) {
      if (redundantAliases.has(next[i]!)) {
        next.splice(i, 1);
        migrated = true;
      }
    }
  }

  // 2. Append any unseen open projects at the end (alphabetically among simultaneous arrivals).
  const present = new Set(next);
  const newcomers = items.filter((item) => !present.has(item.key)).sort(compareAlpha);
  for (const item of newcomers) {
    next.push(item.key);
    present.add(item.key);
    appended = true;
  }

  const changed = next.length !== saved.length || next.some((k, i) => k !== saved[i]);
  return { order: next, changed, appended, migrated };
}

/** Moves `key` to `toIndex` within `visibleKeys`, preserving any closed project keys in `saved` relative to their
 *  neighbours so reopening a closed project restores its place. */
export function moveProject(
  visibleKeys: readonly string[],
  saved: readonly string[],
  key: string,
  toIndex: number,
): string[] {
  const from = visibleKeys.indexOf(key);
  if (from < 0 || visibleKeys.length <= 1) return [...saved];
  const clamped = Math.max(0, Math.min(visibleKeys.length - 1, toIndex));

  // Ensure every currently visible key is represented in the base list.
  const base = [...saved];
  for (const v of visibleKeys) if (!base.includes(v)) base.push(v);
  if (clamped === from) return base;

  const without = base.filter((k) => k !== key);
  const visibleWithout = visibleKeys.filter((k) => k !== key);

  if (clamped < visibleWithout.length) {
    const beforeKey = visibleWithout[clamped]!;
    const idx = without.indexOf(beforeKey);
    if (idx >= 0) {
      without.splice(idx, 0, key);
      return without;
    }
  }
  const lastVisible = visibleWithout.at(-1);
  if (lastVisible) {
    const idx = without.indexOf(lastVisible);
    if (idx >= 0) {
      without.splice(idx + 1, 0, key);
      return without;
    }
  }
  without.push(key);
  return without;
}

/** Moves `key` one place up (`-1`) or down (`+1`) in `visibleKeys`, returning null at either end. */
export function stepProject(
  visibleKeys: readonly string[],
  saved: readonly string[],
  key: string,
  delta: -1 | 1,
): string[] | null {
  const from = visibleKeys.indexOf(key);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= visibleKeys.length) return null;
  return moveProject(visibleKeys, saved, key, to);
}

/** Computes the landing slot (0..=itemRects.length) for a dragged project from `pointerY` and the non-gap project
 *  sections' vertical bounds. Comparing against each item's vertical midpoint gives natural hysteresis equal to the
 *  gap height so neither folded nor expanded neighbours oscillate at boundaries. */
export function dropSlot(pointerY: number, itemRects: readonly { top: number; height: number }[]): number {
  for (let i = 0; i < itemRects.length; i++) {
    const r = itemRects[i]!;
    if (pointerY < r.top + r.height / 2) return i;
  }
  return itemRects.length;
}

/** Stateful store backed by `localStorage` so main and detached windows share the saved order and react to live
 *  `storage` events across windows without modifying any core protocol record. */
export class ProjectOrderStore {
  private order: string[] = [];
  private seeded = false;
  private storage: OrderStorage | null;
  private listeners = new Set<() => void>();
  private lastItemSig = '';
  private knownAliases = new Map<string, string>();
  /** When another window writes `PROJECT_ORDER_KEY`, hold write-backs until this window's own project set changes
   *  or the user reorders, preventing storage-event ping-pong while a sibling window has not loaded link groups yet. */
  private externalHold: string | null = null;

  constructor(storage: OrderStorage | null = typeof localStorage === 'undefined' ? null : localStorage) {
    this.storage = storage;
    this.reload();
  }

  get current(): readonly string[] {
    return this.order;
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify() {
    for (const fn of this.listeners) fn();
  }

  private writeIfChanged(order: readonly string[]) {
    if (!this.storage) return;
    const encoded = serializeOrder(order);
    try {
      if (this.storage.getItem(PROJECT_ORDER_KEY) !== encoded) {
        this.storage.setItem(PROJECT_ORDER_KEY, encoded);
      }
    } catch {
      // A window without storage keeps the order in memory for its lifetime.
    }
  }

  reload(emit = false): boolean {
    let raw: string | null = null;
    try {
      raw = this.storage?.getItem(PROJECT_ORDER_KEY) ?? null;
    } catch {
      raw = null;
    }
    const next = readOrder(raw);
    const changed = next.length !== this.order.length || next.some((k, i) => k !== this.order[i]);
    this.order = next;
    if (next.length > 0) this.seeded = true;
    if (emit && changed) {
      this.externalHold = this.lastItemSig;
      this.notify();
    }
    return changed;
  }

  private persist(next: string[]) {
    const present = new Set(next);
    const cleaned = next.filter((k) => {
      const canonical = this.knownAliases.get(k);
      return !canonical || canonical === k || !present.has(canonical);
    });
    this.order = cleaned;
    this.seeded = true;
    this.externalHold = null;
    this.writeIfChanged(cleaned);
    this.notify();
  }

  /** Orders `items` according to the saved order. Once `ready` is true, records the baseline order in memory so any
   *  folder opened afterwards lands at the end and persists across restarts, and migrates linked group keys in place. */
  arrange<T extends OrderableProject>(items: readonly T[], ready = true): T[] {
    for (const item of items) {
      if (!item.previousKeys) continue;
      for (const alias of item.previousKeys) {
        if (alias && alias !== item.key) this.knownAliases.set(alias, item.key);
      }
    }
    if (!ready) return orderProjects(items, this.order);
    const sig = items.map((item) => item.key).sort().join('\0');
    if (sig !== this.lastItemSig) {
      this.lastItemSig = sig;
      this.externalHold = null;
    }
    const synced = syncOrder(items, this.order);
    if (!this.seeded) {
      // First snapshot with no saved order yet: hold alphabetical order in memory without dirtying storage yet.
      this.order = synced.order;
      this.seeded = true;
    } else if ((synced.appended || synced.migrated) && this.externalHold === null) {
      // A newly opened project landed at the end, or a local project joined a linked group: persist the order.
      this.order = synced.order;
      this.writeIfChanged(this.order);
    }
    return orderProjects(items, this.order);
  }

  /** Moves `key` to `toIndex` among `visibleKeys` and saves the order for every window and future restart. */
  move(visibleKeys: readonly string[], key: string, toIndex: number): boolean {
    const next = moveProject(visibleKeys, this.order, key, toIndex);
    const changed = next.length !== this.order.length || next.some((k, i) => k !== this.order[i]);
    if (!changed) return false;
    this.persist(next);
    return true;
  }

  /** Moves `key` one place up (`-1`) or down (`+1`) among `visibleKeys` and saves. */
  step(visibleKeys: readonly string[], key: string, delta: -1 | 1): boolean {
    const next = stepProject(visibleKeys, this.order, key, delta);
    if (!next) return false;
    this.persist(next);
    return true;
  }

  /** Resets in-memory seeding state (used when switching primary targets or in tests). */
  reset() {
    this.seeded = false;
    this.lastItemSig = '';
    this.knownAliases.clear();
    this.externalHold = null;
    this.reload();
  }
}

export const projectOrder = new ProjectOrderStore();

if (typeof addEventListener === 'function') {
  addEventListener('storage', (e: StorageEvent) => {
    if (e.key === PROJECT_ORDER_KEY || e.key === null) {
      projectOrder.reload(true);
    }
  });
}
