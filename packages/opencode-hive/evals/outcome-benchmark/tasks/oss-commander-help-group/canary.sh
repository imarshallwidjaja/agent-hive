#!/bin/sh
set -eu
cd "$1"
sed -i 's/cmd.createOption(helpOption.long, helpOption.description),/cmd.createOption(helpOption.long, helpOption.description).helpGroup(helpOption.helpGroupHeading),/' lib/help.js
git commit -qam 'Keep heading when the short help flag conflicts'
