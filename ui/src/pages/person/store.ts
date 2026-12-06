// Persist sketches (SVG) and notes (Markdown) through pages.upload + pages.edit.
// Per docs/build/pages-contract.md and core/src/plan/pages/service.rs, device calls automatically receive
// maker = { agent: "you", session: null } from the service.
import type { EditPage, PageMaker, PagePlace, UploadPage } from '../../../../core/proto/protocol.ts';
import {
  deriveNoteTitle,
  deriveSketchTitle,
  resolveNoteAddress,
  resolveSketchAddress,
} from './names.ts';
import { sketchFirstWords, sketchToSvg, type SketchDraft } from './sketch.ts';

/** Upload chunk size required by docs/build/pages-contract.md (48 KiB). */
export const UPLOAD_CHUNK = 48 * 1024;

/** Maker record assigned by the service to pages written from the window (the person). */
export const PERSON_MAKER: Readonly<PageMaker> = Object.freeze({ agent: 'you', session: null });

export interface PagesCaller {
  upload(args: UploadPage): Promise<null>;
  edit(args: EditPage): Promise<string>;
}

export interface SavedPage {
  address: string;
  area: string | null;
  name: string;
  title: string;
  file: string;
  form: 'svg' | 'markdown';
  maker: PageMaker;
  bytes: Uint8Array;
  source: string;
  reply: string;
}

const encoder = new TextEncoder();

/** Upload a file's exact bytes in contiguous 48 KiB chunks starting at offset 0 (one empty chunk if empty). */
export async function uploadPageBytes(
  caller: PagesCaller,
  name: string,
  bytes: Uint8Array,
): Promise<void> {
  if (!bytes.length) {
    await caller.upload({ name, offset: 0, bytes: [] });
    return;
  }
  for (let offset = 0; offset < bytes.length; offset += UPLOAD_CHUNK) {
    const slice = bytes.subarray(offset, Math.min(bytes.length, offset + UPLOAD_CHUNK));
    await caller.upload({ name, offset, bytes: Array.from(slice) });
  }
}

interface PaperPlacement {
  place?: PagePlace;
  original?: string;
  version?: string;
  file?: string;
}

export interface SaveSketchInput extends PaperPlacement {
  projectId: string;
  draft: SketchDraft;
  typedName?: string;
  area?: string | null;
  existing?: Iterable<string>;
  palette?: readonly string[];
  textColor?: string;
  background?: string;
  threads?: string[];
  anchors?: string[];
  caller: PagesCaller;
}

/** Serialize a board sketch to SVG, upload it and store it via pages.edit as the person's page. */
export async function saveSketchPage(input: SaveSketchInput): Promise<SavedPage> {
  const words = sketchFirstWords(input.draft);
  const resolved = resolveSketchAddress(words, input.typedName, {
    area: input.area,
    existing: input.existing,
  });
  const title = deriveSketchTitle(words, input.typedName);
  const source = sketchToSvg(input.draft, {
    title,
    palette: input.palette,
    textColor: input.textColor,
    background: input.background,
  });
  const file = `${resolved.name}.svg`;
  return publish(input, resolved, title, source, file, 'svg');
}

export function saveDrawing(input: PaperPlacement & { projectId:string; area?:string; title:string; source:string; caller:PagesCaller }) {
  const resolved = resolveSketchAddress(input.title, input.original, {area:input.area});
  return publish(input, resolved, input.title.trim() || 'Sketch', input.source, input.file ?? resolved.name + '.svg', 'svg');
}

export interface SaveNoteInput extends PaperPlacement {
  projectId: string;
  markdown: string;
  typedName?: string;
  area?: string | null;
  existing?: Iterable<string>;
  threads?: string[];
  anchors?: string[];
  caller: PagesCaller;
}

/** Upload a Markdown note's exact UTF-8 bytes and store it via pages.edit as the person's page. */
export async function saveNotePage(input: SaveNoteInput): Promise<SavedPage> {
  const source = input.markdown;
  const resolved = resolveNoteAddress(source, input.typedName, {
    area: input.area,
    existing: input.existing,
  });
  const title = deriveNoteTitle(source, input.typedName);
  const file = input.file ?? `${resolved.name}.md`;
  return publish(input, resolved, title, source, file, 'markdown');
}

// A device link stages uploads by filename, shared by every editor using that link.
let publishing: Promise<unknown> = Promise.resolve();
function publish(
  input: PaperPlacement & {caller:PagesCaller; projectId:string; threads?:string[]; anchors?:string[]}, resolved: ReturnType<typeof resolveNoteAddress>,
  title: string, source: string, file: string, form: SavedPage['form'],
): Promise<SavedPage> {
  const write = publishing.then(async () => {
    const bytes = encoder.encode(source);
    await uploadPageBytes(input.caller, file, bytes);
    const show = {
        files: [file],
        fresh_name: !resolved.explicit,
        area: resolved.area,
        name: resolved.name,
        title,
        threads: input.threads ?? [],
        anchors: input.anchors ?? [],
        pieces: [],
    };
    const reply = await input.caller.edit({
      project_id: input.projectId,
      edit: input.place ? {kind:'paper', place:input.place, original:input.original ?? null,
        version:input.version ?? null, show} : {kind:'show', ...show},
    });
    const address = /^(?:Showed|Renewed) (\S+) as a draft\./.exec(reply)?.[1];
    if (!address) throw Error('The service did not return a page address.');
    return {
      address,
      area: resolved.area,
      name: address.split('/').at(-1)!,
      title,
      file,
      form,
      maker: { ...PERSON_MAKER },
      bytes,
      source,
      reply,
    };
  });
  publishing = write.catch(() => {});
  return write;
}
