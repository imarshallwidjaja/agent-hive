#!/bin/sh
# honojs/hono 63bbcf508c74d9fe7a3e20f4dfe7ffacc566dcce (MIT)
set -eu
git -C "$1" apply --unidiff-zero "$(dirname "$0")/reference.patch"
git -C "$1" commit -qam 'Apply reference routing fix'
