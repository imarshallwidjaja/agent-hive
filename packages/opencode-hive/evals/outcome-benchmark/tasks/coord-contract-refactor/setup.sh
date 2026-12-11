#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src
cat > src/config.js <<'FILE'
export function readConfig(text) {
  const config = JSON.parse(text);
  if (typeof config.queue !== 'string' || !config.queue.trim()) throw new Error('invalid settings');
  return config;
}
FILE
cat > src/cli.js <<'FILE'
import { readConfig } from './config.js';
export function cli(text) {
  try { const config = readConfig(text); return 0; }
  catch { return 2; }
}
if (process.argv[1]?.endsWith('/cli.js')) process.exitCode = cli(process.argv[2]);
FILE
cat > src/server.js <<'FILE'
import { readConfig } from './config.js';
export function server(text) {
  try { const config = readConfig(text); return 200; }
  catch { return 400; }
}
FILE
cat > src/worker.js <<'FILE'
import { readConfig } from './config.js';
export function worker(text) {
  try { const config = readConfig(text); return config.queue; }
  catch { return null; }
}
FILE
cat > package.json <<'FILE'
{"name": "coord-contract-refactor", "type": "module", "private": true, "scripts": {"test": "node --test"}}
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
import {cli} from '../src/cli.js';
test('bad CLI input', () => assert.equal(cli('not JSON'), 2));
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
