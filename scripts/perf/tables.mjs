import fs from 'node:fs';
import assert from 'node:assert/strict';
const root = 'output/perf/results/';
const raw = (k) => JSON.parse(fs.readFileSync(root + k + '.json'));
const lines = [],
  summary = {};
const p = (s) => lines.push(s);
const median = (a) => a.toSorted((x, y) => x - y)[Math.floor(a.length / 2)];
const get = (a, path) => path.split('.').reduce((x, k) => x?.[k], a) ?? 0;
const stat = (a) => [median(a), Math.min(...a), Math.max(...a)];
const num = (v, d = 3) => (v === 0 ? '0' : v.toLocaleString('en-US', { maximumFractionDigits: d }));
const span = (t, d = 3) => num(t[0], d) + ' [' + num(t[1], d) + '–' + num(t[2], d) + ']';
p('# Release measurements');
p('');
p(
  'Each row uses seven repetitions. Counts are medians, including repeated opens. Replies include all frame headers, changes and stream traffic received in the interval. Requests count calls issued within the interval, so parked replies can show zero new calls. CPU is user + system for the core, in ms. Wall and load show median [min–max], with the one-minute load average sampled at the end. See summary.json for all ranges. Plain runs supply timing. The parallel column of file counts comes from the same scenario repeated with the file meter. Idle and browser observations use one metered series. Directory opens are separate in the raw JSON. Logical reads include SQLite and cached reads.',
);
p('');
function heading(name) {
  p('## ' + name);
  p('');
  p(
    '| Case | Calls | Frames | Wire B | Opens | Read B | Write B | Loop read B | CPU U + S | Wall ms | Load 1 |',
  );
  p('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
}
function row(name, io, t = io) {
  assert(io.length === 7 && t.length === 7, name);
  const fields = [
    'requests',
    'frames',
    'wire',
    'open',
    'read',
    'write',
    'loopRead',
    'loopOpen',
    'loopLockMs',
    'workerLockMs',
    'io.index.open',
    'io.notes.open',
    'io.history.open',
    'io.media.open',
    'io.media.read',
    'io.history.read',
    'io.index.read',
    'io.logs.read',
    'diskIn',
    'diskOut',
    'user',
    'sys',
    'cpu',
    'wall',
    'load.0',
    'source',
    'tiles',
    'chunks',
    'bytes',
    'allocated',
    'allocations',
    'size',
    'io.index.loopRead',
    'io.index.loopOpen',
    'io.notes.read',
    'io.dirs.open',
    'primaries',
  ];
  if (t[0].window)
    fields.push(
      ...[
        'wall',
        'script',
        'style',
        'layout',
        'paint',
        'layouts',
        'paints',
        'decodes',
        'loaded',
        'nodes',
        'elements',
        'frames',
        'images',
        'peak',
        'calls',
        'surfaces',
        'renders.PageCanvas',
        'renders.Thumbnail',
        'renders.Tile',
        'renders.PageBoard',
        'renders.ProjectPages',
        'renders.PageTabView',
        'renders.PointableStill',
      ].map((x) => 'window.' + x),
    );
  const x = {};
  for (const f of fields) {
    if (f.startsWith('window.') && !f.startsWith('window.renders.') && !(f.slice(7) in t[0].window)) continue;
    const from =
      ['user', 'sys', 'cpu', 'wall', 'load.0', 'wire', 'frames', 'requests', 'chunks'].includes(f) ||
      f.startsWith('window.')
        ? t
        : io;
    x[f] = stat(from.map((a) => get(a, f)));
  }
  summary[name] = x;
  return x;
}
function series(key, ids, plain = 'plain' + key) {
  const io = raw(key),
    t = raw(plain);
  for (const id of ids.split(' ')) {
    const label = key + ' ' + id;
    const field = (v) => (id === 'minute' ? v : get(v, id));
    assert(typeof field(io[0]) === 'object', label);
    const x = row(label, io.map(field), t.map(field));
    p(
      '| ' +
        [
          label,
          ...['requests', 'frames', 'wire', 'open', 'read', 'write', 'loopRead'].map((f) => num(x[f][0])),
          num(x.user[0]) + ' + ' + num(x.sys[0]),
          span(x.wall),
          span(x['load.0'], 2),
        ].join(' | ') +
        ' |',
    );
  }
}
heading('Process and window start');
for (const k of ['empty', 'kit', 'db', 'folders', 'known', 'month'])
  series(k, 'ready welcome sub startup window');
p('');
p(
  'Ready, welcome and window are cumulative. Sub and startup are separate intervals. Kit and db preinstall only the named component. Folders uses thirty empty folders. Known replaces one with the real-size board.',
);
p('');
p('| Database, plain series | Online B | Allocated B | After shutdown B | Allocated B |');
p('|---|---:|---:|---:|---:|');
for (const k of ['empty', 'folders', 'known', 'import', 'month']) {
  const rows = raw('plain' + k);
  p(
    '| ' +
      [
        k,
        ...['online.bytes', 'online.allocated', 'closed.bytes', 'closed.allocated'].map((f) =>
          span(stat(rows.map((r) => get(r, f)))),
        ),
      ].join(' | ') +
      ' |',
  );
}
p('');
heading('Combined host and page startup');
series('first', 'host page sub startup initial put terms');
series('restored', 'host page sub startup initial terms firstIndex throughIndex');
p('');
p(
  'Host and sub measure the two subscriptions. Page measures the second connection. Initial and throughIndex include process start. This is a scripted order for the two peers.',
);
p('');
for (const n of [1, 3, 10]) {
  heading('Isolated calls at ' + n + '×');
  series(
    'isolated' + n,
    'coldHead coldTail coldAnswer coldMain coldList warmHead warmTail warmAnswer warmMain warmList editedHead editedTail editedAnswer editedMain editedList largeHead park' +
      (n === 1 ? ' loose' : ''),
  );
  p('');
  p(
    'Head and tail are the first two chunks. Main is the primary document. Answer reads answer state. LargeHead reads the first chunk of the largest displayed document. Park waits for quiescence after the since request. Its elapsed time includes the harness sleep. Loose observes an unreferenced draft for one second.',
  );
  p('');
  heading('Ordered board, page and edit at ' + n + '×');
  series(
    'board' + n,
    'coldList coldStills coldCanvas coldOpen warmList warmStills warmCanvas warmOpen changedList changedStills changedCanvas changedExplicitList allMissing oneTile repeatTile',
    'plain' + n,
  );
  p('');
  p(
    'Canvas includes List + the since request + Stills. Open includes source, companions and both answer calls. ChangedList begins at atomic rename. ChangedCanvas includes the replacement since and the one changed tile. AllMissing transfers all live pages without listing. OneTile and RepeatTile transfer all files of the sample page alone.',
  );
  p('');
  heading('Blocking at ' + n + '×');
  series('board' + n, 'status listDelay headDelay fourDelay sinceFourDelay', 'plain' + n);
  p('');
  p(
    'One core.status is timed after dispatch of the competing calls on the same connection. Reply frames can include those ahead of status. CPU and reads include concurrent work.',
  );
  p('');
}
heading('Shared subscription at 1×');
series('shared', 'shared park');
p('');
p(
  'Shared uses a live list subscriber that has already settled. Park issues answer_read with since, followed by core.status as a barrier. Only status responds.',
);
p('');
p('## File costs by class');
p('');
p(
  '| Case | Index opens / B | On loop opens / B of index | Notes opens / B | History opens / B | Source opens / B | Loop lock ms |',
);
p('|---|---:|---:|---:|---:|---:|---:|');
for (const [k, r] of Object.entries(summary)) {
  if (
    !/^(board(1|3|10) (coldCanvas|coldOpen|changedCanvas|allMissing|sinceFourDelay)|isolated(1|3|10) (warmList|warmHead|warmTail|warmAnswer|park)|shared shared|restored throughIndex|chromiumWatch edit)$/.test(
      k,
    )
  )
    continue;
  const pair = (name, open = 'open', read = 'read') =>
    num(r['io.' + name + '.' + open][0]) + ' / ' + num(r['io.' + name + '.' + read][0]);
  p(
    '| ' +
      [
        k,
        pair('index'),
        pair('index', 'loopOpen', 'loopRead'),
        pair('notes'),
        pair('history'),
        pair('media'),
        span(r.loopLockMs),
      ].join(' | ') +
      ' |',
  );
}
p('');
p(
  'Loop lock is elapsed time inside exclusive directory flock calls in the metered series. It includes uncontended acquisitions. Compare within that series only, as the meter also extends worker lock holds.',
);
p('');
heading('Independent controls');
for (const k of ['history', 'versions', 'notes', 'bytes', 'nobin'])
  series('board' + k, 'warmList warmHead', 'plain' + k);
p('');
heading('Watch and inactivity');
series('quiet', 'minute', 'quiet');
p('');
p('| Minute | Opens | Read B | Wire B | User ms | System ms | Wall ms | Load 1 |');
p('|---|---:|---:|---:|---:|---:|---:|---:|');
for (const [i, r] of raw('quiet').entries())
  p(
    '| ' +
      [i + 1, ...[r.open, r.read, r.wire, r.user, r.sys, r.wall, r.load[0]].map((v) => num(v, 5))].join(
        ' | ',
      ) +
      ' |',
  );
p('');
heading('Survey and terminal response');
series('folders', 'projects');
series('known', 'projects');
series('import', 'ingested usage usageWarm refresh');
series('month', 'usage usageWarm refresh');
series('probe', 'open firstByte stream basePing listPing headPing fourPing racePing raceDone');
p('');
p(
  'Ingested includes launch and polling until the first complete view. FirstByte includes open. Stream starts after the trigger on an already-open raw PTY. Ping measures one echo on a second connection. Race gives the watcher a 3 ms lead. RaceDone includes the lead and all four content replies.',
);
p('');
heading('Core during headless window runs');
for (const k of ['chromium1', 'webkit1', 'chromium3', 'chromium10'])
  series(k, k.endsWith('1') ? 'one hits cached open canvas' : 'canvas', k);
for (const k of ['chromiumWatch', 'webkitWatch']) {
  series(k, 'canvas edit', k);
  for (const a of raw(k)) {
    assert.equal(a.edit.faults, 0);
    assert.equal(a.edit.primaries, 1);
    assert.equal(a.edit.window.calls, raw('board1')[0].oneTile.requests);
  }
}
p('');
p('## Headless rendering');
p('');
p(
  '| Engine and mode | Content calls | Peak | Frames | DOM nodes | Loaded images | Board / ProjectPages / Canvas / Tile / Thumbnail / PageTabView / PointableStill renders | Layouts / paints / decode events | Script / style / layout / paint CPU ms | Wall ms | Load 1 |',
);
p('|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
for (const [k, x] of Object.entries(summary).filter(([, v]) => v['window.wall'])) {
  const group = (fields) =>
    fields
      .split(' ')
      .map((f) => (x['window.' + f] ? num(x['window.' + f][0]) : '—'))
      .join(' / ');
  const trace = k.startsWith('chromium') && !k.endsWith('hits');
  p(
    '| ' +
      [
        k,
        group('calls'),
        group('peak'),
        group('frames'),
        group('nodes'),
        group('loaded'),
        group(
          'renders.PageBoard renders.ProjectPages renders.PageCanvas renders.Tile renders.Thumbnail renders.PageTabView renders.PointableStill',
        ),
        trace ? group('layouts paints decodes') : '—',
        trace ? group('script style layout paint') : '—',
        span(x['window.wall']),
        span(x['load.0'], 2),
      ].join(' | ') +
      ' |',
  );
}
p('');
p(
  'Hits times 10,000 lookups in one batch. No DOM census or trace for hits. Frames here are mounted iframes. Loaded images are complete images with positive natural width. Decode events are Chromium trace events, not distinct pictures. The binding is a test transport. These times do not predict native WebKit IPC.',
);
p('');
p('## Release Rust operations');
p('');
p(
  '| Operation | Iterations per sample | Output B | Allocations | Requested B | CPU U + S ms | Wall ms | Load 1 |',
);
p('|---|---:|---:|---:|---:|---:|---:|---:|');
for (const [name, rows] of Object.entries(raw('units'))) {
  const x = row(name, rows);
  p(
    '| ' +
      [
        name,
        num(rows[0].n),
        num(x.size[0]),
        num(x.allocations[0]),
        num(x.allocated[0]),
        num(x.user[0], 6) + ' + ' + num(x.sys[0], 6),
        span(x.wall, 6),
        span(x['load.0'], 2),
      ].join(' | ') +
      ' |',
  );
}
p('');
p(
  'Timing is per operation. Counts include reallocations at their requested sizes, not peak resident memory. Request uses a memory sink. Copy assumes full 64 KiB reads except the last. Small models Tauri’s short-chunk JSON operation. Remote wraps the entire encoded frame. Stream is a binary framing control only.',
);
for (const n of [1, 3, 10]) {
  const b = raw('board' + n),
    w = raw('chromium' + n),
    t = raw('plain' + n);
  for (const a of [...b, ...t]) {
    assert.equal(a.coldCanvas.requests, w[0].canvas.requests);
    assert.equal(a.coldCanvas.source, w[0].canvas.io.media.read);
    assert.equal(a.coldCanvas.source, a.warmCanvas.source);
    assert.equal(a.coldOpen.requests, a.oneTile.requests + 2);
  }
  for (const a of w) assert.equal(a.canvas.faults, 0);
}
fs.writeFileSync(root + 'tables.md', lines.join('\n') + '\n');
fs.writeFileSync(root + 'summary.json', JSON.stringify(summary, null, 2) + '\n');
