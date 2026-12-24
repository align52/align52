// Draw on a declared part or the whole page, reusing the app's drawing tools (DrawingBar,
// shapes, pad-store history, palette). Saves an SVG with both the read-only backdrop and the
// person's editable marks group so "View sketch" re-opens with full Undo/Eraser/Clear support.
import { h } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AnswerMark } from '../../../../core/proto/protocol.ts';
import { Field, Key } from '../../kit/index.ts';
import { I } from '../../ui.tsx';
import { keepStep } from '../../workspace/pad-store.ts';
import { DrawingBar } from '../../workspace/drawing-bar.tsx';
import { clickShape, dragShape, penShortcut, strokeWidth, type PenTool } from '../../workspace/shapes.tsx';
import { blankSketch, resolvePalette, sketchToSvg, strokePath, swatchesOf } from './sketch.ts';
import { markStatusWord } from './answers.ts';
import type { CapturedBackdrop, SketchBounds } from './backdrop.ts';

type Mark = { tag: string; attrs: Record<string, string>; text?: string };
const GEOMETRY = 'd x y x1 y1 x2 y2 width height rx ry cx cy points'.split(' ');
const PAINT = 'fill stroke stroke-width stroke-linecap stroke-linejoin font-size font-family text-anchor dominant-baseline'.split(' ');

function parseExisting(source?: string): { marks: Mark[]; backdrop?: string; bounds?: SketchBounds } {
  if (!source) return { marks: [] };
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.localName !== 'svg') return { marks: [] };
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const bounds =
    vb.length === 4 && vb.every(Number.isFinite) && vb[2]! > 0 && vb[3]! > 0
      ? { x: vb[0]!, y: vb[1]!, w: vb[2]!, h: vb[3]! }
      : undefined;
  const backdropEl = svg.querySelector('g.align52-sketch-backdrop');
  const marksHost = svg.querySelector('g.align52-sketch-marks') ?? svg;
  const marks: Mark[] = [];
  for (const el of marksHost.querySelectorAll('path,line,ellipse,rect,polygon,text')) {
    if (backdropEl && backdropEl.contains(el)) continue;
    const attrs: Record<string, string> = {};
    for (const k of GEOMETRY) if (el.hasAttribute(k)) attrs[k] = el.getAttribute(k)!;
    for (const k of PAINT) {
      const value = el.closest('[' + k + ']')?.getAttribute(k);
      if (value && !/url\s*\(/i.test(value)) attrs[k] = value;
    }
    marks.push({ tag: el.localName, attrs, text: el.localName === 'text' ? el.textContent ?? '' : undefined });
  }
  return { marks, backdrop: backdropEl?.innerHTML, bounds };
}

function fitWithMargin(original: SketchBounds, width: number, height: number): SketchBounds {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  // Leave generous breathing room around the backdrop (like Moment 04) while keeping the picture large.
  const padX = Math.max(24, original.w * 0.12);
  const padY = Math.max(24, original.h * 0.16);
  const targetW = original.w + padX * 2;
  const targetH = original.h + padY * 2;
  const scale = Math.min(safeW / targetW, safeH / targetH);
  const w = safeW / scale;
  const h = safeH / scale;
  return {
    x: original.x + (original.w - w) / 2,
    y: original.y + (original.h - h) / 2,
    w,
    h,
  };
}

function parseMarksFromSnippet(source: string): Mark[] {
  const doc = new DOMParser().parseFromString(source, 'image/svg+xml');
  const marks: Mark[] = [];
  for (const el of doc.documentElement.querySelectorAll('path,line,ellipse,rect,polygon,text')) {
    const attrs: Record<string, string> = {};
    for (const k of GEOMETRY) if (el.hasAttribute(k)) attrs[k] = el.getAttribute(k)!;
    for (const k of PAINT) {
      const value = el.closest('[' + k + ']')?.getAttribute(k);
      if (value && !/url\s*\(/i.test(value)) attrs[k] = value;
    }
    marks.push({ tag: el.localName, attrs, text: el.localName === 'text' ? el.textContent ?? '' : undefined });
  }
  return marks;
}

export interface PartSketchDialogProps {
  /** Human-readable name of the part or "Whole page". */
  targetLabel: string;
  /** Filename shown quietly in the dialog head (e.g. `activity.svg`). */
  fileLabel: string;
  /** Optional active mark on this part, shown quietly in the dialog head. */
  mark?: AnswerMark;
  /** Backdrop captured from the still iframe. */
  backdrop: CapturedBackdrop;
  /** Existing attached SVG markup when re-opening via "View sketch". */
  existingSvg?: string;
  /** Save the composed SVG and attach it to the part or page. */
  onAttach: (svgSource: string) => Promise<void>;
  /** Remove an already-attached sketch. */
  onRemove?: () => Promise<void>;
  close: () => void;
}

export function PartSketchDialog({
  targetLabel,
  fileLabel,
  mark,
  backdrop,
  existingSvg,
  onAttach,
  onRemove,
  close,
}: PartSketchDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [initial] = useState(() => parseExisting(existingSvg));
  const contentBounds = initial.bounds ?? backdrop.bounds;
  const backdropMarkup = initial.backdrop ?? backdrop.innerMarkup;
  const scaleFactor = Math.max(0.5, Math.min(2.4, Math.max(contentBounds.w, contentBounds.h) / 520));

  const [bounds, resize] = useState<SketchBounds>(contentBounds);
  const [marks, draw] = useState<Mark[]>(initial.marks);
  const [tool, choose] = useState<PenTool | 'Eraser'>('free');
  const [weight, weigh] = useState(2);
  const [color, chooseColor] = useState(0);
  const [palette, setPalette] = useState(() => resolvePalette([]));
  const [label, setLabel] = useState<{ x: number; y: number; text: string }>();
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);

  const history = useRef<Mark[][]>([]);
  const ink = useRef<{ id: number; points: [number, number][]; before: Mark[] } | null>(null);
  const current = useRef(marks);
  const replace = (next: Mark[]) => {
    current.current = next;
    draw(next);
  };
  const undo = () => {
    const before = history.current.pop();
    if (before) replace(before);
  };

  const addLabel = () => {
    if (label?.text.trim()) {
      keepStep(history.current, current.current);
      replace([
        ...current.current,
        {
          tag: 'text',
          attrs: {
            x: String(Math.round(label.x)),
            y: String(Math.round(label.y)),
            fill: palette[color]!,
            'font-family': 'system-ui,sans-serif',
            'font-size': String(Math.round(20 * scaleFactor)),
          },
          text: label.text.trim(),
        },
      ]);
    }
    setLabel(undefined);
  };

  useLayoutEffect(() => {
    const el = dialog.current!;
    const sheet = svg.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    const update = () => {
      if (sheet.clientWidth > 0 && sheet.clientHeight > 0) {
        resize(fitWithMargin(contentBounds, sheet.clientWidth, sheet.clientHeight));
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(sheet);
    return () => {
      const hadFocus = el.contains(document.activeElement);
      observer.disconnect();
      el.close();
      if (hadFocus && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  const trace = (event: PointerEvent) => {
    const gesture = ink.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    if (tool === 'Eraser') {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const markEl = hit?.closest('[data-mark]');
      if (markEl && svg.current?.contains(markEl)) {
        const idx = Number(markEl.getAttribute('data-mark'));
        replace(current.current.filter((_, i) => i !== idx));
      }
      return;
    }
    const ctm = svg.current?.getScreenCTM();
    if (!ctm) return;
    const p = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
    gesture.points.push([Math.round(p.x), Math.round(p.y)]);
    if (tool === 'text') {
      setLabel({ x: p.x, y: p.y, text: '' });
      return;
    }
    if (tool !== 'free') {
      const [x, y] = gesture.points[0]!;
      const geom = gesture.points.length === 1 ? clickShape(tool, { x, y }) : dragShape(tool, { x, y }, p, event.shiftKey);
      const draft = blankSketch();
      draft.shapes.push({ ...geom, kind: tool, color, weight, text: '' });
      replace([...gesture.before, ...parseMarksFromSnippet(sketchToSvg(draft, { palette }))]);
      return;
    }
    const stroke = palette[color]!;
    const sw = Math.max(1.5, Math.round(strokeWidth(weight) * scaleFactor * 10) / 10);
    replace([
      ...gesture.before,
      {
        tag: 'path',
        attrs: {
          d: strokePath({ points: gesture.points, color: 0 }),
          stroke,
          fill: 'none',
          'stroke-width': String(sw),
        },
      },
    ]);
  };

  const attach = async () => {
    if (busy || !marks.length) return;
    lock(true);
    fail('');
    try {
      const copy = svg.current!.cloneNode(true) as SVGSVGElement;
      for (const key of copy.getAttributeNames()) {
        if (!['fill', 'stroke-linecap', 'stroke-linejoin'].includes(key)) copy.removeAttribute(key);
      }
      copy.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      copy.setAttribute('class', 'align52-sketch');
      // Export at the backdrop's exact coordinate frame, expanding only if the user's marks extend beyond it.
      let minX = contentBounds.x;
      let minY = contentBounds.y;
      let maxX = contentBounds.x + contentBounds.w;
      let maxY = contentBounds.y + contentBounds.h;
      const marksGroup = svg.current!.querySelector<SVGGElement>('g.align52-sketch-marks');
      if (marksGroup) {
        try {
          const mb = marksGroup.getBBox();
          if (mb.width > 0 || mb.height > 0) {
            const margin = Math.max(6, Math.round(4 * scaleFactor));
            minX = Math.min(minX, Math.floor(mb.x - margin));
            minY = Math.min(minY, Math.floor(mb.y - margin));
            maxX = Math.max(maxX, Math.ceil(mb.x + mb.width + margin));
            maxY = Math.max(maxY, Math.ceil(mb.y + mb.height + margin));
          }
        } catch {
          // getBBox can throw if empty; keep contentBounds.
        }
      }
      copy.setAttribute('viewBox', `${minX} ${minY} ${Math.max(1, maxX - minX)} ${Math.max(1, maxY - minY)}`);
      for (const el of copy.querySelectorAll('[data-mark]')) el.removeAttribute('data-mark');
      const heading = document.createElementNS(copy.namespaceURI, 'title');
      heading.textContent = targetLabel;
      copy.prepend(heading);
      await onAttach(new XMLSerializer().serializeToString(copy));
      close();
    } catch (reason) {
      fail(String(reason));
      lock(false);
    }
  };

  const remove = async () => {
    if (busy || !onRemove) return;
    lock(true);
    fail('');
    try {
      await onRemove();
      close();
    } catch (reason) {
      fail(String(reason));
      lock(false);
    }
  };

  const markIcon = mark?.meaning === 'keep' ? 'check' : mark?.meaning === 'drop' ? 'x' : 'dash';

  return (
    <dialog
      class="person-sketch person-part-sketch"
      ref={dialog}
      aria-label={`Draw on ${targetLabel}`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape' && !e.defaultPrevented && !e.isComposing && !busy) {
          if (label) {
            e.preventDefault();
            setLabel(undefined);
            return;
          }
          e.preventDefault();
          close();
          return;
        }
        if (!(e.target instanceof HTMLInputElement)) {
          const next = penShortcut(e);
          if (next) choose(next);
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !(e.target instanceof HTMLInputElement)) {
          e.preventDefault();
          undo();
        }
      }}
    >
      <header>
        <span class="person-sketch-title">
          <I n="draw" />
          <strong>{targetLabel}</strong>
          <span class="person-sketch-file">{fileLabel}</span>
        </span>
        <div class="person-actions">
          {mark && (
            <span class="person-part-status" data-meaning={mark.meaning}>
              <I n={markIcon} />
              <span>{markStatusWord(mark)}</span>
            </span>
          )}
          <Key rank="quiet" disabled={busy} onClick={close}>Close without saving</Key>
          {existingSvg && onRemove && (
            <Key rank="quiet" tone="gone" disabled={busy} onClick={() => void remove()}>Remove sketch</Key>
          )}
          <Key rank="primary" disabled={busy || !marks.length} onClick={() => void attach()}>Attach sketch</Key>
        </div>
      </header>
      {error && <span class="person-sketch-error" role="alert">{error}</span>}
      <div class="kit-sketch-paper kit-ground">
        <DrawingBar
          tool={tool === 'Eraser' ? 'free' : tool}
          pick={choose}
          weight={weight}
          weigh={weigh}
          palette={swatchesOf(palette)}
          color={color}
          choose={chooseColor}
          add={(hex) => {
            const i = palette.indexOf(hex);
            if (i < 0) setPalette([...palette, hex]);
            chooseColor(i < 0 ? palette.length : i);
          }}
        />
        <div class="kit-sketch-edits">
          <Key rank={tool === 'Eraser' ? 'ordinary' : 'quiet'} aria-pressed={tool === 'Eraser'} onClick={() => choose('Eraser')}>
            Eraser
          </Key>
          <Key disabled={!history.current.length || busy} onClick={undo}>Undo</Key>
          <Key
            rank="quiet"
            disabled={!marks.length || busy}
            onClick={() => {
              keepStep(history.current, marks);
              replace([]);
            }}
          >
            Clear
          </Key>
        </div>
        {label && (
          <form
            class="kit-sketch-label"
            onSubmit={(e) => {
              e.preventDefault();
              addLabel();
            }}
          >
            <Field
              autoFocus
              hint="Sketch text"
              placeholder="Text"
              value={label.text}
              onInput={(text) => setLabel({ ...label, text })}
            />
            <Key type="submit">Add text</Key>
          </form>
        )}
        <svg
          ref={svg}
          aria-label="Drawing canvas"
          viewBox={[bounds.x, bounds.y, bounds.w, bounds.h].join(' ')}
          fill="none"
          stroke-linecap="round"
          stroke-linejoin="round"
          onPointerDown={(e) => {
            if (busy || e.button || ink.current) return;
            if (tool === 'text') e.preventDefault();
            e.currentTarget.setPointerCapture(e.pointerId);
            ink.current = { id: e.pointerId, points: [], before: current.current };
            trace(e);
            if (tool === 'text') ink.current = null;
          }}
          onPointerMove={trace}
          onPointerUp={(e) => {
            const held = ink.current;
            if (held?.id !== e.pointerId) return;
            if (held.before !== current.current) keepStep(history.current, held.before);
            ink.current = null;
            draw([...current.current]);
          }}
          onPointerCancel={() => {
            if (ink.current) replace(ink.current.before);
            ink.current = null;
          }}
        >
          <g class="align52-sketch-backdrop" pointer-events="none" dangerouslySetInnerHTML={{ __html: backdropMarkup }} />
          <g class="align52-sketch-marks">
            {marks.map((m, i) => h(m.tag, { ...m.attrs, 'data-mark': i }, m.text))}
          </g>
        </svg>
      </div>
    </dialog>
  );
}
