import test from 'node:test';
import assert from 'node:assert/strict';
import { blankSketch, sketchFirstWords } from './sketch.ts';
import { copyPageName, copyPagePrompt, giveToNewSession, giveToSession, toGiveSessions, type SessionPromptBridge } from './give.ts';
import { resolveNoteAddress } from './names.ts';
import type { BoardPage } from '../../../../core/proto/protocol.ts';
import { piecesForStill, pieceAtPoint, resolvePieceName } from './piece.ts';
import { saveNotePage, saveSketchPage, UPLOAD_CHUNK, type PagesCaller } from './store.ts';
import { promptTarget } from './workspace-bridge.ts';

test('named renewal and automatic names across the area, including piece addresses', () => {
  const options = { area: 'Screen', existing: ['screen/écran-du-bassin', 'screen/écran-du-bassin-option'] };
  const source = '# **Écran** du bassin';
  assert.equal(resolveNoteAddress(source, '', options).address, 'screen/écran-du-bassin-option-option');
  assert.equal(resolveNoteAddress(source, 'Screen/Écran du bassin', options).address, options.existing[0]);
});

test('both page forms publish on the device link, with exact bytes and serialized same-name uploads', async () => {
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
  const common = { projectId: 'project', caller, typedName: 'work/notes' };
  const markdown = '# Long note\r\n' + 'é'.repeat(UPLOAD_CHUNK);
  const [note] = await Promise.all([saveNotePage({ ...common, markdown }), saveNotePage({ ...common, markdown: 'Second' })]);
  assert.deepEqual(files, [markdown, 'Second']);
  assert.deepEqual(offsets, [0, UPLOAD_CHUNK, UPLOAD_CHUNK * 2, 0]);
  assert.equal(note.file, 'notes.md');
  assert.deepEqual(note.maker, { agent: 'you', session: null });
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
  const input = { projectId: 'p', markdown: 'Keep my words', caller };
  await assert.rejects(saveNotePage(input), /offline/);
  assert.equal(edits, 0);
  fail = false;
  await saveNotePage(input);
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

test('copy and both session destinations receive the same single-line address and optional note', async () => {
  const writes: string[] = [];
  const bridge: SessionPromptBridge = {
    async writeClipboard(text) { writes.push(text); },
    async pasteIntoSession(id, text) { writes.push(id, text); return 'pasted'; },
    async startSessionWithPaste(project, agent, text) { writes.push(project, agent, text); return 'queued'; },
  };
  const address = 'interface/start-button/paper-option';
  await copyPageName(bridge, address);
  await copyPagePrompt(bridge, address);
  await copyPagePrompt(bridge, address, 'Keep this');
  await giveToSession(bridge, 'selected', address, 'Keep\r\nthis\u001b\tshape.');
  await giveToNewSession(bridge, 'p', 'pi', address, 'Keep this');
  assert.deepEqual(writes, [address, address, address + ': Keep this',
    'selected', address + ': Keep this shape.', 'p', 'pi', address + ': Keep this']);
});

test('a concurrent launch of the same agent is never chosen for a pending prompt', () => {
  const row = { id: 'other', project_id: 'p', agent: 'codex', terminal_id: 't1', state: 'idle' as const };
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
