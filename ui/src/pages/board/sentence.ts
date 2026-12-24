// Extract one short first sentence from a page's still static text on demand.
// Pure module: works in the browser with DOMParser and in Node unit tests with linkedom.
import { parse, type Block, type Inline } from '../../workspace/markdown.ts';

/** Maximum character length that fits the List's sentence column without awkward truncation. */
export const MAX_SENTENCE_CHARS = 88;

const ABBREVIATIONS = /\b(?:e\.g|i\.e|vs|etc|mr|mrs|ms|dr|no|fig|ch|sec|st|jr|sr)\.$/i;
const SKIP_CONTAINERS = 'style,script,noscript,template,nav,code,pre,table,thead,tbody,tfoot,button,input,select,textarea,kbd,[aria-hidden="true"],[hidden]';

function collapseSpaces(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function normCompare(text: string): string {
  return collapseSpaces(text)
    .toLowerCase()
    .replace(/^["'“”‘’]+|["'“”‘’.:!?]+$/g, '');
}

/** True if `text` is real prose rather than bare figures, code symbols, or a single label word. */
function looksLikeProse(text: string): boolean {
  const words = text.match(/[\p{L}]{2,}/gu);
  if (!words || words.length < 2) return false;
  // Reject strings dominated by code punctuation or numeric telemetry (e.g. "46.9 s", "Lane 1 Set 1").
  const alpha = (text.match(/\p{L}/gu) ?? []).length;
  const nonSpace = text.replace(/\s/g, '').length;
  if (!nonSpace || alpha / nonSpace < 0.55) return false;
  if (/^[A-Z0-9_\s/-]+$/.test(text)) return false;
  return true;
}

/** Cut `raw` at the first sentence end or at a word boundary within `maxLen`, never mid-word.
 *  Skips candidates that merely repeat `title` or carry no readable prose. */
export function trimSentence(raw: string, title = '', maxLen = MAX_SENTENCE_CHARS): string {
  let text = collapseSpaces(raw);
  if (!text) return '';

  const titleNorm = normCompare(title);
  if (titleNorm && normCompare(text) === titleNorm) return '';

  // If the line starts with the title followed by punctuation ("Title: sentence" or "Title — sentence"), keep only the sentence.
  if (titleNorm && text.toLowerCase().startsWith(titleNorm)) {
    const rest = text.slice(title.trim().length).replace(/^[\s:.\-–—]+/, '').trim();
    if (!rest) return '';
    if (text.length > title.trim().length && /^[\s:.\-–—]/.test(text.slice(title.trim().length))) {
      text = rest;
    }
  }

  if (!looksLikeProse(text)) return '';

  // Find the first sentence-ending punctuation followed by whitespace or end-of-string,
  // skipping common abbreviations (e.g., i.e., vs., etc.). Decimals (4.1) and filenames (kit.css)
  // are already excluded because they are not followed by whitespace or end-of-string.
  let sentence = text;
  const re = /[.!?](?:["”’)\]]*)(?=\s|$)/g;
  for (const match of text.matchAll(re)) {
    const end = match.index + match[0].length;
    const prefix = text.slice(0, match.index + 1);
    if (ABBREVIATIONS.test(prefix)) continue;
    // Skip single-letter initials like "A." or "B." at the start.
    if (/\b\p{L}\.$/u.test(prefix) && match.index < 3) continue;
    sentence = text.slice(0, end).trim();
    break;
  }

  if (sentence.length <= maxLen) return sentence;

  // Never cut mid-word: take the last space at or before maxLen - 1 (leaving room for "…").
  const slice = sentence.slice(0, maxLen);
  const cut = slice.lastIndexOf(' ');
  if (cut <= 0) return '';
  const shortened = slice
    .slice(0, cut)
    .replace(/[\s,;:\-–—(]+$/, '')
    .trim();
  if (!shortened || !looksLikeProse(shortened)) return '';
  return shortened + '…';
}

function inlineWords(parts: readonly Inline[]): string {
  return parts
    .map((part) => (typeof part === 'string' ? part : part.t === 'code' ? part.s : inlineWords(part.s)))
    .join('');
}

function firstMarkdownCandidate(blocks: readonly Block[], title: string): string {
  // Pass 1: paragraphs and blockquotes (the actual lead sentence).
  for (const block of blocks) {
    if (block.t === 'p') {
      const hit = trimSentence(inlineWords(block.s), title);
      if (hit) return hit;
    } else if (block.t === 'quote') {
      const hit = firstMarkdownCandidate(block.blocks, title);
      if (hit) return hit;
    }
  }
  // Pass 2: list items or subheadings if there is no paragraph.
  for (const block of blocks) {
    if (block.t === 'ul' || block.t === 'ol') {
      for (const item of block.items) {
        const hit = trimSentence(inlineWords(item.s), title);
        if (hit) return hit;
      }
    } else if (block.t === 'h' && block.n >= 2) {
      const hit = trimSentence(inlineWords(block.s), title);
      if (hit) return hit;
    }
  }
  return '';
}

/** Extract a first short sentence from a Markdown or plain-text note still. */
export function extractSentenceFromNote(note: string, markdown: boolean, title: string): string {
  if (!note.trim()) return '';
  if (markdown) {
    return firstMarkdownCandidate(parse(note), title);
  }
  const paragraphs = note.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  for (const para of paragraphs) {
    const lines = para
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (!lines.length) continue;
    // Skip a bare first line if it repeats the title.
    if (normCompare(lines[0]!) === normCompare(title)) lines.shift();
    if (!lines.length) continue;
    const hit = trimSentence(lines.join(' '), title);
    if (hit) return hit;
  }
  return '';
}

function elementTextWithoutSkipped(el: Element): string {
  let out = '';
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) {
      out += child.textContent ?? '';
    } else if (child.nodeType === 1) {
      const childEl = child as Element;
      const tag = childEl.localName?.toLowerCase() ?? childEl.tagName?.toLowerCase() ?? '';
      if (
        ['style', 'script', 'noscript', 'template', 'nav', 'svg', 'button', 'input', 'select', 'textarea', 'kbd', 'pre', 'table'].includes(tag) ||
        childEl.getAttribute('aria-hidden') === 'true' ||
        childEl.hasAttribute('hidden')
      ) {
        continue;
      }
      out += ' ' + elementTextWithoutSkipped(childEl);
    }
  }
  return out;
}

function isInsideSkipped(el: Element): boolean {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const tag = cur.localName?.toLowerCase() ?? cur.tagName?.toLowerCase() ?? '';
    if (['style', 'script', 'noscript', 'template', 'nav', 'pre', 'code', 'table', 'button', 'input', 'select', 'textarea', 'kbd'].includes(tag)) {
      return true;
    }
    if (cur.getAttribute('aria-hidden') === 'true' || cur.hasAttribute('hidden')) return true;
  }
  return false;
}

/** Extract a first short sentence from an already-parsed HTML still document. */
export function extractSentenceFromDocument(doc: Document, title: string): string {
  const root = doc.body ?? doc.documentElement;
  if (!root) return '';

  // Code/diff/SQL/schema stills rendered by forms/code carry no prose unless they include an explicit summary (e.g. OpenAPI).
  const codeRoot = root.querySelector('.forms-code, .forms-code-doc');
  if (codeRoot) {
    const summaryNodes = Array.from(codeRoot.querySelectorAll('.forms-code-summary, .forms-code-desc, p:not(.forms-code-issue)'));
    for (const node of summaryNodes) {
      if (isInsideSkipped(node)) continue;
      const hit = trimSentence(elementTextWithoutSkipped(node), title);
      if (hit) return hit;
    }
    return '';
  }

  // Pass 1: explicit prose elements in document order (p, figcaption, blockquote, dd, li).
  const prose = Array.from(root.querySelectorAll('p, figcaption, blockquote, dd, .proposal, .lead, .subtitle, .desc, .summary, li'));
  for (const el of prose) {
    if (isInsideSkipped(el)) continue;
    if (el.closest('svg')) continue;
    const hit = trimSentence(elementTextWithoutSkipped(el), title);
    if (hit) return hit;
  }

  // Pass 2: direct text-bearing block elements (excluding headings, nav, tables, code, svg) for HTML UI mockups
  // that write a sentence directly in a <div> or <section>.
  const blocks = Array.from(root.querySelectorAll('div, section, article, main'));
  for (const el of blocks) {
    if (isInsideSkipped(el) || el.closest('svg')) continue;
    const hasDirectText = Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0);
    if (!hasDirectText) continue;
    // Collect direct text + inline phrasing children (ignoring nested block/heading/button children).
    let text = '';
    for (const child of Array.from(el.childNodes)) {
      if (child.nodeType === 3) text += child.textContent ?? '';
      else if (child.nodeType === 1) {
        const tag = ((child as Element).localName ?? (child as Element).tagName ?? '').toLowerCase();
        if (['span', 'em', 'i', 'b', 'strong', 'a', 'small', 'mark'].includes(tag)) {
          const piece = collapseSpaces(child.textContent ?? '');
          // Skip a leading bold heading inside an empty-state box if it doesn't end a sentence and is short.
          if (['strong', 'b'].includes(tag) && !text.trim() && !/[.!?]$/.test(piece) && piece.split(/\s+/).length <= 4) {
            continue;
          }
          text += ' ' + piece;
        }
      }
    }
    const hit = trimSentence(text, title);
    if (hit && hit.split(/\s+/).length >= 3) return hit;
  }

  // Pass 3: SVG accessible <desc> or sentence-like <text> (outside sketches and Mermaid/DOT/entity diagrams).
  const svgs = Array.from(root.querySelectorAll('svg'));
  for (const svg of svgs) {
    const cls = svg.getAttribute('class') ?? '';
    if (/\b(?:align52-sketch|ft-vector|forms-code-entities)\b/.test(cls)) continue;
    const desc = svg.querySelector('desc');
    if (desc) {
      const hit = trimSentence(desc.textContent ?? '', title);
      if (hit) return hit;
    }
    for (const node of Array.from(svg.querySelectorAll('text'))) {
      const raw = collapseSpaces(node.textContent ?? '');
      // Require at least 3 alphabetic words (or ending in sentence punctuation with >= 2 words) so node labels/metrics stay empty.
      const words = raw.match(/[\p{L}]{2,}/gu) ?? [];
      if (words.length < 3 && !(words.length >= 2 && /[.!?]$/.test(raw))) continue;
      const hit = trimSentence(raw, title);
      if (hit) return hit;
    }
  }

  return '';
}

export type StillTileContent = { note: string; markdown: boolean } | { markup: string };

/** Extract a short first sentence from a BoardStills TileContent entry. */
export function extractSentence(
  content: StillTileContent,
  title: string,
  parseDoc?: (html: string) => Document,
): string {
  if ('note' in content) {
    return extractSentenceFromNote(content.note, content.markdown, title);
  }
  if (!content.markup?.trim()) return '';
  const doc = parseDoc
    ? parseDoc(content.markup)
    : typeof DOMParser !== 'undefined'
      ? new DOMParser().parseFromString(content.markup, 'text/html')
      : null;
  if (!doc) return '';
  return extractSentenceFromDocument(doc, title);
}

// Keep selector constant exported for diagnostics/tests if needed.
export { SKIP_CONTAINERS };
