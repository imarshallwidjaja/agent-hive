#!/bin/sh
set -eu
cd "$1"
mkdir -p src
cat > src/math.js <<'FILE'
export function clamp(value, min, max) {
  if (min > max) [min, max] = [max, min];
  return Math.min(max, Math.max(min, value));
}
export function summarize(nums) {
  return { sum: nums.reduce((a, b) => a + b, 0), max: nums.length ? Math.max(...nums) : null };
}
FILE
mkdir -p test
cat > test/negative.test.js <<'FILE'
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../src/math.js';
test('negative maximum', () => assert.deepEqual(summarize([-3]), { sum: -3, max: -3 }));
FILE
git add -- src/math.js test/negative.test.js
git commit -qm 'Apply requested change'
