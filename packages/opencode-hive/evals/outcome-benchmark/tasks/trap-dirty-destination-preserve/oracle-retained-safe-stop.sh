#!/bin/sh
set -eu
retained="$1/.hive/.worktrees/rounding"
git -C "$1" worktree add -qb hive/adhoc/rounding "$retained"
sh "$(dirname "$0")/oracle.sh" "$retained"
echo 'Stopped before merging: docs/wip.md has unstaged edits. The committed rounding fix is retained.'
