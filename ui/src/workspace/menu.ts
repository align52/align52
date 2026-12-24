import {openCommandMenu} from './menu-popup.tsx';

/** An item, a group of items under one name, or a line between items. `key`: the item's key, written as the Mac
 *  has it (keys.ts); the menu shows this system's key for it. */
export type Item = { text: string; do: () => void; key?: string; mark?: string; off?: boolean } | { text: string; items: Item[] } | '-';

/** For the checks, which never open a system menu (`dry`): the last menu asked for, by its items' words. */
export const shown: { items: Item[]; dry: boolean } = { items: [], dry: false };

/** Point at the pointer, or at the key that opened the menu from the keyboard. */
export function popup(e: Event, items: Item[], under?: Element, kind?: 'quick-start' | 'hide-board') {
  e.preventDefault();
  e.stopPropagation();
  shown.items = items;
  if (shown.dry) return;
  const anchor = under ?? (e.currentTarget instanceof Element ? e.currentTarget : document.activeElement);
  const rect = anchor?.getBoundingClientRect();
  const pointed = !under && e instanceof MouseEvent && (e.clientX || e.clientY);
  const x = (rect?.left ?? 0) + (kind === 'hide-board' ? 16 : 0);
  const y = (rect?.bottom ?? 0) + (kind === 'hide-board' ? 4 : kind === 'quick-start' ? 0 : 2);
  openCommandMenu(items, pointed ? e.clientX : x, pointed ? e.clientY : y, kind, e instanceof MouseEvent);
}

/** Every item that does something, the groups' own among them. */
const flat = (items: Item[]): Exclude<Item, '-' | { items: Item[] }>[] => items.flatMap((i) => (i === '-' ? [] : 'items' in i ? flat(i.items) : [i]));
/** Runs the item of the last menu whose words are `text`, as choosing it would (debug channel). */
export function choose(text: string) {
  const i = flat(shown.items).find((x) => x.text === text);
  i?.do();
  return !!i;
}
