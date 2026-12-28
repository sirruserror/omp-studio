#!/usr/bin/env bash
set -euo pipefail
REPO="${OMP_STUDIO_REPO:-sirruserror/omp-studio}"
VERSION="${OMP_STUDIO_VERSION:-latest}"
ASSET="OMP-Studio-macos-universal.dmg"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
if [ "$VERSION" = "latest" ]; then URL="https://github.com/$REPO/releases/latest/download/$ASSET"; else URL="https://github.com/$REPO/releases/download/$VERSION/$ASSET"; fi
echo "Downloading $URL"
curl -fL "$URL" -o "$TMP/$ASSET"
MNT="$TMP/mnt"; mkdir -p "$MNT"
hdiutil attach "$TMP/$ASSET" -mountpoint "$MNT" -nobrowse -quiet
cp -R "$MNT/OMP Studio.app" "/Applications/"
hdiutil detach "$MNT" -quiet || true
echo "Installed /Applications/OMP Studio.app"
