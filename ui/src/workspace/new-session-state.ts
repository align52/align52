import type { SessionPick } from './session-choice.ts';
import * as L from './layout.ts';

import type { TabPlace as Place } from './places.ts';

export const startLabel = (prompt: string) => prompt.trim() ? 'Start and send' : 'Start';
/** The composer's other outcome: the same session, in a sandbox made for it. */
export const sandboxLabel = (prompt: string) => prompt.trim() ? 'Start in new sandbox and send' : 'Start in new sandbox';
export const placeKey = ({target, project_id}: Place) => JSON.stringify([target, project_id]);

/** The open picker owns Tab, Escape and Return before the underlying dialog does. */
export function sheetShortcut(event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isComposing' | 'metaKey' | 'ctrlKey'>, inMenu: boolean) {
  if (inMenu || event.defaultPrevented || event.isComposing) return;
  if (event.key === 'Tab') return 'tab';
  if (event.key === 'Escape') return 'escape';
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) return 'primary';
}

/** Snapshot the opening request. Reading focus on another render would undo a choice in the sheet. */
export function openingPlace(focus: Place, requested?: Place, resumed?: Place) {
  return resumed ?? requested ?? focus;
}

/** All pickers in a two-row strip clear its first row. Keep two lines of the draft clear
 * where possible, and scroll longer menus inside the same box. */
export function stripMenu(strip: {top:number; left:number; right:number}, promptTop: number, anchor: {left:number; right:number},
  width: number, align: 'start' | 'center' | 'end') {
  const bottom = strip.top + 4;
  const left = align === 'center' ? (anchor.left + anchor.right - width) / 2 : align === 'end' ? anchor.right - width : anchor.left;
  const maxHeight = Math.min(bottom - 4, Math.max(96, bottom - promptTop - 68));
  return {bottom, left: Math.max(strip.left, Math.min(left, strip.right - width)), maxHeight};
}

// Layout owns the address. The text, choices and return focus live only in this window.
export type Draft = {
  project: string;
  previous?: string | null;
  opener?: HTMLElement;
  agent?: string;
  prompt: string;
  images: Record<string, string>;
  picks: Record<string, SessionPick>;
  destination?: Place;
  /** What a new sandbox on its way for it waits for: itself, or the session in it. */
  making?: 'sandbox' | 'session';
  error?: string;
  sending?: boolean;
};

export class Drafts {
  private projects = new Map<string, Map<string, Draft>>();
  get(project: string, id: string) {
    let drafts = this.projects.get(project);
    if (!drafts) this.projects.set(project, drafts = new Map());
    let draft = drafts.get(id);
    if (!draft) drafts.set(id, draft = { project, prompt:'', images:{}, picks:{} });
    return draft;
  }
  keep(project: string, layout: L.Layout) {
    const drafts = this.projects.get(project);
    if (!drafts) return;
    for (const id of drafts.keys()) if (!L.paneOf(layout, id)) drafts.delete(id);
    if (!drafts.size) this.projects.delete(project);
  }
  clear() { this.projects.clear(); }
}
export const drafts = new Drafts();

export function retarget(layout: L.Layout, id: string, route: Place): L.Layout {
  if (!L.isEmptyTab(id) || !L.paneOf(layout, id)) return layout;
  const {target, project_id, checkout} = route;
  return {...layout, places:{...layout.places, [id]:{target, project_id, checkout}}};
}

export function closeDraft(layout: L.Layout, id: string, previous?: string | null) {
  const active = L.selectedPane(layout)?.active === id;
  const next = L.close(layout, id);
  return active && previous && L.paneOf(next, previous) ? L.open(next, previous) : next;
}
