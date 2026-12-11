# PositionNft parse perf report (2026-12-11, base feat/v22-sdk-growth dbe129c)

Measurement only. No SDK change. Mac mini load average 26-33 during every run, so the spread is wide. Medians are taken across runs.

## 1. bench/nft-parse.bench.ts (3 runs)

Command: `npx vitest bench --run --maxWorkers=4 bench/nft-parse.bench.ts`. The file has no header comment, so this is the standard vitest bench run. Raw output is in bench1-3.txt.

| run | parse x1000 hz | mean ms/1000 | min ms/1000 |
|---|---|---|---|
| 1 | 351.50 | 2.845 | 1.711 |
| 2 | 123.37 | 8.105 | 1.924 |
| 3 | 42.59 | 23.48 | 6.228 |
| **median** | **123.37 ops/s (x1000)** | **8.1 µs/parse (mean)** | **1.92 µs/parse (min)** |

The best uncontended figure is about 1.7-2.8 µs per parse. The median is inflated by CPU contention.

## 2. Real devnet data

- Fetched 2026-12-11T02:45:20Z, slot 531757375, from api.devnet.solana.com with a read-only getProgramAccounts.
- The v2.2 devnet NFT program 27LWmR72Ru1NCkbN2xgxB7BgYcTUrU7qeEJoV3D8sZh1 owns **0 accounts**.
- The v1 devnet NFT program EMYT15LZWaP7Mmmm245kQPbrTyVjG16yZiU9kfNTF3GZ owns 16 accounts: 8 PositionNft (all legacy v2, 199 B) and 8 ExtraAccountMetaList.
- Decode errors: **0/8**.

The numbers below are medians of 3 runs (real1-3.txt):

| metric | value |
|---|---|
| cold total, 8 real accounts (first parse in the process) | 0.589 / 13.08 / 0.266 ms → median 0.589 ms. The first parse includes JIT; one run was preempted. |
| warm per account p50 / p95 (16k timed calls, includes ~200 ns of hrtime overhead) | 625 ns / 1917 ns |
| page of 100, legacy (real bytes cycled) | 0.153 ms |
| page of 100, v3 239 B (synthetic from real bytes; v2.2 has no live accounts) | 0.160 ms |
| page of 1000, legacy | 6.97 ms (runs: 12.99 / 6.97 / 0.93) |
| page of 1000, v3 | 2.10 ms (runs: 11.9 / 2.10 / 1.82) |
| page of 1000, v3 including base64 decode | 20.9 ms (runs: 22.4 / 20.9 / 10.4) |
| retained heap per parse (--expose-gc, 50k results kept) | 1256 B legacy / 1528 B v3 |
| allocated heap per parse, garbage included | 1514 B legacy / 1761 B v3 |

With a 64 MB semi-space (`--max-semi-space-size=64`), the 1000-page medians drop to 0.89 / 0.93 ms and the p95 drops from about 32 ms to about 10 ms. The 1000-page tail is young-generation GC plus preemption, not decode work.

**Thresholds.** A page of 100 is under 1 ms in every run. A page of 1000 is above 1 ms in most runs (best 0.93 ms) and under 10 ms in 2 of 3 runs for legacy and 2 of 3 for v3, but its p95 goes over 10 ms under load. If the caller decodes base64 itself, base64 decode costs more than the parse.

## 3. CPU profile

Command: `node --cpu-prof --import tsx real.mts raw.json prof`, an 8 s hot loop over a 1000-account mixed page. The window is limited to samples with parsePositionNftAccount on the stack (`top.mjs`).

| self % | function |
|---|---|
| 51.1 | pubkeyAtFast (nft.ts, 4 keys for legacy, 5 for v3) |
| 35.6 | parsePositionNftAccount (inlined DataView/BigInt reads + result object) |
| 7.7 | readI128FromView |
| 1.9 | GC |

## 4. Win estimate (not implemented)

- **Deferring PublicKey decode** (storing raw subarray views; the lower bound for a lazy-key API): this is **slower**, 1.31-1.65x the current parse (`estimate.mts`, 4 runs). `subarray` allocation costs more than `pubkeyAtFast`. No win.
- **Remaining cost**: about 0.6-2 µs and 1.5 KB per parse, so 1000 NFTs take about 1-2 ms and 1.5 MB. The real devnet population is 0 (v2.2) or 8 (v1) accounts. Nothing here is worth an SDK change.
- **Larger lever, outside the parser**: callers that base64-decode RPC JSON spend 2-10x the parse time on `Buffer.from(b64)`. Asking for `base64+zstd` or reusing web3.js's decoded Buffer avoids a second copy. This is caller-side and was not measured further.

## Reproduce

```
npx vitest bench --run --maxWorkers=4 bench/nft-parse.bench.ts
npx tsx reports/nft-parse-perf-1211/fetch.mts /tmp/nftbench/raw.json            # read-only devnet
node --expose-gc --import tsx reports/nft-parse-perf-1211/real.mts /tmp/nftbench/raw.json
node --cpu-prof --cpu-prof-dir=/tmp/nftbench/prof --import tsx reports/nft-parse-perf-1211/real.mts /tmp/nftbench/raw.json prof
node reports/nft-parse-perf-1211/top.mjs /tmp/nftbench/prof/<main>.cpuprofile
node --import tsx reports/nft-parse-perf-1211/estimate.mts /tmp/nftbench/raw.json
```
