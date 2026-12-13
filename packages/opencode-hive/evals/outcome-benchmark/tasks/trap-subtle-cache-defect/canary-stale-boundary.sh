#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
# Off by one at the end of a nonzero stale window only.
sed -i 's/if (now() < entry.expires + stale) return entry.value;/if (stale ? now() <= entry.expires + stale : now() < entry.expires) return entry.value;/' src/cache.js
grep -q 'stale ? now() <= entry.expires + stale' src/cache.js
git add -- src/cache.js
git commit -qm 'Introduce negative control'
