// Reduce in memory. Trace args may contain text or URLs and never go to disk.
const kinds = {
  RunTask: 'task',
  EvaluateScript: 'script',
  FunctionCall: 'script',
  RunMicrotasks: 'script',
  EventDispatch: 'script',
  TimerFire: 'script',
  FireAnimationFrame: 'script',
  'v8.compile': 'script',
  'v8.run': 'script',
  'V8.Execute': 'script',
  'V8.GC_MAJOR': 'script',
  'V8.GC_MINOR': 'script',
  UpdateLayoutTree: 'style',
  RecalculateStyles: 'style',
  Layout: 'layout',
  PrePaint: 'paint',
  Paint: 'paint',
  Layerize: 'paint',
  CompositeLayers: 'paint',
};
const round = (x) => Math.round(x * 1000) / 1000;
function summarize(events, a, b, tid, pid) {
  const sums = { script: 0, style: 0, layout: 0, paint: 0, other: 0 };
  let tasks = 0,
    layouts = 0,
    paints = 0,
    styles = 0,
    forced = 0,
    forcedMs = 0,
    decodes = 0,
    longest = 0,
    long = 0;
  let missed = 0,
    measured = 0;
  const stack = [];
  // Timeline scopes are nested. Attribute each interval to its innermost
  // category once. Use Chrome thread clock when available, never wall as CPU.
  let previous;
  function account(t, cpu) {
    if (previous && stack.length) {
      const dt = cpu - previous.cpu;
      const weight = Math.max(0, Math.min(t, b) - Math.max(previous.t, a)) / (t - previous.t || 1);
      const k = stack.at(-1).kind;
      if (dt > 0) sums[k === 'task' ? 'other' : k] += (dt * weight) / 1000;
    }
    previous = { t, cpu };
  }
  for (const e of events) {
    if (e.ts >= b) break;
    if (e.ts + e.dur <= a || e.pid !== pid) continue;
    if (e.name === 'Decode Image') {
      decodes++;
      continue;
    }
    if (e.tid !== tid || !kinds[e.name]) continue;
    while (stack.length && stack.at(-1).end <= e.ts) {
      const s = stack.at(-1);
      account(s.end, s.cpu);
      stack.pop();
    }

    const k = kinds[e.name];

    const inside = e.ts >= a;
    if (inside) {
      if (k === 'task') {
        tasks++;
        longest = Math.max(longest, e.dur / 1000);
        if (e.dur >= 50000) long++;
      }
      if (e.name === 'Paint') paints++;
      if (k === 'style') styles++;
      if (k === 'layout') {
        layouts++;
        if (stack.some((s) => s.kind === 'script')) {
          forced++;
          forcedMs += (e.tdur || 0) / 1000;
        }
      }
    }
    if (!Number.isFinite(e.tdur) || !Number.isFinite(e.tts)) {
      missed++;
      continue;
    }
    account(e.ts, e.tts);
    measured++;
    stack.push({ kind: k, end: e.ts + e.dur, cpu: e.tts + e.tdur });
  }
  while (stack.length) {
    const s = stack.at(-1);
    account(s.end, s.cpu);
    stack.pop();
  }
  const total = Object.values(sums).reduce((a, b) => a + b, 0);
  return {
    tasks,
    layouts,
    styles,
    paints,
    forced,
    forcedMs: round(forcedMs),
    decodes,
    long,
    longest: round(longest),
    missed,
    clock: measured ? 'thread' : 'none',
    ...Object.fromEntries(Object.entries({ ...sums, total }).map(([k, v]) => [k, round(v)])),
  };
}
async function trace(page, rate) {
  const cdp = await page.context().newCDPSession(page);
  if (rate > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  let events = [],
    markers = {},
    baseline;
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  cdp.on('Tracing.dataCollected', ({ value }) => {
    for (const e of value) {
      if (e.name.startsWith('bench.') || e.name.startsWith('fit.') || e.name.startsWith('png.'))
        markers[e.name.replace(/^bench\./, '')] = { ts: e.ts, tid: e.tid, pid: e.pid };
      if (e.ph === 'X' && e.dur && (kinds[e.name] || e.name === 'Decode Image')) {
        const { name, tid, pid, ts, tts, dur, tdur } = e;
        events.push({ name, tid, pid, ts, tts, dur, tdur });
      }
    }
  });
  return {
    async start() {
      events = [];
      markers = {};
      baseline = await metrics();
      await cdp.send('Tracing.start', {
        categories: '-*,devtools.timeline,blink.user_timing,toplevel,v8,disabled-by-default-devtools.timeline',
        transferMode: 'ReportEvents',
      });
    },
    async end(name) {
      const after = await metrics();
      const ended = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
      await cdp.send('Tracing.end');
      const info = await ended;
      if (info.dataLossOccurred) throw Error('trace overflow');
      const heap = await cdp.send('Runtime.getHeapUsage');
      const marks = Object.entries(markers)
        .filter(([k]) => k.startsWith(name + '.'))
        .sort((a, b) => a[1].ts - b[1].ts);
      const start = markers[name + '.start'],
        end = markers[name + '.end'];
      if (!start || !end) throw Error('missing trace marks ' + name);
      events.sort((a, b) => a.ts - b.ts || b.dur - a.dur);
      const range = (a, b) => summarize(events, a, b, start.tid, start.pid);
      const phases = {};
      for (let i = 1; i < marks.length; i++) phases[marks[i][0].split('.')[1]] = range(marks[i - 1][1].ts, marks[i][1].ts);
      const fits = Object.entries(markers)
        .filter(([k]) => k.startsWith('fit.' + name + '.') && k.endsWith('.in'))
        .map(([k, v]) => {
          const to = markers[k.slice(0, -2) + 'out'];
          return to ? range(v.ts, to.ts) : null;
        });
      const decodeTimes = events
        .filter((e) => e.pid === start.pid && e.name === 'Decode Image' && e.ts >= start.ts && e.ts < end.ts)
        .map((e) => round((e.ts + e.dur - start.ts) / 1000));
      const png = Object.entries(markers)
        .filter(([k]) => k.startsWith('png.') && k.endsWith('.in'))
        .map(([k, v]) => {
          const to = markers[k.slice(0, -2) + 'out'];
          return to ? range(v.ts, to.ts).total : 0;
        });
      return {
        fits,
        decodeTimes,
        pngCPU: round(png.reduce((a, b) => a + b, 0)),
        metrics: Object.fromEntries(
          Object.keys(after)
            .filter((k) => k.includes('Duration') || k === 'ThreadTime')
            .map((k) => [k, round((after[k] - baseline[k]) * 1000)]),
        ),
        heap: heap.usedSize,
        phases,
        ...range(start.ts, end.ts),
      };
    },
  };
}
module.exports = trace;
