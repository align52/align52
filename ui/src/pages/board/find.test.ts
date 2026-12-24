import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import type { BoardNote, BoardPage } from '../../../../core/proto/protocol.ts';
import { binnedItems } from './model.ts';
import {
  boardStateWord,
  buildListGroups,
  highlightMatches,
  searchBoard,
  shouldOpenBoardSearch,
  type SearchInput,
} from './find.ts';
import {
  extractSentence,
  extractSentenceFromNote,
  MAX_SENTENCE_CHARS,
  trimSentence,
} from './sentence.ts';
import { STREAK_FIXTURE } from '../forms/text/gallery/fixtures.ts';

function makePage(
  name: string,
  area: string | null,
  more: Partial<BoardPage> = {},
): BoardPage {
  return {
    name,
    area,
    title: more.title ?? name,
    state: 'truth',
    pieces: [],
    threads: [],
    anchors: [],
    files: [{ name: `${name}.html`, digest: '0'.repeat(64) }],
    form: 'html',
    maker: { agent: 'codex', session: null },
    version: `v-${name}`,
    time: 1000,
    described_files_changed: false,
    ...more,
  };
}

function makeNote(
  id: string,
  text: string,
  more: Partial<BoardNote> = {},
): BoardNote {
  return {
    id,
    text,
    maker: { agent: 'you', session: null },
    time: 2000,
    version: `nv-${id}`,
    on: null,
    binned: null,
    ...more,
  };
}

function sampleBoard(): SearchInput {
  const pages: BoardPage[] = [
    makePage('sidebar-head', 'app', {
      title: 'Sidebar projects',
      state: 'draft',
      maker: { agent: 'codex', session: null },
      time: 9000,
      touched: 9500,
    }),
    makePage('text-fields', 'app', {
      title: 'Text fields',
      state: 'draft',
      maker: { agent: 'claude', session: null },
      time: 8500,
    }),
    makePage('foot-lines', 'app', {
      title: 'Terminal foot lines',
      state: 'truth',
      maker: { agent: 'codex', session: null },
      time: 7000,
      pieces: [{ name: 'undo-bar', state: 'truth' }],
    }),
    makePage('pane-attention', 'app', {
      title: 'Pane attention',
      state: 'chosen',
      maker: { agent: 'codex', session: null },
      time: 7500,
    }),
    makePage('footer', 'site', {
      title: 'Site footer',
      state: 'truth',
      maker: { agent: 'claude', session: null },
      time: 6500,
    }),
    makePage('old-footer', 'site', {
      title: 'Footer links',
      state: 'idea_bin',
      maker: { agent: 'codex', session: null },
      time: 5000,
      binned: { by: { agent: 'codex', session: null }, at: 5500, reason: 'Superseded by footer' },
    }),
    makePage('standalone', null, {
      title: 'Release checklist',
      state: 'draft',
      maker: { agent: 'agy', session: null },
      time: 6000,
    }),
  ];
  const notes: BoardNote[] = [
    makeNote('n1', 'Keep the foot clear.', { on: 'app/pane-attention', maker: { agent: 'you', session: null }, time: 8000 }),
    makeNote('n2', 'Check the foot of the window.', { on: null, maker: { agent: 'claude', session: null }, time: 7200 }),
    makeNote('n3', 'Old footer spelling', {
      on: null,
      maker: { agent: 'you', session: null },
      time: 4000,
      binned: { by: { agent: 'you', session: null }, at: 4500 },
    }),
  ];
  return {
    areas: ['app', 'site'],
    pages,
    notes,
    bin: binnedItems(pages, null, notes),
  };
}

test('empty query returns recently changed live pages ordered by touched/time descending', () => {
  const res = searchBoard('', sampleBoard());
  assert.equal(res.live.length, 0);
  assert.equal(res.bin.length, 0);
  assert.equal(res.tally, '');
  assert.deepEqual(
    res.recent.map((r) => r.address),
    ['app/sidebar-head', 'app/text-fields', 'app/pane-attention', 'app/foot-lines', 'site/footer', 'standalone'],
  );
});

test('ranking orders exact name/address -> prefix -> name substring -> title -> notes -> metadata, with bin folded separately', () => {
  const board = sampleBoard();
  // Exact name beats prefix and title.
  const exact = searchBoard('footer', board);
  assert.equal(exact.live[0]?.kind, 'page');
  assert.equal(exact.live[0]?.address, 'site/footer');
  assert.equal(exact.bin[0]?.address, 'site/old-footer');

  // Query "foot": two name-prefix pages (newest first), then page note & project note (newest first), then binned hits separately.
  const foot = searchBoard('foot', board);
  assert.deepEqual(
    foot.live.map((h) => [h.kind, h.address]),
    [
      ['page', 'app/foot-lines'],
      ['page', 'site/footer'],
      ['note', 'app/pane-attention'],
      ['note', 'Project'],
    ],
  );
  assert.deepEqual(
    foot.bin.map((b) => [b.item.kind, b.address]),
    [
      ['page', 'site/old-footer'],
      ['note', 'n3'],
    ],
  );
  assert.equal(foot.tally, '4 live');

  // Exact address match.
  const byAddr = searchBoard('app/foot-lines', board);
  assert.equal(byAddr.live[0]?.address, 'app/foot-lines');
  assert.equal(byAddr.live[0]?.tier, 0);

  // Piece name exact match.
  const byPiece = searchBoard('undo-bar', board);
  assert.equal(byPiece.live[0]?.kind, 'page');
  assert.equal(byPiece.live[0]?.address, 'app/foot-lines');
  assert.equal(byPiece.live[0]?.kind === 'page' && byPiece.live[0].piece, 'undo-bar');
});

test('matches area, title, maker, state, binned-only, and no-hit states accurately', () => {
  const board = sampleBoard();

  // Exact area name ranks #1 ahead of member pages matched by area metadata.
  const areaRes = searchBoard('app', board);
  assert.equal(areaRes.live[0]?.kind, 'area');
  assert.equal(areaRes.live[0]?.address, 'app');
  assert.equal(areaRes.live[0]?.kind === 'area' && areaRes.live[0].total, 4);
  assert.equal(areaRes.live[0]?.kind === 'area' && areaRes.live[0].draft, 3);
  assert.ok(areaRes.live.slice(1).every((h) => h.kind === 'page' && h.page.area === 'app'));

  // Title-only match (word "checklist" is not in name "standalone").
  const titleRes = searchBoard('checklist', board);
  assert.deepEqual(titleRes.live.map((h) => h.address), ['standalone']);

  // Maker match ("claude" or "Claude Code" matches Claude pages before Claude notes).
  const makerRes = searchBoard('Claude Code', board);
  assert.deepEqual(
    makerRes.live.map((h) => [h.kind, h.address]),
    [
      ['page', 'app/text-fields'],
      ['page', 'site/footer'],
      ['note', 'Project'],
    ],
  );

  // State match ("being built" finds chosen page; "built" finds built/chosen pages).
  const buildingRes = searchBoard('being built', board);
  assert.deepEqual(buildingRes.live.map((h) => h.address), ['app/pane-attention']);
  assert.equal(boardStateWord('chosen'), 'Being built');
  assert.equal(boardStateWord('truth'), 'Built');

  // Binned-only match reports count in bin.
  const binOnly = searchBoard('old-footer', board);
  assert.equal(binOnly.live.length, 0);
  assert.deepEqual(binOnly.bin.map((b) => b.address), ['site/old-footer']);
  assert.equal(binOnly.tally, '1 in bin');

  // No match.
  const none = searchBoard('foot-lins', board);
  assert.equal(none.live.length, 0);
  assert.equal(none.bin.length, 0);
  assert.equal(none.tally, '0 hits');
});

test('tie-breaking uses newest change then address ascending', () => {
  const p1 = makePage('beta', 'app', { title: 'Widget', time: 5000 });
  const p2 = makePage('alpha', 'app', { title: 'Widget', time: 5000 });
  const p3 = makePage('gamma', 'app', { title: 'Widget', time: 5000, touched: 6000 });
  const res = searchBoard('widget', { areas: ['app'], pages: [p1, p2, p3], notes: [], bin: [] });
  assert.deepEqual(res.live.map((h) => h.address), ['app/gamma', 'app/alpha', 'app/beta']);
});

test('List grouping orders named areas, puts No area last, sorts draft -> chosen -> built, and filters in place', () => {
  const board = sampleBoard();
  const full = buildListGroups('', board);
  assert.equal(full.filtering, false);
  assert.deepEqual(full.areas.map((a) => a.label), ['app', 'site', 'No area']);
  assert.deepEqual(
    full.areas[0]!.pages.map((p) => p.name),
    ['sidebar-head', 'text-fields', 'pane-attention', 'foot-lines'],
  );

  const filtered = buildListGroups('foot', board);
  assert.equal(filtered.filtering, true);
  assert.deepEqual(filtered.areas.map((a) => [a.label, a.pages.map((p) => p.name)]), [
    ['app', ['foot-lines', 'pane-attention']],
    ['site', ['footer']],
  ]);
  assert.equal(filtered.areas[0]!.matchedNotes.get('app/pane-attention')?.length, 1);
  assert.equal(filtered.projectNotes.length, 1);
  assert.equal(filtered.bin.length, 2);
});

test('highlightMatches marks all case-insensitive tokens without overlapping', () => {
  assert.deepEqual(highlightMatches('Terminal foot lines', 'foot'), [
    { text: 'Terminal ', hit: false },
    { text: 'foot', hit: true },
    { text: ' lines', hit: false },
  ]);
  assert.deepEqual(highlightMatches('Footer links', 'foot'), [
    { text: 'Foot', hit: true },
    { text: 'er links', hit: false },
  ]);
});

test('slash shortcut predicate refuses editable fields, terminals, dialogs, Statistics, IME, and empty boards', () => {
  const base = {
    key: '/',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    inEditable: false,
    inTerminal: false,
    inDialogOrPopover: false,
    inStatistics: false,
    inLocalTab: false,
    writingNote: false,
    boardEmpty: false,
    insideBoard: true,
  };
  assert.equal(shouldOpenBoardSearch(base), true);
  assert.equal(shouldOpenBoardSearch({ ...base, inEditable: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, inTerminal: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, inDialogOrPopover: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, inStatistics: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, inLocalTab: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, writingNote: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, boardEmpty: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, insideBoard: false }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, isComposing: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, metaKey: true }), false);
  assert.equal(shouldOpenBoardSearch({ ...base, key: '?' }), false);
});

const parseDoc = (html: string) => parseHTML(html).document as unknown as Document;

test('sentence extraction handles HTML, Markdown, plain text, OpenAPI, SVG subtitles, long text, and stills without text', () => {
  // 1. HTML still with heading repeating title + lead paragraph.
  const htmlStartSet = '<!doctype html><html><body><h1>Start a set</h1><p>Swim four lengths at an even pace. Rest for two minutes.</p></body></html>';
  assert.equal(
    extractSentence({ markup: htmlStartSet }, 'Start a set', parseDoc),
    'Swim four lengths at an even pace.',
  );

  // 2. Markdown still (real STREAK_FIXTURE): skips H1 repeating title and extracts first sentence of paragraph,
  //    never cutting mid-word when longer than MAX_SENTENCE_CHARS.
  const streakSentence = extractSentenceFromNote(STREAK_FIXTURE.source, true, 'Streak counting rules');
  assert.ok(streakSentence.startsWith('Compute currentStreak on demand from checkIns[habitId]'), streakSentence);
  assert.ok(streakSentence.length <= MAX_SENTENCE_CHARS + 1, streakSentence);
  assert.ok(streakSentence.endsWith('…'), 'long sentence ends with ellipsis at word boundary: ' + streakSentence);
  assert.ok(!streakSentence.endsWith(' …'), 'no trailing space before ellipsis');

  // 3. Plain text note: skips first line repeating title, keeps decimals and filenames intact.
  const plain = 'Release 4.1\n\nAlign52 4.1 reads kit.css on demand. More details follow.';
  assert.equal(extractSentenceFromNote(plain, false, 'Release 4.1'), 'Align52 4.1 reads kit.css on demand.');

  // 4. Abbreviations like e.g. do not terminate the sentence early.
  assert.equal(
    trimSentence('Keep state files, e.g. index.json, inside the folder. Next line.', 'State'),
    'Keep state files, e.g. index.json, inside the folder.',
  );

  // 5. Title prefix separated by colon is stripped cleanly.
  assert.equal(
    trimSentence('Board search: find any page or note by typing.', 'Board search'),
    'find any page or note by typing.',
  );

  // 6. SVG still with subtitle <text> (like the board mockups).
  const svgCard = '<html><body><svg viewBox="0 0 252 158"><rect width="252" height="158"/><text>Sidebar projects</text><text>Drag projects into order.</text></svg></body></html>';
  assert.equal(extractSentence({ markup: svgCard }, 'Sidebar projects', parseDoc), 'Drag projects into order.');

  // 7. Stills without prose text return empty string (no placeholder words):
  //    a) Pure sketch SVG
  const sketch = '<html><body><svg class="align52-sketch" viewBox="0 0 400 300"><path d="M10 10 L100 100"/></svg></body></html>';
  assert.equal(extractSentence({ markup: sketch }, 'Sketch', parseDoc), '');
  //    b) Numeric SVG tile (like poolside-timer)
  const numericSvg = '<html><body><svg viewBox="0 0 400 225"><text>Poolside timer</text><text>46.9 s</text><text>Lane 1 Set 1</text></svg></body></html>';
  assert.equal(extractSentence({ markup: numericSvg }, 'Poolside timer', parseDoc), '');
  //    c) Rendered SQL/code block still
  const codeStill = '<html><body><div class="forms-code"><pre><code>CREATE TABLE swimmer (id INT);</code></pre></div></body></html>';
  assert.equal(extractSentence({ markup: codeStill }, 'Training schema', parseDoc), '');
  //    d) Rendered OpenAPI still WITH summary
  const apiStill = '<html><body><div class="forms-code"><p class="forms-code-summary">List sets from a training session.</p></div></body></html>';
  assert.equal(extractSentence({ markup: apiStill }, 'Poolside API', parseDoc), 'List sets from a training session.');
  //    e) Pure Mermaid diagram SVG
  const mermaidStill = '<html><body><svg class="ft-vector" viewBox="0 0 200 100"><text>Ready to start</text></svg></body></html>';
  assert.equal(extractSentence({ markup: mermaidStill }, 'Training states', parseDoc), '');
});
