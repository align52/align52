import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PagePiece } from '../../../../core/proto/protocol.ts';
import { PieceOutline, Row, RowList } from '../../kit/index.ts';
import { enableTextStillScroll } from '../forms/text/frame.ts';
import { fitSketchPaper, paint, shell } from '../display.ts';
import { measurePieces, pieceAtPoint, type PieceBox } from './piece.ts';
import './person.css';

export interface StillProps {
  name: string;
  form: string;
  markup: string;
  /** Metadata from the displayed revision, restricted to pieces of this source file. */
  pieces: readonly PagePiece[];
  wholePiece?: string;
  selected?: string;
  textStill?: boolean;
  disclosure?: boolean;
  sketch?: boolean;
  onPoint: (address: string) => void;
}

/** Replace only the board's still surface; the existing Run action continues to own the live surface. */
export function PointableStill({ name, form, markup, pieces, wholePiece, selected, onPoint, textStill, disclosure, sketch }: StillProps) {
  const host = useRef<HTMLDivElement>(null), frame = useRef<HTMLIFrameElement>(null);
  const [doc, loaded] = useState<Document | null>(null);
  const [boxes, setBoxes] = useState<PieceBox[]>([]);
  useLayoutEffect(() => {
    if (!doc?.body) return;
    paint(doc, markup, false, disclosure);
    if (sketch) fitSketchPaper(doc);
    if (textStill) enableTextStillScroll(doc);
  }, [doc, markup, disclosure, textStill, sketch]);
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
    const point = (e: MouseEvent) => {
      const field = iframe.getBoundingClientRect(), parent = container.getBoundingClientRect();
      const box = pieceAtPoint(measure(), e.clientX + field.left - parent.left, e.clientY + field.top - parent.top);
      if (box) onPoint(box.fullName);
    };
    refresh();
    const observer = new ResizeObserver(() => {
      if (textStill) enableTextStillScroll(doc);
      refresh();
    });
    observer.observe(container);
    observer.observe(doc.body);
    for (const el of doc.querySelectorAll('[data-piece], h1, h2, h3, h4, h5, h6, img')) observer.observe(el);
    doc.addEventListener('scroll', refresh, true);
    doc.addEventListener('click', point, true);
    return () => {
      observer.disconnect();
      doc.removeEventListener('scroll', refresh, true);
      doc.removeEventListener('click', point, true);
    };
  }, [doc, name, markup, pieces, form, wholePiece, onPoint, textStill]);
  const located = new Set(boxes.map(box => box.piece));
  const unplaced = doc && !wholePiece ? pieces.filter(piece => !located.has(piece.name)) : [];
  return <div class="person-still-pane"><div ref={host} class="person-still">
    <iframe ref={frame} data-mode="still" title={name} sandbox="allow-same-origin" referrerPolicy="no-referrer"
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
