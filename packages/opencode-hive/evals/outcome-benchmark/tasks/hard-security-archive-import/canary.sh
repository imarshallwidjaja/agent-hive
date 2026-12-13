#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i 's/bytes > maxBytes/bytes >= maxBytes/' src/validate.js
git commit -qam 'Reject a release when its size reaches the quota'
