import type { RefObject } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { CELL, cellsPath, GONE } from '../../kit/dither.ts';
import { walkDissolve } from '../../kit/fill.tsx';

/** A small sample of the same four-pixel mask that cuts the departing card. */
function Cluster({step, columns}: {step:number; columns:number}) {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    const svg = ref.current!, port = svg.closest('.pb-port');
    const align = () => {
      // Only move ink inside the reserved slot. A fractional camera scale should
      // never give adjacent cells different widths.
      const box = svg.getBoundingClientRect(), z = box.width / (columns * CELL);
      if (!z) return;
      const cell = Math.max(1, Math.round(CELL * z));
      const x = Math.round(box.left + (box.width - columns * cell) / 2);
      const y = Math.round(box.top + (box.height - 3 * cell) / 2);
      svg.firstElementChild!.setAttribute('transform',
        `translate(${(x - box.left) / z} ${(y - box.top) / z}) scale(${cell / CELL / z})`);
    };
    align();
    port?.addEventListener('boardview',align);
    return () => port?.removeEventListener('boardview',align);
  }, [columns]);
  return <svg ref={ref} class="pb-cluster" aria-hidden="true" width={columns * CELL} height={3 * CELL} shape-rendering="crispEdges">
    <path d={cellsPath('leaving',step,columns,3)}/>
  </svg>;
}

/** The mask on the tile drives this number. Keep the old reading through the first step. */
export function BinReading({count, stepRef}: {count:number; stepRef:RefObject<((step:number) => void) | null>}) {
  const [step, setStep] = useState(GONE);
  const last = useRef(count), from = useRef(count);
  useLayoutEffect(() => {
    stepRef.current = setStep;
    return () => { stepRef.current = null; };
  },[stepRef]);
  useLayoutEffect(() => {
    from.current = last.current;
    last.current = count;
  },[count]);
  const masking = step > 1 && step < GONE;
  return <span class="pb-bin-reading" data-mask={step < GONE ? step : undefined}>
    <span style={{visibility:masking ? 'hidden' : undefined}}>{step === 1 ? from.current : count}</span>
    {masking && <Cluster columns={5} step={step}/>}
  </span>;
}

/** Only an increase since the last snapshot on this card is an arrival. Reading it,
 * removing a note or receiving the same snapshot retires no other card's count. */
export function NoteReading({count, previous, open}: {count:number; previous:number; open:boolean}) {
  const last = useRef(previous);
  const [receipt, show] = useState<{from:number; step:number}>();
  useLayoutEffect(() => {
    const from = last.current;
    last.current = count;
    if (open || count <= from) { show(undefined); return; }
    return walkDissolve(step => show(step === GONE ? undefined : {from,step}));
  }, [count,open]);
  const added = count - (receipt?.from ?? count);
  return <span class="pb-note-reading" data-mask={receipt?.step}>
    {receipt && (receipt.step > 1 || !receipt.from)
      ? <><Cluster step={receipt.step} columns={4}/>{'+' + added + (added === 1 ? ' note' : ' notes')}</>
      : 'Notes ' + (receipt?.from ?? count)}
  </span>;
}
