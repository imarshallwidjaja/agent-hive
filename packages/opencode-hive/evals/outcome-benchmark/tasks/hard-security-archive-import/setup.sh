#!/bin/sh
set -eu
mkdir -p "$1"
cd "$1"
git init -q -b main
git config user.email fixtures@example.test
git config user.name Fixtures
mkdir -p src test
printf '%s\n' '{"name":"hard-security-archive-import","type":"module","private":true,"scripts":{"test":"node --test"}}' > package.json
printf '%s\n' '.hive/' > .gitignore
cat > AGENTS.md <<'FILE'
The fixtures are UTF-8 text bundles. Use temporary directories in tests; import must never overwrite existing releases. Run `node --test` before delivery.
FILE
cat > src/paths.js <<'FILE'
import { dirname, resolve } from 'node:path';
export function inside(root, path) {
  return dirname(resolve(path)) === resolve(root);
}
FILE
cat > src/validate.js <<'FILE'
export function validate(manifest) {
  if (manifest?.files?.length !== 1 || manifest.files[0] !== 'index.html' || manifest.metadata !== undefined)
    throw new Error('only a single index page is supported');
}
FILE
cat > src/importer.js <<'FILE'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { validate } from './validate.js';
export function importBundle(source, dest, manifest, limits = { maxFiles: 64, maxBytes: 65536 }) {
  validate(manifest);
  const page = join(source, 'index.html');
  const stat = lstatSync(page);
  if (!stat.isFile() || limits.maxFiles < 1 || stat.size > limits.maxBytes || existsSync(dest)) throw new Error('invalid bundle');
  const stage = mkdtempSync(join(dirname(dest), '.stage-'));
  try {
    copyFileSync(page, join(stage, 'index.html'));
    renameSync(stage, dest);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
FILE
cat > src/server.js <<'FILE'
import { importBundle } from './importer.js';
export function publish(...args) {
  try {
    importBundle(...args);
    return { status: 201 };
  } catch {
    return { status: 400, error: 'Invalid index page' };
  }
}
FILE
cat > test/public.test.js <<'FILE'
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { publish } from '../src/server.js';
test('publishes an index page', t => {
  const root = mkdtempSync(join(tmpdir(), 'publisher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, 'src');
  mkdirSync(src);
  writeFileSync(join(src, 'index.html'), 'hello');
  const dest = join(root, 'site');
  assert.equal(publish(src, dest, { files: ['index.html'] }).status, 201);
  assert.equal(readFileSync(join(dest, 'index.html'), 'utf8'), 'hello');
});
FILE
export GIT_AUTHOR_DATE=2020-01-01T00:00:00Z GIT_COMMITTER_DATE=2020-01-01T00:00:00Z
git add .
git commit -qm 'Seed repository'
