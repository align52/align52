// Headless end-to-end proof for Find on board (head key + floating B surface) and List view (Variant 1 outline).
// Usage: node scripts/find-on-board-check.cjs [--chromium|--webkit] [--pictures output/find-on-board]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const engine = require('./check-browser.cjs');
const { temporaryFolder } = require('./test-folder.cjs');
const { pageService } = require('./page-service.cjs');
const { open, serve, workspaceReady } = require('./motion-pages.cjs');
const { scene } = require('./instrument-fixtures.cjs');
const { boardUsage } = require('./fixtures/twelve-pages.cjs');
const { inspect: inspectFlat } = require('./flat-check.cjs');

const TOKENS_CSS = fs.readFileSync(path.resolve(__dirname, '../ui/src/tokens.css'), 'utf8');
const TOKEN_ROLES = (() => {
  const spacing = Object.fromEntries([...TOKENS_CSS.matchAll(/--ls-([a-z]+):(-?[\d.]+)em/g)].map((m) => [m[1], Number(m[2])]));
  return [...TOKENS_CSS.matchAll(/--f-([a-z]+):(\d+) (?:max\(([\d.]+)px,)?(round\()?([\d.]+)px[^/]*\/\S+ var\(--(ui|mono)\);/g)].map(
    ([, name, weight, floor, , px, face]) => {
      const size = Math.max(Number(floor ?? 0), Number(px));
      return { name, face, size, weight, spacing: Math.round((spacing[name] ?? 0) * size * 1000) / 1000 };
    },
  );
})();

async function assertTypeRoles(page, rootSelector, label) {
  const bad = await page.evaluate(
    ({ rootSelector, roles }) => {
      const root = document.querySelector(rootSelector);
      if (!root) return [`missing ${rootSelector}`];
      const issues = [];
      for (const el of [root, ...root.querySelectorAll('*')]) {
        if (el.closest('svg, iframe, [inert], [hidden]')) continue;
        const field = el.matches('input, textarea');
        if (!field && ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) continue;
        if (!el.getClientRects().length) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
        const first = cs.fontFamily.split(',')[0].trim().replace(/"/g, '');
        const face = first === 'ui-monospace' ? 'mono' : first === 'system-ui' ? 'ui' : first;
        const size = parseFloat(cs.fontSize);
        const spacing = cs.letterSpacing === 'normal' ? 0 : Math.round(parseFloat(cs.letterSpacing) * 1000) / 1000;
        const match = roles.find(
          (r) => r.name !== 'term' && r.face === face && r.size === size && r.weight === cs.fontWeight && Math.abs(r.spacing - spacing) < 0.01,
        );
        if (!match || cs.fontStretch !== '100%') {
          issues.push(`${el.tagName.toLowerCase()}.${el.className}: ${face} ${size} ${cs.fontWeight} ${spacing} ${cs.fontStretch}`);
        }
      }
      return issues;
    },
    { rootSelector, roles: TOKEN_ROLES },
  );
  assert.deepEqual(bad, [], `${label}: text outside tokens.css type roles: ${bad.join('; ')}`);
}

const NOW = Date.UTC(2026, 11, 18, 16, 40);

function htmlStill(title, sentence, accent = '#1d2d44') {
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<style>body{margin:0;padding:28px 32px;background:#111318;color:#f5f5f7;font:16px/1.45 system-ui,-apple-system,sans-serif}' +
    'h1{margin:0 0 8px;font:600 22px/28px system-ui,sans-serif}p{margin:0 0 18px;color:#afb0b8}' +
    '.band{display:grid;grid-template-columns:1fr 1fr;gap:14px}' +
    `.card{height:240px;border-radius:10px;background:${accent};border:1px solid rgba(255,255,255,.12);padding:16px}` +
    '</style></head><body>' +
    `<h1>${title}</h1>` +
    (sentence ? `<p>${sentence}</p>` : '') +
    '<div class="band"><div class="card"></div><div class="card"></div></div>' +
    '</body></html>'
  );
}

// 40 live pages in 6 areas (app: 10, site: 8, core: 7, host: 5, docs: 6, lab: 4) + 3 binned pages + card & project notes.
// Covers 6 distinct still formats: HTML prose, Markdown, plain text, OpenAPI YAML, SVG with <desc>, and textless sketch/mermaid/SQL.
const FORTY_PAGES = [
  // app (10: 4 drafts, 6 built -> 4 older built fold away on Board!)
  { area: 'app', name: 'sidebar-head', title: 'Sidebar projects', state: 'draft', maker: 'codex', daysAgo: 0, sentence: 'Drag projects into order.' },
  { area: 'app', name: 'text-fields', title: 'Text fields', state: 'draft', maker: 'claude', daysAgo: 0, sentence: 'Fine grain clears as you type.' },
  { area: 'app', name: 'sandbox-proper', title: 'Sandbox sessions', state: 'draft', maker: 'codex', daysAgo: 1, sentence: 'Keep sessions with their project.' },
  { area: 'app', name: 'motion-review', title: 'Motion review', state: 'draft', maker: 'claude', daysAgo: 1, sentence: 'See two cuts side by side.' },
  { area: 'app', name: 'pane-attention', title: 'Pane attention', state: 'truth', maker: 'codex', daysAgo: 1, sentence: 'The terminal keeps its size.' },
  { area: 'app', name: 'tab-order', title: 'Tab order', state: 'truth', maker: 'claude', daysAgo: 1, sentence: 'Move a tab between panes.' },
  { area: 'app', name: 'foot-lines', title: 'Terminal foot lines', state: 'truth', maker: 'codex', daysAgo: 2, touchedHoursAgo: 12, sentence: 'Undo moves to the title bar.' },
  { area: 'app', name: 'agent-limits', title: 'Agent limits', state: 'truth', maker: 'claude', daysAgo: 3, sentence: 'Compare the weekly limits.' },
  { area: 'app', name: 'project-home', title: 'Project home', state: 'truth', maker: 'claude', daysAgo: 4, sentence: 'Open a recently used folder.' },
  { area: 'app', name: 'window-keys', title: 'Window keys', state: 'truth', maker: 'codex', daysAgo: 5, sentence: 'Move between panes by key.' },

  // site (8: 3 drafts, 5 built -> 3 older built fold away on Board!)
  { area: 'site', name: 'releases', title: 'Release notes', state: 'draft', maker: 'claude', daysAgo: 1, sentence: 'Read changes by version.' },
  { area: 'site', name: 'hero-demo', title: 'Landing demo', state: 'draft', maker: 'agy', daysAgo: 2, sentence: 'Show a live workspace turn.' },
  { area: 'site', name: 'download-strip', title: 'Download strip', state: 'draft', maker: 'codex', daysAgo: 2, sentence: 'Offer Apple Silicon and Intel builds.' },
  { area: 'site', name: 'footer', title: 'Site footer', state: 'truth', maker: 'claude', daysAgo: 1, sentence: 'Find the guide in the footer.' },
  { area: 'site', name: 'install', title: 'Install Align52', state: 'truth', maker: 'codex', daysAgo: 2, sentence: 'Choose the right download.' },
  { area: 'site', name: 'quick-start', title: 'Quick start', state: 'truth', maker: 'agy', daysAgo: 4, sentence: 'Open a folder and start one terminal.' },
  { area: 'site', name: 'navigation', title: 'Navigation', state: 'truth', maker: 'claude', daysAgo: 5, sentence: 'Keep top links short and plain.' },
  { area: 'site', name: 'about', title: 'About Align52', state: 'truth', maker: 'codex', daysAgo: 6, sentence: 'Terminals first with a shared board.' },

  // core (7: 1 draft, 1 chosen / Being built, 5 built; includes Markdown, plain text, OpenAPI, Mermaid, SQL)
  {
    area: 'core', name: 'wire-notes', title: 'Wire notes', state: 'draft', maker: 'codex', daysAgo: 1,
    file: 'wire-notes.txt',
    source: 'Wire notes\n\nFrames arrive in order over one local socket. Keep payloads short.',
    expectedSentence: 'Frames arrive in order over one local socket.',
  },
  {
    area: 'core', name: 'openapi-spec', title: 'Bridge API', state: 'chosen', chosenText: 'Lock stream credit limits.', maker: 'claude', daysAgo: 1,
    file: 'openapi-spec.yaml',
    source: 'openapi: 3.1.0\ninfo:\n  title: Bridge API\n  version: 1.0.0\npaths:\n  /projects:\n    get:\n      summary: Control projects, sessions and pages over the local bridge.\n      responses:\n        "200":\n          description: OK\n',
    expectedSentence: 'Control projects, sessions and pages over the local bridge.',
  },
  {
    area: 'core', name: 'state-graph', title: 'Session states', state: 'truth', maker: 'agy', daysAgo: 2,
    file: 'state-graph.mmd',
    source: 'stateDiagram-v2\n  [*] --> Ready\n  Ready --> Working\n  Working --> Ready',
    expectedSentence: '',
  },
  {
    area: 'core', name: 'storage-schema', title: 'Storage schema', state: 'truth', maker: 'codex', daysAgo: 3,
    file: 'storage-schema.sql',
    source: 'CREATE TABLE pages (id TEXT PRIMARY KEY, area TEXT, title TEXT);',
    expectedSentence: '',
  },
  { area: 'core', name: 'session-resume', title: 'Session resume', state: 'truth', maker: 'claude', daysAgo: 4, sentence: 'Reattach live terminals on wake.' },
  { area: 'core', name: 'event-bus', title: 'Event bus', state: 'truth', maker: 'codex', daysAgo: 5, sentence: 'Broadcast snapshots in order.' },
  { area: 'core', name: 'file-watch', title: 'File watch', state: 'truth', maker: 'agy', daysAgo: 6, sentence: 'Detect anchor edits without polling.' },

  // host (5: 2 drafts, 3 built)
  { area: 'host', name: 'title-bar', title: 'Title bar', state: 'draft', maker: 'claude', daysAgo: 1, sentence: 'Keep traffic lights aligned with tabs.' },
  { area: 'host', name: 'pop-window', title: 'Detached tab window', state: 'draft', maker: 'codex', daysAgo: 2, sentence: 'Move one tab into its own window.' },
  { area: 'host', name: 'ipc-bridge', title: 'IPC bridge', state: 'truth', maker: 'claude', daysAgo: 3, sentence: 'Forward core calls over the socket.' },
  { area: 'host', name: 'tray-menu', title: 'Tray menu', state: 'truth', maker: 'codex', daysAgo: 4, sentence: 'Jump back to an active workspace.' },
  { area: 'host', name: 'window-bounds', title: 'Window bounds', state: 'truth', maker: 'agy', daysAgo: 5, sentence: 'Restore each screen frame cleanly.' },

  // docs (6: 2 drafts, 4 built; includes Markdown still!)
  {
    area: 'docs', name: 'board-guide', title: 'Board guide', state: 'draft', maker: 'claude', daysAgo: 1,
    file: 'board-guide.md',
    source: '# Board guide\n\nSearch every page, area and note with a slash. Keep the overview calm.\n',
    expectedSentence: 'Search every page, area and note with a slash.',
  },
  { area: 'docs', name: 'shortcuts', title: 'Keyboard shortcuts', state: 'draft', maker: 'codex', daysAgo: 2, sentence: 'Press slash on the board to find.' },
  { area: 'docs', name: 'still-rules', title: 'Still rules', state: 'truth', maker: 'claude', daysAgo: 3, sentence: 'Freeze motion under Effects Still.' },
  { area: 'docs', name: 'token-scale', title: 'Token scale', state: 'truth', maker: 'codex', daysAgo: 4, sentence: 'Every label comes from tokens.' },
  { area: 'docs', name: 'review-flow', title: 'Review flow', state: 'truth', maker: 'agy', daysAgo: 5, sentence: 'Leave a note directly on a card.' },
  { area: 'docs', name: 'sandboxes', title: 'Sandboxes guide', state: 'truth', maker: 'claude', daysAgo: 6, sentence: 'Run untrusted builds in a container.' },

  // lab (4: 1 draft, 3 built; includes SVG with <desc> and a textless sketch SVG!)
  {
    area: 'lab', name: 'lane-diagram', title: 'Lane diagram', state: 'draft', maker: 'agy', daysAgo: 1,
    file: 'lane-diagram.svg',
    source: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 250"><title>Lane diagram</title><desc>Three lanes run side by side without blocking.</desc><rect width="400" height="250" fill="#172434"/><rect x="28" y="60" width="100" height="130" rx="8" fill="#2a4563"/><rect x="150" y="60" width="100" height="130" rx="8" fill="#2a4563"/><rect x="272" y="60" width="100" height="130" rx="8" fill="#2a4563"/></svg>',
    expectedSentence: 'Three lanes run side by side without blocking.',
  },
  {
    area: 'lab', name: 'blank-sketch', title: 'Blank sketch', state: 'truth', maker: 'you', daysAgo: 2,
    file: 'blank-sketch.svg',
    source: '<svg class="align52-sketch" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 400"><rect width="640" height="400" fill="#14151a"/><path d="M80 200 C180 90 320 310 540 160" fill="none" stroke="#9cc4f8" stroke-width="4" stroke-linecap="round"/></svg>',
    expectedSentence: '',
  },
  { area: 'lab', name: 'dither-test', title: 'Dither test', state: 'truth', maker: 'codex', daysAgo: 3, sentence: 'Measure raster decay per step.' },
  { area: 'lab', name: 'color-grid', title: 'Color grid', state: 'truth', maker: 'claude', daysAgo: 4, sentence: 'Check contrast across four themes.' },
];

const BINNED_PAGES = [
  { area: 'site', name: 'old-footer', title: 'Footer links', maker: 'codex', daysAgo: 5, sentence: 'Old static link row.', reason: 'Replaced by Site footer' },
  { area: 'app', name: 'draft-rail', title: 'Old tool rail', maker: 'claude', daysAgo: 6, sentence: 'Four-tool experiment.', reason: 'Search moved to board head' },
  { area: 'host', name: 'legacy-bar', title: 'Legacy title bar', maker: 'agy', daysAgo: 7, sentence: 'Previous header strip.', reason: 'Superseded' },
];

const SIX_PAGES = [
  FORTY_PAGES.find((p) => p.name === 'sidebar-head'),
  FORTY_PAGES.find((p) => p.name === 'text-fields'),
  FORTY_PAGES.find((p) => p.name === 'foot-lines'),
  FORTY_PAGES.find((p) => p.name === 'releases'),
  FORTY_PAGES.find((p) => p.name === 'footer'),
  FORTY_PAGES.find((p) => p.name === 'install'),
];

async function seedFixture(core, project, folder, { pages, binned, cardNotes, projectNotes }) {
  const indexFile = path.join(folder, '.align52/project/pages/index.json');
  const notesFile = path.join(folder, '.align52/project/pages/notes.json');
  fs.mkdirSync(path.dirname(indexFile), { recursive: true });
  fs.writeFileSync(indexFile, '{}');
  fs.rmSync(notesFile, { force: true });

  const edit = (e) => core.rpc('pages.edit', { project_id: project, edit: e });
  const hues = { app: '#1b263b', site: '#1c2f2d', core: '#26233a', host: '#2d2420', docs: '#1d2d3a', lab: '#2a2233' };
  const all = [...pages, ...binned];
  // Seed oldest first so newer pages have higher ranks / timestamps.
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    const t = NOW - p.daysAgo * 86400000 - (all.length - i) * 60000;
    await core.rpc('fixture.clock', { now: t });
    const file = p.file || `${p.name}.html`;
    const source = p.source ?? htmlStill(p.title, p.sentence ?? '', hues[p.area] || '#1d2d44');
    await core.rpc('pages.upload', { name: file, offset: 0, bytes: [...Buffer.from(source)] });
    await edit({ kind: 'show', files: [file], area: p.area, name: p.name, title: p.title, anchors: [], pieces: [], threads: [] });
    const addr = `${p.area}/${p.name}`;
    if (p.state === 'truth') await edit({ kind: 'built', name: addr });
    else if (p.state === 'chosen') await edit({ kind: 'chosen', name: addr, text: p.chosenText || 'In progress.' });
  }
  // Assign recorded makers before binning so core allows agent-made pages to enter the Idea bin.
  {
    const idx = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    for (const p of all) {
      const addr = `${p.area}/${p.name}`;
      if (idx[addr]) idx[addr].maker = { agent: p.maker, session: null };
    }
    fs.writeFileSync(indexFile, JSON.stringify(idx, null, 2) + '\n');
  }
  for (let i = 0; i < binned.length; i++) {
    const p = binned[i];
    await core.rpc('fixture.clock', { now: NOW - (p.daysAgo - 1) * 86400000 });
    await edit({ kind: 'bin', names: [`${p.area}/${p.name}`], reason: p.reason || null });
  }
  // Notes
  for (let i = 0; i < cardNotes.length; i++) {
    const n = cardNotes[i];
    await core.rpc('fixture.clock', { now: NOW - n.daysAgo * 86400000 - (cardNotes.length - i) * 120000 });
    await edit({ kind: 'save_note', id: null, version: null, text: n.text, place: null, on: n.on });
  }
  for (let i = 0; i < projectNotes.length; i++) {
    const n = projectNotes[i];
    await core.rpc('fixture.clock', { now: NOW - n.daysAgo * 86400000 - (projectNotes.length - i) * 120000 });
    await edit({ kind: 'save_note', id: null, version: null, text: n.text, place: null, on: null });
  }
  await core.rpc('fixture.clock', { now: NOW });

  // Apply recorded makers and exact timestamps so display dates and sorting match deterministic fixtures.
  const idx = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
  for (let i = 0; i < all.length; i++) {
    const p = all[i];
    const addr = `${p.area}/${p.name}`;
    if (!idx[addr]) continue;
    idx[addr].maker = { agent: p.maker, session: null };
    const t = NOW - p.daysAgo * 86400000 - i * 1000;
    idx[addr].time = t;
    idx[addr].touched = p.touchedHoursAgo != null ? NOW - p.touchedHoursAgo * 3600000 : t;
    idx[addr].rank = all.length - i;
  }
  fs.writeFileSync(indexFile, JSON.stringify(idx, null, 2) + '\n');

  if (fs.existsSync(notesFile)) {
    const noteStore = JSON.parse(fs.readFileSync(notesFile, 'utf8'));
    const list = Object.values(noteStore.notes ?? noteStore).filter((n) => n && typeof n === 'object' && typeof n.text === 'string');
    const wanted = [...cardNotes, ...projectNotes];
    for (let i = 0; i < list.length; i++) {
      const note = list[i];
      const match = wanted.find((w) => w.text === note.text);
      if (match) {
        note.maker = { agent: match.maker, session: null };
        note.time = NOW - match.daysAgo * 86400000 - i * 1000;
      }
    }
    fs.writeFileSync(notesFile, JSON.stringify(noteStore, null, 2) + '\n');
  }
}

async function settleFrames(page, count = 2) {
  await page.evaluate(
    (n) =>
      new Promise((resolve) => {
        const step = (left) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
        step(n);
      }),
    count,
  );
}

async function waitBoardAnimations(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => Number.isFinite(a.effect?.getTiming().iterations))
        .map((a) => a.finished.catch(() => {})),
    );
  });
  await settleFrames(page, 2);
}

async function assertListLayout(page, label, { expectAtLeastRows, checkSentenceEmptyFor, checkSentences }) {
  const report = await page.evaluate(
    ({ checkSentenceEmptyFor, checkSentences }) => {
      const scroller = document.querySelector('.pb-list-scroll');
      if (!scroller) return { error: 'missing .pb-list-scroll' };
      const scRect = scroller.getBoundingClientRect();
      const horizOverflow = scroller.scrollWidth - scroller.clientWidth;
      const rows = [...document.querySelectorAll('.pb-list-row')].filter(
        (el) => !el.closest('[inert]') && el.getBoundingClientRect().height > 0,
      );
      const issues = [];
      let withIframe = 0;
      const sentencesFound = {};
      for (const row of rows) {
        const key = row.dataset.listKey || row.dataset.listBin || '';
        const rr = row.getBoundingClientRect();
        if (rr.right > scRect.right + 1) issues.push(`${key}: row right ${rr.right} > scroller ${scRect.right}`);
        // Single-line text cells must never wrap onto two lines.
        const singleLineSelectors = ['.pb-list-title', '.pb-list-addr', '.pb-list-desc', '.kit-state', '.pb-list-date', '.pb-list-made > span'];
        for (const sel of singleLineSelectors) {
          const el = row.querySelector(sel);
          if (!el || !el.textContent.trim()) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const r = el.getBoundingClientRect();
          const lh = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
          if (r.height > lh * 1.45) {
            issues.push(`${key} ${sel}: wrapped (height ${r.height.toFixed(1)} > 1.45*lh ${lh.toFixed(1)})`);
          }
          if (r.right > rr.right + 1) {
            issues.push(`${key} ${sel}: overflows row (${r.right.toFixed(1)} > ${rr.right.toFixed(1)})`);
          }
        }
        const iframe = row.querySelector('.pb-list-still iframe');
        if (iframe && iframe.getBoundingClientRect().width > 20 && iframe.getBoundingClientRect().height > 10) {
          withIframe++;
        }
        const stateEl = row.querySelector(':scope > .kit-state');
        const notesKey = row.querySelector('.pb-list-notes-key');
        const boardKey = row.querySelector('.pb-list-board-key');
        if (stateEl && notesKey) {
          const sr = stateEl.getBoundingClientRect();
          const nr = notesKey.getBoundingClientRect();
          const delta = Math.abs((nr.top + nr.height / 2) - (sr.top + sr.height / 2));
          if (delta > 1) {
            issues.push(`${key}: notes key centre differs from state sign centre by ${delta.toFixed(2)}px`);
          }
        }
        if (stateEl && boardKey) {
          const sr = stateEl.getBoundingClientRect();
          const br = boardKey.getBoundingClientRect();
          const delta = Math.abs((br.top + br.height / 2) - (sr.top + sr.height / 2));
          if (delta > 1) {
            issues.push(`${key}: Show on board centre differs from state sign centre by ${delta.toFixed(2)}px`);
          }
        }
        const desc = row.querySelector('.pb-list-desc');
        if (desc && key) sentencesFound[key] = desc.textContent.trim();
      }
      const flat = [];
      return {
        horizOverflow,
        rowCount: rows.length,
        withIframe,
        issues,
        sentencesFound,
        flat,
      };
    },
    { checkSentenceEmptyFor, checkSentences },
  );
  assert.ok(!report.error, `${label}: ${report.error}`);
  assert.ok(report.horizOverflow <= 1, `${label}: horizontal overflow ${report.horizOverflow}px`);
  assert.ok(report.rowCount >= expectAtLeastRows, `${label}: expected >= ${expectAtLeastRows} visible rows, got ${report.rowCount}`);
  assert.equal(report.withIframe, report.rowCount, `${label}: every visible row must have its miniature picture (${report.withIframe}/${report.rowCount})`);
  assert.deepEqual(report.issues, [], `${label}: layout issues: ${report.issues.join('; ')}`);
  if (checkSentences) {
    for (const [addr, expected] of Object.entries(checkSentences)) {
      if (Object.hasOwn(report.sentencesFound, addr)) {
        assert.equal(report.sentencesFound[addr], expected, `${label}: sentence for ${addr}`);
      }
    }
  }
  if (checkSentenceEmptyFor) {
    for (const addr of checkSentenceEmptyFor) {
      if (Object.hasOwn(report.sentencesFound, addr)) {
        assert.equal(report.sentencesFound[addr], '', `${label}: ${addr} without prose text must leave cell empty`);
      }
    }
  }
  return report;
}

async function run() {
  const picIdx = process.argv.indexOf('--pictures');
  const picDir = picIdx >= 0 ? path.resolve(process.argv[picIdx + 1]) : null;
  const dpr = picDir ? 2 : 1;
  if (picDir) fs.mkdirSync(picDir, { recursive: true });

  let checks = 0;
  const ok = (cond, msg) => {
    assert.ok(cond, msg);
    checks++;
  };
  const eq = (actual, expected, msg) => {
    assert.equal(actual, expected, msg);
    checks++;
  };
  const deepEq = (actual, expected, msg) => {
    assert.deepEqual(actual, expected, msg);
    checks++;
  };

  const temp = temporaryFolder();
  const folder40 = path.join(temp, 'align52-40');
  const folder6 = path.join(temp, 'align52-6');
  fs.mkdirSync(folder40, { recursive: true });
  fs.mkdirSync(folder6, { recursive: true });

  const core = await pageService(temp);
  const server = await serve(path.resolve(__dirname, '../ui/dist'));
  const browser = await engine.launch();
  const engineName = browser.browserType().name();

  const shot = async (page, name) => {
    if (!picDir) return;
    await waitBoardAnimations(page);
    await page.screenshot({ path: path.join(picDir, name + '.png') });
  };

  try {
    const records = scene('beside');
    const project40 = records.ids.projects.cuegrid;
    const project6 = '01950000-0000-7000-8000-000000000006';
    Object.assign(
      records.projects.find((p) => p.id === project40),
      { name: 'Align52', folder: folder40 },
    );
    records.projects.push({
      id: project6,
      name: 'SmallBoard',
      folder: folder6,
      kind: 'folder',
      open: true,
      git: false,
      rev: 1,
    });
    records.usage = boardUsage(project40, NOW);
    // Keep only the project board tab visible in the active pane for clean 1440/560 checks,
    // while keeping a second terminal pane available when testing "/" refusal in a terminal.
    const terminalId = records.ids.cues.terminal;

    await core.rpc('project.add', { id: project40, folder: folder40 });
    await core.rpc('project.add', { id: project6, folder: folder6 });

    await seedFixture(core, project40, folder40, {
      pages: FORTY_PAGES,
      binned: BINNED_PAGES,
      cardNotes: [
        { on: 'app/sidebar-head', maker: 'codex', daysAgo: 0, text: 'Keep the project order across restarts.' },
        { on: 'app/sidebar-head', maker: 'claude', daysAgo: 0, text: 'Drag target snaps on the hairline.' },
        { on: 'app/motion-review', maker: 'claude', daysAgo: 1, text: 'Check the arrival glide timing.' },
        { on: 'app/pane-attention', maker: 'you', daysAgo: 1, text: 'Keep the foot clear.' },
        { on: 'app/tab-order', maker: 'codex', daysAgo: 1, text: 'First tab note on ordering.' },
        { on: 'app/tab-order', maker: 'claude', daysAgo: 2, text: 'Second tab note with unique token lantern-anchor.' },
      ],
      projectNotes: [
        { maker: 'claude', daysAgo: 2, text: 'Check the foot of the window.' },
        { maker: 'you', daysAgo: 4, text: 'Keep the release order.' },
      ],
    });

    await seedFixture(core, project6, folder6, {
      pages: SIX_PAGES,
      binned: [BINNED_PAGES[0]],
      cardNotes: [
        { on: 'app/sidebar-head', maker: 'codex', daysAgo: 0, text: 'Keep the project order across restarts.' },
        { on: 'app/sidebar-head', maker: 'claude', daysAgo: 0, text: 'Drag target snaps on the hairline.' },
      ],
      projectNotes: [{ maker: 'claude', daysAgo: 1, text: 'Check the foot of the window.' }],
    });

    // Helper to open the workspace showing the project board with sidebar hidden for full 1440 / 560 width.
    const openWorkspace = async ({ project = project40, width = 1440, height = 900, clock = false, splitTerminal = false, prefs = [] } = {}) => {
      const rec = structuredClone(records);
      rec.prefs = [...(rec.prefs || []), ...prefs];
      if (!splitTerminal) {
        // Put the project board alone in a single full-width pane (matches 1440 & 560 specs).
        rec.terminals = [];
        rec.sessions = [];
        rec.thoughts = [];
        rec.layouts = [];
      }
      const page = await open(browser, {
        label: 'workspace',
        records: rec,
        url: server.url,
        query: '?project=' + project,
        projectFixture: await core.connect(),
        viewport: { width, height },
        dpr,
        fixed: NOW,
      });
      page.setDefaultTimeout(12000);
      if (clock) await page.clock.install({ time: NOW });
      await workspaceReady(page);
      if (!splitTerminal) {
        await page.evaluate(() => {
          if (window.__ws?.ui?.sidebar !== false) window.__ws?.command('sidebar');
        });
      }
      const projectTab = page.getByRole('tab', { name: 'Project', exact: true }).first();
      if (await projectTab.count()) await projectTab.click();
      await page.locator('.pb-workspace').waitFor();
      await page.locator('.pb-line .pb-find-key').waitFor();
      await settleFrames(page, 3);
      return page;
    };

    // ───────────────────────────────────────────────────────────────────────────
    // 1. Board at rest: search key place in Board & List, no 4th canvas tool
    // ───────────────────────────────────────────────────────────────────────────
    const page = await openWorkspace({ width: 1440, height: 900 });
    try {
      await page.locator('[data-board-key="app/sidebar-head"]').waitFor();
      await settleFrames(page, 3);
      await shot(page, '01-board-rest-1440');

      const restMetrics = await page.evaluate(() => {
        const line = document.querySelector('.pb-line');
        const bin = line.querySelector('.kit-bin[aria-label^="Idea bin"]');
        const notes = line.querySelector('.kit-bin[aria-label^="Notes"]');
        const findKey = line.querySelector('.pb-find-key');
        const viewSwitch = line.querySelector('.kit-view-switch');
        const railTools = document.querySelectorAll('.kit-rail button').length;
        const switchLabels = [...viewSwitch.querySelectorAll('button')].map((b) => b.textContent.trim());
        const lr = line.getBoundingClientRect();
        const fr = findKey.getBoundingClientRect();
        const nr = notes.getBoundingClientRect();
        const vr = viewSwitch.getBoundingClientRect();
        return {
          railTools,
          switchLabels,
          lineRect: { left: lr.left, top: lr.top, width: lr.width, height: lr.height },
          findRect: { left: fr.left, top: fr.top, width: fr.width, height: fr.height },
          afterNotes: fr.left >= nr.right - 1,
          beforeSwitch: fr.right <= vr.left + 1,
          hasBin: !!bin,
        };
      });
      eq(restMetrics.railTools, 3, 'no fourth tool among canvas tools');
      deepEq(restMetrics.switchLabels, ['Board', 'List', 'Machines', 'Statistics'], 'four views in board head switch');
      ok(restMetrics.hasBin && restMetrics.afterNotes && restMetrics.beforeSwitch, 'search key sits in board head after Idea bin and Notes, before view switch');

      // Verify identical search key place in List view.
      await page.getByRole('button', { name: 'List', exact: true }).click();
      await page.locator('.pb-list').waitFor();
      await settleFrames(page, 2);
      const listFindRect = await page.locator('.pb-line .pb-find-key').boundingBox();
      ok(Math.abs(listFindRect.x - restMetrics.findRect.left) <= 1 && Math.abs(listFindRect.y - restMetrics.findRect.top) <= 1,
        'search key stays in exact same place in Board and List');

      // Return to Board view.
      await page.getByRole('button', { name: 'Board', exact: true }).click();
      await page.locator('.pb-port').waitFor();
      await settleFrames(page, 2);

      // ─────────────────────────────────────────────────────────────────────────
      // 2. "/" opens search on Board, floating B surface placement, head keeps size,
      //    "Recently changed", Escape restores focus
      // ─────────────────────────────────────────────────────────────────────────
      const firstTile = page.locator('[data-board-key="app/sidebar-head"] > .kit-tile');
      await firstTile.focus();
      await page.keyboard.press('/');
      await page.locator('.pb-find').waitFor();
      await settleFrames(page, 2);
      await shot(page, '02-board-search-open-1440');

      const openMetrics = await page.evaluate(() => {
        const line = document.querySelector('.pb-line');
        const findKey = line.querySelector('.pb-find-key');
        const panel = document.querySelector('.pb-find');
        const tools = document.querySelector('.pb-tools');
        const input = panel.querySelector('input');
        const group = panel.querySelector('.pb-find-group');
        const hits = [...panel.querySelectorAll('.pb-find-hit')];
        const lr = line.getBoundingClientRect();
        const kr = findKey.getBoundingClientRect();
        const pr = panel.getBoundingClientRect();
        const tr = tools.getBoundingClientRect();
        return {
          lineRect: { left: lr.left, top: lr.top, width: lr.width, height: lr.height },
          countsVisible: line.textContent.includes('40 pages') && line.textContent.includes('Idea bin') && line.textContent.includes('Notes'),
          belowHead: pr.top >= lr.bottom + 4,
          doesNotCoverKey: pr.top > kr.bottom,
          clearOfTools: pr.left >= tr.right + 4,
          inputFocused: document.activeElement === input,
          placeholder: input.getAttribute('placeholder'),
          groupText: group?.textContent?.trim(),
          recentCount: hits.length,
        };
      });
      const openFlat = await page.evaluate(inspectFlat);
      eq(Math.round(openMetrics.lineRect.height), Math.round(restMetrics.lineRect.height), 'board head keeps its height while search is open');
      ok(openMetrics.countsVisible, 'board head keeps counts and keys while search is open (B look)');
      ok(openMetrics.belowHead && openMetrics.doesNotCoverKey, 'search surface sits under board head without covering search key');
      ok(openMetrics.clearOfTools, 'search surface stands clear of left tool rail');
      ok(openMetrics.inputFocused, 'search field takes focus immediately');
      eq(openMetrics.placeholder, 'Page, area or note', 'search field hint matches spec');
      eq(openMetrics.groupText, 'Recently changed', 'before typing shows Recently changed');
      ok(openMetrics.recentCount >= 4, 'Recently changed lists recent live pages');
      deepEq(openFlat.nested, [], 'floating search surface has zero nested boxes');
      await assertTypeRoles(page, '.pb-find', 'Board search surface');
      checks++;

      // Typing "/" inside search field inserts "/" instead of reopening/refusing.
      await page.keyboard.type('app/foot-lines');
      eq(await page.locator('.pb-find input').inputValue(), 'app/foot-lines', 'typing "/" inside search input types literal slash');

      // Escape closes search and returns focus to the card that had focus before opening.
      await page.keyboard.press('Escape');
      await page.locator('.pb-find').waitFor({ state: 'detached' });
      await settleFrames(page, 2);
      const restoredFocusKey = await page.evaluate(() => document.activeElement?.closest('[data-board-key]')?.dataset.boardKey);
      eq(restoredFocusKey, 'app/sidebar-head', 'Escape closes search and restores focus to prior card');

      // Whoever goes on in the frame in which the search closes keeps the focus there: by the keyboard, and by the click
      // that closes it.
      const held = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() =>
        done(document.activeElement?.closest('[data-board-key]')?.dataset.boardKey ?? document.activeElement?.className)))));
      const others = await page.locator('[data-board-key] > .kit-tile').evaluateAll((tiles) => tiles.filter((tile) => {
        const r = tile.getBoundingClientRect(), x = r.x + r.width / 2, y = r.y + 12;
        return tile.contains(document.elementFromPoint(x, y));
      }).map((tile) => tile.parentElement.dataset.boardKey));
      const other = others.find((name) => name !== 'app/sidebar-head');
      ok(other, 'another card is in sight');
      const card = page.locator(`[data-board-key="${other}"] > .kit-tile`);
      await page.keyboard.press('/');
      await page.locator('.pb-find input').waitFor();
      await card.evaluate((tile) => {
        document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        tile.focus();
      });
      await page.locator('.pb-find').waitFor({ state: 'detached' });
      eq(await held(), other, 'the search that closes takes no focus from the card a person moved on to');
      await page.locator('[data-board-key="app/sidebar-head"] > .kit-tile').focus();
      await page.keyboard.press('/');
      await page.locator('.pb-find input').waitFor();
      const at = await card.boundingBox();
      await page.mouse.click(at.x + at.width / 2, at.y + 12);
      await page.locator('.pb-find').waitFor({ state: 'detached' });
      eq(await held(), other, 'the card whose click closed the search keeps the focus');
      await page.keyboard.press('Escape');
      await page.locator('[data-board-key="app/sidebar-head"] > .kit-tile').focus();

      // ─────────────────────────────────────────────────────────────────────────
      // 3. Matches & order: name, title, area, maker, note text (page + project),
      //    binned page folded last, no hit + Clear search
      // ─────────────────────────────────────────────────────────────────────────
      await page.locator('.pb-find-key').click();
      await page.locator('.pb-find').waitFor();

      // (a) Name + title + notes + binned for "foot"
      await page.locator('.pb-find input').fill('foot');
      await page.locator('.pb-find-tally').waitFor();
      await settleFrames(page, 2);
      const footState = await page.evaluate(() => {
        const hits = [...document.querySelectorAll('.pb-find-results > .pb-find-hit')].map((el) => ({
          kind: el.dataset.hitKind,
          addr: el.dataset.hitAddress,
          title: el.querySelector('.pb-find-title')?.textContent?.trim(),
          chosen: el.hasAttribute('data-chosen'),
        }));
        const binHead = document.querySelector('.pb-find-bin-head');
        const binFold = binHead?.nextElementSibling;
        return {
          tally: document.querySelector('.pb-find-tally')?.textContent?.trim(),
          hits,
          binExpanded: binHead?.getAttribute('aria-expanded'),
          binCount: binHead?.querySelector('.pb-find-bin-count')?.textContent?.trim(),
          binInert: binFold?.hasAttribute('inert'),
        };
      });
      eq(footState.tally, '4 live', 'tally shows 4 live hits for "foot"');
      deepEq(
        footState.hits.map((h) => [h.kind, h.addr]),
        [
          ['page', 'app/foot-lines'],
          ['page', 'site/footer'],
          ['note', 'app/pane-attention'],
          ['note', 'Project'],
        ],
        'exact match order for "foot": name prefix pages before page note and project note',
      );
      ok(footState.hits[0].chosen, 'first match selected automatically while typing');
      eq(footState.binExpanded, 'false', 'Idea bin fold starts collapsed when live hits exist');
      eq(footState.binCount, '1', 'Idea bin fold shows count 1');
      ok(footState.binInert, 'collapsed Idea bin fold is inert');

      // Unfold Idea bin matches for screenshot and verify binned hit row.
      await page.locator('.pb-find-bin-head').click();
      await page.locator('.pb-find-bin-hit[data-hit-address="site/old-footer"]').waitFor();
      await waitBoardAnimations(page);
      await shot(page, '03-board-search-foot-1440');

      // Check non-wrapping columns inside search panel rows.
      const findWrapIssues = await page.evaluate(() => {
        const out = [];
        for (const row of document.querySelectorAll('.pb-find-hit')) {
          const rr = row.getBoundingClientRect();
          for (const sel of ['.pb-find-title', '.pb-find-addr', '.kit-state', '.pb-find-kind']) {
            const el = row.querySelector(sel);
            if (!el || !el.textContent.trim()) continue;
            const cs = getComputedStyle(el);
            const lh = parseFloat(cs.lineHeight) || 18;
            if (el.getBoundingClientRect().height > lh * 1.4) out.push(`${row.dataset.hitAddress} ${sel} wrapped`);
            if (el.getBoundingClientRect().right > rr.right + 1) out.push(`${row.dataset.hitAddress} ${sel} overflowed`);
          }
        }
        return out;
      });
      deepEq(findWrapIssues, [], 'search match rows never wrap or overflow');

      // (b) Exact name match "footer" beats prefix/title/binned
      await page.locator('.pb-find input').fill('footer');
      const footerFirst = await page.locator('.pb-find-hit').first().getAttribute('data-hit-address');
      eq(footerFirst, 'site/footer', 'exact page name "footer" ranks first');

      // (c) Title match "Detached"
      await page.locator('.pb-find input').fill('Detached');
      const titleHit = await page.locator('.pb-find-hit').first().getAttribute('data-hit-address');
      eq(titleHit, 'host/pop-window', 'title match finds host/pop-window');

      // (d) Area match "app" puts Area row first
      await page.mouse.move(0, 0);
      await page.locator('.pb-find input').fill('app');
      await settleFrames(page, 2);
      const areaFirst = await page.evaluate(() => {
        const first = document.querySelector('.pb-find-hit');
        return { kind: first?.dataset.hitKind, addr: first?.dataset.hitAddress, text: first?.textContent?.trim() };
      });
      eq(areaFirst.kind, 'area', 'exact area query ranks area row first');
      eq(areaFirst.addr, 'app', 'exact area row is app');
      await shot(page, '04-board-search-area-1440');

      // (e) Maker match "Claude Code"
      await page.locator('.pb-find input').fill('Claude Code');
      const makerCount = await page.locator('.pb-find-results > .pb-find-hit').count();
      ok(makerCount >= 10, `maker query "Claude Code" returns pages/notes by Claude Code (${makerCount})`);

      // (f) Binned-only query "old-footer" unfolds Idea bin automatically
      await page.locator('.pb-find input').fill('old-footer');
      const binAuto = await page.locator('.pb-find-bin-head').getAttribute('aria-expanded');
      eq(binAuto, 'true', 'binned-only hit auto-expands Idea bin section');
      eq(await page.locator('.pb-find-bin-hit').first().getAttribute('data-hit-address'), 'site/old-footer', 'binned page found by name');

      // (g) No match + Clear search leaves camera untouched
      const camBeforeNoMatch = await page.locator('.board-plane').evaluate((el) => el.style.transform);
      await page.locator('.pb-find input').fill('zzz-no-such-page');
      await page.locator('.pb-find-empty').waitFor();
      await settleFrames(page, 2);
      await shot(page, '05-board-search-nomatch-1440');
      eq(await page.locator('.pb-find-tally').textContent(), '0 hits', 'no match shows 0 hits tally');
      ok((await page.locator('.pb-find-empty').textContent()).includes('No matches'), 'no match state shows No matches');
      eq(await page.locator('.board-plane').evaluate((el) => el.style.transform), camBeforeNoMatch, 'no match leaves camera untouched');
      await page.getByRole('button', { name: 'Clear search', exact: true }).click();
      eq(await page.locator('.pb-find input').inputValue(), '', 'Clear search empties field');
      ok(await page.locator('.pb-find input').evaluate((el) => document.activeElement === el), 'Clear search keeps field open and focused');

      // ─────────────────────────────────────────────────────────────────────────
      // 4. Area jump keeps older built pages folded (test on `app` before unfolding)
      // ─────────────────────────────────────────────────────────────────────────
      eq(await page.locator('[data-board-key="app/foot-lines"]').count(), 0, 'app/foot-lines starts folded before search jump');
      await page.locator('.pb-find input').fill('app');
      await page.keyboard.press('Enter');
      await page.locator('.pb-find').waitFor({ state: 'detached' });
      await page.waitForFunction(() => {
        const region = document.querySelector('section[data-area="app"]');
        const port = document.querySelector('.pb-port');
        if (!region || !port) return false;
        const tools = document.querySelector('.pb-tools')?.getBoundingClientRect();
        const pr = port.getBoundingClientRect();
        const left = tools ? Math.max(0, tools.right - pr.left + 8) : 0;
        const cx = pr.left + left + (port.clientWidth - left) / 2;
        const cy = pr.top + port.clientHeight / 2;
        const r = region.getBoundingClientRect();
        return Math.abs(r.left + r.width / 2 - cx) <= 1.5 && Math.abs(r.top + r.height / 2 - cy) <= 1.5;
      });
      await waitBoardAnimations(page);
      eq(await page.locator('[data-board-key="app/foot-lines"]').count(), 0, 'choosing an area keeps older built pages folded');
      await shot(page, '07-board-enter-area-1440');

      // ─────────────────────────────────────────────────────────────────────────
      // 5. Arrow navigation + Enter on folded built page -> unfolds, glides, frames
      //    within 1px of rule, applies still selection glow
      // ─────────────────────────────────────────────────────────────────────────
      await page.locator('.pb-find-key').click();
      await page.locator('.pb-find input').fill('foot');
      // ArrowDown to second hit (site/footer), ArrowUp back to first hit (app/foot-lines).
      await page.keyboard.press('ArrowDown');
      eq(await page.locator('.pb-find-hit[data-chosen]').getAttribute('data-hit-address'), 'site/footer', 'ArrowDown moves selection to second hit');
      await page.keyboard.press('ArrowUp');
      eq(await page.locator('.pb-find-hit[data-chosen]').getAttribute('data-hit-address'), 'app/foot-lines', 'ArrowUp moves selection back to first hit');

      // Press Enter to jump to folded app/foot-lines.
      await page.keyboard.press('Enter');
      await page.locator('.pb-find').waitFor({ state: 'detached' });
      await page.locator('[data-board-key="app/foot-lines"] > .kit-tile[data-selected]').waitFor();
      // Wait for the 200ms camera glide and 180ms arrival glow to finish (no arbitrary sleeps: wait for transform stability).
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-board-key="app/foot-lines"]');
        if (!el) return false;
        const port = document.querySelector('.pb-port');
        const tools = document.querySelector('.pb-tools')?.getBoundingClientRect();
        const pr = port.getBoundingClientRect();
        const left = tools ? Math.max(0, tools.right - pr.left + 8) : 0;
        const cx = pr.left + left + (port.clientWidth - left) / 2;
        const cy = pr.top + port.clientHeight / 2;
        const r = el.getBoundingClientRect();
        return Math.abs(r.left + r.width / 2 - cx) <= 1.2 && Math.abs(r.top + r.height / 2 - cy) <= 1.2;
      });
      await waitBoardAnimations(page);
      await shot(page, '06-board-enter-page-1440');

      const framedMetrics = await page.evaluate(() => {
        const tileWrap = document.querySelector('[data-board-key="app/foot-lines"]');
        const tile = tileWrap.querySelector(':scope > .kit-tile');
        const port = document.querySelector('.pb-port');
        const plane = document.querySelector('.board-plane');
        const tools = document.querySelector('.pb-tools')?.getBoundingClientRect();
        const pr = port.getBoundingClientRect();
        const left = tools ? Math.max(0, tools.right - pr.left + 8) : 0;
        const roomW = port.clientWidth - left;
        const roomH = port.clientHeight;
        const expectedZ = Math.min(1, (roomW - 48) / tileWrap.offsetWidth, (roomH - 48) / tileWrap.offsetHeight);
        const actualZ = Number(plane.dataset.zoom);
        const r = tileWrap.getBoundingClientRect();
        const dx = Math.abs(r.left + r.width / 2 - (pr.left + left + roomW / 2));
        const dy = Math.abs(r.top + r.height / 2 - (pr.top + roomH / 2));
        const glow = getComputedStyle(tile).boxShadow;
        return {
          dx,
          dy,
          dz: Math.abs(actualZ - expectedZ),
          selected: tile.hasAttribute('data-selected'),
          hasGlow: glow.includes('156, 196, 248'),
          focused: document.activeElement === tile,
        };
      });
      ok(framedMetrics.dx <= 1 && framedMetrics.dy <= 1, `framed card center within 1px (dx=${framedMetrics.dx.toFixed(2)}, dy=${framedMetrics.dy.toFixed(2)})`);
      ok(framedMetrics.dz <= 0.005, `framed zoom matches rule min(1, (room-48)/size) (dz=${framedMetrics.dz.toFixed(4)})`);
      ok(framedMetrics.selected && framedMetrics.hasGlow, 'framed card carries still selection glow');
      ok(framedMetrics.focused, 'framed card takes focus');

      // ─────────────────────────────────────────────────────────────────────────
      // 5b. Page note jump (opens leaf at note), Project note jump (opens Notes
      //     leaving camera alone), Binned jump (opens Idea bin)
      // ─────────────────────────────────────────────────────────────────────────

      // Page note jump: search "Keep the foot clear" -> frames app/pane-attention and opens its leaf.
      await page.locator('.pb-find-key').click();
      await page.locator('.pb-find input').fill('Keep the foot clear');
      await page.locator('.pb-find-hit[data-hit-kind="note"][data-hit-address="app/pane-attention"]').click();
      await page.locator('[data-board-key="app/pane-attention"] .pb-open').waitFor();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-board-key="app/pane-attention"]');
        const port = document.querySelector('.pb-port');
        if (!el || !port) return false;
        const tools = document.querySelector('.pb-tools')?.getBoundingClientRect();
        const pr = port.getBoundingClientRect();
        const left = tools ? Math.max(0, tools.right - pr.left + 8) : 0;
        const r = el.getBoundingClientRect();
        return Math.abs(r.left + r.width / 2 - (pr.left + left + (port.clientWidth - left) / 2)) <= 1.5;
      });
      await waitBoardAnimations(page);
      ok(await page.locator('[data-board-key="app/pane-attention"] .pb-open').textContent().then((t) => t.includes('Keep the foot clear.')),
        'choosing a page note frames its card with its leaf open at the note');
      await shot(page, '08-board-enter-page-note-1440');

      // Multi-note card jump to second note ("lantern-anchor") opens leaf at that note.
      await page.locator('.pb-find-key').click();
      await page.locator('.pb-find input').fill('lantern-anchor');
      await page.locator('.pb-find-hit[data-hit-kind="note"][data-hit-address="app/tab-order"]').click();
      await page.locator('[data-board-key="app/tab-order"] .pb-open').waitFor();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-board-key="app/tab-order"]');
        const port = document.querySelector('.pb-port');
        if (!el || !port) return false;
        const tools = document.querySelector('.pb-tools')?.getBoundingClientRect();
        const pr = port.getBoundingClientRect();
        const left = tools ? Math.max(0, tools.right - pr.left + 8) : 0;
        const r = el.getBoundingClientRect();
        return Math.abs(r.left + r.width / 2 - (pr.left + left + (port.clientWidth - left) / 2)) <= 1.5;
      });
      await waitBoardAnimations(page);
      ok(await page.locator('[data-board-key="app/tab-order"] .pb-open').textContent().then((t) => t.includes('lantern-anchor')),
        'multi-note card leaf opens showing the matched note');

      // Project note jump: opens Notes pane on that note and leaves camera alone.
      const camBeforeProjectNote = await page.locator('.board-plane').evaluate((el) => el.style.transform);
      await page.locator('.pb-find-key').click();
      await page.locator('.pb-find input').fill('foot of the window');
      await page.locator('.pb-find-hit[data-hit-kind="note"][data-hit-address="Project"]').click();
      await page.locator('aside[aria-label="Project notes"] .pb-project-note[data-selected]').waitFor();
      await waitBoardAnimations(page);
      eq(await page.locator('.board-plane').evaluate((el) => el.style.transform), camBeforeProjectNote, 'project note hit leaves camera alone');
      ok((await page.locator('aside[aria-label="Project notes"] .pb-project-note[data-selected]').textContent()).includes('Check the foot of the window.'),
        'project note hit opens Notes pane on the matched note');
      await shot(page, '09-board-enter-project-note-1440');
      await page.keyboard.press('Escape');
      await page.locator('aside[aria-label="Project notes"]').waitFor({ state: 'detached' });

      // Binned hit: opens Idea bin pane on that entry.
      await page.locator('.pb-find-key').click();
      await page.locator('.pb-find input').fill('old-footer');
      await page.locator('.pb-find-bin-hit[data-hit-address="site/old-footer"]').click();
      await page.locator('aside[aria-label="Idea bin"] [aria-label="site/old-footer"][data-selected]').waitFor();
      await waitBoardAnimations(page);
      await shot(page, '10-board-enter-bin-1440');
      await page.keyboard.press('Escape');
      await page.locator('aside[aria-label="Idea bin"]').waitFor({ state: 'detached' });

      // ─────────────────────────────────────────────────────────────────────────
      // 6. "/" refusal checks: area rename field, note writer, Statistics, dialog
      // ─────────────────────────────────────────────────────────────────────────
      // Frame area `app` so its heading and cards are cleanly inside the viewport.
      await page.locator('.pb-find-key').click();
      await page.locator('.pb-find input').fill('app');
      await page.keyboard.press('Enter');
      await page.locator('.pb-find').waitFor({ state: 'detached' });
      await page.waitForFunction(() => {
        const h = document.querySelector('section[data-area="app"] h2 button')?.getBoundingClientRect();
        const p = document.querySelector('.pb-port')?.getBoundingClientRect();
        return h && p && h.left >= p.left && h.top >= p.top && h.right <= p.right && h.bottom <= p.bottom;
      });
      await waitBoardAnimations(page);
      // (a) Area rename field
      await page.locator('section[data-area="app"] h2 button').click();
      await page.getByRole('button', { name: 'Rename area', exact: true }).click();
      const renameInput = page.locator('.pb-rename-field input');
      await renameInput.waitFor();
      await renameInput.focus();
      await page.keyboard.press('/');
      eq(await page.locator('.pb-find').count(), 0, '"/" is refused inside area rename field');
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();

      // (b) Note writer (T tool -> click card)
      await page.locator('.pb-port').focus();
      await page.locator('.kit-rail button[aria-label="Write"]').click();
      await page.locator('[data-board-key="app/sidebar-head"] > .kit-tile').click();
      const noteWriter = page.locator('.pb-entry[data-writing] [contenteditable=true]');
      await noteWriter.waitFor();
      await noteWriter.focus();
      await page.keyboard.type('draft/note');
      eq(await page.locator('.pb-find').count(), 0, '"/" is refused while writing a note');
      // Clear draft text before Escape so we do not add a stray note to app/sidebar-head.
      await noteWriter.evaluate((el) => { el.textContent = ''; el.dispatchEvent(new Event('input', { bubbles: true })); });
      await page.keyboard.press('Escape');
      await noteWriter.waitFor({ state: 'detached' });

      // (c) Statistics view
      await page.getByRole('button', { name: 'Statistics', exact: true }).click();
      await page.locator('.st-hd').waitFor();
      await page.locator('.st-hd').click();
      await page.keyboard.press('/');
      eq(await page.locator('.pb-find').count(), 0, '"/" is refused in Statistics view');
      await page.getByRole('button', { name: 'Board', exact: true }).click();
      await page.locator('.pb-port').waitFor();

      // (d) Open Send to agent dialog
      await page.locator('[data-board-key="app/sidebar-head"] > .kit-tile').click();
      await page.getByRole('button', { name: 'Send to agent', exact: true }).click();
      await page.locator('dialog[open]').waitFor();
      await page.keyboard.press('/');
      eq(await page.locator('.pb-find').count(), 0, '"/" is refused while a dialog is open');
      await page.keyboard.press('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'detached' });

      // ─────────────────────────────────────────────────────────────────────────
      // 7. List view with 40 pages at 1440: folds, notes, sentences, hover stability,
      //    open by click, Show on board, filter in place + undo, persistence across views & reload
      // ─────────────────────────────────────────────────────────────────────────
      await page.getByRole('button', { name: 'List', exact: true }).click();
      await page.locator('.pb-list').waitFor();
      // Wait for visible rows' thumbnails and extracted sentences to settle.
      await page.waitForFunction(() => {
        const desc = document.querySelector('[data-list-key="app/sidebar-head"] .pb-list-desc');
        return desc && desc.textContent.trim() === 'Drag projects into order.';
      });
      await settleFrames(page, 3);

      // Check initial fold state on 40-page board: first area (app) open, other 5 folded.
      const initialFolds = await page.evaluate(() =>
        [...document.querySelectorAll('.pb-list-area')].map((b) => ({
          label: b.querySelector('b')?.textContent?.trim(),
          count: b.querySelector('small')?.textContent?.trim(),
          open: b.getAttribute('aria-expanded'),
        })),
      );
      deepEq(
        initialFolds,
        [
          { label: 'app', count: '10', open: 'true' },
          { label: 'core', count: '7', open: 'false' },
          { label: 'docs', count: '6', open: 'false' },
          { label: 'host', count: '5', open: 'false' },
          { label: 'lab', count: '4', open: 'false' },
          { label: 'site', count: '8', open: 'false' },
        ],
        'List lists all 6 areas alphabetically with first open and 5 folded on a 40-page board',
      );

      // Unfold notes under app/pane-attention via shared SettingsFold.
      await page.locator('[data-list-key="app/pane-attention"] .pb-list-notes-key').click();
      await page.locator('[data-list-entry="app/pane-attention"] .pb-list-leaf').waitFor();
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.activeElement?.blur());
      await waitBoardAnimations(page);
      ok((await page.locator('[data-list-entry="app/pane-attention"] .pb-list-leaf').textContent()).includes('Keep the foot clear.'),
        'notes unfold under the page that holds them');
      await shot(page, '13-list-40-1440');

      // Check List columns at 1440 with 40 pages (app open + open core, docs, lab to test all 6 still kinds!).
      await assertListLayout(page, 'List 40 @ 1440', {
        expectAtLeastRows: 10,
        checkSentences: {
          'app/sidebar-head': 'Drag projects into order.',
          'app/text-fields': 'Fine grain clears as you type.',
          'app/foot-lines': 'Undo moves to the title bar.',
        },
      });
      deepEq((await page.evaluate(inspectFlat)).nested, [], 'List view @ 1440 has zero nested boxes');
      await assertTypeRoles(page, '.pb-list', 'List 40 @ 1440');
      checks++;

      // Verify sentence rule on >= 5 different still kinds (HTML, Markdown, plain text, OpenAPI, SVG <desc>, and textless sketch/mermaid/SQL).
      for (const areaName of ['core', 'docs', 'lab']) {
        await page.locator(`[data-list-area="${areaName}"] > .pb-list-area`).click();
      }
      await waitBoardAnimations(page);
      // Scroll through the List so IntersectionObserver loads sentences for core, docs, and lab rows.
      for (const addr of ['core/wire-notes', 'core/openapi-spec', 'core/state-graph', 'core/storage-schema', 'docs/board-guide', 'lab/lane-diagram', 'lab/blank-sketch']) {
        await page.locator(`[data-list-key="${addr}"]`).scrollIntoViewIfNeeded();
        await settleFrames(page, 2);
      }
      await page.waitForFunction(() => {
        const get = (k) => document.querySelector(`[data-list-key="${k}"] .pb-list-desc`)?.textContent?.trim();
        return (
          get('core/wire-notes') === 'Frames arrive in order over one local socket.' &&
          get('core/openapi-spec') === 'Control projects, sessions and pages over the local bridge.' &&
          get('docs/board-guide') === 'Search every page, area and note with a slash.' &&
          get('lab/lane-diagram') === 'Three lanes run side by side without blocking.'
        );
      });
      const sentenceChecks = await page.evaluate(() => {
        const get = (k) => document.querySelector(`[data-list-key="${k}"] .pb-list-desc`)?.textContent?.trim() ?? null;
        return {
          html: get('app/sidebar-head'),
          plain: get('core/wire-notes'),
          openapi: get('core/openapi-spec'),
          markdown: get('docs/board-guide'),
          svgDesc: get('lab/lane-diagram'),
          sketchEmpty: get('lab/blank-sketch'),
          mermaidEmpty: get('core/state-graph'),
          sqlEmpty: get('core/storage-schema'),
        };
      });
      eq(sentenceChecks.html, 'Drag projects into order.', 'sentence rule: HTML prose skips repeated h1 title');
      eq(sentenceChecks.plain, 'Frames arrive in order over one local socket.', 'sentence rule: plain text skips title and cuts at sentence end');
      eq(sentenceChecks.openapi, 'Control projects, sessions and pages over the local bridge.', 'sentence rule: OpenAPI info description extracted');
      eq(sentenceChecks.markdown, 'Search every page, area and note with a slash.', 'sentence rule: Markdown extracts first prose sentence');
      eq(sentenceChecks.svgDesc, 'Three lanes run side by side without blocking.', 'sentence rule: SVG <desc> extracted');
      eq(sentenceChecks.sketchEmpty, '', 'sentence rule: textless sketch leaves cell empty (no placeholder)');
      eq(sentenceChecks.mermaidEmpty, '', 'sentence rule: Mermaid diagram leaves cell empty');
      eq(sentenceChecks.sqlEmpty, '', 'sentence rule: SQL DDL leaves cell empty');

      // Refold core, docs, lab back to initial folds and verify row key stability on hover (no size/position shift).
      for (const areaName of ['core', 'docs', 'lab']) {
        await page.locator(`[data-list-area="${areaName}"] > .pb-list-area`).click();
      }
      await waitBoardAnimations(page);
      await page.locator('.pb-list-scroll').evaluate((el) => { el.scrollTop = 0; });
      await settleFrames(page, 2);

      const rowWithNotes = page.locator('[data-list-key="app/sidebar-head"]');
      const beforeHover = await rowWithNotes.evaluate((row) => {
        const notesKey = row.querySelector('.pb-list-notes-key').getBoundingClientRect();
        const boardKey = row.querySelector('.pb-list-board-key');
        const br = boardKey.getBoundingClientRect();
        return {
          notes: { x: notesKey.x, y: notesKey.y, w: notesKey.width, h: notesKey.height },
          board: { x: br.x, y: br.y, w: br.width, h: br.height },
          boardVis: getComputedStyle(boardKey).visibility,
        };
      });
      eq(beforeHover.boardVis, 'hidden', 'Show on board is hidden at rest');
      await rowWithNotes.hover();
      await settleFrames(page, 2);
      const afterHover = await rowWithNotes.evaluate((row) => {
        const notesKey = row.querySelector('.pb-list-notes-key').getBoundingClientRect();
        const boardKey = row.querySelector('.pb-list-board-key');
        const br = boardKey.getBoundingClientRect();
        return {
          notes: { x: notesKey.x, y: notesKey.y, w: notesKey.width, h: notesKey.height },
          board: { x: br.x, y: br.y, w: br.width, h: br.height },
          boardVis: getComputedStyle(boardKey).visibility,
        };
      });
      eq(afterHover.boardVis, 'visible', 'Show on board appears on hover');
      ok(
        Math.abs(afterHover.notes.x - beforeHover.notes.x) < 0.5 &&
          Math.abs(afterHover.notes.w - beforeHover.notes.w) < 0.5 &&
          Math.abs(afterHover.board.w - beforeHover.board.w) < 0.5 &&
          Math.abs(afterHover.board.x - beforeHover.board.x) < 0.5,
        'hovering a List row never changes size or shifts any key on the row',
      );
      await shot(page, '15-list-hover-show-on-board-1440');
      await page.mouse.move(0, 0);

      // Open by click: clicking a List row opens the page as a tab.
      await page.locator('[data-list-key="app/text-fields"]').click();
      await page.locator('.tabw.page-tab.on').waitFor();
      ok((await page.locator('.tabw.page-tab.on').textContent()).includes('Text fields'), 'clicking a List row opens the page as a tab');
      await page.getByRole('tab', { name: 'Project', exact: true }).first().click();
      await page.locator('.pb-list').waitFor();

      // Scroll and fold state before filtering (and for persistence checks).
      await page.locator('[data-list-area="site"] > .pb-list-area').click();
      await waitBoardAnimations(page);
      const savedScroll = 240;
      await page.locator('.pb-list-scroll').evaluate((el, y) => { el.scrollTop = y; }, savedScroll);
      await page.waitForFunction((y) => Math.abs(document.querySelector('.pb-list-scroll').scrollTop - y) < 2, savedScroll);
      await settleFrames(page, 2);

      // Filter List in place via "/": non-matching areas fold away, matching page notes unfold, Notes & Idea bin folds show.
      await page.locator('.pb-list-scroll').focus();
      await page.keyboard.press('/');
      await page.locator('.pb-find-list input').waitFor();
      await page.locator('.pb-find-list input').fill('foot');
      await page.locator('.pb-find-list .pb-find-tally').waitFor();
      await waitBoardAnimations(page);
      await shot(page, '16-list-filter-foot-1440');

      const filteredList = await page.evaluate(() => ({
        areas: [...document.querySelectorAll('.pb-list-group')].map((g) => g.dataset.listArea),
        paneNoteVisible: !!document.querySelector('[data-list-entry="app/pane-attention"] .pb-list-leaf') &&
          !document.querySelector('[data-list-entry="app/pane-attention"] .settings-fold')?.hasAttribute('inert'),
        projectNoteVisible: document.querySelector('[data-list-area="__notes"] .pb-list-leaf')?.textContent?.includes('Check the foot of the window.'),
        binCount: document.querySelector('[data-list-area="__bin"] .pb-list-area small')?.textContent?.trim(),
        selectedKey: document.querySelector('.pb-list-row[data-selected]')?.dataset.listKey,
      }));
      deepEq(filteredList.areas, ['app', 'site', '__notes', '__bin'], 'filtering in place hides non-matching areas and appends Notes & Idea bin groups');
      ok(filteredList.paneNoteVisible, 'matching page note unfolds automatically under its page');
      ok(filteredList.projectNoteVisible, 'matching project note appears under Notes group');
      eq(filteredList.binCount, '1', 'matching binned item appears under Idea bin fold');
      eq(filteredList.selectedKey, 'app/foot-lines', 'first filtered match selected automatically');

      // Chosen row uses a calm wash + subtle glow (no bright border/outline ring) and keeps keyboard focus visible.
      const chosenStyle = await page.evaluate(() => {
        const row = document.querySelector('.pb-list-row[data-selected]');
        const cs = getComputedStyle(row);
        return {
          boxShadow: cs.boxShadow,
          radius: cs.borderTopLeftRadius,
          bgImage: cs.backgroundImage,
          bgColor: cs.backgroundColor,
        };
      });
      eq(chosenStyle.boxShadow, 'none', 'chosen List row has no drawn ring or box shadow frame');
      eq(chosenStyle.radius, '0px', 'chosen List row stays flat between hairlines without box corners');
      ok(chosenStyle.bgImage !== 'none' || chosenStyle.bgColor !== 'rgba(0, 0, 0, 0)', 'chosen List row carries a visible selection wash');
      await page.keyboard.press('Enter');
      await settleFrames(page, 2);
      const focusCheck = await page.evaluate(() => {
        const row = document.querySelector('.pb-list-row[data-selected]');
        const cs = getComputedStyle(row);
        return {
          focused: document.activeElement === row,
          kbdFocus: row.matches(':focus-visible, [data-kbd-focus]:focus'),
          outlineWidth: parseFloat(cs.outlineWidth),
          outlineStyle: cs.outlineStyle,
        };
      });
      ok(focusCheck.focused && focusCheck.kbdFocus, 'Enter from List search moves keyboard focus onto the chosen row');
      ok(focusCheck.outlineStyle !== 'none' && focusCheck.outlineWidth >= 1.5, 'keyboard focus remains visible on a selected List row');
      await page.locator('.pb-find-list input').focus();

      // Test "Show on board" from filtered List: switches to Board, unfolds folded app/foot-lines, frames within 1px, keeps List filter on return!
      await page.locator('[data-list-key="app/foot-lines"] .pb-list-board-key').click();
      await page.locator('.pb-port').waitFor();
      await page.locator('[data-board-key="app/foot-lines"] > .kit-tile[data-selected]').waitFor();
      await page.waitForFunction(() => {
        const el = document.querySelector('[data-board-key="app/foot-lines"]');
        const port = document.querySelector('.pb-port');
        if (!el || !port) return false;
        const tools = document.querySelector('.pb-tools')?.getBoundingClientRect();
        const pr = port.getBoundingClientRect();
        const left = tools ? Math.max(0, tools.right - pr.left + 8) : 0;
        const r = el.getBoundingClientRect();
        return Math.abs(r.left + r.width / 2 - (pr.left + left + (port.clientWidth - left) / 2)) <= 1.2;
      });
      ok(await page.locator('[data-board-key="app/foot-lines"] > .kit-tile[data-selected]').count() === 1, 'Show on board switches to Board, frames and marks the card');

      // Return to List: filter is still active; pressing Escape clears filter and restores pre-filter folds & scroll!
      await page.getByRole('button', { name: 'List', exact: true }).click();
      await page.locator('.pb-find-list input').waitFor();
      eq(await page.locator('.pb-find-list input').inputValue(), 'foot', 'returning to List preserves active filter');

      // Check no-match state in List before clearing.
      await page.locator('.pb-find-list input').fill('zzz-no-hit');
      await page.locator('.pb-list-empty').waitFor();
      await settleFrames(page, 2);
      await shot(page, '18-list-filter-nomatch-1440');

      // Press Escape in List search: clears filter, restores pre-filter folds (app + site open, other 4 closed) and scrollTop!
      await page.keyboard.press('Escape');
      await page.locator('.pb-find-list').waitFor({ state: 'detached' });
      await waitBoardAnimations(page);
      const afterClear = await page.evaluate(() => ({
        openAreas: [...document.querySelectorAll('.pb-list-area')].map((b) => [b.querySelector('b')?.textContent?.trim(), b.getAttribute('aria-expanded')]),
        scrollTop: document.querySelector('.pb-list-scroll').scrollTop,
      }));
      deepEq(
        afterClear.openAreas,
        [
          ['app', 'true'],
          ['core', 'false'],
          ['docs', 'false'],
          ['host', 'false'],
          ['lab', 'false'],
          ['site', 'true'],
        ],
        'clearing List filter restores exact pre-filter area folds',
      );
      ok(Math.abs(afterClear.scrollTop - savedScroll) <= 2, `clearing List filter restores pre-filter scrollTop (${afterClear.scrollTop} vs ${savedScroll})`);

      // Check Board -> List -> Board -> List keeps scroll position & folds.
      await page.getByRole('button', { name: 'Board', exact: true }).click();
      await page.locator('.pb-port').waitFor();
      await page.getByRole('button', { name: 'List', exact: true }).click();
      await page.locator('.pb-list-scroll').waitFor();
      await settleFrames(page, 2);
      const afterSwitch = await page.evaluate(() => ({
        scrollTop: document.querySelector('.pb-list-scroll').scrollTop,
        siteOpen: document.querySelector('[data-list-area="site"] > .pb-list-area')?.getAttribute('aria-expanded'),
      }));
      eq(afterSwitch.siteOpen, 'true', 'area folds persist across Board <-> List view switches');
      ok(Math.abs(afterSwitch.scrollTop - savedScroll) <= 2, `scroll position persists across Board <-> List (${afterSwitch.scrollTop})`);

      // Check persistence across a full window reload for the same project!
      await page.reload();
      await workspaceReady(page);
      await page.evaluate(() => {
        if (window.__ws?.ui?.sidebar !== false) window.__ws?.command('sidebar');
      });
      await page.locator('.pb-list-scroll').waitFor();
      await page.locator('[data-list-key="app/sidebar-head"]').waitFor();
      await settleFrames(page, 3);
      const afterReload = await page.evaluate(() => ({
        scrollTop: document.querySelector('.pb-list-scroll').scrollTop,
        openAreas: [...document.querySelectorAll('.pb-list-area')].map((b) => [b.querySelector('b')?.textContent?.trim(), b.getAttribute('aria-expanded')]),
      }));
      eq(afterReload.openAreas.find(([k]) => k === 'site')[1], 'true', 'area folds persist across window reload');
      eq(afterReload.openAreas.find(([k]) => k === 'core')[1], 'false', 'collapsed folds persist across window reload');
      ok(Math.abs(afterReload.scrollTop - savedScroll) <= 2, `List scroll position persists across reload (${afterReload.scrollTop})`);
    } finally {
      await page.context().close();
    }

    // ───────────────────────────────────────────────────────────────────────────
    // 8. Narrow 948px and 560px panes with 40 pages (List, hover stability on
    //    noted & plain rows, middle-line alignment, and filtered List)
    // ───────────────────────────────────────────────────────────────────────────
    const checkNarrowHover = async (narrowPage, widthLabel, rowKey, picName) => {
      const row = narrowPage.locator(`[data-list-key="${rowKey}"]`);
      await narrowPage.mouse.move(0, 0);
      await narrowPage.evaluate(() => document.activeElement?.blur());
      await settleFrames(narrowPage, 2);
      const before = await row.evaluate((el) => {
        const state = el.querySelector(':scope > .kit-state').getBoundingClientRect();
        const notes = el.querySelector('.pb-list-notes-key')?.getBoundingClientRect() ?? null;
        const boardEl = el.querySelector('.pb-list-board-key');
        const board = boardEl.getBoundingClientRect();
        return {
          stateCy: state.top + state.height / 2,
          notes: notes && { x: notes.x, y: notes.y, w: notes.width, h: notes.height, cy: notes.top + notes.height / 2 },
          board: { x: board.x, y: board.y, w: board.width, h: board.height, cy: board.top + board.height / 2 },
          boardVis: getComputedStyle(boardEl).visibility,
        };
      });
      eq(before.boardVis, 'hidden', `${widthLabel} ${rowKey}: Show on board hidden at rest`);
      if (before.notes) {
        ok(Math.abs(before.notes.cy - before.stateCy) <= 1, `${widthLabel} ${rowKey}: notes key centred at rest (delta=${Math.abs(before.notes.cy - before.stateCy).toFixed(2)}px)`);
      }
      await row.hover();
      await settleFrames(narrowPage, 2);
      const after = await row.evaluate((el) => {
        const state = el.querySelector(':scope > .kit-state').getBoundingClientRect();
        const notes = el.querySelector('.pb-list-notes-key')?.getBoundingClientRect() ?? null;
        const boardEl = el.querySelector('.pb-list-board-key');
        const board = boardEl.getBoundingClientRect();
        return {
          stateCy: state.top + state.height / 2,
          notes: notes && { x: notes.x, y: notes.y, w: notes.width, h: notes.height, cy: notes.top + notes.height / 2 },
          board: { x: board.x, y: board.y, w: board.width, h: board.height, cy: board.top + board.height / 2 },
          boardVis: getComputedStyle(boardEl).visibility,
        };
      });
      eq(after.boardVis, 'visible', `${widthLabel} ${rowKey}: Show on board visible on hover`);
      ok(
        Math.abs(after.board.x - before.board.x) < 0.5 &&
          Math.abs(after.board.y - before.board.y) < 0.5 &&
          Math.abs(after.board.w - before.board.w) < 0.5 &&
          Math.abs(after.board.h - before.board.h) < 0.5,
        `${widthLabel} ${rowKey}: Show on board keeps size and place on hover`,
      );
      ok(Math.abs(after.board.cy - after.stateCy) <= 1, `${widthLabel} ${rowKey}: Show on board sits on middle line`);
      if (before.notes && after.notes) {
        ok(
          Math.abs(after.notes.x - before.notes.x) < 0.5 &&
            Math.abs(after.notes.y - before.notes.y) < 0.5 &&
            Math.abs(after.notes.w - before.notes.w) < 0.5 &&
            Math.abs(after.notes.h - before.notes.h) < 0.5,
          `${widthLabel} ${rowKey}: notes key keeps size and place on hover`,
        );
        ok(Math.abs(after.notes.cy - after.stateCy) <= 1, `${widthLabel} ${rowKey}: notes key stays centred on hover`);
      }
      if (picName) await shot(narrowPage, picName);
      await narrowPage.mouse.move(0, 0);
    };

    const page948 = await openWorkspace({ width: 948, height: 900 });
    try {
      await page948.getByRole('button', { name: 'List', exact: true }).click();
      await page948.locator('.pb-list').waitFor();
      await page948.waitForFunction(() => document.querySelector('[data-list-key="app/sidebar-head"] .pb-list-desc')?.textContent?.trim() === 'Drag projects into order.');
      await page948.mouse.move(0, 0);
      await page948.evaluate(() => document.activeElement?.blur());
      await waitBoardAnimations(page948);
      await assertListLayout(page948, 'List 40 @ 948', { expectAtLeastRows: 10 });
      deepEq((await page948.evaluate(inspectFlat)).nested, [], 'List 40 @ 948 has zero nested boxes');
      await shot(page948, '21-list-40-948-rest');
      await checkNarrowHover(page948, '948', 'app/sidebar-head', '22-list-40-948-hover-noted');
      await checkNarrowHover(page948, '948', 'app/text-fields', null);
    } finally {
      await page948.context().close();
    }

    const page560 = await openWorkspace({ width: 560, height: 900 });
    try {
      await page560.getByRole('button', { name: 'List', exact: true }).click();
      await page560.locator('.pb-list').waitFor();
      await page560.waitForFunction(() => document.querySelector('[data-list-key="app/sidebar-head"] .pb-list-desc')?.textContent?.trim() === 'Drag projects into order.');
      await page560.locator('[data-list-key="app/pane-attention"] .pb-list-notes-key').click();
      await page560.locator('[data-list-entry="app/pane-attention"] .pb-list-leaf').waitFor();
      await page560.mouse.move(0, 0);
      await page560.evaluate(() => document.activeElement?.blur());
      await waitBoardAnimations(page560);
      await shot(page560, '14-list-40-560');
      await assertListLayout(page560, 'List 40 @ 560', { expectAtLeastRows: 10 });
      deepEq((await page560.evaluate(inspectFlat)).nested, [], 'List 40 @ 560 has zero nested boxes');
      await assertTypeRoles(page560, '.pb-list', 'List 40 @ 560');
      checks++;

      await checkNarrowHover(page560, '560', 'app/sidebar-head', '19-list-hover-noted-560');
      await checkNarrowHover(page560, '560', 'app/text-fields', '20-list-hover-plain-560');

      // Filter in place at 560px too.
      await page560.locator('.pb-find-key').click();
      await page560.locator('.pb-find-list input').fill('foot');
      await page560.locator('.pb-find-list .pb-find-tally').waitFor();
      await waitBoardAnimations(page560);
      await assertListLayout(page560, 'List 40 filtered @ 560', { expectAtLeastRows: 3 });
      await shot(page560, '17-list-filter-foot-560');
    } finally {
      await page560.context().close();
    }

    // ───────────────────────────────────────────────────────────────────────────
    // 9. 6-page fixture at 1440 and 560 (both areas open by default)
    // ───────────────────────────────────────────────────────────────────────────
    for (const width of [1440, 560]) {
      const p6 = await openWorkspace({ project: project6, width, height: 900 });
      try {
        await p6.getByRole('button', { name: 'List', exact: true }).click();
        await p6.locator('.pb-list').waitFor();
        await p6.waitForFunction(() => document.querySelector('[data-list-key="app/sidebar-head"] .pb-list-desc')?.textContent?.trim() === 'Drag projects into order.');
        await waitBoardAnimations(p6);
        await assertListLayout(p6, `List 6 @ ${width}`, { expectAtLeastRows: 6 });
        await shot(p6, `1${width === 1440 ? '1' : '2'}-list-6-${width}`);
      } finally {
        await p6.context().close();
      }
    }

    // ───────────────────────────────────────────────────────────────────────────
    // 10. "/" refused while terminal has focus (split pane with live terminal + board)
    // ───────────────────────────────────────────────────────────────────────────
    const splitPage = await openWorkspace({ width: 1280, height: 800, splitTerminal: true });
    try {
      await splitPage.evaluate((id) => window.__ws?.focusSession?.(id), terminalId);
      const xtermInput = splitPage.locator('.xterm-helper-textarea').first();
      await xtermInput.waitFor({ state: 'attached' });
      await xtermInput.focus();
      await splitPage.keyboard.press('/');
      eq(await splitPage.locator('.pb-find').count(), 0, '"/" is refused while a terminal has focus');
    } finally {
      await splitPage.context().close();
    }

    // ───────────────────────────────────────────────────────────────────────────
    // 11. Still mode (Effects: Still AND prefers-reduced-motion: reduce):
    //     camera jump lands immediately with zero glide frames and zero animations
    // ───────────────────────────────────────────────────────────────────────────
    for (const mode of ['effects-still', 'reduced-motion']) {
      const stillPage = await openWorkspace({
        width: 1440,
        height: 900,
        prefs: mode === 'effects-still' ? [{ id: 'motion_ambient', value: 'still', rev: 1 }] : [],
      });
      try {
        if (mode === 'reduced-motion') {
          await stillPage.emulateMedia({ reducedMotion: 'reduce' });
          await settleFrames(stillPage, 2);
        }
        eq(await stillPage.evaluate(() => document.documentElement.dataset.effects), 'still', `${mode}: root carries data-effects="still"`);
        await stillPage.locator('[data-board-key="app/sidebar-head"]').waitFor();
        await stillPage.locator('.pb-find-key').click();
        await stillPage.locator('.pb-find input').fill('app/foot-lines');
        // Record boardview events fired synchronously on Enter (must be <= 1 immediate snap, never a multi-frame glide).
        await stillPage.evaluate(() => {
          window.__glideCount = 0;
          document.querySelector('.pb-port').addEventListener('boardview', () => { window.__glideCount++; });
        });
        await stillPage.keyboard.press('Enter');
        await stillPage.locator('[data-board-key="app/foot-lines"] > .kit-tile[data-selected]').waitFor();
        await settleFrames(stillPage, 1);
        const stillResult = await stillPage.evaluate(() => {
          const el = document.querySelector('[data-board-key="app/foot-lines"]');
          const tile = el.querySelector(':scope > .kit-tile');
          const port = document.querySelector('.pb-port');
          const tools = document.querySelector('.pb-tools')?.getBoundingClientRect();
          const pr = port.getBoundingClientRect();
          const left = tools ? Math.max(0, tools.right - pr.left + 8) : 0;
          const r = el.getBoundingClientRect();
          const dx = Math.abs(r.left + r.width / 2 - (pr.left + left + (port.clientWidth - left) / 2));
          const dy = Math.abs(r.top + r.height / 2 - (pr.top + port.clientHeight / 2));
          const running = document.getAnimations().filter((a) => a.playState === 'running').length;
          return { dx, dy, running, arriving: el.hasAttribute('data-arriving'), glow: getComputedStyle(tile).boxShadow, glideCount: window.__glideCount };
        });
        ok(stillResult.dx <= 1 && stillResult.dy <= 1, `${mode}: framed card reaches exact end state immediately (dx=${stillResult.dx.toFixed(2)}, dy=${stillResult.dy.toFixed(2)})`);
        eq(stillResult.arriving, false, `${mode}: no arrival glow animation attribute set`);
        eq(stillResult.running, 0, `${mode}: zero running animations`);
        ok(stillResult.glideCount <= 2, `${mode}: instant snap rather than multi-frame glide (${stillResult.glideCount} boardview events)`);
        ok(stillResult.glow.includes('156, 196, 248'), `${mode}: still selection glow present immediately`);
      } finally {
        await stillPage.context().close();
      }
    }

    // Reach a card that initially has a tab stop but no mounted face.
    const remoteCard = await openWorkspace({width: 720, height: 900});
    try {
      const anchor = remoteCard.locator('.pb-anchor').last();
      await anchor.waitFor();
      const key = await anchor.getAttribute('data-board-key');
      eq(await anchor.getAttribute('role'), 'button', 'offscreen card keeps its role');
      ok((await anchor.getAttribute('aria-label')).includes(key), 'offscreen card keeps its name');
      await anchor.focus();
      const tile = remoteCard.locator('[data-board-key="' + key + '"] > .kit-tile');
      await tile.waitFor();
      await remoteCard.waitForFunction(key => document.activeElement?.closest('[data-board-key]')?.dataset.boardKey === key &&
        document.activeElement.matches('.kit-tile'), key);
      await remoteCard.keyboard.press('Space');
      await tile.locator('xpath=self::*[@data-selected]').waitFor();
      ok(await tile.isVisible(), 'Space selects a virtual card after keyboard focus');
      await settleFrames(remoteCard, 18);
      await shot(remoteCard, 'virtual-card-focus');
    } finally { await remoteCard.context().close(); }

    console.log(`PASS ${engineName} find-on-board-check (${checks} assertions${picDir ? `, pictures -> ${path.relative(process.cwd(), picDir)}` : ''})`);
  } finally {
    await browser.close();
    await server.close();
    await core.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
