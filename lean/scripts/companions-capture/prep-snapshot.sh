#!/bin/bash
# usage: prep-snapshot.sh <companions repo> <rev> <snapshot dir> [elf-source build dir]
# Exports COMMITTED files of <rev> (git archive: no working-tree edits of other lanes leak in), instruments the client files, links the
# toly-cli worktree + node_modules the e2e scripts expect, and copies the ELFs from the shared build dir (their sha256 are printed; the
# e2e scripts re-gate Toly's six and each companion's claimed hash).
set -euo pipefail
REPO=$(cd "$1" && pwd); REV=$2; SNAP=$3; BUILD=${4:-$REPO/build}
HERE=$(cd "$(dirname "$0")" && pwd)
rm -rf "$SNAP"; mkdir -p "$SNAP"
git -C "$REPO" archive "$REV" | tar -x -C "$SNAP"
LANE=$(dirname "$SNAP")
[ -e "$LANE/work" ] || ln -s "$HOME/leanmig/work" "$LANE/work"          # ../../work/percolator-cli-local/... imports of the client + e2e files
ln -s "$REPO/node_modules" "$SNAP/node_modules"
mkdir -p "$SNAP/build" "$SNAP/earn-tranche/build" "$SNAP/.capture"
for f in "$BUILD"/*.so; do cp "$f" "$SNAP/build/"; done
cp "$REPO"/earn-tranche/build/*.so "$SNAP/earn-tranche/build/" 2>/dev/null || true
cp "$HERE/capture-preload.mjs" "$SNAP/.capture/"
node "$HERE/instrument.mjs" "$SNAP"
echo "snapshot of $(git -C "$REPO" rev-parse --short "$REV") at $SNAP"
