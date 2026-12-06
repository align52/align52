import { renderCodeOutput } from '../../../kit/code-output.ts';
import type { CellOutput } from '../../../../../core/proto/protocol.ts';
import { escapeText, basicMarkup } from '../../markup.ts';

const languages: Record<string, string> = {
  py: 'Python', js: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  ts: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', sh: 'Shell', bash: 'Bash', sql: 'SQLite',
};
const extension = (file: string) => file.split('.').pop()?.toLowerCase() || '';
export const language = (file: string) => Object.hasOwn(languages, extension(file)) ? languages[extension(file)] : undefined;
export const isRunForm = (form: string, file: string) =>
  form === 'jsx' || form === 'notebook' || ((form === 'file' || form === 'cell') && !!language(file));

export interface RunFile { name: string; bytes: Uint8Array }
export interface RunPageData {
  form: string;
  file: string;
  bytes: Uint8Array;
  picture?: RunFile;
}
export interface Cell {
  kind: string;
  source: string;
  outputs: unknown[];
}
const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
const lines = (v: unknown): string => typeof v === 'string' ? v : Array.isArray(v) ? v.filter(x => typeof x === 'string').join('') : '';
const pre = (s: string) => '<pre>' + escapeText(s) + '</pre>';
const plain = (s: string) => s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');

export function failedRunStill(page: RunPageData, message: string): string {
  const reason = message.trim().split(/\r?\n/)[0] || 'Unable to draw this page.';
  return `<p role="alert">${escapeText(page.file)} — ${escapeText(reason)}</p>${pre(new TextDecoder().decode(page.bytes))}`;
}

export function notebook(bytes: Uint8Array): Cell[] {
  const book = record(JSON.parse(new TextDecoder().decode(bytes)));
  if (!Array.isArray(book.cells)) throw Error('Cannot read the cells in this notebook.');
  return book.cells.map(value => {
    const cell = record(value);
    return { kind: String(cell.cell_type ?? 'raw'), source: lines(cell.source), outputs: Array.isArray(cell.outputs) ? cell.outputs : [] };
  });
}

// Read table structure in a detached template. Only the cell text enters our
// markup. Stored HTML (including a notebook's CSS) never enters the window.
function tables(html: string): string {
  const t = document.createElement('template');
  t.innerHTML = html;
  return Array.from(t.content.querySelectorAll('table')).map(table =>
    '<table>' + Array.from(table.rows).map(row => '<tr>' + Array.from(row.cells).map(cell => {
      const tag = cell.localName === 'th' ? 'th' : 'td';
      return '<' + tag + '>' + escapeText(cell.textContent || '') + '</' + tag + '>';
    }).join('') + '</tr>').join('') + '</table>').join('');
}

function mime(data: Record<string, unknown>) {
  for (const kind of ['image/png', 'image/jpeg', 'image/webp', 'image/gif']) {
    const bytes = lines(data[kind]).replace(/\s/g, '');
    if (bytes && /^[A-Za-z0-9+/]+=*$/.test(bytes))
      return '<img alt="Cell output" src="data:' + kind + ';base64,' + bytes + '">';
  }
  const html = lines(data['text/html']);
  if (html) {
    const rendered = tables(html);
    if (rendered) return rendered;
  }
  const svg = lines(data['image/svg+xml']);
  if (svg) {
    const t = document.createElement('template');
    t.innerHTML = svg;
    const figure = t.content.querySelector('svg');
    if (figure) return figure.outerHTML; // the closed still frame paints its SVG allowlist
  }
  if (data['text/plain'] != null) return pre(lines(data['text/plain']));
  if (data['application/json'] != null) return pre(JSON.stringify(data['application/json'], null, 2));
  if (html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    t.content.querySelectorAll('script,style').forEach(node => node.remove());
    return pre(t.content.textContent?.trim() || '');
  }
  return '<p>No still representation.</p>';
}

export function outputsMarkup(outputs: unknown[]) {
  const rendered: { id: unknown; html: string }[] = [];
  let clear = false;
  for (const value of outputs) {
    const out = record(value);
    if (out.output_type === 'clear_output') {
      clear = out.wait === true;
      if (!clear) rendered.length = 0;
      continue;
    }
    if (clear) { rendered.length = 0; clear = false; }
    const id = record(out.transient).display_id;
    if (out.output_type === 'update_display_data') {
      const html = mime(record(out.data));
      for (const entry of rendered) if (id && entry.id === id) entry.html = html;
      continue;
    }
    let html = '';
    if (out.output_type === 'stream') html = pre(plain(lines(out.text)));
    else if (out.output_type === 'error') {
      const traceback = Array.isArray(out.traceback) ? out.traceback.join('\n') : '';
      html = pre(plain(traceback || [out.ename, out.evalue].filter(Boolean).join(': ')));
    } else if (out.output_type === 'display_data' || out.output_type === 'execute_result') html = mime(record(out.data));
    if (html) rendered.push({ id, html });
  }
  return rendered.map(o => o.html).join('');
}

function kernelOutput(output: CellOutput) {
  const entries = output.text.split('\n').flatMap((line, i, all) => {
    if (!line) return [];
    try { return [JSON.parse(line)]; } catch {
      // A pipe chunk can end in the middle of a MIME bundle.
      if (i === all.length - 1 && (output.state === 'running' || output.state === 'output_limit') && line.startsWith('{')) return [];
      return [{ output_type: 'stream', text: line + '\n' }];
    }
  });
  return outputsMarkup(entries);
}

export function outputStatus(out?: CellOutput | null): string {
  if (!out) return '';
  if (out.state === 'failed' && /^Jupyter [^\n]+ is missing[^\n]*\.\s*$/.test(out.text)) return '';
  if (out.state === 'finished' && !out.text) return 'Finished with no output.';
  return out.message ?? ({
    running: '', finished: '', failed: 'Cell failed.', stopped: 'Cell stopped.',
    timed_out: 'Cell stopped after 30 seconds.', output_limit: 'Cell stopped at 64 KiB of output.',
  })[out.state];
}

export function cellResult(cell: Cell, out?: CellOutput | null, kernel = false) {
  const result = out ? (kernel ? kernelOutput(out) : out.text ? pre(plain(out.text)) : '') : outputsMarkup(cell.outputs);
  const state = outputStatus(out);
  return {source:cell.source,outputMarkup:result,status:state,failed:out?.state==='failed'};
}

export function cellMarkup(cell:Cell,out?:CellOutput|null,kernel=false) {
  const {source,outputMarkup,status,failed}=cellResult(cell,out,kernel);
  return renderCodeOutput(source,outputMarkup,status,failed);
}

export function isPicture(name: string) { return /\.(png|jpe?g|gif|webp|avif|bmp)$/i.test(name); }

/** output[0] is the page result for a single-file form. In a notebook each
 * slot corresponds to the same ordinal in the displayed (possibly projected) file. */
export function renderRunStill(page: RunPageData, output: (CellOutput | null)[] = []): string {
  if (page.form === 'jsx') {
    if (page.picture && isPicture(page.picture.name)) return basicMarkup('picture', page.picture.name, page.picture.bytes);
    return output[0]?.text || '<p>No preview yet.</p>';
  }
  if (page.form === 'notebook') {
    try {
      return notebook(page.bytes).map((cell, i) => '<article><h2>Cell ' + (i + 1) + '</h2>' +
        cellMarkup(cell, output[i], true) + '</article>').join('') || '<p>This notebook has no cells.</p>';
    } catch (error) {
      const reason = error instanceof Error ? error.message.split('\n')[0]! : 'Invalid notebook';
      return failedRunStill(page, reason);
    }
  }
  return cellMarkup({ kind: 'code', source: new TextDecoder().decode(page.bytes), outputs: [] }, output[0]);
}
