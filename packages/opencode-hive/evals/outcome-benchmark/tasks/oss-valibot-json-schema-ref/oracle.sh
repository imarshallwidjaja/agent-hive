#!/bin/sh
# open-circle/valibot 27ecfefc2f8f1cfb625954c87a39d8a673772bdc (MIT)
set -eu
git -C "$1" apply --unidiff-zero "$(dirname "$0")/reference.patch"
git -C "$1" commit -qam 'Apply reference conversion fix'
