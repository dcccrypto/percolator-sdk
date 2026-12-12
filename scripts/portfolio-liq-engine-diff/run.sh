#!/usr/bin/env bash
# Regenerate fixtures/v22/portfolio-liq-engine-primitives-e474de3d.txt from the engine source.
# Usage: ENGINE=~/agent-work/percolator scripts/portfolio-liq-engine-diff/run.sh [rowsPerOp=5000]
# Needs only rustc (plain `rustc -O`, no cargo) and a percolator checkout that has the pinned SHA.
set -euo pipefail
SHA=e474de3d693218c37b0cbbc0b279630df776c899 # feat/v22-engine-rc23-2026-10-22
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
ENGINE="${ENGINE:?set ENGINE to a percolator checkout}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
git -C "$ENGINE" show "$SHA:src/wide_math.rs" > "$TMP/wide_math.rs"
cp "$HERE/primitives.rs" "$TMP/primitives.rs"
rustc -O --edition 2021 -A warnings -o "$TMP/primitives" "$TMP/primitives.rs"
node "$HERE/gen-cases.mjs" "${1:-5000}" | "$TMP/primitives" > "$TMP/out.txt"
mv "$TMP/out.txt" "$ROOT/fixtures/v22/portfolio-liq-engine-primitives-e474de3d.txt"
wc -l "$ROOT/fixtures/v22/portfolio-liq-engine-primitives-e474de3d.txt"
