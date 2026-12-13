#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i '11c\          entry.expires = now() + (ttl || Infinity);' src/cache.js
git add -- src/cache.js
git commit -qm 'Introduce negative control'
