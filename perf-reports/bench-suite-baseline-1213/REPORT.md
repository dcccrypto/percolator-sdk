# Committed SDK bench suite: re-run on feat/v22-sdk-growth 34ee809 (2026-12-13)

**Outcome: no code regression in any of the 15 bench cases.** The 4 dex price cases run 77-82% below the numbers in PR #712, but the same bench at the commit that landed it (8479539) is just as slow in the same rounds (head/landed 0.85-1.03, recheck 1.03). `src/solana/dex-oracle.ts` and `src/solana/pda.ts` have 0 commits since 8479539, and `pnpm-lock.yaml` is unchanged. So the drop comes from the machine, not the code. Matcher and NFT cases run 6-21x *above* their PR numbers; those PRs were measured on a "noisy shared machine".

Environment: Mac mini (14 cores), Node v25.6.1. Agent processes run at PRI 4 (`ProcessType Background` in the agent-worker plist), so they are confined to the efficiency cores. Load average was 9-34 across the runs (logs in `raw-*/load.log`). Absolute ops/s doubles between load ~25 and load ~9 (pumpswap price: 301k → 1.97M). **Only same-round A/B ratios are meaningful here.** The PR #712 absolute numbers cannot be reproduced even at 8479539 itself.

## Commands
- `node --expose-gc --import tsx bench/dex-oracle.bench.ts 200000 5`
- `npx tsx bench/matcher-v2.bench.ts`
- `pnpm exec vitest bench bench/nft-parse.bench.ts --run`

Each was run 3 times per set (`harness/run-*.sh`), with medians from `harness/summarize.mjs`:
- **head-only:** 34ee809 alone, 3 rounds, load 23-34.
- **A/B d09c470:** d09c470 vs head, interleaved. d09c470 is the last commit touching a bench read path; read-path src is byte-identical to head.
- **A/B landed:** each bench at its landing commit vs head, interleaved: dex 8479539 (#712), matcher c603780 (#578), nft f221726 (#517). This is the primary "today" column.
- **recheck:** dex only, 5 interleaved rounds, 8479539 vs head, load ~9.

## Table
"Today" is the head median of 3 from the A/B landed set. Delta % compares it with the original number. p50/p95 are ns per call; only the dex bench prints them. The matcher bench prints ops/s only. Vitest bench prints mean and p99 per x1000 batch.

| case | original (source) | today median of 3 (ops/s) | today p50 / p95 | delta vs original | head-only median | head / landed | head / d09c470 | recheck head / landed (head ops/s) |
|---|---|---|---|---|---|---|---|---|
| dex pumpswap parse | none quoted (#712 gives ratio only) | 579,193 | 882 / 4635 | n/a | 205,183 | 1.03 | 0.98 | 1.07 (1,046,221) |
| dex pumpswap price | 4,781,206 (#712 head R1/R2 4,782,725/4,779,686, p95 225 ns) | 845,283 | 502 / 1394 | **-82%** | 301,055 | 0.85 | 1.04 | 1.03 (1,973,254) |
| dex raydium-clmm parse | none quoted (#712 gives ratio only) | 878,242 | 502 / 1379 | n/a | 320,253 | 0.90 | 1.07 | 1.00 (1,855,903) |
| dex raydium-clmm price | 5,132,246 (#712 head R1/R2 5,146,184/5,118,308, p95 223 ns) | 1,043,325 | 445 / 821 | **-80%** | 368,810 | 0.97 | 1.03 | 1.03 (2,031,940) |
| dex meteora-dlmm parse | none quoted (#712 gives ratio only) | 994,643 | 499 / 1126 | n/a | 319,214 | 1.08 | 1.08 | 0.97 (1,813,419) |
| dex meteora-dlmm price (hot) | 2,417,196 (#712 head R1/R2 2,430,482/2,403,910, p95 455 ns) | 554,341 | 883 / 5548 | **-77%** | 189,246 | 0.96 | 1.20 | 0.86 (912,210) |
| dex meteora-dlmm price (cold) | 1,173,497 (#712 head R1/R2 1,159,793/1,187,201, p95 938 ns) | 236,367 | 1944 / 18811 | **-80%** | 86,817 | 1.02 | 1.02 | 0.93 (414,230) |
| matcher buildBackingFeeCapIx | 6,096 (#578 after, median of 3) | 135,487 | not printed | +2123% | 55,280 | 1.04 | 1.01 | - |
| matcher decodeMatcherCallExt | 66,086 (#578 before; after "unchanged") | 857,742 | not printed | +1198% | 403,691 | 0.94 | 0.98 | - |
| matcher isMatcherCtxV2 | 385,443 (#578 before; after "unchanged") | 4,937,277 | not printed | +1181% | 1,931,382 | 1.07 | 0.98 | - |
| matcher encodeMatcherBatchCall | 59,526 (#578 before; after "unchanged") | 737,061 | not printed | +1138% | 284,785 | 1.01 | 1.00 | - |
| nft parsePositionNftAccount x1000 | 23.62 (#671 branch median of 5; #517: 19/22/30) | 299 | mean 3.34 ms, p99 12.05 ms / x1000 | +1166% | 129 | 1.46 (landed = f221726, before #671) | 0.99 | - |
| nft deriveNftPda x1000 | 13.7 (#517 after 13.0/15.1/13.7) | 129 | mean 7.73 ms, p99 11.25 ms / x1000 | +844% | 48 | 1.04 | 0.96 | - |
| nft deriveExtraAccountMetas x1000 | 21.8 (#517 after 21.8/30.4/9.5) | 158 | mean 6.31 ms, p99 13.50 ms / x1000 | +627% | 57 | 0.96 | 1.06 | - |
| nft deriveMintAuthority x1000 | 35.2 (#517 after 35.2/64.0/22.5) | 292 | mean 3.42 ms, p99 5.78 ms / x1000 | +731% | 101 | 0.99 | 1.15 | - |

## Cases slower by more than 15%, and the bisect
The flagged cases are the 4 dex price cases (-77% to -82% against #712). Bisect result: **not a code regression, not reproducible as one.**
- `git log 8479539..34ee809 -- src/solana/dex-oracle.ts src/solana/pda.ts` is empty. The lockfile diff is empty. The only package.json change is the `test` script.
- Same-round A/B: head/8479539 is 0.85 / 0.97 / 0.96 / 1.02 (price cases). Head/d09c470 is 1.04 / 1.03 / 1.20 / 1.02. The 5-round recheck gives 1.03 / 1.03 / 0.86 / 0.93. The two cases that dipped (pumpswap 0.85, meteora hot 0.86) dip in different sets and are above 1 in the others, so that is load noise.
- The per-call p50 today (445-502 ns) is about 2x the PR's *p95* (223-225 ns) at both commits. This fits the PRI 4 / efficiency-core scheduling plus load 9-34, not a code change.
- The only same-round delta above 15% is nft parse head/f221726 = 1.46. That is #671's intended speedup (claimed +63%), so it is not a regression.

## Top self-time for the 3 slowest cases (per call)
Per-call cost today: deriveNftPda ≈ 7.7 µs, buildBackingFeeCapIx ≈ 7.4 µs, deriveExtraAccountMetas ≈ 6.3 µs. All are warm memo hits. Next are mintAuth 3.4 µs, parse 3.3 µs and meteora cold ≈ 4.2 µs.

Profiles: `node --import harness/ts-resolve.mjs --cpu-prof harness/prof-driver.ts <case> 15`. Node native type-stripping keeps exact src lines, which tsx does not. The case bodies are copied verbatim from the committed benches. Profiles were aggregated with `harness/top-self.mjs`.

| case | #1 | #2 | #3 |
|---|---|---|---|
| deriveNftPda x1000 | 68.9% `memoPda` src/abi/nft.ts:312 | 8.5% `u64Buf` src/abi/nft.ts:294 | 3.2% `deriveNftPda` src/abi/nft.ts:344 |
| buildBackingFeeCapIx | 19.0% `concatBytes` src/abi/encode.ts:208 | 12.5% `encU8` src/abi/encode.ts:22 | 8.6% `FastBuffer` node:internal/buffer:960, then 8.3% `encU16` src/abi/encode.ts:32 |
| deriveExtraAccountMetas x1000 | 76.5% `memoPda` src/abi/nft.ts:312 | 3.6% `deriveExtraAccountMetas` src/abi/nft.ts:393 | 2.2% `toBytes` node_modules/@solana/web3.js/lib/index.cjs.js:218 |

Notes for whoever picks these up (not done here; report only):
- **`memoPda` hit cost.** Each call builds the key as `String.fromCharCode(...programId.toBytes())` plus the same over the 32+8 seed bytes. That is a spread of 72 arguments, an ~80-char string, then a hash and a Map lookup. A memo *hit* costs ~5 µs, against ~0.4 ms for a miss. A cheaper key, for example a nested Map on PublicKey identity or a hash of the bytes, is the remaining lever. The app calls this per held position NFT.
- **buildBackingFeeCapIx.** The cost is spread over small allocations (`encU8`/`encU16` each allocate a typed array, `concatBytes` uses varargs + reduce) and the `deriveProof` key (`Buffer.concat(...).toString("latin1")`, matcher-v2.ts:444). Its only app caller is a click in fix-pricing, so it is not on the trade-page hot path.

## Artifacts
- Raw outputs: `raw-head/`, `raw-ab-d09c470/`, `raw-ab-landed/`, `raw-recheck/` (each with `load.log` where applicable).
- Harness: `harness/`. CPU profiles: `profiles/`.
