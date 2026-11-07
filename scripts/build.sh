#!/usr/bin/env bash
# Build the finished site into a folder without touching the system.
# Usage: scripts/build.sh [OUT_DIR]   (default: ./build)
# Useful for previewing locally: python3 -m http.server -d build
# shellcheck source=scripts/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

OUT="${1:-$REPO_DIR/build}"
build_site "$OUT"
log "Built site in $OUT (version $VERSION)"
