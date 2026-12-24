import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Field, Key, Mark, StateSign } from '../../kit/index.ts';
import { I } from '../../ui.tsx';
import { SettingsFold } from '../../workspace/settings-fold.tsx';
import {
  boardStateWord,
  highlightMatches,
  searchBoard,
  type AreaFindHit,
  type BinFindHit,
  type FindHit,
  type NoteFindHit,
  type PageFindHit,
  type SearchInput,
} from './find.ts';
import { toKitState } from './model.ts';
import { Thumbnail } from './thumbnail.tsx';
import type { BoardStills } from './wire.ts';

/** Maker's own mark, including the person outline for `you` (matching CardLeaf). */
export function MakerGlyph({ maker, size = 16 }: { maker: string; size?: number }) {
  if (maker.trim().toLowerCase() === 'you') {
    return (
      <svg
        class="kit-mark pb-you-mark"
        width={size}
        height={size}
        viewBox="0 0 16 16"
        aria-hidden="true"
        fill="none"
        stroke="currentColor"
        stroke-width="1.4"
      >
        <circle cx="8" cy="5" r="2.6" />
        <path d="M3 14a5 5 0 0 1 10 0" />
      </svg>
    );
  }
  return <Mark maker={maker} size={size} />;
}

/** Highlight matched query tokens in `--lit-ice` while inheriting the parent text role. */
export function Highlight({ text, query }: { text: string; query: string }) {
  const parts = highlightMatches(text, query);
  return (
    <>
      {parts.map((part, i) =>
        part.hit ? (
          <mark key={i} class="pb-match">
            {part.text}
          </mark>
        ) : (
          part.text
        ),
      )}
    </>
  );
}

function PageAddressSpan({ area, name, query }: { area?: string | null; name: string; query: string }) {
  if (!area) {
    return (
      <span class="pb-find-addr">
        <strong>
          <Highlight text={name} query={query} />
        </strong>
      </span>
    );
  }
  return (
    <span class="pb-find-addr">
      <Highlight text={area} query={query} />/
      <strong>
        <Highlight text={name} query={query} />
      </strong>
    </span>
  );
}

type NavEntry =
  | { kind: 'hit'; hit: FindHit }
  | { kind: 'bin-toggle' };

export interface BoardFindPanelProps {
  query: string;
  onQuery: (value: string) => void;
  input: SearchInput;
  stills: BoardStills;
  onChoose: (hit: FindHit) => void;
  onClose: () => void;
  onClear: () => void;
  /** Keep focus on the input when reopened via shortcut/key. */
  focusSeq: number;
}

/** Floating search surface over the Board canvas (variant B's look, opened from A's head key or "/"). */
export function BoardFindPanel({
  query,
  onQuery,
  input,
  stills,
  onChoose,
  onClose,
  onClear,
  focusSeq,
}: BoardFindPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const result = useMemo(() => searchBoard(query, input), [query, input]);
  const hasQuery = query.trim().length > 0;
  const [binState, setBinState] = useState<{ query: string; open: boolean | null }>({ query, open: null });
  const binUserOpen = binState.query === query ? binState.open : null;
  const setBinUserOpen = (open: boolean) => setBinState({ query, open });
  const binOpen = hasQuery && result.bin.length > 0 && (binUserOpen ?? result.live.length === 0);

  const navItems: NavEntry[] = useMemo(() => {
    if (!hasQuery) {
      return result.recent.map((hit) => ({ kind: 'hit', hit }));
    }
    const items: NavEntry[] = result.live.map((hit) => ({ kind: 'hit', hit }));
    if (result.bin.length > 0) {
      items.push({ kind: 'bin-toggle' });
      if (binOpen) {
        for (const hit of result.bin) items.push({ kind: 'hit', hit });
      }
    }
    return items;
  }, [hasQuery, result, binOpen]);

  // First match is chosen automatically while typing; empty query starts unchosen until arrowed.
  const defaultIndex = !hasQuery
    ? -1
    : result.live.length > 0
      ? 0
      : result.bin.length > 0 && binOpen
        ? 1
        : -1;
  const [navState, setNavState] = useState<{ query: string; index: number }>({ query, index: defaultIndex });
  const activeIndex = navState.query === query ? navState.index : defaultIndex;
  const setActiveIndex = (next: number | ((cur: number) => number)) => {
    setNavState((prev) => {
      const cur = prev.query === query ? prev.index : defaultIndex;
      return { query, index: typeof next === 'function' ? next(cur) : next };
    });
  };

  // Keep active index clamped when items change.
  const clampedIndex = activeIndex >= navItems.length ? navItems.length - 1 : activeIndex;

  useLayoutEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.select();
  }, [focusSeq]);

  // Scroll active row into view inside the floating panel.
  useLayoutEffect(() => {
    if (clampedIndex < 0) return;
    const el = resultsRef.current?.querySelector<HTMLElement>(`[data-nav-index="${clampedIndex}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [clampedIndex]);

  // Clicking outside the floating panel (and outside the search key that toggles it) closes search.
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest('.pb-find-key')) return;
      onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [onClose]);

  const move = (delta: number) => {
    if (!navItems.length) return;
    setActiveIndex((cur) => {
      if (cur < 0) return delta > 0 ? 0 : navItems.length - 1;
      return (cur + delta + navItems.length) % navItems.length;
    });
  };

  const activate = (entry: NavEntry | undefined) => {
    if (!entry) return;
    if (entry.kind === 'bin-toggle') {
      const next = !binOpen;
      setBinUserOpen(next);
      if (next) {
        // Step onto the first binned match right after the toggle header.
        const idx = result.live.length + 1;
        setActiveIndex(idx);
      }
      return;
    }
    onChoose(entry.hit);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
      return;
    }
    if (e.key === 'Enter') {
      if (clampedIndex >= 0 && navItems[clampedIndex]) {
        e.preventDefault();
        activate(navItems[clampedIndex]);
      } else if (!hasQuery && result.recent.length > 0) {
        e.preventDefault();
        onChoose(result.recent[0]!);
      }
    }
  };

  const activeEntry = clampedIndex >= 0 ? navItems[clampedIndex] : undefined;
  const activeId =
    activeEntry?.kind === 'hit'
      ? `${listId}-${activeEntry.hit.id}`
      : activeEntry?.kind === 'bin-toggle'
        ? `${listId}-bin-toggle`
        : undefined;

  const renderPageHit = (hit: PageFindHit, navIdx: number) => {
    const chosen = clampedIndex === navIdx;
    return (
      <button
        key={hit.id}
        id={`${listId}-${hit.id}`}
        type="button"
        role="option"
        aria-selected={chosen}
        data-nav-index={navIdx}
        data-chosen={chosen || undefined}
        data-hit-kind="page"
        data-hit-address={hit.address}
        class="pb-find-hit"
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActiveIndex(navIdx)}
        onClick={() => onChoose(hit)}
      >
        <span class="kit-miniature pb-find-still">
          <Thumbnail page={hit.page} stills={stills} />
        </span>
        <span class="pb-find-identity">
          <b class="pb-find-title">
            <Highlight text={hit.page.title} query={query} />
          </b>
          <PageAddressSpan area={hit.page.area} name={hit.page.name} query={query} />
        </span>
        {hit.page.publication ? <span class="publication-stamp"><I n="check"/>Published</span> :
          <StateSign state={toKitState(hit.page.state)} word label={boardStateWord(hit.page.state)} />}
        {!hit.page.publication?.foreign && <MakerGlyph maker={hit.page.maker.agent} size={16} />}
      </button>
    );
  };

  const renderAreaHit = (hit: AreaFindHit, navIdx: number) => {
    const chosen = clampedIndex === navIdx;
    const summary = `${hit.total} ${hit.total === 1 ? 'page' : 'pages'}${hit.draft ? '　' + hit.draft + (hit.draft === 1 ? ' draft' : ' drafts') : ''}`;
    return (
      <button
        key={hit.id}
        id={`${listId}-${hit.id}`}
        type="button"
        role="option"
        aria-selected={chosen}
        data-nav-index={navIdx}
        data-chosen={chosen || undefined}
        data-hit-kind="area"
        data-hit-address={hit.area}
        class="pb-find-hit pb-find-area"
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActiveIndex(navIdx)}
        onClick={() => onChoose(hit)}
      >
        <span class="pb-find-icon-slot" aria-hidden="true">
          <I n="board" />
        </span>
        <span class="pb-find-identity">
          <b class="pb-find-title">
            <Highlight text={hit.area} query={query} />
          </b>
          <span class="pb-find-area-counts">{summary}</span>
        </span>
        <span class="pb-find-kind">Area</span>
      </button>
    );
  };

  const renderNoteHit = (hit: NoteFindHit, navIdx: number) => {
    const chosen = clampedIndex === navIdx;
    const holderParts = hit.holder?.split('/');
    const holderArea = holderParts && holderParts.length > 1 ? holderParts[0] : null;
    const holderName = holderParts && holderParts.length > 1 ? holderParts.slice(1).join('/') : hit.holder;
    return (
      <button
        key={hit.id}
        id={`${listId}-${hit.id}`}
        type="button"
        role="option"
        aria-selected={chosen}
        data-nav-index={navIdx}
        data-chosen={chosen || undefined}
        data-hit-kind="note"
        data-hit-address={hit.holder ?? 'Project'}
        data-hit-note={hit.note.id}
        class="pb-find-hit"
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActiveIndex(navIdx)}
        onClick={() => onChoose(hit)}
      >
        <span class="pb-find-icon-slot" aria-hidden="true">
          <I n="pad" />
        </span>
        <span class="pb-find-identity">
          <b class="pb-find-title">
            <Highlight text={hit.excerpt} query={query} />
          </b>
          {hit.holder && holderName ? (
            <PageAddressSpan area={holderArea} name={holderName} query={query} />
          ) : (
            <span class="pb-find-addr">Project</span>
          )}
        </span>
        <span class="pb-find-kind">{hit.holder ? 'Page note' : 'Project note'}</span>
        <MakerGlyph maker={hit.note.maker.agent} size={16} />
      </button>
    );
  };

  const renderBinHit = (hit: BinFindHit, navIdx: number) => {
    const chosen = clampedIndex === navIdx;
    const { item } = hit;
    const parts = item.address.split('/');
    const area = item.area;
    const rest = area && item.address.startsWith(area + '/') ? item.address.slice(area.length + 1) : item.address;
    return (
      <button
        key={hit.id}
        id={`${listId}-${hit.id}`}
        type="button"
        role="option"
        aria-selected={chosen}
        data-nav-index={navIdx}
        data-chosen={chosen || undefined}
        data-hit-kind="bin"
        data-hit-address={item.address}
        class="pb-find-hit pb-find-bin-hit"
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActiveIndex(navIdx)}
        onClick={() => onChoose(hit)}
      >
        {item.page ? (
          <span class="kit-miniature pb-find-still">
            <Thumbnail page={item.page} stills={stills} />
          </span>
        ) : (
          <span class="pb-find-icon-slot" aria-hidden="true">
            <I n="pad" />
          </span>
        )}
        <span class="pb-find-identity">
          <b class="pb-find-title">
            <Highlight text={item.title} query={query} />
          </b>
          {item.kind === 'note' ? (
            <span class="pb-find-addr">{item.noteCard ?? 'Project'}</span>
          ) : (
            <PageAddressSpan area={area} name={parts.length > 1 ? rest : item.address} query={query} />
          )}
        </span>
        <StateSign state="bin" word />
        <MakerGlyph maker={item.maker} size={16} />
      </button>
    );
  };

  const binToggleIdx = result.live.length;
  let body: ComponentChildren;
  if (!hasQuery) {
    body = (
      <>
        <div class="pb-find-group">Recently changed</div>
        {result.recent.map((hit, i) => renderPageHit(hit, i))}
      </>
    );
  } else if (result.live.length === 0 && result.bin.length === 0) {
    body = (
      <div class="pb-find-empty" role="status">
        <span>No matches</span>
        <Key
          onClick={() => {
            onClear();
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          Clear search
        </Key>
      </div>
    );
  } else {
    body = (
      <>
        {result.live.map((hit, i) =>
          hit.kind === 'page'
            ? renderPageHit(hit, i)
            : hit.kind === 'area'
              ? renderAreaHit(hit, i)
              : renderNoteHit(hit, i),
        )}
        {result.bin.length > 0 && (
          <>
            <button
              id={`${listId}-bin-toggle`}
              type="button"
              class="pb-find-group pb-find-bin-head"
              data-nav-index={binToggleIdx}
              data-chosen={clampedIndex === binToggleIdx || undefined}
              aria-expanded={binOpen}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActiveIndex(binToggleIdx)}
              onClick={() => setBinUserOpen(!binOpen)}
            >
              <I n="chev" />
              <StateSign state="bin" word />
              <span class="pb-find-bin-count">{result.bin.length}</span>
            </button>
            <SettingsFold open={binOpen}>
              <div class="pb-find-bin-list">
                {result.bin.map((hit, j) => renderBinHit(hit, binToggleIdx + 1 + j))}
              </div>
            </SettingsFold>
          </>
        )}
      </>
    );
  }

  return (
    <div ref={panelRef} class="pb-find" role="search" aria-label="Find on board" onKeyDown={onKeyDown}>
      <div class="pb-find-line">
        <Field
          inputRef={inputRef}
          hint="Page, area or note"
          placeholder="Page, area or note"
          label="Find on board"
          value={query}
          onInput={onQuery}
          class="pb-find-field"
          inputProps={{
            'aria-expanded': true,
            'aria-controls': listId,
            'aria-activedescendant': activeId,
            'aria-autocomplete': 'list',
          }}
        />
        {hasQuery && (
          <span class="pb-find-tally" role="status">
            {result.tally}
          </span>
        )}
        <Key
          rank="quiet"
          icon={<I n="x" />}
          cap="esc"
          class="pb-find-close"
          aria-label="Close search"
          onClick={onClose}
        />
      </div>
      <div ref={resultsRef} id={listId} class="pb-find-results" role="listbox" aria-label="Search matches">
        {body}
      </div>
    </div>
  );
}
