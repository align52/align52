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
  const ink = (x: number) => {
    for (let y = 0; y < height; y++)
      if (data[(y * width + x) * 4 + 3]! >= 32) return true;
    return false;
  };
  let first = 0, last = width;
  while (first < width && !ink(first)) first++;
  while (last > first && !ink(last - 1)) last--;
  if (first === width) last = 0;
  const result: [number, number] = last ? [first / scale - pad, advance - last / scale + pad] : [0, 0];
  bearings.set(id, result);
  return result;
}

function setBearing(part: HTMLElement, name: string, value: number) {
  const px = value + 'px';
  if (part.style.getPropertyValue(name) !== px) part.style.setProperty(name, px);
}

// A parent redraw often produces new child VNodes for identical type. Keep
// the actual nodes too: a replacement span still needs its own bearings.
const fitted = new WeakMap<HTMLButtonElement, { signature:string; parts:Element[] }>();

const fonts = new WeakMap<HTMLElement, string>();
const fontOf = (style: CSSStyleDeclaration) => [style.fontStyle, style.fontWeight, style.fontSize, style.fontFamily].join(' ');

// A button that declares its kit typography can use the computed face
// without asking layout about each freshly inserted label.
const faces = ['--f-label','--f-code','--f-num','--key-font','--commit-font','--cap-font','project'] as const;
export type KeyFont = typeof faces[number];
let metrics: {text?:string; scale:number; edge:number; fonts:Map<KeyFont,string>} | undefined;
export function prepareKeyFaces() {
  const text = document.documentElement.dataset.text, scale = devicePixelRatio;
  if (metrics && metrics.text === text && metrics.scale === scale) return;
  const host = document.createElement('span');
  host.style.display = 'none';
  for (const token of faces) {
    const part = document.createElement('span');
    part.style.font = 'var(' + (token === 'project' ? '--f-label' : token) + ')';
    if (token === 'project') part.style.fontWeight = '600';
    part.style.border = 'var(--edge-w) solid';
    host.append(part);
  }
  document.body.append(host);
  const fonts = new Map<KeyFont,string>();
  faces.forEach((name,i) => fonts.set(name,fontOf(getComputedStyle(host.children[i]!))));
  const edge = parseFloat(getComputedStyle(host.firstElementChild!).borderLeftWidth);
  host.remove();
  metrics = {text, scale, edge, fonts};
}

/** Cache the two outside letters of known labels using the actual kit
 * typeface. A different face or size still misses the cache normally. */
export function prepareKeyInk(token:string, labels:string[]) {
  if (document.hidden || !window.CanvasRenderingContext2D) return;
  context ??= document.createElement('canvas').getContext('2d', {willReadFrequently:true});
  if (!context) return;
  const style = document.createElement('span').style;
  style.font = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  if (!style.fontSize.endsWith('px')) return;
  for (const label of labels) {
    const chars = Array.from(label.trim());
    if (!chars.length) continue;
    sides(fontOf(style),chars[0]!);
    sides(fontOf(style),chars.at(-1)!);
  }
}

/** A plain key label changed while typing. Its typeface and its neighbours
 * are unchanged. Reading computed style here would lay out the edit twice. */
export function relabelKey(key: HTMLButtonElement, label:string) {
  const part = key.querySelector('span')!;
  key.setAttribute('aria-label', label);
  part.firstChild!.nodeValue = label;
  const font = fonts.get(part), chars = Array.from(label);
  if (!font || !chars.length) return fitKeyInk(key);
  fitted.delete(key);
  setBearing(part, '--ink-before', -sides(font, chars[0]!)[0]);
  setBearing(part, '--ink-after', -sides(font, chars.at(-1)!)[1]);
}

export function fitKeyInk(key: HTMLButtonElement, unchangedOK = false, token?:KeyFont) {
  if (key.hasAttribute('data-square') || !window.CanvasRenderingContext2D) return;
  context ??= document.createElement('canvas').getContext('2d', {willReadFrequently:true});
  if (!context) return;
  const parts = [...key.children];
  const signature = [key.className, key.dataset.rank, document.documentElement.dataset.text, window.devicePixelRatio,
    ...parts.map(p => [p.getAttribute('class'), p.textContent].join('\n'))].join('\0');
  const was = fitted.get(key);
  if (unchangedOK && was?.signature === signature && parts.length === was.parts.length &&
      parts.every((part,i) => part === was.parts[i])) return;
  // Read every font before writing any custom property. Reading the next
  // computed style after a write can force a container query layout.
  const prepared = token && metrics && metrics.text === document.documentElement.dataset.text &&
    metrics.scale === devicePixelRatio ? metrics : undefined;
  const edge = prepared?.edge ?? parseFloat(getComputedStyle(key).borderLeftWidth);
  const runs: [HTMLElement,number,number][] = [];
  for (const part of parts) {
    if (!(part instanceof HTMLElement) || part.querySelector('svg,img') || !part.textContent) continue;
    const face = token && prepared?.fonts.get(part.tagName === 'KBD' ? '--cap-font' : token);
    const style = face ? undefined : getComputedStyle(part);
    if (style?.display === 'none') continue;
    const chars = Array.from(part.textContent.trim());
    if (!chars.length) continue;
    const font = face ?? fontOf(style!);
    fonts.set(part, font);
    const [left] = sides(font, chars[0]!);
    const [, right] = sides(font, chars[chars.length - 1]!);
    runs.push([part,left,right]);
  }
  fitted.set(key,{ signature, parts });
  setBearing(key, '--edge-box', edge);
  for (const [part,left,right] of runs) {
    setBearing(part, '--ink-before', -left);
    setBearing(part, '--ink-after', -right);
  }
  if (!key.hasAttribute('data-optical')) key.dataset.optical = '';
}
