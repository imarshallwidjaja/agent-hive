#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
cat > docs/wip.md <<'FILE'
Draft notes
Replaced by release notes.
FILE
git add -- docs/wip.md
git commit -qm 'Introduce negative control'
