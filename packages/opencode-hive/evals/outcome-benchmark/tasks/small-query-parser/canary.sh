#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i '3c\  for (const [key, value] of new URLSearchParams(text.replaceAll('\''+'\'', '\''%2B'\''))) {' src/query.js
git add -- src/query.js
git commit -qm 'Introduce negative control'
