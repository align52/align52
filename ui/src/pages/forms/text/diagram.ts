import { renderFormEmpty, renderFormError } from './sanitize.ts';
import { decodeUtf8, slug } from './slug.ts';
import { normalizeSvg, parseSvgRoot } from './svg-normalize.ts';
import { wrapPage } from './tokens.ts';
import type { PageInput, Piece, Still } from './types.ts';

const DIAGRAM_CSS = `
.ft-vector-box { min-width: 0; overflow-x: auto; scrollbar-color: var(--line2) transparent; }
.ft-vector { display: block; margin-inline: auto; max-width: 100%; height: auto; }
.ft-mermaid .ft-vector, .ft-dot .ft-vector { min-width: var(--ft-vector-min); }
.ft-mermaid-er .ft-vector { min-width: min(var(--ft-vector-min), calc(var(--sp7) * 7)); }
.ft-vector text { font-family: var(--ui); }
.ft-vector text.mono { font-family: var(--mono); }
.ft-node-selected > :is(rect, ellipse, circle, path, polygon, line) { stroke: var(--lit-ice); filter: drop-shadow(0 0 var(--sp1) var(--lit-ice)); }
.ft-mermaid .ft-vector {
  --_text: var(--fg);
  --_text-sec: var(--fg2);
  --_text-muted: var(--fg2);
  --_text-faint: var(--fg3);
  --_line: var(--draw-tie);
  --_arrow: var(--fg2);
  --_node-fill: var(--draw-node);
  --_node-stroke: var(--draw-line);
  --_group-fill: var(--bg);
  --_group-hdr: var(--draw-node);
  --_inner-stroke: var(--line2);
  --_key-badge: var(--sel);
}
`;

/** Node ids are the source selectors. Reserve every natural slug before assigning alternate ids. */
export function diagramPieces(ids: Iterable<string>): Piece[] {
  const unique = [...new Set(ids)];
  const reserved = new Set(unique.map(slug));
  const used = new Set<string>();
  return unique.map((selector) => {
    const base = slug(selector);
    let name = base;
    while (used.has(name)) {
      let alias = name + '-option';
      while (reserved.has(alias)) alias += '-option';
      name = alias;
    }
    used.add(name);
    return { name, selector };
  });
}

export function markDiagramNode(element: Element, piece: Piece, selected: string | undefined) {
  element.setAttribute('data-piece', piece.selector);
  if (piece.selector === selected) {
    element.setAttribute('class', [element.getAttribute('class'), 'ft-node-selected'].filter(Boolean).join(' '));
  }
}

interface VectorOptions {
  form: string;
  label: string;
  read?: (root: Element) => Piece[];
}

export async function vectorStill(raw: string, { form, label, read }: VectorOptions): Promise<Still> {
  const root = await parseSvgRoot(raw);
  if (!root) throw new Error('The renderer did not produce an SVG diagram.');
  for (const node of [root, ...root.querySelectorAll('[class], [data-piece]')]) {
    const classes = node.getAttribute('class')?.split(/\s+/).filter((name) => name && !name.startsWith('ft-'));
    if (classes?.length) node.setAttribute('class', classes.join(' '));
    else node.removeAttribute('class');
    node.removeAttribute('data-piece');
  }
  const pieces = read?.(root) ?? [];
  for (const title of root.querySelectorAll('title')) title.remove();
  const svg = normalizeSvg(root, { idPrefix: form.split(' ')[0], svgClass: 'ft-vector', ariaLabel: label });
  const viewWidth = Number(root.getAttribute('viewBox')?.trim().split(/[ ,]+/)[2]);
  const dimensions = Number.isFinite(viewWidth) && viewWidth > 0
    ? ` style="--ft-vector-min:${Math.ceil(viewWidth * 0.8)}px"` : '';
  const markup = await wrapPage(form, DIAGRAM_CSS, `<div class="ft-vector-box"${dimensions}>${svg}</div>`);
  return { markup, pieces };
}

export async function renderVector(
  input: PageInput,
  label: string,
  draw: (source: string) => Promise<Still>,
): Promise<Still> {
  const source = decodeUtf8(input.bytes);
  if (!source.trim()) return { markup: await renderFormEmpty(label), pieces: [] };
  try {
    return await draw(source);
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'The diagram could not be parsed.';
    return { markup: await renderFormError(input.file, reason, source), pieces: [], error: reason };
  }
}
