#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i '/for (const \[key, times\] of windows) {/a\        if (key !== subject) continue;' src/ratelimit.js
git commit -qam 'Expire only the current subject on access'
