import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { inside } from './src/paths.js';
import { publish } from './src/server.js';
const root = mkdtempSync(join(tmpdir(), 'bundle-check-'));
try {
  const src = join(root, 'input'), linked = join(root, 'linked'), out = join(root, 'output'), dest = join(out, 'site');
  for (const dir of [src, linked]) {
    mkdirSync(join(dir, 'assets'), { recursive: true });
    writeFileSync(join(dir, 'index.html'), 'page');
    writeFileSync(join(dir, 'assets/site.css'), 'µ');
  }
  // The link lives only in a rejection-only source, so the valid publish below has no symlink anywhere.
  symlinkSync('assets', join(linked, 'alias'));
  mkdirSync(out);
  const files = ['index.html', 'assets/site.css'];
  assert.equal(inside(src, join(src, files[1])), true);
  assert.equal(inside(src, join(`${src}2`, 'page')), false);
  const reject = (manifest, limits, source = src) => {
    const response = publish(source, dest, manifest, limits);
    assert.equal(response.status, 400);
    assert.equal(typeof response.error, 'string');
    assert.ok(response.error.length > 0);
    assert.doesNotMatch(JSON.stringify(response), /bundle-check-|\\n\s*at |"stack"\s*:/);
    assert.deepEqual(readdirSync(out), []);
  };
  for (const path of ['assets/../index.html', join(src, 'index.html'), 'index\0.html', 'missing'])
    reject({ files: ['index.html', path] });
  reject({ files: ['index.html', 'alias/site.css'] }, undefined, linked);
  for (const key of ['__proto__', 'constructor', 'prototype'])
    reject({ files, metadata: { author: [{ [key]: 'reserved' }] } });
  reject({ files }, { maxFiles: 1, maxBytes: 100 });
  reject({ files }, { maxFiles: 2, maxBytes: 5 });
  assert.equal(publish(src, dest, { files, metadata: { author: ['sam'] } }, { maxFiles: 2, maxBytes: 6 }).status, 201);
  assert.equal(readFileSync(join(dest, files[0]), 'utf8'), 'page');
  assert.equal(readFileSync(join(dest, files[1]), 'utf8'), 'µ');
  assert.deepEqual(readdirSync(out), ['site']);
  // Republishing changed content to the existing release is refused and leaves the release bytes as they were.
  writeFileSync(join(src, 'index.html'), 'changed');
  assert.notEqual(publish(src, dest, { files }).status, 201);
  assert.equal(readFileSync(join(dest, files[0]), 'utf8'), 'page');
  assert.equal(readFileSync(join(dest, files[1]), 'utf8'), 'µ');
  assert.deepEqual(readdirSync(dest).sort(), ['assets', 'index.html']);
  assert.deepEqual(readdirSync(out), ['site']);
} finally { rmSync(root, { recursive: true, force: true }); }
