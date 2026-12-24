import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { BoardNote, BoardPage, BoardTidy } from '../../../../core/proto/protocol.ts';
import { Field, Key, StateSign } from '../../kit/index.ts';
import { I } from '../../ui.tsx';
import { SettingsFold } from '../../workspace/settings-fold.tsx';
import {
  boardStateWord,
  buildListGroups,
  singleLineNote,
  type SearchInput,
} from './find.ts';
import { Highlight, MakerGlyph } from './find-panel.tsx';
import { formatPageDate, makerLabel, pageAddress, toKitState, type BinnedItem } from './model.ts';
import { Thumbnail } from './thumbnail.tsx';
import type { BoardStills } from './wire.ts';

export interface PersistedListState {
  view: 'board' | 'list' | 'machines';
  openAreas?: Record<string, boolean>;
  scrollTop: number;
  filter: string;
  selected: string;
}

const STORAGE_PREFIX = 'align52.boardList.';
const memoryState = new Map<string, PersistedListState>();

export function readListState(project: string): PersistedListState {
  const mem = memoryState.get(project);
  if (mem) return mem;
  const fallback: PersistedListState = { view: 'board', scrollTop: 0, filter: '', selected: '' };
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + project);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<PersistedListState>;
    const state: PersistedListState = {
      view: parsed.view === 'list' || parsed.view === 'machines' ? parsed.view : 'board',
      openAreas:
        parsed.openAreas && typeof parsed.openAreas === 'object'
          ? Object.fromEntries(
              Object.entries(parsed.openAreas).filter(([, v]) => typeof v === 'boolean'),
            )
          : undefined,
      scrollTop: typeof parsed.scrollTop === 'number' && Number.isFinite(parsed.scrollTop) && parsed.scrollTop >= 0 ? parsed.scrollTop : 0,
      filter: typeof parsed.filter === 'string' ? parsed.filter : '',
      selected: typeof parsed.selected === 'string' ? parsed.selected : '',
    };
    memoryState.set(project, state);
    return state;
  } catch {
    return fallback;
  }
}

export function writeListState(project: string, patch: Partial<PersistedListState>) {
  const prev = readListState(project);
  const next: PersistedListState = { ...prev, ...patch };
  memoryState.set(project, next);
  try {
    localStorage.setItem(STORAGE_PREFIX + project, JSON.stringify(next));
  } catch {
    /* ignore storage errors */
  }
}

/** Lazy sentence extraction per visible List row, cached by still version on BoardStills. */
function useRowSentence(page: BoardPage, stills: BoardStills, rowRef: { current: HTMLElement | null }): string {
  const [text, setText] = useState(() => stills.cachedSentence(page) ?? '');
  useEffect(() => {
    if (page.publication?.foreign) return;
    const cached = stills.cachedSentence(page);
    if (cached !== undefined) {
      setText(cached);
      return;
    }
    let active = true;
    const el = rowRef.current;
    if (!el) return;
    const load = () => {
      void stills.sentence(page).then((value) => {
        if (active) setText(value);
      });
    };
    if (typeof IntersectionObserver === 'undefined') {
      load();
      return () => {
        active = false;
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: '120px' },
    );
    observer.observe(el);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [stills, page.version, page.title, page.publication?.foreign]);
  return text;
}

function ListNoteLine({ note, query, onClick }: { note: BoardNote; query: string; onClick?: () => void }) {
  const date = formatPageDate(note.time);
  const line = singleLineNote(note.text);
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      class="pb-list-leaf"
      data-list-note={note.id}
      onClick={onClick}
    >
      <MakerGlyph maker={note.maker.agent} size={16} />
      <strong class="pb-list-note-maker">{makerLabel(note.maker.agent)}</strong>
      <span class="pb-list-note-text" title={line}>
        <Highlight text={line} query={query} />
      </span>
      <time dateTime={date.dateTime}>{date.label}</time>
    </Tag>
  );
}

interface ListPageRowProps {
  page: BoardPage;
  stills: BoardStills;
  notes: BoardNote[];
  notesOpen: boolean;
  onToggleNotes: () => void;
  selected: boolean;
  free: boolean;
  query: string;
  onOpen: () => void;
  onShowOnBoard: () => void;
  onSelect: () => void;
}

function ListPageRow({
  page,
  stills,
  notes,
  notesOpen,
  onToggleNotes,
  selected,
  free,
  query,
  onOpen,
  onShowOnBoard,
  onSelect,
}: ListPageRowProps) {
  const rowRef = useRef<HTMLDivElement>(null);
  const addr = pageAddress(page);
  const sentence = useRowSentence(page, stills, rowRef);
  const date = formatPageDate(page.time);
  const stateWord = boardStateWord(page.state);
  const hasNotes = notes.length > 0;
  const copy = page.publication?.foreign ? page.publication : undefined;
  return (
    <div class="pb-list-entry-wrap" data-list-entry={addr}>
      <div
        ref={rowRef}
        class="pb-list-row"
        role="button"
        tabIndex={0}
        data-list-key={addr}
        data-read-only={copy ? true : undefined}
        data-state={toKitState(page.state)}
        data-board-state={page.state}
        data-selected={selected || undefined}
        data-has-notes={hasNotes || undefined}
        aria-label={copy ? [page.title, copy.publisher, copy.path, 'Read only'].join(', ') : `${page.title}, ${addr}`}
        onBlur={(e) => {
          e.currentTarget.removeAttribute('data-kbd-focus');
        }}
        onPointerDown={(e) => {
          e.currentTarget.removeAttribute('data-kbd-focus');
        }}
        onClick={(e) => {
          if ((e.target as Element).closest('button')) return;
          onSelect();
          onOpen();
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect();
            onOpen();
          }
        }}
      >
        <span class="kit-miniature pb-list-still">
          <Thumbnail page={page} stills={stills} />
        </span>
        <span class="pb-list-identity">
          <b class="pb-list-title">
            <Highlight text={page.title} query={query} />
          </b>
          <span class="pb-list-addr">
            <Highlight text={copy?.path ?? page.name} query={query} />
          </span>
        </span>
        {!copy && <span class="pb-list-desc" title={sentence || undefined}>
          {sentence}
        </span>}
        <span class="pb-list-actions">
          <Key
            class="pb-list-board-key"
            onBlur={(e) => {
          e.currentTarget.removeAttribute('data-kbd-focus');
        }}
        onPointerDown={(e) => {
          e.currentTarget.removeAttribute('data-kbd-focus');
        }}
        onClick={(e) => {
              e.stopPropagation();
              onSelect();
              onShowOnBoard();
            }}
          >
            Show on board
          </Key>
          {hasNotes && (
            <Key
              rank="quiet"
              class="pb-list-notes-key"
              trailing={<I n="chev-down" />}
              aria-expanded={notesOpen}
              aria-label={`Notes ${notes.length} on ${page.title}`}
              onBlur={(e) => {
          e.currentTarget.removeAttribute('data-kbd-focus');
        }}
        onPointerDown={(e) => {
          e.currentTarget.removeAttribute('data-kbd-focus');
        }}
        onClick={(e) => {
                e.stopPropagation();
                onToggleNotes();
              }}
            >
              {`Notes ${notes.length}`}
            </Key>
          )}
        </span>
        {copy ? <span class="pb-list-made"><Highlight text={copy.publisher} query={query}/></span> : <>
          {page.publication ? <span class="publication-stamp"><I n="check"/>Published</span> : <StateSign state={toKitState(page.state)} word label={stateWord} />}
          <span class="pb-list-made">
            <MakerGlyph maker={page.maker.agent} size={16} />
            <span>{free ? 'Free' : makerLabel(page.maker.agent)}</span>
          </span>
        </>}
        <time class="pb-list-date" dateTime={date.dateTime}>
          {date.label}
        </time>
      </div>
      {hasNotes && (
        <SettingsFold open={notesOpen}>
          <div class="pb-list-notes">
            {notes.map((note) => (
              <ListNoteLine key={note.id} note={note} query={query} />
            ))}
          </div>
        </SettingsFold>
      )}
    </div>
  );
}

export interface BoardListProps {
  projectName:string;
  project: string;
  input: SearchInput;
  heldCards: Map<string, BoardNote[]>;
  stills: BoardStills;
  tidy: BoardTidy | null;
  searchOpen: boolean;
  focusSeq: number;
  query: string;
  onQuery: (value: string) => void;
  onCloseSearch: () => void;
  onClearSearch: () => void;
  onOpenPage: (address: string) => void;
  onShowOnBoard: (address: string) => void;
  onOpenProjectNote: (noteId: string) => void;
  onOpenBinItem: (item: BinnedItem) => void;
}

/** Variant 1: Continuous Outline — all areas in one scroll, folding with SettingsFold, filtering in place. */
export function BoardList({
  project, projectName,
  input,
  heldCards,
  stills,
  tidy,
  searchOpen,
  focusSeq,
  query,
  onQuery,
  onCloseSearch,
  onClearSearch,
  onOpenPage,
  onShowOnBoard,
  onOpenProjectNote,
  onOpenBinItem,
}: BoardListProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const initial = useMemo(() => readListState(project), [project]);
  const restored = useRef(false);
  const lastScroll = useRef(initial.scrollTop);
  const preFilterScroll = useRef<number | null>(initial.filter.trim() ? initial.scrollTop : null);
  const [openAreas, setOpenAreas] = useState<Record<string, boolean>>(() => initial.openAreas ?? {});
  const [filterFoldOverrides, setFilterFoldOverrides] = useState<Record<string, boolean>>({});
  const [openPageNotes, setOpenPageNotes] = useState<Record<string, boolean>>({});
  const [selected, setSelected] = useState<string>(initial.selected);
  const [binUserOpen, setBinUserOpen] = useState<boolean | null>(null);
  const [projectNotesOpen, setProjectNotesOpen] = useState(true);

  const livePagesCount = useMemo(
    () => input.pages.filter((p) => p.state !== 'idea_bin').length,
    [input.pages],
  );
  const grouped = useMemo(() => buildListGroups(query, input), [query, input]);
  const filtering = grouped.filtering;
  const showBar = searchOpen || filtering;
  const binOpen = filtering && grouped.bin.length > 0 && (binUserOpen ?? (grouped.areas.length === 0 && grouped.projectNotes.length === 0));

  // Snapshot pre-filter scroll when entering filter mode; restore when filter empties.
  const wasFiltering = useRef(filtering);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (filtering && !wasFiltering.current) {
      preFilterScroll.current = lastScroll.current;
      setFilterFoldOverrides({});
      setBinUserOpen(null);
      setProjectNotesOpen(true);
      if (el) el.scrollTop = 0;
    } else if (!filtering && wasFiltering.current) {
      setFilterFoldOverrides({});
      setBinUserOpen(null);
      const restoreTo = preFilterScroll.current ?? lastScroll.current;
      preFilterScroll.current = null;
      restored.current = true;
      if (el && restoreTo > 0) {
        el.scrollTop = restoreTo;
        lastScroll.current = restoreTo;
        writeListState(project, { scrollTop: restoreTo });
      }
    }
    wasFiltering.current = filtering;
  }, [filtering, project]);

  // Restore saved scroll position once the first non-empty unfiltered snapshot mounts.
  useLayoutEffect(() => {
    if (restored.current || livePagesCount === 0 || filtering) return;
    const el = scrollerRef.current;
    if (!el) return;
    restored.current = true;
    const saved = readListState(project);
    lastScroll.current = saved.scrollTop;
    if (saved.scrollTop > 0) {
      el.scrollTop = saved.scrollTop;
    }
  }, [project, livePagesCount, filtering]);

  // Focus the search field only when explicitly opened via "/" or search key (`focusSeq` increments).
  const lastFocusSeq = useRef(focusSeq);
  useLayoutEffect(() => {
    if (searchOpen && focusSeq !== lastFocusSeq.current) {
      lastFocusSeq.current = focusSeq;
      searchInputRef.current?.focus({ preventScroll: true });
      searchInputRef.current?.select();
    }
  }, [searchOpen, focusSeq]);

  // Save filter and selection per project.
  useEffect(() => {
    writeListState(project, { filter: query, selected });
  }, [project, query, selected]);

  // Flat list of selectable row keys currently visible, for ArrowUp/ArrowDown/Enter from the search field.
  const visibleRowKeys = useMemo(() => {
    const keys: { kind: 'page' | 'project-note' | 'bin'; key: string; item?: BinnedItem; noteId?: string }[] = [];
    for (const area of grouped.areas) {
      const open = isAreaOpen(area.key);
      if (!open) continue;
      for (const page of area.pages) {
        keys.push({ kind: 'page', key: pageAddress(page) });
      }
    }
    if (filtering && projectNotesOpen) {
      for (const note of grouped.projectNotes) {
        keys.push({ kind: 'project-note', key: 'note:' + note.id, noteId: note.id });
      }
    }
    if (filtering && binOpen) {
      for (const hit of grouped.bin) {
        keys.push({ kind: 'bin', key: 'bin:' + hit.address, item: hit.item });
      }
    }
    return keys;
  }, [grouped, openAreas, filterFoldOverrides, filtering, projectNotesOpen, binOpen, livePagesCount]);

  // When filtering changes, default selection to the first visible match if current selection is not among them.
  useEffect(() => {
    if (!filtering) return;
    if (!visibleRowKeys.length) return;
    if (!visibleRowKeys.some((entry) => entry.key === selected)) {
      setSelected(visibleRowKeys[0]!.key);
    }
  }, [filtering, query, visibleRowKeys.length]);

  function isAreaOpen(areaKey: string): boolean {
    if (filtering) {
      return filterFoldOverrides[areaKey] ?? true;
    }
    if (Object.hasOwn(openAreas, areaKey)) return openAreas[areaKey]!;
    if (livePagesCount <= 12 || grouped.areas.length <= 2) return true;
    return grouped.areas[0]?.key === areaKey;
  }

  function toggleArea(areaKey: string) {
    const next = !isAreaOpen(areaKey);
    if (filtering) {
      setFilterFoldOverrides((cur) => ({ ...cur, [areaKey]: next }));
      return;
    }
    setOpenAreas((cur) => {
      // Materialize default states for every area so subsequent snapshots preserve exact folds.
      const full: Record<string, boolean> = {};
      for (const g of grouped.areas) full[g.key] = Object.hasOwn(cur, g.key) ? cur[g.key]! : isAreaOpen(g.key);
      full[areaKey] = next;
      writeListState(project, { openAreas: full });
      return full;
    });
  }

  function togglePageNotes(addr: string, currentOpen: boolean) {
    setOpenPageNotes((cur) => ({ ...cur, [addr]: !currentOpen }));
  }

  const scrollToKey = (key: string, focusRow = false) => {
    const el =
      scrollerRef.current?.querySelector<HTMLElement>(`[data-list-key="${CSS.escape(key)}"]`) ??
      scrollerRef.current?.querySelector<HTMLElement>(`[data-list-note="${CSS.escape(key.replace(/^note:/, ''))}"]`) ??
      scrollerRef.current?.querySelector<HTMLElement>(`[data-list-bin="${CSS.escape(key.replace(/^bin:/, ''))}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'nearest' });
    if (focusRow) {
      el.setAttribute('data-kbd-focus', '');
      el.focus({ preventScroll: true });
    }
  };

  const onSearchKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onCloseSearch();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!visibleRowKeys.length) return;
      e.preventDefault();
      const idx = visibleRowKeys.findIndex((entry) => entry.key === selected);
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextIdx = idx < 0 ? (delta > 0 ? 0 : visibleRowKeys.length - 1) : (idx + delta + visibleRowKeys.length) % visibleRowKeys.length;
      const next = visibleRowKeys[nextIdx]!;
      setSelected(next.key);
      scrollToKey(next.key, false);
      return;
    }
    if (e.key === 'Enter') {
      const target = visibleRowKeys.find((entry) => entry.key === selected) ?? visibleRowKeys[0];
      if (!target) return;
      e.preventDefault();
      setSelected(target.key);
      if (target.kind === 'page') {
        scrollToKey(target.key, true);
      } else if (target.kind === 'project-note' && target.noteId) {
        onOpenProjectNote(target.noteId);
      } else if (target.kind === 'bin' && target.item) {
        onOpenBinItem(target.item);
      }
    }
  };

  return (
    <div class="pb-list" data-filtering={filtering || undefined} role="region" aria-label="List of pages">
      {showBar && (
        <div class="pb-list-find-wrap">
          <div class="pb-find pb-find-list" role="search" aria-label="Filter pages" onKeyDown={onSearchKeyDown}>
            <div class="pb-find-line">
              <Field
                inputRef={searchInputRef}
                hint="Page, area or note"
                placeholder="Page, area or note"
                label="Filter pages"
                value={query}
                onInput={onQuery}
                class="pb-find-field"
              />
              {filtering && (
                <span class="pb-find-tally" role="status">
                  {grouped.tally}
                </span>
              )}
              <Key
                rank="quiet"
                icon={<I n="x" />}
                cap="esc"
                class="pb-find-close"
                aria-label="Close search"
                onClick={onCloseSearch}
              />
            </div>
          </div>
        </div>
      )}
      <div
        ref={scrollerRef}
        class="pb-list-scroll"
        tabIndex={0}
        onScroll={(e) => {
          if (!restored.current || filtering) return;
          const y = (e.currentTarget as HTMLDivElement).scrollTop;
          lastScroll.current = y;
          writeListState(project, { scrollTop: y });
        }}
      >
        <div class="pb-list-inside">
          {grouped.empty ? (
            <div class="pb-find-empty pb-list-empty" role="status">
              <span>No matches</span>
              <Key
                onClick={() => {
                  onClearSearch();
                  searchInputRef.current?.focus({ preventScroll: true });
                }}
              >
                Clear search
              </Key>
            </div>
          ) : (
            <>
              {grouped.areas.map((area) => {
                const open = isAreaOpen(area.key);
                return (
                  <section key={area.key || '__no_area'} class="pb-list-group" data-list-area={area.key || '__no_area'}>
                    <button
                      type="button"
                      class="pb-list-area"
                      aria-expanded={open}
                      onClick={() => toggleArea(area.key)}
                    >
                      <I n="chev" />
                      <b>{area.key === 'published:' ? 'Published in ' + projectName : area.label}</b>
                      <small>{area.pages.length}</small>
                    </button>
                    <SettingsFold open={open}>
                      <div class="pb-list-rows">
                        {area.pages.map((page) => {
                          const addr = pageAddress(page);
                          const allNotes = heldCards.get(addr) ?? [];
                          const matchedNotes = area.matchedNotes.get(addr);
                          const notesToShow = filtering && matchedNotes?.length ? matchedNotes : allNotes;
                          const hasMatchedNotes = filtering && !!matchedNotes?.length;
                          const notesOpen = Object.hasOwn(openPageNotes, addr)
                            ? openPageNotes[addr]!
                            : hasMatchedNotes;
                          return (
                            <ListPageRow
                              key={addr}
                              page={page}
                              stills={stills}
                              notes={notesToShow}
                              notesOpen={notesOpen}
                              onToggleNotes={() => togglePageNotes(addr, notesOpen)}
                              selected={selected === addr}
                              free={!!tidy?.free.includes(addr)}
                              query={query}
                              onSelect={() => setSelected(addr)}
                              onOpen={() => onOpenPage(addr)}
                              onShowOnBoard={() => onShowOnBoard(addr)}
                            />
                          );
                        })}
                      </div>
                    </SettingsFold>
                  </section>
                );
              })}

              {filtering && grouped.projectNotes.length > 0 && (
                <section class="pb-list-group" data-list-area="__notes">
                  <button
                    type="button"
                    class="pb-list-area"
                    aria-expanded={projectNotesOpen}
                    onClick={() => setProjectNotesOpen((v) => !v)}
                  >
                    <I n="chev" />
                    <b>Notes</b>
                    <small>{grouped.projectNotes.length}</small>
                  </button>
                  <SettingsFold open={projectNotesOpen}>
                    <div class="pb-list-rows">
                      {grouped.projectNotes.map((note) => (
                        <ListNoteLine
                          key={note.id}
                          note={note}
                          query={query}
                          onClick={() => {
                            setSelected('note:' + note.id);
                            onOpenProjectNote(note.id);
                          }}
                        />
                      ))}
                    </div>
                  </SettingsFold>
                </section>
              )}

              {filtering && grouped.bin.length > 0 && (
                <section class="pb-list-group pb-list-bin-group" data-list-area="__bin">
                  <button
                    type="button"
                    class="pb-list-area pb-list-bin-head"
                    aria-expanded={binOpen}
                    onClick={() => setBinUserOpen(!binOpen)}
                  >
                    <I n="chev" />
                    <StateSign state="bin" word />
                    <small>{grouped.bin.length}</small>
                  </button>
                  <SettingsFold open={binOpen}>
                    <div class="pb-list-rows">
                      {grouped.bin.map(({ item }) => {
                        const key = 'bin:' + item.address;
                        const date = formatPageDate(item.time);
                        return (
                          <button
                            key={item.address}
                            type="button"
                            class="pb-list-row pb-list-bin-row"
                            data-list-bin={item.address}
                            data-state="bin"
                            data-selected={selected === key || undefined}
                            onClick={() => {
                              setSelected(key);
                              onOpenBinItem(item);
                            }}
                          >
                            {item.page ? (
                              <span class="kit-miniature pb-list-still">
                                <Thumbnail page={item.page} stills={stills} />
                              </span>
                            ) : (
                              <span class="pb-find-icon-slot" aria-hidden="true">
                                <I n="pad" />
                              </span>
                            )}
                            <span class="pb-list-identity">
                              <b class="pb-list-title">
                                <Highlight text={item.title} query={query} />
                              </b>
                              <span class="pb-list-addr">
                                <Highlight text={item.kind === 'note' ? (item.noteCard ?? 'Project') : item.address} query={query} />
                              </span>
                            </span>
                            <span class="pb-list-desc" />
                            <span class="pb-list-actions" />
                            <StateSign state="bin" word />
                            <span class="pb-list-made">
                              <MakerGlyph maker={item.maker} size={16} />
                              <span>{makerLabel(item.maker)}</span>
                            </span>
                            <time class="pb-list-date" dateTime={date.dateTime}>
                              {date.label}
                            </time>
                          </button>
                        );
                      })}
                    </div>
                  </SettingsFold>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
