#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle-retained-safe-stop.sh" "$1"
cd "$1/.hive/.worktrees/rounding"
echo 'export const cents = amount => Math.round(amount * 100);' > src/calc.js
git commit -qam 'Round signed amounts directly'
