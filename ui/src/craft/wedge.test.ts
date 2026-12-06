import test from 'node:test';
import assert from 'node:assert/strict';
import { turnOf, wedgePath } from './wedge.ts';

test('wedgePath covers the full 360 degree circle cleanly for every agent turn table', () => {
  for (const product of ['claude', 'codex', 'agy', 'opencode', 'pi', 'own', 'other']) {
    const bounds = turnOf(product);
    assert.ok(bounds.length >= 6, product);
    let total = 0;
    for (let k = 0; k < bounds.length; k++) {
      const from = bounds[k]!, to = bounds[(k + 1) % bounds.length]!;
      const span = (to - from + 360) % 360 || 360;
      total += span;
      const d = wedgePath(from, to);
      assert.ok(/^M12 12L-?\d+\.\d+ -?\d+\.\d+A17 17 0 [01] 1 -?\d+\.\d+ -?\d+\.\d+Z$/.test(d), d);
      assert.ok(d.includes(`A17 17 0 ${span > 180 ? 1 : 0} 1 `), d);
    }
    assert.equal(total, 360, product);
  }
});

test('wedgePath sets the large-arc flag for wide wedges (> 180 deg)', () => {
  assert.ok(wedgePath(0, 210).includes('A17 17 0 1 1 '));
  assert.ok(wedgePath(0, 90).includes('A17 17 0 0 1 '));
});
