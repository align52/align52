import assert from 'node:assert/strict';
import test from 'node:test';
import { directory, directoryPath } from './folder-drop.ts';
import { CELL, threshold } from '../kit/dither.ts';
import { phases, tidePixels, waves } from './tide.ts';

// Independent outline from the original SVG artwork.
function tidePaths(width: number, height: number, layer: number, phase: number) {
  const cols = Math.ceil(width / CELL), rows = Math.floor(height / CELL);
  const span = Math.max(208, cols);
  const { crest } = waves[layer]!;
  let edge = '', spray = '', body = '';
  for (let x = 0; x < cols; x++) {
    const t = .5 + (x + .5 - cols/2) / span;
    const swell = Math.sin((layer === 1 ? -9 : 8) * t - phase * Math.PI / 2 + layer);
    // Original artwork in cell units, cropped at row 109.
    const y0 = rows * (crest(t) + 2.1 * swell - 24) / 85;
    edge += 'V' + Math.floor(y0) + 'h1';
    for (let y = 0; y < rows; y++) {
      const depth = (y - y0) * 85 / rows;
      const density = depth < 0 ? .44 * Math.exp(depth / 4)
        : .88 * Math.exp(-depth / 10) + .11 * Math.exp(-depth / 32);
      if (density <= threshold(x, y, .16)) continue;
      const cell = `M${x} ${y}h1v1h-1Z`;
      if (depth < 0) spray += cell;
      else body += cell;
    }
  }
  return { cut: `M0 ${rows}${edge}V${rows}Z`, spray, body };
}

test('each swell covers a four-pixel grid with the last column cropped at the edge', () => {
  for (const width of [720, 956, 1181, 2560]) {
    const height = 197;
    for (const layer of waves.keys()) {
      const { cut, body, spray } = tidePaths(width, height, layer, 0);
      assert.equal(cut.match(/h1/g)?.length, Math.ceil(width / CELL));
      for (const path of [body, spray]) {
        assert.ok(path.length);
        assert.equal(path.replace(/M\d+ \d+h1v1h-1Z/g, ''), '');
        for (const cell of path.matchAll(/M(\d+) (\d+)h1v1h-1Z/g)) {
          assert.ok(Number(cell[1]) * CELL < width && (Number(cell[2]) + 1) * CELL <= height);
        }
      }
    }
  }
});

test('each pixel matches the cut, spray and body of both original SVG samples', () => {
  for (const [width,height] of [[720,196],[1181,300],[2560,440]] as const) {
    const cols = Math.ceil(width / CELL), rows = height / CELL;
    for (const layer of waves.keys()) for (const phase of phases) {
      const expected = new Uint32Array(cols * rows);
      const {cut, spray, body} = tidePaths(width,height,layer,phase);
      let x = 0;
      for (const [,top] of cut.matchAll(/V(\d+)h1/g)) {
        for (let y = Number(top); y < rows; y++) expected[y*cols+x] = 1;
        x++;
      }
      for (const path of [spray,body]) for (const [,x,y] of path.matchAll(/M(\d+) (\d+)h/g)) {
        const i = Number(y)*cols + Number(x);
        expected[i] = path === body ? 4 : expected[i] ? 3 : 2;
      }
      const pixels = new Uint32Array(cols * rows);
      tidePixels(pixels,cols,rows,layer,phase,new Uint32Array([0,1,2,3,4]));
      assert.deepEqual(pixels,expected);
    }
  }
});

test('the empty room accepts one identified folder, never a file, URL, or protected file list', () => {
  const item = (entry?: boolean, type = '') => ({
    kind: 'file', type, getAsFile: () => null,
    webkitGetAsEntry: () => entry === undefined ? null : { name: 'cuegrid', isDirectory: entry },
  });
  const drag = (...items: unknown[]) => directory({ items } as unknown as DataTransfer);
  assert.equal(drag({ kind: 'string', type: 'text/uri-list' }), undefined);
  assert.equal(drag(item()), undefined);
  assert.equal(drag(item(false, 'inode/directory')), undefined);
  assert.equal(drag(item(true), item(false)), undefined);
  assert.equal(drag(item(true), item(true)), undefined);
  assert.equal(drag(item(true))?.name, 'cuegrid');
  assert.ok(drag(item(undefined, 'public.folder')));
  assert.ok(drag(item(undefined, 'inode/directory')));
});

test('open a confirmed folder only by its native path, never a virtual or mismatched entry', () => {
  const native = (path?: string) => directoryPath({ path, fullPath:'/cuegrid' } as unknown as File, 'cuegrid');
  assert.equal(native(), undefined);
  assert.equal(native('projects/cuegrid'), undefined);
  assert.equal(native('/projects/other'), undefined);
  assert.equal(native('file:///projects/cuegrid'), undefined);
  assert.equal(native('/projects/cuegrid'), '/projects/cuegrid');
  assert.equal(native('C:\\projects\\cuegrid'), 'C:\\projects\\cuegrid');
});
