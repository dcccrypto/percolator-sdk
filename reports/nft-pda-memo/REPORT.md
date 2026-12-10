# Perf report: deriveNftPda memo, clear-all at 4096 vs LRU vs two-generation

Job J-20261210-SDK-PERF-REPORT-NFTPDAMEMOCLEAR, 2026-12-10. SDK base `feat/v22-sdk-growth` @ 8b1aa69.
Target: `src/abi/nft.ts:305-331` (`memoPda`, `PDA_CACHE_MAX = 4096`, `pdaCache.clear()` when full).

## Verdict

**Keep clear-all. No patch.** At 20k keys no 4096-entry policy beats clear-all: LRU, two-generation and
clear-all all miss on every call (0 hits) in every 20k workload measured. The >2x gate is not met. It cannot
be met by any eviction policy at this size (see "Bound" below). Outputs were identical across all keys and
policies (620,000 checks, 0 mismatches).

## Setup

- Bench: `bench/nft-pda-memo.bench.mts`. It is a standalone tsx script, so each run starts with a fresh cache.
  It mirrors `memoPda` exactly, with the same key string and fresh-tuple return, and only the cache object is
  swapped. Branch `agent/J-20261210-SDK-PERF-REPORT-NFTPDAMEMOCLEAR` (no PR).
  Run: `node --expose-gc --import tsx bench/nft-pda-memo.bench.mts reports/nft-pda-memo/devnet-keys.json 5 5000,20000`
- Policies, each with a 4096 cap:
  - `clear`: the current code.
  - `lru`: Map with delete and re-set on a hit; evicts the oldest entry.
  - `gen2`: two Maps; `cur` fills to 4096 and then becomes `old`; a hit in `old` is promoted. Holds up to 8192.
  - `gen2h`: gen2 with 2048 per generation, so it has the same 4096 resident cap as the others.
- Key mix: a live read-only devnet census (`reports/nft-pda-memo/fetch-keys.mts`, slot in `devnet-keys.json`).
  - The v2.2 NFT program 27LWmR72 owns **0 accounts**. The v1 NFT program EMYT15LZ has 8 PositionNfts, all
    with marketIdAtMint=1.
  - With only 8 real positions, the key list is those 8 real (portfolio, marketId) pairs, then all 291 real
    v2.2 portfolio pubkeys (211 on 6kpg, 80 on 5NGg, 299 unique with the NFT owners) × market id 1..K.
  - That gives 5,000 and 20,000 distinct keys. PDA cost depends only on the bump search: mean 2.00 attempts,
    max 14 over the 20k keys, which is the expected geometric distribution.
- Workloads:
  - `scan1`: each key once (cold indexer scan).
  - `scan2`: two full scans back to back (indexer re-poll), whole run timed.
  - `triple`: each key derived 3x in a row (app list row, then ix build, then display).
- Machine: Mac mini under shared agent load. Load average was 11–50 during the run, so wall times vary up to 2–3x
  from run to run. Rounds are interleaved with a rotating policy order. **Miss counts are deterministic and are
  the primary result**; wall medians are supporting numbers.

## Per-derive cost (4000 keys, no eviction, median of 5)

| path | µs / derive |
|---|---|
| miss (findProgramAddressSync, bump search) | **493** (runs 435–658) |
| hit (key build + Map get + fresh tuple) | **8.0** (runs 5.0–8.9) |

A hit is about 60x cheaper than a miss. The hit cost is mostly the three `String.fromCharCode(...bytes)` spreads.

Known-bump check (`reports/nft-pda-memo/known-bump.mts`, 2000 keys, median of 5, heavier load):
findProgramAddressSync 2164 µs vs createProgramAddressSync with the stored bump 1345 µs (1.6x), 0 mismatches.

## Scans (median of 5 wall ms; misses are exact)

| N | workload | calls | clear | lru | gen2 (≤8192) | gen2h (≤4096) |
|---|---|---|---|---|---|---|
| 5k | scan1 | 5,000 | 2,811 ms · 5,000 miss | 2,982 · 5,000 | 2,800 · 5,000 | 2,814 · 5,000 |
| 5k | scan2 | 10,000 | 3,268 · **10,000 miss** | 3,356 · 10,000 | **2,125 · 5,903** | 3,386 · 10,000 |
| 5k | triple | 15,000 | 3,327 · 5,000 | 4,164 · 5,000 | 4,843 · 5,000 | 4,858 · 5,000 |
| 20k | scan1 | 20,000 | 14,076 · 20,000 | 16,221 · 20,000 | 17,828 · 20,000 | 12,823 · 20,000 |
| 20k | scan2 | 40,000 | 52,479 · **40,000** | 47,522 · 40,000 | 50,741 · 40,000 | 30,342 · 40,000 |
| 20k | triple | 60,000 | 28,401 · 20,000 | 22,719 · 20,000 | 28,095 · 20,000 | 16,971 · 20,000 |

Notes:
- Every 20k row has the same miss count for every policy. The wall-time spread between columns is load noise,
  not policy: each run of the same policy varies 2–3x (raw runs are in the jsonl).
- `triple` (temporal locality): every policy hits 2 of 3. Clear-all loses nothing here, because a clear lands
  between two uses of the same key at most once per 4096 keys.
- The only case where a policy changes misses is gen2 on the 5k re-scan: 5,903 vs 10,000 misses, 1.54x wall.
  That gain comes from gen2's 8192 resident entries (double the memory), not from smarter eviction. gen2h, with
  the same memory as clear, gets 0 hits there.

## Bound: why no 4096-entry policy can reach 2x at 20k

On a cyclic re-scan of N distinct keys with capacity C < N, even the optimal offline policy (Belady) hits at most
about C of every N calls per pass. The best possible speedup on a 20k re-scan is N/(N−C) = 20000/15904 =
**1.26x** in the limit of infinitely many passes, and less for two passes. LRU and clear-all both get 0 hits on
cyclic scans, which matches the measurement.

The only way to get >2x on a 20k re-scan is capacity ≥ 20k: about 10 MB at the measured ~500 B per entry, held
in every SDK consumer, including browser apps. That is the wrong default.

## Memory (retained heap after 8191 distinct keys, `--expose-gc`, fresh process each)

| policy | resident entries | retained | B / entry |
|---|---|---|---|
| clear | 4,095 (peak 4,096) | 1,957 KB | 489 |
| lru | 4,096 | 2,068 KB | 517 |
| gen2 | 8,191 (peak 8,192) | 4,088 KB | 511 |

## Recommendation

1. Leave `memoPda` as it is. Clear-all matches LRU and gen2h on every workload here. It has the cheapest hit
   path (no delete and re-insert) and is bounded at about 2 MB.
2. An indexer that lists positions should not derive at all. getProgramAccounts on the NFT program already
   returns each PositionNft address. To verify one, re-create it from the stored `bump` (`data[9]`) with
   `createProgramAddressSync`: one hash attempt instead of a mean of 2.0, about 1.6x measured. That is an
   app or indexer change, not an SDK cache change.
3. If a future workload re-scans a fixed set between 4096 and 8192 keys, gen2 at 4096 per generation gives about
   1.5x for 2x memory. That is not worth it now: devnet has 0 v2.2 PositionNfts and 291 portfolios.
4. Not overlapping SDK-FLAKY-NFTMEMOEVICT4096KEYS: no test or src change was made here.

## Files

- `bench/nft-pda-memo.bench.mts`, `reports/nft-pda-memo/{fetch-keys.mts,known-bump.mts,devnet-keys.json,bench-raw.jsonl}`
  on branch `agent/J-20261210-SDK-PERF-REPORT-NFTPDAMEMOCLEAR`.
