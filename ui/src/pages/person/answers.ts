// Page answering state: live synchronization with core (`pages.answer_read`, `pages.answer`,
// `pages.answer_sketch`), sketch upload via `pages.upload`, and tally/label helpers.
import type {
  AnswerEdit,
  AnswerMark,
  AnswerMeaning,
  AnswerSketchContent,
  BoardPage,
  PageAnswer,
  PageAnswersSpec,
} from '../../../../core/proto/protocol.ts';
import { call, serves } from '../../page.ts';
import { uploadPageBytes } from './store.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Past-tense display form for a mark shown as a settled status on a part or in the page tally. */
const PAST_WORDS: Record<string, string> = {
  want: 'Wanted',
  discard: 'Discarded',
  keep: 'Kept',
  drop: 'Dropped',
  choose: 'Chosen',
  skip: 'Skipped',
};

export function markStatusWord(mark: Pick<AnswerMark, 'word'>): string {
  return PAST_WORDS[mark.word.toLowerCase()] ?? mark.word;
}

export function markTallyWord(mark: Pick<AnswerMark, 'word'>): string {
  return markStatusWord(mark).toLowerCase();
}

export interface TallyEntry {
  word: string;
  label: string;
  meaning: AnswerMeaning;
  count: number;
}

export interface AnswerTally {
  entries: TallyEntry[];
  open: number;
  answered: number;
  total: number;
}

/** Count marks and open parts for an answerable page.
 *  When a `--pick-one` set has a chosen `:keep` part, the remaining unmarked parts of that set are settled (not open). */
export function computeTally(
  spec: PageAnswersSpec,
  marks: Readonly<Partial<Record<string, string>>>,
): AnswerTally {
  const settledPickOne = new Set<string>();
  for (const group of spec.pick_one ?? []) {
    const winner = group.find((part) => {
      const word = marks[part];
      return Boolean(word && spec.marks.some((m) => m.word === word && m.meaning === 'keep'));
    });
    if (winner) {
      for (const part of group) {
        if (part !== winner && !marks[part]) settledPickOne.add(part);
      }
    }
  }
  const counts = new Map<string, number>();
  for (const m of spec.marks) counts.set(m.word, 0);
  let open = 0;
  let answered = 0;
  for (const part of spec.parts) {
    const word = marks[part];
    if (word && counts.has(word)) {
      counts.set(word, (counts.get(word) ?? 0) + 1);
      answered++;
    } else if (!settledPickOne.has(part)) {
      open++;
    }
  }
  return {
    entries: spec.marks.map((m) => ({
      word: m.word,
      label: markTallyWord(m),
      meaning: m.meaning,
      count: counts.get(m.word) ?? 0,
    })),
    open,
    answered,
    total: spec.parts.length,
  };
}

/** Readable display name for a declared piece, falling back to its slug. */
export function pieceDisplayName(page: Pick<BoardPage, 'pieces'>, piece: string): string {
  const found = page.pieces.find((p) => p.name === piece && p.state !== 'idea_bin');
  const label = found?.label?.trim();
  return label || piece;
}

export function answersSupported(): boolean {
  return serves('pages.answer_read') && serves('pages.answer') && serves('pages.answer_sketch');
}

function isTerminalError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = (error as { code?: unknown }).code;
  return code === 'conflict' || code === 'gone' || code === 'unknown' || code === 'denied';
}

/** Watch one page version's answer state with `since` long-polling. Re-syncs automatically across windows and restarts. */
export function watchPageAnswer(
  projectId: string,
  name: string,
  version: string,
  onAnswer: (answer: PageAnswer) => void,
  onError?: (error: unknown) => void,
): () => void {
  if (!answersSupported()) return () => {};
  let active = true;
  let since: string | undefined;
  let timer = 0;
  let delay = 250;

  const loop = async () => {
    while (active) {
      try {
        const answer = await call('pages.answer_read', {
          project_id: projectId,
          name,
          version,
          ...(since !== undefined ? { since } : {}),
        });
        if (!active) return;
        since = answer.version;
        delay = 250;
        onAnswer(answer);
      } catch (error) {
        if (!active) return;
        if (isTerminalError(error)) return;
        onError?.(error);
        since = undefined;
        await new Promise<void>((resolve) => {
          timer = window.setTimeout(resolve, delay);
        });
        delay = Math.min(2000, delay * 2);
      }
    }
  };
  void loop();
  return () => {
    active = false;
    if (timer) clearTimeout(timer);
  };
}

export async function editPageAnswer(
  projectId: string,
  name: string,
  version: string,
  edit: AnswerEdit,
): Promise<PageAnswer> {
  return call('pages.answer', {
    project_id: projectId,
    name,
    version,
    edit,
  });
}

// Serialize sketch uploads on the shared device link so concurrent saves never overwrite the same filename slot.
let sketchQueue: Promise<unknown> = Promise.resolve();

export function uploadAndAttachSketch(
  projectId: string,
  name: string,
  version: string,
  piece: string | null,
  file: string,
  svgSource: string,
): Promise<PageAnswer> {
  const run = sketchQueue.then(async () => {
    const bytes = encoder.encode(svgSource);
    await uploadPageBytes(
      {
        upload: (args) => call('pages.upload', args),
        edit: (args) => call('pages.edit', args),
      },
      file,
      bytes,
      projectId,
    );
    return call('pages.answer', {
      project_id: projectId,
      name,
      version,
      edit: { kind: 'attach_sketch', piece, file },
    });
  });
  sketchQueue = run.catch(() => {});
  return run;
}

const sketchCache = new Map<string, string>();

/** Fetch an attached sketch's SVG text in 48 KiB chunks, cached by digest. */
export async function fetchAnswerSketch(
  projectId: string,
  name: string,
  version: string,
  piece: string | null,
  digest: string,
): Promise<string> {
  const cacheKey = `${projectId}\0${name}\0${version}\0${piece ?? ''}\0${digest}`;
  const cached = sketchCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const chunks: Uint8Array[] = [];
  let offset = 0;
  let total = 0;
  let part: AnswerSketchContent;
  do {
    part = await call('pages.answer_sketch', {
      project_id: projectId,
      name,
      version,
      piece,
      offset,
    });
    const bytes = Uint8Array.from(part.bytes);
    chunks.push(bytes);
    total += bytes.length;
    offset = part.next ?? 0;
  } while (offset);

  const merged = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    merged.set(chunk, at);
    at += chunk.length;
  }
  const svg = decoder.decode(merged);
  if (sketchCache.size > 64) {
    const oldest = sketchCache.keys().next().value;
    if (oldest !== undefined) sketchCache.delete(oldest);
  }
  sketchCache.set(cacheKey, svg);
  return svg;
}
