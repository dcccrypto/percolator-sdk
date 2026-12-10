# Perf report: src/solana/market-lifecycle.ts planners (SDK 8b1aa69)

Job J-20261210-SDK-PERF-REPORT-MARKETLIFECYCLEPLANS. Report only: no PR, no transactions, read-only devnet.

## Outcome

- **Top cost:** `planReduceOnlyExit` runs a full `parsePortfolioV17` (10.6 KB, 7 PublicKeys, 16 legs × ~20 bigints, 32 source domains) to read 5 fields. The parse takes ~100 of ~127 µs per call.
  - On the 10k-portfolio resolve sweep (4 assets each), the full parse puts the sweep at 4.1 s. With the candidate patch, the same sweep takes **0.19 s (~21×)**, with identical outputs.
- **Close plans:** cost is entirely PDA searches, at ~0.6 ms each.
  - The vault authority is derived again for every payee leg, and twice in the payee-grace sequence. The patch cuts the 4-payee plan from 13 to 9 searches (9.9 → 6.1 ms) and the grace sequence from 2 to 1 (1.6 → 0.54 ms).
- **RPC reads:** none of the 4 exported planners is async, so they make 0 RPC reads.
  - The async input `fetchCloseSlabAuxTailV22` (the documented companion of `planCloseSlabAttempt`) makes 1 `getAccountInfo` (0 if `marketData` is passed).
  - When the aux marker records payees, it adds 1 `getMultipleAccountsInfo` per 100 slots. That path also derives every aux PDA twice (14 → 7 searches with the patch).
- **No production caller today:** feat/v22-app 6a077c4a and keeper feat/v22-keeper-growth d44263a call none of these planners. The app keeps its own copies: `app/lib/limits/adl-reduce-only.ts`, `app/lib/close-market-plan`, `app/lib/closed-market-tombstone.ts`. These gains only matter once a caller adopts the SDK planners.

## Setup

- SDK 8b1aa69 (= feat/v22-sdk-growth head), node v25.6.1, Apple M4 Pro, Mac mini load 11–42 during runs (see "Doubts").
- Data, read-only, fetched 2026-12-10 14:12 GMT at slot 531568637 with `getProgramAccounts` and a memcmp on the VERSION 19 header:
  - 6kpg (SDK `PROGRAM_IDS_DEVNET_V22`): 71 markets, 211 portfolios
  - 5NGg (active, prog 30081c90): 34 markets, 80 portfolios
- Harness: `~/agent-work/J-20261210-SDK-PERF-REPORT-MARKETLIFECYCLEPLANS-bench/` (bench.mts, candidate.mts, fetch.mts, rpc-live.mts, candidate-sdk.patch, out/run{1,2,3}.json, out/patched.json, out/rpc-live.json). A copy is on branch `agent/J-20261210-SDK-PERF-REPORT-MARKETLIFECYCLEPLANS` under `bench/reports/market-lifecycle-plans-2026-12-10/`.

Commands:
```
cd ~/agent-work/J-20261210-SDK-PERF-REPORT-MARKETLIFECYCLEPLANS-bench
SDK_DIR=<sdk wt> PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx fetch.mts out          # devnet dump
SDK_DIR=<sdk wt @8b1aa69> npx tsx bench.mts out/raw.json out/runN.json                            # x3 (base)
SDK_DIR=<patched wt> npx tsx bench.mts out/raw.json out/patched.json                              # candidate SDK patch
SDK_DIR=<sdk wt> PERCOLATOR_RPC_URL=https://api.devnet.solana.com npx tsx rpc-live.mts out/raw.json  # live RPC counts
```

Timing method:
- Each op: warmup, then 11 rounds over the full input set (real inputs rotated, so PDA bump searches vary like real markets).
- The figure is the median ns/op per run; the tables quote the median of 3 base runs (range in brackets).
- PDA searches are counted by wrapping `PublicKey.findProgramAddressSync`.

## Per-planner cost (base 8b1aa69)

| Planner (input) | median / call | PDA searches | RPC reads |
|---|---|---|---|
| `planReduceOnlyExit` (80 parseable real portfolios × asset 0 + each active leg asset) | **126.5 µs** [62–140] | 0 | 0 (sync) |
|  ↳ of which `parsePortfolioV17` | 99.9 µs [43–108] | | |
|  ↳ of which `buildRebalanceReduceIx` | 4.0 µs [2.1–4.6] | | |
| `buildRebalanceReduceIx` | 4.0 µs | 0 | 0 |
| `isClosedMarketTombstone` (105 real markets) | 50 ns [17–62] | 0 | 0 |
| `planCloseSlabAttempt`, real legs (105 markets; protocol fee + each asset's real creator-fee route) | 641 µs [379–779] | 1 | 0 |
| `planCloseSlabAttempt`, heavy (protocol fee + recredit + 4 payee legs + residue + escheat + 3 aux) | 9.9 ms [4.9–10.1] | 13 | 0 |
| `planPayeeGraceCloseSequenceV22` (protocol fee + 1 payee leg) | 1.61 ms [0.76–2.05] | 2 | 0 |
| one PDA search (`deriveVaultAuthority`, real markets) | 616 µs [543–686] | 1 | |
| async input `fetchCloseSlabAuxTailV22`, devnet markers (all empty) | 11.5 µs CPU | 0 | 1 `getAccountInfo` (0 with `marketData`) |
| async input `fetchCloseSlabAuxTailV22`, marker = ins + registry + 2 payees, 5 slots | 5.16 ms CPU [4.5–5.4] | 14 | +1 `getMultipleAccountsInfo` (5 keys) per 100 slots |

**Live RPC check (rpc-live.mts):** 6 devnet markets (3 per wrapper) each made exactly 1 `getAccountInfo` in `fetchCloseSlabAuxTailV22` without `marketData`. Wall time was 26–345 ms, and every call returned 0 aux metas.

**Devnet census:**
- 0/105 markets have a non-empty aux-rent marker.
- Creator-fee routes per slot: AdminSigned 110 (55 owed), Refused 5 (4 owed), Payee 2 (both owed).
- Slot counts: 102 markets have 1 slot, 3 have 5.
- 23 active legs across 80 parseable portfolios.

### 10k-portfolio synthetic resolve sweep

The input is 10k copies of a real 5NGg portfolio with 0–4 random active legs on assets 0–3 (one `planReduceOnlyExit` call per portfolio per asset).

| Sweep shape | base (median of 3) | candidate (harness) | **patched SDK** |
|---|---|---|---|
| per asset 0..3 (40k calls) | **4,102 ms** [3,294–5,678] | 158 ms [134–232] | **188 ms** |
| asset 0 only (10k calls) | 1,375 ms [724–1,723] | 56 ms [40–68] | 87 ms |
| all legs, one read per portfolio (`planReduceOnlyExitsAll`) | — | 111 ms [62–122] | — |
| `parsePortfolioV17` alone ×40k | 3,273 ms | — | — |
| `buildRebalanceReduceIx` alone ×20k | 90 ms | — | — |

## Top 3 costs and candidate patch

The patch is `candidate-sdk.patch` (4 files, +67/−15, against 8b1aa69). It is not pushed and there is no PR.

1. **A full portfolio parse for a 5-field read** (`market-lifecycle.ts:116`). The parse is ~80–97% of each `planReduceOnlyExit` call, and the sweep calls the planner once per asset, so each portfolio is parsed once per asset.
   - Patch: new `readPortfolioExitLegV17(data, assetIndex)` in `slab.ts`, using the same length guard (same message), the same `resolvePortfolioLayout(…, { parser: "parsePortfolioV17" })` discriminator guard, and the same leg walk (break on a short tail, first match wins). `planReduceOnlyExit` then calls it.
   - Result: 126.5 → 5.7 µs per call on real portfolios. The sweep goes 4.1 s → 0.19 s.
   - Optional: an all-legs helper (one read per portfolio, then a Map of asset to plan) brings the sweep to 0.11 s.
2. **The vault-authority PDA is derived again in the close plans.** `planCloseSlabAttempt` derives `["vault", market]`. Then `buildClaimCreatorFeeToPayeeIxsV22` (`creator-fee-payee-v22.ts:111`) derives it again for every payee leg, and `planPayeeGraceCloseSequenceV22` (`market-lifecycle.ts:416,423`) runs the attempt twice.
   - Patch: an optional `vaultAuthority` on the claim args; the planner passes its own; the grace sequence derives once and passes it to both attempts through a private `planCloseSlabAttemptWith`.
   - PDA searches: 4-payee plan 13 → 9 (9.9 → 6.1 ms), grace sequence 2 → 1 (1.61 → 0.54 ms). The real-leg plan stays at 1.
   - The payee PDA and payee ATA are still searched once per leg, because they are different addresses.
3. **Aux tail PDAs are derived twice** (`close-slab-aux-v22.ts:218` → `:170,171,179`). `closeSlabAuxAccountsV22(...).slice(2)` derives InsuranceUnits and the registry and then throws them away. `selectCloseSlabAuxTailV22` then derives InsuranceUnits and the registry again, plus every payee PDA it finds.
   - Patch: the fetch derives only the payee keys and passes them to `select` (new optional `creatorFeePayeeKeys`).
   - PDA searches drop from 2·(slots+2) to slots+2: 14 → 7 for 5 slots (5.2 → 2.5 ms). Same RPC keys and the same call count.
   - Today this saves nothing on devnet: 0/105 markers are non-empty.

### Identity check (outputs compared field by field)

What was compared: every instruction's programId, key order, signer and writable flags, and data hex. For `planReduceOnlyExit` also `reduceQ` and `side`; for the aux tail, metas, marker and missing count plus the RPC keys requested. Every throw's class and message was compared too.

| Check | cases | mismatches |
|---|---|---|
| `planReduceOnlyExit` vs lean: 291 real portfolios (incl. 211 that throw on disc 19) × truncations at 6 cuts + 20 byte-fuzz copies each + the 10k batch, assets 0–5 | 107,142 (34,356 throw) | **0** |
| all-legs helper vs per-asset calls | 78,513 | 0 |
| `planCloseSlabAttempt`, 315 arg sets × 13 variants (backing 3/0/−1, LP vault, grace, Token-2022, escheat w/o mint, no fee, AdminSigned, payee w/o keys, amount 0, secondary + signer aux) | 4,095 (1,962 throw) | 0 |
| `planPayeeGraceCloseSequenceV22`, same set | 4,095 (2,300 throw) | 0 |
| `fetchCloseSlabAuxTailV22`, 105 markets × 5 markers × 3 payee-owner states | 1,575 | 0 |

The harness candidate matched base on all 3 runs, and the patched SDK matched the candidate, so the patched SDK matches base.

Existing tests on the patched worktree:
```
npx vitest run --maxWorkers=4 test/market-lifecycle.test.ts test/market-lifecycle-program-diff.test.ts \
  test/market-lifecycle-unbacked-fee.test.ts test/market-lifecycle-partial-fee-backing.test.ts \
  test/reduce-only-exit-effq.test.ts test/creator-fee-payee-v22.test.ts test/close-slab-aux-v22.test.ts
```
7 files, 140/140 pass. `tsc --noEmit` exits 0. The full suite was not run (left to a merge gate if this becomes a change job).

## Not in scope, noted

- **planReduceOnlyExit throws on every 6kpg portfolio:** all 211 do, with "engine layout discriminator 19 !== 20" (known, see the CLOSEMARKETV3PORT note). The patch keeps that throw unchanged. Correctness belongs to the done jobs REDUCEONLYEXITEFFQ / CLOSEDTOMBSTONEPLANRUST.
- **planCloseSlabAttempt would throw on 55/105 devnet markets** that have an owed AdminSigned creator-fee pot, unless `feeBackingAtoms` is 0n. This is by design (only the live admin can claim).
- A per-process memo of `deriveVaultAuthority(programId, market)` would also remove repeated searches *across* calls (a keeper loop retrying CloseSlab). It is not in the patch.

## Recommendation

- If a keeper or app path adopts `planReduceOnlyExit` for the resolve sweep, ship patch 1, with the all-legs helper as an optional extra API. It is the only one of the 3 that matters at sweep scale.
- Patches 2 and 3 are small, safe constant-factor wins for the close flow, worth bundling into the same change job.
- No urgency while nothing calls these planners.

## Doubts

- **Load:** the Mac mini was at load 11–42, so absolute µs vary about 2× between runs (ranges shown). Ratios and PDA counts are stable across all 3 runs; the patched-SDK run was at load 14→42, so its numbers are pessimistic.
- **Synthetic portfolios:** the sweep batch uses one real template, so the legs are synthetic. Real devnet portfolios have 0–1 active legs (avg 0.29), fewer than the synthetic 0–4.
