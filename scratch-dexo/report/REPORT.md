# PERF REPORT: dex-oracle Meteora DLMM cold path (J-20261210-SDK-PERF-REPORT-DEXORACLEBENCHCOLD)

Report only. No PR (no wrong price proven). SDK base `feat/v22-sdk-growth` dbe129c. Harness on branch
`agent/J-20261210-SDK-PERF-REPORT-DEXORACLEBENCHCOLD` (`scratch-dexo/`). Load average was 21-39 for the whole run, so wall
numbers are noisy. The A/B uses CPU time per call (process.cpuUsage), which holds up under load.

## Verdict
The cold path matters only for the benchmark. No real keeper cycle hits it:
- The v2.2 keeper registry has **15 Meteora DLMM pools**, so there are at most 15 distinct binSteps. The cache evicts only past 512 binSteps or ~4 MB.
- **0 of 15 pools exist on devnet** as DLMM accounts. They are mainnet pools read cross-cluster.
- The keeper (`feat/v22-keeper-growth` d44263a) pins SDK `9aff57df`, which **predates the squares cache (#712)**. Today it runs the old uncached loop on every call, at ≤15 calls per 7 s `CC_INTERVAL_MS` cycle. That is negligible next to RPC latency.

## 1. Bench: 3 runs of `node --expose-gc --import tsx bench/dex-oracle.bench.ts 200000 5`
Each run prints the median of 5. The table shows the median of those 3 values (raw output: `dexo-bench-base.txt`).

| case | ops/s | p50 ns | p95 ns |
|---|---:|---:|---:|
| pumpswap parse | 63,142 | 1284 | 80340 |
| pumpswap price | 394,499 | 550 | 2101 |
| raydium-clmm parse | 364,501 | 614 | 2734 |
| raydium-clmm price | 542,170 | 473 | 1565 |
| meteora-dlmm parse | 476,472 | 639 | 4054 |
| meteora-dlmm price (hot) | 363,112 | 1121 | 7046 |
| meteora-dlmm price (cold) | 59,104 | 2522 | 60470 |

Cold vs hot: 2.25x slower at p50 and 8.6x at p95. The p95 comes from table rebuild and BigInt garbage.

## 2. Devnet census (read-only, api.devnet.solana.com, slot 531,761,489): `dexo-census.json`
Pool list: keeper `feat/v22-keeper-growth` d44263a, `registry-additions-v22-multiasset.json` (3 unique Meteora pools)
plus `deploy/registry.relaunch.seed.json` (12). All are mainnet pool addresses.
- Devnet: 13 accounts missing and 2 system-owned with 0 bytes (5rCf1DM8, C8Gr6AUu). **0 DLMM accounts.** The 12 relaunch
  markets are owned by ETDLAdi… (the relaunch wrapper, not v2.2 6kpg/5NGg). The v2.2 multiasset entries have no market address.
- binStep recovered offline from the LbPair PDA seeds ([min mint, max mint, bin_step LE], USDC/WSOL quote), with no other-cluster RPC:
  SOL/USDC 5rCf1DM8 = **4** (matches the SDK fixture), JUP/WSOL C8Gr6AUu = **80**, backpack GaiM9oX6 = customizable pair
  (ILM-base seeds, step not in seeds). The other 12 use seeds the scan does not cover (preset-parameter pairs or another quote).
- Count: **15 pools give ≤15 distinct binSteps, 2 known (4, 80).** Worst-case tables are about 15 × 64 KB, under the 4 MB cap.

## 3. CPU profile of the cold path (top 3 by self time)
`node --cpu-prof --cpu-prof-interval 200 --cpu-prof-dir=/tmp/dexo-prof2 --import tsx scratch-dexo/cold.mts 5000000`.
Counted by sample, after the first dex-oracle sample, so module load is excluded. Profile file: `cold.cpuprofile`, 3080 samples.
1. `dlmmSquares` 51.9%: table rebuild (BigInt square plus /1e18 on every miss).
2. `computeMeteoraDlmmPriceE6` 33.6%: square-and-multiply loop plus the final scale division.
3. `dlmmTableBits` 4.5%: Math.log2 and 2**len bookkeeping on every miss. `dlmmEvict` adds another 1.8%.

## 4. Estimates (not implemented)
- **Larger cache** (`DLMM_SQ_MAX` 2048, bit cap 1 GiB, scratch copy). Over 5 interleaved rounds, median CPU per call: cold
  2407 ns → **1168 ns (2.1x; per-round 1.95-2.82x)**. Hot reference: 1274 ns. Cold-set tables total about 981 × ~1 KB,
  ~1 MB. This helps only the benchmark (981 distinct steps). Real use has ≤15 steps and is always hot.
  Reproduce:
  `sed 's/^const DLMM_SQ_MAX = 512;/const DLMM_SQ_MAX = 2048;/; s/^const DLMM_SQ_MAX_BITS = 32 \* 1024 \* 1024;/const DLMM_SQ_MAX_BITS = 1024 * 1024 * 1024;/' src/solana/dex-oracle.ts > src/solana/dex-oracle-cache2048.scratch.ts && for r in 1 2 3 4 5; do node --import tsx scratch-dexo/cold.mts 300000; DEXO_MOD=../src/solana/dex-oracle-cache2048.scratch.ts node --import tsx scratch-dexo/cold.mts 300000; done`
- **Skip cache bookkeeping on a miss when full**: saves ≤6% (dlmmTableBits + dlmmEvict share).
- **Closed-form float pow** (`exp(id·log1p(step/1e4))·10^(diff+6)`): about 25x faster wall-clock in a noisy run (487 ns vs 13.5 µs). It is **not output-identical**:
  only 429/1024 cold and 427/1024 hot match exactly, with max relative error 3.5e-13. That breaks the "output identical" contract
  of #712 and the differential tests. Not recommended. An exact closed form would need base^exp with up to 500000×60 bits, which is not practical.
  Reproduce: `node --import tsx scratch-dexo/closedform.mts 500000`.

## 5. Wrong price?
No SDK wrong price was proven. The closed-form difference is ≤3.5e-13 relative, a truncation-order artifact, not an error.
Follow-up outside this job's scope: the keeper pin `9aff57df` also predates #677 (PumpSwap WSOL price floored twice,
−3.1% on a real pool) and aba68228 (reject zero DEX prices). Whether the keeper works around them locally is unverified.
Bumping the keeper's SDK pin would fix both.
