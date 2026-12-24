import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { I } from '../../ui.tsx';
import type { BinDisk, BoardNote } from '../../../../core/proto/protocol.ts';
import { Key, ListRow, Mark, PlainName, StateSign } from '../../kit/index.ts';
import {
  binCountWords,
  binHeadLine,
  emptyBinLabel,
  formatBinTime,
  formatBytes,
  formatDigestPath,
  leavesIn,
  type BinnedItem,
} from './model.ts';
import { Thumbnail } from './thumbnail.tsx';
import { NoteEntry } from './leaf.tsx';
import { NoteLines, type NoteEditor } from './note.tsx';
import type { BoardStills } from './wire.ts';

export function IdeaBinPane({
  items,
  disk,
  unseenSince,
  selectedAddress,
  close,
  open,
  change,
  emptyBin,
  stills,
}: {
  items: BinnedItem[];
  disk?: BinDisk | null;
  unseenSince?: number | null;
  selectedAddress?: { address: string; seq: number };
  close: () => void;
  open: (name: string) => void;
  change?: (item: BinnedItem, kind: 'restore_page' | 'restore_piece' | 'delete_forever' | 'restore_note' | 'delete_note') => Promise<void>;
  emptyBin?: () => Promise<void>;
  stills: BoardStills;
}) {
  const [picked, select] = useState(selectedAddress?.address ?? '');
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!selectedAddress?.address) return;
    select(selectedAddress.address);
    const row = scroller.current?.querySelector<HTMLElement>(`[aria-label="${CSS.escape(selectedAddress.address)}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [selectedAddress?.address, selectedAddress?.seq]);
  const pageCount = items.filter((i) => i.kind === 'page').length;
  const noteCount = items.filter((i) => i.kind === 'note').length;
  const pieceCount = items.length - pageCount - noteCount;
  const fileCount = disk?.file_count ?? 0;
  const totalBytes = disk?.total_bytes ?? 0;
  const subtitle = binHeadLine(items.length, totalBytes);

  return (
    <aside class="pb-side" aria-label="Idea bin">
      <header class="kit-pane-head">
        <span class="kit-maker-tile"><StateSign state="bin" /></span>
        <div>
          <strong>Idea bin</strong>
          <small>{subtitle}</small>
        </div>
        <Key rank="quiet" cap="esc" aria-label="Close idea bin" onClick={close}>Close idea bin</Key>
      </header>
      {items.length > 0 && (
        <div ref={scroller} class="pb-scroll">
          <ul class="kit-rows kit-bin-rows" aria-label="Idea bin entries">
            {items.map((item) => {
              const active = picked === item.address;
              const isNew = unseenSince !== null
                && unseenSince !== undefined
                && item.binnedAt !== undefined
                && item.binnedAt > unseenSince
                && item.binnedBy !== 'you';
              const showAgentReason = !item.binnedAutomatic && !!item.binnedBy && item.binnedBy !== 'you';
              const reason = item.binnedAutomatic ? item.binnedReason ?? 'Binned by time' : showAgentReason ? item.binnedReason || 'Binned' : null;
              const leaves = leavesIn(item.leaves);
              return (
                <ListRow key={item.address} label={item.address} className="pb-bin-entry" selected={active}>
                  <div class="kit-bin-row">
                    <button
                      type="button"
                      class="kit-bin-pick"
                      aria-pressed={active}
                      onClick={() => select(active ? '' : item.address)}
                    >
                      <span class="kit-miniature">{item.page ? <Thumbnail page={item.page} stills={stills} />
                        : <span class="pb-note-mini"><NoteLines text={item.note!.text} picture /></span>}</span>
                      <span class="kit-bin-maker"><Mark maker={item.maker} size={12} /></span>
                      <strong>{item.piece ?? item.title}</strong>
                      <time data-new={isNew || undefined}>{formatBinTime(item.time)}</time>
                      {item.note ? <span class="pb-bin-note-line">{item.noteCard ?? 'Project note'}</span> : <PlainName name={item.address} />}
                      {item.bytes > 0 && <span class="kit-bin-size">{formatBytes(item.bytes)}</span>}
                      {(reason || leaves) && (
                        <span class="kit-bin-reason" data-plain={item.binnedAutomatic || undefined}>
                          {showAgentReason && <Mark maker={item.binnedBy!} size={12} />}
                          <span>{reason}</span>
                          {leaves && <span class="kit-bin-leaves">{leaves}</span>}
                        </span>
                      )}
                    </button>
                    {active && item.files.length > 0 && (
                      <div class="kit-bin-files" aria-label="Version files">
                        {item.files.map((file) => (
                          <div key={`${file.version}-${file.digest}`}>
                            <span>v{file.version}</span>
                            <span title={`pages/files/${file.digest}`}>{formatDigestPath(file.digest)}</span>
                            <span>{formatBytes(file.bytes)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                    {active && (
                      <div class="kit-bin-actions">
                        {change && (
                          <Key onClick={() => void change(item, item.kind === 'note' ? 'restore_note' : item.kind === 'piece' ? 'restore_piece' : 'restore_page')}>
                            {item.note && !item.noteCard ? 'Bring back to Notes' : 'Bring back to board'}
                          </Key>
                        )}
                        {item.kind !== 'note' && <Key rank="quiet" onClick={() => open(item.address)}>{`Open ${item.kind}`}</Key>}
                        {change && (
                          <Key rank="quiet" tone="gone" class="kit-bin-delete"
                            onClick={() => void change(item, item.kind === 'note' ? 'delete_note' : 'delete_forever')}>
                            {`Delete ${item.kind} for good`}
                          </Key>
                        )}
                      </div>
                    )}
                  </div>
                </ListRow>
              );
            })}
          </ul>
        </div>
      )}
      {items.length > 0 && (
        <footer class="kit-bin-foot">
          <p class="kit-bin-counts">{binCountWords(pageCount, pieceCount, noteCount, fileCount)}</p>
          {emptyBin && (
            <Key rank="quiet" tone="gone" onClick={() => void emptyBin()}>
              {emptyBinLabel(pageCount, pieceCount, noteCount)}
            </Key>
          )}
        </footer>
      )}
    </aside>
  );
}

export function NotesPane({notes, selected, editor, keys, close}: {
  notes: BoardNote[]; selected: string; editor: NoteEditor; keys: ComponentChildren; close: () => void;
}) {
  const {draft} = editor;
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!selected) return;
    const row = scroller.current?.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(selected)}"]`);
    row?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return <aside class="pb-side" aria-label="Project notes">
    <header class="kit-pane-head">
      <span class="kit-maker-tile"><I n="pad"/></span>
      <div><strong>Notes</strong></div>
      <Key rank="quiet" cap="esc" aria-label="Close notes" onClick={close}>Close notes</Key>
    </header>
    <div ref={scroller} class="pb-scroll">
      <ul class="kit-rows kit-bin-rows" aria-label="Project notes">
        {draft && !draft.note && !draft.on && <ListRow><NoteEntry editor={editor}/></ListRow>}
        {notes.map(note => {
          const active = selected === note.id;
          return <ListRow key={note.id} selected={active}>
            <NoteEntry note={note} editor={editor} selected={active}/>
            {active && <div class="kit-bin-actions">{keys}</div>}
          </ListRow>;
        })}
      </ul>
    </div>
  </aside>;
}
