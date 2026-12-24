// Read only numeric counters and local page ordinals. No board required.
const fs = require('node:fs');
const out = require('node:path').resolve(__dirname, '../../output/perf/results');
const groups = ['C', 'C4', 'W'],
  label = (r) => (r.engine === 'webkit' ? 'W' : r.rate === 4 ? 'C4' : 'C');
const files = fs.readdirSync(out).filter((f) => /^(chromium-[14]|webkit-1)-\d+\.json$/.test(f));
const runs = files.map((f) => JSON.parse(fs.readFileSync(out + '/' + f)));
const read = (g, k) =>
  runs
    .filter((r) => label(r) === g)
    .sort((a, b) => a.run - b.run)
    .map((r) => r.scenarios[k]);
const names = {
  cold: 'Cold Project tab',
  warm: 'Return to unchanged Project tab',
  second: 'Second real-size project',
  triple: 'Three times the board',
  ten: 'Ten times the board',
  pan: 'Pan across the board',
  zoom: 'Zoom from 30% to 140%',
  open: 'Open the first visible full tile',
  close: 'Close the page and return to Project',
  start: 'Window to usable terminal',
  switch: 'Sidebar switch with 30 folders',
  new: 'New session',
  statistics: 'Statistics',
  settings: 'Settings',
  terminal: '5 MB through the terminal',
  sessions: 'Six session changes per second',
  single: 'Control · one session changes',
  select: 'Control · select one tile',
  leave: 'Control · leave the board',
  idle: 'Control · unchanged board',
};
const boards = ['cold', 'warm', 'second', 'triple', 'ten', 'close'];
const sum = (a, f = (x) => x) => a.reduce((s, x) => s + f(x), 0);
const sorted = (a) => a.filter(Number.isFinite).sort((x, y) => x - y);
const med = (a) => {
  a = sorted(a);
  return a.length ? (a[Math.floor(a.length / 2)] + a[Math.floor((a.length - 1) / 2)]) / 2 : null;
};
const fmt = (n, d = 0) => (n == null ? '—' : Number(n.toFixed(d)).toLocaleString('en-US', { maximumFractionDigits: d }));
const span = (a, d = 0, range = false) => {
  a = sorted(a);
  if (!a.length) return '—';
  const base = fmt(med(a), d);
  return range ? base + ' [' + fmt(a[0], d) + '–' + fmt(a.at(-1), d) + ']' : base;
};
const table = (heads, rows) =>
  [
    '| ' + heads.join(' | ') + ' |',
    '|' + heads.map(() => '---').join('|') + '|',
    ...rows.map((r) => '| ' + r.join(' | ') + ' |'),
    '',
  ].join('\n');
const write = (file, lines) => fs.writeFileSync(out + '/' + file, lines.join('\n') + '\n');
const end = (v) => v.marks.end.counters;
const val = (v, n) => end(v)[n] || 0;
const content = (v) => v.calls.filter((c) => c.name === 'pages.content');
const inview = (v) => v.dom.tiles.filter((t) => !t.off);
function facts(v) {
  const tiles = v.dom.tiles,
    off = new Set(tiles.filter((t) => t.off).map((t) => t.id)),
    chunks = content(v);
  const pictures = tiles.flatMap((t) => t.pictures),
    largest = tiles.reduce((a, t) => (a.sub >= t.sub ? a : t), { sub: 0 });
  const largestCalls = chunks.filter((c) => c.tile === largest.id),
    outCalls = chunks.filter((c) => off.has(c.tile));
  const fits = v.fits.filter((x) => x.tile === largest.id),
    s = v.trace;
  let peak = 0;
  for (let i = 0; i < chunks.length; i++) peak = Math.max(peak, 1 + chunks.slice(0, i).filter((c) => c.done > chunks[i].at).length);
  return {
    calls: v.calls.length,
    tx: val(v, 'tx'),
    rx: val(v, 'rx'),
    framesIn: val(v, 'deliveries'),
    files: v.core.files,
    read: v.core.read,
    renders: val(v, 'renders'),
    created: val(v, 'nodes'),
    subCreated: val(v, 'frameNodes'),
    dom: v.dom.dom,
    sub: v.dom.subDOM,
    mounted: tiles.length,
    mini: tiles.filter((t) => t.mini).length,
    visible: inview(v).length,
    still: tiles.filter((t) => t.still).length,
    off: off.size,
    offStills: tiles.filter((t) => t.off && t.still).length,
    offNodes: v.dom.offDOM,
    offImages: sum(
      tiles.filter((t) => t.off),
      (t) => t.images,
    ),
    offDoc: v.dom.offSubDOM,
    offCalls: outCalls.length,
    offBytes: sum(outCalls, (c) => c.rx || 0),
    offFits: sum(
      v.fits.filter((f) => off.has(f.tile)),
      (f) => f.done - f.at,
    ),
    offCPU: s
      ? sum(
          s.fits.filter((f, i) => f && off.has(v.fits[i]?.tile)),
          (f) => f.total,
        )
      : null,
    images: v.dom.images,
    complete: v.dom.complete,
    svg: v.dom.svg,
    shadows: v.dom.shadows,
    filters: v.dom.filter,
    backdrops: v.dom.backdrop,
    blurs: v.dom.blur,
    largePictures: pictures.filter(([w, h, x, y]) => x && y && w > 2 * x && h > 2 * y).length,
    sourceMP: sum(pictures, ([w, h]) => w * h) / 1e6,
    targetMP: sum(pictures, ([, , w, h]) => w * h * 4) / 1e6,
    pages: chunks.length,
    peak,
    unique: new Set(chunks.map((c) => c.ordinal)).size,
    payload: sum(chunks, (c) => c.payload || 0),
    wire: sum(chunks, (c) => c.rx || 0),
    leadCalls: largestCalls.length,
    leadNodes: largest.sub,
    leadImages: largest.images || 0,
    leadBytes: sum(largestCalls, (c) => c.rx || 0),
    leadPayload: sum(largestCalls, (c) => c.payload || 0),
    leadFirst: largestCalls[0]?.at,
    leadLast: largestCalls.at(-1)?.done,
    leadFit: sum(fits, (f) => f.done - f.at),
    leadCPU: s
      ? sum(
          s.fits.filter((f, i) => f && v.fits[i]?.tile === largest.id),
          (f) => f.total,
        )
      : null,
    leadLayouts: s
      ? sum(
          s.fits.filter((f, i) => f && v.fits[i]?.tile === largest.id),
          (f) => f.layouts,
        )
      : null,
    fitCPU: s ? sum(s.fits, (f) => f?.total || 0) : null,
    fitLayouts: s ? sum(s.fits, (f) => f?.layouts || 0) : null,
    lastDecode: s?.decodeTimes.length ? Math.max(...s.decodeTimes) : undefined,
    lastContent: Math.max(0, ...chunks.map((c) => c.done || 0)),
    layouts: s?.layouts,
    paints: s?.paints,
    decodes: s?.decodes,
    forced: s?.forced,
    forcedMs: s?.forcedMs,
    script: s?.script,
    style: s?.style,
    layout: s?.layout,
    paint: s?.paint,
    other: s?.other,
    total: s?.total,
    thread: s?.metrics.ThreadTime,
    heap: s?.heap,
    long: s?.long,
    longest: s?.longest,
    user: v.core.user,
    sys: v.core.sys,
    load: v.load[0],
    first: v.marks.first?.at,
    visibleMs: v.marks.visible?.at,
    usable: v.marks.usable?.at,
    wall: v.marks.end.at,
    lastInput: v.marks.f24?.at,
    intervals: sum(
      Object.entries(end(v)).filter(([k]) => k.startsWith('interval.')),
      ([, x]) => x,
    ),
    ro: val(v, 'ResizeObserver'),
    io: val(v, 'IntersectionObserver'),
    mo: val(v, 'MutationObserver'),
  };
}
// The clock is quantized. Use byte positions to order tied calls relative
// to marks when the channel carried only RPCs during the whole scenario.
function callIndex(v, m) {
  const pos = v.marks[m].counters.tx || 0;
  if (sum(v.calls, (c) => c.tx) !== val(v, 'tx')) return v.calls.filter((c) => c.at < v.marks[m].at).length;
  let sent = 0,
    i = 0;
  for (const c of v.calls) {
    sent += c.tx;
    if (sent > pos) break;
    i++;
  }
  return i;
}
const section = [
  '# Window measurements',
  '',
  'C is Chromium at native speed, C4 uses the CDP 4× CPU throttle, and W is WebKit at native speed. Each cell is the median across fresh trials. Brackets give the full range. A dash means unavailable. Counts, CPU and wall times are ordered separately below each scenario. All times are milliseconds, all sizes bytes unless labeled. Load is the one-minute system load average.',
  '',
  'A call is an outbound RPC. Out and in include five-byte framing, streams, changes and credit. The synthetic session frames count only toward incoming bytes. Files count successful reads of nonempty file instances under the copied .align52 trees, including repeats. DOM counts include text nodes. Added counts cover connected top-document nodes observed for the first time and the first census of each loaded child document. The census includes both visible and offscreen documents. Pictures count HTML images, and decode events can recur for one image. SVG roots are counted separately. Render totals include Preact fragments.',
  '',
  'Chromium CPU uses thread timestamps from trace scopes on the renderer main thread, with nested scopes subtracted. Paint includes prepaint and layer updates. Other includes unclassified renderer tasks. Tiny events without thread timestamps still count, with CPU left to timed parents where available. Forced counts layouts nested in script, an upper bound on avoidable layout. Long tasks here count RunTask events ≥50 ms and worst gives the longest RunTask even when shorter. Heap is live plus uncollected JS bytes before the post-run census, without forced GC.',
  '',
  'First is the first positive viewport intersection of a preview. Visible requires every intersecting face to have its painted document and completed images, then two animation frames. It is a proxy for presentation. Last decode includes all renderer Decode Image events, including background raster work. End includes the 500 ms quiet check on board loads. For short actions use the usable mark where present. End includes an observation tail. Motion uses the 24th step plus a separate tail.',
  '',
];
const components = [
  '# Preact render counts',
  '',
  'Medians by scenario and component, including zero on trials without a render. Short identifiers are remaining production names. Counts include fragments and context wrappers.',
  '',
];
const phases = [
  '# Load intervals',
  '',
  'Each interval starts at the preceding mark. First starts at the action. Counts are deltas. An outgoing call belongs to the interval in which the request left. Incoming bytes are counted when delivered. CDP events count at their start and CPU is apportioned at interval boundaries.',
  '',
];
const frames = [
  '# Gesture steps',
  '',
  'Each row follows one 16 ms logical advance. The renderer gets a paint opportunity before the next advance. Intersection callbacks may lag a frame. CPU and counts use the interval between consecutive input marks. Tail includes work that arrived after step 24.',
  '',
];
const summary = {};
function renderCount(v, key) {
  return val(v, 'r.' + key);
}
for (const [k, title] of Object.entries(names)) {
  const sets = groups.map((g) => [g, read(g, k)]).filter(([, a]) => a.length && a.every(Boolean));
  if (!sets.length) continue;
  const rows = sets.map(([g, a]) => [g, a.map(facts)]);
  summary[k] = Object.fromEntries(
    rows.map(([g, a]) => [g, Object.fromEntries(Object.keys(a[0]).map((key) => [key, med(a.map((r) => r[key]))]))]),
  );
  const grid = (cols, labels, spreads = [], digits = 0) =>
    table(
      ['Run', ...labels],
      rows.map(([g, a]) => [
        g,
        ...cols.map((c) =>
          span(
            a.map((r) => r[c]),
            digits,
            spreads.includes(c),
          ),
        ),
      ]),
    );
  section.push(
    '## ' + title,
    '',
    grid(
      ['calls', 'tx', 'rx', 'files', 'read', 'renders', 'created', 'subCreated', 'dom', 'sub'],
      ['RPC', 'Out', 'In', 'Files', 'Read', 'Renders', 'Added', 'Added in frames', 'DOM', 'Child DOM'],
      ['calls', 'files'],
    ),
  );
  if (boards.includes(k) || ['select', 'pan', 'zoom'].includes(k))
    section.push(
      grid(
        ['mounted', 'mini', 'visible', 'still', 'off', 'offStills', 'offImages', 'offNodes', 'offDoc', 'offCalls', 'offBytes'],
        [
          'Faces',
          'Mini',
          'In view',
          'Stills',
          'Outside',
          'Outside stills',
          'Outside images',
          'Outside DOM',
          'Outside child DOM',
          'Outside RPC',
          'Outside replies',
        ],
      ),
    );
  section.push(
    table(
      [
        'Run',
        'Canvas',
        'Tile',
        'Thumbnail',
        'Workspace',
        'Session',
        'Frames added',
        'Images added',
        'Images ready',
        'SVG',
        'Decodes',
        'Layouts',
        'Forced',
        'Paints',
        '≥50 ms',
        'Worst ms',
        'Heap MB',
      ],
      sets.map(([g, a]) => [
        g,
        ...['PageCanvas', 'Tile', 'Thumbnail', 'Workspace', 'Session'].map((key) => fmt(med(a.map((r) => renderCount(r, key))))),
        ...[
          (r) => val(r, 'frames'),
          (r) => val(r, 'images') + val(r, 'frameImages'),
          (r) => r.dom.complete,
          (r) => r.dom.svg,
          (r) => r.trace?.decodes,
          (r) => r.trace?.layouts,
          (r) => r.trace?.forced,
          (r) => r.trace?.paints,
          (r) => r.trace?.long,
          (r) => r.trace?.longest,
          (r) => r.trace?.heap / 1e6,
        ].map((fn, i) => span(a.map(fn), i >= 9 ? 1 : 0)),
      ]),
    ),
  );
  section.push(
    grid(
      ['script', 'style', 'layout', 'paint', 'other', 'total', 'user', 'sys'],
      ['Script', 'Style', 'Layout', 'Paint', 'Other', 'Main CPU', 'Core user', 'Core sys'],
      [],
      2,
    ),
  );
  const keys = ['first', 'visibleMs', 'lastDecode', 'usable', 'lastInput', 'wall', 'load'].filter((key) =>
    rows.some(([, a]) => a.some((v) => Number.isFinite(v[key]))),
  );
  section.push(
    table(
      [
        'Run',
        'n',
        ...keys.map(
          (key) =>
            ({
              first: 'First',
              visibleMs: 'Visible',
              lastDecode: 'Last decode',
              usable: 'Usable',
              lastInput: 'Step 24',
              wall: 'End',
              load: 'Load',
            })[key],
        ),
      ],
      rows.map(([g, a]) => [
        g,
        a.length,
        ...keys.map((key) =>
          span(
            a.map((v) => v[key]),
            key === 'load' ? 2 : 1,
            true,
          ),
        ),
      ]),
    ),
  );
  const keysR = [...new Set(sets.flatMap(([, a]) => a.flatMap((v) => Object.keys(end(v)).filter((n) => n.startsWith('r.')))))].sort();
  components.push(
    '## ' + title,
    '',
    table(
      ['Name', ...sets.map(([g]) => g)],
      keysR.map((n) => [n.slice(2), ...sets.map(([, a]) => span(a.map((v) => val(v, n))))]),
    ),
  );
  if (boards.includes(k)) {
    phases.push('## ' + title, '');
    components.push(
      '### Render counts by load interval',
      '',
      table(
        ['Component', ...sets.flatMap(([g]) => ['first', 'visible', 'end'].map((m) => g + ' to ' + m))],
        keysR.map((key) => [
          key.slice(2),
          ...sets.flatMap(([, a]) =>
            ['first', 'visible', 'end'].map((m, i) =>
              span(a.map((v) => (v.marks[m].counters[key] || 0) - (v.marks[['start', 'first', 'visible'][i]].counters[key] || 0))),
            ),
          ),
        ]),
      ),
    );
    for (const [g, a] of sets) {
      const byStep = ['first', 'visible', 'end'].map((m, i) => {
        const from = ['start', 'first', 'visible'][i];
        const diff = (v, key) => (v.marks[m].counters[key] || 0) - (v.marks[from].counters[key] || 0);
        const cols = [
          (v) => callIndex(v, m) - callIndex(v, from),
          ...['tx', 'rx'].map((key) => (v) => diff(v, key)),
          (v) => v.corePhases[m].files,
          ...[
            'tiles',
            'minis',
            'frames',
            'frameImages',
            'nodes',
            'frameNodes',
            'renders',
            'r.PageCanvas',
            'r.Tile',
            'r.Thumbnail',
          ].map((key) => (v) => diff(v, key)),
          ...['layouts', 'paints', 'decodes', 'long', 'longest', 'script', 'style', 'layout', 'paint', 'other'].map(
            (key) => (v) => v.trace?.phases[m]?.[key],
          ),
          (v) => v.corePhases[m].user,
          (v) => v.corePhases[m].sys,
          (v) => v.marks[m].at - v.marks[from].at,
        ];
        return [g, m, ...cols.map((fn, j) => span(a.map(fn), j >= 18 ? 1 : 0, j === 26))];
      });
      phases.push(
        table(
          [
            'Run',
            'To',
            'RPC',
            'Out',
            'In',
            'Files',
            'Tiles',
            'Minis',
            'Frames',
            'Images',
            'DOM+',
            'Child+',
            'Renders',
            'Canvas',
            'Tile',
            'Thumbnail',
            'Layouts',
            'Paints',
            'Decodes',
            'Long',
            'Worst',
            'Script',
            'Style',
            'Layout',
            'Paint',
            'Other',
            'User',
            'Sys',
            'Elapsed',
          ],
          byStep,
        ),
      );
    }
  }
  if (k === 'pan' || k === 'zoom')
    for (const [g, a] of sets) {
      const cells = Array.from({ length: 25 }, (_, i) => {
        const m = i === 24 ? 'end' : 'f' + (i + 1),
          prev = i ? 'f' + i : 'start';
        const cols = [
          (v) => v.frames[i]?.z,
          (v) => v.frames[i]?.inView,
          (v) => v.frames[i]?.frames,
          (v) => v.frames[i]?.outside,
          ...['tx', 'rx', 'renders', 'frames', 'frameNodes'].map(
            (key) => (v) => (v.marks[m].counters[key] || 0) - (v.marks[prev].counters[key] || 0),
          ),
          ...['layouts', 'paints', 'decodes', 'script', 'style', 'layout', 'paint', 'other', 'total'].map(
            (key) => (v) => v.trace?.phases[m]?.[key],
          ),
          (v) => v.marks[m].at - v.marks[prev].at,
        ];
        return [i === 24 ? 'Tail' : i + 1, ...cols.map((fn, j) => span(a.map(fn), j === 0 || j >= 12 ? 2 : 0, j === 18))];
      });
      frames.push(
        '## ' + title + ' · ' + g,
        '',
        table(
          [
            'Step',
            'Scale',
            'In view',
            'Frames',
            'Outside',
            'Out',
            'In',
            'Renders',
            'Frames+',
            'Child DOM+',
            'Layouts',
            'Paints',
            'Decodes',
            'Script',
            'Style',
            'Layout',
            'Paint',
            'Other',
            'Total',
            'Elapsed',
          ],
          cells,
        ),
      );
    }
}
write('measurements.md', section);
write('renders.md', components);
write('phases.md', phases);
write('gestures.md', frames);
fs.writeFileSync(out + '/medians.json', JSON.stringify(summary, null, 2) + '\n');
console.log(groups.map((g) => [g, read(g, 'cold').length]));

const details = [
  '# RPC order, overlap and duplicate reads',
  '',
  'Each run starts its own anonymous numbering. The [request log](requests.csv) gives every call in send order, including start, completion and framed bytes. Request numbers match across scenarios of the same window when method and serialized arguments match. A blank completion can be a parked subscription. A replacement pages.list releases the previous watch, so the first reply seen after a switch may be a cancellation. A watch counts as one request and no speculative response bytes.',
  '',
  'The terminal workspace subscribes before the first Project click. Layout changes write put. The board receives the shared snapshot, then its intersection callback queues reads. Four promise chains serve content. Each chain waits for the entire preceding page, including its companions. Within a file, every nonzero offset follows the previous reply. Companions start after parsing the primary file. Chains run concurrently, and there is no request for a pre-sized bitmap.',
  '',
];
const csv = [
  'engine,trial,scenario,sendOrder,method,requestNumber,tileNumber,assetNumber,offset,since,cursor,sentMs,replyMs,outBytes,inBytes,payloadBytes,pages,error',
];
const stable = fs
  .readdirSync(out)
  .filter((f) => /^settle-.*-\d+.json$/.test(f))
  .map((f) => JSON.parse(fs.readFileSync(out + '/' + f)));
for (const run of [...runs, ...stable]) {
  const cases = stable.includes(run) ? { settled: run.scenarios.cold } : run.scenarios;
  for (const [k, v] of Object.entries(cases)) {
    v.calls.forEach((c, i) =>
      csv.push(
        [
          label(run),
          run.run,
          k,
          i + 1,
          c.name,
          c.ordinal,
          c.tile,
          c.asset,
          c.offset,
          +!!c.watch,
          +!!c.cursor,
          c.at.toFixed(3),
          c.done?.toFixed(3),
          c.tx,
          c.rx,
          c.payload,
          c.pages,
          c.error,
        ].join(','),
      ),
    );
  }
}
write('requests.csv', csv);
for (const g of groups) {
  const a = read(g, 'cold');
  if (!a.length) continue;
  const per = a.map((v) =>
    v.dom.tiles
      .filter((t) => t.still)
      .map((t) => {
        const calls = content(v).filter((c) => c.tile === t.id);
        return {
          off: t.off,
          dom: t.sub,
          imgs: t.images,
          n: calls.length,
          primary: calls.filter((c) => !c.asset).length,
          tx: sum(calls, (c) => c.tx),
          rx: sum(calls, (c) => c.rx),
          payload: sum(calls, (c) => c.payload),
          at: calls[0]?.at,
          done: calls.at(-1)?.done,
          fit: v.fits.find((f) => f.tile === t.id)?.done,
        };
      })
      .sort((x, y) => y.payload - x.payload),
  );
  details.push(
    '## Cold transfers · ' + g,
    '',
    table(
      [
        'By payload',
        'Outside',
        'Nodes',
        'Images',
        'Primary RPC',
        'All RPC',
        'Out',
        'In',
        'Payload',
        'First send',
        'Last reply',
        'Fitted',
      ],
      per[0].map((t, i) => [
        i + 1,
        t.off ? 'yes' : 'no',
        ...['dom', 'imgs', 'primary', 'n', 'tx', 'rx', 'payload', 'at', 'done', 'fit'].map((key, j) =>
          span(
            per.map((ts) => ts[i]?.[key]),
            j >= 7 ? 1 : 0,
            j >= 7,
          ),
        ),
      ]),
    ),
  );
  const scenarios = Object.keys(names).filter((k) => read(g, k).every(Boolean));
  details.push(
    '## Calls by scenario · ' + g,
    '',
    table(
      [
        'Scenario',
        'RPC in first-seen order and median frequency',
        'Peak content',
        'Content RPC',
        'Exact repeats within',
        'Also seen cold',
        'Content in',
        'Payload',
        'Deliveries',
      ],
      scenarios.map((k) => {
        const a = read(g, k),
          set = a.map(facts);
        const method = (c) => c.name + (c.watch ? ' watch' : c.cursor ? ' cursor' : '');
        const methods = [...new Set(a.flatMap((v) => v.calls.map(method)))];
        const same = a.map((v, i) => {
          const ids = new Set(content(read(g, 'cold')[i]).map((c) => c.ordinal));
          return content(v).filter((c) => ids.has(c.ordinal)).length;
        });
        return [
          k,
          methods
            .map(
              (m) =>
                m +
                ' × ' +
                span(
                  a.map((v) => v.calls.filter((c) => method(c) === m).length),
                  0,
                  true,
                ),
            )
            .join(' · ') || '—',
          span(set.map((x) => x.peak)),
          span(
            set.map((x) => x.pages),
            0,
            true,
          ),
          span(
            set.map((x) => x.pages - x.unique),
            0,
            true,
          ),
          k === 'cold' ? '—' : span(same, 0, true),
          span(set.map((x) => x.wire)),
          span(set.map((x) => x.payload)),
          span(set.map((x) => x.framesIn)),
        ];
      }),
    ),
  );
}
write('wire.md', details);

const overview = [
  '# Short survey',
  '',
  'Each row shows medians of the same seven runs. Main CPU, layout, paint and decode counts require Chromium. Wall uses the usable mark where present and otherwise the end mark. Brackets give the full range. CPU includes the observation tail. Load is the one-minute average.',
  '',
];
for (const g of groups) {
  const survey = ['start', 'switch', 'new', 'statistics', 'settings', 'terminal', 'sessions'];
  if (!survey.every((k) => summary[k]?.[g])) continue;
  overview.push(
    '## ' + g,
    '',
    table(
      [
        'Action',
        'RPC',
        'Out',
        'In',
        'Files',
        'Renders',
        'DOM',
        'Layouts',
        'Paints',
        'Decodes',
        'Main ms',
        'Core user',
        'Core sys',
        'Wall ms',
        'Load',
      ],
      survey.map((k) => {
        const v = summary[k][g],
          samples = read(g, k);
        return [
          names[k],
          ...['calls', 'tx', 'rx', 'files', 'renders', 'dom', 'layouts', 'paints', 'decodes', 'total', 'user', 'sys'].map((key, i) =>
            fmt(v[key], i < 9 ? 0 : 2),
          ),
          span(
            samples.map((x) => x.marks.usable?.at ?? x.marks.end.at),
            1,
            true,
          ),
          span(
            samples.map((x) => x.load[0]),
            2,
            true,
          ),
        ];
      }),
    ),
  );
}
write('survey.md', overview);
const diagnostics = [
  '# Cold load controls',
  '',
  'Raw keeps the socket’s normal read boundaries. Packet buffers one whole protocol frame before delivery. The packet run is a transport control. It does not reproduce local Tauri delivery, which reads up to 64 KiB at a time. Final images waits for the last observed src change in every visible iframe, complete images and two additional frame opportunities. Both modes observe native bitmap creation and PNG encoding, and check PNG chunks after timing. Legacy combine and tail show how many bytes the former reassembly strategy would copy with these boundaries. The delivery check measures actual bridge copies. CPU inside PNG encoding is estimated by intersecting the measured call intervals with thread-timed trace scopes.',
  '',
];
const idleRows = [];
const rows = [];
for (const mode of ['raw', 'packet'])
  for (const g of groups) {
    const rs = fs
      .readdirSync(out)
      .filter((f) => f.startsWith(mode + '-') && f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(out + '/' + f)))
      .filter((r) => label(r) === g);
    if (!rs.length) continue;
    if (mode === 'raw') {
      const idle = rs.map((r) => r.scenarios.idle);
      const cols = [
        'calls',
        'rx',
        'renders',
        'intervals',
        'ro',
        'io',
        'mo',
        'layouts',
        'paints',
        'total',
        'user',
        'sys',
        'wall',
        'load',
      ];
      idleRows.push([
        g,
        idle.length,
        ...['timeouts', 'animationFrames'].map((k) =>
          span(
            idle.map((v) => val(v, k)),
            0,
            true,
          ),
        ),
        ...cols.map((k, i) =>
          span(
            idle.map((v) => facts(v)[k]),
            i >= 9 ? 2 : 0,
            true,
          ),
        ),
      ]);
    }
    const cols = [
      (r) => r.scenarios.cold.calls.length,
      (r) => val(r.scenarios.cold, 'rx'),
      (r) => r.traffic.deliveries,
      (r) => r.traffic.combine,
      (r) => r.traffic.tail,
      ...['bitmaps', 'staticPNG', 'animatedPNG', 'bitmapBytes', 'encodes', 'unique', 'pixels', 'pngURLBytes'].map(
        (k) => (r) => r.pictures[k],
      ),
      (r) => r.scenarios.cold.trace?.pngCPU,
      (r) => r.scenarios.cold.trace?.total,
      (r) => r.pictures.wall,
      (r) => r.pictures.last,
      (r) => r.scenarios.cold.marks.visible.at,
      (r) => r.pictures.finalVisible,
      (r) => r.scenarios.cold.marks.end.at,
      (r) => r.scenarios.cold.load[0],
    ];
    rows.push([g, mode, rs.length, ...cols.map((fn, i) => span(rs.map(fn), i >= 13 ? 2 : 0, i >= 15))]);
  }
if (rows.length) {
  diagnostics.push(
    table(
      [
        'Run',
        'Delivery',
        'n',
        'RPC',
        'In',
        'Messages',
        'Legacy combine B',
        'Legacy tail B',
        'Bitmaps',
        'Static PNG',
        'Animated PNG',
        'Source B',
        'Encodes',
        'Distinct',
        'Pixels',
        'PNG URL B',
        'Encode CPU',
        'Main CPU',
        'Encode elapsed',
        'Last encode',
        'Visible',
        'Final images',
        'End',
        'Load',
      ],
      rows,
    ),
  );
  diagnostics.push(
    '## Additional idle observation after cold load',
    '',
    'Callback counts cover top-window timers, animation frames, resize, intersection and mutation observers. The test clock and its DOM counter use retained native functions. Brackets give the full range.',
    '',
    table(
      [
        'Run',
        'n',
        'Timeout',
        'rAF',
        'RPC',
        'In',
        'Renders',
        'Interval',
        'RO',
        'IO',
        'MO',
        'Layouts',
        'Paints',
        'Main',
        'User',
        'Sys',
        'Elapsed',
        'Load',
      ],
      idleRows,
    ),
  );
  write('controls.md', diagnostics);
}

const evidence = [
  '# Cross-checks',
  '',
  'Every row is the median of per-trial values. Brackets give the full range. The page-open breakdown is descriptive. Smaller subgroups do not replace the seven-run scenario.',
  '',
  '## Page reads at open',
  '',
];
const openRows = [];
for (const g of groups) {
  const a = read(g, 'open').filter(Boolean);
  for (const count of [...new Set(a.map((v) => content(v).length))].sort((a, b) => a - b)) {
    const part = a.filter((v) => content(v).length === count);
    const fields = [
      (v) => content(v).length - new Set(content(v).map((c) => c.ordinal)).size,
      (v) => sum(content(v), (c) => c.rx),
      (v) => v.core.files,
      (v) => v.trace?.total,
      (v) => v.core.user,
      (v) => v.core.sys,
      (v) => v.marks.usable.at,
    ];
    openRows.push([g, part.length, count, ...fields.map((f, i) => span(part.map(f), i < 3 ? 0 : 1, i === 6))]);
  }
}
evidence.push(
  table(
    ['Run', 'Trials', 'Content RPC', 'Exact repeats', 'Reply B', 'Files', 'Main CPU', 'Core user', 'Core sys', 'Usable'],
    openRows,
  ),
  '## Dominant preview and layout',
  '',
  'Fit elapsed spans iframe load handlers. In-script layout is all layout nested in a script scope. The PNG and static-image experiment is in [controls](controls.md). The target estimate projects image boxes through the iframe transform at DPR 2, ignoring clipping. Larger means both source dimensions exceed their projected device dimensions.',
  '',
  table(
    [
      'Run',
      'Frames',
      'Images',
      'Larger',
      'MP source',
      'MP target',
      'Shadows',
      'Filters',
      'Blur',
      'Backdrop',
      'Layouts during fits',
      'In-script layout ms',
      'Dominant layouts',
      'Dominant fit ms',
      'Outside fit ms',
    ],
    groups
      .filter((g) => summary.cold?.[g])
      .map((g) => [
        g,
        ...[
          'still',
          'images',
          'largePictures',
          'sourceMP',
          'targetMP',
          'shadows',
          'filters',
          'blurs',
          'backdrops',
          'fitLayouts',
          'forcedMs',
          'leadLayouts',
          'leadFit',
          'offFits',
        ].map((k) =>
          span(
            read(g, 'cold').map((v) => facts(v)[k]),
            2,
            ['leadFit', 'offFits'].includes(k),
          ),
        ),
      ]),
  ),
);
const queue = [];
for (const g of groups)
  for (const k of ['second', 'triple', 'ten']) {
    const a = read(g, k).filter(Boolean);
    if (!a.length) continue;
    const lists = (v) => v.calls.filter((c) => c.name === 'pages.list' && !c.watch);
    const fields = [
      (v) => sum(lists(v), (c) => c.pages),
      (v) => sum(lists(v), (c) => c.rx),
      (v) => v.corePhases.first.files,
      (v) => v.corePhases.first.read,
      (v) => end(v)['r.Tile'],
      (v) => end(v)['r.Thumbnail'],
      (v) => v.marks.first.counters.renders,
      (v) => v.trace?.phases.first.total,
      (v) => v.corePhases.first.user,
      (v) => v.corePhases.first.sys,
      (v) => lists(v).at(-1).done,
      (v) => v.marks.first.at,
    ];
    queue.push([g, k, ...fields.map((f, i) => span(a.map(f), i < 7 ? 0 : 2, i >= 10))]);
  }
evidence.push(
  '## Switching boards',
  '',
  'List totals include the release read of the previous project. Last list is the completion of the last requested non-watch list or cursor. Files, bytes read, renders and CPU are through first intersection, except Tile and Thumbnail which span the full scenario.',
  '',
  table(
    [
      'Run',
      'Board',
      'List pages',
      'List B',
      'Files',
      'Read',
      'Tile',
      'Thumbnail',
      'Renders',
      'Main CPU',
      'Core user',
      'Core sys',
      'Last list',
      'First',
    ],
    queue,
  ),
);
const motionRows = [];
for (const k of ['pan', 'zoom'])
  for (const g of groups) {
    const a = read(g, k).filter(Boolean);
    if (!a.length) continue;
    const steps = (v) =>
      Object.entries(v.trace?.phases || {})
        .filter(([m]) => m.startsWith('f'))
        .map(([, s]) => s.total);
    const fields = [
      (v) => v.marks.f24.counters.renders || 0,
      (v) => val(v, 'renders') - (v.marks.f24.counters.renders || 0),
      (v) => v.marks.f24.counters.rx || 0,
      (v) => val(v, 'rx') - (v.marks.f24.counters.rx || 0),
      (v) => med(steps(v)),
      (v) => Math.max(...steps(v)),
      (v) => v.trace?.total - v.trace?.phases.end.total,
      (v) => v.trace?.phases.end.total,
      (v) => v.marks.f24.at,
      (v) => v.marks.end.at - v.marks.f24.at,
    ];
    motionRows.push([g, k, ...fields.map((f, i) => span(a.map(f), i >= 4 ? 2 : 0, i >= 8))]);
  }
evidence.push(
  '## Gesture work and tail',
  '',
  'Step and worst step are the median and maximum thread CPU across 24 logical advances within each run. Input and tail use the final advance as their boundary.',
  '',
  table(
    [
      'Run',
      'Gesture',
      'Renders',
      'Tail renders',
      'In',
      'Tail in',
      'Step',
      'Worst step',
      'Input CPU',
      'Tail CPU',
      'Input elapsed',
      'Tail elapsed',
    ],
    motionRows,
  ),
);
write('evidence.md', evidence);

if (stable.length) {
  const finalRows = [],
    imageRows = [],
    parts = [];
  for (const g of groups) {
    const rs = stable.filter((r) => label(r) === g);
    if (!rs.length) continue;
    const a = rs.map((r) => r.scenarios.cold);
    imageRows.push([
      g,
      ...[
        'checked',
        'bitmaps',
        'webp',
        'animatedWebp',
        'staticPNG',
        'animatedPNG',
        'gif',
        'avif',
        'encodes',
        'unique',
        'pixels',
        'bitmapBytes',
        'pngURLBytes',
      ].map((k) => span(rs.map((r) => r.pictures[k]))),
    ]);
    const cols = [
      (v) => v.calls.length,
      (v) => val(v, 'rx'),
      (v) => v.core.files,
      (v) => val(v, 'renders'),
      (v) => v.dom.subDOM,
      (v) => v.trace?.decodes,
      (v) => v.trace?.layouts,
      (v) => v.trace?.paints,
      (v) => v.trace?.long,
      (v) => v.trace?.longest,
      (v) => v.trace?.heap / 1e6,
      (v) => v.trace?.total,
      (v) => v.core.user,
      (v) => v.core.sys,
      (v) => v.marks.first.at,
      (v) => v.marks.visible.at,
      (v) => v.marks.images.at,
      (v) => v.marks.end.at,
      (v) => v.load[0],
    ];
    finalRows.push([g, a.length, ...cols.map((fn, i) => span(a.map(fn), i < 9 ? 0 : i === 18 ? 2 : 1, i >= 14))]);
    for (const [i, m] of ['first', 'visible', 'images', 'end'].entries()) {
      const from = ['start', 'first', 'visible', 'images'][i];
      const fields = [
        (v) => callIndex(v, m) - callIndex(v, from),
        ...['tx', 'rx', 'nodes', 'frameNodes', 'renders', 'frames', 'frameImages'].map(
          (k) => (v) => (v.marks[m].counters[k] || 0) - (v.marks[from].counters[k] || 0),
        ),
        (v) => v.corePhases[m].files,
        ...['layouts', 'paints', 'decodes', 'long', 'longest', 'script', 'style', 'layout', 'paint', 'other', 'total'].map(
          (k) => (v) => v.trace?.phases[m]?.[k],
        ),
        (v) => v.corePhases[m].user,
        (v) => v.corePhases[m].sys,
        (v) => v.marks[m].at - v.marks[from].at,
      ];
      parts.push([g, m, ...fields.map((fn, i) => span(a.map(fn), i < 13 ? 0 : 2, i === 22))]);
    }
  }
  const keys = [...new Set(stable.flatMap((r) => Object.keys(end(r.scenarios.cold)).filter((k) => k.startsWith('r.'))))].sort();
  const boundaries = ['start', 'first', 'visible', 'images', 'end'];
  const renderTables = groups.flatMap((g) => {
    const a = stable.filter((r) => label(r) === g).map((r) => r.scenarios.cold);
    if (!a.length) return [];
    return [
      '## Component renders by interval · ' + g,
      '',
      table(
        ['Name', ...boundaries.slice(1).map((m) => 'To ' + m)],
        keys.map((key) => [
          key.slice(2),
          ...boundaries
            .slice(1)
            .map((m, i) => span(a.map((v) => (v.marks[m].counters[key] || 0) - (v.marks[boundaries[i]].counters[key] || 0)))),
        ]),
      ),
    ];
  });
  write('settled.md', [
    '# Cold load through final image replacement',
    '',
    'This repeat keeps normal socket boundaries and observes the still painter. Each visible document must have complete images after the last source change, with two more rendering opportunities. The test also waits for pending bitmap promises. The 500 ms quiet interval begins here. End is the stronger quiet mark for the first Project visit. Visible is the earlier complete-image test used throughout the main matrix. All figures include instrumentation.',
    '',
    table(
      [
        'Run',
        'n',
        'RPC',
        'In',
        'Files',
        'Renders',
        'Child DOM',
        'Decodes',
        'Layouts',
        'Paints',
        'Long',
        'Worst',
        'Heap MB',
        'Main CPU',
        'Core user',
        'Core sys',
        'First',
        'Visible',
        'Final images',
        'End',
        'Load',
      ],
      finalRows,
    ),
    '## Inputs to the first-frame conversion',
    '',
    'WebP animation counts use the animation bit in the extended header. APNG counts use the animation control chunk. GIF and AVIF are counted without classifying animation. Distinct counts compare encoded data addresses in memory. Pixel counts use the actual full-size draw surfaces.',
    '',
    table(
      [
        'Run',
        'Visible frames',
        'Bitmap calls',
        'WebP',
        'Animated WebP',
        'Static PNG',
        'APNG',
        'GIF',
        'AVIF',
        'PNG encodes',
        'Distinct',
        'Pixels',
        'Input B',
        'PNG URL B',
      ],
      imageRows,
    ),
    '## Intervals',
    '',
    table(
      [
        'Run',
        'To',
        'RPC',
        'Out',
        'In',
        'DOM+',
        'Child+',
        'Renders',
        'Frames+',
        'Images+',
        'Files',
        'Layouts',
        'Paints',
        'Decodes',
        'Long',
        'Worst',
        'Script',
        'Style',
        'Layout',
        'Paint',
        'Other',
        'Main',
        'Core user',
        'Core sys',
        'Elapsed',
      ],
      parts,
    ),
    'The settled rows in [the request log](requests.csv) give the full sequence.',
    '',
    ...renderTables,
  ]);
}
