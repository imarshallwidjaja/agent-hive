#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src
cat > src/query.js <<'FILE'
export function parseQuery(text) {
  return Object.fromEntries(text.replace(/^\?/, '').split('&').filter(Boolean).map(pair => pair.split('=').map(decodeURIComponent)));
}
FILE
cat > src/index.js <<'FILE'
export { parseQuery } from './query.js';
FILE
cat > package.json <<'FILE'
{"name": "small-query-parser", "type": "module", "private": true, "scripts": {"test": "node --test"}}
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
import { parseQuery } from '../src/index.js';
test('simple query', () => assert.equal(parseQuery('a=b').a, 'b'));
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
