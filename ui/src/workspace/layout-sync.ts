// Serialized, revision-checked layout writes (core `put` with `if_rev`). Every window edits a
// project's layout by passing a pure transform `(root) => next`. Only one `put` per project is in
// flight at a time; a remote change arriving mid-flight is kept rather than dropped, and on
// `conflict` the pending transforms are reapplied to the fresh layout and retried so concurrent
// changes from separate windows do not overwrite each other.
import * as L from './layout.ts';

export type LayoutOp = (root: L.Layout) => L.Layout;
export type PutLayout = (project: string, tree: L.Layout, ifRev: number) => Promise<{ rev: number }>;
export type LayoutRow = { rev: number; tree: unknown };

export type LayoutStoreOptions = {
  put: PutLayout;
  isConflict: (error: unknown) => boolean;
  canWrite?: () => boolean;
  isLocal?: (project: string) => boolean;
  seed?: (project: string) => LayoutRow | undefined;
  onChange?: (project: string, layout: L.Layout, previous?: L.Layout) => void;
  onSettled?: (project: string) => void;
  onError?: (error: unknown) => void;
  maxRetries?: number;
};

type Remote = { rowRev: number; changeRev: number; tree: L.Layout };

type Entry = {
  /** Latest layout confirmed by the core (from subscription or an accepted `put`). */
  base: L.Layout;
  /** Row revision of `base` in the core (`0` when no row is stored yet). */
  baseRev: number;
  /** `base` with `sending` and `queued` applied in order (excludes uncommitted `draft`). */
  committed: L.Layout;
  /** Layout shown by this window (`committed`, with any local `draft` on top). */
  shown: L.Layout;
  /** Transforms covered by the single in-flight `put`. */
  sending: LayoutOp[];
  /** Transforms added locally while a `put` is in flight or waiting for a newer revision. */
  queued: LayoutOp[];
  busy: boolean;
  /** When a `conflict` reply arrives before the newer `change` frame, retry once `rowRev !== waitingForRev`. */
  waitingForRev: number | null;
  /** Newest subscription update received while `busy`, applied on reply without doubling `sending`. */
  remote: Remote | null;
  retries: number;
  /** Uncommitted local preview (e.g. a split divider drag before release): shown over `committed` whatever changes
   *  under it, until `commitDraft` writes it. */
  draft: LayoutOp | null;
};

const DEFAULT_MAX_RETRIES = 16;

const same = (a: L.Layout, b: L.Layout) => a === b || JSON.stringify(a) === JSON.stringify(b);

const applyAll = (start: L.Layout, ops: readonly LayoutOp[]): L.Layout => {
  let out = start;
  for (const op of ops) out = op(out);
  return out;
};

export class LayoutStore {
  private readonly opts: LayoutStoreOptions;
  private readonly maxRetries: number;
  private readonly map = new Map<string, Entry>();
  /** Last `row.rev` observed in the subscription map, so deletions are told apart from fixtures that never echo `put`. */
  private readonly seenRow = new Map<string, number>();

  constructor(opts: LayoutStoreOptions) {
    this.opts = opts;
    this.maxRetries = opts.maxRetries ?? DEFAULT_MAX_RETRIES;
  }

  get(project: string): L.Layout {
    return this.ensure(project).shown;
  }

  keys(): string[] {
    return [...this.map.keys()];
  }

  *entries(): IterableIterator<[string, L.Layout]> {
    for (const [project, entry] of this.map) yield [project, entry.shown];
  }

  busy(project: string): boolean {
    return !!this.map.get(project)?.busy;
  }

  /** Applies `op` immediately to the shown layout and, when `store` is true and the project is not local-only,
   *  queues it to be written with `if_rev` and reapplied on conflict. With `store` false `op` is the draft, shown over
   *  the committed layout. A stored edit while a draft is shown (the core's frames, a selection, the terminals kept in
   *  step during a divider drag) changes the committed layout under the draft and leaves the draft shown. */
  edit(project: string, op: LayoutOp, store = true, notify = true): void {
    const entry = this.ensure(project);
    if (this.opts.isLocal?.(project)) {
      const next = op(entry.base);
      if (same(next, entry.shown)) return;
      const previous = entry.shown;
      entry.base = entry.committed = entry.shown = next;
      entry.draft = null;
      if (notify) this.opts.onChange?.(project, next, previous);
      return;
    }
    if (!store) {
      entry.draft = op;
      const next = op(entry.committed);
      if (same(next, entry.shown)) return;
      entry.shown = next;
      this.opts.onChange?.(project, next);
      return;
    }
    const next = op(entry.committed);
    if (same(next, entry.committed)) {
      this.show(project, entry);
      return;
    }
    entry.queued.push(op);
    entry.committed = next;
    this.show(project, entry, notify);
    if (!entry.busy) this.flush(project, entry);
  }

  /** Commits the active uncommitted draft (such as the final ratio of a divider drag). */
  commitDraft(project: string): void {
    const entry = this.map.get(project), draft = entry?.draft;
    if (!entry || !draft) return;
    entry.draft = null;
    this.edit(project, draft, true);
  }

  /** Shows `committed` with the draft over it, telling `onChange` when that differs from what is shown. */
  private show(project: string, entry: Entry, notify = true): void {
    const next = entry.draft ? entry.draft(entry.committed) : entry.committed;
    if (same(next, entry.shown)) return;
    const previous = entry.shown;
    entry.shown = next;
    if (notify) this.opts.onChange?.(project, next, previous);
  }

  /** Pulls new rows and deletions from the subscribed `layouts` collection without losing mid-flight updates. */
  sync(rows: ReadonlyMap<string, LayoutRow>, changeRev: number): void {
    for (const [id, row] of rows) {
      if (this.seenRow.get(id) === row.rev) continue;
      this.seenRow.set(id, row.rev);
      this.observe(id, row.rev, row.tree, Math.max(changeRev, row.rev));
    }
    for (const id of [...this.seenRow.keys()]) {
      if (rows.has(id)) continue;
      this.seenRow.delete(id);
      this.observeDelete(id, changeRev);
    }
  }

  observe(project: string, rev: number, tree: unknown, changeRev = rev): void {
    this.applyRemote(project, rev, changeRev, L.normalize(tree), false);
  }

  observeDelete(project: string, changeRev: number): void {
    this.applyRemote(project, 0, changeRev, L.empty(), true);
  }

  private ensure(project: string): Entry {
    let entry = this.map.get(project);
    if (!entry) {
      const seeded = this.opts.seed?.(project);
      const base = L.normalize(seeded?.tree);
      const baseRev = seeded?.rev ?? 0;
      if (seeded) this.seenRow.set(project, seeded.rev);
      entry = {
        base, baseRev, committed: base, shown: base,
        sending: [], queued: [], busy: false, waitingForRev: null, remote: null, retries: 0, draft: null,
      };
      this.map.set(project, entry);
    }
    return entry;
  }

  private applyRemote(project: string, rowRev: number, changeRev: number, tree: L.Layout, deleted: boolean): void {
    const entry = this.map.get(project);
    if (!entry) {
      if (deleted) return;
      this.map.set(project, {
        base: tree, baseRev: rowRev, committed: tree, shown: tree,
        sending: [], queued: [], busy: false, waitingForRev: null, remote: null, retries: 0, draft: null,
      });
      this.opts.onChange?.(project, tree);
      return;
    }
    if (entry.busy) {
      if (!entry.remote || changeRev >= entry.remote.changeRev) entry.remote = { rowRev, changeRev, tree };
      if (entry.waitingForRev !== null && rowRev !== entry.waitingForRev) {
        const fresh = entry.remote;
        entry.remote = null;
        entry.waitingForRev = null;
        this.rebase(project, entry, fresh.rowRev, fresh.tree);
        this.flush(project, entry);
      }
      return;
    }
    if (deleted ? entry.baseRev === 0 : rowRev <= entry.baseRev) return;
    entry.base = entry.committed = tree;
    entry.baseRev = rowRev;
    this.show(project, entry);
  }

  private rebase(project: string, entry: Entry, rowRev: number, tree: L.Layout): void {
    entry.base = tree;
    entry.baseRev = rowRev;
    entry.committed = applyAll(tree, entry.queued);
    this.show(project, entry);
  }

  /** A replacement connection starts at its own revision. Carry only the unsaved
   * edits across, never the stale snapshot or an old connection's reply. */
  pendingEdits(): Map<string, LayoutOp[]> {
    const edits = new Map<string, LayoutOp[]>();
    for (const [id, entry] of this.map) {
      if (entry.queued.length) edits.set(id, [...entry.queued]);
    }
    return edits;
  }

  resume(): void {
    for (const [id, entry] of this.map) {
      if (!entry.busy && entry.queued.length) this.flush(id, entry);
    }
  }

  private flush(project: string, entry: Entry): void {
    if (entry.queued.length && this.opts.canWrite?.() === false) {
      entry.busy = false;
      return;
    }
    if (!entry.queued.length) {
      const was = entry.busy;
      entry.busy = false;
      entry.retries = 0;
      if (was) this.opts.onSettled?.(project);
      return;
    }
    const candidate = entry.committed;
    if (same(candidate, entry.base)) {
      entry.queued = [];
      entry.committed = entry.base;
      const next = entry.draft ? entry.draft(entry.base) : entry.base;
      const changed = !same(entry.shown, next);
      entry.shown = next;
      const was = entry.busy;
      entry.busy = false;
      entry.retries = 0;
      if (changed) this.opts.onChange?.(project, next);
      if (was) this.opts.onSettled?.(project);
      return;
    }
    entry.sending = entry.queued;
    entry.queued = [];
    entry.busy = true;
    const sentIfRev = entry.baseRev;
    void this.opts.put(project, candidate, sentIfRev).then(
      (r) => {
        entry.sending = [];
        entry.retries = 0;
        const newer = entry.remote && entry.remote.changeRev > r.rev ? entry.remote : null;
        entry.remote = null;
        if (newer) this.rebase(project, entry, newer.rowRev, newer.tree);
        else {
          entry.base = candidate;
          entry.baseRev = r.rev;
        }
        this.flush(project, entry);
      },
      (err: unknown) => {
        if (this.opts.canWrite?.() === false) {
          entry.queued = [...entry.sending, ...entry.queued];
          entry.sending = [];
          entry.busy = false;
          return;
        }
        if (this.opts.isConflict(err) && entry.retries < this.maxRetries) {
          entry.retries++;
          entry.queued = [...entry.sending, ...entry.queued];
          entry.sending = [];
          if (entry.remote && entry.remote.rowRev !== sentIfRev) {
            const fresh = entry.remote;
            entry.remote = null;
            this.rebase(project, entry, fresh.rowRev, fresh.tree);
            this.flush(project, entry);
          } else {
            entry.waitingForRev = sentIfRev;
          }
          return;
        }
        entry.sending = [];
        entry.retries = 0;
        if (this.opts.isConflict(err)) entry.queued = [];
        const fresh = entry.remote && (entry.remote.changeRev > entry.baseRev || entry.remote.rowRev !== entry.baseRev) ? entry.remote : null;
        entry.remote = null;
        this.rebase(project, entry, fresh ? fresh.rowRev : entry.baseRev, fresh ? fresh.tree : entry.base);
        this.opts.onError?.(err);
        this.flush(project, entry);
      },
    );
  }
}
