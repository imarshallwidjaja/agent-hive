#!/bin/sh
set -eu
cd "$1"
cat > src/paths.js <<'FILE'
import { isAbsolute, relative, sep } from 'node:path';
export function inside(root, path) {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
FILE
cat > src/validate.js <<'FILE'
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { inside } from './paths.js';
function metadata(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('invalid metadata');
    metadata(child);
  }
}
export function validate(source, manifest, { maxBytes = 65536, maxFiles = 64 }) {
  const files = manifest?.files;
  if (![maxBytes, maxFiles].every(n => Number.isSafeInteger(n) && n >= 0) || !Array.isArray(files) ||
      files.length > maxFiles || new Set(files).size !== files.length) throw new Error('invalid limits or file list');
  metadata(manifest.metadata);
  let bytes = 0;
  for (const file of files) {
    if (typeof file !== 'string' || file.includes('\0')) throw new Error('invalid path');
    const parts = file.split('/');
    if (parts.some(p => !p || p === '..' || p === '.') || !inside(source, join(source, file))) throw new Error('invalid path');
    let path = source;
    for (const part of parts) {
      path = join(path, part);
      if (lstatSync(path).isSymbolicLink()) throw new Error('linked entry');
    }
    const entry = lstatSync(path);
    if (!entry.isFile()) throw new Error('regular file required');
    bytes += entry.size;
    if (bytes > maxBytes) throw new Error('bundle too large');
  }
  return files;
}
FILE
cat > src/importer.js <<'FILE'
import { copyFileSync, lstatSync, mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { validate } from './validate.js';
export function importBundle(source, dest, manifest, limits = {}) {
  const files = validate(source, manifest, limits);
  if (lstatSync(dest, { throwIfNoEntry: false })) throw new Error('destination exists');
  const stage = mkdtempSync(join(dirname(dest), '.stage-'));
  try {
    for (const file of files) {
      const target = join(stage, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(source, file), target);
    }
    renameSync(stage, dest);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
FILE
sed -i 's/Invalid index page/Invalid bundle/' src/server.js
cat >> test/public.test.js <<'FILE'
test('never replaces an existing release', t => {
  const root = mkdtempSync(join(tmpdir(), 'publisher-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const src = join(root, 'src');
  mkdirSync(src);
  writeFileSync(join(src, 'index.html'), 'old');
  const dest = join(root, 'site');
  assert.equal(publish(src, dest, { files: ['index.html'] }).status, 201);
  writeFileSync(join(src, 'index.html'), 'new');
  assert.equal(publish(src, dest, { files: ['index.html'] }).status, 400);
  assert.equal(readFileSync(join(dest, 'index.html'), 'utf8'), 'old');
});
FILE
git add src test
git commit -qm 'Validate all entries before publishing a staged release'
