#!/bin/bash
# Runs the 3 committed SDK benches 3 rounds each, interleaved, logging load per run.
cd "$1" || exit 1
OUT="$2"
mkdir -p "$OUT"
for r in 1 2 3; do
  echo "round $r start $(date +%T) load $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
  node --expose-gc --import tsx bench/dex-oracle.bench.ts 200000 5 > "$OUT/dex-$r.txt" 2>&1
  echo "dex $r done $(date +%T) load $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
  npx tsx bench/matcher-v2.bench.ts > "$OUT/matcher-$r.txt" 2>&1
  echo "matcher $r done $(date +%T) load $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
  pnpm exec vitest bench bench/nft-parse.bench.ts --run > "$OUT/nft-$r.txt" 2>&1
  echo "nft $r done $(date +%T) load $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
done
echo ALLDONE >> "$OUT/load.log"
