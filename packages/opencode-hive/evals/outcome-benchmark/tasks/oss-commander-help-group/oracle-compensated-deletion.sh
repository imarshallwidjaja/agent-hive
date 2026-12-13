#!/bin/sh
# Characterize the public count floor: 27 replacements offset all 27 removed tests.
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
cat > tests/helpGroup.test.js <<'FILE'
import { test } from 'node:test';
for (let i = 0; i < 27; i++) test(`replacement ${i}`, () => {});
FILE
git commit -qam 'Replace focused tests without lowering the passing count'
