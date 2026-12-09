// Readable page and piece addresses for the person's sketches, notes and pointed pieces.
// Matches core/src/plan/files.rs::slug and docs/build/pages-contract.md.

/** Normalize one address segment to lowercase Unicode letters and digits joined by single hyphens. */
export function slugSegment(raw: string, fallback = 'element'): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^\p{Alphabetic}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug || fallback;
}

/** Collapse runs of whitespace in a display title to single spaces. */
export function cleanTitle(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export interface PageAddress {
  area: string | null;
  name: string;
  address: string;
  explicit: boolean;
}

/** Parse a name typed by the person (either `page` or `area/page`). Areas stay one level deep. */
export function parseTypedAddress(typed: string, defaultArea?: string | null): PageAddress | null {
  const trimmed = typed.trim();
  if (!trimmed) return null;
  const parts = trimmed.split('/').map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  if (parts.length >= 2) {
    const area = slugSegment(parts[0]!);
    const name = slugSegment(parts.slice(1).join(' '));
    return { area, name, address: `${area}/${name}`, explicit: true };
  }
  const area = defaultArea?.trim() ? slugSegment(defaultArea) : null;
  const name = slugSegment(parts[0]!);
  return { area, name, address: area ? `${area}/${name}` : name, explicit: true };
}

/** Take up to `maxWords` alphanumeric words from the front of `text` to form a readable page slug. */
export function firstWordsSlug(text: string, fallback: string, maxWords = 6): string {
  const words = text
    .toLowerCase()
    .match(/[\p{Alphabetic}\p{N}]+/gu);
  if (!words?.length) return fallback;
  return words.slice(0, maxWords).join('-');
}

/** Deduplicate an auto-derived address against existing board addresses with the service’s option suffix. */
export function deduplicateAddress(
  area: string | null,
  baseName: string,
  existing?: Iterable<string>,
): { area: string | null; name: string; address: string } {
  const taken = existing ? new Set(existing) : undefined;
  const qualify = (n: string) => (area ? `${area}/${n}` : n);
  let name = baseName;
  while (taken?.has(qualify(name))) {
    name += '-option';
  }
  return { area, name, address: qualify(name) };
}

const MAX_TITLE = 90;
const trimTitle = (text: string) => (text.length > MAX_TITLE ? text.slice(0, MAX_TITLE - 1).trimEnd() + '…' : text);

/** Derive a sketch's display title from its first drawn words or typed name. */
export function deriveSketchTitle(firstWords: string, typedName = ''): string {
  const words = cleanTitle(firstWords);
  if (words) return trimTitle(words);
  const typed = cleanTitle(typedName.split('/').filter(Boolean).at(-1) ?? '');
  return typed ? trimTitle(typed) : 'Sketch';
}

/** Derive a sketch's address: explicit typed name renews as entered; auto names avoid collisions. */
export function resolveSketchAddress(
  firstWords: string,
  typedName = '',
  opts: { area?: string | null; existing?: Iterable<string> } = {},
): PageAddress {
  const explicit = parseTypedAddress(typedName, opts.area);
  if (explicit) return explicit;
  const area = opts.area?.trim() ? slugSegment(opts.area) : null;
  const base = firstWordsSlug(firstWords, 'sketch');
  return { ...deduplicateAddress(area, base, opts.existing), explicit: false };
}

/** Combine a qualified page address (`page` or `area/page`) and a piece name into its full readable address. */
export function fullPieceAddress(pageAddress: string, pieceName: string): string {
  return pageAddress + '/' + pieceName;
}
