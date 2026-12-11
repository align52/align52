// Reads Align52's real token files (tokens.css, draw.css, craft.css, kit.css) directly so the closed
// iframe carries the exact same custom properties without copying or duplicating token values.

export interface TokenPalette {
  readonly bg: string;
  readonly node: string;
  readonly fg: string;
  readonly fg2: string;
  readonly line2: string;
  readonly drawLine: string;
  readonly drawTie: string;
  readonly ice: string;
  readonly uiFont: string;
  /** Six cool Prism series colours directly from tokens.css (never amber or red). */
  readonly series: readonly string[];
  /** Sequential ramp from node ground to bright text for ordered/heatmap scales. */
  readonly ramp: readonly string[];
}

export interface TokenBundle {
  /** Concatenated `:root` token rules extracted directly from the app's and kit's CSS files. */
  readonly rootCss: string;
  /** Resolve a custom property (recursively unwrapping `var(...)`) to its literal value. */
  readonly resolve: (name: string) => string;
  /** Concrete resolved tokens for SVG libraries (such as Vega-Lite) that require literal values. */
  readonly palette: TokenPalette;
}

/** Extract top-level `:root { ... }` blocks from a stylesheet after stripping CSS comments. */
function extractRootBlocks(css: string): string {
  const noComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks: string[] = [];
  const re = /(?::root:is\([^{}]+\)|:root(?:\[[^\]]+\])?|\[data-theme="[a-z]+"\])\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(noComments)) !== null) {
    const start = match.index;
    let i = match.index + match[0].length;
    let depth = 1;
    while (i < noComments.length && depth > 0) {
      const ch = noComments[i++];
      if (ch === '{') depth++;
      else if (ch === '}') depth--;
    }
    if (depth === 0) {
      const block = noComments.slice(start, i).replace(/\s+/g, ' ').trim();
      blocks.push(block);
      re.lastIndex = i;
    }
  }
  return blocks.join('\n');
}

/** Parse `--custom-property: value` declarations from bare `:root { ... }` blocks. */
function parseCustomProperties(rootCss: string): Map<string, string> {
  const map = new Map<string, string>();
  const re = /:root\s*\{([^}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(rootCss)) !== null) {
    const body = match[1] ?? '';
    let i = 0;
    while (i < body.length) {
      while (i < body.length && (body[i] === ';' || /\s/.test(body[i]!))) i++;
      const colon = body.indexOf(':', i);
      if (colon < 0) break;
      const name = body.slice(i, colon).trim();
      let j = colon + 1;
      let parens = 0;
      let quote = '';
      while (j < body.length) {
        const ch = body[j]!;
        if (quote) {
          if (ch === '\\') j++;
          else if (ch === quote) quote = '';
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '(') {
          parens++;
        } else if (ch === ')') {
          parens = Math.max(0, parens - 1);
        } else if (ch === ';' && parens === 0) {
          break;
        }
        j++;
      }
      const value = body.slice(colon + 1, j).trim();
      if (name.startsWith('--') && value) {
        map.set(name, value);
      }
      i = j + 1;
    }
  }
  return map;
}

function buildBundle(sources: readonly string[]): TokenBundle {
  const rootCss = sources.map(extractRootBlocks).filter(Boolean).join('\n');
  const vars = parseCustomProperties(rootCss);

  const resolve = (name: string, depth = 0): string => {
    const raw = vars.get(name);
    if (!raw) throw new Error(`Missing Align52 design token ${name} in source stylesheets.`);
    if (depth > 8) return raw;
    return raw.replace(/var\(\s*(--[A-Za-z0-9_-]+)\s*\)/g, (_, ref: string) =>
      resolve(ref, depth + 1),
    );
  };

  const palette: TokenPalette = {
    bg: resolve('--bg'),
    node: resolve('--draw-node'),
    fg: resolve('--fg'),
    fg2: resolve('--fg2'),
    line2: resolve('--line2'),
    drawLine: resolve('--draw-line'),
    drawTie: resolve('--draw-tie'),
    ice: resolve('--lit-ice'),
    uiFont: resolve('--ui'),
    series: [
      resolve('--bloom-ice'),
      resolve('--patina'),
      resolve('--bloom-steel'),
      resolve('--bloom-mauve'),
      resolve('--lit-ice'),
      resolve('--lit-steel'),
    ],
    ramp: [
      resolve('--draw-node'),
      resolve('--bloom-steel'),
      resolve('--bloom-ice'),
      resolve('--lit-ice'),
      resolve('--fg'),
    ],
  };

  return { rootCss, resolve, palette };
}

const isNodeRuntime = (): boolean =>
  Boolean(
    (globalThis as { process?: { versions?: { node?: string } } }).process?.versions?.node,
  );

let cachedBundle: Promise<TokenBundle> | undefined;

/** Load the real `:root` token rules once from tokens.css, draw.css, craft.css, and kit.css. */
export function getTokens(): Promise<TokenBundle> {
  if (!cachedBundle) {
    cachedBundle = (async () => {
      if (isNodeRuntime()) {
        const fsModule = 'node:fs/promises';
        const { readFile } = (await import(/* @vite-ignore */ fsModule)) as {
          readFile: (path: URL, encoding: 'utf8') => Promise<string>;
        };
        const files = [
          '../../../tokens.css',
          '../../../draw/draw.css',
          '../../../craft/craft.css',
          '../../../kit/kit.css',
        ];
        const sources = await Promise.all(
          files.map((rel) => readFile(new URL(rel, import.meta.url), 'utf8')),
        );
        return buildBundle(sources);
      }
      const [tokens, draw, craft, kit] = await Promise.all([
        import('../../../tokens.css?raw'),
        import('../../../draw/draw.css?raw'),
        import('../../../craft/craft.css?raw'),
        import('../../../kit/kit.css?raw'),
      ]);
      return buildBundle([tokens.default, draw.default, craft.default, kit.default]);
    })();
  }
  return cachedBundle;
}

const FRAME_RESET_CSS = [
  '*,*::before,*::after{box-sizing:border-box}',
  'html,body{margin:0;padding:0;background:var(--bg);color:var(--fg);font:var(--f-text);overflow-x:hidden;-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}',
  '.ft-page{min-width:0;width:100%;padding:var(--sp5) var(--sp6);background:var(--bg);color:var(--fg)}',
  '@media (max-width:760px){.ft-page{padding:var(--sp5)}}',
  '@media (max-width:520px){.ft-page{padding:var(--sp4)}}',
  '.ft-nb{white-space:nowrap}',
  '.ft-long-token{overflow-wrap:anywhere;word-break:normal}',
  '.ft-empty{margin:0;padding:var(--sp5) 0;border-top:var(--hairline) solid var(--line);border-bottom:var(--hairline) solid var(--line);font:var(--f-small);color:var(--fg3)}',
  '.ft-error{display:grid;gap:var(--sp3);padding:var(--sp4) 0;border-top:var(--hairline) solid var(--fail);border-bottom:var(--hairline) solid var(--line)}',
  '.ft-error-title{margin:0;font:var(--f-label);color:var(--fg)}',
  '.ft-source{margin:0;padding:var(--sp3) var(--sp4);overflow-x:auto;background:var(--draw-board);border:var(--hairline) solid var(--line);border-radius:var(--r2);font:var(--f-code);color:var(--fg2);white-space:pre;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}',
].join('\n');

/** Shared hairline and stacked-row styles used by Markdown, CSV, and JSON tables. */
export const SHARED_TABLE_CSS = [
  ':is(.ft-md-table-box,.ft-table-box){min-width:0;width:100%;max-width:100%;overflow-x:auto;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}',
  ':is(.ft-md-table,.ft-data-table){width:100%;border-collapse:collapse;font:var(--f-text);line-height:1.52;color:var(--fg)}',
  ':is(.ft-md-table,.ft-data-table) th{padding:var(--sp2) var(--sp3);border-bottom:var(--hairline) solid var(--line2);font:var(--f-section);color:var(--fg2);text-align:left;vertical-align:bottom;white-space:normal;overflow-wrap:normal;word-break:normal;hyphens:none}',
  ':is(.ft-md-table,.ft-data-table) td{padding:var(--sp3);border-top:var(--hairline) solid var(--line);vertical-align:top;white-space:normal;overflow-wrap:normal;word-break:normal;hyphens:none}',
  ':is(.ft-md-table,.ft-data-table) :is(th,td):first-child{padding-left:0}',
  ':is(.ft-md-table,.ft-data-table) :is(th,td):last-child{padding-right:0}',
  ':is(.ft-md-table,.ft-data-table) tbody tr:first-child td{border-top:0}',
  ':is(.ft-md-table,.ft-data-table) tbody tr:last-child td{border-bottom:var(--hairline) solid var(--line)}',
  ':is(.ft-md-table,.ft-data-table) td[data-row-label]{font:var(--f-label);line-height:1.52;color:var(--fg)}',
  ':is(.ft-md-table,.ft-data-table) th .ft-inline-code,.ft-cell-label .ft-inline-code{font:var(--f-num);padding:0 var(--sp1)}',
  /* Stacked row blocks when columns cannot meet their minimum readable width. */
  ':is(.ft-md-table,.ft-data-table)[data-stacked]{display:block;width:100%}',
  ':is(.ft-md-table,.ft-data-table)[data-stacked] > thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}',
  ':is(.ft-md-table,.ft-data-table)[data-stacked] > tbody{display:grid;border-top:var(--hairline) solid var(--line);border-bottom:var(--hairline) solid var(--line)}',
  ':is(.ft-md-table,.ft-data-table)[data-stacked] > tbody > tr{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--sp3);padding:var(--sp4) 0;min-width:0}',
  ':is(.ft-md-table,.ft-data-table)[data-stacked] > tbody > tr + tr{border-top:var(--hairline) solid var(--line2)}',
  ':is(.ft-md-table,.ft-data-table)[data-stacked] > tbody > tr > td{display:grid;grid-template-columns:minmax(0,1fr);gap:var(--optical-inset);padding:0;border:0;min-width:0;text-align:left;white-space:normal}',
  ':is(.ft-md-table,.ft-data-table)[data-stacked] > tbody > tr > td[data-row-heading]{display:block;font:var(--f-label);color:var(--fg)}',
  '.ft-cell-label{font:var(--f-section);color:var(--fg2);min-width:0;overflow-wrap:break-word;hyphens:none}',
  '.ft-cell-value{min-width:0;overflow-wrap:break-word;hyphens:none}',
].join('\n');

/** Wrap presentational body HTML with the real `:root` tokens and scoped `<style class="align52-window-tokens">` for the closed frame. */
function wrapPageWithTokens(
  rootCss: string,
  formClass: string,
  formCss: string,
  body: string,
): string {
  const safeCss = `${rootCss}\n${FRAME_RESET_CSS}\n${formCss}`.replaceAll('</style', '<\\/style');
  return `<style class="align52-window-tokens">${safeCss}</style><article class="ft-page ${formClass}">${body}</article>`;
}

/** Async helper wrapping body HTML using Align52's real token files. */
export async function wrapPage(formClass: string, formCss: string, body: string): Promise<string> {
  const { rootCss } = await getTokens();
  return wrapPageWithTokens(rootCss, formClass, formCss, body);
}
