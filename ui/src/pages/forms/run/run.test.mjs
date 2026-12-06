import test from 'node:test';
import assert from 'node:assert/strict';
import { isRunForm, notebook, renderRunStill, cellMarkup, outputsMarkup } from './still.ts';
import { compileComponent, reactDocument } from './compile.ts';

const bytes = s => new TextEncoder().encode(s);
const done = text => ({ state: 'finished', run: 'one', text });
test('old file pages are recognized without renewing or executing them', () => {
  for (const ext of ['py', 'cjs', 'mjs', 'js', 'ts', 'mts', 'cts', 'sh', 'bash', 'sql'])
    assert.equal(isRunForm('file', 'laps.' + ext), true);
  assert.equal(isRunForm('file', 'laps.html'), false);
  assert.equal(isRunForm('text', 'laps.py'), false);
  const still = renderRunStill({ form: 'cell', file: 'laps.py', bytes: bytes('print("<script>")') }, [done('<tag>')]);
  assert.match(still, /&lt;script&gt;/);
  assert.match(still, /&lt;tag&gt;/);
});
test('notebook storage, streamed MIME replacements, stopped output and empty cells', () => {
  const part = { cell_type: 'code', source: ['1 + ', '1'], outputs: [{ output_type: 'execute_result', data: { 'text/plain': '2' } }] };
  const cell = notebook(bytes(JSON.stringify({ cells: [part] })))[0];
  assert.match(cellMarkup(cell), /1 \+ 1.*Output.*2/s);
  const display = t => ({ output_type: 'display_data', data: { 'text/plain': t }, transient: { display_id: 'p' } });
  const result = outputsMarkup([display('first'), { ...display('next'), output_type: 'update_display_data' }]);
  assert.equal(result, '<pre>next</pre>');
  assert.equal(outputsMarkup([display('first'), { output_type: 'clear_output', wait: true }, display('next')]), result);
  assert.match(cellMarkup(cell, { ...done(''), state: 'stopped' }, true), /Cell stopped/);
  assert.doesNotMatch(cellMarkup(cell, done(''), true), />2</);
  assert.match(renderRunStill({ form: 'notebook', file: 'a.ipynb', bytes: bytes('{}') }), /Cannot read/);
});
test('compiling a component is inert and script text stays inside its element', () => {
  const compiled = compileComponent('preview.tsx', 'type Lap = number; globalThis.__formsRunEval = 1; export default () => <b>{"</script>"}</b>');
  assert.equal(globalThis.__formsRunEval, undefined);
  assert.doesNotMatch(compiled, /type Lap/);
  assert.match(compiled, /createElement/);
  assert.equal(reactDocument(compiled, '', '').match(/<\/script>/gi).length, 3);
});
test('React still prefers a companion, falls back to saved markup, then a single empty state', () => {
  const page = { form: 'jsx', file: 'laps.tsx', bytes: bytes('throw Error()') };
  assert.match(renderRunStill(page), /No preview yet/);
  assert.equal(renderRunStill(page, [done('<p>12 laps</p>')]), '<p>12 laps</p>');
  assert.match(renderRunStill({ ...page, picture: { name: 'preview.png', bytes: Uint8Array.of(0, 1) } }, [done('old')]), /data:image\/png/);
});

test('React attachments retain their page revision across chunks', async () => {
  const { loadRunPicture } = await import('./load.ts');
  const page = {name:'splits', area:'laps', form:'jsx', version:'v2', selected:null, pieces:[],
    files:[{name:'splits.tsx', digest:'current'}, {name:'notes.txt'}, {name:'frame.png'}]};
  const offsets = [];
  const file = await loadRunPicture('project', page, 'laps/splits', async args => {
    offsets.push(args.offset);
    assert.equal(args.version, 'v2');
    assert.equal(args.file, 'frame.png');
    assert.equal(args.name, 'laps/splits');
    return { file:args.file,version:'v2', bytes:[args.offset + 10],next:args.offset ? null : 1 };
  });
  assert.deepEqual(offsets, [0,1]);
  assert.deepEqual([...file.bytes], [10,11]);
  assert.equal(await loadRunPicture('project', {...page, pieces:[{name:'old',source:{form:'jsx',file:{digest:'old'}}}]},
    'laps/splits/old', () => { throw Error('read the wrong revision'); }), undefined);
});
