import assert from 'node:assert/strict';
import { balancedSlotSpans } from '../src/slotLayout';
for (const limit of [3, 4] as const) {
  for (let count = 1; count <= 24; count++) {
    const spans = balancedSlotSpans(count, limit);
    assert.equal(spans.length, count);
    const rows: number[] = [];
    let width = 0, cells = 0;
    for (const span of spans) {
      assert.ok(Number.isInteger(span) && span >= 3 && span <= 12);
      width += span; cells++;
      assert.ok(width <= 12);
      if (width === 12) { rows.push(cells); width = 0; cells = 0; }
    }
    assert.equal(width, 0);
    assert.ok(Math.max(...rows) <= limit);
    assert.ok(Math.max(...rows) - Math.min(...rows) <= 1);
  }
}
assert.deepEqual(balancedSlotSpans(6, 4), [4, 4, 4, 4, 4, 4]);
assert.deepEqual(balancedSlotSpans(0, 3), []);
console.log('Slot layout passed: 1–24 slots, complete balanced rows, 6 → 3+3.');
