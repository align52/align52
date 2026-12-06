/** The surface underneath receives pointer input. Keyboard users can point with this key. */
export function PieceOutline({rect, address, selected, onPoint}: {
  rect: {left: number; top: number; width: number; height: number};
  address: string; selected: boolean; onPoint: (address: string) => void;
}) {
  return <button type="button" class="kit-piece-outline" style={{left: rect.left + 'px', top: rect.top + 'px', width: rect.width + 'px', height: rect.height + 'px'}}
    aria-label={'Point at ' + address} aria-pressed={selected} onClick={() => onPoint(address)} />;
}
