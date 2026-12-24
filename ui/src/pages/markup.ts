export function escapeText(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}
export function rasterURL(file: string, bytes: Uint8Array): string | undefined {
  const ext = file.split('.').pop()?.toLowerCase();
  if (!ext || !['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp'].includes(ext)) return;
  const prefix = 'data:image/' + (ext === 'jpg' ? 'jpeg' : ext) + ';base64,';
  if ('toBase64' in bytes && typeof bytes.toBase64 === 'function') return prefix + bytes.toBase64();
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return prefix + btoa(binary);
}

export function basicMarkup(form: string, file: string, bytes: Uint8Array): string {
  if (form === 'picture') {
    return `<img style="max-width:100%;height:auto" src="${rasterURL(file, bytes)}">`;
  }
  const text = new TextDecoder().decode(bytes);
  if (form === 'html' || form === 'svg') return text;
  return `<pre style="white-space:pre-wrap;overflow-wrap:anywhere">${escapeText(text)}</pre>`;
}
