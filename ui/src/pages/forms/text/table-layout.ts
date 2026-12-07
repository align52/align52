// Pure layout calculations for responsive text-form tables (Markdown, CSV, JSON).
// Measures column demand from intrinsic word and line widths, keeps row labels legible
// without hyphen-breaking or mid-word splits, and stacks rows when minimum widths do not fit.

export const LONG_TOKEN_MIN = 24;
export const SHORT_CODE_MAX = 16;

const LABEL_FLOOR_TEXT = 116;
const LABEL_PRIORITY_CAP = 220;
const LABEL_PRIORITY_SHARE = 0.32;
const PROSE_FLOOR_TEXT = 132;
const SHORT_FLOOR_TEXT = 72;
const COMPACT_SINGLE_CAP = 112;

export interface ColumnMetrics {
  /** Widest indivisible word or short non-breaking token in the column, including cell horizontal padding. */
  readonly wordMin: number;
  /** Widest single-line cell in the column, including cell horizontal padding. */
  readonly naturalMax: number;
  /** Representative upper-typical single-line cell width (75th percentile), including cell horizontal padding. */
  readonly typical: number;
  /** True for numeric, boolean, or empty/null-only columns. */
  readonly compact: boolean;
  /** True when the column holds multi-word sentences. */
  readonly prose: boolean;
  /** True when column 0 holds row labels for comparison or keyed tables. */
  readonly rowLabel: boolean;
  /** Combined left and right cell padding in CSS pixels. */
  readonly padX: number;
}

export type TableLayoutPlan =
  | { readonly stacked: true; readonly minRequired: number }
  | { readonly stacked: false; readonly widths: number[]; readonly minRequired: number };

const SEPARATOR_CHAR = /^[_/.:\-,;=?&+]$/;
const LOWER_OR_DIGIT = /^[a-z0-9]$/;
const UPPER = /^[A-Z]$/;
const LOWER = /^[a-z]$/;

/** Split a long unbroken token into chunks at sensible code/URL boundaries (separators stay on the left). */
export function splitLongToken(token: string): string[] {
  if (token.length <= LONG_TOKEN_MIN) return [token];
  const parts: string[] = [];
  let start = 0;
  for (let i = 1; i < token.length; i++) {
    const prev = token[i - 1]!;
    const curr = token[i]!;
    const next = token[i + 1] ?? '';
    const afterSep = SEPARATOR_CHAR.test(prev) && !SEPARATOR_CHAR.test(curr);
    const camel =
      (LOWER_OR_DIGIT.test(prev) && UPPER.test(curr)) ||
      (UPPER.test(prev) && UPPER.test(curr) && LOWER.test(next));
    if (afterSep || camel) {
      parts.push(token.slice(start, i));
      start = i;
    }
  }
  if (start < token.length) parts.push(token.slice(start));
  return parts;
}

/** True for an ordinary hyphenated word (e.g. `un-check`, `past-day`, `3-day`) that should stay unbroken. */
export function isShortHyphenatedWord(token: string): boolean {
  return token.length <= LONG_TOKEN_MIN && /[\p{L}\p{N}]-[\p{L}\p{N}]/u.test(token);
}

/** Compute the minimum readable width of one column (in CSS px, including padding). */
export function columnReadMin(col: ColumnMetrics): number {
  const base = Math.ceil(col.wordMin);
  const natural = Math.ceil(col.naturalMax);
  if (col.compact) {
    return Math.max(base, Math.min(natural, COMPACT_SINGLE_CAP + col.padX));
  }
  if (col.rowLabel) {
    return Math.max(base, Math.min(natural, LABEL_FLOOR_TEXT + col.padX));
  }
  if (col.prose) {
    return Math.max(base, Math.min(natural, PROSE_FLOOR_TEXT + col.padX));
  }
  return Math.max(base, Math.min(natural, SHORT_FLOOR_TEXT + col.padX));
}

/** Compute either per-column pixel widths summing to `availableWidth` or a stacked-row plan. */
export function computeColumnLayout(
  cols: readonly ColumnMetrics[],
  availableWidth: number,
): TableLayoutPlan {
  const room = Math.floor(availableWidth);
  if (cols.length === 0) return { stacked: false, widths: [], minRequired: 0 };
  if (cols.length === 1) {
    const minRequired = Math.ceil(cols[0]!.wordMin);
    return { stacked: false, widths: [Math.max(1, room)], minRequired };
  }

  const mins = cols.map(columnReadMin);
  const minRequired = mins.reduce((sum, w) => sum + w, 0);
  if (room <= 0 || minRequired > room) {
    return { stacked: true, minRequired };
  }

  const widths = [...mins];
  let extra = room - minRequired;

  // Phase 1: keep short row labels on a single line when there is room without starving siblings.
  if (extra > 0 && cols[0]!.rowLabel) {
    const natural = Math.ceil(cols[0]!.naturalMax);
    const cap = Math.min(natural, LABEL_PRIORITY_CAP + cols[0]!.padX, Math.floor(room * LABEL_PRIORITY_SHARE));
    if (cap > widths[0]!) {
      const grant = Math.min(extra, cap - widths[0]!);
      widths[0]! += grant;
      extra -= grant;
    }
  }

  // Phase 2: let tiny compact columns reach single-line width so headers stay crisp.
  if (extra > 0) {
    for (let i = 0; i < cols.length && extra > 0; i++) {
      const col = cols[i]!;
      if (!col.compact) continue;
      const natural = Math.ceil(col.naturalMax);
      if (natural <= COMPACT_SINGLE_CAP + col.padX && natural > widths[i]!) {
        const grant = Math.min(extra, natural - widths[i]!);
        widths[i]! += grant;
        extra -= grant;
      }
    }
  }

  // Phase 3: water-fill columns toward their natural single-line widths weighted by typical content demand.
  while (extra > 0) {
    const active: number[] = [];
    for (let i = 0; i < cols.length; i++) {
      if (widths[i]! < Math.ceil(cols[i]!.naturalMax)) active.push(i);
    }
    if (!active.length) break;

    const weights = active.map((i) => {
      const col = cols[i]!;
      const blended = Math.max(widths[i]! + 1, 0.6 * col.typical + 0.4 * col.naturalMax);
      const demand = Math.max(1, blended - widths[i]!);
      const scale = col.compact ? 0.5 : 1;
      return Math.pow(demand, 0.75) * scale;
    });
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let spent = 0;

    for (let k = 0; k < active.length; k++) {
      const i = active[k]!;
      const cap = Math.ceil(cols[i]!.naturalMax) - widths[i]!;
      const share = Math.min(cap, Math.floor((extra * weights[k]!) / totalWeight));
      if (share > 0) {
        widths[i]! += share;
        spent += share;
      }
    }
    if (spent === 0) {
      // Distribute remaining single pixels to the most demanding active columns.
      const ordered = active
        .map((i, k) => ({ i, w: weights[k]! }))
        .sort((a, b) => b.w - a.w);
      for (const { i } of ordered) {
        if (extra <= 0) break;
        if (widths[i]! < Math.ceil(cols[i]!.naturalMax)) {
          widths[i]! += 1;
          extra -= 1;
        }
      }
      break;
    }
    extra -= spent;
  }

  // Phase 4: table already fits on one line per cell; fill the column width evenly, favouring text columns.
  if (extra > 0) {
    const flexCols = cols.map((col, i) => ({ i, weight: col.compact ? 0.35 : col.rowLabel ? 0.65 : 1 }));
    const totalWeight = flexCols.reduce((sum, c) => sum + c.weight, 0);
    let spent = 0;
    for (const { i, weight } of flexCols) {
      const share = Math.floor((extra * weight) / totalWeight);
      widths[i]! += share;
      spent += share;
    }
    let remainder = extra - spent;
    for (let k = 0; remainder > 0; k = (k + 1) % flexCols.length) {
      widths[flexCols[k]!.i]! += 1;
      remainder -= 1;
    }
  }

  return { stacked: false, widths, minRequired };
}

/** Upper-typical (75th percentile) value of a non-empty array of positive widths. */
export function percentile75(values: readonly number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.75));
  return sorted[idx]!;
}

export interface OptionGridMetrics {
  /** Number of option cards in the group (2 to 4). */
  readonly count: number;
  /** Combined horizontal padding and borders of one option card in CSS px. */
  readonly cardPadX: number;
  /** Horizontal gap between option cards in CSS px. */
  readonly gridGap: number;
  /** Horizontal gap between `<dt>` and `<dd>` when criteria render inline in CSS px. */
  readonly critColGap: number;
  /** Widest indivisible word across card titles (plus `CHOSEN` badge clearance where needed). */
  readonly maxTitleWord: number;
  /** Widest indivisible word across `<dt>` criteria labels. */
  readonly maxDtWord: number;
  /** Widest single-line `<dt>` criterion label. */
  readonly maxDtNatural: number;
  /** Upper-typical (75th percentile) single-line `<dt>` criterion label. */
  readonly p75DtNatural: number;
  /** Widest indivisible word across `<dd>` criterion values. */
  readonly maxDdWord: number;
  /** True when `<dd>` values contain multi-word sentences. */
  readonly hasProseDd: boolean;
}

export interface OptionGridPlan {
  readonly cols: 1 | 2 | 3;
  readonly crit: 'inline' | 'stacked';
  readonly labelWidthPx?: number;
}

const OPT_MIN_INNER_2 = 252;
const OPT_MIN_INNER_3 = 228;
const OPT_DD_PROSE_MIN = 152;
const OPT_DD_SHORT_MIN = 108;

/** Compute a balanced column count (no orphan 2+1 row for 3 options) and uniform criteria layout for option cards. */
export function computeOptionGrid(
  metrics: OptionGridMetrics,
  availableWidth: number,
): OptionGridPlan {
  const room = Math.floor(availableWidth);
  const candidates: readonly (1 | 2 | 3)[] =
    metrics.count === 3 ? [3, 1] : metrics.count >= 2 ? [2, 1] : [1];
  const wordFloor = Math.ceil(Math.max(metrics.maxTitleWord, metrics.maxDtWord, metrics.maxDdWord));

  let cols: 1 | 2 | 3 = 1;
  for (const c of candidates) {
    if (c === 1) {
      cols = 1;
      break;
    }
    const cardOuter = (room - (c - 1) * metrics.gridGap) / c;
    const cardInner = cardOuter - metrics.cardPadX;
    const floor = Math.max(wordFloor, c === 3 ? OPT_MIN_INNER_3 : OPT_MIN_INNER_2);
    if (cardInner >= floor) {
      cols = c;
      break;
    }
  }

  const cardInner = Math.max(
    0,
    Math.floor((room - (cols - 1) * metrics.gridGap) / cols - metrics.cardPadX),
  );
  const minDd = Math.max(
    Math.ceil(metrics.maxDdWord),
    metrics.hasProseDd ? OPT_DD_PROSE_MIN : OPT_DD_SHORT_MIN,
  );
  const maxDt = Math.ceil(metrics.maxDtNatural);
  const p75Dt = Math.ceil(metrics.p75DtNatural);
  const dtWord = Math.ceil(metrics.maxDtWord);

  if (maxDt > 0 && maxDt <= cardInner * 0.48 && cardInner - maxDt - metrics.critColGap >= minDd) {
    return { cols, crit: 'inline', labelWidthPx: Math.max(dtWord, maxDt) };
  }
  const typicalTrack = Math.max(dtWord, p75Dt);
  if (
    typicalTrack > 0 &&
    typicalTrack < maxDt &&
    typicalTrack <= cardInner * 0.42 &&
    cardInner - typicalTrack - metrics.critColGap >= minDd
  ) {
    return { cols, crit: 'inline', labelWidthPx: typicalTrack };
  }
  return { cols, crit: 'stacked' };
}
