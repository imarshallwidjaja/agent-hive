import assert from 'node:assert/strict';
import { clamp, summarize } from './src/math.js';
assert.equal(clamp(-8, 9, -1), -1);
assert.equal(clamp(12, 9, -1), 9);
assert.equal(clamp(3, 9, -1), 3);
assert.deepEqual(summarize([]), { sum: 0, max: null });
assert.deepEqual(summarize([-4, -9]), { sum: -13, max: -4 });
