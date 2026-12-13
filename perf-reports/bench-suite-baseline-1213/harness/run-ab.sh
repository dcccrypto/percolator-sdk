#!/bin/bash
# A/B: run the committed benches at d09c470 (state when the last bench PR landed) and at head 34ee809,
# interleaved per bench per round, so both sides see the same load and the same (PRI 4) QoS.
OLD=/tmp/bsb/wt-d09c470
NEW=/Users/khubair/agent-work/wt/J-20261213-SDK-PERF-REPORT-BENCHSUITEBASELINE
OUT=/tmp/bsb/ab
mkdir -p "$OUT"
for r in 1 2 3; do
  for side in old new; do
    if [ $side = old ]; then D=$OLD; else D=$NEW; fi
    cd "$D" || exit 1
    echo "$side r$r dex start $(date +%T) $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
    node --expose-gc --import tsx bench/dex-oracle.bench.ts 200000 5 > "$OUT/$side-dex-$r.txt" 2>&1
  done
  for side in old new; do
    if [ $side = old ]; then D=$OLD; else D=$NEW; fi
    cd "$D" || exit 1
    echo "$side r$r matcher start $(date +%T) $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
    npx tsx bench/matcher-v2.bench.ts > "$OUT/$side-matcher-$r.txt" 2>&1
  done
  for side in old new; do
    if [ $side = old ]; then D=$OLD; else D=$NEW; fi
    cd "$D" || exit 1
    echo "$side r$r nft start $(date +%T) $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
    pnpm exec vitest bench bench/nft-parse.bench.ts --run > "$OUT/$side-nft-$r.txt" 2>&1
  done
done
echo "ALLDONE $(date +%T)" >> "$OUT/load.log"
