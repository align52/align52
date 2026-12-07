import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PagePiece } from '../../../../core/proto/protocol.ts';
import { nextFrame } from '../../frame.ts';
import { PieceOutline, Row, RowList, type PageSection } from '../../kit/index.ts';
import { enableTextStillScroll, suppressDuplicateTitle } from '../forms/text/frame.ts';
import { fitSketchPaper, paint, shell } from '../display.ts';
import { measurePieces, pieceAtPoint, resolvePieceName, type PieceBox } from './piece.ts';
import './person.css';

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
  selected?: string;
  textStill?: boolean;
  disclosure?: boolean;
  sketch?: boolean;
  jumpTo?: { piece: string; seq: number };
  onSections?: (sections: PageSection[]) => void;
  onActivePiece?: (piece: string | undefined) => void;
  onEscape?: () => void;
  onPoint: (address: string) => void;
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

/** Replace only the board's still surface; the existing Run action continues to own the live surface. */
export function PointableStill({
  name, title, suppressTitle = true, form, markup, pieces, wholePiece, selected, onPoint,
  textStill, disclosure, sketch, jumpTo, onSections, onActivePiece, onEscape,
}: StillProps) {
  const host = useRef<HTMLDivElement>(null), frame = useRef<HTMLIFrameElement>(null);
  const [doc, loaded] = useState<Document | null>(null);
  const [boxes, setBoxes] = useState<PieceBox[]>([]);
  const [suppressedPiece, setSuppressedPiece] = useState<string>();
  const lastSectionsKey = useRef('');
  const callbacks = useRef({ onSections, onActivePiece, onEscape });
  callbacks.current = { onSections, onActivePiece, onEscape };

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
    callbacks.current.onActivePiece?.(match.piece);
  }, [doc, jumpTo?.seq, jumpTo?.piece, pieces]);

  useLayoutEffect(() => {
    if (!doc?.body || !frame.current || !host.current) return;
    const container = host.current, iframe = frame.current;
    const measure = (): PieceBox[] => {
      if (!wholePiece) return measurePieces(doc.body, container, name, { form, declared: pieces, iframe });
      const rect = doc.body.getBoundingClientRect();
      return [{ piece: wholePiece, fullName: name + '/' + wholePiece,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height } }];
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
    const point = (e: MouseEvent) => {
      const field = iframe.getBoundingClientRect(), parent = container.getBoundingClientRect();
      const box = pieceAtPoint(measure(), e.clientX + field.left - parent.left, e.clientY + field.top - parent.top);
      if (box) onPoint(box.fullName);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if ((e.target as Element | null)?.closest('input, textarea, select, [contenteditable]')) return;
      if (callbacks.current.onEscape) {
        e.preventDefault();
        callbacks.current.onEscape();
      }
    };
    refresh();
    reportActive();
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    observer.observe(doc.body);
    for (const el of doc.querySelectorAll('[data-piece], h1, h2, h3, h4, h5, h6, img')) observer.observe(el);
    doc.addEventListener('scroll', onScroll, true);
    doc.addEventListener('click', point, true);
    doc.addEventListener('keydown', onKey);
    return () => {
      sync.cancel();
      onScroll.cancel();
      observer.disconnect();
      doc.removeEventListener('scroll', onScroll, true);
      doc.removeEventListener('click', point, true);
      doc.removeEventListener('keydown', onKey);
    };
  }, [doc, name, markup, pieces, form, wholePiece, onPoint, textStill, title, suppressTitle]);

  const located = new Set(boxes.map(box => box.piece));
  const hiddenTitle = suppressedPiece ? resolvePieceName(suppressedPiece, pieces) : undefined;
  const unplaced = doc && !wholePiece
    ? pieces.filter(piece => !located.has(piece.name) && piece.name !== hiddenTitle)
    : [];
  return <div class="person-still-pane"><div ref={host} class="person-still">
    <iframe ref={frame} data-mode="still" aria-label={name} sandbox="allow-same-origin" referrerPolicy="no-referrer"
      srcDoc={shell} onLoad={() => loaded(frame.current?.contentDocument ?? null)} />
    {boxes.map((box, i) => <PieceOutline key={i} rect={box.rect} address={box.fullName}
      selected={selected === box.fullName} onPoint={onPoint} />)}
  </div>
    {!!unplaced.length && <div class="person-declared"><RowList label="Declared pieces">
      {unplaced.map(piece => {
        const address = name + '/' + piece.name;
        return <Row key={address} label={piece.name} value={selected === address ? 'Selected' : undefined}
          says={'Select ' + address} onPress={() => onPoint(address)} />;
      })}
    </RowList></div>}
  </div>;
}
