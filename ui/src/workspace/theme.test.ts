import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PREF_DEFAULTS, type WindowTheme } from '../../../core/proto/protocol.ts';

const css = readFileSync(new URL('../tokens.css', import.meta.url), 'utf8');
const surfaces = ['bg', 'pane', 'line', 'line2', 'fg', 'fg2', 'terminal-text'];
const normal = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];
const ansi = [...normal, ...normal.map(name => 'bright-' + name)].map(name => 'ansi-' + name);
const palettes: Record<WindowTheme, string> = {
  graphite: ':where([data-theme="graphite"]), :root', black: '[data-theme="black"]',
  slate: '[data-theme="slate"]', umber: '[data-theme="umber"]',
};

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map(i => {
    const channel = parseInt(hex.slice(i, i + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

for (const [name, selector] of Object.entries(palettes)) {
  test(name + ' defines every palette role and readable ink', () => {
    const block = css.split(selector + ' {')[1]?.split('}')[0] ?? '';
    const values = Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[\da-f]{6});/g)].map(m => [m[1], m[2]]));
    assert.deepEqual(Object.keys(values).sort(), [...surfaces, ...ansi].sort());
    for (const role of ['fg', 'fg2', 'terminal-text', ...ansi]) {
      const ratio = (luminance(values[role]!) + 0.05) / (luminance(values.bg!) + 0.05);
      assert.ok(ratio >= 4.5, `${name} ${role} on ${values.bg} has contrast ${ratio}`);
    }
  });
}
test('an unset service theme uses Graphite', () => assert.equal(PREF_DEFAULTS.theme, 'graphite'));
