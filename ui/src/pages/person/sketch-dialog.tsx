import { h } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { DitherField, Field, Key } from '../../kit/index.ts';
import { keepStep } from '../../workspace/pad-store.ts';
import { DrawingBar } from '../../workspace/drawing-bar.tsx';
import { clickShape, dragShape, penShortcut, strokeWidth, type PenTool } from '../../workspace/shapes.tsx';
import { blankSketch, resolvePalette, sketchToSvg, strokePath, swatchesOf } from './sketch.ts';
import { saveDrawing, type PagesCaller } from './store.ts';
import type { Paper } from './paper.tsx';

type Mark = { tag:string; attrs:Record<string,string>; text?:string };
type Bounds = { x:number; y:number; w:number; h:number };
const geometry = 'd x y x1 y1 x2 y2 width height rx ry cx cy points'.split(' ');
const paint = 'fill stroke stroke-width stroke-linecap stroke-linejoin font-size font-family text-anchor dominant-baseline'.split(' ');

// Only the geometry and literal paints emitted by our sketch writers enter the editor.
function unpack(source?:string) {
  const marks:Mark[] = [];
  let bounds:Bounds | undefined;
  if (source) {
    const svg = new DOMParser().parseFromString(source,'image/svg+xml').documentElement;
    const [x=0,y=0,w=0,h=0] = (svg.getAttribute('viewBox') || '0 0 640 400').split(/\s+/).map(Number);
    if (Number.isFinite(x+y+w+h) && w>0 && h>0) bounds = {x,y,w,h};
    for (const el of svg.querySelectorAll('path,line,ellipse,rect,polygon,text')) {
      const attrs:Record<string,string> = {};
      for (const k of geometry) if (el.hasAttribute(k)) attrs[k] = el.getAttribute(k)!;
      for (const k of paint) {
        const value = el.closest('['+k+']')?.getAttribute(k);
        if (value && !/url\s*\(/i.test(value)) attrs[k] = value;
      }
      marks.push({tag:el.localName,attrs,text:el.localName === 'text' ? el.textContent ?? '' : undefined});
    }
  }
  return {marks,bounds};
}
function fit(original:Bounds | undefined, width:number, height:number):Bounds {
  if (!original) return {x:0,y:0,w:width,h:height};
  const scale = Math.min(width/original.w,height/original.h);
  const w = width/scale, h = height/scale;
  return {x:original.x+(original.w-w)/2,y:original.y+(original.h-h)/2,w,h};
}

export function SketchDialog({project,paper,caller,close}: {project:string;paper:Paper;caller:PagesCaller;close:()=>void}) {
  const dialog = useRef<HTMLDialogElement>(null), svg = useRef<SVGSVGElement>(null);
  const [initial] = useState(() => unpack(paper.source));
  const [bounds, resize] = useState<Bounds>(initial.bounds ?? {x:0,y:0,w:640,h:400});
  const [marks,draw] = useState(initial.marks), [title,rename] = useState(paper.page?.title ?? '');
  const [tool,choose] = useState<PenTool|'Eraser'>('free'), [error,fail] = useState(''), [busy,lock] = useState(false);
  const [weight,weigh] = useState(2), [color,chooseColor] = useState(0);
  const [palette,setPalette] = useState(()=>resolvePalette([]));
  const [label,setLabel] = useState<{x:number;y:number;text:string}>();
  const addLabel = () => {
    if (label?.text.trim()) {
      keepStep(history.current,current.current);
      replace([...current.current,{tag:'text',attrs:{x:String(label.x),y:String(label.y),fill:palette[color]!, 'font-size':'24'},text:label.text.trim()}]);
    }
    setLabel(undefined);
  };
  const history = useRef<Mark[][]>([]), ink = useRef<{id:number; points:[number,number][]; before:Mark[]}|null>(null);
  const current = useRef(marks);
  const replace = (next:Mark[]) => {current.current=next; draw(next);};
  const undo = () => { const before=history.current.pop(); if (before) replace(before); };
  useLayoutEffect(() => {
    const el = dialog.current!, sheet = svg.current!;
    el.showModal();
    const update = () => resize(fit(initial.bounds,sheet.clientWidth,sheet.clientHeight));
    update();
    const observer = new ResizeObserver(update); observer.observe(sheet);
    return () => { observer.disconnect(); el.close(); };
  },[]);
  const trace = (event:PointerEvent) => {
    const gesture = ink.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    if (tool === 'Eraser') {
      const hit = document.elementFromPoint(event.clientX,event.clientY);
      if (hit?.parentElement === svg.current as Element && hit.hasAttribute('data-mark'))
        replace(current.current.filter((_,i) => i !== Number(hit.getAttribute('data-mark'))));
      return;
    }
    const p = new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.current!.getScreenCTM()!.inverse());
    gesture.points.push([Math.round(p.x),Math.round(p.y)]);
    if (tool === 'text') {
      setLabel({x:p.x,y:p.y,text:''});
      return;
    }
    if (tool !== 'free') {
      const [x,y] = gesture.points[0]!;
      const geom = gesture.points.length === 1 ? clickShape(tool,{x,y}) : dragShape(tool,{x,y},p,event.shiftKey);
      const draft = blankSketch();
      draft.shapes.push({...geom,kind:tool,color,weight,text:''});
      replace([...gesture.before,...unpack(sketchToSvg(draft,{palette})).marks]);
      return;
    }
    const stroke = palette[color]!;
    replace([...gesture.before,{tag:'path',attrs:{d:strokePath({points:gesture.points,color:0}),stroke,fill:'none','stroke-width':String(strokeWidth(weight))}}]);
  };
  const save = async () => {
    if (busy) return;
    lock(true);
    try {
      const copy = svg.current!.cloneNode(true) as SVGSVGElement;
      for (const key of copy.getAttributeNames()) if (!['viewBox','fill','stroke-linecap','stroke-linejoin'].includes(key)) copy.removeAttribute(key);
      copy.setAttribute('class','align52-sketch');
      for (const child of copy.children) child.removeAttribute('data-mark');
      const heading = document.createElementNS(copy.namespaceURI,'title'); heading.textContent = title.trim() || 'Sketch';
      copy.prepend(heading);
      await saveDrawing({projectId:project,caller,title,source:new XMLSerializer().serializeToString(copy),
        area:paper.area,place:paper.place,original:paper.original,version:paper.page?.version,file:paper.page?.files[0]?.name});
      close();
    } catch (reason) {fail(String(reason));lock(false);}
  };
  return <dialog class="person-sketch" ref={dialog} aria-label="Draw sketch"
    onCancel={e=>{e.preventDefault(); if (!busy) close();}}
    onKeyDown={e=>{e.stopPropagation(); if (!(e.target instanceof HTMLInputElement)) { const next = penShortcut(e); if (next) choose(next); } if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase()==='z' && !(e.target instanceof HTMLInputElement)) {e.preventDefault();undo();}}}>
    <header><DitherField hint="Sketch name" value={title} onInput={rename} disabled={busy}/>
      <div class="person-actions"><Key rank="quiet" disabled={busy} onClick={close}>Close without saving</Key>
      <Key rank="primary" disabled={busy} onClick={()=>void save()}>Save sketch</Key></div></header>
    {error && <span role="alert">{error}</span>}
    <div class="kit-sketch-paper kit-ground">
    <DrawingBar tool={tool==='Eraser' ? 'free' : tool} pick={choose} weight={weight} weigh={weigh} palette={swatchesOf(palette)} color={color} choose={chooseColor}
      add={hex=>{const i=palette.indexOf(hex); if(i<0) setPalette([...palette,hex]); chooseColor(i<0 ? palette.length : i);}}/>
    <div class="kit-sketch-edits"><Key rank={tool==='Eraser'?'ordinary':'quiet'} aria-pressed={tool==='Eraser'} onClick={()=>choose('Eraser')}>Eraser</Key>
      <Key disabled={!history.current.length || busy} onClick={undo}>Undo</Key>
      <Key rank="quiet" disabled={!marks.length || busy} onClick={()=>{keepStep(history.current,marks);replace([]);}}>Clear</Key></div>
    {label && <form class="kit-sketch-label" onSubmit={e=>{e.preventDefault();addLabel();}}><Field autoFocus hint="Sketch text" placeholder="Text" value={label.text}
      onInput={text=>setLabel({...label,text})}/><Key type="submit">Add text</Key></form>}
    <svg ref={svg} aria-label="Drawing canvas" viewBox={[bounds.x,bounds.y,bounds.w,bounds.h].join(' ')}
      fill="none" stroke-linecap="round" stroke-linejoin="round"
      onPointerDown={e=>{if (busy || e.button || ink.current) return; if (tool==='text') e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId);
        ink.current={id:e.pointerId,points:[],before:current.current};trace(e); if (tool==='text') ink.current=null;}}
      onPointerMove={trace} onPointerUp={e=>{const held=ink.current;if (held?.id!==e.pointerId) return;
        if (held.before!==current.current) keepStep(history.current,held.before); ink.current=null;draw([...current.current]);}}
      onPointerCancel={()=>{if(ink.current) replace(ink.current.before);ink.current=null;}}>
      {marks.map((m,i)=>h(m.tag,{...m.attrs,'data-mark':i},m.text))}
    </svg></div>
  </dialog>;
}
