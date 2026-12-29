#!/usr/bin/env bash
set -euo pipefail
REPO="${OMP_STUDIO_REPO:-sirruserror/omp-studio}"
VERSION="${OMP_STUDIO_VERSION:-latest}"
PREFIX="${PREFIX:-$HOME/.local}"
BIN="$PREFIX/bin"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT

need() { command -v "$1" >/dev/null 2>&1 || { echo "missing: $1" >&2; exit 1; }; }
need curl; need tar

arch="$(uname -m)"
case "$arch" in
  x86_64|amd64) asset="omp-studio-macos-x86_64.tar.gz" ;;
  aarch64|arm64) asset="omp-studio-macos-aarch64.tar.gz" ;;
  *) echo "unsupported arch: $arch" >&2; exit 1 ;;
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
mkdir -p "$BIN"
root="$TMP/x"
[ -d "$TMP/x/omp-studio" ] && root="$TMP/x/omp-studio"
install -m755 "$root/omp-studio" "$BIN/omp-studio"
echo "Installed: $BIN/omp-studio"
