// Separate cold diagnostic. Observe the actual full-size bitmap work, without
// forcing a decode or changing any returned value. Inspect PNG chunk types
// only after timing. Discard all blobs with the browser context.
module.exports = function pictures(mode) {
  const pending = new Set();
  const q = [],
    encodes = [],
    png = new Set();
  // The initial src can be replaced after the ordinary ready test passed.
  // Observe the last src change and wait for complete images and two more
  // frame opportunities. Decide viewport membership outside the timed span.
  const final = new Map();
  document.addEventListener(
    'load',
    (event) => {
      const f = event.target;
      if (f.localName !== 'iframe' || !f.closest('.pb-thumbnail')) return;
      const doc = f.contentDocument,
        entry = { serial: 0, settled: 0 };
      final.set(f, entry);
      const changed = async () => {
        const serial = ++entry.serial;
        entry.settled = 0;
        do {
          await bench.frame();
        } while (serial === entry.serial && Array.from(doc.images).some((img) => !img.complete));
        await bench.frame();
        await bench.frame();
        if (serial === entry.serial) entry.settled = performance.now();
      };
      new MutationObserver(changed).observe(doc, { attributes: true, subtree: true, attributeFilter: ['src'] });
      changed();
    },
    true,
  );
  const bitmap = window.createImageBitmap,
    encode = HTMLCanvasElement.prototype.toDataURL;
  if (bitmap)
    window.createImageBitmap = function (...a) {
      const value = bitmap.apply(this, a);
      if (a[0] instanceof Blob) q.push(a[0]);
      if (mode === 'settle') {
        pending.add(value);
        const done = () => pending.delete(value);
        value.then(done, done);
      }
      return value;
    };
  HTMLCanvasElement.prototype.toDataURL = function (type, ...args) {
    if (type !== 'image/png') return encode.call(this, type, ...args);
    const i = encodes.length;
    performance.mark('png.' + i + '.in');
    const start = performance.now(),
      url = encode.call(this, type, ...args);
    const done = performance.now();
    performance.mark('png.' + i + '.out');
    encodes.push({ width: this.width, height: this.height, bytes: url.length, start, done });
    png.add(url);
    return url;
  };
  if (mode === 'settle')
    window.awaitFinalImages = async () => {
      const bounds = document.querySelector('.pb-port').getBoundingClientRect();
      const visible = [...final].filter(([f]) => {
        const a = f.closest('.pb-thumbnail')?.getBoundingClientRect();
        return a && a.left < bounds.right && a.right > bounds.left && a.top < bounds.bottom && a.bottom > bounds.top;
      });
      do {
        await bench.frame();
      } while (pending.size || visible.some(([, entry]) => !entry.settled));
    };
  window.reportPictures = async () => {
    const result = {
      bitmaps: q.length,
      webp: 0,
      animatedWebp: 0,
      gif: 0,
      avif: 0,
      staticPNG: 0,
      animatedPNG: 0,
      bitmapBytes: 0,
      encodes: encodes.length,
      unique: png.size,
      wall: 0,
      pixels: 0,
      pngURLBytes: 0,
      last: 0,
    };
    const bounds = document.querySelector('.pb-port').getBoundingClientRect();
    const t0 = performance.getEntriesByName('bench.cold.start')[0].startTime;
    result.finalVisible = 0;
    result.checked = 0;
    for (const [f, entry] of final) {
      const a = f.closest('.pb-thumbnail')?.getBoundingClientRect();
      if (!a || a.left >= bounds.right || a.right <= bounds.left || a.top >= bounds.bottom || a.bottom <= bounds.top) continue;
      if (entry.settled > 0) result.checked++;
      result.finalVisible = Math.max(result.finalVisible, entry.settled - t0);
    }
    for (const e of encodes) {
      result.wall += e.done - e.start;
      result.pixels += e.width * e.height;
      result.pngURLBytes += e.bytes;
      result.last = Math.max(result.last, e.done - performance.getEntriesByName('bench.cold.start')[0].startTime);
    }
    for (const blob of q) {
      result.bitmapBytes += blob.size;
      if (blob.type === 'image/webp') {
        result.webp++;
        const header = new DataView(await blob.slice(0, 21).arrayBuffer());
        // Extended WebP stores the animation flag in bit 1 of byte 20.
        if (header.byteLength === 21 && header.getUint32(12) === 0x56503858 && header.getUint8(20) & 2) result.animatedWebp++;
      }
      if (blob.type === 'image/gif') result.gif++;
      if (blob.type === 'image/avif') result.avif++;
      if (blob.type !== 'image/png') continue;
      const dv = new DataView(await blob.arrayBuffer());
      // An acTL chunk must precede the first IDAT in an animated PNG.
      for (let pos = 8; pos + 12 <= dv.byteLength; pos += 12 + dv.getUint32(pos)) {
        const tag = dv.getUint32(pos + 4);
        if (tag === 0x6163544c) {
          result.animatedPNG++;
          break;
        }
        if (tag === 0x49444154) {
          result.staticPNG++;
          break;
        }
      }
    }
    return result;
  };
};
