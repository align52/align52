import type { PagePiece } from '../../../../core/proto/protocol.ts';
import { normalizeSegment } from './model.ts';

export interface PieceDescriptor {
  name: string;
  selector?: string | null;
}

export function descriptorsOf(pieces: readonly PagePiece[]): PieceDescriptor[] {
  return pieces.map(piece => ({name: piece.name, selector: piece.source?.selector}));
}

/** The assigned name and the source selector can differ. Distinct selectors can even share a slug. */
export function matchDeclaredPiece(raw: string, ordered: readonly PieceDescriptor[]): string | null {
  const identity = raw.trim();
  const exact = ordered.find(p => (p.selector ?? p.name) === identity);
  if (exact) return exact.name;
  // The definition renderer prints uppercase HTTP methods. Paths and table identifiers retain case.
  const operation = identity.replace(/^[A-Z]+(?= \/)/, method => method.toLowerCase());
  const byMethod = ordered.find(p => p.selector === operation);
  if (byMethod) return byMethod.name;
  const slug = normalizeSegment(raw);
  const candidates = ordered.filter(p => normalizeSegment(p.selector ?? p.name) === slug);
  return candidates.length === 1 ? candidates[0]!.name : null;
}

export interface PieceMatch {
  piece: string;
  element: Element | Range;
}

/** The still painter drops data-piece. Match its retained siblings to the inert source template.
 * It drops unsupported subtrees whole. No second list of permissible elements or attributes is needed. */
export function matchPaintedPieces(doc: Document, markup: string, pieces: readonly PagePiece[]): PieceMatch[] {
  const declared = descriptorsOf(pieces);
  const template = doc.createElement('template');
  template.innerHTML = markup;
  const matches: PieceMatch[] = [];
  function record(raw: string | null, element: Element | Range) {
    if (!raw) return;
    const piece = matchDeclaredPiece(raw, declared);
    if (piece) matches.push({piece, element});
  }
  function visit(source: ParentNode, next: Element | null): Element | null {
    for (const el of source.children) {
      if (['html','head','body'].includes(el.localName)) {
        next = visit(el, next);
      } else if (next && el.localName === next.localName && el.namespaceURI === next.namespaceURI) {
        record(el.getAttribute('data-piece'), next);
        visit(el, next.firstElementChild);
        next = next.nextElementSibling;
      }
    }
    return next;
  }
  visit(template.content, doc.body.firstElementChild);
  for (const el of doc.body.querySelectorAll('h1,h2,h3,h4,h5,h6,g.forms-code-entity,[data-piece]')) {
    record(el.getAttribute('data-piece') ?? el.getAttribute('title') ??
      el.querySelector('.entity-name title')?.textContent ?? el.textContent, el.closest('.forms-code-group') ?? el);
  }
  return matches;
}

/** When Markdown falls back to source in the joined dispatcher, its displayed lines still have addresses.
 * Match the service's ATX and Setext sections, omitting headings inside fenced code. Range offsets are in
 * the painted text node's UTF-16 units, independent of the wire's byte offsets. */
export function markdownRanges(doc: Document, pieces: readonly PagePiece[]): PieceMatch[] {
  const pre = doc.body.querySelector(':scope > pre:only-of-type');
  const text = pre?.firstChild;
  if (!text || text.nodeType !== 3 || text.nextSibling) return [];
  const source = text.textContent ?? '';
  const sections: {start:number; label:string}[] = [];
  let previous: {start:number; label:string} | undefined;
  let fence = '', offset = 0;
  for (const raw of source.split('\n')) {
    const line = raw.trimEnd();
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = '';
    } else if (marker) {
      fence = marker[1]!;
      previous = undefined;
    } else {
      const heading = /^ {0,3}#{1,6}\s+(.+)$/.exec(line);
      if (heading) {
        sections.push({start:offset,label:heading[1]!.replace(/\s+#+$/, '').trim()});
        previous = undefined;
      } else if (previous && /^ {0,3}(?:=+|-+)$/.test(line)) {
        sections.push(previous);
        previous = undefined;
      } else previous = line.trim() && !/^ {4}/.test(line) ? {start:offset,label:line.trim()} : undefined;
    }
    offset += raw.length + 1;
  }
  const declared = descriptorsOf(pieces);
  return sections.flatMap(({start,label}, i) => {
    const piece = matchDeclaredPiece(label, declared);
    if (!piece) return [];
    const element = doc.createRange();
    element.setStart(text, start);
    element.setEnd(text, sections[i+1]?.start ?? source.length);
    return [{piece, element}];
  });
}
