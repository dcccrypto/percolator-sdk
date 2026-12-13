#!/bin/bash
# Each bench at the commit that landed it vs head 34ee809, interleaved per round (same load, same PRI 4 QoS).
NEW=/Users/khubair/agent-work/wt/J-20261213-SDK-PERF-REPORT-BENCHSUITEBASELINE
OUT=/tmp/bsb/landed
mkdir -p "$OUT"
for r in 1 2 3; do
  for side in landed new; do
    D=$NEW; [ $side = landed ] && D=/tmp/bsb/wt-8479539
    cd "$D"; echo "$side r$r dex $(date +%T) $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
    node --expose-gc --import tsx bench/dex-oracle.bench.ts 200000 5 > "$OUT/$side-dex-$r.txt" 2>&1
  done
  for side in landed new; do
    D=$NEW; [ $side = landed ] && D=/tmp/bsb/wt-c603780
    cd "$D"; echo "$side r$r matcher $(date +%T) $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
    npx tsx bench/matcher-v2.bench.ts > "$OUT/$side-matcher-$r.txt" 2>&1
  done
  for side in landed new; do
    D=$NEW; [ $side = landed ] && D=/tmp/bsb/wt-f221726
    cd "$D"; echo "$side r$r nft $(date +%T) $(sysctl -n vm.loadavg)" >> "$OUT/load.log"
    pnpm exec vitest bench bench/nft-parse.bench.ts --run > "$OUT/$side-nft-$r.txt" 2>&1
  done
done
echo "ALLDONE $(date +%T)" >> "$OUT/load.log"
