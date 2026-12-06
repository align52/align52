// Ink, shapes and labels use the same 640 × 400 coordinate space in the editor and exported SVG.
// “The drawing bar” (the owner, 2026-11-28): the pad draws with the board Pen's own bar and shapes. A shape is a thing
// of its own: selected by a press, moved by a drag, resized by its grips, recoloured and reweighted from the bar,
// deleted with ⌫, and undone and redone with ⌘Z and ⇧⌘Z. Words go into a box, an ellipse or a diamond by typing
// right after drawing it or by a double-click.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ScratchLabel, ScratchPad, ScratchShape, ScratchStroke } from './drawing-types.ts';
import { keepStep, type PadStore, type PadSnapshot as Snapshot } from './pad-store.ts';
import { duration } from '../motion/timing.ts';
import { hit as keyHit, spell } from '../keys.ts';
import { DrawingBar, type Swatch } from './drawing-bar.tsx';
import { ShapeOutline, bounds, clickShape, dragShape, dragged, holdsWords, isLine, penShortcut, strokeWidth, type Geometry, type PenTool } from './shapes.tsx';

export const inkColors = ['violet', 'green', 'pink', 'blue'];
/** A stroke as one curve: each point bends the line toward itself and the line passes through the middle between two
 *  points, so a hand's corners come out round. */
export const line = (s: ScratchStroke) => {
  const p = s.points, n = p.length, at = (i: number) => p[i]![0] + ' ' + p[i]![1];
  if (n === 1) return 'M' + at(0) + 'l0.1 0';
  if (n === 2) return 'M' + at(0) + 'L' + at(1);
  let d = 'M' + at(0);
  for (let i = 1; i < n - 1; i++)
    d += 'Q' + at(i) + ' ' + (p[i]![0] + p[i + 1]![0]) / 2 + ' ' + (p[i]![1] + p[i + 1]![1]) / 2;
  return d + 'L' + at(n - 1);
};
/** The pad's shapes drawn into an SVG (a board drawing pin's), each with its words. */
export function PadShapes({ shapes, palette }: { shapes: ScratchShape[]; palette: string[] }) {
  return <>{shapes.map((s, i) => {
    const r = bounds(s);
    return (
      <g key={i} transform={'translate(' + r.x + ' ' + r.y + ')'} data-shape={s.kind}>
        <ShapeOutline kind={s.kind} w={s.w} h={s.h} color={palette[s.color] ?? palette[0]!} weight={s.weight} />
        {s.text && <text x={s.kind === 'text' ? 0 : r.w / 2} y={r.h / 2} fill={s.kind === 'text' ? palette[s.color] : 'var(--fg)'} stroke="none"
          text-anchor={s.kind === 'text' ? 'start' : 'middle'} dominant-baseline="middle">{s.text}</text>}
      </g>
    );
  })}</>;
}

type Chosen = { kind: 'label' | 'shape'; index: number };
type Drag = {
  id: number;
  transform: DOMMatrix;
  mode: 'stroke' | 'label' | 'new' | 'move' | 'grip';
  index?: number;
  grip?: string;
  start: { x: number; y: number };
  was?: Geometry;
  before: Snapshot;
  moved: boolean;
};
const clamp = (n: number, max: number) => Math.round(Math.max(0, Math.min(max, n)));
/** A shape resized by one of its grips: a box kind keeps the opposite corner, a line keeps its other end. */
function regrip(was: Geometry, grip: string, p: { x: number; y: number }, shift: boolean, lineKind: boolean): Geometry {
  if (lineKind) {
    if (grip === 'end') return dragShape('line', { x: was.x, y: was.y }, p, shift);
    const g = dragShape('line', { x: was.x + was.w, y: was.y + was.h }, p, shift);
    return { x: g.x + g.w, y: g.y + g.h, w: -g.w, h: -g.h };
  }
  const b = bounds(was);
  const g = dragShape('box', { x: grip.includes('w') ? b.x + b.w : b.x, y: grip.includes('n') ? b.y + b.h : b.y }, p, shift);
  return { ...g, w: Math.max(8, g.w), h: Math.max(8, g.h) };
}

export function ScratchCanvas({ store, pad, palette, swatches, color, setColor, addColour, locked, update, firstStroke }: {
  firstStroke?: PointerEvent;
  pad: ScratchPad;
  palette: string[];
  swatches: Swatch[];
  color: number;
  setColor: (index: number) => void;
  addColour: (hex: string) => void;
  locked: boolean;
  store: PadStore;
  update: (change: Partial<ScratchPad>, preview?: boolean) => void;
}) {
  const canvas = useRef<SVGSVGElement>(null);
  const pointer = useRef<Drag | undefined>(undefined);
  const now = useRef<Snapshot>({ strokes: pad.strokes, shapes: pad.shapes ?? [], labels: pad.labels ?? [] });
  now.current = { strokes: pad.strokes, shapes: pad.shapes ?? [], labels: pad.labels ?? [] };
  const { strokes, shapes, labels } = now.current;
  const [tool, setTool] = useState<PenTool>('free');
  const [weight, setWeight] = useState(2);
  const [selected, select] = useState<Chosen>();
  const [editing, edit] = useState<ScratchLabel>();
  const [wording, word] = useState<{ index: number; text: string }>();
  const [sketch, setSketch] = useState<{ kind: Exclude<PenTool, 'free'>; g: Geometry }>();
  const input = useRef<HTMLInputElement>(null);
  const history = store.stepsFor(pad.drawing);
  const [offer, setOffer] = useState<{ label: 'Undo' | 'Redo'; until: number }>();
  useLayoutEffect(() => { if (editing || wording) input.current?.focus(); }, [!!editing, wording?.index]);
  useLayoutEffect(() => {
    if (!offer || offer.until === Infinity) return;
    const t = setTimeout(() => setOffer(undefined), Math.max(0, offer.until - performance.now()));
    return () => clearTimeout(t);
  }, [offer]);
  const lastDots = useRef<ScratchStroke[]>([]);
  const offerBack = (label: 'Undo' | 'Redo') => setOffer({ label, until: performance.now() + duration('--t-offer') });
  /** An edit that can be taken back: the pad as it was goes on the history, and Undo stands for a moment. */
  const commit = (change: Partial<Snapshot>, before: Snapshot = now.current) => {
    {
      keepStep(history.past, before);
      history.future = [];
    }
    now.current = { ...now.current, ...change };
    update(change);
    offerBack('Undo');
  };
  const travel = (back: boolean) => {
    const h = history, from = back ? h.past : h.future, to = back ? h.future : h.past;
    const snap = from.pop();
    if (!snap) return;
    keepStep(to, now.current);
    now.current = snap;
    select(undefined);
    update(snap);
    offerBack(back ? 'Redo' : 'Undo');
  };
  const place = (x: number, y: number) => { select(undefined); edit({ color, x, y, text: '' }); };
  // The keyboard goes back to the canvas after a field closes, so the shape keys and ⌘Z keep working.
  const back = () => requestAnimationFrame(() => {
    if (!document.activeElement || document.activeElement === document.body) canvas.current?.focus({ preventScroll: true });
  });
  const save = () => {
    if (editing?.text.trim()) commit({ labels: [...labels, { ...editing, text: editing.text.trim() }] });
    edit(undefined);
    back();
  };
  const saveWords = () => {
    if (!wording) return;
    const s = shapes[wording.index];
    if (s && s.text !== wording.text.trim()) commit({ shapes: shapes.map((x, i) => (i === wording.index ? { ...x, text: wording.text.trim() } : x)) });
    word(undefined);
    back();
  };
  const remove = () => {
    if (!selected) return;
    if (selected.kind === 'label') commit({ labels: labels.filter((_, i) => i !== selected.index) });
    else commit({ shapes: shapes.filter((_, i) => i !== selected.index) });
    select(undefined);
  };
  const position = (e: MouseEvent) => new DOMPoint(e.clientX, e.clientY)
    .matrixTransform(pointer.current?.transform ?? canvas.current!.getScreenCTM()!.inverse());
  const replaceStrokes = (next: ScratchStroke[]) => { now.current = { ...now.current, strokes: next }; update({ strokes: next }, true); };
  const setShapes = (next: ScratchShape[]) => { now.current = { ...now.current, shapes: next }; update({ shapes: next }, true); };
  const chosenShape = selected?.kind === 'shape' ? shapes[selected.index] : undefined;
  /** A colour or a weight picked in the bar also goes to what is selected. */
  const chooseColour = (i: number) => {
    setColor(i);
    if (selected?.kind === 'shape' && chosenShape && chosenShape.color !== i) commit({ shapes: shapes.map((s, k) => (k === selected.index ? { ...s, color: i } : s)) });
    if (selected?.kind === 'label' && labels[selected.index]?.color !== i) commit({ labels: labels.map((l, k) => (k === selected.index ? { ...l, color: i } : l)) });
  };
  const chooseWeight = (w: number) => {
    setWeight(w);
    if (selected?.kind === 'shape' && chosenShape && chosenShape.weight !== w) commit({ shapes: shapes.map((s, k) => (k === selected.index ? { ...s, weight: w } : s)) });
  };
  const cancelGesture = () => {
    if (pointer.current) update(pointer.current.before);
    pointer.current = undefined;
    setSketch(undefined);
  };
  const pick = (next: PenTool) => { setTool(next); select(undefined); };
  const begin = (e: PointerEvent, at: Element) => {
    if (locked || editing || wording || e.button !== 0 || pointer.current) return;
    const p = position(e);
    canvas.current!.focus({ preventScroll: true });
    const transform = canvas.current!.getScreenCTM()!.inverse();
    const grip = at.closest('[data-pad-grip]')?.getAttribute('data-pad-grip') ?? undefined;
    const shapeHit = at.closest('[data-pad-shape]');
    const labelHit = at.closest('[data-label]');
    const base = { id: e.pointerId, transform, start: { x: p.x, y: p.y }, before: now.current, moved: false };
    canvas.current!.setPointerCapture(e.pointerId);
    if (grip && chosenShape) {
      pointer.current = { ...base, mode: 'grip', grip, index: selected!.index, was: { x: chosenShape.x, y: chosenShape.y, w: chosenShape.w, h: chosenShape.h } };
    } else if (shapeHit) {
      const index = Number(shapeHit.getAttribute('data-pad-shape'));
      const s = shapes[index]!;
      select({ kind: 'shape', index });
      pointer.current = { ...base, mode: 'move', index, was: { x: s.x, y: s.y, w: s.w, h: s.h } };
    } else if (labelHit) {
      const index = Number(labelHit.getAttribute('data-label'));
      const l = labels[index]!;
      select({ kind: 'label', index });
      pointer.current = { ...base, mode: 'label', index, was: { x: l.x, y: l.y, w: 0, h: 0 } };
    } else if (tool === 'free') {
      select(undefined);
      pointer.current = { ...base, mode: 'stroke' };
      const stroke: ScratchStroke = { color, points: [[clamp(p.x, 640), clamp(p.y, 400)]], ...(weight !== 2 ? { weight } : {}) };
      lastDots.current = [...lastDots.current.slice(-1), stroke];
      replaceStrokes([...strokes, stroke]);
    } else if (tool === 'text') {
      select(undefined);
      pointer.current = undefined;
      canvas.current!.releasePointerCapture(e.pointerId);
      e.preventDefault();
      place(clamp(p.x, 620), clamp(p.y, 390));
    } else {
      select(undefined);
      pointer.current = { ...base, mode: 'new' };
      setSketch({ kind: tool, g: clickShape(tool, p) });
    }
  };
  useLayoutEffect(() => {
    if (firstStroke && canvas.current) begin(firstStroke, canvas.current);
  }, []);
  return <div class="scratch-paper" onKeyDown={e => {
    if (locked || pointer.current || (e.target as Element).closest('input,textarea,[contenteditable]')) return;
    if (keyHit('⌘Z', e) || keyHit('⇧⌘Z', e)) {
      e.preventDefault();
      travel(!e.shiftKey);
    }
  }}>
    {!locked && <div class="scratch-bar">
      <DrawingBar tool={tool} pick={pick} weight={chosenShape?.weight ?? weight} weigh={chooseWeight} palette={swatches}
        color={chosenShape?.color ?? color} choose={chooseColour} add={addColour} />
    </div>}
    <svg ref={canvas} class="scratch-ink" viewBox="0 0 640 400" aria-label="Drawing canvas"
      tabindex={locked ? -1 : 0} fill="none" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"
      onKeyDown={e => {
        if (locked || editing || wording || e.target instanceof HTMLInputElement) return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
          if (selected !== undefined) { e.preventDefault(); remove(); }
          return;
        }
        if (e.key === 'Escape' && selected) { e.preventDefault(); select(undefined); return; }
        // With Text in hand, Return opens a label in the middle of the paper: the keyboard's way to write without a press.
        if (e.key === 'Enter' && tool === 'text' && !selected) { e.preventDefault(); place(260, 200); return; }
        if (e.key === 'Enter' && chosenShape && (holdsWords(chosenShape.kind) || chosenShape.kind === 'text')) {
          e.preventDefault();
          word({ index: selected!.index, text: chosenShape.text });
          return;
        }
        const next = penShortcut(e);
        if (next) { e.preventDefault(); e.stopPropagation(); pick(next); }
      }}
      onDblClick={e => {
        if (locked || editing || wording) return;
        const shape = (e.target as Element).closest('[data-pad-shape]');
        if (shape) {
          const index = Number(shape.getAttribute('data-pad-shape'));
          if (holdsWords(shapes[index]!.kind) || shapes[index]!.kind === 'text') word({ index, text: shapes[index]!.text });
          return;
        }
        if ((e.target as Element).closest('[data-label]')) return;
        const p = position(e);
        // A double click on paper first produces two single-point strokes.
        const dots = lastDots.current;
        const all = strokes;
        if (dots.length === 2 && dots.every((s, i) => s === all[all.length - 2 + i])) {
          {
            replaceStrokes(all.slice(0, -2));
            history.past.splice(-2);
          }
        }
        lastDots.current = [];
        place(clamp(p.x, 620), clamp(p.y, 390));
      }}
      onPointerDown={e => begin(e,e.target as Element)}
      onPointerMove={e => {
        const drag = pointer.current;
        if (drag?.id !== e.pointerId) return;
        const p = position(e);
        if (!drag.moved && Math.hypot(p.x - drag.start.x, p.y - drag.start.y) < 2) return;
        drag.moved = true;
        const dx = Math.round(p.x - drag.start.x), dy = Math.round(p.y - drag.start.y);
        if (drag.mode === 'label') {
          update({ labels: labels.map((label, i) => i === drag.index ?
            { ...label, x: clamp(drag.was!.x + dx, 630), y: clamp(drag.was!.y + dy, 395) } : label) }, true);
        } else if (drag.mode === 'move') {
          setShapes(shapes.map((s, i) => (i === drag.index ? { ...s, x: drag.was!.x + dx, y: drag.was!.y + dy } : s)));
        } else if (drag.mode === 'grip') {
          const g = regrip(drag.was!, drag.grip!, p, e.shiftKey, isLine(shapes[drag.index!]!.kind));
          setShapes(shapes.map((x, i) => (i === drag.index ? { ...x, ...g } : x)));
        } else if (drag.mode === 'new' && tool !== 'free') {
          setSketch({ kind: tool as Exclude<PenTool, 'free'>, g: dragShape(tool as Exclude<PenTool, 'free'>, drag.start, p, e.shiftKey) });
        } else if (drag.mode === 'stroke') {
          const all = strokes, last = all.at(-1);
          const next: [number, number] = [clamp(p.x, 640), clamp(p.y, 400)];
          if (last && String(last.points.at(-1)) !== String(next))
            replaceStrokes([...all.slice(0, -1), { ...last, points: [...last.points, next] }]);
        }
      }}
      onPointerUp={e => {
        const drag = pointer.current;
        pointer.current = undefined;
        if (!drag) return;
        if (drag.mode === 'new' && tool !== 'free' && tool !== 'text') {
          const p = position(e);
          const g0 = drag.moved ? dragShape(tool, drag.start, p, e.shiftKey) : clickShape(tool, drag.start);
          const g = drag.moved && dragged(g0) ? g0 : clickShape(tool, drag.start);
          setSketch(undefined);
          const index = shapes.length;
          commit({ shapes: [...shapes, { kind: tool, color, weight, ...g, text: '' }] }, drag.before);
          select({ kind: 'shape', index });
          if (holdsWords(tool)) word({ index, text: '' });
        } else if (drag.moved || drag.mode === 'stroke') {
          // A stroke, a move or a resize: one step of the history.
          {
            keepStep(history.past, drag.before);
            history.future = [];
          }
          offerBack('Undo');
        }
      }}
      onPointerCancel={cancelGesture}
      onLostPointerCapture={e => { if (pointer.current && !e.currentTarget.hasPointerCapture(e.pointerId)) cancelGesture(); }}>
      {strokes.map((s, i) => <path key={i} d={line(s)} stroke={palette[s.color]} stroke-width={s.weight ? strokeWidth(s.weight) + 0.5 : undefined} />)}
      {shapes.map((s, i) => {
        const r = bounds(s);
        const on = selected?.kind === 'shape' && selected.index === i && !locked;
        const grips: [string, number, number][] = isLine(s.kind)
          ? [['start', s.w < 0 ? r.w : 0, s.h < 0 ? r.h : 0], ['end', s.w < 0 ? 0 : r.w, s.h < 0 ? 0 : r.h]]
          : [['nw', 0, 0], ['ne', r.w, 0], ['sw', 0, r.h], ['se', r.w, r.h]];
        return (
          <g key={i} data-pad-shape={i} transform={'translate(' + r.x + ' ' + r.y + ')'} class={on ? 'selected' : undefined}>
            <ShapeOutline kind={s.kind} w={s.w} h={s.h} color={wording?.index === i ? 'var(--accent)' : palette[s.color] ?? palette[0]!} weight={s.weight} hit />
            {s.text && wording?.index !== i && <text x={s.kind === 'text' ? 0 : r.w / 2} y={r.h / 2} fill={s.kind === 'text' ? palette[s.color] : 'var(--fg)'}
              stroke="none" text-anchor={s.kind === 'text' ? 'start' : 'middle'} dominant-baseline="middle">{s.text}</text>}
            {on && wording?.index !== i && grips.map(([grip, x, y]) => <circle key={grip} class="pad-grip" data-pad-grip={grip} cx={x} cy={y} r="5" />)}
          </g>
        );
      })}
      {sketch && (() => {
        const r = bounds(sketch.g);
        return <g transform={'translate(' + r.x + ' ' + r.y + ')'}><ShapeOutline kind={sketch.kind} w={sketch.g.w} h={sketch.g.h} color={palette[color]!} weight={weight} /></g>;
      })()}
      {labels.map((l, i) => <text key={i} data-label={i} x={l.x} y={l.y} fill={palette[l.color]}
        class={selected?.kind === 'label' && selected.index === i && !locked ? 'selected' : ''}>{l.text}</text>)}
      {editing && !locked && <foreignObject x={Math.min(editing.x, 576)} y={Math.max(0, editing.y - 26)} width={640 - Math.min(editing.x, 576)} height="40">
        <input ref={input} class="label-editor" aria-label="Drawing label" placeholder="Label" style={{color: palette[editing.color]}}
          value={editing.text} onInput={e => edit({ ...editing, text: e.currentTarget.value })}
          onBlur={save} onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); save(); }
            if (e.key === 'Escape') { edit(undefined); back(); }
          }}/>
      </foreignObject>}
      {wording && !locked && shapes[wording.index] && (() => {
        const r = bounds(shapes[wording.index]!);
        return <foreignObject x={r.x} y={r.y + r.h / 2 - 16} width={Math.max(1,r.w)} height="32">
          <input ref={input} class="label-editor shape-words-editor" aria-label="Words in the shape"
            value={wording.text} onInput={e => word({ ...wording, text: e.currentTarget.value })}
            onBlur={saveWords} onKeyDown={e => {
              e.stopPropagation();
              if (e.key === 'Enter') { e.preventDefault(); saveWords(); }
              if (e.key === 'Escape') { word(undefined); back(); }
            }}/>
        </foreignObject>;
      })()}
    </svg>
    {offer && !locked && (history[offer.label === 'Undo' ? 'past' : 'future'].length > 0) &&
      <button type="button" class="btn board-offer scratch-offer" onPointerEnter={() => setOffer({ ...offer, until: Infinity })}
        onPointerLeave={() => setOffer({ ...offer, until: performance.now() + duration('--t-linger') })}
        onClick={() => travel(offer.label === 'Undo')}>
        <span>{offer.label}</span><kbd>{spell(offer.label === 'Undo' ? '⌘Z' : '⇧⌘Z')}</kbd>
      </button>}
  </div>;
}
