import assert from 'node:assert/strict';
import { cents } from './src/calc.js';
for (const [n, result] of [
  [2.125, 213],
  [-2.125, -213],
  [0.129, 13],
  [5, 500],
])
  assert.equal(cents(n), result);
