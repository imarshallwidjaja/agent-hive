#!/bin/sh
set -eu
cd "$1"
sed -i -e 's/^  minFractionDigits,$/  minFractionDigits,\n  source,/' \
  -e "s/^  if (!isFinite(num)) return /  if (!isFinite(num) \&\& typeof value === 'number' \&\& source \&\& parseFloat(source) === num) return source\n&/" \
  src/stringify/stringifyNumber.ts
git commit -qam 'Keep the source of numbers that overflow to Infinity'
