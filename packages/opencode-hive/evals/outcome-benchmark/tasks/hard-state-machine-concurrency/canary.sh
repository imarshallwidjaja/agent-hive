#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
cd "$1"
sed -i 's/ \&\& now < job.expires//' src/leases.js
git commit -qam 'Validate ownership by token alone'
