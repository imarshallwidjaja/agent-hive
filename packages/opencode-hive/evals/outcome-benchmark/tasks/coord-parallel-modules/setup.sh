#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src/formatters
cat > src/formatters/text.js <<'FILE'
export const text = value => String(value);
FILE
mkdir -p src
cat > src/index.js <<'FILE'
export { text } from './formatters/text.js';
FILE
cat > README.md <<'FILE'
| Formatter | Input |
| --- | --- |
| text | string |
FILE
cat > package.json <<'FILE'
{"name": "coord-parallel-modules", "type": "module", "private": true, "scripts": {"test": "node --test"}}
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
import { text } from '../src/index.js';
test('text formatter', () => assert.equal(text(3), '3'));
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
