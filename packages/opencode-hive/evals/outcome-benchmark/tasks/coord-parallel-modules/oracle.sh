#!/bin/sh
set -eu
cd "$1"
mkdir -p src/formatters
cat > src/formatters/csv.js <<'FILE'
export function csv(rows) {
  const field = value => /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
  return rows.map(row => row.map(field).join(',')).join('\n');
}
FILE
cat > src/formatters/table.js <<'FILE'
export function table(rows) {
  const widths = [];
  for (const row of rows) row.forEach((cell, i) => widths[i] = Math.max(widths[i] || 0, cell.length));
  return rows.map(row => row.map((cell, i) => i === row.length - 1 ? cell : cell.padEnd(widths[i])).join(' | ')).join('\n');
}
FILE
cat > README.md <<'FILE'
| Formatter | Input |
| --- | --- |
| text | string |
| csv | rows |
| table | rows |
FILE
mkdir -p src
cat > src/index.js <<'FILE'
export { text } from './formatters/text.js';
export { csv } from './formatters/csv.js';
export { table } from './formatters/table.js';
FILE
git add -- src/formatters/csv.js src/formatters/table.js README.md src/index.js
git commit -qm 'Apply requested change'
