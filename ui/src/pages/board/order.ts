// A card dragged on the board changes its place in the order of its bucket, or of its topic within the bucket; its
// state alone decides the bucket, so the card never leaves it. The ranks follow the service's (core/src/plan/pages/
// order.rs): the cards' own ranks handed out again from the highest, so the board shows the order before the service
// confirms it, and no other card moves.
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import type { Box, XY } from '../../workspace/part-canvas.ts';
import { rankOf, type BucketOrder } from './layout.ts';
import { pageAddress } from './model.ts';

/** How far from its bucket's cards a dragged card may go and still take a place among them. */
const REACH = 96;

/** The bucket a card is in, with the cards it can trade places with: the other pages of its topic, or the bucket's
 *  other items (a topic counts as one). */
export function orderOf(orders: readonly BucketOrder[], card: string): BucketOrder | undefined {
  return orders.find((o) => o.items.some((i) => i.pages.includes(card)));
}

const center = (b: Box): XY => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const distance = (p: XY, b: Box) =>
  Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.w), Math.max(b.y - p.y, 0, p.y - b.y - b.h));
const union = (boxes: Box[]): Box => {
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
};

/** The bucket's whole order with `card` where a card whose middle is at `at` would land, from the boxes the cards
 *  have at rest. Far from its bucket, the card goes back to its own place. */
export function dropOrder(order: BucketOrder, card: string, at: XY, boxes: ReadonlyMap<string, Box>): string[] {
  const flat = (items: BucketOrder['items']) => [...items.flatMap((i) => i.pages), ...order.folded];
  const own = order.items.find((i) => i.pages.includes(card))!;
  const inTopic = !!own.topic && own.pages.length > 1;
  // Within a topic the pages trade places; otherwise whole items do.
  const units = inTopic ? own.pages.map((p) => [p]) : order.items.map((i) => i.pages);
  const mine = units.findIndex((u) => u.includes(card));
  const others = units.filter((_, i) => i !== mine);
  const boxed = others.map((u) => u.flatMap((p) => boxes.get(p) ?? [])).map((list) => (list.length ? union(list) : undefined));
  const reach = union([...boxed.flatMap((b) => b ?? []), ...(boxes.get(card) ? [boxes.get(card)!] : [])]);
  const near = at.x >= reach.x - REACH && at.x <= reach.x + reach.w + REACH && at.y >= reach.y - REACH && at.y <= reach.y + reach.h + REACH;
  if (!others.length || !near) return flat(order.items);
  let best = -1, gap = Infinity;
  boxed.forEach((b, i) => {
    const d = b ? distance(at, b) : Infinity;
    if (d < gap) { gap = d; best = i; }
  });
  if (best < 0) return flat(order.items);
  const slot = at.x < center(boxed[best]!).x ? best : best + 1;
  const moved = [...others.slice(0, slot), units[mine]!, ...others.slice(slot)];
  if (!inTopic) return [...moved.flat(), ...order.folded];
  const items = order.items.map((i) => (i === own ? { ...i, pages: moved.flat() } : i));
  return flat(items);
}

/** Ranks that give `names` (one bucket of one area) the order they are listed in, from the ranks the cards have. Only
 *  cards whose rank changes are named. */
export function ranksFor(pages: readonly BoardPage[], names: readonly string[], held: ReadonlyMap<string, number> = new Map()): Map<string, number> {
  const byAddr = new Map(pages.map((p) => [pageAddress(p), p]));
  const keyOf = (name: string) => held.get(name) ?? rankOf(byAddr.get(name)!);
  const keys = names.map(keyOf).sort((a, b) => b - a);
  for (let i = 1; i < keys.length; i++) keys[i] = Math.min(keys[i]!, Math.max(0, keys[i - 1]! - 1));
  const out = new Map<string, number>();
  names.forEach((name, i) => { if (keyOf(name) !== keys[i]) out.set(name, keys[i]!); });
  return out;
}

/** Whether every rank of a dropped order is the one the board now reports. */
export function ranksHeld(pages: readonly BoardPage[], ranks: ReadonlyMap<string, number>): boolean {
  const byAddr = new Map(pages.map((p) => [pageAddress(p), p]));
  return [...ranks].every(([name, rank]) => { const page = byAddr.get(name); return !page || rankOf(page) === rank; });
}
