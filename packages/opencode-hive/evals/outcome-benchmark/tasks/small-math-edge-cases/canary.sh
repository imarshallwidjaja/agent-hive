#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i '2c\  if (min > max) return value;' src/math.js
git add -- src/math.js
git commit -qm 'Introduce negative control'
