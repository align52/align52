import { Key as ActionKey } from '../kit/key.tsx';
// Folder picker for a remote machine, fed by host.environment_folders.
// Built in Align52's own sheet frame and flat RowSurface list, with breadcrumb navigation, filter/path entry, and pagination.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RemoteFolderEntry, TargetId } from '../client.ts';
import { Field } from '../kit/index.ts';
import { RowSurface } from '../kit/rows.tsx';
import { Failed, Loading } from '../signs/index.tsx';
import { I } from '../ui.tsx';
import { EnvironmentMark } from './environment-mark.tsx';
import { envStore, environmentAddress } from './environments.ts';
import { listRemoteFolders } from './environments-live.ts';
import { call, dismiss, openWorkspace } from './model.ts';
import { Frame } from './sheets.tsx';

// Keep a drive or share root intact. A backslash inside a Unix filename is literal.
const windowsRootOf = (path: string) => /^([a-z]:[\\/]|\\\\[^\\]+\\[^\\]+\\?)/i.exec(path)?.[0];

function breadcrumbsOf(path: string) {
  if (!path) return [];
  const windowsRoot = windowsRootOf(path);
  const separator = windowsRoot ? '\\' : '/';
  const root = windowsRoot ? windowsRoot.replace(/[\\/]?$/, '\\') : '/';
  const parts = path.slice(windowsRoot?.length ?? 1).split(windowsRoot ? /[\\/]/ : '/').filter(Boolean);
  const crumbs = [{ label: root, path: root }];
  let acc = root;
  for (const part of parts) {
    acc += (acc.endsWith(separator) ? '' : separator) + part;
    crumbs.push({ label: part, path: acc });
  }
  return crumbs;
}

function leafNameOf(path: string) {
  return breadcrumbsOf(path).at(-1)?.label ?? '/';
}

function nameProblem(name: string, windows: boolean) {
  if (!name.trim() || name === '.' || name === '..' || name.startsWith('-') || /[\\/\p{Cc}]/u.test(name))
    return 'Choose a single folder name';
  if (new TextEncoder().encode(name).length > 255) return 'The folder name is longer than 255 bytes';
  if (windows && (/[<>:"|?*]|[. ]$/.test(name) ||
    /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i.test(name)))
    return 'Windows cannot use this folder name';
  return '';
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
  const [canCreate, setCanCreate] = useState(false);
  const [name, setName] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [refusal, setRefusal] = useState('');
  const pending = useRef(false);
  const naming = name !== null;
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const requestSeq = useRef(0);
  const crumbsRef = useRef<HTMLElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const loadDir = async (path?: string) => {
    const seq = ++requestSeq.current;
    setRequestedPath(path);
    setLoadingMore(false);
    setLoading(true);
    setError('');
    setNextCursor(undefined);
    setSelectedIndex(-1);
    try {
      const res = await listRemoteFolders(target, path);
      if (requestSeq.current !== seq) return;
      setCurrentPath(res.path);
      setCanCreate(res.canCreate);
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
    return () => { requestSeq.current++; };
  }, [target]);

  useLayoutEffect(() => {
    const nav = crumbsRef.current;
    if (nav) nav.scrollLeft = nav.scrollWidth;
  }, [currentPath]);

  if (!env) {
    return <Frame title="Environment unavailable" acts={[{ k: 'esc', label: 'Close', do: dismiss }]} />;
  }

  const addr = environmentAddress(env, envStore.environments);
  const crumbs = breadcrumbsOf(currentPath);
  const parent = crumbs.at(-2)?.path;
  const windows = env.machine?.os === 'windows' || !!windowsRootOf(currentPath);
  const trimmedQuery = query.trim();
  const isDirectPath = trimmedQuery.startsWith('/') || trimmedQuery.startsWith('~') ||
    (windows && /^(?:[a-z]:[\\/]|\\\\)/i.test(trimmedQuery));
  const visible = isDirectPath || !trimmedQuery
    ? entries
    : entries.filter((e) => e.name.toLocaleLowerCase().includes(trimmedQuery.toLocaleLowerCase()));

  const chosenPath = selectedIndex >= 0 && visible[selectedIndex]
    ? visible[selectedIndex]!.path
    : currentPath;
  const openLabel = chosenPath ? `Open ${leafNameOf(chosenPath)}` : `Open folder on ${env.name}`;

  const openFolder = async (path: string) => {
    if (onPick) {
      dismiss();
      onPick(path);
      return true;
    }
    return openWorkspace(path, false);
  };

  const commitOpen = () => {
    if (chosenPath && !loading && !error) void openFolder(chosenPath);
  };

  const changeMode = (next: string | null) => {
    if (pending.current) return;
    setName(next);
    setRefusal('');
    filterRef.current?.focus();
  };

  const create = async () => {
    if (!name || pending.current || !canCreate || loading || error) return;
    const problem = nameProblem(name, windows);
    if (problem) {
      setRefusal(problem);
      filterRef.current?.focus();
      return;
    }
    const here = leafNameOf(currentPath);
    const failed = `Could not make ${name} in ${here}`;
    const seq = requestSeq.current;
    pending.current = true;
    setCreating(true);
    setRefusal('');
    try {
      const result = await call('host.environment_create_folder', { target, path: currentPath, name });
      if (seq !== requestSeq.current || !filterRef.current?.isConnected) return;
      if ('path' in result) {
        if (!await openFolder(result.path)) {
          // The child exists now. A second attempt should open it, never try to make it again.
          setName(null);
          void loadDir(result.path);
        }
      } else {
        setRefusal(result.refusal === 'exists' ? `${name} is already in ${here}`
          : result.refusal === 'permission' ? `No permission to make a folder in ${here}` : failed);
      }
    } catch {
      setRefusal(failed);
    } finally {
      pending.current = false;
      setCreating(false);
      filterRef.current?.focus();
    }
  };

  const onFilterKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (naming) {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) void create();
      }
      return;
    }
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
      leading={!naming && canCreate && !error && !loading &&
        <ActionKey rank="quiet" disabled={loadingMore} onClick={() => changeMode('')}>New folder</ActionKey>}
      acts={naming ? [
        { k: 'esc', label: 'Back', do: () => changeMode(null), disabled: creating },
        ...(name ? [{ k: '↩', label: `${creating ? 'Creating' : 'Create and open'} ${name}`,
          kind: 'primary' as const, do: create, disabled: creating }] : []),
      ] : [
        { k: 'esc', label: 'Cancel', do: dismiss },
        ...(chosenPath && !error ? [{ k: '↩', label: openLabel, kind: 'primary' as const, do: commitOpen, disabled: loading }] : []),
      ]}
    >
      <div class="rf-sheet" data-remote-folder={target} data-naming={naming || undefined} aria-busy={creating}>
        <div class="rf-nav">
          <ActionKey
            type="button"
            class="btn rf-up"
            disabled={!parent || loading || naming}
            aria-label="Parent folder"
            title={parent ? `Go to ${parent}` : 'At root folder'}
            onClick={() => parent && void loadDir(parent)}
          >
            <span class="rf-up-icon"><I n="chev" /></span>
            <span>Up</span>
          </ActionKey>
          <nav ref={crumbsRef} class="rf-crumbs" aria-label="Folder path">
            {crumbs.map((c, i) => (
              <span key={c.path} class="rf-crumb-item">
                {i > 1 && <span class="rf-sep" aria-hidden="true">{windows ? '\\' : '/'}</span>}
                <button
                  type="button"
                  class={`rf-crumb${i === crumbs.length - 1 ? ' current' : ''}`}
                  title={c.path}
                  disabled={naming}
                  aria-current={i === crumbs.length - 1 ? 'location' : undefined}
                  onClick={() => void loadDir(c.path)}
                >
                  {c.label}
                </button>
              </span>
            ))}
          </nav>
        </div>

        <div class="rf-filter-bar" onPaste={e => {
          // A single-line input would silently remove pasted line breaks.
          if (naming && /\p{Cc}/u.test(e.clipboardData?.getData('text/plain') ?? '')) {
            e.preventDefault();
            setRefusal('Choose a single folder name');
          }
        }}>
          <Field
            inputRef={filterRef}
            size="tall"
            face="code"
            class="rf-filter-field"
            inputClass="rf-filter"
            hint={naming ? 'New folder name' : 'Filter folders or enter path'}
            placeholder={naming ? 'New folder name' : 'Folder or path'}
            value={name ?? query}
            readOnly={creating}
            onInput={(v) => {
              if (naming) { setName(v); setRefusal(''); }
              else { setQuery(v); setSelectedIndex(-1); }
            }}
            onKeyDown={onFilterKeyDown}
          />
          {!naming && isDirectPath && (
            <ActionKey type="button" class="btn" onClick={() => void loadDir(trimmedQuery)}>Go to path</ActionKey>
          )}
        </div>

        <div class="rf-body">
          {refusal && <div class="rf-error rf-refusal" title={refusal}><Failed>{refusal}</Failed></div>}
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
                  disabled={naming}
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
                  disabled={naming || loadingMore}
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
