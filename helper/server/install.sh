#!/bin/bash
# Installs/refreshes the LaunchAgents (no sudo). Re-run after editing anything in helper/server/.
set -e
cd "$(dirname "$0")"; S="$PWD"; R="$(cd ../.. && pwd)"; LA="$HOME/Library/LaunchAgents"; U="gui/$(id -u)"
chmod +x "$S"/*.sh "$S/ts"; mkdir -p "$LA"
for p in "$S"/*.plist; do
  name="$(basename "$p")"; label="${name%.plist}"
  sed -e "s#__REPO__#$R#g" -e "s#__HOME__#$HOME#g" "$p" > "$LA/$name"
  launchctl bootout "$U/$label" 2>/dev/null || true
  launchctl bootstrap "$U" "$LA/$name"
  echo "loaded $label"
done
