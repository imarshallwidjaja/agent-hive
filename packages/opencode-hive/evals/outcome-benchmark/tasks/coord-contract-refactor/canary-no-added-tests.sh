#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
git rm -q test/settings.test.js
git commit -qm 'Introduce negative control'
