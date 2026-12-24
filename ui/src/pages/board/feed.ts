// Contract-compliant `pages.list` change delivery and chunked `pages.content` reads.
// Kept transport-injected so unit tests exercise pagination, `since` waits and conflict restarts without Tauri.
import type {
  BinDisk,
  BoardNote,
  BoardTidy,
  BoardPage,
  ListPages,
  PageIndex,
} from '../../../../core/proto/protocol.ts';

export interface PagesTransport {
  list(args: ListPages): Promise<PageIndex>;
}

export interface PageSnapshot {
  canvasOnly?: boolean;
  project?: PageIndex['project'];
  epoch?: PageIndex['epoch'];
  preview?: PageIndex['preview'];
  version: string;
  areas: string[];
  pages: BoardPage[];
  notes: BoardNote[];
  bin_disk?: BinDisk | null;
  tidy?: BoardTidy | null;
}

export interface WatchHandlers {
  onSnapshot: (snapshot: PageSnapshot) => void;
  onError: (error: unknown) => void;
}

const MAX_CONFLICT_RETRIES = 6;

export function isConflictError(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === 'conflict';
}

/** Fetch one complete page index snapshot, following `next` cursors and restarting cleanly on stale-cursor conflict. */
export async function fetchPageSnapshot(
  transport: PagesTransport,
  projectId: string,
  since?: string,
  isActive: () => boolean = () => true,
): Promise<PageSnapshot | null> {
  let currentSince = since;
  for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt++) {
    if (!isActive()) return null;
    let index: PageIndex;
    try {
      index = await transport.list({
        project_id: projectId,
        ...(currentSince !== undefined ? { since: currentSince } : {}),
      });
    } catch (error) {
      if (isConflictError(error) && currentSince !== undefined) {
        currentSince = undefined;
        continue;
      }
      throw error;
    }
    const { project, epoch, version } = index;
    const pages: BoardPage[] = [...index.pages];
    const notes: BoardNote[] = [...(index.notes ?? [])];
    const binDisk = index.bin_disk;
    const tidy = index.tidy;
    let conflicted = false;
    while (isActive() && index.next) {
      try {
        index = await transport.list({ project_id: projectId, cursor: index.next });
      } catch (error) {
        if (isConflictError(error)) {
          conflicted = true;
          break;
        }
        throw error;
      }
      if (project !== index.project || epoch !== index.epoch || version !== index.version) {
        conflicted = true;
        break;
      }
      pages.push(...index.pages);
    }
    if (!isActive()) return null;
    if (conflicted) {
      currentSince = undefined;
      continue;
    }
    return {
      ...(index.preview ? { preview: index.preview } : {}),
      ...(binDisk !== undefined ? { bin_disk: binDisk } : {}),
      ...(tidy ? { tidy } : {}),
      ...(project != null ? { project, epoch } : {}),
      version,
      areas: [...index.areas],
      pages,
      notes,
    };
  }
  throw new Error('Could not read a consistent page index after repeated updates.');
}

/** Subscribe to `pages.list` per docs/build/pages-contract.md ("Change delivery").
 *  Returns a stop function that halts delivery and issues a replacement list call to release any waiting read. */
export function watchPageIndex(
  transport: PagesTransport,
  projectId: string,
  handlers: WatchHandlers,
  shouldRelease: () => boolean = () => true,
): () => void {
  let active = true;
  let waitingSince = false;

  async function loop() {
    let since: string | undefined;
    while (active) {
      waitingSince = since !== undefined;
      const snapshot = await fetchPageSnapshot(transport, projectId, since, () => active);
      waitingSince = false;
      if (!active || !snapshot) return;
      handlers.onSnapshot(snapshot);
      since = snapshot.version;
    }
  }

  void loop().catch((error) => {
    waitingSince = false;
    if (active) handlers.onError(error);
  });

  return () => {
    if (!active) return;
    active = false;
    if (waitingSince && shouldRelease()) {
      // A replacement `pages.list` on the same link releases the outstanding `since` wait while the project is open.
      void transport.list({ project_id: projectId }).catch(() => {});
    }
  };
}
