import { renderVector, vectorStill } from './diagram.ts';
import { getTokens } from './tokens.ts';
import type { PageInput } from './types.ts';

const SCHEMA = /\/schema\/vega-lite\/v\d+(?:\.\d+)*\.json$/i;
const SPEC_LAYOUTS = ['mark', 'layer', 'facet', 'repeat', 'concat', 'hconcat', 'vconcat'];
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isChart = (value: unknown) => isRecord(value) && SPEC_LAYOUTS.some((key) => Object.hasOwn(value, key));

export function isVegaLite(source: string) {
  if (!/^\s*\{/.test(source)) return false;
  try {
    const spec: unknown = JSON.parse(source);
    return isChart(spec) && isRecord(spec) &&
      (typeof spec.$schema === 'string' ? SCHEMA.test(spec.$schema) : Object.hasOwn(spec, 'data'));
  } catch {
    return false;
  }
}

// The chart runs headlessly in trusted code. Validate the compiled runtime
// structure (including nested views), and deny all loads at the runtime boundary.
function checkRuntime(value: unknown) {
  if (!isRecord(value)) return;
  for (const data of Array.isArray(value.data) ? value.data : []) {
    if (isRecord(data) && Object.hasOwn(data, 'url')) throw new Error('Use inline chart data instead of a data URL.');
    if (isRecord(data) && Array.isArray(data.transform) && data.transform.some((transform: unknown) =>
      isRecord(transform) && ['sample', 'force'].includes(String(transform.type)))) {
      throw new Error('Supply fixed inline values in place of random samples or force layouts.');
    }
  }
  for (const mark of Array.isArray(value.marks) ? value.marks : []) {
    if (!isRecord(mark)) continue;
    if (mark.type === 'image') throw new Error('Still charts use vector marks. Remove the image mark.');
    checkRuntime(mark);
  }
}

function checkKeys(spec: unknown) {
  if (Array.isArray(spec)) {
    spec.forEach(checkKeys);
  } else if (isRecord(spec)) {
    for (const [key, child] of Object.entries(spec)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        throw new Error('Chart keys cannot name JavaScript prototype properties.');
      }
      checkKeys(child);
    }
  }
}

function checkExpressions(value: unknown) {
  if (Array.isArray(value)) {
    value.forEach(checkExpressions);
  } else if (isRecord(value)) {
    // Vega's AST separates expression calls from ordinary labels or data values.
    if (value.type === 'CallExpression' && isRecord(value.callee) &&
      /^(?:now|random|sampleNormal|sampleLogNormal|sampleUniform)$/.test(String(value.callee.name))) {
      throw new Error('Use fixed values in place of random or clock expressions.');
    }
    for (const [key, child] of Object.entries(value)) {
      if (key !== 'value' && key !== 'values') checkExpressions(child);
    }
  }
}

export function renderVegaLite(input: PageInput) {
  return renderVector(input, 'Vega-Lite chart', async (source) => {
    const spec: unknown = JSON.parse(source);
    if (!isChart(spec) || !isRecord(spec)) throw new Error('Expected a Vega-Lite mark or composed view.');
    checkKeys(spec);
    const [{ compile }, { parse, View, logger, Error: errorLevel }, { expressionInterpreter }, { palette, resolve }] = await Promise.all([
      import('vega-lite'),
      import('vega'),
      import('vega-interpreter'),
      getTokens(),
    ]);
    const font = palette.uiFont;
    const mark = { color: palette.ice };
    const userConfig = isRecord(spec.config) ? spec.config : {};
    const configOf = (key: string) => isRecord(userConfig[key]) ? userConfig[key] : {};
    const muted = { labelColor: 'var(--fg2)', titleColor: 'var(--fg)', labelFont: font, titleFont: font };
    const { spec: compiled } = compile({
      ...spec,
      background: 'transparent',
      config: {
        ...userConfig,
        view: { continuousWidth: 320, ...configOf('view'), stroke: null },
        font,
        axis: { ...configOf('axis'), ...muted, domainColor: 'var(--draw-tie)', tickColor: 'var(--draw-tie)', gridColor: 'var(--line2)' },
        legend: { ...configOf('legend'), ...muted },
        header: { ...configOf('header'), ...muted },
        title: { ...configOf('title'), color: 'var(--fg)', subtitleColor: 'var(--fg2)', font, subtitleFont: font },
        range: { ...configOf('range'), category: [...palette.series], ramp: [...palette.ramp], heatmap: [...palette.ramp] },
        mark: { ...configOf('mark'), ...mark },
      },
      padding: Number.parseFloat(resolve('--sp2')),
    } as Parameters<typeof compile>[0]);
    checkRuntime(compiled);
    compiled.config = {
      ...compiled.config,
      events: { view: false, timer: false, window: false, selector: false, container: false, globalCursor: false },
    };
    const runtime = parse(compiled, undefined, { ast: true });
    checkExpressions(runtime);
    const noLoad = async (): Promise<never> => { throw new Error('Still charts use inline data.'); };
    let issue: string | undefined;
    const viewLogger = logger(errorLevel);
    viewLogger.error = (...args) => { issue = args.map(String).join(' '); return viewLogger; };
    const view = new View(runtime, {
      renderer: 'none',
      logger: viewLogger,
      expr: expressionInterpreter,
      loader: { load: noLoad, sanitize: noLoad, http: noLoad, file: noLoad },
    });

    try {
      const raw = await view.toSVG();
      if (issue) throw new Error(issue);
      return await vectorStill(raw, { form: 'ft-chart', label: typeof spec.description === 'string' ? spec.description : 'Vega-Lite chart' });
    } finally {
      view.finalize();
    }
  });
}
