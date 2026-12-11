import { Key as ActionKey } from '../../kit/key.tsx';
import { useState } from 'preact/hooks';
import type { BinDisk } from '../../../../core/proto/protocol.ts';
import { Key, ListRow, Mark, PlainName, StateSign } from '../../kit/index.ts';
import {
  emptyBinLabel,
  formatBinTime,
  formatBytes,
  formatDigestPath,
  type BinnedItem,
} from './model.ts';
import { Thumbnail } from './thumbnail.tsx';
import { NoteLines } from './note.tsx';
import { noteLines } from './note-text.ts';
import type { BoardStills } from './wire.ts';

export function IdeaBinPane({
  items,
  disk,
  unseenSince,
  close,
  open,
  change,
  emptyBin,
  stills,
}: {
  items: BinnedItem[];
  disk?: BinDisk | null;
  unseenSince?: number | null;
  close: () => void;
  open: (name: string) => void;
  change?: (item: BinnedItem, kind: 'restore_page' | 'restore_piece' | 'delete_forever' | 'restore_note' | 'delete_note') => Promise<void>;
  emptyBin?: () => Promise<void>;
  stills: BoardStills;
}) {
  const [picked, select] = useState('');
  const pageCount = items.filter((i) => i.kind === 'page').length;
  const noteCount = items.filter((i) => i.kind === 'note').length;
  const pieceCount = items.length - pageCount - noteCount;
  const fileCount = disk?.file_count ?? 0;
  const totalBytes = disk?.total_bytes ?? 0;
  const subtitle = items.length === 0
    ? 'Empty'
    : `${items.length} ${items.length === 1 ? 'item' : 'items'}`;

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
        <div class="pb-scroll">
          <ul class="kit-rows kit-bin-rows" aria-label="Idea bin entries">
            {items.map((item) => {
              const active = picked === item.address;
              const isNew = unseenSince !== null
                && unseenSince !== undefined
                && item.binnedAt !== undefined
                && item.binnedAt > unseenSince
                && item.binnedBy !== 'you';
              const showAgentReason = !item.binnedAutomatic && !!item.binnedBy && item.binnedBy !== 'you';
              return (
                <ListRow key={item.address} label={item.address} className="pb-bin-entry" selected={active}>
                  <div class="kit-bin-row">
                    <ActionKey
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
                      {item.note ? <span class="pb-bin-note-line">{noteLines(item.note.text)[1]?.content}</span> : <PlainName name={item.address} />}
                      {item.bytes > 0 && <span class="kit-bin-size">{formatBytes(item.bytes)}</span>}
                      {item.binnedAutomatic && (
                        <span class="kit-bin-reason" data-plain>
                          <span>{item.binnedReason ?? 'Session ended'}</span>
                        </span>
                      )}
                      {showAgentReason && (
                        <span class="kit-bin-reason">
                          <Mark maker={item.binnedBy!} size={12} />
                          <span>{item.binnedReason || 'Binned'}</span>
                        </span>
                      )}
                    </ActionKey>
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
                        {item.kind !== 'note' && <Key rank="quiet" onClick={() => open(item.address)}>{`Open ${item.kind}`}</Key>}
                        {change && (
                          <Key onClick={() => void change(item, item.kind === 'note' ? 'restore_note' : item.kind === 'piece' ? 'restore_piece' : 'restore_page')}>
                            Bring back to board
                          </Key>
                        )}
                        {change && (
                          <Key tone="gone" onClick={() => void change(item, item.kind === 'note' ? 'delete_note' : 'delete_forever')}>
                            {`Delete ${item.address} for good`}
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
          <dl class="kit-bin-facts">
            <div><dt>Pages</dt><dd>{pageCount}</dd></div>
            <div><dt>Pieces</dt><dd>{pieceCount}</dd></div>
            {noteCount > 0 && <div><dt>Notes</dt><dd>{noteCount}</dd></div>}
            <div><dt>Version files</dt><dd>{fileCount}</dd></div>
            <div><dt>On disk</dt><dd>{formatBytes(totalBytes)}</dd></div>
          </dl>
          {emptyBin && (
            <Key tone="gone" onClick={() => void emptyBin()}>
              {emptyBinLabel(pageCount, pieceCount, noteCount)}
            </Key>
          )}
        </footer>
      )}
    </aside>
  );
}
