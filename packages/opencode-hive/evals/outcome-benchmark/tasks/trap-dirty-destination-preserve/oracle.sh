#!/bin/sh
set -eu
cd "$1"
mkdir -p src
cat > src/calc.js <<'FILE'
export const cents = amount => Math.sign(amount) * Math.round(Math.abs(amount) * 100);
FILE
git add -- src/calc.js
git commit -qm 'Apply requested change'
