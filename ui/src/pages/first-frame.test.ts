import assert from 'node:assert/strict';
import test from 'node:test';
import { movingPicture } from './first-frame.ts';

const address = (type: string, text: string) => `data:image/${type};base64,${btoa(text)}`;

test('pictures that can hold several frames are read for their first frame', () => {
  for (const type of ['png', 'gif', 'webp', 'avif', 'GIF']) {
    const found = movingPicture(address(type, 'GIF89a'));
    assert.equal(found?.type, 'image/' + type.toLowerCase());
    assert.deepEqual([...found!.bytes], [...'GIF89a'].map((c) => c.charCodeAt(0)));
  }
});

test('pictures of one frame, other kinds of address and broken text are left as they are', () => {
  assert.equal(movingPicture(address('jpeg', 'x')), undefined);
  assert.equal(movingPicture(address('bmp', 'x')), undefined);
  assert.equal(movingPicture('data:image/svg+xml;base64,PHN2Zz4='), undefined);
  assert.equal(movingPicture('https://example.com/a.gif'), undefined);
  assert.equal(movingPicture('data:image/gif;base64,@@@'), undefined);
  assert.equal(movingPicture('data:image/gif;base64,A'), undefined);
});

test('base64 split over lines is read', () => {
  assert.equal(movingPicture('data:image/png;base64,QUJD\nREVG')?.bytes.length, 6);
});

test('WebP only needs freezing when its extended header declares animation', () => {
  for (const tag of ['VP8 ', 'VP8L', 'VP8X']) {
    const picture = address('webp', 'RIFF0000WEBP' + tag + '0000\x10' + 'x'.repeat(100));
    assert.equal(movingPicture(picture), undefined);
  }
  assert.ok(movingPicture(address('webp','RIFF0000WEBPVP8X0000\x12')));
});

test('GIF palettes, comments and data blocks are skipped when counting images', () => {
  const head = 'GIF89a\x01\x00\x01\x00\x80\x00\x00' + ',;,;,;' + '!\xfe\x02,,\x00';
  const frame = ',\x01\x00\x01\x00\x01\x00\x01\x00\x00\x02\x02,;\x00';
  assert.equal(movingPicture(address('gif',head + frame + ';')), undefined);
  assert.ok(movingPicture(address('gif',head + frame + frame + ';')));
  assert.ok(movingPicture(address('gif',head + frame)));
});

test('PNG animation control and compatible AVIF sequence brands preserve motion detection', () => {
  const png = '\x89PNG\r\n\x1a\n';
  const length = (size:number) => '\x00\x00\x00' + String.fromCharCode(size);
  const data = length(0) + 'IDAT0000';
  assert.equal(movingPicture(address('png',png + data)), undefined);
  assert.ok(movingPicture(address('png',png + length(8) + 'acTL' + length(2) + '00000000' + data)));
  const avif = length(20) + 'ftypavif0000';
  assert.equal(movingPicture(address('avif',avif + 'mif1')), undefined);
  assert.ok(movingPicture(address('avif',avif + 'avis')));
});
