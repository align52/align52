// GitHub-flavoured Markdown renderer producing still presentational markup in Align52's look.
// - Raw HTML is escaped as literal text (never executed or injected as markup).
// - Links are visibly styled as links but completely inert (no href attributes).
// - External images are never fetched; only self-contained base64 raster data URIs render <img>.
// - Checklists use inline SVG marks (display.ts::paint() drops <input>).
// - Strikethrough emits <s> (display.ts::paint() allows <s>, not <del>).
// - Headings (ATX and Setext outside fenced code) become the page's pieces.

import { Marked, type Token, type Tokens } from 'marked';
import {
  SAFE_RASTER_DATA_URI,
  renderFormEmpty,
} from './sanitize.ts';
import {
  cleanTitle,
  createPieceIdAllocator,
  decodeUtf8,
  escapeHtml,
  slug,
  uniquePieces,
} from './slug.ts';
import { wrapPage } from './tokens.ts';
import type { ContentSign, FormOutput } from './types.ts';

export const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkd'] as const;

export const MARKDOWN_SIGNS: readonly ContentSign[] = [
  {
    description: 'Leading ATX heading (# Title)',
    test: (text) => /^ {0,3}#{1,6}[ \t]+\S/m.test(text),
  },
  {
    description: 'Setext heading',
    test: (text) => /^ {0,3}[^\s#<>`][^\r\n]*\r?\n {0,3}(?:={2,}|-{3,})[ \t]*(?:\r?\n|$)/.test(text),
  },
  {
    description: 'GFM checklist item (- [ ] / - [x])',
    test: (text) => /^ {0,3}[-*+][ \t]+\[[ xX]\][ \t]+\S/m.test(text),
  },
  {
    description: 'GFM pipe table header and rule',
    test: (text) =>
      /^[^\n]*\|[^\n]*\r?\n[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/m.test(
        text,
      ),
  },
  {
    description: 'Fenced code block (``` or ~~~)',
    test: (text) => /^ {0,3}(`{3,}|~{3,})[^\n]*$/m.test(text),
  },
];

const MARKDOWN_CSS = [
  '.ft-md{display:grid;gap:var(--sp4);align-content:start}',
  '.ft-md > :where(p,blockquote,ul,ol,h1,h2,h3,h4,h5,h6,hr){max-width:68ch}',
  '.ft-h{margin:0;color:var(--fg);overflow-wrap:anywhere;text-wrap:pretty}',
  '.ft-h1{font:var(--f-thought);letter-spacing:var(--ls-thought);padding-bottom:var(--sp2);border-bottom:var(--hairline) solid var(--line)}',
  '.ft-h2{font:var(--f-question);letter-spacing:var(--ls-question);margin-top:var(--sp3);padding-bottom:var(--sp1);border-bottom:var(--hairline) solid var(--line)}',
  '.ft-h3{font:var(--f-title);margin-top:var(--sp2)}',
  '.ft-h4{font:var(--f-label);margin-top:var(--sp1);color:var(--fg)}',
  '.ft-h5,.ft-h6{font:var(--f-section);margin-top:var(--sp1);color:var(--fg2)}',
  '.ft-md > .ft-h:first-child{margin-top:0}',
  '.ft-p{margin:0;font:var(--f-text);color:var(--fg);line-height:1.58;overflow-wrap:anywhere;text-wrap:pretty}',
  '.ft-strong{font-weight:600;color:var(--fg)}',
  '.ft-em{font-style:italic}',
  '.ft-del{color:var(--fg3);text-decoration:line-through}',
  '.ft-inline-code{font:var(--f-code);padding:var(--hairline) var(--sp1);border-radius:var(--r1);background:var(--fill);border:var(--hairline) solid var(--line);color:var(--fg);overflow-wrap:anywhere}',
  '.ft-link{color:var(--lit-ice);border-bottom:var(--hairline) dashed color-mix(in srgb,var(--lit-ice) 55%,transparent);cursor:default;overflow-wrap:anywhere}',
  '.ft-img{display:block;max-width:100%;height:auto;border-radius:var(--r2);border:var(--hairline) solid var(--line)}',
  '.ft-img-inert{display:inline-flex;align-items:center;padding:var(--hairline) var(--sp2);border-radius:var(--r1);background:var(--fill);border:var(--hairline) solid var(--line);font:var(--f-small);color:var(--fg2)}',
  '.ft-hr{width:100%;height:0;margin:var(--sp2) 0;border:0;border-top:var(--hairline) solid var(--line)}',
  '.ft-quote{margin:0;padding:var(--sp1) 0 var(--sp1) var(--sp4);border-left:var(--hairline) solid var(--line2);color:var(--fg2);display:grid;gap:var(--sp2)}',
  '.ft-quote .ft-p{color:var(--fg2)}',
  '.ft-ul,.ft-ol{margin:0;padding-left:var(--sp5);display:grid;gap:var(--sp1);font:var(--f-text);line-height:1.55}',
  '.ft-ul{list-style:disc}',
  '.ft-ul .ft-ul{list-style:circle;margin-top:var(--sp1)}',
  '.ft-ol{list-style:none;counter-reset:ft-ol;padding-left:0}',
  '.ft-ol > li{counter-increment:ft-ol;display:grid;grid-template-columns:minmax(var(--sp5),max-content) minmax(0,1fr);column-gap:var(--sp2);align-items:baseline}',
  '.ft-ol > li::before{content:counter(ft-ol) ".";font:var(--f-num);font-variant-numeric:tabular-nums;color:var(--fg3);text-align:right}',
  '.ft-li-body{min-width:0;display:grid;gap:var(--sp1);overflow-wrap:anywhere}',
  '.ft-ul.ft-checklist{list-style:none;padding-left:0}',
  '.ft-task{display:grid;grid-template-columns:var(--craft-glyph) minmax(0,1fr);column-gap:var(--sp2);align-items:start}',
  '.ft-task-box{width:var(--craft-glyph);height:var(--craft-glyph);margin-top:var(--optical-inset);flex:none;display:block}',
  '.ft-task-done > .ft-li-body{color:var(--fg2)}',
  '.ft-code{margin:0;min-width:0;border-radius:var(--r2);border:var(--hairline) solid var(--line);background:var(--draw-board);overflow:hidden}',
  '.ft-code-lang{padding:var(--sp1) var(--sp3);border-bottom:var(--hairline) solid var(--line);font:var(--f-num);color:var(--fg3)}',
  '.ft-code pre{margin:0;padding:var(--sp3) var(--sp4);overflow-x:auto;font:var(--f-code);color:var(--fg);white-space:pre;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}',
  '.ft-md-table-box{min-width:0;max-width:100%;overflow-x:auto;border-top:var(--hairline) solid var(--line);border-bottom:var(--hairline) solid var(--line);scrollbar-width:thin;scrollbar-color:var(--line2) transparent}',
  '.ft-md-table{width:100%;border-collapse:collapse;font:var(--f-text);color:var(--fg)}',
  '.ft-md-table th{padding:var(--sp2) var(--sp3);border-bottom:var(--hairline) solid var(--line2);font:var(--f-section);color:var(--fg2);text-align:left;white-space:nowrap}',
  '.ft-md-table td{padding:var(--sp2) var(--sp3);border-top:var(--hairline) solid var(--line);vertical-align:top;overflow-wrap:anywhere}',
  '.ft-md-table tbody tr:first-child td{border-top:0}',
  '.ft-md-table .ft-align-right{text-align:right;font:var(--f-num);font-variant-numeric:tabular-nums}',
  '.ft-md-table .ft-align-center{text-align:center}',
  '.ft-raw-html{font:var(--f-code);color:var(--fg3)}',
].join('\n');

const CHECK_OPEN_SVG =
  '<svg class="ft-task-box" viewBox="0 0 14 14" role="img" aria-label="Open">' +
  '<rect x="1" y="1" width="12" height="12" rx="3" fill="none" stroke="var(--line2)" stroke-width="1.2"/>' +
  '</svg>';

const CHECK_DONE_SVG =
  '<svg class="ft-task-box" viewBox="0 0 14 14" role="img" aria-label="Done">' +
  '<rect x="1" y="1" width="12" height="12" rx="3" fill="var(--fill)" stroke="var(--patina)" stroke-width="1.2"/>' +
  '<path d="M3.8 7.2L6 9.4L10.3 4.8" fill="none" stroke="var(--patina)" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/>' +
  '</svg>';

/** Extract plain text from a marked token tree for heading slugs and titles. */
function plainTokens(tokens: readonly Token[] | undefined): string {
  if (!tokens) return '';
  let out = '';
  for (const tok of tokens) {
    if ('tokens' in tok && Array.isArray(tok.tokens) && tok.type !== 'html') {
      out += plainTokens(tok.tokens);
    } else if ('text' in tok && typeof tok.text === 'string') {
      out += tok.text;
    } else if ('raw' in tok && typeof tok.raw === 'string') {
      out += tok.raw;
    }
  }
  return out;
}

/**
 * Extract raw ATX and Setext heading texts outside fenced code blocks, mirroring
 * `core/src/plan/pages/content.rs::headings`.
 */
export function extractMarkdownHeadings(source: string): string[] {
  const result: string[] = [];
  let fence: { ch: string; n: number } | undefined;
  let previous: string | undefined;

  for (const rawLine of source.split('\n')) {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const trimmedStart = line.replace(/^ +/, '');
    const indent = line.length - trimmedStart.length;
    const mark = trimmedStart[0] ?? ' ';
    let count = 0;
    while (count < trimmedStart.length && trimmedStart[count] === mark) count++;

    if (fence) {
      if (
        indent <= 3 &&
        mark === fence.ch &&
        count >= fence.n &&
        trimmedStart.slice(count).trim() === ''
      ) {
        fence = undefined;
      }
      continue;
    }

    if (indent <= 3 && (mark === '`' || mark === '~') && count >= 3) {
      fence = { ch: mark, n: count };
      previous = undefined;
    } else if (
      indent <= 3 &&
      mark === '#' &&
      count <= 6 &&
      /^\s/.test(trimmedStart.slice(count))
    ) {
      let title = trimmedStart.slice(count).trim();
      const withoutHashes = title.replace(/#+$/, '');
      if (withoutHashes.length < title.length && /\s$/.test(withoutHashes)) {
        title = withoutHashes.trimEnd();
      }
      if (title) result.push(title);
      previous = undefined;
    } else if (
      indent <= 3 &&
      (mark === '=' || mark === '-') &&
      count >= 1 &&
      trimmedStart.trimEnd().length === count &&
      previous !== undefined
    ) {
      result.push(previous);
      previous = undefined;
    } else {
      const candidate = trimmedStart.trim();
      previous = candidate && indent <= 3 ? candidate : undefined;
    }
  }
  return result;
}

/** Synchronously extract unique normalized Markdown heading piece names from raw page bytes. */
export function extractMarkdownPieces(bytes: Uint8Array): string[] {
  const source = decodeUtf8(bytes);
  return uniquePieces(extractMarkdownHeadings(source));
}

/** Render GitHub-flavoured Markdown bytes into presentational markup, piece list, and title. */
export async function renderMarkdownDetailed(bytes: Uint8Array): Promise<FormOutput> {
  const source = decodeUtf8(bytes);
  if (!source.trim()) {
    return { markup: await renderFormEmpty('Markdown'), pieces: [] };
  }

  const nextId = createPieceIdAllocator();
  const addresses = new Set(extractMarkdownPieces(bytes));
  const shown = new Set<string>();
  let firstTitle: string | undefined;

  const instance = new Marked({ gfm: true, breaks: false, pedantic: false });
  instance.use({
    renderer: {
      heading({ tokens, depth, text, raw }: Tokens.Heading): string {
        const plain = cleanTitle(plainTokens(tokens) || text);
        const isSetext = /\r?\n[ \t]*(?:-+|=+)[ \t]*(?:\r?\n|$)/.test(raw);
        const piece = slug(isSetext ? text.split(/\r?\n/).at(-1) ?? text : text);
        const id = nextId(piece);
        const declared = addresses.has(piece);
        if (declared) shown.add(piece);
        if (firstTitle === undefined && plain) firstTitle = plain;
        const inner = this.parser.parseInline(tokens);
        return `<h${depth} id="${escapeHtml(id)}"${declared ? ` data-piece="${escapeHtml(piece)}"` : ''} class="ft-h ft-h${depth}">${inner}</h${depth}>`;
      },

      paragraph({ tokens }: Tokens.Paragraph): string {
        return `<p class="ft-p">${this.parser.parseInline(tokens)}</p>`;
      },

      strong({ tokens }: Tokens.Strong): string {
        return `<strong class="ft-strong">${this.parser.parseInline(tokens)}</strong>`;
      },

      em({ tokens }: Tokens.Em): string {
        return `<em class="ft-em">${this.parser.parseInline(tokens)}</em>`;
      },

      del({ tokens }: Tokens.Del): string {
        return `<s class="ft-del">${this.parser.parseInline(tokens)}</s>`;
      },

      codespan({ text }: Tokens.Codespan): string {
        return `<code class="ft-inline-code">${escapeHtml(text)}</code>`;
      },

      br(): string {
        return '<br>';
      },

      hr(): string {
        return '<hr class="ft-hr">';
      },

      blockquote({ tokens }: Tokens.Blockquote): string {
        return `<blockquote class="ft-quote">${this.parser.parse(tokens)}</blockquote>`;
      },

      code({ text, lang }: Tokens.Code): string {
        const info = (lang ?? '').trim().split(/\s+/)[0] ?? '';
        const cap = info ? `<figcaption class="ft-code-lang">${escapeHtml(info)}</figcaption>` : '';
        return `<figure class="ft-code">${cap}<pre><code>${escapeHtml(text)}</code></pre></figure>`;
      },

      html({ text, block }: Tokens.HTML | Tokens.Tag): string {
        const escaped = escapeHtml(text);
        if (!escaped.trim()) return '';
        return block
          ? `<pre class="ft-source"><code>${escaped}</code></pre>`
          : `<span class="ft-raw-html">${escaped}</span>`;
      },

      link({ tokens, text }: Tokens.Link): string {
        const inner = this.parser.parseInline(tokens) || escapeHtml(text);
        return `<span class="ft-link">${inner}</span>`;
      },

      image({ href, text }: Tokens.Image): string {
        const cleanHref = href.trim();
        if (SAFE_RASTER_DATA_URI.test(cleanHref)) {
          return `<img class="ft-img" src="${escapeHtml(cleanHref)}" alt="${escapeHtml(text)}">`;
        }
        return `<span class="ft-img-inert">${escapeHtml(text || 'image')}</span>`;
      },

      checkbox({ checked }: Tokens.Checkbox): string {
        return checked ? CHECK_DONE_SVG : CHECK_OPEN_SVG;
      },

      list(token: Tokens.List): string {
        const itemsHtml = token.items.map((item) => this.listitem(item)).join('');
        if (token.ordered) {
          const start = typeof token.start === 'number' && Number.isFinite(token.start) ? token.start : 1;
          const styleAttr = start !== 1 ? ` style="counter-reset:ft-ol ${start - 1}"` : '';
          return `<ol class="ft-ol"${styleAttr}>${itemsHtml}</ol>`;
        }
        const isChecklist = token.items.some((item) => item.task);
        const cls = isChecklist ? 'ft-ul ft-checklist' : 'ft-ul';
        return `<ul class="${cls}">${itemsHtml}</ul>`;
      },

      listitem(item: Tokens.ListItem): string {
        const innerTokens = item.task
          ? item.tokens.filter((tok) => tok.type !== 'checkbox')
          : item.tokens;
        const body = item.loose
          ? this.parser.parse(innerTokens)
          : renderTightListTokens(innerTokens, this.parser);
        if (item.task) {
          const box = item.checked ? CHECK_DONE_SVG : CHECK_OPEN_SVG;
          const cls = item.checked ? 'ft-task ft-task-done' : 'ft-task';
          return `<li class="${cls}">${box}<div class="ft-li-body">${body}</div></li>`;
        }
        return `<li><div class="ft-li-body">${body}</div></li>`;
      },

      table(token: Tokens.Table): string {
        const alignClass = (a: 'left' | 'center' | 'right' | null | undefined) =>
          a === 'right' ? ' class="ft-align-right"' : a === 'center' ? ' class="ft-align-center"' : '';
        const headCells = token.header
          .map((cell, i) => `<th${alignClass(token.align[i])}>${this.parser.parseInline(cell.tokens)}</th>`)
          .join('');
        const bodyRows = token.rows
          .map((row) => {
            const cells = row
              .map(
                (cell, i) =>
                  `<td${alignClass(token.align[i])}>${this.parser.parseInline(cell.tokens)}</td>`,
              )
              .join('');
            return `<tr>${cells}</tr>`;
          })
          .join('');
        return (
          `<div class="ft-md-table-box"><table class="ft-md-table">` +
          `<thead><tr>${headCells}</tr></thead>` +
          (bodyRows ? `<tbody>${bodyRows}</tbody>` : '') +
          `</table></div>`
        );
      },

      text(token: Tokens.Text | Tokens.Escape): string {
        if ('tokens' in token && token.tokens) {
          return this.parser.parseInline(token.tokens);
        }
        return escapeHtml(token.text).replace(/&amp;((?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]+);)/gi, '&$1');
      },
    },
  });

  const html = instance.parse(source, { async: false });
  const pieces = [...shown];
  const markup = await wrapPage('ft-md', MARKDOWN_CSS, html);
  return {
    markup,
    pieces,
    ...(firstTitle ? { title: firstTitle } : {}),
  };
}

function renderTightListTokens(
  tokens: readonly Token[],
  parser: { parse: (t: Token[]) => string; parseInline: (t: Token[]) => string },
): string {
  const parts: string[] = [];
  for (const tok of tokens) {
    if (tok.type === 'text' && 'tokens' in tok && Array.isArray(tok.tokens)) {
      const cleaned = tok.tokens.filter((t) => t.type !== 'checkbox');
      parts.push(`<span>${parser.parseInline(cleaned)}</span>`);
    } else if (tok.type === 'checkbox') {
      continue;
    } else {
      parts.push(parser.parse([tok]));
    }
  }
  return parts.join('');
}
