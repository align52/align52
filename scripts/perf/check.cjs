// Check numerical results, not any of the user's board files.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const out = require('node:path').resolve(__dirname, '../../output/perf/results');
const read = (f) => JSON.parse(fs.readFileSync(out + '/' + f + '.json'));
const need = Number(process.env.RUNS || 7);
const scale = read('corpus');
for (const n of [1, 3, 10]) {
  for (const key of ['pages', 'notes']) assert.equal(scale[n][key], scale.base[key] * n);
}
let n = 0;
for (const engine of ['chromium-1', 'chromium-4', 'webkit-1']) {
  for (let i = 1; i <= need; i++) {
    const data = read(engine + '-' + i);
    const scenarios = data.scenarios;
    for (const key of [
      'start',
      'cold',
      'idle',
      'leave',
      'warm',
      'select',
      'open',
      'close',
      'pan',
      'zoom',
      'second',
      'new',
      'settings',
      'statistics',
      'terminal',
      'triple',
      'switch',
      'single',
      'sessions',
    ])
      assert.ok(scenarios[key], key);
    for (const [k, v] of Object.entries(scenarios)) {
      n++;
      assert.equal(v.errors, 0);
      assert.ok(v.marks.end);
      assert.ok(v.load[0] >= 0);
      assert.ok(v.core.files >= 0 && v.core.read >= 0);
      assert.ok(v.core.user >= 0 && v.core.sys >= 0);
      assert.ok(v.calls.every((c) => c.name && c.tx > 0 && c.at >= 0));
      assert.ok(v.calls.every((c) => !c.name.startsWith('pages.content') || (c.done >= c.at && c.rx > 0 && !c.error)));
      if (v.trace) {
        const tr = v.trace;
        assert.ok(tr.heap > 0);
        const total = Object.values(tr.phases).reduce((sum, p) => sum + p.total, 0);
        assert.ok(Math.abs(total - tr.total) < Math.max(1, tr.total * 0.05), 'check trace splits ' + k);
      } else assert.equal(data.engine, 'webkit');
    }
    for (const k of ['cold', 'warm', 'second', 'triple', 'close', ...(process.env.TEN ? ['ten'] : [])]) {
      const v = scenarios[k],
        { first, visible, end } = v.marks;
      assert.ok(first && visible && end);
      const inside = v.dom.tiles.filter((t) => !t.off);
      assert.ok(inside.length && inside.every((t) => t.still));
      assert.ok(v.dom.complete === v.dom.images);
      assert.ok(v.marks.end.counters['r.PageCanvas'] > 0);
    }
    for (const k of ['pan', 'zoom']) {
      const v = scenarios[k];
      assert.equal(v.frames.length, 24);
      assert.ok(v.frames.every((f, j) => f.time === (j + 1) * 16));
      if (k === 'zoom') assert.ok(Math.abs(v.dom.zoom - 1.4) < 0.001);
    }
    assert.equal(scenarios.switch.dom.projects, 30);
    assert.ok(scenarios.sessions.dom.sessions >= 6);
    assert.ok(scenarios.sessions.marks.tick2);
    assert.ok(scenarios.terminal.marks.end.counters.streamBytes >= 5_000_000);
    assert.equal(scenarios.terminal.marks.end.counters.gaps, 0);
    if (process.env.SETTLE) {
      const diag = read('settle-' + engine + '-' + i);
      const v = diag.scenarios.cold;
      assert.equal(v.errors, 0);
      assert.equal(v.dom.images, v.dom.complete);
      assert.ok(v.calls.every((c) => c.name !== 'pages.content' || (c.done >= c.at && c.rx > 0 && !c.error)));
      assert.equal(diag.pictures.checked, v.dom.tiles.filter((t) => !t.off).length);
      assert.ok(v.marks.images && v.marks.end);
      assert.equal(v.calls.filter(c => c.name === 'pages.content').length, diag.pictures.checked);
    }
    if (process.env.CONTROLS)
      for (const mode of engine === 'chromium-4' ? ['raw'] : ['raw', 'packet']) {
        const diag = read(mode + '-' + engine + '-' + i);
        assert.ok(diag.traffic.deliveries > 0);
        assert.ok(diag.pictures.encodes >= 0);
        if (mode === 'raw') assert.ok(diag.scenarios.idle.marks.end);
        assert.ok(diag.scenarios.cold.dom.tiles.filter((t) => !t.off).every((t) => t.still));
      }
  }
}
console.log(n, 'scenario observations verified');
