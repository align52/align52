// A real workspace with two disposable usage.read endpoints. Replies can be held independently.
const { scene } = require('./instrument-fixtures.cjs');
const assert = require('node:assert/strict');
const { open, boardWindow } = require('./motion-pages.cjs');

async function workspace(browser, config) {
  const records = scene('beside'),
    project = records.ids.projects.cuegrid;
  records.remoteRoute = { target: '00000000-0000-0000-0000-000000000000', generation: 1 };
  const fixed = Date.parse('2026-12-19T13:00Z');
  const read = async (name, args, far = false) => {
    if (name === 'pages.list') return args?.since !== undefined ? new Promise(() => {}) : { version: '1', areas: [], pages: [] };
    if (name !== 'usage.read') return [];
    const { from, to } = args;
    const days = [],
      hours = {};
    const end = config.empty?.(from) ? 0 : Math.min(Date.parse(to), fixed);
    for (let d = Date.parse(from); d <= end; d += 86400000) {
      for (const agent of ['codex', 'claude']) {
        const total = (1 + Math.abs(Math.floor(30 * Math.sin(d / 86400000 + (agent === 'codex' ? 4 : 0))))) * (far ? 100000 : 500000);
        days.push({
          agent,
          day: new Date(d).toISOString().slice(0, 10),
          project,
          model: agent + '-model',
          tokens: { total, input: total / 4, output: total / 4, cache_read: total / 2, cache_write: 0, reasoning: null },
          sub_agents: { total: 0 },
          known: 'measured',
          value_usd: total / 1e6,
        });
        if (from === to) hours[agent] = Array.from({ length: 24 }, (_, i) => (i < 12 ? Math.round(total / 12) : 0));
      }
    }
    const result = {
      period: { from, to },
      days,
      read: fixed,
      reading: false,
      now: [],
      sessions: [],
      projects: [],
      project: args.project ? { project: args.project, sessions: [] } : null,
      sources: [],
      limits: ['codex', 'claude'].map((agent) => ({
        agent,
        plan: 'pro',
        limited: true,
        reading: false,
        provider: null,
        windows: [{ kind: 'weekly', name: 'weekly', state: { state: 'used', percent: 24, resets: fixed + 86400000 }, read: fixed, source: 'rollout' }],
      })),
      instrument: { hours, previous: 0, earliest_month: '2024-01-01', areas: [], page_writes: 0, lines_incomplete: false },
    };
    await config.delay(args, far, result);
    return result;
  };
  read.calls = ['sub', 'pages.content', 'pages.list', 'settings.project', 'agents.usage', 'usage.read', 'terminal.open', 'put'];
  // The fake host transports the secondary page's subscription and usage calls in length-prefixed frames.
  function setup(project, offline) {
    localStorage.setItem('align52.lastProject', project);
    const environments = [
      {
        id: '22222222-2222-7222-8222-222222222222',
        name: 'devbox',
        hops: [{ kind: 'ssh', host: 'sam@devbox' }],
        state: offline ? 'offline' : 'online',
        offline,
        generation: 1,
      },
    ];
    window.__remoteHost = (name) =>
      name === 'host.environments_list' ? { environments } : name === 'host.environment_board_pending' ? [] : { v: 1, projects: [] };
    let push;
    window.__targetFixture = {
      open(t, g, send) {
        push = (obj) => {
          const data = new TextEncoder().encode(JSON.stringify(obj)),
            buf = new Uint8Array(5 + data.length);
          new DataView(buf.buffer).setUint32(0, data.length + 1, true);
          buf.set(data, 5);
          send(buf);
        };
        push({ t: 'welcome', v: 1, as: 'device', core: 'fixture', build: 'test', calls: ['sub', 'usage.read'] });
      },
      send(t, g, bytes) {
        if (t === '00000000-0000-0000-0000-000000000000') return false;
        for (let i = 0; i < bytes.length; ) {
          const n = new DataView(bytes.buffer, bytes.byteOffset + i, 4).getUint32(0, true);
          const c = JSON.parse(new TextDecoder().decode(bytes.subarray(i + 5, i + 4 + n)));
          i += 4 + n;
          const reply = (ok) => push({ t: 'reply', id: c.id, ok });
          if (c.name === 'sub') {
            push({ t: 'change', snap: true, rev: 1, sets: [] });
            reply({ rev: 1 });
          } else window.__projectFixture(c.name, c.args, true).then(reply);
        }
        return true;
      },
    };
  }
  const p = await open(browser, {
    label: 'workspace',
    records: config.project ? boardWindow(records, project) : records,
    query: config.project ? '?project=' + project + '&window=w1' : '',
    url: config.url,
    viewport: { width: 1440, height: 1050 },
    dpr: 1,
    inContext: config.context,
    projectFixture: read,
    fixed,
    init: '(' + setup + ')(' + JSON.stringify(project) + ',' + !!config.offline + ')',
  });
  p.setDefaultTimeout(12000);
  if (config.defer) return p;
  if (config.project) await p.getByRole('button', { name: 'Statistics', exact: true }).last().click();
  else await p.locator('.side-foot .foot-limits button').first().click();
  return p;
}
module.exports = { workspace };

// Observe both the mutation microtasks and every rendered frame. Keep the original node references:
// a remove and reinsert in one task is still a failure even when the final rectangle matches.
function observe(root) {
  const one = (s) => root.querySelector(s);
  const fixed = [
    ...root.querySelectorAll('.st-hd,.st-ar,.st-pn:not(.st-usage-pn,.st-projects-pn),.st-ph,.st-cols,.st-dlab,.st-uhead,.st-agstrip,.st-hero'),
  ].filter((e) => !e.closest('[aria-label="Projects"]'));
  const panels = [...root.querySelectorAll('.st-pn,.st-hd,.st-ph,.st-pix,.st-agstrip,.st-cols,.st-dlab,.st-col:first-child,.st-col:first-child .st-stk')],
    limits = one('.st-limits');
  const box = (e) => {
    const b = e.getBoundingClientRect();
    return [b.x, b.y, b.width, b.height].join(' ');
  };
  const initial = fixed.map(box),
    scroll = root.scrollTop;
  const report = { frames: 0, mutations: 0, added: 0, removed: 0, totals: [], error: null };
  const fail = (msg) => (report.error ??= msg);
  const sample = () => {
    fixed.forEach((e, i) => {
      if (!e.isConnected || box(e) !== initial[i]) fail(e.className + ' moved from ' + initial[i] + ' to ' + box(e));
    });
    if (root.scrollTop !== scroll) fail('scroll changed');
    const total = one('.tok .st-pix')?.getAttribute('aria-label');
    if (!total) fail('missing Total');
    if (report.totals.at(-1) !== total) report.totals.push(total);
  };
  const observer = new MutationObserver((records) => {
    report.mutations += records.length;
    for (const r of records) {
      report.added += r.addedNodes.length;
      report.removed += r.removedNodes.length;
      if (limits?.contains(r.target)) fail('Limits mutated');
      for (const node of r.removedNodes) if (panels.some((p) => node.contains(p))) fail('section removed');
    }
    sample();
  });
  observer.observe(root, { childList: true, attributes: true, characterData: true, subtree: true });
  let id;
  function frame() {
    sample();
    report.frames++;
    id = requestAnimationFrame(frame);
  }
  frame();
  window.finishFlow = () => {
    observer.disconnect();
    cancelAnimationFrame(id);
    sample();
    return report;
  };
}

module.exports.checkFlow = async (browser, url, mode) => {
  const project = mode === 'project',
    offline = mode === 'offline';
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: offline ? 'reduce' : 'no-preference' });
  try {
    const local = new Map(),
      remote = new Map();
    const p = await workspace(browser, {
      context,
      url,
      project,
      offline,
      empty: (from) => from === '2025-12-01',
      delay: (args, far, result) => {
        if (!args.from) return;
        // Change the height pressure on Total: five token kinds can require three rows of captions.
        if (args.from === '2026-11-01') {
          for (const { tokens } of result.days) {
            tokens.cache_write = tokens.total / 8;
            tokens.cache_read -= tokens.cache_write;
            tokens.reasoning = tokens.output / 2;
          }
        }
        const sum = result.days.reduce((a, d) => a + d.tokens.total, 0);
        if (sum) result.projects = [{ project: result.days[0].project, sessions: 1, tokens: { total: sum }, sub_agents: { total: 0 } }];
        (far ? remote : local).set(args.from, sum);
      },
    });
    const tab = p.locator('.statistics');
    await tab.locator('.st-tokens').waitFor();
    const settle = () =>
      p.evaluate(async () => {
        const root = document.querySelector('.statistics');
        const motions = root.getAnimations({ subtree: true });
        if (motions.some((a) => a.effect.getTiming().iterations === Infinity)) throw Error('Endless motion without live sessions');
        await Promise.all(motions.map((a) => a.finished.catch(() => {})));
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
    await settle();
    const expected = (from) => (local.get(from) + (offline || project ? 0 : remote.get(from))).toLocaleString('en-US');
    const number = () => tab.locator('.tok .st-pix').getAttribute('aria-label');
    const label = () => tab.locator('.st-pname').textContent();
    assert.equal(await number(), expected('2026-12-01'));
    await tab.evaluate((root) => {
      root.scrollTop = 8;
      const read = window.__projectFixture;
      window.held = [];
      window.__projectFixture = async (name, args, far) => {
        const result = await read(name, args, far);
        if (name === 'usage.read' && args.from && !window.free) await new Promise((release) => held.push({ from: args.from, far, release }));
        return result;
      };
    });
    const results = [];
    async function step(n, from, title) {
      const was = await number();
      const previous = await label();
      await tab.evaluate(observe);
      const arrow = tab.locator('.st-nav .st-ar').first();
      const b = await arrow.boundingBox();
      for (let i = 0; i < n; i++) await p.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      assert.equal(await label(), previous);
      assert.match(await tab.locator('.st-pending').textContent(), new RegExp('^' + title.slice(0, 3) + '.*pending$'));
      await p.waitForFunction(([from, count]) => held.filter((a) => a.from === from).length === count, [from, 1 + Number(!offline) + Number(project)]);
      assert.equal(await number(), was);
      await p.evaluate(async () => {
        for (const a of held.filter((a) => !a.far)) a.release();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      if (!offline) {
        assert.equal(await number(), was);
        assert.equal(await label(), previous);
      }
      await p.evaluate(() => {
        for (const a of held.splice(0)) a.release();
      });
      const want = expected(from);
      await p.waitForFunction((w) => document.querySelector('.tok .st-pix')?.getAttribute('aria-label') === w, want);
      assert.equal(await label(), title);
      assert.equal(await tab.locator('.st-pending').count(), 0);
      await check(was, want);
    }
    async function check(was, want) {
      await settle();
      const report = await p.evaluate(() => finishFlow());
      assert.ok(report.frames > 0 && report.mutations > 0);
      assert.equal(report.error, null);
      assert.deepEqual(report.totals, [was, want]);
      assert.equal(await tab.evaluate((e) => e.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length), 0);
      results.push(report);
    }
    // Hold all replies, release local first, then release the remote. Any intermediate Total fails check().
    await step(1, '2026-11-01', 'November 2026');
    await step(10, '2026-01-01', 'January 2026');
    if (!offline && !project) {
      for (const [name, want] of [
        ['This computer', local.get('2026-01-01').toLocaleString('en-US')],
        ['All machines', expected('2026-01-01')],
      ]) {
        const was = await number();
        await tab.evaluate(observe);
        await tab.getByRole('button', { name, exact: true }).evaluate((e) => e.click());
        await check(was, want);
      }
    }
    await step(1, '2025-12-01', 'December 2025');
    assert.equal(await tab.locator('.st-stk i,.st-ug').count(), 0);
    await p.evaluate(() => {
      window.free = true;
    });
    async function change(action, key, columns) {
      const was = await number();
      await tab.evaluate(observe);
      await action();
      await p.waitForFunction(
        ([was, columns]) =>
          document.querySelector('.tok .st-pix')?.getAttribute('aria-label') !== was && document.querySelectorAll('.st-col').length === columns,
        [was, columns],
      );
      await check(was, expected(key));
    }
    const choose = (kind) =>
      tab
        .getByRole('group', { name: 'Period' })
        .getByText(kind, { exact: true })
        .evaluate((e) => e.click());
    await change(() => choose('Week'), '2026-12-14', 7);
    await change(() => choose('Day'), '2026-12-19', 24);
    await change(() => choose('Month'), '2026-12-01', 31);
    await choose('Range');
    await tab.locator('.st-cd[data-day="2026-12-12"] i').waitFor();
    await tab.locator('.st-cd[data-day="2026-12-12"]').press('Enter');
    await tab.locator('.st-cd[data-day="2026-12-14"]').press('Enter');
    await p.waitForFunction(() => document.querySelectorAll('.st-col').length === 3);
    await settle();
    await change(
      () =>
        tab
          .locator('.st-nav .st-ar')
          .first()
          .evaluate((e) => e.click()),
      '2026-12-09',
      3,
    );
    assert.deepEqual(p.errors, []);
    const sum = (key) => results.reduce((a, r) => a + r[key], 0);
    return (
      mode +
      ': ' +
      results.length +
      ' changes including ten clicks and empty, one settle each, ' +
      sum('frames') +
      ' frames, ' +
      sum('mutations') +
      ' mutations, ' +
      sum('added') +
      ' added, ' +
      sum('removed') +
      ' removed'
    );
  } finally {
    await context.close();
  }
};
