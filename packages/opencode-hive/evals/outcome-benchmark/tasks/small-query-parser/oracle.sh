#!/bin/sh
set -eu
cd "$1"
mkdir -p src
cat > src/query.js <<'FILE'
export function parseQuery(text) {
  const result = Object.create(null);
  for (const [key, value] of new URLSearchParams(text)) {
    if (!Object.hasOwn(result, key)) result[key] = value;
    else result[key] = [].concat(result[key], value);
  }
  return result;
}
FILE
git add -- src/query.js
git commit -qm 'Apply requested change'
