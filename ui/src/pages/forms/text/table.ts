// Table renderers for CSV/TSV (via papaparse) and JSON arrays of record objects.
// - Flat rows between Align52 hairlines, sticky header row, zero zebra striping.
// - Numeric columns right-aligned with tabular monospace figures.
// - Wide tables scroll horizontally inside their own bounded box.

import Papa from 'papaparse';
import { renderFormEmpty, renderFormError } from './sanitize.ts';
import { decodeUtf8, escapeHtml } from './slug.ts';
import { wrapPage } from './tokens.ts';
import type { FormOutput } from './types.ts';

export const CSV_EXTENSIONS = ['csv', 'tsv'] as const;


const TABLE_CSS = [
  '.ft-table-page{display:grid;gap:var(--sp3);align-content:start}',
  '.ft-table-box{min-width:0;max-width:100%;overflow-x:auto;border-top:var(--hairline) solid var(--line);border-bottom:var(--hairline) solid var(--line);scrollbar-width:thin;scrollbar-color:var(--line2) transparent}',
  '.ft-data-table{width:100%;min-width:max-content;border-collapse:collapse;font:var(--f-text);color:var(--fg)}',
  '.ft-data-table th{position:sticky;top:0;background:var(--bg);padding:var(--sp2) var(--sp3);border-bottom:var(--hairline) solid var(--line2);font:var(--f-section);color:var(--fg2);text-align:left;white-space:nowrap;vertical-align:bottom}',
  '.ft-data-table td{padding:var(--sp2) var(--sp3);border-top:var(--hairline) solid var(--line);vertical-align:top;max-width:38ch;overflow-wrap:anywhere}',
  '.ft-data-table tbody tr:first-child td{border-top:0}',
  '.ft-data-table th.ft-num,.ft-data-table td.ft-num{text-align:right;font:var(--f-num);font-variant-numeric:tabular-nums;white-space:nowrap;max-width:none}',
  '.ft-data-table th.ft-num{font:var(--f-section)}',
  '.ft-data-table td.ft-bool{font:var(--f-num);color:var(--fg2);white-space:nowrap}',
  '.ft-data-table td.ft-null{color:var(--fg3);white-space:nowrap}',
  '.ft-data-table td.ft-json{font:var(--f-code);color:var(--fg2);max-width:44ch}',
  '.ft-data-table td.ft-short{white-space:nowrap}',
].join('\n');

/**
 * Matches plain decimal/integer numbers, comma-grouped numbers, scientific notation,
 * percentages, and simple currency figures. Rejects leading-zero identifiers (e.g. `00412`),
 * ISO dates (`2026-12-05`), and semver strings (`3.0.1`).
 */
const NUMERIC_RE =
  /^[-+−]?(?:[$€£¥]\s*)?(?:(?:0|[1-9]\d*|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?%?$/i;

export function isNumericString(raw: string): boolean {
  return NUMERIC_RE.test(raw.trim());
}

type CellKind = 'text' | 'num' | 'bool' | 'null' | 'json';

interface Cell {
  text: string;
  kind: CellKind;
}

function renderCellGrid(headers: string[], rows: Cell[][]): string {
  const colCount = rows.reduce((width, row) => Math.max(width, row.length), headers.length);
  const fullHeaders = Array.from({ length: colCount }, (_, i) => {
    const h = headers[i];
    return h && h.trim() ? h.trim() : `Column ${i + 1}`;
  });

  // A column is numeric when it has at least one non-empty value and every non-empty value is numeric.
  const colNumeric = fullHeaders.map((_, c) => {
    let seen = false;
    for (const row of rows) {
      const cell = row[c];
      if (!cell || cell.kind === 'null' || cell.text === '') continue;
      if (cell.kind !== 'num') return false;
      seen = true;
    }
    return seen;
  });

  const thead = fullHeaders
    .map((h, c) => `<th${colNumeric[c] ? ' class="ft-num"' : ''}>${escapeHtml(h)}</th>`)
    .join('');

  const tbody = rows
    .map((row) => {
      const cells = fullHeaders
        .map((_, c) => {
          const cell = row[c] ?? { text: '', kind: 'null' as const };
          if (cell.kind === 'null') {
            return `<td class="${colNumeric[c] ? 'ft-num ' : ''}ft-null">—</td>`;
          }
          if (cell.kind === 'num') {
            return `<td class="ft-num">${escapeHtml(cell.text)}</td>`;
          }
          if (cell.kind === 'bool') {
            return `<td class="ft-bool">${escapeHtml(cell.text)}</td>`;
          }
          if (cell.kind === 'json') {
            return `<td class="ft-json">${escapeHtml(cell.text)}</td>`;
          }
          const shortCls = cell.text.length <= 28 && !cell.text.includes('\n') ? ' class="ft-short"' : '';
          return `<td${shortCls}>${escapeHtml(cell.text)}</td>`;
        })
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');

  return (
    `<div class="ft-table-box">` +
    `<table class="ft-data-table">` +
    `<thead><tr>${thead}</tr></thead>` +
    (tbody ? `<tbody>${tbody}</tbody>` : '') +
    `</table></div>`
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Fast content sign for JSON record arrays (excludes OpenAPI / plain objects / primitive arrays). */
export function looksLikeJsonRecordArray(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return false;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return Array.isArray(parsed) && parsed.length > 0 && parsed.every(isPlainRecord);
  } catch {
    return false;
  }
}

/** Heuristic content sign for CSV/TSV when no extension is present. */
export function looksLikeDelimitedTable(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (/^[{[<#\\]/.test(trimmed)) return false;
  const sampleLines = trimmed.split(/\r?\n/).filter((l) => l.trim()).slice(0, 6);
  if (sampleLines.length < 2) return false;
  for (const delimiter of ['\t', ','] as const) {
    const parsed = Papa.parse<string[]>(sampleLines.join('\n'), {
      delimiter,
      header: false,
      skipEmptyLines: 'greedy',
    });
    if (parsed.errors.some((e) => e.type === 'Quotes')) continue;
    const widths = parsed.data.map((r) => r.length);
    const first = widths[0] ?? 0;
    if (first >= 2 && widths.every((w) => w === first)) return true;
  }
  return false;
}

function toJsonCell(value: unknown): Cell {
  if (value === null || value === undefined) return { text: '', kind: 'null' };
  if (typeof value === 'number') return { text: String(value), kind: 'num' };
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false', kind: 'bool' };
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return { text: '', kind: 'null' };
    return isNumericString(trimmed)
      ? { text: trimmed, kind: 'num' }
      : { text: value, kind: 'text' };
  }
  return { text: JSON.stringify(value), kind: 'json' };
}

function toCsvCell(raw: string | undefined): Cell {
  if (raw === undefined) return { text: '', kind: 'null' };
  const trimmed = raw.trim();
  if (!trimmed) return { text: '', kind: 'null' };
  if (isNumericString(trimmed)) return { text: trimmed, kind: 'num' };
  if (trimmed === 'true' || trimmed === 'false') return { text: trimmed, kind: 'bool' };
  return { text: trimmed, kind: 'text' };
}

/** Render CSV or TSV bytes into a scrollable still table with right-aligned numbers. */
export async function renderCsvTableDetailed(bytes: Uint8Array, file = ''): Promise<FormOutput> {
  const source = decodeUtf8(bytes);
  if (!source.trim()) {
    return { markup: await renderFormEmpty('CSV table'), pieces: [] };
  }

  const delimiter = /\.tsv$/i.test(file) ? '\t' : /\.csv$/i.test(file) ? ',' : undefined;
  const parsed = Papa.parse<string[]>(source, {
    delimiter,
    header: false,
    skipEmptyLines: 'greedy',
    delimitersToGuess: [',', '\t', ';', '|'],
  });

  const quoteError = parsed.errors.find((e) => e.type === 'Quotes');
  if (quoteError) {
    const lineNote = quoteError.row !== undefined ? ` (row ${quoteError.row + 1})` : '';
    const reason = `${quoteError.message}${lineNote}.`;
    return {
      markup: await renderFormError(
        file,
        reason,
        source,
      ),
      pieces: [],
      error: reason,
    };
  }

  const [headerRow, ...dataRows] = parsed.data;
  if (!headerRow || headerRow.length === 0) {
    return { markup: await renderFormEmpty('CSV table'), pieces: [] };
  }

  const cells = dataRows.map((row) => row.map(toCsvCell));
  const markup = await wrapPage('ft-table-page', TABLE_CSS, renderCellGrid(headerRow, cells));
  return { markup, pieces: [] };
}

/** Render a JSON array of records into a scrollable still table with right-aligned numbers. */
export async function renderJsonTableDetailed(bytes: Uint8Array, file = 'JSON table'): Promise<FormOutput> {
  const source = decodeUtf8(bytes);
  if (!source.trim()) {
    return { markup: await renderFormEmpty('JSON table'), pieces: [] };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Invalid JSON.';
    return {
      markup: await renderFormError(
        file,
        reason,
        source,
      ),
      pieces: [],
      error: reason,
    };
  }

  if (!Array.isArray(parsed)) {
    const reason = 'Expected a JSON array of record objects.';
    return {
      markup: await renderFormError(
        file,
        reason,
        source,
      ),
      pieces: [],
      error: reason,
    };
  }

  if (parsed.length === 0) {
    return { markup: await renderFormEmpty('JSON table'), pieces: [] };
  }

  if (!parsed.every(isPlainRecord)) {
    const reason = 'Every element in the JSON array must be a plain object.';
    return {
      markup: await renderFormError(
        file,
        reason,
        source,
      ),
      pieces: [],
      error: reason,
    };
  }

  const headers: string[] = [];
  const seen = new Set<string>();
  for (const record of parsed) {
    for (const key of Object.keys(record)) {
      if (!seen.has(key)) {
        seen.add(key);
        headers.push(key);
      }
    }
  }

  if (headers.length === 0) {
    return { markup: await renderFormEmpty('JSON table'), pieces: [] };
  }

  const cells = parsed.map((record) => headers.map((key) => toJsonCell(Object.hasOwn(record, key) ? record[key] : undefined)));
  const markup = await wrapPage('ft-table-page', TABLE_CSS, renderCellGrid(headers, cells));
  return { markup, pieces: [] };
}
