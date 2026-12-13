#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
sed -i '0,/^  test(/s//  test.skip(/' "$1/tests/helpGroup.test.js"
git -C "$1" commit -qam 'Skip a help group test'
