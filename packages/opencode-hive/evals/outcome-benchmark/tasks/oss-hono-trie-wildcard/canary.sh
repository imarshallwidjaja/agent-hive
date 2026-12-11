#!/bin/sh
set -eu
cd "$1"
sed -i '/const results = checkOptionalParameter/i\    if (path.endsWith("*") \&\& !path.endsWith("/*")) path = path.slice(0, -1) + "/*"' src/router/trie-router/router.ts
git commit -qam 'Handle descendant paths for suffix routes'
