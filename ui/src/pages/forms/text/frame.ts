// Post-paint adaptation for generated text stills (Markdown, CSV, JSON tables, diagrams, LaTeX).
// Runs in the host against the same-origin sandboxed iframe document after display.ts::paint():
// - Removes a leading heading when it repeats the pane header's title.
// - Prevents hyphen breaks on short words inside tables and inserts <wbr> in long code tokens.
// - Sizes table columns from measured intrinsic widths and stacks rows when minimums cannot fit.
// - Keeps overflowing non-table regions (code blocks, diagrams, equations) keyboard-scrollable.

import {
  LONG_TOKEN_MIN,
  SHORT_CODE_MAX,
  computeColumnLayout,
  computeOptionGrid,
  isShortHyphenatedWord,
  percentile75,
  splitLongToken,
  type ColumnMetrics,
  type OptionGridMetrics,
  type OptionGridPlan,
} from './table-layout.ts';

const LONG_SEGMENT_WORD_CAP = 160;
const LONG_TOKEN_NATURAL_CAP = 360;
const MEASURE_SAFETY = 1.03;
const MEASURE_SLOP_PX = 2;

const normalizeHeading = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const stripMarkdownMarks = (text: string) =>
  text.replace(/[*_`~]+/g, '');

/**
 * Remove the first block of a generated text page when it is a heading equal to the pane header's title.
 * Returns the removed heading's `data-piece` selector (if any) so piece overlays do not report it as missing.
 */
export function suppressDuplicateTitle(doc: Document, title: string): string | undefined {
  const target = normalizeHeading(title);
  if (!target) return undefined;
  const root = doc.querySelector<HTMLElement>('.ft-page');
  if (!root) return undefined;
  let first: Node | null = root.firstChild;
  while (first && first.nodeType === 3 && !first.textContent?.trim()) {
    first = first.nextSibling;
  }
  if (!first || first.nodeType !== 1) return undefined;
  const el = first as HTMLElement;
  if (!/^h[1-6]$/i.test(el.localName)) return undefined;
  const heading = normalizeHeading(el.textContent ?? '');
  if (heading !== target && heading !== normalizeHeading(stripMarkdownMarks(title))) {
    return undefined;
  }
  const piece = el.getAttribute('data-piece')?.trim() || undefined;
  el.remove();
  return piece;
}

function appendSplitToken(doc: Document, parent: Node, token: string) {
  const parts = splitLongToken(token);
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) parent.appendChild(doc.createElement('wbr'));
    parent.appendChild(doc.createTextNode(parts[i]!));
  }
}

function processTextNode(doc: Document, node: Text, protectHyphens: boolean) {
  const raw = node.textContent ?? '';
  if (!raw.trim()) return;
  const tokens = raw.split(/(\s+)/);
  let changed = false;
  for (const part of tokens) {
    if (!part || /^\s+$/.test(part)) continue;
    if (part.length > LONG_TOKEN_MIN || (protectHyphens && isShortHyphenatedWord(part))) {
      changed = true;
      break;
    }
  }
  if (!changed) return;
  const frag = doc.createDocumentFragment();
  for (const part of tokens) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      frag.appendChild(doc.createTextNode(part));
    } else if (part.length > LONG_TOKEN_MIN) {
      const span = doc.createElement('span');
      span.className = 'ft-long-token';
      appendSplitToken(doc, span, part);
      frag.appendChild(span);
    } else if (protectHyphens && isShortHyphenatedWord(part)) {
      const span = doc.createElement('span');
      span.className = 'ft-nb';
      span.textContent = part;
      frag.appendChild(span);
    } else {
      frag.appendChild(doc.createTextNode(part));
    }
  }
  node.replaceWith(frag);
}

/** Prepare inline code chips, hyphenated table words, and long unbroken tokens once per painted still. */
function prepareTokens(doc: Document) {
  const root = doc.querySelector<HTMLElement>('.ft-page');
  if (!root || root.dataset.ftPrepared === '1') return;
  root.dataset.ftPrepared = '1';

  for (const code of root.querySelectorAll<HTMLElement>('code.ft-inline-code')) {
    const text = code.textContent ?? '';
    if (!text || text.includes('\n')) continue;
    if (text.length <= SHORT_CODE_MAX) {
      code.classList.add('ft-nb');
    } else if (text.length > LONG_TOKEN_MIN && !/\s/.test(text)) {
      code.classList.add('ft-long-token');
      code.textContent = '';
      appendSplitToken(doc, code, text);
    }
  }

  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    const text = walker.currentNode as Text;
    const parent = text.parentElement;
    if (!parent || parent.closest('style, svg, pre, .ft-source, .ft-nb, .ft-long-token')) continue;
    nodes.push(text);
  }
  for (const node of nodes) {
    const parent = node.parentElement;
    if (!parent) continue;
    const inStructured = Boolean(parent.closest('table.ft-md-table, table.ft-data-table, .ft-opts'));
    processTextNode(doc, node, inStructured);
  }
}

interface TableCache {
  fontKey: string;
  cols: ColumnMetrics[];
  hasRowLabels: boolean;
  lastWidth: number;
  headers: HTMLElement[];
}

const tableCaches = new WeakMap<HTMLTableElement, TableCache>();
let sharedRuler: CanvasRenderingContext2D | null = null;

function textRuler(): CanvasRenderingContext2D | null {
  if (sharedRuler) return sharedRuler;
  if (typeof document === 'undefined') return null;
  sharedRuler = document.createElement('canvas').getContext('2d');
  return sharedRuler;
}

function fontString(style: CSSStyleDeclaration): string {
  return `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
}

function measureTextWidth(ruler: CanvasRenderingContext2D, font: string, text: string): number {
  if (!text) return 0;
  ruler.font = font;
  return ruler.measureText(text).width * MEASURE_SAFETY;
}

function measureCell(
  cell: HTMLElement,
  win: Window,
  ruler: CanvasRenderingContext2D,
): { wordMin: number; natural: number; textLen: number; wordCount: number } {
  const cellText = (cell.textContent ?? '').replace(/\s+/g, ' ').trim();
  if (!cellText) return { wordMin: 0, natural: 0, textLen: 0, wordCount: 0 };

  let natural = 0;
  let maxRun = 0;
  let run = 0;

  const flushRun = () => {
    if (run > maxRun) maxRun = run;
    run = 0;
  };

  const visit = (node: Node, style: CSSStyleDeclaration, noBreak: boolean, longToken: boolean, codePad: number) => {
    if (node.nodeType === 3) {
      const raw = (node.textContent ?? '').replace(/\s+/g, ' ');
      if (!raw) return;
      const font = fontString(style);
      if (noBreak) {
        const w = measureTextWidth(ruler, font, raw);
        natural += w;
        run += w;
        return;
      }
      if (longToken) {
        const w = measureTextWidth(ruler, font, raw);
        natural += Math.min(w, LONG_TOKEN_NATURAL_CAP);
        run += Math.min(w, LONG_SEGMENT_WORD_CAP);
        return;
      }
      const parts = raw.split(/( )/);
      for (const part of parts) {
        if (!part) continue;
        if (part === ' ') {
          const sw = measureTextWidth(ruler, font, ' ');
          natural += sw;
          flushRun();
        } else {
          const w = measureTextWidth(ruler, font, part);
          natural += w;
          run += w + codePad;
        }
      }
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as HTMLElement;
    if (el.classList.contains('ft-cell-label')) return;
    if (el.localName === 'wbr' || el.localName === 'br') {
      flushRun();
      return;
    }
    if (el.localName === 'svg' || el.localName === 'img') {
      const rect = el.getBoundingClientRect();
      const w = rect.width || Number(el.getAttribute('width')) || 16;
      natural += w;
      run += w;
      return;
    }
    const elStyle = win.getComputedStyle(el);
    const isCode = el.classList.contains('ft-inline-code');
    const isNb = noBreak || el.classList.contains('ft-nb') || elStyle.whiteSpace === 'nowrap';
    const isLong = longToken || el.classList.contains('ft-long-token');
    const extra = isCode
      ? (parseFloat(elStyle.paddingLeft) || 0) +
        (parseFloat(elStyle.paddingRight) || 0) +
        (parseFloat(elStyle.borderLeftWidth) || 0) +
        (parseFloat(elStyle.borderRightWidth) || 0) +
        MEASURE_SLOP_PX
      : 0;
    if (isCode) {
      natural += extra;
      if (isNb || isLong) run += extra;
    }
    for (const child of el.childNodes) {
      visit(child, elStyle, isNb, isLong, isCode && !isNb && !isLong ? extra : 0);
    }
  };

  visit(cell, win.getComputedStyle(cell), false, false, 0);
  flushRun();

  const words = cellText.split(/\s+/).filter(Boolean);
  return {
    wordMin: Math.ceil(maxRun + (maxRun > 0 ? MEASURE_SLOP_PX : 0)),
    natural: Math.ceil(natural + (natural > 0 ? MEASURE_SLOP_PX : 0)),
    textLen: cellText.length,
    wordCount: words.length,
  };
}

function unstackTable(table: HTMLTableElement, box: HTMLElement) {
  if (!table.hasAttribute('data-stacked')) return;
  table.removeAttribute('data-stacked');
  box.removeAttribute('data-stacked');
  for (const label of table.querySelectorAll(':scope > tbody > tr > td > .ft-cell-label')) {
    label.remove();
  }
  for (const wrap of table.querySelectorAll<HTMLElement>(':scope > tbody > tr > td > .ft-cell-value')) {
    const parent = wrap.parentNode;
    if (!parent) continue;
    while (wrap.firstChild) parent.insertBefore(wrap.firstChild, wrap);
    wrap.remove();
  }
  for (const cell of table.querySelectorAll(':scope > tbody > tr > td[data-row-heading]')) {
    cell.removeAttribute('data-row-heading');
  }
}

function stackTable(doc: Document, table: HTMLTableElement, box: HTMLElement, headers: HTMLElement[], hasRowLabels: boolean) {
  table.querySelector(':scope > colgroup.ft-cols')?.remove();
  table.style.removeProperty('table-layout');
  if (table.hasAttribute('data-stacked')) return;
  table.setAttribute('data-stacked', '');
  box.setAttribute('data-stacked', '');
  for (const row of table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')) {
    const cells = [...row.querySelectorAll<HTMLTableCellElement>(':scope > td')];
    const firstText = (cells[0]?.textContent ?? '').trim();
    const useHeading = hasRowLabels && firstText.length > 0 && firstText !== '—';
    cells.forEach((cell, colIndex) => {
      if (colIndex === 0 && useHeading) {
        cell.setAttribute('data-row-heading', '');
        return;
      }
      const value = doc.createElement('div');
      value.className = 'ft-cell-value';
      while (cell.firstChild) value.appendChild(cell.firstChild);
      const header = headers[colIndex];
      const headerText = (header?.textContent ?? '').trim();
      if (header && headerText) {
        const label = doc.createElement('div');
        label.className = 'ft-cell-label';
        label.setAttribute('aria-hidden', 'true');
        for (const child of header.childNodes) {
          label.appendChild(child.cloneNode(true));
        }
        cell.appendChild(label);
      }
      cell.appendChild(value);
    });
  }
}

function applyColWidths(doc: Document, table: HTMLTableElement, widths: readonly number[]) {
  const total = widths.reduce((sum, w) => sum + w, 0);
  if (total <= 0) return;
  let colgroup = table.querySelector<HTMLElement>(':scope > colgroup.ft-cols');
  if (!colgroup || colgroup.children.length !== widths.length) {
    colgroup?.remove();
    colgroup = doc.createElement('colgroup');
    colgroup.className = 'ft-cols';
    for (let i = 0; i < widths.length; i++) colgroup.appendChild(doc.createElement('col'));
    table.prepend(colgroup);
  }
  table.style.tableLayout = 'fixed';
  widths.forEach((w, i) => {
    const col = colgroup!.children[i] as HTMLElement;
    col.style.width = `${((w / total) * 100).toFixed(4)}%`;
  });
}

function computeTableCache(doc: Document, table: HTMLTableElement, box: HTMLElement, fontKey: string): TableCache | null {
  const win = doc.defaultView;
  const ruler = textRuler();
  if (!win || !ruler) return null;
  if (table.querySelector('[colspan], [rowspan]')) return null;

  const headers = [...table.querySelectorAll<HTMLElement>(':scope > thead > tr:first-child > th, :scope > thead > tr:first-child > td')];
  const bodyRows = [...table.querySelectorAll<HTMLTableRowElement>(':scope > tbody > tr')];
  const colCount = Math.max(
    headers.length,
    bodyRows.reduce((n, r) => Math.max(n, r.querySelectorAll(':scope > td').length), 0),
  );
  if (colCount === 0) return null;

  // Ensure measurements read normal table-mode styles and unwrapped cell content.
  const wasStacked = table.hasAttribute('data-stacked');
  if (wasStacked) unstackTable(table, box);

  const sampleRow = bodyRows[0]?.querySelectorAll<HTMLElement>(':scope > td');
  const headerTexts = Array.from({ length: colCount }, (_, c) => (headers[c]?.textContent ?? '').replace(/\s+/g, ' ').trim());

  const compactCol = Array.from({ length: colCount }, (_, c) => {
    if (!bodyRows.length) return false;
    let seen = false;
    for (const row of bodyRows) {
      const cell = row.children[c] as HTMLElement | undefined;
      if (!cell) continue;
      if (cell.classList.contains('ft-null') || !(cell.textContent ?? '').trim()) continue;
      if (
        cell.classList.contains('ft-num') ||
        cell.classList.contains('ft-bool') ||
        cell.classList.contains('ft-align-right')
      ) {
        seen = true;
        continue;
      }
      return false;
    }
    return seen;
  });

  const colBodyLens = Array.from({ length: colCount }, (_, c) =>
    bodyRows.map((row) => ((row.children[c]?.textContent ?? '').replace(/\s+/g, ' ').trim()).length),
  );
  const median = (arr: number[]) => {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)]!;
  };

  const col0Lens = colBodyLens[0] ?? [];
  const col0NonEmpty = col0Lens.filter((n) => n > 0);
  const otherMaxMedian = colBodyLens.slice(1).reduce((m, arr) => Math.max(m, median(arr)), 0);
  const hasRowLabels =
    colCount >= 2 &&
    !compactCol[0] &&
    col0NonEmpty.length > 0 &&
    (headerTexts[0] === '' ||
      (col0NonEmpty.length === bodyRows.length &&
        median(col0NonEmpty) <= 28 &&
        Math.max(...col0NonEmpty) <= 56 &&
        (colCount >= 3 || otherMaxMedian >= median(col0NonEmpty))));

  // Style row-label cells cleanly before measuring so weight 500 font metrics match rendered glyphs.
  for (const row of bodyRows) {
    const first = row.children[0] as HTMLElement | undefined;
    if (!first) continue;
    if (hasRowLabels && (first.textContent ?? '').trim() && (first.textContent ?? '').trim() !== '—') {
      first.setAttribute('data-row-label', '');
    } else {
      first.removeAttribute('data-row-label');
    }
  }

  const cols: ColumnMetrics[] = [];
  for (let c = 0; c < colCount; c++) {
    const refCell = sampleRow?.[c] ?? headers[c];
    const refStyle = refCell ? win.getComputedStyle(refCell) : null;
    const padX = refStyle
      ? Math.ceil((parseFloat(refStyle.paddingLeft) || 0) + (parseFloat(refStyle.paddingRight) || 0))
      : 0;

    let wordMin = 0;
    let naturalMax = 0;
    let maxTextLen = 0;
    let maxWordCount = 0;
    const naturals: number[] = [];

    const head = headers[c];
    if (head) {
      const m = measureCell(head, win, ruler);
      wordMin = Math.max(wordMin, m.wordMin);
      naturalMax = Math.max(naturalMax, m.natural);
      if (m.natural > 0) naturals.push(m.natural);
    }
    for (const row of bodyRows) {
      const cell = row.children[c] as HTMLElement | undefined;
      if (!cell) continue;
      const m = measureCell(cell, win, ruler);
      wordMin = Math.max(wordMin, m.wordMin);
      naturalMax = Math.max(naturalMax, m.natural);
      maxTextLen = Math.max(maxTextLen, m.textLen);
      maxWordCount = Math.max(maxWordCount, m.wordCount);
      if (m.natural > 0) naturals.push(m.natural);
    }

    const rowLabel = c === 0 && hasRowLabels;
    const compact = Boolean(compactCol[c]);
    const prose = !compact && !rowLabel && (maxTextLen >= 34 || maxWordCount >= 5);
    cols.push({
      wordMin: wordMin + padX,
      naturalMax: Math.max(wordMin, naturalMax) + padX,
      typical: Math.max(wordMin, percentile75(naturals)) + padX,
      compact,
      prose,
      rowLabel,
      padX,
    });
  }

  return { fontKey, cols, hasRowLabels, lastWidth: -1, headers };
}

function layoutTable(doc: Document, box: HTMLElement, table: HTMLTableElement, fontKey: string) {
  const available = Math.floor(box.clientWidth);
  if (available <= 0) return;

  let cache = tableCaches.get(table);
  if (!cache || cache.fontKey !== fontKey) {
    const built = computeTableCache(doc, table, box, fontKey);
    if (!built) return;
    cache = built;
    tableCaches.set(table, cache);
  }
  if (cache.lastWidth === available) return;
  cache.lastWidth = available;

  let plan = computeColumnLayout(cache.cols, available);
  if (plan.stacked) {
    stackTable(doc, table, box, cache.headers, cache.hasRowLabels);
    return;
  }

  unstackTable(table, box);
  applyColWidths(doc, table, plan.widths);

  // Verify against real engine layout in case kerning or fallback fonts slightly exceed Canvas metrics.
  const bumped = cache.cols.map((col) => ({ ...col }));
  let adjusted = false;
  for (const row of table.querySelectorAll<HTMLTableRowElement>(':scope > thead > tr, :scope > tbody > tr')) {
    for (let c = 0; c < bumped.length; c++) {
      const cell = row.children[c] as HTMLElement | undefined;
      if (!cell) continue;
      if (cell.scrollWidth > cell.clientWidth + 1) {
        const needed = Math.ceil(cell.scrollWidth) + 2;
        if (needed > bumped[c]!.wordMin) {
          bumped[c] = {
            ...bumped[c]!,
            wordMin: needed,
            naturalMax: Math.max(bumped[c]!.naturalMax, needed),
            typical: Math.max(bumped[c]!.typical, needed),
          };
          adjusted = true;
        }
      }
    }
  }
  if (adjusted) {
    cache.cols = bumped;
    plan = computeColumnLayout(cache.cols, available);
    if (plan.stacked) {
      stackTable(doc, table, box, cache.headers, cache.hasRowLabels);
      return;
    }
    applyColWidths(doc, table, plan.widths);
  }

  if (table.scrollWidth > available + 1) {
    stackTable(doc, table, box, cache.headers, cache.hasRowLabels);
  }
}

interface OptionGridCache {
  fontKey: string;
  metrics: OptionGridMetrics;
  lastWidth: number;
}

const optionGridCaches = new WeakMap<HTMLElement, OptionGridCache>();

function applyOptionGridPlan(group: HTMLElement, crits: readonly HTMLElement[], plan: OptionGridPlan) {
  group.dataset.cols = String(plan.cols);
  group.style.gridTemplateColumns =
    plan.cols === 1 ? 'minmax(0,1fr)' : `repeat(${plan.cols},minmax(0,1fr))`;
  for (const crit of crits) {
    if (plan.crit === 'stacked') {
      crit.dataset.critStack = '';
      delete crit.dataset.critInline;
      crit.style.removeProperty('--ft-crit-label');
    } else {
      delete crit.dataset.critStack;
      crit.dataset.critInline = '';
      crit.style.setProperty('--ft-crit-label', `${plan.labelWidthPx}px`);
    }
  }
}

function optionCardOverflows(cards: readonly HTMLElement[]): boolean {
  for (const card of cards) {
    if (card.scrollWidth > card.clientWidth + 1) return true;
    for (const el of card.querySelectorAll<HTMLElement>(':scope > h3 > span:first-child, :scope > .crit > dt, :scope > .crit > dd')) {
      if (el.scrollWidth > el.clientWidth + 1) return true;
    }
  }
  return false;
}

function measureOptionGrid(
  group: HTMLElement,
  cards: readonly HTMLElement[],
  win: Window,
  ruler: CanvasRenderingContext2D,
): OptionGridMetrics {
  const groupStyle = win.getComputedStyle(group);
  const gridGap = parseFloat(groupStyle.columnGap) || 12;
  const sample = cards[0]!;
  const cardStyle = win.getComputedStyle(sample);
  const cardPadX =
    (parseFloat(cardStyle.paddingLeft) || 16) +
    (parseFloat(cardStyle.paddingRight) || 16) +
    (parseFloat(cardStyle.borderLeftWidth) || 1) +
    (parseFloat(cardStyle.borderRightWidth) || 1);
  const critColGap = 16;

  let maxTitleWord = 0;
  let maxDtWord = 0;
  let maxDdWord = 0;
  let hasProseDd = false;
  const dtNaturals: number[] = [];

  for (const card of cards) {
    const titleSpan = card.querySelector<HTMLElement>(':scope > h3 > span:first-child');
    const tag = card.querySelector<HTMLElement>(':scope > h3 > .tag');
    if (titleSpan) {
      const m = measureCell(titleSpan, win, ruler);
      const badgeW = tag ? Math.ceil(measureCell(tag, win, ruler).natural) + 8 : 0;
      if (m.wordMin + badgeW > maxTitleWord) maxTitleWord = m.wordMin + badgeW;
    }
    for (const dt of card.querySelectorAll<HTMLElement>(':scope > .crit > dt')) {
      const m = measureCell(dt, win, ruler);
      if (m.wordMin > maxDtWord) maxDtWord = m.wordMin;
      if (m.natural > 0) dtNaturals.push(m.natural);
    }
    for (const dd of card.querySelectorAll<HTMLElement>(':scope > .crit > dd')) {
      const m = measureCell(dd, win, ruler);
      if (m.wordMin > maxDdWord) maxDdWord = m.wordMin;
      if (m.wordCount >= 4 || m.textLen >= 24) hasProseDd = true;
    }
  }

  return {
    count: cards.length,
    cardPadX,
    gridGap,
    critColGap,
    maxTitleWord: Math.ceil(maxTitleWord),
    maxDtWord: Math.ceil(maxDtWord),
    maxDtNatural: dtNaturals.length ? Math.ceil(Math.max(...dtNaturals)) : 0,
    p75DtNatural: dtNaturals.length ? Math.ceil(percentile75(dtNaturals)) : 0,
    maxDdWord: Math.ceil(maxDdWord),
    hasProseDd,
  };
}

function layoutOptionCards(group: HTMLElement, fontKey: string) {
  const win = group.ownerDocument.defaultView;
  const ruler = textRuler();
  if (!win || !ruler) return;
  const cards = [...group.querySelectorAll<HTMLElement>(':scope > .opt')];
  if (!cards.length) return;
  const available = Math.floor(group.clientWidth);
  if (available <= 0) return;

  let cache = optionGridCaches.get(group);
  if (!cache || cache.fontKey !== fontKey) {
    cache = { fontKey, metrics: measureOptionGrid(group, cards, win, ruler), lastWidth: -1 };
    optionGridCaches.set(group, cache);
  }
  if (Math.abs(cache.lastWidth - available) < MEASURE_SLOP_PX) return;
  cache.lastWidth = available;

  const crits = cards
    .map((card) => card.querySelector<HTMLElement>(':scope > .crit'))
    .filter((el): el is HTMLElement => Boolean(el));

  let plan = computeOptionGrid(cache.metrics, available);
  applyOptionGridPlan(group, crits, plan);

  if (optionCardOverflows(cards) && plan.crit === 'inline') {
    plan = { cols: plan.cols, crit: 'stacked' };
    applyOptionGridPlan(group, crits, plan);
  }
  if ((group.scrollWidth > available + 1 || optionCardOverflows(cards)) && plan.cols > 1) {
    plan = computeOptionGrid({ ...cache.metrics, count: 1 }, available);
    applyOptionGridPlan(group, crits, plan);
    if (optionCardOverflows(cards) && plan.crit === 'inline') {
      applyOptionGridPlan(group, crits, { cols: 1, crit: 'stacked' });
    }
  }
}

/** Adapt tokens, layout responsive/stacked tables and option cards, and enable native scrolling on overflowing stills. */
export function enableTextStillScroll(doc: Document) {
  if (!doc.body) return;
  prepareTokens(doc);

  const win = doc.defaultView;
  const rootStyle = win ? win.getComputedStyle(doc.body) : null;
  const fontKey = rootStyle ? `${rootStyle.fontSize}|${rootStyle.fontFamily}` : '';

  for (const box of doc.querySelectorAll<HTMLElement>('.ft-md-table-box, .ft-table-box')) {
    const table = box.querySelector<HTMLTableElement>(':scope > table.ft-md-table, :scope > table.ft-data-table');
    if (table) layoutTable(doc, box, table, fontKey);
  }
  for (const group of doc.querySelectorAll<HTMLElement>('.ft-opts')) {
    layoutOptionCards(group, fontKey);
  }

  const scrollers = doc.querySelectorAll<HTMLElement>(
    '.ft-table-box, .ft-md-table-box, .ft-vector-box, .ft-code pre, .ft-source, .ft-math-row, .ft-math-row-single',
  );
  if (!scrollers.length) return;
  // These generated documents contain only still markup and have no navigation targets.
  // The host must leave paint()'s inert policy in place for author-supplied HTML/SVG.
  doc.body.inert = false;
  for (const box of scrollers) {
    if (box.scrollWidth > box.clientWidth + 1) {
      box.tabIndex = 0;
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', 'Scrollable content');
    } else {
      box.removeAttribute('tabindex');
      box.removeAttribute('role');
      box.removeAttribute('aria-label');
    }
  }
}
