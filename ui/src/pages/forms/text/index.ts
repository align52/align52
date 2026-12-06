import { isVegaLite, renderVegaLite } from './chart.ts';
import { isDot, renderDot } from './dot.ts';
import { LATEX_EXTENSIONS, LATEX_SIGNS, renderLatexDetailed } from './latex.ts';
import { MARKDOWN_EXTENSIONS, MARKDOWN_SIGNS, renderMarkdownDetailed } from './markdown.ts';
import { isMermaid, renderMermaid } from './mermaid.ts';
import { decodeUtf8 } from './slug.ts';
import {
  CSV_EXTENSIONS, looksLikeDelimitedTable, looksLikeJsonRecordArray,
  renderCsvTableDetailed, renderJsonTableDetailed,
} from './table.ts';
import type { Form, FormOutput, PageInput } from './types.ts';

export type { PageInput, Piece, Renderer, Still } from './types.ts';

const suffixes = (names: readonly string[]) => names.map((name) => '.' + name);
const bare = (file: string) => /(?:^\.?[^.]+$|\.txt$)/i.test(file.split(/[\\/]/).at(-1) ?? file);
const json = (file: string) => bare(file) || /\.json$/i.test(file);

function byBytes(render: (bytes: Uint8Array, file: string) => Promise<FormOutput>) {
  return async ({ bytes, file }: PageInput) => {
    const result = await render(bytes, file);
    return { ...result, pieces: result.pieces.map((name) => ({ name, selector: name })) };
  };
}

export const forms = {
  mermaid: { render: renderMermaid, extensions: ['.mmd', '.mermaid'], content: (text, file) =>
    bare(file) && isMermaid(text) },
  dot: { render: renderDot, extensions: ['.dot', '.gv'], content: (text, file) =>
    bare(file) && isDot(text) },
  'vega-lite': { render: renderVegaLite, extensions: ['.vl.json', '.vega-lite.json', '.vl', '.vega-lite'], content: (text, file) =>
    json(file) && isVegaLite(text) },
  'json-table': { render: byBytes(renderJsonTableDetailed), extensions: ['.table.json'], content: (text, file) =>
    json(file) && looksLikeJsonRecordArray(text) },
  latex: { render: byBytes(renderLatexDetailed), extensions: suffixes(LATEX_EXTENSIONS), content: (text, file) =>
    bare(file) && LATEX_SIGNS.some(({ test }) => test(text)) },
  markdown: { render: byBytes(renderMarkdownDetailed), extensions: suffixes(MARKDOWN_EXTENSIONS), content: (text, file) =>
    bare(file) && MARKDOWN_SIGNS.some(({ test }) => test(text)) },
  csv: { render: ({ bytes, file }) => renderCsvTableDetailed(bytes, file).then(({ markup, error }) => ({ markup, pieces: [], error })), extensions: suffixes(CSV_EXTENSIONS), content: (text, file) =>
    bare(file) && looksLikeDelimitedTable(text) },
} satisfies Record<string, Form>;

export type FormName = keyof typeof forms;
const registry = Object.entries(forms) as [FormName, Form][];

export function detectForm(input: PageInput): FormName | undefined {
  const file = input.file.toLowerCase();
  const specific = registry.find(([, form]) => form.extensions.some((ext) => file.endsWith(ext)));
  if (specific) return specific[0];
  const text = decodeUtf8(input.bytes);
  return registry.find(([, form]) => form.content(text, file))?.[0];
}
