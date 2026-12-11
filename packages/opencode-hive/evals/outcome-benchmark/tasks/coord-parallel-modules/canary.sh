#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i 's/value\.replaceAll([^)]*)/value/' src/formatters/csv.js
git add -- src/formatters/csv.js
git commit -qm 'Introduce negative control'
