// What a still does with the pictures a page embeds. Run with the page board check, or alone:
//   node scripts/still-pictures.cjs [--webkit] [--observe]   (ui/dist must be built)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const crc = (() => {
  const table = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  return bytes => { let c = 0xffffffff; for (const b of bytes) c = table[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
})();
/** A solid-colour PNG, size by size pixels. */
function png(size, [r, g, b]) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({length: size}, () => [r, g, b]).flat())]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(Array.from({length: size}, () => row)))), chunk('IEND', Buffer.alloc(0))]);
}
/** An animated GIF of two solid frames, size by size pixels, a tenth of a second each, looping for ever. */
function gif(size, first, second) {
  const word = n => Buffer.from([n & 255, n >> 8]);
  const palette = Buffer.from([...first, ...second, 0, 0, 0, 0, 0, 0]);
  const frame = index => {
    // Minimum code size 2: three-bit codes. A clear code before every two pixels keeps every code three bits wide.
    let bits = 0, count = 0; const bytes = [];
    const put = code => { bits |= code << count; count += 3; while (count >= 8) { bytes.push(bits & 255); bits >>= 8; count -= 8; } };
    for (let at = 0; at < size * size; at += 2) { put(4); put(index); put(index); }
    put(5); if (count) bytes.push(bits & 255);
    const blocks = []; for (let i = 0; i < bytes.length; i += 255) blocks.push(Buffer.from([Math.min(255, bytes.length - i), ...bytes.slice(i, i + 255)]));
    return Buffer.concat([Buffer.from([0x21, 0xf9, 4, 0]), word(10), Buffer.from([0, 0]),
      Buffer.from([0x2c]), word(0), word(0), word(size), word(size), Buffer.from([0, 2]), ...blocks, Buffer.from([0])]);
  };
  return Buffer.concat([Buffer.from('GIF89a'), word(size), word(size), Buffer.from([0x81, 0, 0]), palette,
    Buffer.from([0x21, 0xff, 11]), Buffer.from('NETSCAPE2.0'), Buffer.from([3, 1, 0, 0, 0]), frame(0), frame(1), Buffer.from([0x3b])]);
}
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#0a7"/></svg>';
const url = (type, bytes) => `data:${type};base64,${Buffer.from(bytes).toString('base64')}`;
const SIZE = 48;

/** The page: each picture has an alt, a size of its own and a name to find it by. */
async function pictures(page) {
  const jpeg = await page.evaluate(size => {
    const canvas = document.createElement('canvas'); canvas.width = canvas.height = size;
    const context = canvas.getContext('2d'); context.fillStyle = '#d33'; context.fillRect(0, 0, size, size);
    context.fillStyle = '#36d'; context.fillRect(0, 0, size / 2, size / 2);
    return canvas.toDataURL('image/jpeg', .9);
  }, SIZE);
  const html = '<!doctype html><html><head><style>body{margin:16px;background:#222;color:#eee;font:16px system-ui}' +
    'img,svg{display:block;margin:0 0 12px}</style></head><body><h1>Pictures</h1>' +
    `<img id="png" alt="png" width="${SIZE}" height="${SIZE}" src="${url('image/png', png(SIZE, [220, 40, 40]))}">` +
    `<img id="jpeg" alt="jpeg" width="${SIZE}" height="${SIZE}" src="${jpeg}">` +
    `<img id="gif" alt="gif" width="${SIZE}" height="${SIZE}" src="${url('image/gif', gif(SIZE, [220, 40, 40], [40, 40, 220]))}">` +
    `<img id="svg-image" alt="svg image" width="${SIZE}" height="${SIZE}" src="${url('image/svg+xml', svg)}">` +
    `<img id="outside" alt="outside" width="${SIZE}" height="${SIZE}" src="https://example.invalid/outside.png">` +
    `<svg id="inline" width="${SIZE}" height="${SIZE}" viewBox="0 0 48 48"><rect width="48" height="48" fill="#0a7"/></svg></body></html>`;
  return {html, jpeg};
}

/** The workspace may replace a still's frame while it settles; ask again of the new one. */
const again = async ask => { for (let at = 0; ; at++) try { return await ask(); } catch (e) { if (at > 4 || !/context was destroyed|detached/.test(e.message)) throw e; } };
const frames = (page, count) => page.evaluate(n => new Promise(resolve => {
  const tick = left => left ? requestAnimationFrame(() => tick(left - 1)) : resolve(); tick(n);
}), count);
const report = frame => again(() => frame.locator('html').evaluate(html => Object.fromEntries([...html.ownerDocument.querySelectorAll('img,svg')].map(el => {
  const box = el.getBoundingClientRect();
  return [el.id, {src: el.localName === 'img' ? (el.getAttribute('src') ?? '').slice(0, 24) : null, width: el.naturalWidth ?? null,
    complete: el.complete ?? null, box: [Math.round(box.width), Math.round(box.height)]}];
}))));

/** The names of a PNG's chunks, in order. */
function pngChunks(bytes) {
  const names = [];
  for (let at = 8; at + 8 <= bytes.length; at += 12 + bytes.readUInt32BE(at)) names.push(bytes.toString('latin1', at + 4, at + 8));
  return names;
}
/** The frames of a GIF: how long each lasts and the colour of its first pixel, read from its own palette and codes. */
function gifFrames(bytes) {
  const palette = []; let at = 13, looping = false, delay = 0; const frames = [];
  for (let i = 0; i < 1 << ((bytes[10] & 7) + 1); i++) palette.push([...bytes.subarray(13 + i * 3, 16 + i * 3)]);
  at += 3 * palette.length;
  const skip = () => { while (bytes[at]) at += bytes[at] + 1; at++; };
  while (bytes[at] !== 0x3b) {
    if (bytes[at] === 0x21) {
      const label = bytes[at + 1]; at += 2;
      if (label === 0xf9) delay = bytes.readUInt16LE(at + 2);
      if (label === 0xff && bytes.toString('latin1', at + 1, at + 12) === 'NETSCAPE2.0') looping = true;
      skip();
    } else {
      const local = bytes[at + 9] & 0x80 ? 1 << ((bytes[at + 9] & 7) + 1) : 0;
      assert.equal(local, 0, 'the fixture GIF uses one palette');
      const size = bytes.readUInt16LE(at + 5) * bytes.readUInt16LE(at + 7), min = bytes[at + 10]; at += 11;
      const data = []; while (bytes[at]) { data.push(...bytes.subarray(at + 1, at + 1 + bytes[at])); at += bytes[at] + 1; } at++;
      // LZW: codes of growing width over a table that starts with the colours, a clear code and an end code.
      const clear = 1 << min, table0 = () => Array.from({length: clear + 2}, (_, i) => i < clear ? [i] : []);
      let table = table0(), width = min + 1, bits = 0, count = 0, previous, pixels = [];
      for (const byte of data) {
        bits |= byte << count; count += 8;
        while (count >= width) {
          const code = bits & ((1 << width) - 1); bits >>>= width; count -= width;
          if (code === clear) { table = table0(); width = min + 1; previous = undefined; continue; }
          if (code === clear + 1) break;
          const entry = code < table.length ? table[code] : [...previous, previous[0]];
          pixels.push(...entry);
          if (previous) table.push([...previous, entry[0]]);
          previous = entry;
          if (table.length === 1 << width && width < 12) width++;
        }
      }
      assert.equal(pixels.length, size, 'the frame has every pixel');
      frames.push({delay, colour: palette[pixels[0]], same: pixels.every(p => p === pixels[0])});
    }
  }
  return {looping, frames};
}

/** Open a page of these pictures as a still, on a board whose pages `core` serves. */
async function openStill({core, project, page, name, observe}) {
  const {html} = await pictures(page);
  await core.rpc('pages.upload', {name: name + '.html', offset: 0, bytes: [...Buffer.from(html)]});
  await core.rpc('pages.edit', {project_id: project, edit: {kind: 'show', files: [name + '.html'], area: 'interface', name, title: 'Pictures', anchors: [], pieces: [], threads: []}});
  const tile = page.locator('[data-board-key="interface/' + name + '"]');
  await tile.waitFor();
  await tile.locator('.kit-tile').focus(); await page.keyboard.press('Enter');
  const frame = page.frameLocator('.person-still iframe').first();
  await frame.locator('#png').waitFor();
  // The window may replace the frame once while the page settles; ask again of whichever frame is there.
  await frames(page, 30);
  await frame.locator('#png').waitFor();
  await frames(page, 30);
  if (observe) console.log(name, JSON.stringify(await report(frame)));
  return frame;
}
const closeTab = async page => {
  await page.locator('.tabw.page-tab.on > button.x').click({force: true});
  await page.locator('.pb-port').waitFor();
};

/** `page` is the workspace's window on a project whose board `core` serves. */
async function checkStillPictures({core, project, page, name, observe = false}) {
  // Where the first frame cannot be read, every picture still shows as the page gave it.
  await page.evaluate(() => {
    window.__bitmap = window.createImageBitmap; window.createImageBitmap = undefined;
    window.__decode = HTMLImageElement.prototype.decode; HTMLImageElement.prototype.decode = () => Promise.reject(new Error('no'));
  });
  const broken = await openStill({core, project, page, name: name + '-unread', observe});
  const kept = await report(broken);
  for (const id of ['png', 'jpeg', 'gif']) {
    assert.ok(kept[id].src.startsWith('data:image/' + id), id + ' keeps its own source when no frame can be read: ' + JSON.stringify(kept[id]));
    assert.ok(kept[id].width > 0 && kept[id].complete, id + ' shows when no frame can be read');
  }
  await closeTab(page);
  await page.evaluate(() => { window.createImageBitmap = window.__bitmap; HTMLImageElement.prototype.decode = window.__decode; });
  const frame = await openStill({core, project, page, name, observe});
  const seen = await report(frame);
  assert.equal(await page.getByRole('button', {name: 'Run page', exact: true}).count(), 0, 'a page without scripts has no Run page key');
  for (const id of ['png', 'jpeg', 'gif']) {
    assert.ok(seen[id].src.startsWith('data:image/'), id + ' keeps a data source in the still: ' + JSON.stringify(seen[id]));
    assert.ok(seen[id].width > 0, id + ' has decoded: ' + JSON.stringify(seen[id]));
    assert.deepEqual(seen[id].box, [SIZE, SIZE], id + ' is painted at its size');
  }
  assert.equal(await frame.locator('#png').getAttribute('src'), url('image/png', png(SIZE, [220, 40, 40])), 'a static PNG keeps its exact original bytes');
  assert.ok(seen.jpeg.src.startsWith('data:image/jpeg'), 'a JPEG is not redrawn');
  assert.ok(seen.gif.src.startsWith('data:image/png'), 'an animated GIF is shown as the PNG of its first frame');
  assert.equal(seen['svg-image'].src, '', 'an SVG given as the source of an img is not loaded');
  assert.equal(seen.outside.src, '', 'a picture from outside is not loaded');
  assert.equal(seen.inline.box[0], SIZE, 'an inline SVG is drawn');
  // The GIF does not move because the still no longer holds its animation: it holds a PNG of one frame. Nothing here
  // waits for a browser to advance a GIF. The fixture GIF is decoded by the check, and has two frames that differ.
  const fixture = gifFrames(gif(SIZE, [220, 40, 40], [40, 40, 220]));
  assert.equal(fixture.frames.length, 2, 'the fixture GIF has two frames');
  assert.ok(fixture.looping && fixture.frames.every(f => f.delay > 0), 'the fixture GIF loops and each frame lasts');
  assert.ok(fixture.frames.every(f => f.same), 'each frame is one colour');
  assert.deepEqual(fixture.frames.map(f => f.colour), [[220, 40, 40], [40, 40, 220]], 'its two frames differ');
  const held = await frame.locator('#gif').getAttribute('src');
  const bytes = Buffer.from(held.slice(held.indexOf(',') + 1), 'base64'), chunks = pngChunks(bytes);
  assert.equal(chunks[0], 'IHDR', 'the held picture is a PNG');
  assert.ok(!chunks.includes('acTL') && !chunks.includes('fcTL') && !chunks.includes('fdAT'), 'the held PNG has one frame: ' + chunks);
  assert.equal(bytes.readUInt32BE(16), SIZE, 'the held PNG is the size of the picture');
  await frames(page, 90);
  assert.equal(await frame.locator('#gif').getAttribute('src'), held, 'the held picture stays the same');
  const before = await frame.locator('#gif').screenshot({animations: 'allow'});
  await frames(page, 90);
  assert.ok(before.equals(await frame.locator('#gif').screenshot({animations: 'allow'})), 'the held picture is drawn the same');
  const colour = await frame.locator('html').evaluate(html => {
    const document = html.ownerDocument, image = document.getElementById('gif'), canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1; const context = canvas.getContext('2d'); context.drawImage(image, 0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
  });
  assert.ok(colour.every((v, i) => Math.abs(v - fixture.frames[0].colour[i]) <= 3), 'the GIF shows its first frame: ' + colour);
}

module.exports = {checkStillPictures, png, gif};

if (require.main === module) {
  (async () => {
    const engine = require('./check-browser.cjs');
    const {temporaryFolder} = require('./test-folder.cjs');
    const {pageService} = require('./page-service.cjs');
    const {open, serve} = require('./motion-pages.cjs');
    const {scene} = require('./instrument-fixtures.cjs');
    const {SUPPORTED_AGENTS} = require('../ui/src/pages/person/give.ts');
    const temp = temporaryFolder(), folder = path.join(temp, 'Tidepool');
    fs.mkdirSync(folder);
    const records = scene('beside'), project = records.ids.projects.cuegrid;
    records.pageSurfaceFixture = true;
    const layout = records.layouts.find(l => l.id === project).tree;
    layout.tree = {...layout.tree.first, tabs: [...layout.tree.first.tabs, ...layout.tree.second.tabs]};
    Object.assign(records.projects.find(p => p.id === project), {name: 'Tidepool', folder});
    records.agents = SUPPORTED_AGENTS.map(({id, name}) => ({...records.agents[0], id, name, program: id}));
    const core = await pageService(temp);
    const server = await serve(path.resolve(__dirname, '../ui/dist')), browser = await engine.launch();
    try {
      await core.rpc('project.add', {id: project, folder});
      const page = await open(browser, {label: 'workspace', records, url: server.url, viewport: {width: 1180, height: 900}, dpr: 2, query: '?project=' + project, projectFixture: await core.connect()});
      page.setDefaultTimeout(8000);
      page.on('pageerror', e => console.error('workspace:', e.message));
      await page.getByRole('tab', {name: 'Project', exact: true}).first().click();
      await page.locator('.pb-port').waitFor();
      await checkStillPictures({core, project, page, name: 'pictures', observe: process.argv.includes('--observe')});
      console.log('PASS ' + engine.name() + ' still pictures');
    } finally { await browser.close(); await server.close(); }
  })().catch(e => { console.error(e); process.exitCode = 1; }).finally(() => setTimeout(() => process.exit(), 200));
}
