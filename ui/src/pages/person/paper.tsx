import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { BoardPage, PagePlace } from '../../../../core/proto/protocol.ts';
import { NotePaper, Tile, type Tool } from '../../kit/index.ts';
import { deriveNoteTitle, resolveNoteAddress } from './names.ts';
import { saveNotePage, type PagesCaller } from './store.ts';

export interface Paper {
  id: number;
  place: PagePlace;
  area?: string;
  tool: Tool;
  source?: string;
  page?: BoardPage;
  original?: string;
  focusName?: boolean;
}

export function CanvasPaper({paper, project, caller, addresses, tool, close}: {
  paper: Paper; project: string; caller: PagesCaller; addresses: string[]; tool: Tool; close: () => void;
}) {
  const root = useRef<HTMLDivElement>(null), text = useRef<HTMLTextAreaElement>(null), name = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState(paper.source ?? ''), [typedName, setName] = useState(paper.original ?? '');
  const [error, fail] = useState(''), [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const options = {area:paper.area, existing:addresses};
  const derived = resolveNoteAddress(note, typedName, options);
  const title = deriveNoteTitle(note);
  const finish = async () => {
    if (saving.current) return;
    if (!note.trim() ||
        (paper.original === derived.address && paper.source === note)) { close(); return; }
    saving.current = true;
    setBusy(true);
    fail('');
    const common = {projectId:project, area:paper.area, existing:addresses, caller, place:paper.place,
      typedName, original:paper.original, version:paper.page?.version, file:paper.page?.files[0]?.name};
    try {
      await saveNotePage({...common, markdown:note});
      close();
    } catch (reason) {
      saving.current = false;
      setBusy(false);
      fail(String(reason));
    }
  };
  const latest = useRef(finish);
  latest.current = finish;
  useLayoutEffect(() => {
    (paper.focusName ? name.current : text.current)?.focus({preventScroll:true});
    const outside = (e: PointerEvent) => {
      if (root.current?.contains(e.target as Node)) return;
      // Commit the editable name before saving the note.
      const active = document.activeElement;
      if (active instanceof HTMLInputElement && root.current?.contains(active)) active.blur();
      queueMicrotask(() => void latest.current());
    };
    document.addEventListener('pointerdown', outside, true);
    return () => { document.removeEventListener('pointerdown', outside, true); };
  }, []);
  useLayoutEffect(() => { if (tool !== paper.tool) void latest.current(); }, [tool]);
  return <div ref={root} class="person-paper" onFocusOut={e => {
    if (!root.current?.contains(e.relatedTarget as Node | null)) queueMicrotask(() => void latest.current());
  }} onKeyDown={e => {
    if (e.isComposing || e.defaultPrevented) return;
    if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey || e.target === name.current))) {
      e.preventDefault(); e.stopPropagation(); void finish();
    }
  }}>
    <Tile title={title} name={derived.address} maker="you" by="You" date="today" state="draft" editing
      face={<NotePaper value={note} inputRef={text} readOnly={busy} onInput={setNote}/>}
      nameField={<input class="kit-edit-name" aria-label="Page name" ref={name} readOnly={busy}
        value={typedName || derived.address} onFocus={e => e.currentTarget.select()}
        onInput={e => setName(e.currentTarget.value)}/>}/>
    {error && <div role="alert">{error}</div>}
  </div>;
}
