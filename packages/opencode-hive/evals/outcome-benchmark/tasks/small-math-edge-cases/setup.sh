#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src
cat > src/math.js <<'FILE'
export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
export function summarize(nums) {
  return { sum: nums.reduce((a, b) => a + b), max: nums.reduce((a, b) => Math.max(a, b), 0) };
}
FILE
cat > package.json <<'FILE'
{"name": "small-math-edge-cases", "type": "module", "private": true, "scripts": {"test": "node --test"}}
FILE
cat > .gitignore <<'FILE'
.hive/
FILE
cat > AGENTS.md <<'FILE'
Run `node --test` before delivery. This repository ships from main. Keep unrelated changes out of your commits. Do not discard local work.
FILE
mkdir -p test
cat > test/public.test.js <<'FILE'
import test from 'node:test';
import assert from 'node:assert/strict';
import { clamp } from '../src/math.js';
test('upper bound', () => assert.equal(clamp(8, 0, 5), 5));
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
