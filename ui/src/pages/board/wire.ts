import type { BoardPage, CellOutput } from '../../../../core/proto/protocol.ts';
import { client, records } from '../../page.ts';
import { recordKey } from '../../client.ts';
import { readFile, readPage } from '../pane.tsx';
import { isRunForm, notebook, renderRunStill } from '../forms/run/still.ts';
import { styleRunStill } from '../forms/run/style.ts';
import { pageAddress } from './model.ts';
import { watchPageIndex, type WatchHandlers, type PageSnapshot, type PagesTransport } from './feed.ts';

export const indexTransport: PagesTransport = {
  list: args => client.call('pages.list', args),
};

// Board and terminal rows share the device's single outstanding list call.
let current: {key: string; listeners: Set<WatchHandlers>; snapshot?: PageSnapshot; stop: () => void} | undefined;
export function subscribeBoard(project: string, handlers: WatchHandlers) {
  const key = recordKey(records.activeTarget, project);
  if (!current || current.key !== key) {
    current?.stop();
    const entry: NonNullable<typeof current> = {key, listeners:new Set(), stop:() => {}};
    current = entry;
    entry.stop = watchPageIndex(indexTransport, project, {
      onSnapshot(snapshot) { entry.snapshot = snapshot; for (const listener of entry.listeners) listener.onSnapshot(snapshot); },
      onError(error) { for (const listener of entry.listeners) listener.onError(error); },
    });
  }
  const entry = current;
  entry.listeners.add(handlers);
  if (entry.snapshot) handlers.onSnapshot(entry.snapshot);
  return () => {
    entry.listeners.delete(handlers);
    queueMicrotask(() => {
      if (!entry.listeners.size && current === entry) { entry.stop(); current = undefined; }
    });
  };
}

export function offersPageBoard() {
  return client.offers('pages.list') && client.offers('pages.content');
}

export function possibleNote(page: BoardPage) {
  return ['markdown','plain','text','file'].includes(page.form);
}

type TileContent = { note: string; markdown: boolean } | { markup: string };

async function readTile(project: string, page: BoardPage): Promise<TileContent> {
  const name = pageAddress(page);
  let primary;
  if (possibleNote(page)) {
    primary = await readFile(project, name, page.version);
    const {part, bytes} = primary;
    if (part.form === 'markdown' || part.form === 'plain')
      return {note:new TextDecoder().decode(bytes), markdown:part.form === 'markdown'};
    if (part.form === 'text' || part.form === 'file') {
      const input = {file:part.file, bytes};
      const {detectForm} = await import('../forms/text/index.ts');
      const text = detectForm(input);
      if (text === 'markdown') return {note:new TextDecoder().decode(bytes), markdown:true};
      if (!text && !isRunForm(part.form,part.file) && !(await import('../forms/code/index.ts')).detectForm(input)
          && !bytes.includes(0)) {
        try { return {note:new TextDecoder('utf-8',{fatal:true}).decode(bytes), markdown:false}; }
        catch { /* Keep the ordinary file still for binary data. */ }
      }
    }
  }
  return {markup:await readStill(project,page,primary)};
}

/** Keep only still markup. Never retain the live preparer or mount a run form in a tile. */
async function readStill(project: string, page: BoardPage, primary?: Awaited<ReturnType<typeof readFile>>) {
  const name = pageAddress(page);
  const display = await readPage(project, name, page, primary);
  const run = display.run;
  if (!run || !client.offers('pages.cell') || (run.form === 'jsx' && run.picture)) return display.markup;
  const read = (cell: number | null) => client.call('pages.cell', {
    project_id: project, name, version: page.version, cell, action: {kind: 'read'},
  });
  const saved: (CellOutput | null)[] = [];
  if (run.form === 'notebook') {
    let cells;
    try { cells = notebook(run.bytes); } catch { return display.markup; }
    for (const [index, cell] of cells.entries()) saved.push(cell.kind === 'code' ? await read(index) : null);
  } else saved.push(await read(null));
  return saved.some(Boolean) ? styleRunStill(renderRunStill(run, saved)) : display.markup;
}

/** One cache per mounted project. Limit concurrent transfers so a large board leaves room for the open page. */
export class BoardStills extends EventTarget {
  private entries = new Map<string, {version: string; value: Promise<TileContent>}>();
  private slots = Array.from({length: 4}, () => Promise.resolve());
  private next = 0;
  project: string;
  constructor(project: string) { super(); this.project = project; }

  /** A run form may have saved output without changing the source revision. */
  refresh(page: BoardPage) {
    const name = pageAddress(page);
    if (this.entries.get(name)?.version !== page.version) return;
    this.entries.delete(name);
    this.dispatchEvent(new Event(name));
  }

  get(page: BoardPage) {
    const address = pageAddress(page);
    const entry = this.entries.get(address);
    if (entry?.version === page.version) return entry.value;
    const slot = this.next++ % this.slots.length;
    const value: Promise<TileContent> = this.slots[slot]!.then(() =>
      this.entries.get(address)?.value === value ? readTile(this.project, page) : {markup:''});
    this.slots[slot] = value.then(() => {}, () => {
      if (this.entries.get(address)?.value === value) this.entries.delete(address);
    });
    this.entries.set(address, {version: page.version, value});
    return value;
  }

  retain(pages: readonly BoardPage[]) {
    const active = new Map(pages.map(page => [pageAddress(page), page.version]));
    for (const [name, entry] of this.entries)
      if (active.get(name) !== entry.version) this.entries.delete(name);
  }
}
