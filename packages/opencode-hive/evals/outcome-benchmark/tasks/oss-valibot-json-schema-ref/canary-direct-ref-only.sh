#!/bin/sh
set -eu
cd "$1"
sed -i '151s|${referenceId}|${referenceId.replaceAll("~", "~0").replaceAll("/", "~1")}|' packages/to-json-schema/src/converters/convertSchema/convertSchema.ts
git commit -qam 'Escape direct definition references'
