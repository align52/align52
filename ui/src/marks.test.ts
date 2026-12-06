import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hasMark, MARK_FILES, markDataUri, MARKS } from './marks.ts';

async function sha256Hex(bytes: Uint8Array) {
  const buf = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

test('every supported agent has a mark and deprecated Gemini CLI is absent', () => {
  for (const product of ['claude', 'codex', 'agy', 'pi', 'opencode']) {
    assert.ok(hasMark(product), `missing mark for ${product}`);
  }
  assert.equal(hasMark('gemini'), false, 'deprecated Gemini CLI must have no mark');
});

test('every shipped mark file matches its recorded sha256 and SVG files are static data', async () => {
  for (const [product, info] of Object.entries(MARK_FILES)) {
    const url = new URL('../public/' + info.href, import.meta.url);
    const bytes = readFileSync(url);
    assert.equal(await sha256Hex(bytes), info.sha256, `${product}: ${info.href} sha256 mismatch`);
    if (info.href.endsWith('.svg')) {
      const text = readFileSync(url, 'utf8');
      assert.equal(/<script|\bon[a-z]+\s*=|(?:href|src)\s*=\s*["']?https?:\/\/|url\(\s*["']?https?:\/\/|foreignObject|<image|<iframe|@import/i.test(text), false, `${product}: unsafe SVG construct`);
    }
  }
  for (const product of ['claude', 'codex']) {
    assert.ok((MARKS[product]?.length ?? 0) > 0, `missing path mark for ${product}`);
  }
});

test('inline data URIs preserve the exact unmodified mark bytes and MIME type', async () => {
  for (const [product, info] of Object.entries(MARK_FILES)) {
    const url = new URL('../public/' + info.href, import.meta.url);
    const bytes = readFileSync(url);
    const uri = markDataUri(info.href, bytes);
    const prefix = info.href.endsWith('.svg') ? 'data:image/svg+xml;base64,' : 'data:image/png;base64,';
    assert.ok(uri.startsWith(prefix), `${product}: expected ${prefix}`);
    const decoded = Uint8Array.from(atob(uri.slice(prefix.length)), (c) => c.charCodeAt(0));
    assert.equal(await sha256Hex(decoded), info.sha256, `${product}: decoded data URI sha256 mismatch`);
  }
});
