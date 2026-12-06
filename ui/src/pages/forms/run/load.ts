import type { BoardPage, FetchPage, PageContent } from '../../../../../core/proto/protocol.ts';
import { isPicture, type RunFile } from './still.ts';

/** Use the page's pinned revision for every chunk. A retained piece can belong
 * to an older file; its current parent's companions do not describe that file. */
export async function loadRunPicture(project: string, page: BoardPage, address: string,
  fetch: (args: FetchPage) => Promise<PageContent>): Promise<RunFile | undefined> {
  const parent = [page.area, page.name].filter(Boolean).join('/');
  const pieceName = address === parent ? page.selected : address.slice(parent.length + 1);
  const piece = page.pieces.find(p => p.name === pieceName);
  if ((piece?.source?.form ?? page.form) !== 'jsx') return;
  if (piece?.source && piece.source.file.digest !== page.files[0]?.digest) return;
  const picture = page.files.slice(1).find(f => isPicture(f.name));
  if (!picture) return;
  const chunks: Uint8Array[] = [];
  let count = 0, offset: number | null | undefined = 0;
  do {
    const part: PageContent = await fetch({ project_id: project, name: address,
      file: picture.name, version: page.version, offset });
    if (part.file !== picture.name || part.version !== page.version) return;
    chunks.push(Uint8Array.from(part.bytes));
    count += part.bytes.length;
    offset = part.next;
  } while (offset != null);
  const bytes = new Uint8Array(count);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
  return { name: picture.name, bytes };
}
