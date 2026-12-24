// A page as it is shown: its header (maker's mark, title, name, state, maker and date aligned on one grid),
// its quiet one-line tab head (clickable area breadcrumb, copyable page address, active section picker,
// state/maker/date, and action keys that wrap as a single group when narrow), the closed frame it opens in,
// and the thumbnail a tile shows at the one proportion.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { nextFrame } from '../frame.ts';
import { duration } from '../motion/timing.ts';
import { middle } from '../way.ts';
import { Mark } from './mark.tsx';
import { Key } from './key.tsx';
import { I } from '../ui.tsx';
import { Name } from './name.tsx';
import { ChangedSign, StateSign, type PageState } from './state.tsx';

export interface PageFacts {
  title: string;
  /** The readable name, such as start-button. */
  name: string;
  state: PageState;
  /** The maker's product id (marks.ts) and the maker as the person reads it. */
  maker: string;
  by: string;
  /** The date as it is shown (“14 Nov”, “today 14:12”) and as a machine reads it. */
  date: string;
  dateTime?: string;
  changed?: boolean;
  fileCount?: number;
  /** Optional live count of marked and open parts (only when a page has answerable parts). */
  tally?: ComponentChildren;
  /** String key whose change triggers head layout re-measurement when `tally` updates. */
  tallyKey?: string;
  actions?: ComponentChildren;
}

export interface PageSection {
  /** Normalized piece address segment. */
  piece: string;
  /** Readable section label shown in the compact jump list and breadcrumb. */
  label: string;
}

export interface PageTabFacts {
  publishing?: boolean;
  readOnly?: boolean;
  title: string;
  /** Full copyable qualified address (`area/page`, `page`, or `…/piece`). */
  name: string;
  /** Base page address (`area/page` or `page`). Defaults to `name`. */
  pageAddress?: string;
  /** Optional area segment (`page.area`). Clicking frames that area on the board. */
  area?: string | null;
  /** Piece opened, pointed at, or currently scrolled into view. */
  piece?: string;
  /** Readable label for `piece` when different from its slug. */
  pieceLabel?: string;
  /** Multi-section jump list for long pages. */
  sections?: readonly PageSection[];
  state: PageState;
  by: string;
  date: string;
  dateTime?: string;
  changed?: boolean;
  fileCount?: number;
  /** Optional live count of marked and open parts (only when a page has answerable parts). */
  tally?: ComponentChildren;
  /** String key whose change triggers head layout re-measurement when `tally` updates. */
  tallyKey?: string;
  actions?: ComponentChildren;
  onArea?: (area: string) => void;
  onJump?: (piece: string) => void;
  onCopy?: (name: string) => void | Promise<void>;
}

const CODE_CHAR_PX = 7.9;
const UI_CHAR_PX = 6.3;
const MIN_SEG_CHARS = 5;
const PIECE_SHRINK_FIRST = 8;

/** Split a qualified base address into area (if any) and unqualified page segment. */
export function splitPageAddress(base: string, area?: string | null): { area?: string; page: string } {
  if (area && base.startsWith(area + '/')) return { area, page: base.slice(area.length + 1) };
  const slash = base.indexOf('/');
  if (slash > 0) return { area: base.slice(0, slash), page: base.slice(slash + 1) };
  return { page: base };
}

/** Shorten breadcrumb segments in the middle to fit `availablePx` without ever clipping the copy key. */
export function fitBreadcrumb(
  segments: { area?: string; page: string; piece?: string },
  availablePx: number,
  hasSectionMenu: boolean,
): { area?: string; page: string; piece?: string } {
  const chevrons = (segments.area ? 1 : 0) + (segments.piece ? 1 : 0);
  const fixedPx = chevrons * 16 + 22 + (hasSectionMenu ? 15 : 0) + 8;
  const budget = Math.max(72, availablePx - fixedPx);

  const lens = {
    area: segments.area ? [...segments.area].length : 0,
    page: [...segments.page].length,
    piece: segments.piece ? [...segments.piece].length : 0,
  };
  const used = () => (lens.area + lens.page) * CODE_CHAR_PX + lens.piece * UI_CHAR_PX;

  while (used() > budget) {
    if (lens.piece > PIECE_SHRINK_FIRST) {
      lens.piece--;
      continue;
    }
    const keys = (['piece', 'page', 'area'] as const).filter((k) => lens[k] > MIN_SEG_CHARS);
    if (!keys.length) break;
    let widest = keys[0]!;
    for (const k of keys) if (lens[k] > lens[widest]) widest = k;
    lens[widest]--;
  }

  return {
    area: segments.area ? middle(segments.area, lens.area) : undefined,
    page: middle(segments.page, lens.page),
    piece: segments.piece ? middle(segments.piece, lens.piece) : undefined,
  };
}

const Chevron = () => (
  <svg class="kit-crumb-sep" viewBox="0 0 16 16" aria-hidden="true">
    <path d="M6 3.75L10.25 8 6 12.25" />
  </svg>
);

export function PageHeader({ title, name, state, maker, by, date, dateTime, changed, fileCount, actions, onCopy }: PageFacts & { onCopy?: (name: string) => void | Promise<void> }) {
  return (
    <header class="kit-head kit-pane-head">
      <span class="kit-maker-tile"><Mark maker={maker} size={14}/></span>
      <h1 class="kit-head-title">{title}</h1>
      {actions && <div class="kit-pane-actions">{actions}</div>}
      <div class="kit-head-names"><Name name={name} onCopy={onCopy}/></div>
      <div class="kit-head-facts"><StateSign state={state} word/>{changed && <ChangedSign count={fileCount}/>}
        <span>{by}</span><time dateTime={dateTime}>{date}</time></div>
    </header>
  );
}

/** Quiet one-line header for a page opened inside a workspace tab (the tab already holds the title and close control). */
export function PageTabHead({
  name, title, publishing, readOnly, pageAddress, area: explicitArea, piece, pieceLabel, sections = [], state, by, date, dateTime, changed, fileCount, tally, tallyKey, actions, onArea, onJump, onCopy,
}: PageTabFacts) {
  const headRef = useRef<HTMLElement>(null);
  const factsRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const copyTimer = useRef(0);
  useEffect(() => () => clearTimeout(copyTimer.current), []);

  const hasSectionMenu = sections.length > 1 && Boolean(onJump);
  const base = pageAddress ?? name;
  const split = splitPageAddress(base, explicitArea);
  const activeSection = piece ? sections.find((s) => s.piece === piece) : sections[0];
  const rawPiece = pieceLabel ?? activeSection?.label ?? piece;

  const [fit, setFit] = useState({ wrapActions: false, wrapFacts: false, crumbRoom: 960 });

  useLayoutEffect(() => {
    const head = headRef.current;
    if (!head) return;
    const measure = () => {
      const style = getComputedStyle(head);
      const inner = Math.max(0, head.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0));
      if (!inner) return;
      const gap = 16;
      const factsW = factsRef.current ? Math.ceil(factsRef.current.scrollWidth) : 0;
      const actionsW = actionsRef.current ? Math.ceil(actionsRef.current.scrollWidth) : 0;
      const minCrumb = (split.area ? 66 : 0) + 84 + (rawPiece ? 72 : 0) + 36;
      const wrapActions = actionsW > 0 && inner - actionsW - gap - factsW - gap < minCrumb;
      const row1 = wrapActions ? inner : inner - actionsW - gap;
      const wrapFacts = factsW > 0 && row1 - factsW - gap < minCrumb;
      const crumbRoom = Math.max(120, Math.floor(wrapFacts ? inner : row1 - factsW - gap));
      setFit((prev) =>
        prev.wrapActions === wrapActions && prev.wrapFacts === wrapFacts && Math.abs(prev.crumbRoom - crumbRoom) < 4
          ? prev
          : { wrapActions, wrapFacts, crumbRoom },
      );
    };
    measure();
    const sync = nextFrame(measure);
    const observer = new ResizeObserver(sync);
    observer.observe(head);
    if (actionsRef.current) observer.observe(actionsRef.current);
    return () => { sync.cancel(); observer.disconnect(); };
  }, [split.area, split.page, rawPiece, Boolean(actions), changed, fileCount, by, date, tallyKey, publishing, readOnly, title]);

  const closeMenu = () => {
    const menu = menuRef.current;
    if (menu) {
      try { if (menu.matches(':popover-open')) menu.hidePopover(); } catch { /* noop */ }
    }
    setMenuOpen(false);
  };

  const toggleMenu = () => {
    const menu = menuRef.current;
    const trigger = triggerRef.current;
    if (!menu || !trigger) return;
    if (menuOpen) {
      closeMenu();
      return;
    }
    const r = trigger.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(window.innerWidth - 280, Math.round(r.left))) + 'px';
    menu.style.top = Math.round(r.bottom + 4) + 'px';
    try { menu.showPopover(); } catch { /* noop */ }
    setMenuOpen(true);
  };

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (menuRef.current?.contains(target) || triggerRef.current?.contains(target))) return;
      closeMenu();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', closeMenu);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', closeMenu);
    };
  }, [menuOpen]);

  const copy = async () => {
    await (onCopy ? onCopy(name) : navigator.clipboard.writeText(name));
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), duration('--t-linger'));
  };

  const shown = fitBreadcrumb(
    { area: split.area, page: publishing ? title : split.page, piece: rawPiece },
    fit.crumbRoom,
    hasSectionMenu,
  );

  return (
    <header
      ref={headRef}
      class="kit-tab-head" data-publishing={publishing || undefined}
      data-wrap-actions={fit.wrapActions ? '' : undefined}
      data-wrap-facts={fit.wrapFacts ? '' : undefined}
    >
      <div class="kit-tab-trail">
        <nav class="kit-crumb" aria-label="Page location">
          {split.area && (
            <>
              {onArea ? (
                <Key rank="quiet" type="button" class="kit-crumb-link" aria-label={`Show ${split.area} on board`} onClick={() => onArea(split.area!)}>
                  <span>{shown.area}</span>
                </Key>
              ) : (
                <span class="kit-crumb-area">{shown.area}</span>
              )}
              <Chevron />
            </>
          )}
          <Key rank="quiet"
            type="button"
            class="kit-crumb-copy"
            data-copied={copied ? '' : undefined}
            aria-label={copied ? `Copied ${name}` : `Copy the name ${name}`}
            onClick={() => void copy()}
          >
            <span class="kit-crumb-page">{shown.page}</span>
            <I n={copied ? "check" : "copy"}/>
          </Key>
          {rawPiece && (
            <>
              <Chevron />
              {hasSectionMenu ? (
                <Key rank="quiet"
                  ref={triggerRef}
                  type="button"
                  class="kit-crumb-section"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-label="Page sections"
                  onClick={toggleMenu}
                >
                  <span>{shown.piece}</span>
                  <I n="chev-down" />
                </Key>
              ) : (
                <span class="kit-crumb-piece">{shown.piece}</span>
              )}
            </>
          )}
        </nav>
        <div ref={factsRef} class="kit-head-facts">
          {readOnly ? <span>Read only</span> : <StateSign state={state} word />}
          {changed && <ChangedSign count={fileCount} />}
          {!publishing && <><span>{by}</span><time dateTime={dateTime}>{date}</time></>}
          {tally}
        </div>
      </div>
      {actions && <div ref={actionsRef} class="kit-pane-actions">{actions}</div>}
      {hasSectionMenu && (
        <div ref={menuRef} popover="manual" data-picker role="menu" aria-label="Page sections" class="surface-menu kit-section-menu">
          {sections.map((section) => {
            const active = section.piece === (piece ?? sections[0]?.piece);
            return (
              <button
                key={section.piece}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                class="kit-section-item"
                data-active={active ? '' : undefined}
                onClick={() => {
                  closeMenu();
                  onJump?.(section.piece);
                }}
              >
                <span>{section.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </header>
  );
}

/** The frame of an opened page: it fills the pane it stands in. */
export function PageFrame({ children, onCopy, ...facts }: PageFacts & { children: ComponentChildren; onCopy?: (name: string) => void | Promise<void> }) {
  return (
    <section class="kit-frame" aria-label={facts.title}>
      <PageHeader {...facts} onCopy={onCopy} />
      <div class="kit-frame-page">{children}</div>
    </section>
  );
}

/** The frame of a page opened as a workspace tab: one quiet breadcrumb/facts/actions line over the full page surface. */
export function PageTabFrame({ children, ...facts }: PageTabFacts & { children: ComponentChildren }) {
  return (
    <section class="kit-frame kit-tab-frame" aria-label={facts.title}>
      <PageTabHead {...facts} />
      <div class="kit-frame-page">{children}</div>
    </section>
  );
}

/** The thumbnail: the page area at its nominal size (kit.css --kit-page-w by --kit-page-h), drawn at the tile's
 *  width. It takes no pointer and no keyboard. `src` shows a stored picture of the page in its place. */
export function Thumb({ children, src }: { children?: ComponentChildren; src?: string }) {
  return (
    <div class="kit-thumb" aria-hidden="true">
      {src ? <img src={src} alt="" draggable={false} /> : <div class="kit-thumb-page" inert>{children}</div>}
    </div>
  );
}
