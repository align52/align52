export interface PageInput {
  file: string;
  bytes: Uint8Array;
  selector?: string;
  firstLine?: number;
}

export interface Piece {
  /** Portable address segment. */
  name: string;
  /** Stable source identity, even when the service has to rename the address. */
  selector: string;
}

export interface Still {
  markup: string;
  pieces: Piece[];
}

export type Renderer = (input: PageInput) => Still;

const decoder = new TextDecoder();
export const source = (input: PageInput) => decoder.decode(input.bytes);
export const escape = (text: string) => text.replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function row(label: string, value = '', mark = '') {
  return `<li class="kit-row"><div><span class="kit-row-mark">${escape(mark)}</span><span class="kit-row-label" title="${escape(label)}">${escape(label)}</span>${value ? `<span class="kit-row-value" title="${escape(value)}">${escape(value)}</span>` : ''}</div></li>`;
}

export const rows = (items: string, label: string) =>
  items ? `<ul class="kit-rows" aria-label="${escape(label)}">${items}</ul>` : '';

export const heading = (label: string, value = '') =>
  `<h3 class="forms-code-heading" title="${escape(label)}">${escape(label)}${value ? ` <small>${escape(value)}</small>` : ''}</h3>`;

export const words = (value: string) => value ? `<p>${escape(value)}</p>` : '';
export const group = (title: string, body: string, note = '') =>
  `<section class="forms-code-group">${heading(title, note)}${body}</section>`;

export const fold = (label: string, contents: string) =>
  `<details class="forms-code-fold"><summary title="${escape(label)}">${escape(label)}</summary>${contents}</details>`;

export function still(input: PageInput, body: string, issue?: string, pieces: Piece[] = []): Still {
  const failure = issue
    ? `<p class="forms-code-issue">${escape(input.file)} — ${escape(issue.split(/\r?\n/)[0]!)}</p><pre><code>${escape(source(input))}</code></pre>`
    : '';
  return { markup: `<article class="forms-code">${body ? heading(input.file) : ''}${body}${failure}</article>`, pieces };
}

export function stopped(text: string, offset: number, reason: string) {
  const lines = text.slice(0, Math.max(0, offset)).split(/\r\n?|\n/);
  return `Parsing stopped at line ${lines.length}, column ${lines.at(-1)!.length + 1}. ${reason}`;
}

export function slug(value: string) {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') || 'element';
}

export function namePieces<T>(items: readonly T[], nameOf: (item: T) => string, selectorOf: (item: T) => string) {
  const used = new Set<string>();
  return items.map((item) => {
    const base = slug(nameOf(item));
    let name = base;
    for (let suffix = 2; used.has(name); suffix++) name = `${base}-${suffix}`;
    used.add(name);
    return { item, piece: { name, selector: selectorOf(item) } };
  });
}
