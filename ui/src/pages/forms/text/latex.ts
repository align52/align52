// LaTeX formula renderer backed by lazy-loaded mathjax-full (SVG output with fontCache: 'none').
// Every glyph is emitted as an inline SVG <path>, so zero web fonts or @font-face rules are needed
// under the closed frame's `default-src 'none'` CSP and zero <use> references are dropped by paint().
// Only safe TeX packages are registered (no \href, \url, \require, \html, \class, or \style).

import { renderFormEmpty, renderFormError } from './sanitize.ts';
import {
  cleanTitle,
  createPieceIdAllocator,
  decodeUtf8,
  escapeHtml,
  slug,
  uniquePieces,
} from './slug.ts';
import { normalizeSvg, parseSvgRoot } from './svg-normalize.ts';
import { wrapPage } from './tokens.ts';
import type { ContentSign, FormOutput } from './types.ts';

export const LATEX_EXTENSIONS = ['tex', 'latex', 'math'] as const;

const LATEX_ENV_START =
  /^\\begin\{(?:equation|align|aligned|gather|gathered|multline|cases|pmatrix|bmatrix|vmatrix|matrix|array|split)\*?\}/;

export const LATEX_SIGNS: readonly ContentSign[] = [
  {
    description: 'Display math delimiter ($$ or \\[)',
    test: (text) => {
      const s = stripLatexComments(text).trim();
      return (s.startsWith('$$') && s.includes('$$', 2)) || (s.startsWith('\\[') && s.includes('\\]'));
    },
  },
  {
    description: 'LaTeX math environment or document preamble',
    test: (text) => {
      const s = stripLatexComments(text).trim();
      return /^\\documentclass\b/.test(s) || LATEX_ENV_START.test(s);
    },
  },
  {
    description: 'Leading LaTeX math command (\\frac, \\int, \\sum, \\displaystyle)',
    test: (text) => {
      const s = stripLatexComments(text).trim();
      return /^\\(?:frac|dfrac|int|iint|oint|sum|prod|lim|sqrt|displaystyle)\b/.test(s);
    },
  },
];

const LATEX_CSS = [
  '.ft-latex{display:grid;gap:0;align-content:start;width:100%;max-width:calc(var(--sheet-l) + 2 * var(--sp6));margin-inline:auto}',
  '@media (max-width:760px){.ft-latex{max-width:none}}',
  '.ft-math-row{padding:var(--sp5) var(--sp4);border-top:var(--hairline) solid var(--line);overflow-x:auto;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}',
  '.ft-math-row:last-child{border-bottom:var(--hairline) solid var(--line)}',
  '.ft-math-row-single{padding:var(--sp6) var(--sp4);border-top:var(--hairline) solid var(--line);border-bottom:var(--hairline) solid var(--line);overflow-x:auto;scrollbar-width:thin;scrollbar-color:var(--line2) transparent}',
  '.ft-math-display{display:flex;justify-content:center;min-width:max-content;font:var(--f-thought);line-height:1;color:var(--fg)}',
  '.ft-math-display svg{display:block;flex:none;color:var(--fg)}',
  '.ft-math-heading{margin:var(--sp6) 0 var(--sp2);font:var(--f-title);color:var(--fg);overflow-wrap:break-word;text-wrap:pretty}',
  '.ft-math-heading.ft-math-sub{font:var(--f-label);margin-top:var(--sp5)}',
  '.ft-math-heading:first-child{margin-top:0}',
  '.ft-math-prose{margin:0;padding:var(--sp3) 0;font:var(--f-text);line-height:1.58;color:var(--fg2);overflow-wrap:break-word;text-wrap:pretty}',
  '.ft-math-inline{display:inline;font-size:1.08em;color:var(--fg)}',
  '.ft-math-inline svg{display:inline-block;color:var(--fg)}',
  '@media (max-width:560px){.ft-math-display{font:var(--f-question);line-height:1}.ft-math-row{padding:var(--sp4) var(--sp2)}.ft-math-row-single{padding:var(--sp5) var(--sp2)}}',
].join('\n');

interface MathJaxEngine {
  convert: (tex: string, display: boolean) => string;
}

let cachedEngine: Promise<() => MathJaxEngine> | undefined;

async function loadMathJax(): Promise<MathJaxEngine> {
  if (!cachedEngine) {
    cachedEngine = (async () => {
      const [
        { mathjax },
        { TeX },
        { SVG },
        { liteAdaptor },
        { RegisterHTMLHandler },
        // Register only pure math packages — omit html/action/require/autoload so untrusted TeX
        // cannot emit links, inject raw attributes/styles, or dynamically load modules.
      ] = await Promise.all([
        import('mathjax-full/js/mathjax.js'),
        import('mathjax-full/js/input/tex.js'),
        import('mathjax-full/js/output/svg.js'),
        import('mathjax-full/js/adaptors/liteAdaptor.js'),
        import('mathjax-full/js/handlers/html.js'),
        import('mathjax-full/js/input/tex/base/BaseConfiguration.js'),
        import('mathjax-full/js/input/tex/ams/AmsConfiguration.js'),
        import('mathjax-full/js/input/tex/newcommand/NewcommandConfiguration.js'),
        import('mathjax-full/js/input/tex/boldsymbol/BoldsymbolConfiguration.js'),
        import('mathjax-full/js/input/tex/textmacros/TextMacrosConfiguration.js'),
        import('mathjax-full/js/input/tex/cancel/CancelConfiguration.js'),
        import('mathjax-full/js/input/tex/mathtools/MathtoolsConfiguration.js'),
        import('mathjax-full/js/input/tex/braket/BraketConfiguration.js'),
        import('mathjax-full/js/input/tex/unicode/UnicodeConfiguration.js'),
      ]);

      const adaptor = liteAdaptor();
      RegisterHTMLHandler(adaptor);

      return () => {
        const texInput = new TeX({
          packages: [
            'base',
            'ams',
            'newcommand',
            'boldsymbol',
            'textmacros',
            'cancel',
            'mathtools',
            'braket',
            'unicode',
          ],
          maxMacros: 1000,
          maxBuffer: 16 * 1024,
          formatError(_jax: unknown, err: { message?: string }) {
            throw new Error(err?.message || 'Invalid LaTeX expression.');
          },
        });
        const svgOutput = new SVG({ fontCache: 'none' });
        const doc = mathjax.document('', { InputJax: texInput, OutputJax: svgOutput });

        return {
          convert(expr: string, display: boolean): string {
            const node = doc.convert(expr, { display });
            return adaptor.innerHTML(node);
          },
        };
      };
    })();
  }
  return (await cachedEngine)();
}


async function mathSvg(raw: string, options: Parameters<typeof normalizeSvg>[1]) {
  const root = await parseSvgRoot(raw);
  if (!root) throw new Error('The formula did not produce an SVG drawing.');
  return normalizeSvg(root, options);
}

/** Remove unescaped `% ...` LaTeX comments while preserving `\%`. */
function stripLatexComments(source: string): string {
  return source
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      for (let i = 0; i < line.length; i++) {
        if (line[i] === '\\') {
          i++;
          continue;
        }
        if (line[i] === '%') return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
}

/** Extract body inside `\begin{document}...\end{document}` when a full `.tex` wrapper is passed. */
function unwrapDocument(source: string): { body: string; title?: string } {
  const titleMatch = /\\title\{([^{}]+)\}/.exec(source);
  const title = titleMatch ? cleanTitle(titleMatch[1]!) : undefined;
  const docMatch = /\\begin\{document\}([\s\S]*?)\\end\{document\}/.exec(source);
  const body = docMatch ? docMatch[1]!.replace(/\\maketitle\b/g, '') : source;
  return { body, ...(title ? { title } : {}) };
}

type LatexSegment =
  | { kind: 'heading'; level: 2 | 3; text: string }
  | { kind: 'display'; tex: string }
  | { kind: 'prose'; text: string };

/** Split a bare-formula input on blank lines outside `\begin{...}...\end{...}` environments. */
function splitBareEquations(body: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let envDepth = 0;

  for (const line of body.split('\n')) {
    const begins = line.match(/\\begin\{[^}]+\}/g)?.length ?? 0;
    const ends = line.match(/\\end\{[^}]+\}/g)?.length ?? 0;
    if (!line.trim() && envDepth === 0) {
      if (current.length) {
        blocks.push(current.join('\n').trim());
        current = [];
      }
    } else {
      current.push(line);
      envDepth = Math.max(0, envDepth + begins - ends);
    }
  }
  if (current.length) blocks.push(current.join('\n').trim());
  return blocks.filter(Boolean);
}

/** Parse either a bare formula sheet or a delimited document with `$$...$$`, `\[...\]`, and sections. */
function parseLatexBody(raw: string): LatexSegment[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];

  const hasDelimiters =
    trimmed.includes('$$') ||
    trimmed.includes('\\[') ||
    /\\(?:sub)?section\*?\{/.test(trimmed);

  if (!hasDelimiters) {
    // Strip optional outer \( ... \).
    const single =
      trimmed.startsWith('\\(') && trimmed.endsWith('\\)')
        ? trimmed.slice(2, -2).trim()
        : trimmed;
    return splitBareEquations(single).map((tex) => ({ kind: 'display', tex }));
  }

  const segments: LatexSegment[] = [];
  const tokenRe =
    /\$\$([\s\S]*?)\$\$|\\\[([\s\S]*?)\\\]|(\\begin\{(equation\*?|align\*?|gather\*?|multline\*?)\}[\s\S]*?\\end\{\4\})|\\(sub)?section\*?\{([^{}]+)\}/g;
  let last = 0;
  let match: RegExpExecArray | null;

  const pushProse = (chunk: string) => {
    for (const para of chunk.split(/\n{2,}/)) {
      const cleaned = para.trim();
      if (cleaned) segments.push({ kind: 'prose', text: cleaned });
    }
  };

  while ((match = tokenRe.exec(trimmed)) !== null) {
    if (match.index > last) pushProse(trimmed.slice(last, match.index));
    if (match[1] !== undefined) {
      const tex = match[1].trim();
      if (tex) segments.push({ kind: 'display', tex });
    } else if (match[2] !== undefined) {
      const tex = match[2].trim();
      if (tex) segments.push({ kind: 'display', tex });
    } else if (match[3] !== undefined) {
      const tex = match[3].trim();
      if (tex) segments.push({ kind: 'display', tex });
    } else if (match[6] !== undefined) {
      const text = cleanTitle(match[6]);
      if (text) segments.push({ kind: 'heading', level: match[5] ? 3 : 2, text });
    }
    last = match.index + match[0].length;
  }
  if (last < trimmed.length) pushProse(trimmed.slice(last));
  return segments;
}

/** Render inline `$...$` and `\(...\)` expressions inside a LaTeX prose paragraph. */
async function renderProseWithInlineMath(
  text: string,
  engine: MathJaxEngine,
  nextSvgId: () => string,
): Promise<string> {
  const inlineRe = /(?<!\\)\$([^$\n]+?)(?<!\\)\$|\\\(([\s\S]*?)\\\)/g;
  let out = '';
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = inlineRe.exec(text)) !== null) {
    if (match.index > last) out += escapeHtml(text.slice(last, match.index));
    const expr = (match[1] ?? match[2] ?? '').trim();
    if (expr) {
      const rawSvg = engine.convert(expr, false);
      const svg = await mathSvg(rawSvg, { idPrefix: nextSvgId(), ariaLabel: expr });
      out += `<span class="ft-math-inline">${svg}</span>`;
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out += escapeHtml(text.slice(last));
  return `<p class="ft-math-prose">${out}</p>`;
}

/** Render LaTeX formula bytes into still SVG-backed presentational markup (lazy-loads mathjax-full). */
export async function renderLatexDetailed(bytes: Uint8Array, file = 'LaTeX formula'): Promise<FormOutput> {
  const source = decodeUtf8(bytes);
  const stripped = stripLatexComments(source);
  const { body, title: docTitle } = unwrapDocument(stripped);
  const segments = parseLatexBody(body);

  if (segments.length === 0) {
    return { markup: await renderFormEmpty('LaTeX formula'), pieces: [] };
  }

  let engine: MathJaxEngine;
  try {
    engine = await loadMathJax();
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Unable to load LaTeX renderer.';
    return { markup: await renderFormError(file, reason, source), pieces: [], error: reason };
  }

  const nextPieceId = createPieceIdAllocator();
  let svgCounter = 0;
  const nextSvgId = () => `mjx-${++svgCounter}`;
  const headingRaw: string[] = [];
  const parts: string[] = [];
  const isSingleDisplay = segments.length === 1 && segments[0]!.kind === 'display';

  let offset = 0, line = 1;
  try {
    for (const seg of segments) {
      const part = seg.kind === 'display' ? seg.tex : seg.text;
      const at = source.indexOf(part, offset);
      if (at >= 0) { line = source.slice(0, at).split(/\r\n?|\n/).length; offset = at + part.length; }
      if (seg.kind === 'heading') {
        const piece = slug(seg.text);
        const id = nextPieceId(piece);
        headingRaw.push(seg.text);
        const cls = seg.level === 3 ? 'ft-math-heading ft-math-sub' : 'ft-math-heading';
        parts.push(
          `<h${seg.level} id="${escapeHtml(id)}" data-piece="${escapeHtml(piece)}" class="${cls}">${escapeHtml(seg.text)}</h${seg.level}>`,
        );
      } else if (seg.kind === 'display') {
        const rawSvg = engine.convert(seg.tex, true);
        const svg = await mathSvg(rawSvg, {
          idPrefix: nextSvgId(),
          ariaLabel: cleanTitle(seg.tex),
        });
        const rowCls = isSingleDisplay ? 'ft-math-row-single' : 'ft-math-row';
        parts.push(`<div class="${rowCls}"><div class="ft-math-display">${svg}</div></div>`);
      } else {
        parts.push(await renderProseWithInlineMath(seg.text, engine, nextSvgId));
      }
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Invalid LaTeX syntax.';
    return {
      markup: await renderFormError(
        `${file}, line ${line}`,
        reason,
        source,
      ),
      pieces: uniquePieces(headingRaw),
      error: reason,
    };
  }

  const firstTitle = docTitle ?? headingRaw[0];
  const markup = await wrapPage('ft-latex', LATEX_CSS, parts.join(''));
  return {
    markup,
    pieces: uniquePieces(headingRaw),
    ...(firstTitle ? { title: firstTitle } : {}),
  };
}
