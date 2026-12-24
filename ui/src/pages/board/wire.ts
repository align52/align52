import type { BoardPage, CellOutput } from '../../../../core/proto/protocol.ts';
import { clearError, client, fail, onBeforeProjectClose, page, records } from '../../page.ts';
import { pageClient } from '../../workspace/target-pages.ts';
import { recordKey, targetOf } from '../../client.ts';
import { readFile as fetchFile, readPage as fetchPage } from '../pane.tsx';
import { isRunForm, notebook, renderRunStill } from '../forms/run/still.ts';
import { styleRunStill } from '../forms/run/style.ts';
import { SharedRead } from './shared-read.ts';
import { pageAddress } from './model.ts';
import { extractSentence } from './sentence.ts';
import { watchPageIndex, type WatchHandlers, type PageSnapshot, type PagesTransport } from './feed.ts';

import { envStore } from '../../workspace/environments.ts';

// The board stays with the project record when another machine's tab comes forward.
const boardTarget = (project: string) => targetOf(records.projects.get(project));
const boardKey = (project: string) => recordKey(boardTarget(project), project);
export function boardConnection(target = current?.target) {
  if (!target) return '';
  const name = envStore.environmentById(target)?.name ?? 'The environment';
  if (envStore.isTargetReconnecting(target)) return name + ' is reconnecting.';
  if (envStore.isTargetOffline(target)) return name + ' is offline.';
  return '';
}

// Board, preview and page tabs share one outstanding list call.
type Listener = Pick<WatchHandlers, 'onSnapshot'> & Partial<Pick<WatchHandlers, 'onError'>>;
type Subscription = {
  key: string; target: string; generation: number; project: string; priced: boolean;
  watching: boolean; listeners: Set<Listener>; snapshot?: PageSnapshot; stop: () => void;
};
let current: Subscription | undefined;
let reported: {key:string; message:string} | undefined;
const closingBoards = new Set<string>();
const isProjectOpen = (project: string) => !!records.projects.get(project)?.open;

/** Stops any board watch for `project` before `project.close` runs so closing neither sends a post-close
 *  replacement `pages.list` nor surfaces the core's `gone` release of the parked `since` wait as an error. */
export function closingBoard(project: string): () => void {
  const key = boardKey(project);
  closingBoards.add(key);
  if (current?.key === key) {
    const entry = current;
    current = undefined;
    entry.stop();
  }
  return () => { closingBoards.delete(key); };
}
onBeforeProjectClose(closingBoard);

function start(entry: Subscription) {
  // The new list itself releases any parked call. A reply from the old
  // generation cannot send a continuation through the replacement client.
  entry.watching = false;
  entry.stop();
  entry.watching = true;
  const {key, project, priced, target, generation} = entry;
  const peer = pageClient(target);
  if (!peer) { entry.watching = false; return; }
  const stillOpen = () => boardTarget(project) === target && records.forTarget(target).generation === generation &&
    isProjectOpen(project) && !closingBoards.has(key);
  const transport: PagesTransport = {
    list: args => peer.call('pages.list', priced ? args : {...args, canvas:true}),
  };
  entry.stop = watchPageIndex(transport, project, {
    onSnapshot(snapshot) {
      if (!stillOpen()) return;
      const cache = sources.get(entry);
      if (cache) {
        const versions = new Map(snapshot.pages.map(p => [pageAddress(p),p.version]));
        for (const [name, item] of cache) if (versions.get(name) !== item.version) cache.delete(name);
      }
      if (!priced) snapshot.canvasOnly = true;
      entry.snapshot = snapshot;
      if (reported?.key === key) {
        if (page.error === reported.message) clearError(project);
        reported = undefined;
      }
      for (const listener of entry.listeners) listener.onSnapshot(snapshot);
    },
    onError(error) {
      entry.watching = false;
      if (!stillOpen()) return;
      const message = boardConnection(target) || (error instanceof Error ? error.message : String(error));
      reported = {key, message};
      fail(message, project);
      for (const listener of entry.listeners) listener.onError?.(message);
    },
  }, () => entry.watching && stillOpen());
}

export function resumeBoard(target: string, project: string) {
  if (current?.target === target && !current.watching) reloadBoard(project);
}

export function reloadBoard(project: string) {
  const key = boardKey(project);
  if (current?.key === key && current.generation === records.forTarget(current.target).generation &&
      isProjectOpen(project) && !closingBoards.has(key) && !boardConnection()) start(current);
}

export function subscribeBoard(project: string, handlers: Listener, prices = false) {
  const target = boardTarget(project);
  const key = recordKey(target, project);
  if (!isProjectOpen(project) || closingBoards.has(key)) return () => {};
  const generation = records.forTarget(target).generation;
  if (!current || current.key !== key || current.generation !== generation) {
    current?.stop();
    current = {key, target, generation, project, priced:prices, watching:false, listeners:new Set(), stop:() => {}};
  }
  const entry = current;
  entry.listeners.add(handlers);
  if (!entry.watching || (prices && !entry.priced)) {
    entry.priced ||= prices;
    start(entry);
  } else if (entry.snapshot && !(prices && entry.snapshot.canvasOnly)) handlers.onSnapshot(entry.snapshot);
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

async function readPreview(project: string, page: BoardPage, signal: AbortSignal): Promise<TileContent> {
  const name = pageAddress(page);
  let primary;
  if (possibleNote(page)) {
    primary = await readFile(project, name, page, signal);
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
  return {markup:await readStill(project,page,primary, signal)};
}

/** Keep only still markup. Never retain the live preparer or mount a run form in a tile. */
async function readStill(project: string, page: BoardPage, primary?: Awaited<ReturnType<typeof readFile>>, signal?: AbortSignal) {
  const name = pageAddress(page);
  const display = await readPage(project, name, page, primary, signal);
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

// The active board subscription owns both completed sources and reads in flight.
// A new target, generation or subscription has a different owner. Only the
// opened-page path can use a preparer. A tile gets just the inert projection.
type Primary = Awaited<ReturnType<typeof fetchFile>>;
type Display = Awaited<ReturnType<typeof fetchPage>>;
type Source = {version: string; primary?: SharedRead<Primary>; display?: SharedRead<Display>; bytes: number};
const sources = new WeakMap<object, Map<string, Source>>();
const limit = 48;
const budget = 32 * 1024 * 1024;
// A pending request is owned by its consumers. Evicting it could
// duplicate a transfer, or skip a queued face on a very wide view.
function trim<T extends {bytes:number; display?: {pending:boolean}}>(entries:Map<string,T>) {
  let total = 0, count = 0;
  for (const {bytes, display} of entries.values()) {
    if (bytes < 0 || display?.pending) continue;
    total += bytes;
    count++;
  }
  for (const [name, {bytes, display}] of entries) {
    if (count <= limit && total <= budget) break;
    if (bytes < 0 || display?.pending) continue;
    total -= bytes;
    count--;
    entries.delete(name);
  }
}

function sourceFor(project: string, name: string, version: string) {
  const owner = current;
  if (!owner || owner.generation !== records.forTarget(owner.target).generation || owner.key !== boardKey(project)) return;
  let cache = sources.get(owner);
  if (!cache) sources.set(owner, cache = new Map());
  const old = cache.get(name);
  const entry: Source = old?.version === version ? old : {version, bytes:-1};
  cache.delete(name);
  cache.set(name, entry);
  const entries = cache;
  const failed = () => { if (entries.get(name) === entry) entries.delete(name); };
  const charge = (bytes:number) => {
    entry.bytes = Math.max(0,entry.bytes) + bytes;
    trim(entries);
  };
  return {entry, failed, charge};
}

export function readFile(project: string, name: string, page: BoardPage, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject<Primary>(signal.reason);
  const files = !page.selected && name === pageAddress(page) && ['html','svg'].includes(page.form)
    && page.files.length <= 257 ? page.files.slice(1).map(f => f.name) : [];
  const start = (stop?: AbortSignal) => fetchFile(project, name, page.version, undefined, files, stop);
  const slot = sourceFor(project, name, page.version);
  if (!slot) return start(signal);
  const {entry, failed, charge} = slot;
  entry.primary ??= new SharedRead(start, file => {
    const size = [...file.cache.values()].reduce((n, bytes) => n + bytes.byteLength, file.bytes.byteLength);
    charge(size);
  }, failed);
  return entry.primary.join(signal);
}

export function readPage(project: string, name: string, page: BoardPage, primary?: Primary, signal?: AbortSignal) {
  if (signal?.aborted) return Promise.reject<Display>(signal.reason);
  const slot = sourceFor(project, name, page.version);
  if (!slot) return fetchPage(project, name, page, primary, signal);
  const {entry, failed, charge} = slot;
  entry.display ??= new SharedRead(async stop => {
    const file = primary ?? await readFile(project, name, page, stop);
    stop.throwIfAborted();
    return fetchPage(project, name, page, file, stop);
  }, display => charge(2 * display.markup.length), () => {
    // A direct file reader can still be waiting on the same primary.
    if (entry.primary?.pending) delete entry.display;
    else failed();
  });
  return entry.display.join(signal);
}

const changedRuns = new EventTarget();
export function savedRun(project: string) {
  const key = boardKey(project);
  return (page:BoardPage) => changedRuns.dispatchEvent(new CustomEvent(key,{detail:page}));
}

/** One cache per mounted project. Limit concurrent transfers so a large board leaves room for the open page. */
export class BoardStills extends EventTarget {
  private entries = new Map<string, {version: string; bytes: number; value: SharedRead<TileContent>}>();
  private sentences = new Map<string, {version: string; text: string}>();
  private sentencePending = new Map<string, {version: string; value: Promise<string>}>();
  private active = 0;
  private waiting: (() => void)[] = [];
  private async schedule(load:() => Promise<TileContent>) {
    if (this.active === 4) await new Promise<void>(start => this.waiting.push(start));
    else this.active++;
    try { return await load(); }
    finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }
  project: string;
  constructor(project: string) { super(); this.project = project; }

  listenForRuns() {
    const key = boardKey(this.project);
    const refresh = (event:Event) => this.refresh((event as CustomEvent<BoardPage>).detail);
    changedRuns.addEventListener(key,refresh);
    return () => changedRuns.removeEventListener(key,refresh);
  }

  /** A run form may have saved output without changing the source revision. */
  refresh(page: BoardPage) {
    const name = pageAddress(page);
    const entry = this.entries.get(name);
    if (entry && entry.version !== page.version) return;
    this.entries.delete(name);
    this.sentences.delete(name);
    this.sentencePending.delete(name);
    this.dispatchEvent(new Event(name));
  }

  get(page: BoardPage, signal?: AbortSignal): Promise<TileContent> {
    if (signal?.aborted) return Promise.reject(signal.reason);
    const address = pageAddress(page);
    const entry = this.entries.get(address);
    if (entry?.version === page.version) {
      this.entries.delete(address);
      this.entries.set(address,entry);
      return entry.value.join(signal);
    }
    const owner = current;
    const value: SharedRead<TileContent> = new SharedRead<TileContent>(stop => this.schedule(async () => {
      await Promise.resolve();
      stop.throwIfAborted();
      if (current !== owner) throw Error('The board has changed.');
      return this.entries.get(address)?.value === value ? readPreview(this.project, page, stop) : {markup:''};
    }), content => {
      added.bytes = 2 * ('markup' in content ? content.markup.length : content.note.length);
      trim(this.entries);
    }, () => {
      if (this.entries.get(address)?.value === value) this.entries.delete(address);
    });
    const added = {version:page.version, value, bytes:-1};
    this.entries.set(address, added);
    return value.join(signal);
  }

  /** Synchronously read a version-matched extracted sentence if already cached. */
  cachedSentence(page: BoardPage): string | undefined {
    const entry = this.sentences.get(pageAddress(page));
    return entry?.version === page.version ? entry.text : undefined;
  }

  /** Extract and cache the first short sentence of a page's still by its version. */
  sentence(page: BoardPage): Promise<string> {
    const address = pageAddress(page);
    const ready = this.sentences.get(address);
    if (ready?.version === page.version) return Promise.resolve(ready.text);
    const pending = this.sentencePending.get(address);
    if (pending?.version === page.version) return pending.value;
    const value = this.get(page).then(
      (content) => {
        const text = extractSentence(content, page.title);
        if (this.sentencePending.get(address)?.value === value) {
          this.sentencePending.delete(address);
          this.sentences.set(address, {version: page.version, text});
        }
        return text;
      },
      () => {
        if (this.sentencePending.get(address)?.value === value) this.sentencePending.delete(address);
        return '';
      },
    );
    this.sentencePending.set(address, {version: page.version, value});
    return value;
  }

  retain(pages: readonly BoardPage[]) {
    const active = new Map(pages.map(page => [pageAddress(page), page.version]));
    for (const [name, entry] of this.entries)
      if (active.get(name) !== entry.version) this.entries.delete(name);
    for (const [name, entry] of this.sentences)
      if (active.get(name) !== entry.version) this.sentences.delete(name);
    for (const [name, entry] of this.sentencePending)
      if (active.get(name) !== entry.version) this.sentencePending.delete(name);
  }
}
