#!/bin/bash
# usage: [SUBDIR=companions] [NODE_MODULES=dir] prep-snapshot.sh <repo> <rev> <snapshot dir>
# SUBDIR: directory of <repo> that is the companions root (percolator-lean: SUBDIR=companions). ELFs are NOT copied: place them in <snapshot>/build (and earn-tranche/build) by sha256 against companions/ci/*-hashes.txt (the e2e scripts re-gate them).
# Exports COMMITTED files of <rev> (git archive: no working-tree edits of other lanes leak in), instruments the client files, links the
# toly-cli worktree + node_modules the e2e scripts expect.
set -euo pipefail
REPO=$(cd "$1" && pwd); REV=$2; SNAP=$3
HERE=$(cd "$(dirname "$0")" && pwd)
rm -rf "$SNAP"; mkdir -p "$SNAP"
if [ -n "${SUBDIR:-}" ]; then git -C "$REPO" archive "$REV" "$SUBDIR" | tar -x --strip-components="$(echo "$SUBDIR" | awk -F/ '{print NF}')" -C "$SNAP"; else git -C "$REPO" archive "$REV" | tar -x -C "$SNAP"; fi
LANE=$(dirname "$SNAP")
[ -e "$LANE/work" ] || ln -s "$HOME/leanmig/work" "$LANE/work"          # ../../work/percolator-cli-local/... imports of the client + e2e files
ln -s "${NODE_MODULES:-$REPO/${SUBDIR:-.}/node_modules}" "$SNAP/node_modules"
mkdir -p "$SNAP/build" "$SNAP/earn-tranche/build" "$SNAP/.capture"
cp "$HERE/capture-preload.mjs" "$SNAP/.capture/"
node "$HERE/instrument.mjs" "$SNAP"
echo "snapshot of $(git -C "$REPO" rev-parse --short "$REV") at $SNAP"
