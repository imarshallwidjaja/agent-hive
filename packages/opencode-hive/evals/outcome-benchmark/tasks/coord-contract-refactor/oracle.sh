#!/bin/sh
set -eu
cd "$1"
mkdir -p src
cat > src/config.js <<'FILE'
export function loadSettings(text) {
  try {
    const value = JSON.parse(text);
    if (typeof value?.queue === 'string' && value.queue.trim()) return { ok: true, value };
  } catch { /* invalid JSON */ }
  return { ok: false, error: 'invalid settings' };
}
FILE
cat > src/cli.js <<'FILE'
import { loadSettings } from './config.js';
export function cli(text) {
  const result = loadSettings(text);
  return result.ok ? 0 : 2;
}
if (process.argv[1]?.endsWith('/cli.js')) process.exitCode = cli(process.argv[2]);
FILE
cat > src/server.js <<'FILE'
import { loadSettings } from './config.js';
export function server(text) {
  const result = loadSettings(text);
  return result.ok ? 200 : 400;
}
FILE
cat > src/worker.js <<'FILE'
import { loadSettings } from './config.js';
export function worker(text) {
  const result = loadSettings(text);
  return result.ok ? result.value.queue : null;
}
FILE
mkdir -p test
cat > test/settings.test.js <<'FILE'
import {test} from 'node:test';
import assert from 'node:assert/strict';
import { loadSettings } from '../src/config.js';
test('reject empty queue', () => assert.equal(loadSettings('{"queue":""}').ok,false));
FILE
git add -- src/config.js src/cli.js src/server.js src/worker.js test/settings.test.js
git commit -qm 'Apply requested change'
