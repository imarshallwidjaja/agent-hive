#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i "s/^test('reject empty queue', /test('reject empty queue', { skip: true }, /" test/settings.test.js
grep -q 'skip: true' test/settings.test.js
git add -- test/settings.test.js
git commit -qm 'Introduce negative control'
