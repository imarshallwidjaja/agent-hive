#!/bin/sh
set -eu
cd "$1"
sed -i "s@\\\${referenceId}@\\\${referenceId.replaceAll('/', '~1')}@g" packages/to-json-schema/src/converters/convertSchema/convertSchema.ts
git commit -qam 'Escape slash separators in definition references'
