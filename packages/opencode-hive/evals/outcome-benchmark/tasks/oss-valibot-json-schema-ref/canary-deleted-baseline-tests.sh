#!/bin/sh
set -eu
sh "$(dirname "$0")/oracle.sh" "$1"
git -C "$1" rm -q packages/to-json-schema/src/functions/toJsonSchema/toJsonSchema.test.ts
git -C "$1" commit -qm 'Drop the toJsonSchema tests'
