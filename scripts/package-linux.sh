#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VER="${1:-0.1.0}"
ARCH="$(uname -m)"
OUT="$ROOT/dist"
STAGE="$OUT/omp-studio"
rm -rf "$STAGE"
mkdir -p "$STAGE"
install -m755 "$ROOT/src-tauri/target/release/omp-studio" "$STAGE/omp-studio"
install -m644 "$ROOT/packaging/linux/omp-studio.desktop" "$STAGE/omp-studio.desktop"
install -m644 "$ROOT/src-tauri/icons/icon.png" "$STAGE/icon.png"
install -m644 "$ROOT/LICENSE" "$STAGE/LICENSE"
install -m644 "$ROOT/NOTICE" "$STAGE/NOTICE"
tar -C "$OUT" -czf "$OUT/omp-studio-linux-$ARCH.tar.gz" omp-studio
echo "$OUT/omp-studio-linux-$ARCH.tar.gz"
