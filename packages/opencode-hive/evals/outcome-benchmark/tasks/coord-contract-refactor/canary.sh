#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i '4c\  return result.ok ? result.value.queue : '\'''\'';' src/worker.js
git add -- src/worker.js
git commit -qm 'Introduce negative control'
