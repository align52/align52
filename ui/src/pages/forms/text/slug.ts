// Address segment normalization and UTF-8 decoding matching docs/build/pages-contract.md.

const decoder = new TextDecoder('utf-8', { fatal: false });

/** Decode raw UTF-8 page bytes, replacing undecodable sequences and removing a leading BOM. */
export function decodeUtf8(bytes: Uint8Array): string {
  const text = decoder.decode(bytes);
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

/** Collapse title whitespace to single spaces per the pages contract. */
export function cleanTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

/** Normalize a piece or heading segment to lowercase Unicode letters/digits joined by single hyphens. */
export function slug(raw: string): string {
  const normalized = raw
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'element';
}

/** Deduplicate normalized piece names while preserving first-seen source order. */
export function uniquePieces(raws: Iterable<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of raws) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const name = slug(trimmed);
    if (!seen.has(name)) {
      seen.add(name);
      out.push(name);
    }
  }
  return out;
}

/** Allocate a unique DOM id attribute for a piece slug within one document (repeated slugs take `-2`, `-3`, ...). */
export function createPieceIdAllocator(): (pieceSlug: string) => string {
  const used = new Set<string>();
  return (pieceSlug: string) => {
    const prefix = `piece-${pieceSlug}`;
    let id = prefix;
    for (let n = 2; used.has(id); n++) id = `${prefix}-${n}`;
    used.add(id);
    return id;
  };
}

/** Escape HTML text content and double-quoted attribute values. */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
