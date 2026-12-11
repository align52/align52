// Flex measures a typeset run from advance to advance. The key is spaced from the
// visible ink instead. Cache just the outside glyphs: typing a new session name
// does not allocate a bitmap for the whole name. WebKit reports the full advance
// for actualBoundingBoxRight, so measure the two side bearings from coverage.
const bearings = new Map<string, [number, number]>();
let context: CanvasRenderingContext2D | null | undefined;

function sides(font: string, glyph: string): [number, number] {
  const id = font + '\n' + glyph;
  const cached = bearings.get(id);
  if (cached) return cached;
  const ctx = context!;
  ctx.font = font;
  const advance = ctx.measureText(glyph).width, scale = 8, pad = 4;
  ctx.canvas.width = Math.ceil((advance + 2 * pad) * scale);
  ctx.canvas.height = 32 * scale;
  ctx.scale(scale, scale);
  ctx.font = font;
  ctx.fillText(glyph, pad, 23);
  const {width, height, data} = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  let first = width, last = 0;
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      if (data[(y * width + x) * 4 + 3]! < 32) continue;
      first = Math.min(first, x);
      last = x + 1;
      break;
    }
  }
  const result: [number, number] = last ? [first / scale - pad, advance - last / scale + pad] : [0, 0];
  bearings.set(id, result);
  return result;
}

function setBearing(part: HTMLElement, name: string, value: number) {
  const px = value + 'px';
  if (part.style.getPropertyValue(name) !== px) part.style.setProperty(name, px);
}

export function fitKeyInk(key: HTMLButtonElement) {
  if (key.hasAttribute('data-square') || !window.CanvasRenderingContext2D) return;
  context ??= document.createElement('canvas').getContext('2d', {willReadFrequently:true});
  if (!context) return;
  // An engine may round the half-pixel Retina edge up to a CSS pixel.
  setBearing(key, '--edge-box', parseFloat(getComputedStyle(key).borderLeftWidth));
  for (const part of key.children) {
    if (!(part instanceof HTMLElement) || part.querySelector('svg,img') || !part.textContent) continue;
    const style = getComputedStyle(part);
    if (style.display === 'none') continue;
    const chars = Array.from(part.textContent.trim());
    if (!chars.length) continue;
    const font = [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');
    const [left] = sides(font, chars[0]!);
    const [, right] = sides(font, chars[chars.length - 1]!);
    setBearing(part, '--ink-before', -left);
    setBearing(part, '--ink-after', -right);
  }
  if (!key.hasAttribute('data-optical')) key.dataset.optical = '';
}
