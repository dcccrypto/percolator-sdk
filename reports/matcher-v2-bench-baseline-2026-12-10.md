# matcher-v2 bench: baseline, live shapes, profile (2026-12-10)

SDK `feat/v22-sdk-growth` 8b1aa694. Report only. No src or bench edits.

## Result

- The goal assumed this bench covers a quote path that the app and keeper call on every order-book refresh. It does not. The bench covers 4 instruction encoders/decoders. On `feat/v22-app` 6a077c4a, the app's only caller is `buildMatcherConfigureSetParamsIx` in `app/lib/fix-pricing.ts:90`, which runs once when an LP owner clicks "Improve pricing". The keeper calls none of the matcher-v2 functions. Neither repo calls `computeVammQuote` (`src/abi/instructions.ts:2966`).
- The bench never measures the case the app actually runs. Its args are fixed, so every call hits the PDA bump memo. A real click misses the memo and costs about 1.4 ms median (p95 2.8 ms). That is about 25x the warm cost (62 µs, measured in the same process). 86% of the cold cost is `PublicKey.findProgramAddressSync`.
- No src perf PR is worth doing. The only production caller is a one-click action, and 1.4 ms is negligible next to the wallet signing prompt. The useful follow-up is fixing the bench (see the ranked list below).

## Environment

Apple M4 Pro, 14 cores, 64 GB. macOS Darwin 25.3.0, node v25.6.1, tsx 4.21.0. Load average was 13 to 21 during all runs (shared Mac mini), so results between processes vary by about 2x. Compare cases only within the same process.

## 1. Baseline: `npx tsx bench/matcher-v2.bench.ts` x5, unmodified

This is a tsx script, not a vitest bench. Each run prints the median of 3 × 500 ms samples. The table shows statistics across those 5 printed medians.

| case | median of 5 (ops/s) | min (≈p95 slow) | max | runs |
|---|---:|---:|---:|---|
| buildBackingFeeCapIx | 129,338 | 87,067 | 207,264 | 148,254 / 207,264 / 118,521 / 129,338 / 87,067 |
| decodeMatcherCallExt | 836,646 | 487,679 | 1,111,050 | 929,742 / 1,111,050 / 800,701 / 836,646 / 487,679 |
| isMatcherCtxV2 | 4,222,548 | 1,243,862 | 6,657,830 | 4,358,783 / 6,657,830 / 4,222,548 / 1,243,862 / 2,889,001 |
| encodeMatcherBatchCall | 607,984 | 318,776 | 655,908 | 648,448 / 607,984 / 655,908 / 580,597 / 318,776 |

## 2. Synthetic vs live shapes

Read once from public devnet RPC (read only) at slot 531561756. Matcher program `AsHvEJ8z…` (percolator-match 2b08537a) owns 56 accounts. All 56 have the PERCMATC magic: 40 are kind 2 with an active v2 block, 14 are kind 1 and 2 are kind 0. I fetched 3 full contexts (all kind 2, v2 active): `BTqR47Fd…`, `gNQVntMn…` and `2ELWFiRZ…`. Each is 320 B with 3,118,080 lamports, which is the rent for 320 B. Their params are fee 10, spread 10, max total 100 and impactK 50 bps, liquidity 1e16, and maxFill 1e14.

| input | bench | live |
|---|---|---|
| ctx account | 4096 B zeroed `Uint8Array` | 320 B `Buffer` from RPC; 16/56 have no v2 block |
| legs per batch | always 4 | v2.2 devnet has 105 markets with 117 assets, so 1 leg is the norm. The wrapper's maximum is 4 legs (cap-5 markets). |
| leg values | price ≈1e6, size 5 to 7 | prices 1e4 to 6e10 e6, sizes 1e9 to 1e12 (all fit in u64, so they take the same BigInt path) |
| call ext | built once and reused | built per leg with `encodeWrapperMatcherCallExt` |
| configure ix | fixed keys, so the PDA memo always hits | fresh LP/market keys per click, so the memo misses |
| SetParams | not benchmarked | app uses kind 1 / `enableV2:false` (kind 2 with `enableV2:false` throws) |

The scratch harness runs 12 cases × 3 samples per process, 5 processes, at load 17 to 21. The p95 column below is the 5th percentile of the 15 ops/s samples, shown as latency.

| case | median ops/s | p95 ns/op | median ns/op |
|---|---:|---:|---:|
| orig:buildBackingFeeCapIx | 57,019 | 36,157 | 17,538 |
| orig:decodeMatcherCallExt | 338,569 | 4,270 | 2,954 |
| orig:isMatcherCtxV2 | 2,145,677 | 1,029 | 466 |
| orig:encodeMatcherBatchCall | 265,074 | 4,722 | 3,773 |
| live:isMatcherCtxV2 320B Buffer ×3 | 1,867,776 | 689 | 535 |
| live:isMatcherCtxV2 kind1 no-v2 | 1,939,497 | 890 | 516 |
| live:decodeMatcherCallExt 67B call | 347,295 | 4,586 | 2,879 |
| live:batch 1 leg + ext build | 89,390 | 15,855 | 11,187 |
| live:batch 4 legs + ext build | 31,614 | 53,835 | 31,631 |
| live:setParamsIx warm (memo hit) | 16,194 | 90,352 | 61,750 |
| **live:setParamsIx cold (app click)** | **696** | **2,779,005** | **1,437,471** |
| live:backingFeeCapIx cold | 718 | 4,563,318 | 1,391,863 |

In the same process, the orig cases ran 2 to 2.5x slower than in the standalone script. The causes are higher load and a shared harness. Use the within-process ratios: a 320 B ctx is about the same as 4096 B, which is expected because the check is O(1). Building the ext inside the call adds about 3x to the batch encode.

## 3. Profile of the slowest realistic case (cold `buildMatcherConfigureSetParamsIx`)

Command: `node --import tsx --cpu-prof .scratch/mv2-real.bench.ts /tmp/mv2b "setParamsIx cold"`. Only samples under `buildMatcherConfigureSetParamsIx` are counted (1581 ms). Of that, `findProgramAddressSync` is 1356 ms inclusive (86%) and `encodeMatcherConfigureSetParams` is 131 ms (8%).

| # | self % | function | file:line |
|---|---:|---|---|
| 1 | 48.4% | `pow2` (field sqrt chain for the on-curve check) | node_modules/@noble/curves/abstract/modular.js:53 |
| 2 | 7.3% | `digestInto` (sha256) | node_modules/@noble/hashes/_md.js:78 |
| 3 | 6.8% | `createProgramAddressSync` | node_modules/@solana/web3.js/lib/index.cjs.js:262 |
| 4 | 5.2% | `fromBytes` (point decompress) | node_modules/@noble/curves/abstract/edwards.js:127 |
| 5 | 5.0% | `FastBuffer` (Buffer allocs in PDA seeds) | node:internal/buffer:960 |
| 6 | 4.3% | `encodeMatcherSetParams` | src/abi/matcher-v2.ts:339 |
| 7 | 3.9% | `concatBytes` | src/abi/encode.ts:208 |

Lines for SDK src are where each function is defined (tsx reports line 1 for transpiled modules). Lines for node_modules come straight from the profile.

Warm path (memo hit, 62 µs): self time is `encU16` 21%, `concatBytes` 19%, `encodeMatcherSetParams` 13%, `encU128` 12%, bn.js `_toArrayLikeBE` 9%. This is about 20 small allocations per SetParams (src/abi/encode.ts:22/32/44/84/208).

Batch 4 legs: `checkRange` at src/abi/matcher-v2.ts:255 takes about 39% of self time. The cause is the eager template label `legs[${i}].assetIndex` at :691.

## 4. Ranked follow-ups

1. **Fix the bench** (bench-only PR; worth doing). Use a 320 B live ctx fixture instead of the 4096 B one. Add a cold-memo configure case, since that is the only path the app runs. Add 1-leg and ext-build cases. Run each case in its own process with at least 5 runs and report p95. This brings no speed gain, but the bench would then measure real use.
2. `deriveProof` bump shortcut (src/abi/matcher-v2.ts:444). Bytes 80..112 of the ctx appear to hold the delegate PDA: the first 8 bytes match `lp_account_id` at ctx 224. Given that, the bump can be found by comparing sha256 hashes against the stored PDA, with no curve check. Expected cold cost goes from about 1.4 ms to under 20 µs (about 70x). User impact is nil today: one click, and even reconfiguring all 56 ctxs takes about 80 ms. Skip unless a bulk caller appears.
3. Single-buffer writer for `encodeMatcherSetParams` (src/abi/matcher-v2.ts:339). Expected warm cost goes from about 62 µs to about 10 µs. There is no hot caller, so skip.
4. Lazy `checkRange` label in `encodeMatcherBatchCall` (src/abi/matcher-v2.ts:691). Expected gain is about 1.3 to 1.6x on that function. It only has a reference/simulator caller, so skip.

## Artifacts

`~/agent-worker/reports/SDK-PERF-REPORT-MATCHERV2BENCH/`: `read-devnet-ctx.ts`, `mv2-real.bench.ts`, `summarize.mjs`, `top-self.mjs`, raw `baseline.txt` / `real-runs.jsonl`, `census.json`, ctx0..2.bin, and the cold `.cpuprofile`.
