#!/bin/sh
# eemeli/yaml bf03c0cb1ee997c56ed85c70f56c73e05b1cc001 (ISC)
set -eu
git -C "$1" apply --unidiff-zero "$(dirname "$0")/reference.patch"
git -C "$1" commit -qam 'Apply reference number source fix'
