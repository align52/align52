// A still shows an embedded picture as its first frame, so that an animated GIF, WebP, AVIF or PNG holds still.
// The frame is read from the picture's bytes in the window's own realm: no event of the sandboxed frame is waited
// for (WebKit does not run listeners of a frame that has no allow-scripts) and no canvas of the frame is read.
const MOVES = new Set(['png', 'gif', 'webp', 'avif']);

// Only skip known single-frame formats. Unknown or truncated headers still
// take the decoder path, including a picture with a misleading MIME type.
function singleFrame(bytes: Uint8Array) {
  const size = bytes.length;
  if (size < 12) return false;
  const data = new DataView(bytes.buffer, bytes.byteOffset, size);
  const word = (at: number) => data.getUint32(at);
  if (word(0) === 0x52494646 && word(8) === 0x57454250 && size >= 21) {
    // RIFF WebP. Only an extended VP8X header can declare animation.
    const tag = word(12);
    return tag === 0x56503820 || tag === 0x5650384c || (tag === 0x56503858 && !(bytes[20]! & 2));
  }
  if (word(0) === 0x89504e47 && word(4) === 0x0d0a1a0a) {
    for (let at = 8; at + 12 <= size; at += 12 + word(at)) {
      if (word(at + 4) === 0x6163544c) return word(at) === 8 && at + 20 <= size && word(at + 8) === 1; // acTL
      if (word(at + 4) === 0x49444154) return true; // IDAT before acTL
    }
  }
  if (word(4) === 0x66747970 && word(0) >= 16 && word(0) <= size) {
    // AVIF sequences have the avis brand, either major or compatible.
    let still = false;
    for (let at = 8; at + 4 <= word(0); at += 4) {
      if (at === 12) continue;
      if (word(at) === 0x61766973) return false;
      if (word(at) === 0x61766966) still = true;
    }
    return still;
  }
  if ((word(0) >>> 8) === 0x474946 && size >= 13) {
    // Walk GIF blocks, skipping colour tables and length-prefixed data.
    const palette = (flags: number) => flags & 128 ? 6 << (flags & 7) : 0;
    let frames = 0, at = 13 + palette(bytes[10]!);
    while (at < size) {
      const tag = bytes[at++];
      if (tag === 0x3b) return frames === 1;
      if (tag === 0x21) at++;
      else if (tag === 0x2c && at + 10 <= size) {
        if (++frames > 1) return false;
        at += 10 + palette(bytes[at + 8]!);
      } else return false;
      while (at < size && bytes[at]) at += 1 + bytes[at]!;
      at++;
    }
  }
  return false;
}

/** The type and bytes of an embedded raster picture, when it is one that can hold more than one frame. */
export function movingPicture(src: string, matchWebKit = false): { type: string; bytes: Uint8Array } | undefined {
  const match = /^data:image\/([a-z]+);base64,([a-z\d+/=\s]+)$/i.exec(src);
  const kind = match?.[1]?.toLowerCase();
  if (!match || !kind || !MOVES.has(kind)) return;
  try {
    // The animation flag is in the first 21 bytes. Avoid allocating
    // and decoding the rest of a static WebP just to check the flag.
    if (!matchWebKit && kind === 'webp' && match[2]!.length >= 28) {
      const prefix = match[2]!.slice(0, 28);
      if (/^[a-z0-9+/]+$/i.test(prefix)) {
        const head = Uint8Array.from(atob(prefix), c => c.charCodeAt(0));
        if (singleFrame(head)) return;
      }
    }
    const text = atob(match[2]!.replace(/\s+/g, ''));
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    if (singleFrame(bytes) && !(matchWebKit && kind === 'webp')) return;
    return { type: 'image/' + kind, bytes };
  } catch {
    return;
  }
}

/** The first frame of the picture as a PNG data address, or nothing when it cannot be read. */
export async function firstFrame(src: string, matchWebKit = false): Promise<string | undefined> {
  const picture = movingPicture(src, matchWebKit);
  if (!picture) return;
  try {
    let width = 0, height = 0, draw: (context: CanvasRenderingContext2D) => void;
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(new Blob([picture.bytes as BlobPart], { type: picture.type }));
      ({ width, height } = bitmap);
      draw = (context) => context.drawImage(bitmap, 0, 0);
    } else {
      const image = new Image();
      image.src = src;
      await image.decode();
      ({ naturalWidth: width, naturalHeight: height } = image);
      draw = (context) => context.drawImage(image, 0, 0);
    }
    if (!width || !height) return;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) return;
    draw(context);
    const frozen = canvas.toDataURL('image/png');
    return frozen.startsWith('data:image/png;base64,') ? frozen : undefined;
  } catch {
    return;
  }
}
