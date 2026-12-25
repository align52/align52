// The still frame and the app's own answering layer drawn over and beside it from measured part boxes.
// The still iframe itself is never altered.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AnswerMark, PageAnswer, PageAnswersSpec, PagePiece } from '../../../../core/proto/protocol.ts';
import { nextFrame } from '../../frame.ts';
import { Field, Key, type PageSection } from '../../kit/index.ts';
import { measureLineWidth } from '../../kit/field.tsx';
import { I } from '../../ui.tsx';
import { enableTextStillScroll, suppressDuplicateTitle } from '../forms/text/frame.ts';
import { fitSketchPaper, paint, shell } from '../display.ts';
import { markStatusWord } from './answers.ts';
import {
  computeRemarkEditorPlacement, coveredControls, fieldOf, isFlatRow, measurePieces, pieceAtPoint, placeCorners, plainGround, resolvePieceName,
  truncateAtWord, type PieceBox, type PieceRect,
} from './piece.ts';
import './person.css';

export interface StillAnswerHandlers {
  /** Optional mark specification when the page has answerable parts. */
  spec?: PageAnswersSpec | null;
  /** Current per-version answer state from core. */
  answer?: PageAnswer | null;
  /** Loaded SVG markup per piece name (keyed by piece slug). */
  sketchSvgs?: Readonly<Record<string, string>>;
  /** Set or clear a mark (`null` clears back to open). */
  onMark: (piece: string, mark: string | null) => void;
  /** Save or clear a remark (empty string clears). */
  onRemark: (piece: string, text: string) => void;
  /** Open the part drawing dialog (`piece` is the part slug). */
  onDraw: (piece: string) => void;
}

export interface StillProps {
  name: string;
  title?: string;
  /** Remove a leading heading matching `title` (used when `PageHeader` displays the title above the still). */
  suppressTitle?: boolean;
  form: string;
  markup: string;
  /** Metadata from the displayed revision, restricted to pieces of this source file. */
  pieces: readonly PagePiece[];
  wholePiece?: string;
  textStill?: boolean;
  disclosure?: boolean;
  sketch?: boolean;
  jumpTo?: { piece: string; seq: number };
  answering?: StillAnswerHandlers;
  /** The page's head offers "Add remark" and "Draw" for the whole page. */
  headAnswers?: boolean;
  onDocument?: (doc: Document | null) => void;
  onSections?: (sections: PageSection[]) => void;
  onActivePiece?: (piece: string | undefined) => void;
  onEscape?: () => void;
}

function findPieceElements(doc: Document, declared: readonly PagePiece[]): { piece: string; label: string; el: Element }[] {
  const out: { piece: string; label: string; el: Element }[] = [];
  const seen = new Set<string>();
  const tagged = [...doc.querySelectorAll('[data-piece]')];
  for (const el of tagged) {
    const raw = el.getAttribute('data-piece')?.trim();
    if (!raw) continue;
    const piece = resolvePieceName(raw, declared);
    if (!piece || seen.has(piece)) continue;
    seen.add(piece);
    const label = (el.textContent ?? '').replace(/\s+/g, ' ').trim() || piece;
    out.push({ piece, label, el });
  }
  return out;
}

function iconForMeaning(meaning: AnswerMark['meaning']) {
  if (meaning === 'keep') return 'check' as const;
  if (meaning === 'drop') return 'x' as const;
  return 'dash' as const;
}

function labelForPiece(piece: string, pieces: readonly PagePiece[]): string {
  const found = pieces.find((p) => p.name === piece);
  return found?.label?.trim() || piece;
}

/** Quoted remark text truncated cleanly at a whole-word boundary with an ellipsis when it exceeds its container. */
export function RemarkQuote({ text, room }: { text: string; room?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(() => `“${text.trim()}”`);

  useLayoutEffect(() => {
    const span = ref.current;
    if (!span) return;
    const update = () => {
      const btn = span.closest<HTMLElement>('.person-remark-read');
      if (!btn) {
        setShown(`“${text.trim()}”`);
        return;
      }
      const cs = getComputedStyle(btn);
      const spanCs = getComputedStyle(span);
      let btnLimit = btn.clientWidth;
      if (room !== undefined) {
        btnLimit = Math.min(room, parseFloat(cs.maxWidth) || room);
      } else if (btn.classList.contains('person-remark-inline')) {
        const railW = btn.parentElement?.clientWidth || 0;
        btnLimit = railW > 0 ? Math.min(380, railW * 0.42) : btn.clientWidth;
      } else if (cs.maxWidth.endsWith('px')) {
        const maxPx = parseFloat(cs.maxWidth);
        if (Number.isFinite(maxPx) && maxPx > 0) btnLimit = Math.min(btnLimit || maxPx, maxPx);
      }
      const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
      const gap = parseFloat(cs.columnGap) || 8;
      const author = btn.querySelector<HTMLElement>('.person-remark-author');
      const authorW = author ? author.getBoundingClientRect().width : 0;
      const available = btnLimit - pad - authorW - gap - 6;
      if (available <= 24) {
        setShown(`“${text.trim()}”`);
        return;
      }
      const font = spanCs.font || `${spanCs.fontWeight} ${spanCs.fontSize} ${spanCs.fontFamily}`;
      setShown(truncateAtWord(text, available, (s) => measureLineWidth(s, font)));
    };
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    const hostEl = span.closest<HTMLElement>('.person-part, .person-declared-row, .page-whole-answer-row');
    if (hostEl) ro?.observe(hostEl);
    const btnEl = span.closest<HTMLElement>('.person-remark-read');
    if (btnEl && btnEl !== hostEl) ro?.observe(btnEl);
    void document.fonts?.ready?.then(update);
    return () => ro?.disconnect();
  }, [text, room]);

  return (
    <span ref={ref} class="person-remark-quote" data-full-remark={text}>
      {shown}
    </span>
  );
}

/** Whether the app hears what happens inside a frame that may not run scripts. WebKit runs no listener there,
 *  not even the app's own, so in the Mac app the page scrolls without a word. */
let heard: boolean | undefined;
function hearsFrame(doc: Document): boolean {
  if (heard === undefined) {
    let answer = false;
    const listen = () => { answer = true; };
    doc.addEventListener('align52-heard', listen);
    doc.dispatchEvent(new Event('align52-heard'));
    doc.removeEventListener('align52-heard', listen);
    heard = answer;
  }
  return heard;
}

/** Replace only the board's still surface; the existing Run action continues to own the live surface. */
export function PointableStill({
  name,
  title,
  suppressTitle = true,
  form,
  markup,
  pieces,
  wholePiece,
  textStill,
  disclosure,
  sketch,
  jumpTo,
  answering,
  headAnswers,
  onDocument,
  onSections,
  onActivePiece,
  onEscape,
}: StillProps) {
  const host = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [doc, loaded] = useState<Document | null>(null);
  const [boxes, setBoxes] = useState<PieceBox[]>([]);
  const [suppressedPiece, setSuppressedPiece] = useState<string>();
  const [hoveredPiece, setHoveredPiece] = useState<string | null>(null);
  const [focusedPiece, setFocusedPiece] = useState<string | null>(null);
  const [editingPiece, setEditingPiece] = useState<string | null>(null);
  const [remarkDraft, setRemarkDraft] = useState('');
  const lastSectionsKey = useRef('');
  const boxesRef = useRef<PieceBox[]>([]);
  boxesRef.current = boxes;
  /** The page's visible field, measured together with the boxes. */
  const field = useRef<PieceRect>({ left: 0, top: 0, width: 0, height: 0 });
  const refreshRef = useRef<(() => void) | null>(null);
  const followRef = useRef<(() => void) | null>(null);
  const callbacks = useRef({ onDocument, onSections, onActivePiece, onEscape });
  callbacks.current = { onDocument, onSections, onActivePiece, onEscape };

  useEffect(() => {
    callbacks.current.onDocument?.(doc);
    return () => callbacks.current.onDocument?.(null);
  }, [doc]);

  useLayoutEffect(() => {
    if (!doc?.body) return;
    paint(doc, markup, false, disclosure);
    if (sketch) fitSketchPaper(doc);
    const dropped = textStill && suppressTitle && title ? suppressDuplicateTitle(doc, title) : undefined;
    setSuppressedPiece((prev) => (prev === dropped ? prev : dropped));
    if (textStill) enableTextStillScroll(doc);
    let items: PageSection[] = [];
    if (!wholePiece && form === 'markdown') {
      items = findPieceElements(doc, pieces).map(({ piece, label }) => ({ piece, label }));
    } else if (!wholePiece && pieces.length > 1) {
      items = findPieceElements(doc, pieces)
        .filter(({ el }) => /^h[1-6]$|^section$|^article$|^details$/i.test(el.localName))
        .map(({ piece, label }) => ({ piece, label: label.length <= 80 ? label : piece }));
    }
    const key = items.map((s) => `${s.piece}\0${s.label}`).join('\n');
    if (key !== lastSectionsKey.current) {
      lastSectionsKey.current = key;
      callbacks.current.onSections?.(items);
    }
  }, [doc, markup, disclosure, textStill, sketch, title, suppressTitle, wholePiece, form, pieces]);

  useEffect(() => {
    if (!doc?.body || !jumpTo) return;
    const match = findPieceElements(doc, pieces).find((item) => item.piece === jumpTo.piece);
    if (!match) return;
    match.el.scrollIntoView({ block: 'start', behavior: 'instant' as ScrollBehavior });
    refreshRef.current?.();
    callbacks.current.onActivePiece?.(match.piece);
  }, [doc, jumpTo?.seq, jumpTo?.piece, pieces]);

  useLayoutEffect(() => {
    if (!doc?.body || !frame.current || !host.current) return;
    const container = host.current;
    const iframe = frame.current;
    const measure = (): PieceBox[] => {
      field.current = fieldOf(container, iframe);
      if (!wholePiece) return measurePieces(doc.body, container, name, { form, declared: pieces, iframe });
      const rect = doc.body.getBoundingClientRect();
      return [{
        piece: wholePiece,
        fullName: name + '/' + wholePiece,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        ground: plainGround(doc.body),
      }];
    };
    const refresh = () => setBoxes(measure());
    let lastActive: string | undefined;
    const reportActive = () => {
      if (wholePiece || !callbacks.current.onActivePiece) return;
      const items = findPieceElements(doc, pieces).filter(({ el }) =>
        form === 'markdown' || /^h[1-6]$|^section$|^article$|^details$/i.test(el.localName),
      );
      if (items.length <= 1) {
        if (lastActive !== undefined) { lastActive = undefined; callbacks.current.onActivePiece(undefined); }
        return;
      }
      let current = items[0]!.piece;
      for (const item of items) {
        if (item.el.getBoundingClientRect().top <= 48) current = item.piece;
        else break;
      }
      if (current !== lastActive) {
        lastActive = current;
        callbacks.current.onActivePiece(current);
      }
    };
    const sync = nextFrame(() => {
      if (textStill) enableTextStillScroll(doc);
      refresh();
      reportActive();
    });
    const onScroll = nextFrame(() => {
      refresh();
      reportActive();
    });
    refreshRef.current = onScroll;
    refresh();
    reportActive();
    // Where scrolling is silent, look once a frame, but only while the page itself can be scrolled by hand: with the
    // pointer or the focus in it, and until it has come to rest. Over a part the app scrolls the page and knows.
    const marks = hearsFrame(doc) ? [] : wholePiece ? [doc.body] : [...doc.querySelectorAll('[data-piece], h1, h2, h3, h4, h5, h6')];
    const places = () => marks.map((el) => { const r = el.getBoundingClientRect(); return `${r.left} ${r.top}`; }).join();
    let last = places();
    let resting = 0;
    const follow = nextFrame(() => {
      const now = places();
      if (now === last) resting++;
      else {
        last = now;
        resting = 0;
        refresh();
        reportActive();
      }
      if (resting < 20 || iframe.matches(':hover') || document.activeElement === iframe) follow();
    });
    followRef.current = marks.length ? () => { resting = 0; follow(); } : null;
    followRef.current?.();
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    observer.observe(doc.body);
    for (const el of doc.querySelectorAll('[data-piece], h1, h2, h3, h4, h5, h6, img')) observer.observe(el);
    doc.addEventListener('scroll', onScroll, true);
    return () => {
      sync.cancel();
      onScroll.cancel();
      follow.cancel();
      refreshRef.current = null;
      followRef.current = null;
      observer.disconnect();
      doc.removeEventListener('scroll', onScroll, true);
    };
  }, [doc, name, markup, pieces, form, wholePiece, textStill, title, suppressTitle]);

  const spec = answering?.spec ?? undefined;
  const answer = answering?.answer ?? undefined;
  const answerableSet = new Set(spec?.parts ?? []);
  const marksByWord = new Map((spec?.marks ?? []).map((m) => [m.word, m]));
  const anyAnswered = Boolean(
    answer &&
      (Object.keys(answer.marks).length > 0 ||
        Object.keys(answer.remarks).length > 0 ||
        Object.keys(answer.sketches).length > 0),
  );

  // Pick-one sets whose winner is already marked keep: remaining unmarked peers are settled, not open.
  const settledPickOne = new Set<string>();
  if (spec && answer) {
    for (const group of spec.pick_one ?? []) {
      const winner = group.find((p) => {
        const w = answer.marks[p];
        return Boolean(w && marksByWord.get(w)?.meaning === 'keep');
      });
      if (winner) {
        for (const p of group) if (p !== winner && !answer.marks[p]) settledPickOne.add(p);
      }
    }
  }

  const hiddenTitle = suppressedPiece ? resolvePieceName(suppressedPiece, pieces) : undefined;
  /** The only part of a page is the page: its remark and its drawing belong to the head, and are not offered twice. */
  const onlyPart = Boolean(headAnswers) && pieces.filter((piece) => piece.name !== hiddenTitle).length === 1;
  /** Whether a part has keys of its own to offer. What already stands on it can be used either way. */
  const offersKeys = (piece: string) => !onlyPart || answerableSet.has(piece);

  const openRemark = (piece: string) => {
    setRemarkDraft(answer?.remarks[piece] ?? '');
    setEditingPiece(piece);
    setFocusedPiece(piece);
  };

  const commitRemark = (piece: string) => {
    answering?.onRemark(piece, remarkDraft);
    setEditingPiece(null);
    setHoveredPiece(null);
    setFocusedPiece(null);
  };

  const cancelRemark = () => {
    setEditingPiece(null);
    setHoveredPiece(null);
    setFocusedPiece(null);
  };

  const scrollPieceIntoView = (piece: string) => {
    if (!doc) return;
    const match = findPieceElements(doc, pieces).find((item) => item.piece === piece);
    match?.el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior });
    refreshRef.current?.();
  };

  const renderSketchKey = (piece: string, label: string, hasSketch: boolean) => (
    <Key
      rank="quiet"
      icon={<I n={hasSketch ? 'clip' : 'draw'} />}
      aria-label={hasSketch ? `View sketch on ${label}` : `Draw on ${label}`}
      onClick={() => answering?.onDraw(piece)}
    >
      {hasSketch ? 'View sketch' : 'Draw'}
    </Key>
  );

  /** The keys of a part. In a corner "View sketch" stands with the part's mark, whether it is pointed at or not. */
  const renderPartControls = (piece: string, label: string, isActive: boolean, isEditing: boolean, corner = false) => {
    if (!answering || isEditing) return null;
    const isAnswerable = answerableSet.has(piece);
    const currentWord = isAnswerable ? answer?.marks[piece] : undefined;
    const currentMark = currentWord ? marksByWord.get(currentWord) : undefined;
    const remark = answer?.remarks[piece];
    const hasSketch = Boolean(answer?.sketches[piece]);
    const remarkKey = !remark && !onlyPart;
    const sketchKey = hasSketch ? !corner : !onlyPart;

    if (isActive) {
      if (isAnswerable && !currentMark && spec) {
        return (
          <div class="person-part-actions" data-active="">
            <div class="person-part-chooser">
              {spec.marks.map((m, idx) => (
                <Key
                  key={m.word}
                  rank={idx === 0 && m.meaning === 'keep' ? 'ordinary' : 'quiet'}
                  icon={<I n={iconForMeaning(m.meaning)} />}
                  data-mark-meaning={m.meaning}
                  aria-label={`${m.word} ${label}`}
                  onClick={() => answering.onMark(piece, m.word)}
                >
                  {m.word}
                </Key>
              ))}
              {remarkKey && (
                <Key rank="quiet" aria-label={`Add remark on ${label}`} onClick={() => openRemark(piece)}>
                  Add remark
                </Key>
              )}
              {sketchKey && renderSketchKey(piece, label, hasSketch)}
            </div>
          </div>
        );
      }

      if (!remarkKey && !sketchKey) return null;
      return (
        <div class="person-part-actions" data-active="">
          <div class="person-part-chooser">
            {remarkKey && (
              <Key
                rank="ordinary"
                aria-label={`Add remark on ${label}`}
                onClick={() => openRemark(piece)}
              >
                Add remark
              </Key>
            )}
            {sketchKey && renderSketchKey(piece, label, hasSketch)}
          </div>
        </div>
      );
    }

    if (!hasSketch || !sketchKey) return null;
    return <div class="person-part-actions">{renderSketchKey(piece, label, true)}</div>;
  };

  const renderPartStatus = (piece: string, label: string, isEditing: boolean) => {
    if (!answering) return null;
    const isAnswerable = answerableSet.has(piece);
    const currentWord = isAnswerable ? answer?.marks[piece] : undefined;
    const currentMark = currentWord ? marksByWord.get(currentWord) : undefined;
    const showOpen = isAnswerable && !currentMark && anyAnswered && !settledPickOne.has(piece);

    if (isEditing) {
      if (!currentMark) return null;
      return (
        <span class="person-part-status" data-meaning={currentMark.meaning}>
          <I n={iconForMeaning(currentMark.meaning)} />
          <span>{markStatusWord(currentMark)}</span>
        </span>
      );
    }

    if (currentMark) {
      return (
        <button
          type="button"
          class="person-part-status person-part-status-key"
          data-meaning={currentMark.meaning}
          aria-pressed="true"
          aria-label={`Clear ${markStatusWord(currentMark)} on ${label}`}
          onClick={() => answering.onMark(piece, null)}
        >
          <I n={iconForMeaning(currentMark.meaning)} />
          <span>{markStatusWord(currentMark)}</span>
        </button>
      );
    }

    if (showOpen) {
      return (
        <span class="person-part-status" data-meaning="open">
          <span class="person-open-mark" aria-hidden="true">?</span>
          <span>Open</span>
        </span>
      );
    }

    return null;
  };

  const corners = placeCorners(
    boxes,
    field.current,
    (piece) => answerableSet.has(piece) || Boolean(answer?.remarks[piece] || answer?.sketches[piece]),
    (piece) => editingPiece === piece || hoveredPiece === piece || focusedPiece === piece,
  );

  // Controls of two parts never stand over one another: the part in use keeps its own, then the flat rows, then the outer part.
  useLayoutEffect(() => {
    const parts = [...(host.current?.querySelectorAll<HTMLElement>(':scope > .person-part') ?? [])];
    if (!parts.some((part) => part.querySelector(':scope > [data-corner]'))) {
      for (const part of parts) part.removeAttribute('data-yields');
      return;
    }
    const keyed = host.current?.querySelector('.person-part :focus-visible')?.closest('.person-part');
    const rank = (part: HTMLElement) => {
      if ('editing' in part.dataset) return 0;
      if (part === keyed) return 1;
      if (part.dataset.pieceOverlay === hoveredPiece) return 2;
      if ('pointed' in part.dataset) return 3;
      return part.querySelector(':scope > [data-corner]') ? 5 : 4;
    };
    const area = (part: HTMLElement) => part.offsetWidth * part.offsetHeight;
    const order = parts.sort((a, b) => rank(a) - rank(b) || (rank(a) === 5 ? area(b) - area(a) : 0));
    const covered = coveredControls(order.map((part) => [...part.querySelectorAll('.person-part-rail :is(button, form, .person-part-status)')]
      .map((el) => el.getBoundingClientRect())));
    order.forEach((part, index) => part.toggleAttribute('data-yields', covered.has(index)));
  });

  const located = new Set(boxes.map((box) => box.piece));
  const unplaced = doc && !wholePiece
    ? pieces.filter((piece) => !located.has(piece.name) && piece.name !== hiddenTitle &&
      (offersKeys(piece.name) || answer?.remarks[piece.name] || answer?.sketches[piece.name]))
    : [];

  return (
    <div class="person-still-pane">
      <div
        ref={host}
        class="person-still"
        onPointerMove={(e) => {
          if ((e.target as Element | null)?.closest('.person-remark-editor')) return;
          const parent = host.current?.getBoundingClientRect();
          if (!parent) return;
          // A key belongs to its part wherever it stands, also over a part inside or beside it.
          const held = (e.target as Element | null)?.closest('.person-part-rail')?.closest<HTMLElement>('.person-part');
          const piece = held?.dataset.pieceOverlay
            ?? pieceAtPoint(boxesRef.current, e.clientX - parent.left, e.clientY - parent.top)?.piece ?? null;
          setHoveredPiece((prev) => (prev === piece ? prev : piece));
        }}
        onPointerLeave={() => setHoveredPiece(null)}
        onWheel={(e) => {
          if (!doc || e.target === frame.current) return;
          const iframe = frame.current;
          if (!iframe) return;
          const field = iframe.getBoundingClientRect();
          const x = e.clientX - field.left;
          const y = e.clientY - field.top;
          const stack = doc.elementsFromPoint ? doc.elementsFromPoint(x, y) : [];
          let scrolled = false;
          for (const el of stack) {
            const cs = doc.defaultView?.getComputedStyle(el);
            const canY = el.scrollHeight > el.clientHeight && cs && (cs.overflowY === 'auto' || cs.overflowY === 'scroll');
            const canX = el.scrollWidth > el.clientWidth && cs && (cs.overflowX === 'auto' || cs.overflowX === 'scroll');
            if ((canY && e.deltaY !== 0) || (canX && e.deltaX !== 0)) {
              const beforeTop = el.scrollTop;
              const beforeLeft = el.scrollLeft;
              el.scrollBy(e.deltaX, e.deltaY);
              if (el.scrollTop !== beforeTop || el.scrollLeft !== beforeLeft) {
                scrolled = true;
                break;
              }
            }
          }
          if (!scrolled && doc.scrollingElement) {
            const se = doc.scrollingElement;
            const beforeTop = se.scrollTop;
            const beforeLeft = se.scrollLeft;
            se.scrollBy(e.deltaX, e.deltaY);
            scrolled = se.scrollTop !== beforeTop || se.scrollLeft !== beforeLeft;
          }
          if (scrolled) {
            e.preventDefault();
            refreshRef.current?.();
          }
        }}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || e.defaultPrevented) return;
          if ((e.target as Element | null)?.closest('input, textarea, select, [contenteditable]')) return;
          if (callbacks.current.onEscape) {
            e.preventDefault();
            callbacks.current.onEscape();
          }
        }}
      >
        <iframe
          ref={frame}
          data-mode="still"
          aria-label={name}
          sandbox="allow-same-origin"
          referrerPolicy="no-referrer"
          srcDoc={shell}
          onPointerEnter={() => followRef.current?.()}
          onLoad={() => loaded(frame.current?.contentDocument ?? null)}
        />
        {answering && boxes.map((box) => {
          const piece = box.piece;
          const label = labelForPiece(piece, pieces);
          const isAnswerable = answerableSet.has(piece);
          const currentWord = isAnswerable ? answer?.marks[piece] : undefined;
          const currentMark = currentWord ? marksByWord.get(currentWord) : undefined;
          const remark = answer?.remarks[piece];
          const sketchSvg = answering.sketchSvgs?.[piece];
          const isEditing = editingPiece === piece;
          const isActive = isEditing || (offersKeys(piece) && (hoveredPiece === piece || focusedPiece === piece));
          const isDropped = currentMark?.meaning === 'drop';
          const compactRow = isFlatRow(box.rect);
          const corner = corners.get(piece);
          const hasSketch = Boolean(answer?.sketches[piece]);
          const editorPlacement = isEditing
            ? computeRemarkEditorPlacement(
                box.rect,
                boxes.filter((other) => other.piece !== piece).map((other) => other.rect),
                { width: host.current?.clientWidth ?? box.rect.width, height: host.current?.clientHeight ?? box.rect.height },
              )
            : null;
          const renderRemarkForm = (modeClass: string, snapStyle?: Record<string, string>) => (
            <form
              class={`person-remark-editor ${modeClass}`}
              data-editor-mode={editorPlacement?.mode}
              data-unmarked={editorPlacement?.mode === 'rail' && !currentMark ? '' : undefined}
              style={snapStyle}
              onSubmit={(e) => {
                e.preventDefault();
                commitRemark(piece);
              }}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape' && !e.isComposing) {
                  e.preventDefault();
                  cancelRemark();
                }
              }}
            >
              <span class="person-remark-author"><I n="you" />You</span>
              <Field
                autoFocus
                hint={`Remark on ${label}`}
                placeholder="Write a remark"
                value={remarkDraft}
                onInput={setRemarkDraft}
              />
              <Key type="submit">Save remark</Key>
            </form>
          );

          const renderRemark = (modeClass: string, room?: number) => (
            <button
              type="button"
              class={`person-remark-read ${modeClass}`}
              aria-label={`Edit remark on ${label}`}
              onClick={() => openRemark(piece)}
            >
              <span class="person-remark-author"><I n="you" />You</span>
              <RemarkQuote text={remark!} room={room} />
            </button>
          );
          const inlineSketch = sketchSvg && !box.pictureRect && !isEditing && !isActive && (
            <button
              type="button"
              class="person-part-sketch-inline"
              aria-label={`View sketch on ${label}`}
              onClick={() => answering.onDraw(piece)}
              dangerouslySetInnerHTML={{ __html: sketchSvg }}
            />
          );
          const status = renderPartStatus(piece, label, isEditing);

          return (
            <div
              key={piece}
              class="person-part"
              data-piece-overlay={piece}
              data-answerable={isAnswerable ? '' : undefined}
              data-mark={currentWord || undefined}
              data-meaning={currentMark?.meaning}
              data-pointed={isActive ? '' : undefined}
              data-editing={isEditing ? '' : undefined}
              style={{
                left: `${box.rect.left}px`,
                top: `${box.rect.top}px`,
                width: `${box.rect.width}px`,
                height: `${box.rect.height}px`,
                '--part-page': box.ground,
              }}
              onClick={(e) => {
                if (e.target !== e.currentTarget || !doc || !frame.current) return;
                const field = frame.current.getBoundingClientRect();
                const summary = doc.elementFromPoint(e.clientX - field.left, e.clientY - field.top)?.closest('summary');
                const details = summary?.parentElement;
                if (details && details.tagName.toLowerCase() === 'details') {
                  (details as HTMLDetailsElement).open = !(details as HTMLDetailsElement).open;
                  refreshRef.current?.();
                }
              }}
              onFocusIn={() => setFocusedPiece(piece)}
              onFocusOut={(e) => {
                const next = e.relatedTarget as Node | null;
                if (!next || !e.currentTarget.contains(next)) {
                  setFocusedPiece((prev) => (prev === piece ? null : prev));
                }
              }}
            >
              {isDropped && <div class="person-part-scrim" aria-hidden="true" />}
              {isActive && <div class="person-part-wash" aria-hidden="true" />}
              {offersKeys(piece) && (
                <button
                  type="button"
                  class="person-part-focus"
                  aria-label={`Part ${label}`}
                  onFocus={() => {
                    setFocusedPiece(piece);
                    scrollPieceIntoView(piece);
                  }}
                  onClick={(e) => {
                    const first = e.currentTarget.parentElement?.querySelector<HTMLElement>('.person-part-rail button');
                    first?.focus();
                  }}
                />
              )}
              {sketchSvg && box.pictureRect && (
                <button
                  type="button"
                  class="person-part-sketch-thumb"
                  aria-label={`View sketch on ${label}`}
                  style={{
                    left: `${box.pictureRect.left - box.rect.left}px`,
                    top: `${box.pictureRect.top - box.rect.top}px`,
                    width: `${box.pictureRect.width}px`,
                    height: `${box.pictureRect.height}px`,
                  }}
                  onClick={() => answering.onDraw(piece)}
                  dangerouslySetInnerHTML={{ __html: sketchSvg }}
                />
              )}
              {corner ? (
                <div
                  class="person-part-rail"
                  data-corner=""
                  data-unseen={corner.unseen ? '' : undefined}
                  style={{
                    left: `${corner.left}px`,
                    width: `${corner.width}px`,
                    '--corner-down': `${corner.down}px`,
                    '--corner-beside': `${corner.beside}px`,
                    '--corner-room': `${corner.room}px`,
                  }}
                >
                  <div class="person-part-line">
                    <div class="person-part-cluster">
                      {renderPartControls(piece, label, isActive, isEditing, true)}
                      {(hasSketch && !isEditing || remark || isEditing || status) && (
                        <div class="person-part-standing">
                          {inlineSketch}
                          {hasSketch && !isEditing && renderSketchKey(piece, label, true)}
                          {remark && !isEditing && renderRemark('person-remark-corner', corner.room)}
                          {isEditing && renderRemarkForm('person-remark-editor-corner')}
                          {status}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <div class="person-part-rail">
                  {inlineSketch}
                  {renderPartControls(piece, label, isActive, isEditing)}
                  {remark && !isEditing && renderRemark('person-remark-inline')}
                  {isEditing && editorPlacement?.mode === 'rail' && renderRemarkForm('person-remark-editor-rail')}
                  {status}
                </div>
              )}
              {isEditing && editorPlacement?.mode === 'snap' && renderRemarkForm('person-remark-editor-snap', {
                left: `${editorPlacement.rect.left - box.rect.left}px`,
                top: `${editorPlacement.rect.top - box.rect.top}px`,
                width: `${editorPlacement.rect.width}px`,
                height: `${editorPlacement.rect.height}px`,
              })}
            </div>
          );
        })}
      </div>
      {!!unplaced.length && answering && (
        <div class="person-declared" role="region" aria-label="Declared parts">
          {unplaced.map((p) => {
            const piece = p.name;
            const label = p.label?.trim() || piece;
            const isAnswerable = answerableSet.has(piece);
            const currentWord = isAnswerable ? answer?.marks[piece] : undefined;
            const currentMark = currentWord ? marksByWord.get(currentWord) : undefined;
            const remark = answer?.remarks[piece];
            const isEditing = editingPiece === piece;
            const isActive = isEditing || hoveredPiece === piece || focusedPiece === piece;
            return (
              <div
                key={piece}
                class="person-declared-row"
                data-piece-overlay={piece}
                data-meaning={currentMark?.meaning}
                onPointerEnter={() => setHoveredPiece(piece)}
                onPointerLeave={() => setHoveredPiece((prev) => (prev === piece ? null : prev))}
                onFocusIn={() => setFocusedPiece(piece)}
                onFocusOut={(e) => {
                  const next = e.relatedTarget as Node | null;
                  if (!next || !e.currentTarget.contains(next)) {
                    setFocusedPiece((prev) => (prev === piece ? null : prev));
                  }
                }}
              >
                <div class="person-declared-line">
                  <span class="person-declared-name">{label}</span>
                  <div class="person-part-actions">
                    {renderPartControls(piece, label, isActive, isEditing)}
                    {renderPartStatus(piece, label, isEditing)}
                  </div>
                </div>
                {remark && !isEditing && (
                  <button
                    type="button"
                    class="person-remark-read person-remark-declared"
                    aria-label={`Edit remark on ${label}`}
                    onClick={() => openRemark(piece)}
                  >
                    <span class="person-remark-author"><I n="you" />You</span>
                    <RemarkQuote text={remark} />
                  </button>
                )}
                {isEditing && (
                  <form
                    class="person-remark-editor person-remark-editor-inline"
                    onSubmit={(e) => {
                      e.preventDefault();
                      commitRemark(piece);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === 'Escape' && !e.isComposing) {
                        e.preventDefault();
                        cancelRemark();
                      }
                    }}
                  >
                    <span class="person-remark-author"><I n="you" />You</span>
                    <Field
                      autoFocus
                      hint={`Remark on ${label}`}
                      placeholder="Write a remark"
                      value={remarkDraft}
                      onInput={setRemarkDraft}
                    />
                    <Key type="submit">Save remark</Key>
                  </form>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
