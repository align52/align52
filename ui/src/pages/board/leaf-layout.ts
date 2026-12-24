export function readLabel(count: number) {
  return count > 1 ? 'Read ' + count + ' notes' : 'Read note';
}

/** All inputs are screen pixels. Leave the opposite edge of the card for its tray. */
export function leafPlacement(pane: Pick<DOMRect, 'top'|'bottom'|'height'>, card: Pick<DOMRect, 'top'|'bottom'>, height: number) {
  const above = card.top - pane.top, below = pane.bottom - card.bottom;
  const limit = pane.height * .4;
  const up = below < Math.min(height, limit) && above > below;
  return {up, maxHeight: Math.max(0, Math.min(limit, up ? above : below)), trayAbove: !up};
}

/** A pointer released after a pan or reorder also fires a click. */
export function foldsLeaf(event: Pick<KeyboardEvent,'key'|'isComposing'|'defaultPrevented'> | {inside:boolean; dragged:boolean}) {
  if ('key' in event) return event.key === 'Escape' && !event.defaultPrevented && !event.isComposing;
  return !event.inside && !event.dragged;
}
