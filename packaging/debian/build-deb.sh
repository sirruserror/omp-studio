#!/usr/bin/env bash
set -euo pipefail
VER="${1:-0.1.0}"
ARCH="${2:-amd64}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/dist"
STAGE="$OUT/deb/omp-studio_${VER}_${ARCH}"
rm -rf "$STAGE"
mkdir -p "$STAGE/DEBIAN" "$STAGE/usr/bin" "$STAGE/usr/share/applications" "$STAGE/usr/share/icons/hicolor/512x512/apps" "$STAGE/usr/share/doc/omp-studio"
cat > "$STAGE/DEBIAN/control" <<CTL
Package: omp-studio
Version: $VER
Section: devel
Priority: optional
Architecture: $ARCH
Depends: libwebkit2gtk-4.1-0, libgtk-3-0
Maintainer: Duckware Foundation <https://duckware.online>
Homepage: https://github.com/sirruserror/omp-studio
Description: Unofficial desktop GUI for the oh-my-pi (OMP) coding agent harness
 OMP Studio is an independent Rust/Tauri desktop app for OMP.
 It is not affiliated with the oh-my-pi project.
CTL
install -m755 "$ROOT/src-tauri/target/release/omp-studio" "$STAGE/usr/bin/omp-studio"
install -m644 "$ROOT/packaging/linux/omp-studio.desktop" "$STAGE/usr/share/applications/omp-studio.desktop"
install -m644 "$ROOT/src-tauri/icons/icon.png" "$STAGE/usr/share/icons/hicolor/512x512/apps/omp-studio.png"
install -m644 "$ROOT/LICENSE" "$STAGE/usr/share/doc/omp-studio/copyright"
install -m644 "$ROOT/NOTICE" "$STAGE/usr/share/doc/omp-studio/NOTICE"
mkdir -p "$OUT"
dpkg-deb --build "$STAGE" "$OUT/omp-studio_${VER}_${ARCH}.deb"
echo "$OUT/omp-studio_${VER}_${ARCH}.deb"
