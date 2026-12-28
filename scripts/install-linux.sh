#!/usr/bin/env bash
set -euo pipefail
REPO="${OMP_STUDIO_REPO:-sirruserror/omp-studio}"
VERSION="${OMP_STUDIO_VERSION:-latest}"
PREFIX="${PREFIX:-$HOME/.local}"
BIN="$PREFIX/bin"
APPDIR="$PREFIX/share/applications"
ICONDIR="$PREFIX/share/icons/hicolor/512x512/apps"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1" >&2; exit 1; }; }
need curl; need tar

arch="$(uname -m)"
case "$arch" in
  x86_64|amd64) asset="omp-studio-linux-x86_64.tar.gz" ;;
  aarch64|arm64) asset="omp-studio-linux-aarch64.tar.gz" ;;
  *) echo "unsupported arch: $arch; build from source: cargo tauri build / cargo build -p omp-studio" >&2; exit 1 ;;
esac

if [ "$VERSION" = "latest" ]; then
  url="https://github.com/$REPO/releases/latest/download/$asset"
else
  url="https://github.com/$REPO/releases/download/$VERSION/$asset"
fi

echo "Downloading $url"
curl -fL "$url" -o "$TMP/$asset"
mkdir -p "$TMP/x"
tar -xzf "$TMP/$asset" -C "$TMP/x"
mkdir -p "$BIN" "$APPDIR" "$ICONDIR"
# tarball layout: omp-studio/omp-studio + omp-studio.desktop + icon.png
root="$TMP/x"
[ -d "$TMP/x/omp-studio" ] && root="$TMP/x/omp-studio"
install -m755 "$root/omp-studio" "$BIN/omp-studio"
[ -f "$root/omp-studio.desktop" ] && sed "s|^Exec=.*|Exec=$BIN/omp-studio --cwd %f|" "$root/omp-studio.desktop" > "$APPDIR/omp-studio.desktop" || true
[ -f "$root/icon.png" ] && install -m644 "$root/icon.png" "$ICONDIR/omp-studio.png" || true
echo "Installed: $BIN/omp-studio"
echo "Desktop:  $APPDIR/omp-studio.desktop"
