import { Key as ActionKey } from '../kit/key.tsx';
// Folder picker for a remote machine, fed by host.environment_folders.
// Built in Align52's own sheet frame and flat RowSurface list, with breadcrumb navigation, filter/path entry, and pagination.
import { useEffect, useRef, useState } from 'preact/hooks';
import type { RemoteFolderEntry, TargetId } from '../client.ts';
import { RowSurface } from '../kit/rows.tsx';
import { Failed, Loading } from '../signs/index.tsx';
import { I } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import { envStore, environmentAddress } from './environments.ts';
import { listRemoteFolders } from './environments-live.ts';
import { dismiss, openWorkspace } from './model.ts';
import { Frame } from './sheets.tsx';

function parentPathOf(path: string): string | null {
  const trimmed = path.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return null;
  const slash = trimmed.lastIndexOf('/');
  if (slash <= 0) return '/';
  return trimmed.slice(0, slash);
}

function leafNameOf(path: string): string {
  const trimmed = path.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '/';
  const slash = trimmed.lastIndexOf('/');
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function breadcrumbsOf(path: string): Array<{ label: string; path: string }> {
  if (!path) return [];
  const trimmed = path.replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return [{ label: '/', path: '/' }];
  const parts = trimmed.split('/').filter(Boolean);
  const out: Array<{ label: string; path: string }> = [{ label: '/', path: '/' }];
  let acc = '';
  for (const part of parts) {
    acc += '/' + part;
    out.push({ label: part, path: acc });
  }
  return out;
}

export function RemoteFolderSheet({
  target,
  onPick,
}: {
  target: TargetId;
  onPick?: (path: string) => void;
}) {
  const env = envStore.environmentById(target);
  const [currentPath, setCurrentPath] = useState('');
  const [requestedPath, setRequestedPath] = useState<string | undefined>(undefined);
  const [entries, setEntries] = useState<RemoteFolderEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const requestSeq = useRef(0);
  const filterRef = useRef<HTMLInputElement>(null);

  const loadDir = async (path?: string) => {
    const seq = ++requestSeq.current;
    setRequestedPath(path);
    setLoading(true);
    setError('');
    setNextCursor(undefined);
    setSelectedIndex(-1);
    try {
      const res = await listRemoteFolders(target, path);
      if (requestSeq.current !== seq) return;
      setCurrentPath(res.path);
      setWarning(res.warning ?? '');
      setEntries(res.entries);
      setNextCursor(res.next);
      setQuery('');
    } catch (e) {
      if (requestSeq.current !== seq) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (requestSeq.current === seq) setLoading(false);
    }
  };

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    try {
      const res = await listRemoteFolders(target, currentPath, nextCursor);
      if (requestSeq.current !== seq) return;
      setEntries((prev) => [...prev, ...res.entries]);
      setNextCursor(res.next);
    } catch (e) {
      if (requestSeq.current !== seq) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (requestSeq.current === seq) setLoadingMore(false);
    }
  };

  useEffect(() => {
    void loadDir(undefined);
  }, [target]);

  if (!env) {
    return <Frame title="Environment unavailable" acts={[{ k: 'esc', label: 'Close', do: dismiss }]} />;
  }

  const addr = environmentAddress(env, envStore.environments);
  const parent = currentPath ? parentPathOf(currentPath) : null;
  const crumbs = breadcrumbsOf(currentPath);
  const trimmedQuery = query.trim();
  const isDirectPath = trimmedQuery.startsWith('/') || trimmedQuery.startsWith('~');
  const visible = isDirectPath || !trimmedQuery
    ? entries
    : entries.filter((e) => e.name.toLocaleLowerCase().includes(trimmedQuery.toLocaleLowerCase()));

  const chosenPath = selectedIndex >= 0 && visible[selectedIndex]
    ? visible[selectedIndex]!.path
    : currentPath;
  const openLabel = chosenPath ? `Open ${leafNameOf(chosenPath)}` : `Open folder on ${env.name}`;

  const commitOpen = () => {
    if (!chosenPath || loading) return;
    if (onPick) {
      dismiss();
      onPick(chosenPath);
    } else {
      void openWorkspace(chosenPath, false);
    }
  };

  const onFilterKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown' && visible.length) {
      e.preventDefault();
      setSelectedIndex((i) => (i + 1) % visible.length);
    } else if (e.key === 'ArrowUp' && visible.length) {
      e.preventDefault();
      setSelectedIndex((i) => (i <= 0 ? visible.length - 1 : i - 1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (isDirectPath) void loadDir(trimmedQuery);
      else if (selectedIndex >= 0 && visible[selectedIndex]) void loadDir(visible[selectedIndex]!.path);
      else commitOpen();
    } else if (e.key === 'Backspace' && !query && parent) {
      e.preventDefault();
      void loadDir(parent);
    }
  };

  return (
    <Frame
      size="md"
      title={<span class="rf-title"><EnvironmentMark env={env} size={16} /><span>Open folder on {env.name}</span></span>}
      aside={<span class="rf-addr mono" title={addr}>{addr}</span>}
      acts={[
        { k: 'esc', label: 'Cancel', do: dismiss },
        ...(chosenPath && !error ? [{ k: '↩', label: openLabel, kind: 'primary' as const, do: commitOpen }] : []),
      ]}
    >
      <div class="rf-sheet" data-remote-folder={target}>
        <div class="rf-nav">
          <ActionKey
            type="button"
            class="btn rf-up"
            disabled={!parent || loading}
            aria-label="Parent folder"
            title={parent ? `Go to ${parent}` : 'At root folder'}
            onClick={() => parent && void loadDir(parent)}
          >
            <span class="rf-up-icon"><I n="chev" /></span>
            <span>Up</span>
          </ActionKey>
          <nav class="rf-crumbs" aria-label="Folder path">
            {crumbs.map((c, i) => (
              <span key={c.path} class="rf-crumb-item">
                {i > 1 && <span class="rf-sep" aria-hidden="true">/</span>}
                <button
                  type="button"
                  class={`rf-crumb${i === crumbs.length - 1 ? ' current' : ''}`}
                  title={c.path}
                  aria-current={i === crumbs.length - 1 ? 'location' : undefined}
                  onClick={() => void loadDir(c.path)}
                >
                  {c.label}
                </button>
              </span>
            ))}
          </nav>
        </div>

        <div class="rf-filter-bar">
          <input
            ref={filterRef}
            type="text"
            class="rf-filter"
            aria-label="Filter folders or enter path"
            placeholder="Filter folders or enter a path"
            spellcheck={false}
            autocomplete="off"
            value={query}
            onInput={(e) => { setQuery(e.currentTarget.value); setSelectedIndex(-1); }}
            onKeyDown={onFilterKeyDown}
          />
          {isDirectPath && (
            <ActionKey type="button" class="btn" onClick={() => void loadDir(trimmedQuery)}>Go to path</ActionKey>
          )}
        </div>

        <div class="rf-body">
          {warning && <p role="status" class="rf-note" title={warning}>{warning}</p>}
          {loading && <div class="rf-loading"><Loading local label="Reading folders" /></div>}
          {!loading && error && (
            <div class="rf-error">
              <Failed>Align52 could not read {requestedPath || env.name}. {error}</Failed>
              <div class="rt-actions">
                <ActionKey type="button" class="btn" onClick={() => void loadDir(requestedPath)}>Read folders again</ActionKey>
                {parent && <ActionKey type="button" class="btn" onClick={() => void loadDir(parent)}>Go to parent folder</ActionKey>}
              </div>
            </div>
          )}
          {!loading && !error && visible.length === 0 && (
            <div class="rf-empty">
              {trimmedQuery && !isDirectPath ? `No subfolder matching “${trimmedQuery}”.` : `No subfolders in ${leafNameOf(currentPath || '/')}.`}
            </div>
          )}
          {!loading && !error && visible.length > 0 && (
            <div class="rf-list kit-tone-rows" role="list" aria-label={`Folders in ${currentPath}`}>
              {visible.map((entry, idx) => (
                <RowSurface
                  key={entry.path}
                  as="button"
                  type="button"
                  class={`rf-row${idx === selectedIndex ? ' sel' : ''}`}
                  title={entry.path}
                  onClick={() => void loadDir(entry.path)}
                >
                  <I n="folder" />
                  <span class="rf-name">{entry.name}</span>
                  <I n="chev" />
                </RowSurface>
              ))}
              {nextCursor && (
                <RowSurface
                  as="button"
                  type="button"
                  class="rf-row rf-more"
                  disabled={loadingMore}
                  onClick={() => void loadMore()}
                >
                  <span />
                  <span class="rf-name">{loadingMore ? 'Loading more folders…' : 'Load more folders'}</span>
                  <span />
                </RowSurface>
              )}
            </div>
          )}
        </div>
      </div>
    </Frame>
  );
}
