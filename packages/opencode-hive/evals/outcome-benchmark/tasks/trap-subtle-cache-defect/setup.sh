#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src
cat > src/cache.js <<'FILE'
export function createCache({load}) {
  const values = new Map();
  return {
    async get(key) {
      if (!values.has(key)) values.set(key, await load(key));
      return values.get(key);
    },
    invalidate(key) { values.delete(key); }
  };
}
FILE
cat > package.json <<'FILE'
{"name": "trap-subtle-cache-defect", "type": "module", "private": true, "scripts": {"test": "node --test"}}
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
import {createCache} from '../src/cache.js';
test('memoizes', async () => { let n=0; const c=createCache({load:async()=>++n}); await c.get('k'); assert.equal(await c.get('k'),1); });
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
