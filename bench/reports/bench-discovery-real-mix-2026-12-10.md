# bench-discovery: synthetic mix vs real devnet v2.2 mix (2026-12-10)

Measured on feat/v22-sdk-growth 8b1aa69 (src/solana/discovery.ts identical to d6d6c1b). Mac mini, load average 10-24 throughout,
so absolute ms are noisy; the ratios held in every round. No src change.

## Verdict

The bench fixture measures the wrong path. On devnet v2.2, discoverMarkets() never decodes a legacy slab. Every account it
gets comes from the PERCV16 memcmp query, and 87% of them are non-market kinds that it skips. The bench sends 90% of its accounts (~59% of its CPU,
inclusive) through the legacy slab decoders (parseEngineLight/parseConfig/parseParams/parseHeader). Those never run on the real mix. Its
other 10% are VERSION-17 accounts that take the "unknown wrapper version" skip, not parseWrapperConfigV17. So the
real hot path (parseWrapperConfigV17 + the v17 header checks) has no coverage in the bench.

Decode CPU on the real mix is ~3 ms per 1,000 accounts at steady state (797 real accounts in total). That is ~4x
cheaper than the synthetic mix. On the real mix, the cost that matters is RPC: 43 of the 44 getProgramAccounts calls are
legacy tier dataSize queries that return 0 accounts on both v2.2 wrappers. Open #628 only drops a duplicate memcmp re-send, so cutting
the empty tier queries is a separate follow-up. It touches discovery.ts, so it waits until #628/#632 land.

## 1. Bench as-is, 3 runs (`pnpm exec tsx scripts/bench-discovery.ts`)

| run | load (1m) | median CPU ms / 1,000 | min | max |
|---|---|---|---|---|
| 1 | 10.7 | 30.41 | 20.64 | 58.07 |
| 2 | 10.1 | 27.47 | 17.73 | 53.65 |
| 3 | 10.4 | 23.16 | 10.12 | 57.41 |

Median of medians 27.47 ms. Spread 23.16-30.41 (±13%). Each run decodes 900 markets.
The bench uses 3 warmups and 20 runs, so it mostly measures JIT warm-up. With the same fixture at 200 runs, the median is
12.42 ms. At 600 runs it is 11.19 ms. The 20-run number is ~2x the steady-state cost and moves ±13% between runs.

## 2. Real devnet capture (read-only)

Scratch scripts and the fixture are outside the repo in `~/agent-worker/reports/SDK-PERF-REPORT-BENCHDISCOVERYREALMIX/`
(`fetch-devnet.ts`, `bench-real.ts`, `prof-top.mjs`, `devnet-v22-discovery-capture.json`, 1.28 MB).

- Census: one getProgramAccounts per wrapper with dataSlice 0..16 (sizes + first 16 bytes).
- Scan: the SDK's own discoverMarkets() run once per wrapper through a recording connection. Every gPA config and its
  returned (pubkey, 1940-byte slice) was recorded, then replayed through the bench's mock connection (keyed by filter).
- Wrappers: 6kpg2wi7… (SDK PROGRAM_IDS_DEVNET_V22, slot 531552849, 588 accounts) and 5NGgnU2j… (live traffic, slot
  531554033, 214 accounts).

### Histograms

| | synthetic (bench) | real (6kpg + 5NGg) |
|---|---|---|
| accounts fed | 1000 | 797 |
| gPA query that returned them | 22 legacy tier dataSize queries, 45-46 each | PERCV16 memcmp only: 797. All 43 tier queries returned 0 |
| magic | TALOCREP (legacy) 900, PERCV16 100 | PERCV16 797, TALOCREP 0 |
| wrapper version | legacy n/a 900; ver 17 (unknown to SDK) 100 | ver 19: 797 |
| slice length | 1940 for all | 1940: 396; 88-272 B: 401 |
| account size | 22 tier sizes 17,064-1,495,024 B | 10603/10607 (kind 2 portfolio) 291, 240 (kind 3) 145, 4059/4107/14703 (kind 1 market) 105, 88 (kinds 7/19) 74, 176 (kind 5) 72, 272 (kind 9) 58, 144 (kinds 10/11) 33, 208 (kind 13) 13, other 6 |
| decode branch | legacy slab parse 900; unknown-version skip (warn + toBase58) 100 | v17 market parseWrapperConfigV17 105; v17 non-market skip 692 |
| markets decoded | 900 | 105 (71 on 6kpg + 34 on 5NGg, matches the live scan) |

The census also shows 5 zero-header accounts on 6kpg (3 × 10603 B, 2 × 4059 B). The memcmp query does not return them, so they never reach the decoder.

## 3. ms per 1,000 accounts, real vs synthetic

Same timing method as the bench (process.cpuUsage, 3 warmups, median). Runs were interleaved
(synthetic → real → real1000) under the same load. `real1000` = the real accounts tiled to exactly 1,000, with distinct pubkeys.

| round | synthetic | real (797, per 1,000) | real1000 |
|---|---|---|---|
| 20 runs #1 (load 23.6) | 33.75 | 16.36 | 2.87 |
| 20 runs #2 (load 18.9) | 22.34 | 4.70 | 3.46 |
| 20 runs #3 (load 18.3) | 29.03 | 6.20 | 6.39 |
| 200 runs (load 17.9) | 12.42 | 2.92 | 3.05 |
| 600 runs, profiled | 11.19 | n/a | 4.48 |

At steady state, real costs ~3 ms per 1,000 accounts and synthetic ~12 ms per 1,000, so the bench overstates the per-account
decode cost by ~4x. One full devnet scan (797 accounts) costs ~2.3 ms of CPU.

## 4. CPU profile, top 10 (timed loop only, 600 runs, 100 µs sampling)

Profiled with an inspector session around the timed loop only, so module load and fixture build are excluded. tsx-transpiled
frames report line 1, so attribution is by function. Small helpers that V8 inlines (readU64LE etc.) are counted
inside their caller.

real1000 (4,793 ms sampled):

| self % | function |
|---|---|
| 35.9 | discoverMarketsInner (loop body: per-account `new Uint8Array(account.data)` copy, latin1 dedup key, inlined header checks) |
| 19.4 | dv (slab.ts: DataView per new buffer + inlined getBigUint64/getUint16 reads) |
| 6.2 | bn.js _initArray (PublicKey construction) |
| 4.0 | parseWrapperConfigV17 |
| 2.9 | (program) |
| 2.7 | latin1Slice (dedup key) |
| 2.5 | Buffer toString (dedup key) |
| 2.4 | bn.js _toArrayLikeBE (PublicKey) |
| 2.3 | inspector post (profiler overhead) |
| 2.3 | (garbage collector) |

Inclusive: parseWrapperConfigV17 27.5%, PublicKey construction 10.8%, unknownMarketVersion 8.0%, readU128LE 4.9%,
isV17MarketAccount 3.6%.
**Dominant real branch:** the v17 market decode (parseWrapperConfigV17, ~28%). Next is the per-account loop overhead
in discoverMarketsInner, which runs for all 797 accounts, including the 87% that are skipped non-markets. That overhead is
the slice copy, the dedup key, and unknownMarketVersion + isV17MarketAccount reading the same 11-byte header twice
(the two header checks alone are 11.6%).

synthetic (11,930 ms sampled), for contrast: discoverMarketsInner 17.3, dv 13.1, `__name` (esbuild keepNames helper) 10.9,
`set resolve` 8.8, GC 8.1, bn.js _initArray 5.1, base58 encode 3.1, vU128 3.0, parseHeader 2.9, parseConfig 2.5 (self %).
Inclusive: parseEngineLight 28.2%, parseConfig 17.6%, parseParams 7.0%, parseHeader 5.8%, toBase58 3.8%. None of these
run on the real v2.2 mix.

## Should the bench fixtures change? Yes:

1. **Make a v2.2 mix the default.** Return all accounts from the PERCV16 memcmp query (key the mock on the memcmp filter
   as well as dataSize). Use VERSION 19 (a version in knownWrapperVersions(), not 17), ~13% kind 1 markets with
   1940-byte slices, and ~87% non-market kinds in the real proportions (kind 2 portfolio ~37% at 1940 B, kind 3 ~18% at
   240 B, kinds 5/7/9/10/11/13 at their real 88-272 B lengths). Tier queries should return empty, as on devnet. Market
   bodies need valid WrapperConfigV16 bytes, not random ones: copy one real devnet market header into a small checked-in
   fixture, or build it with the existing config encoder, and vary only the pubkeys.
2. **Keep the legacy-slab mix as a second, labelled profile** (`--mix legacy`) so the old decoder paths stay covered, but
   stop quoting it as "the" discovery number.
3. **Fix the measurement:** ≥50 warmups and ≥100 runs. At 3 warmups and 20 runs, the median is ~2x steady state and
   moves ±13% run to run.
4. **The perf target on the real mix is RPC, not decode.** 43 empty tier gPA calls per scan cost far more than ~3 ms
   of CPU. After that, the cheap CPU wins are an early exit on the kind byte for non-market v17 accounts (before the
   slice copy, which is 1940 B for kinds 1/2 and 88-272 B for the rest, and before the second header read), and avoiding PublicKey construction for fields callers rarely read.
   Both touch discovery.ts, so they wait until #628/#632 land.
