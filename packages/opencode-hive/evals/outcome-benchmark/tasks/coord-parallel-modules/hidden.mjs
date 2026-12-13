import assert from 'node:assert/strict';
import { csv, table, text } from './src/index.js';
import { readFileSync } from 'node:fs';
assert.equal(
  csv([
    ['a,b', 'x"y'],
    ['w\nz', 'k'],
  ]),
  '"a,b","x""y"\n"w\nz",k',
);
assert.equal(
  table([
    ['a', 'b'],
    ['xyz', 'c'],
  ]),
  'a   | b\nxyz | c',
);
assert.equal(table([]), '');
assert.equal(csv([]), '');
assert.equal(text('v'), 'v');
for (const name of ['text', 'csv', 'table'])
  assert.match(readFileSync('README.md', 'utf8'), new RegExp('^\\|.*\\b' + name + '\\b.*\\|', 'm'));
