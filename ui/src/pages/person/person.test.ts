import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSketch, sketchFirstWords } from './sketch.ts';
import {
  copyPageName,
  copyPagePrompt,
  defaultGiveDestination,
  formatSandboxReviewPrompt,
  giveDestinations,
  giveToNewSession,
  giveToResumedSession,
  giveToSession,
  makerOf,
  toGiveSessions,
  type SessionPromptBridge,
} from './give.ts';
import { resolveSketchAddress } from './names.ts';
import type { BoardNote, BoardPage } from '../../../../core/proto/protocol.ts';
import {
  computeRemarkEditorPlacement, coveredControls, piecesForStill, pieceAtPoint, placeCorners, resolvePieceName, truncateAtWord,
} from './piece.ts';
import { saveDrawing, saveSketchPage, UPLOAD_CHUNK, type PagesCaller } from './store.ts';
import { parseHTML } from 'linkedom';
import { promptTarget } from './workspace-bridge.ts';
import { liveSurfaceObscured, watchLiveSurfaceVisibility } from '../live-surface.ts';

test('named renewal and automatic names across the area, including piece addresses', () => {
  const options = { area: 'Screen', existing: ['screen/écran-du-bassin', 'screen/écran-du-bassin-option'] };
  const source = 'Écran du bassin';
  assert.equal(resolveSketchAddress(source, '', options).address, 'screen/écran-du-bassin-option-option');
  assert.equal(resolveSketchAddress(source, 'Screen/Écran du bassin', options).address, options.existing[0]);
});

test('drawings and sketches publish on the device link, with exact bytes and serialized same-name uploads', async () => {
  const offsets: number[] = [];
  let staged: number[] = [];
  const files: string[] = [];
  const caller: PagesCaller = {
    async upload({ bytes, offset }) {
      if (!offset) staged = [];
      assert.equal(offset, staged.length);
      assert.ok(bytes.length <= UPLOAD_CHUNK);
      staged.push(...bytes);
      offsets.push(offset);
      return null;
    },
    async edit({ edit, project_id }) {
      assert.equal(project_id, 'project');
      if (edit.kind !== 'show') throw Error('Expected a show edit.');
      assert.ok(!('maker' in edit));
      files.push(new TextDecoder().decode(Uint8Array.from(staged)));
      const address = [edit.area, edit.name].filter(Boolean).join('/');
      return `Showed ${address}${edit.fresh_name ? '-option' : ''} as a draft.`;
    },
  };
  const common = { projectId: 'project', caller, original: 'work/drawing', title: 'Long drawing' };
  const long = '<svg><title>Long drawing</title>' + 'é'.repeat(UPLOAD_CHUNK) + '</svg>';
  const [drawing] = await Promise.all([saveDrawing({ ...common, source: long }), saveDrawing({ ...common, source: '<svg/>' })]);
  assert.deepEqual(files, [long, '<svg/>']);
  assert.deepEqual(offsets, [0, UPLOAD_CHUNK, UPLOAD_CHUNK * 2, 0]);
  assert.equal(drawing.file, 'drawing.svg');
  assert.deepEqual(drawing.maker, { agent: 'you', session: null });
  const draft = blankSketch();
  draft.shapes.push({ kind: 'arrow', color: 0, x: 4, y: 4, w: 70, h: 40, text: '' });
  draft.labels.push({ color: 0, x: 8, y: 12, text: 'Start <here>' });
  assert.equal(sketchFirstWords(draft), 'Start <here>');
  const sketch = await saveSketchPage({ projectId: 'project', caller, draft, palette: ['currentColor'] });
  assert.equal(sketch.file, 'start-here.svg');
  assert.equal(sketch.address, 'start-here-option');
  assert.ok(files[2]?.includes('Start &lt;here&gt;'));
  assert.ok(files[2]?.includes('<line') && files[2]?.includes('<path'));
});

test('an upload failure skips show and the next save restarts cleanly', async () => {
  let edits = 0;
  let fail = true;
  const caller: PagesCaller = {
    async upload() { if (fail) throw Error('offline'); return null; },
    async edit() { edits++; return 'Showed work/notes as a draft.'; },
  };
  const input = { projectId: 'p', title: 'Keep my lines', source: '<svg/>', caller };
  await assert.rejects(saveDrawing(input), /offline/);
  assert.equal(edits, 0);
  fail = false;
  await saveDrawing(input);
  assert.equal(edits, 1);
});

test('only live supported sessions of this project get destinations', () => {
  const row = { agent: 'pi', project_id: 'p', state: 'idle' as const, id: 'pi', terminal_id: 'pi', thought_id: null, name: null };
  const rows = [row, { ...row, id: 'q', project_id: 'q' }, { ...row, agent: 'unknown' },
    { ...row, state: 'ended' as const }, { ...row, terminal_id: 'stopping' }, { ...row, terminal_id: 'gone' }];
  const running = { state: 'running' as const };
  assert.deepEqual(toGiveSessions('p', rows, new Map([['pi', running], ['stopping', running]]), undefined, new Set(['stopping'])),
    [{ id: 'pi', maker: 'pi', by: 'Pi', works: undefined, state: 'idle' }]);
});

test('copy and all session destinations receive the same single-line address and optional note', async () => {
  const writes: string[] = [];
  const bridge: SessionPromptBridge = {
    async writeClipboard(text) { writes.push(text); },
    async pasteIntoSession(id, text) { writes.push(id, text); return 'pasted'; },
    async resumeSession(project, id, text) { writes.push('resume', project, id, text); return 'queued'; },
    async startSessionWithPaste(project, agent, text) { writes.push(project, agent, text); return 'queued'; },
  };
  const address = 'interface/start-button/paper-option';
  await copyPageName(bridge, address);
  await copyPagePrompt(bridge, address);
  await copyPagePrompt(bridge, address, 'Keep this');
  await giveToSession(bridge, 'selected', address, 'Keep\r\nthis\u001b\tshape.');
  await giveToResumedSession(bridge, 'p', 'creator', address, 'Keep this');
  await giveToNewSession(bridge, 'p', 'pi', address, 'Keep this');
  assert.deepEqual(writes, [address, address, address + ': Keep this',
    'selected', address + ': Keep this shape.', 'resume', 'p', 'creator', address + ': Keep this',
    'p', 'pi', address + ': Keep this']);
});

test('creator session leads Send to agent destinations whether live or ended with a resume handle', async () => {
  const running = { state: 'running' as const };
  const terminals = new Map([['t-claude', running], ['t-codex', running]]);
  const thoughts = new Map([['th-creator', { text: 'Draw header\nMore details' }]]);
  const agents = new Map([
    ['claude', { resume: true, installed: true, supported: true }],
    ['codex', { resume: true, installed: true, supported: true }],
    ['pi', { resume: false, installed: true, supported: true }],
  ]);
  const liveClaude = {
    id: 's-claude', project_id: 'p', agent: 'claude', terminal_id: 't-claude',
    state: 'idle' as const, name: 'Auth flow', thought_id: null, resume: 'h-claude',
  };
  const liveCodex = {
    id: 's-codex', project_id: 'p', agent: 'codex', terminal_id: 't-codex',
    state: 'working' as const, name: 'Board polish', thought_id: null, resume: 'h-codex',
  };
  const endedCreator = {
    id: 's-ended', project_id: 'p', agent: 'codex', terminal_id: null,
    state: 'ended' as const, name: null, thought_id: 'th-creator', resume: 'conv-99',
  };

  // makerOf reads any thing carrying a PageMaker (page or note) and returns undefined otherwise.
  assert.deepEqual(makerOf({ maker: { agent: 'codex', session: 's-codex' } }), { agent: 'codex', session: 's-codex' });
  assert.equal(makerOf(undefined), undefined);

  const calls: string[] = [];
  const bridge: SessionPromptBridge = {
    async writeClipboard() {},
    async pasteIntoSession(id, text) { calls.push(`live:${id}:${text}`); return 'pasted'; },
    async resumeSession(project, id, text) { calls.push(`resume:${project}:${id}:${text}`); return 'queued'; },
    async startSessionWithPaste(project, agent, text) { calls.push(`new:${project}:${agent}:${text}`); return 'queued'; },
  };

  // 1. Live creator session comes first (ahead of alphabetically earlier idle Claude Code), is not duplicated, and is default.
  const liveRows = toGiveSessions('p', [liveClaude, liveCodex], terminals, thoughts, undefined, {
    thing: { maker: { agent: 'codex', session: 's-codex' } },
    agents,
  });
  const liveOpts = giveDestinations('p', liveRows, ['claude', 'codex'], bridge);
  assert.deepEqual(liveOpts.map((o) => [o.value, o.label, o.maker, o.state]), [
    ['s-codex', 'Board polish', 'codex', 'working'],
    ['s-claude', 'Auth flow', 'claude', 'idle'],
    ['new:claude', 'Claude Code', 'claude', 'New session'],
    ['new:codex', 'Codex', 'codex', 'New session'],
  ]);
  assert.equal(defaultGiveDestination(liveOpts)?.value, 's-codex');
  await liveOpts[0]!.send('app/header', 'Keep spacing');
  assert.deepEqual(calls.splice(0), ['live:s-codex:app/header: Keep spacing']);

  // 2. Ended creator session with resume handle + resumable agent comes first with state "Resumes" and invokes resumeSession.
  const resumedRows = toGiveSessions('p', [liveClaude, endedCreator], terminals, thoughts, undefined, {
    thing: { maker: { agent: 'codex', session: 's-ended' } },
    agents,
  });
  const resumedOpts = giveDestinations('p', resumedRows, ['claude', 'codex'], bridge);
  assert.deepEqual(resumedOpts.map((o) => [o.value, o.label, o.maker, o.state, o.action]), [
    ['s-ended', 'Draw header', 'codex', 'Resumes', 'Resume Codex and send'],
    ['s-claude', 'Auth flow', 'claude', 'idle', 'Send to Claude Code'],
    ['new:claude', 'Claude Code', 'claude', 'New session', 'Start Claude Code and send'],
    ['new:codex', 'Codex', 'codex', 'New session', 'Start Codex and send'],
  ]);
  assert.equal(defaultGiveDestination(resumedOpts)?.value, 's-ended');
  await resumedOpts[0]!.send('app/header', 'Tighten contrast');
  assert.deepEqual(calls.splice(0), ['resume:p:s-ended:app/header: Tighten contrast']);
});

test("an agent's note offers its maker session first; the person's own note keeps the usual order", () => {
  const running = { state: 'running' as const };
  const terminals = new Map([['t-claude', running], ['t-codex', running]]);
  const sessions = [
    { id: 's-claude', project_id: 'p', agent: 'claude', terminal_id: 't-claude', state: 'idle' as const, name: 'Auth flow', thought_id: null },
    { id: 's-codex', project_id: 'p', agent: 'codex', terminal_id: 't-codex', state: 'working' as const, name: 'Board polish', thought_id: null },
  ];
  const bridge = { async pasteIntoSession() { return 'pasted' as const; }, async resumeSession() { return 'queued' as const; },
    async startSessionWithPaste() { return 'queued' as const; } };
  const note = (maker: BoardNote['maker']): BoardNote => ({ id: 'tenths-only', text: 'Tenths only', maker, time: 0, version: 'v1', on: 'timer' });
  const first = (thing: BoardNote) =>
    defaultGiveDestination(giveDestinations('p', toGiveSessions('p', sessions, terminals, undefined, undefined, { thing }), ['claude', 'codex'], bridge))?.value;
  assert.equal(first(note({ agent: 'codex', session: 's-codex' })), 's-codex');
  assert.equal(first(note({ agent: 'you', session: null })), 's-claude');
});

test('non-resumable creator sessions are omitted and the remaining destinations stay unchanged', () => {
  const running = { state: 'running' as const };
  const terminals = new Map([['t-claude', running]]);
  const agents = new Map([
    ['claude', { resume: true, installed: true, supported: true }],
    ['codex', { resume: true, installed: false, supported: true }],
    ['pi', { resume: false, installed: true, supported: true }],
  ]);
  const liveClaude = {
    id: 's-claude', project_id: 'p', agent: 'claude', terminal_id: 't-claude',
    state: 'idle' as const, name: 'Auth flow', thought_id: null, resume: 'h-claude',
  };
  const noHandle = { ...liveClaude, id: 's-no-handle', state: 'ended' as const, terminal_id: null, resume: null };
  const blankHandle = { ...liveClaude, id: 's-blank', state: 'ended' as const, terminal_id: null, resume: '   ' };
  const otherProject = { ...liveClaude, id: 's-other', project_id: 'q', state: 'ended' as const, terminal_id: null, resume: 'h-q' };
  const noResumeAgent = { ...liveClaude, id: 's-pi', agent: 'pi', state: 'ended' as const, terminal_id: null, resume: 'h-pi' };
  const uninstalledAgent = { ...liveClaude, id: 's-codex', agent: 'codex', state: 'ended' as const, terminal_id: null, resume: 'h-codex' };
  const all = [liveClaude, noHandle, blankHandle, otherProject, noResumeAgent, uninstalledAgent];

  const expected = [{ id: 's-claude', maker: 'claude', by: 'Claude Code', works: 'Auth flow', state: 'idle' }];
  for (const session of ['s-no-handle', 's-blank', 's-unknown', 's-other', 's-pi', 's-codex', null]) {
    assert.deepEqual(
      toGiveSessions('p', all, terminals, undefined, undefined, {
        thing: { maker: { agent: 'claude', session } },
        agents,
      }),
      expected,
      `creator session ${String(session)} should not be offered`,
    );
  }
});

test('a concurrent launch of the same agent is never chosen for a pending prompt', () => {
  const row = { id: 'other', project_id: 'p', agent: 'codex', resume: null as string | null, terminal_id: 't1', state: 'idle' as const };
  const records = {
    thoughts: new Map([['capture', { session_id: 'mine', phase: 'done' as const }]]),
    sessions: new Map([[row.id, row]]), terminals: new Map([['t1', { state: 'running' as const }]]),
  };
  const target = { launch: 'capture', agent: 'codex' as const, project: 'p', text: 'keep' };
  assert.equal(promptTarget(target, records), undefined);
  records.sessions.set('mine', { ...row, id: 'mine', terminal_id: 't2' });
  assert.equal(promptTarget(target, records), undefined);
  records.terminals.set('t2', { state: 'running' });
  assert.equal(promptTarget(target, records)?.id, 'mine');
});

test('pointing picks the inner piece and copies the service alias verbatim', () => {
  const declared = [{ name: 'paper-option-option', source: { form: 'svg', file: { name: 'a', digest: 'x' }, selector: 'paper' } }];
  assert.equal(resolvePieceName('Paper', declared), 'paper-option-option');
  assert.equal(resolvePieceName('made up', declared), undefined);
  const outer = { piece: 'page', fullName: 'a/page', rect: { left: 0, top: 0, width: 90, height: 90 } };
  const inner = { piece: 'paper-option-option', fullName: 'a/page/paper-option-option', rect: { left: 15, top: 10, width: 30, height: 20 } };
  assert.equal(pieceAtPoint([inner, outer], 20, 15), inner);
  assert.equal(pieceAtPoint([inner, outer], 91, 15), undefined);
});

test('a reduced page and an explicitly opened archived piece point at their exact address', () => {
  const current = { name: 'options.svg', digest: 'new' };
  const page: BoardPage = { area: 'screen', name: 'start', title: 'Start', form: 'svg', files: [current],
    state: 'draft', selected: null, maker: { agent: 'you', session: null }, time: 0, version: 'v1',
    anchors: [], threads: [], described_files_changed: false, pieces: [
      { name: 'paper-option', state: 'draft', source: { form: 'svg', file: current, selector: 'paper' } },
      { name: 'archived', state: 'idea_bin', source: { form: 'svg', file: { ...current, digest: 'old' }, selector: 'paper' } },
    ] };
  assert.deepEqual(piecesForStill(page, 'screen/start').pieces.map(p => p.name), ['paper-option']);
  assert.equal(piecesForStill(page, 'screen/start/archived').wholePiece, 'archived');
  assert.equal(piecesForStill({ ...page, selected: 'paper-option' }, 'screen/start').wholePiece, 'paper-option');
});

test('a running live surface hides while a Send dialog, sheet, or picker popover is open in its window', () => {
  const { document, Event: DomEvent } = parseHTML('<!doctype html><html><body><dialog class="kit-compose"></dialog></body></html>');
  const dialog = document.querySelector('dialog')!;
  assert.equal(liveSurfaceObscured(document), false);

  dialog.setAttribute('open', '');
  assert.equal(liveSurfaceObscured(document), true);

  dialog.removeAttribute('open');
  assert.equal(liveSurfaceObscured(document), false);

  const layer = document.createElement('div');
  layer.className = 'popup-layer';
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  layer.appendChild(sheet);
  document.body.appendChild(layer);
  assert.equal(liveSurfaceObscured(document), true);

  layer.remove();
  assert.equal(liveSurfaceObscured(document), false);

  // Verify watchLiveSurfaceVisibility reacts to toggle events on the owning document.
  const seen: boolean[] = [];
  const stop = watchLiveSurfaceVisibility(document as unknown as Document, (visible) => seen.push(visible));
  dialog.setAttribute('open', '');
  document.dispatchEvent(new DomEvent('toggle'));
  dialog.removeAttribute('open');
  document.dispatchEvent(new DomEvent('toggle'));
  stop();
  assert.deepEqual(seen, [false, true]);
});

test('sandbox review prompt opens with Review <name> in <project>, includes any question, and names align52 sandbox diff', async () => {
  assert.equal(
    formatSandboxReviewPrompt('sandbox-a31c52', 'Tidepool'),
    'Review sandbox-a31c52 in Tidepool. Read the changes with `align52 sandbox diff sandbox-a31c52`.',
  );
  assert.equal(
    formatSandboxReviewPrompt('sandbox-a31c52', 'Tidepool', 'Can the counter still\nbe off by one?'),
    'Review sandbox-a31c52 in Tidepool. Can the counter still be off by one? Read the changes with `align52 sandbox diff sandbox-a31c52`.',
  );
  const writes: string[] = [];
  const bridge: SessionPromptBridge = {
    async writeClipboard(text) { writes.push('copy:' + text); },
    async pasteIntoSession(id, text) { writes.push(`live:${id}:${text}`); return 'pasted'; },
    async resumeSession(project, id, text) { writes.push(`resume:${project}:${id}:${text}`); return 'queued'; },
    async startSessionWithPaste(project, agent, text) { writes.push(`new:${project}:${agent}:${text}`); return 'queued'; },
  };
  const format = (name: string, q?: string) => formatSandboxReviewPrompt(name, 'Tidepool', q);
  const dests = giveDestinations('p1', [
    { id: 's-codex', maker: 'codex', by: 'Codex', works: 'Lap tests', state: 'idle' },
  ], ['codex'], bridge, format);
  await copyPagePrompt(bridge, 'sandbox-a31c52', 'Check edge cases', format);
  await dests[0]!.send('sandbox-a31c52', 'Check edge cases');
  await dests[1]!.send('sandbox-a31c52', '');
  assert.deepEqual(writes, [
    'copy:Review sandbox-a31c52 in Tidepool. Check edge cases Read the changes with `align52 sandbox diff sandbox-a31c52`.',
    'live:s-codex:Review sandbox-a31c52 in Tidepool. Check edge cases Read the changes with `align52 sandbox diff sandbox-a31c52`.',
    'new:p1:codex:Review sandbox-a31c52 in Tidepool. Read the changes with `align52 sandbox diff sandbox-a31c52`.',
  ]);
});

test('remark truncation cuts at whole-word boundaries with an ellipsis and leaves fitting remarks untouched', () => {
  const measure = (s: string) => s.length * 8;
  assert.equal(
    truncateAtWord('weekly, not daily', 240, measure),
    '“weekly, not daily”',
  );
  // 26 chars * 8 = 208px budget: cannot fit the full sentence, must cut at a word boundary and strip trailing comma.
  assert.equal(
    truncateAtWord('Send only on Monday, drop zero-activity weeks automatically.', 208, measure),
    '“Send only on Monday…”',
  );
  // Single overlong token without spaces falls back cleanly within budget.
  const cut = truncateAtWord('supercalifragilisticexpialidocious', 120, measure);
  assert.ok(cut.startsWith('“') && cut.endsWith('…”'));
  assert.ok(measure(cut) <= 120);
});

test('remark editor stays inside compact and tall rows and snaps tiny rows to whole sibling boundaries', () => {
  const row1 = { left: 24, top: 60, width: 880, height: 69 };
  const row2 = { left: 24, top: 129, width: 880, height: 69 };
  const tall = { left: 24, top: 200, width: 880, height: 140 };
  const host = { width: 928, height: 700 };

  assert.deepEqual(computeRemarkEditorPlacement(row1, [row2, tall], host), { mode: 'rail' });
  assert.deepEqual(computeRemarkEditorPlacement(tall, [row1, row2], host), { mode: 'corner' });

  // Tiny row (24px tall) followed by a 28px sibling row: snaps down to cover the whole second row (top 60 -> bottom 112), never slicing it.
  const tiny1 = { left: 24, top: 60, width: 880, height: 24 };
  const tiny2 = { left: 24, top: 84, width: 880, height: 28 };
  const tiny3 = { left: 24, top: 112, width: 880, height: 28 };
  assert.deepEqual(computeRemarkEditorPlacement(tiny1, [tiny2, tiny3], host), {
    mode: 'snap',
    rect: { left: 24, top: 60, width: 880, height: 52 },
  });

  // Tiny row at the very bottom of the viewport snaps upward to the previous row's top hairline.
  const bottomHost = { width: 928, height: 140 };
  assert.deepEqual(computeRemarkEditorPlacement(tiny3, [tiny1, tiny2], bottomHost), {
    mode: 'snap',
    rect: { left: 24, top: 84, width: 880, height: 56 },
  });
});

test('keys of a tall part stand in the top right corner of what can be seen of it', () => {
  const field = { left: 0, top: 0, width: 900, height: 600 };
  const box = (piece: string, left: number, top: number, width: number, height: number) =>
    ({ piece, fullName: 'site/page/' + piece, rect: { left, top, width, height } });
  const place = (boxes: ReturnType<typeof box>[], carries: string[] = [], pointed: string[] = []) =>
    placeCorners(boxes, field, (p) => carries.includes(p), (p) => pointed.includes(p));

  // A row has no corner. A tall part keeps the inset of a row, and the space to its right stays free.
  const one = place([box('row', 24, 20, 800, 64), box('tall', 24, 100, 800, 400)]);
  assert.equal(one.has('row'), false);
  assert.deepEqual(one.get('tall'), { left: -16, width: 884, down: 8, beside: 76, room: 784, unseen: false });

  // Scrolled: the line stays at the top of the visible piece. Out of sight it is told so.
  assert.equal(place([box('tall', 24, -300, 800, 700)]).get('tall')!.down, 308);
  assert.equal(place([box('tall', 24, -500, 800, 400)]).get('tall')!.unseen, true);
  // Wider than the window: the right end of what is seen counts.
  assert.equal(place([box('wide', -200, 0, 1500, 400)]).get('wide')!.beside, 0);

  // A tall part inside another steps down a line once the outer one carries something, and not before.
  const nested = [box('outer', 0, 40, 800, 500), box('inner', 16, 40, 768, 400)];
  assert.equal(place(nested).get('inner')!.down, 8);
  assert.equal(place(nested, ['outer']).get('inner')!.down, 40);
  assert.equal(place(nested, ['outer']).get('outer')!.down, 8);
  assert.deepEqual(place(nested, ['outer'], ['inner']), place(nested, ['outer']), 'pointing at a part moves nothing');

  // Around flat rows the outer part takes the free space below the keys of the first row.
  const list = [box('list', 0, 40, 800, 192), box('a', 0, 40, 800, 64), box('b', 0, 104, 800, 64), box('c', 0, 168, 800, 64)];
  assert.equal(place(list, ['list']).get('list')!.down, 8);
  assert.equal(place(list, ['a', 'b', 'c']).get('list')!.down, 48);
});

test('of controls that would cover one another the first keep standing', () => {
  const at = (left: number, top: number) => ({ left, top, width: 90, height: 28 });
  assert.deepEqual([...coveredControls([[at(0, 0)], [at(100, 0), at(200, 0)], [at(150, 10)], [], [at(150, 40)]])], [2]);
});
