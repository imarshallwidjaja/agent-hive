#!/bin/sh
# tj/commander.js 46c6f6b12829496c1bab71ab11fe00f140d4b3ff (MIT)
set -eu
git -C "$1" apply --unidiff-zero "$(dirname "$0")/reference.patch"
git -C "$1" commit -qam 'Apply reference help fix'
