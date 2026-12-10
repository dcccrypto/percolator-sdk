# specs/stake-parity.* vs percolator-stake v2.2 (2026-12-10)

SDK base: feat/v22-sdk-growth dbe129c (spec files unchanged since 8b1aa69 / 2a91014).
Stake read without cargo (git show from the local clone; fetched 2026-12-10):
- fb8fb6e8 = `fix/v22-stake-310-313-combined` head (v2.2 integration line, #358, 2026-12-08)
- b3c9d1c4 = `ci/v22-stake-workflow-1208` head (fb8fb6e + CI-only commits)
- `git diff fb8fb6e b3c9d1c -- src` is empty, so every line ref below holds for both SHAs.
- Control: 214c3e3 (the SHA the SDK static test pins). `StakePool` / `StakeDeposit` and the
  `unpack` arms are byte-identical 214c3e3 -> fb8fb6e (instruction.rs diff is doc-only; state.rs diff is
  wrapper-layout readers only). processor.rs has 2 account-tail changes, see B below.

Line refs: `src/state.rs`, `src/instruction.rs`, `src/processor.rs` at fb8fb6e (== b3c9d1c).

## A. Every spec entry

| spec entry | spec | Rust fb8fb6e / b3c9d1c | status |
|---|---|---|---|
| layout.reserved_start | 320 | `_reserved` @320, state.rs:147, assert :277 | OK |
| offsets.market_resolved | 329 | `_reserved[9]` u8, state.rs:649-656 | OK |
| offsets.hwm_enabled | 330 | `_reserved[10]` u8, state.rs:1391-1398 | OK |
| offsets.hwm_floor_bps | 331 | `_reserved[11..13]` u16, state.rs:1401-1410 | OK |
| offsets.epoch_high_water_tvl | 336 | `_reserved[16..24]` u64, state.rs:1414-1423 | OK |
| offsets.hwm_last_epoch | 344 | `_reserved[24..32]` u64, state.rs:1427-1436 | OK |
| offsets.tranche_enabled | 352 | `_reserved[32]` u8, state.rs:659-666 | OK |
| offsets.junior_balance | 353 | `_reserved[33..41]` u64, state.rs:670-679 | OK |
| offsets.junior_total_lp | 361 | `_reserved[41..49]` u64, state.rs:683-692 | OK |
| offsets.junior_fee_mult_bps | 369 | `_reserved[49..51]` u16, state.rs:696-705 | OK |
| offsets.total_recovered_from_wrapper | 384 | struct field u64, state.rs:175 (320+64) | OK |
| stake_deposit_size | 152 | `StakeDeposit` 8+32+32+8+8+64, state.rs:497-524 | OK |
| stake_pool_discriminator | SPOOL_V1 | state.rs:5 | OK |
| **stake_pool_size** | **408** | **480**, state.rs:239, assert :299 (v5 appends 408..480, :211-235; CURRENT_VERSION 5 :1205) | **STALE** |
| live_tags 0-2, 4-10, 12-16, 18-22, 24-30 (names) | as listed | unpack arms instruction.rs:863-1236; names = sdk_parity_fixtures.rs variant_name | OK |
| live_tags 3 FlushToInsurance, 23 RecoverFlushedInsurance | live | unpack still accepts (instruction.rs:953, :1051) but process() returns `DeprecatedV5` (34): processor.rs:432, :464; error.rs:117 | **STALE (dead in processor)** |
| **live_tags 31/32/33** | **absent** | SyncInsuranceDeployment instruction.rs:922 (0 B), ProposeDeployTarget :928 (2 B), CommitDeployTarget :936 (0 B) | **MISSING** |
| removed_tags | [11, 17] | no arm for 11 / 17 | OK |
| data lengths (not in spec) | - | tag 0: 16 or 23 B (:863); tag 1: 8 or 15 B (:901); tag 2: 8 (:942); 29: 8 (:1068); 30: 0 (:1062). Unchanged since 214c3e3; the SDK encoders match (killer test K-T03/T04) | OK, spec does not record them |
| account order / signer / writable (not in spec) | - | static harness at fb8fb6e: same handler lists as 214c3e3; 0 new mismatches (only the known tag-33 trailing clock) | OK for deposit/withdraw; see B for 29/30 |
| HAND-DERIVED.md | "spec unchanged", "errors not part of it", "replace once #301 merges to stake main" | v2.2 is not on stake main (main is the pre-v2.2 line); 480 and tags 31-33 have been true since v5 (Oct) | **STALE note** |

## B. Account-shape changes since the pinned 214c3e3 that no Rust-derived test sees

| change | Rust | builder | SDK today | caught by |
|---|---|---|---|---|
| tag 29 RecoverTerminalInsurance (claim): FEE_ONLY tail scan `take(2)`->`take(3)`; accepts the wrapper `InsuranceUnitsV20` PDA in any of the 3 tail slots (afr4, stake 08ed28d) | processor.rs:4586-4599 | `recoverTerminalInsuranceAccounts` / `buildRecoverTerminalInsuranceIx` (claim) | correct: appends units after token accounts, src/solana/stake.ts:2569-2570 | literal pin only: test/stake-account-lists-processor.test.ts:63. Static test is pinned to 214c3e3 and its parser does not read `take(N)`, so a Rust change here is invisible |
| tag 30 AdminCloseSlab (close): forwards `accounts[10..]` as the wrapper CloseSlab aux-PDA tail (prog #816, stake 42b40b6) | processor.rs:4935 | `adminCloseSlabAccounts` / `buildAdminCloseSlabIx` (close) | correct: `auxAccounts` appended writable, stake.ts:2638 | literal pin only: test/close-slab-aux-v22.test.ts:203. Parser does not read `accounts.get(N..)`; harness values identical at 214c3e3 and fb8fb6e |
| tag 13 InitTradingPool refuses a born-frozen market (50) | processor.rs:4172 | none (no SDK trading-pool deposit builder change) | n/a | n/a (error, not shape) |

## C. Builder impact

- deposit (tag 1, `depositAccounts`, `encodeStakeDeposit` / `encodeStakeDepositWithConsentV5`): no drift. Account list 14 (11 + fee_slab + v5 units + wrapper) equals the harness output at fb8fb6e; the #637 KNOWN entries no longer fire.
- withdraw (tag 2, `withdrawAccounts`, `encodeStakeWithdraw`): no drift (14 accounts, writable pool + deposit PDA).
- claim (tag 29): no drift in the SDK. The Rust change is guarded only by a literal pin (B row 1).
- close (tag 30): no drift in the SDK. Guarded only by a literal pin (B row 2).
- decoders (not a builder): `stake_pool_size` 408 is the v4 size. SDK v5 decoding uses `STAKE_POOL_SIZE_V5 = 480` (src/abi/v22-stake.ts:37). `STAKE_POOL_SIZE` (stake.ts:1821) still aliases V4.
- flush (tag 3) / recoverFlushed (tag 23): `flushToInsuranceAccounts` / `recoverFlushedInsuranceAccounts` build txs v2.2 always rejects with 34. Already in the static test's KNOWN_DEPRECATED.

## D. Which tests read the spec, and what they do with the stale entries

| test | entries read | effect |
|---|---|---|
| test/parity-fixtures.test.ts:182-275 | all tags, size, offsets, removed | asserts `STAKE_POOL_SIZE_V4 == spec.stake_pool_size` (:240) and literal offsets. **Fails if the spec is corrected to 480** |
| test/stake-parity-rust-static.test.ts:426-502 | live/removed tags, size, discriminator | asserts the spec is missing exactly 31/32/33 (:459) and spec size == 408 (:499). **Fails if corrected** (2 tests) |
| test/stake-parity-spec-killers.test.ts | deposit size, reserved_start, offsets | round-trips offsets through `decodeStakePool` on a v4 buffer; passes either way |
| scripts/check-parity-fixtures.mjs | whole file | runs `cargo run --bin sdk_parity_fixtures` in `../percolator-stake` (default branch, pre-v2.2) and only on PRs to main (see PARITYGATEPATHGAPS, 2026-12-10). Never compares v2.2 |

Measured: a spec copy corrected to fb8fb6e (480 + tags 31/32/33, saved as `stake-parity.fb8fb6e-corrected.json`) gives
3 failed / 35 passed across those 3 files (`run-consumers-corrected.log`). The base spec gives 83/83 across the 5 consumer files.
So the suite locks in the stale values. No test fails because the spec is stale.

## E. Money-path follow-ups (one line each)

1. SPEC-REGEN: set specs/stake-parity.json to stake fb8fb6e (stake_pool_size 480, add tags 31/32/33), rewrite HAND-DERIVED.md, and flip parity-fixtures.test.ts:240 to `STAKE_POOL_SIZE_V5` and rust-static :459/:499 to assert "no missing tags" and "480"; done = the 3 tests above pass on the corrected spec.
2. STATIC-REPIN: repin test/fixtures/stake to fb8fb6e and teach the parser `rest.iter().take(N)` tails and `accounts.get(N..)` forwarding, so tag 29 FEE_ONLY (processor.rs:4586) and tag 30 aux tail (:4935) are diffed against `recoverTerminalInsuranceAccounts` / `adminCloseSlabAccounts`; done = mutating either Rust line fails the test.
3. DEAD-TAGS: mark tags 3/23 dead in the spec (a `deprecated_tags: [3, 23]` field) and make `flushToInsuranceAccounts` / `recoverFlushedInsuranceAccounts` throw or carry @deprecated with error 34 (processor.rs:432/:464); done = a test fails if either builder returns metas silently.

No SDK builder is wrong today. Every drift is in the spec record and in the tests that pin it.

## Rerun

```
# 1) fixtures for a stake SHA (no cargo)
S=~/agent-work/percolator-stake; H=fb8fb6e; D=<out>/fix-$H; mkdir -p $D
git -C $S show "${H}:src/instruction.rs" > $D/instruction.rs.txt
git -C $S show "${H}:src/processor.rs" > $D/processor.rs.txt
git -C $S show "${H}:src/bin/sdk_parity_fixtures.rs" > $D/sdk_parity_fixtures.rs.txt
git -C $S show "${H}:src/state.rs" | sed -n 1,300p > $D/state-1-300.rs.txt
# 2) static harness (copy of test/stake-parity-rust-static.test.ts + env hooks)
cp reports/stake-parity-spec-drift/zz-scratch-stakeparity-head.test.ts test/
STAKE_FIX_DIR=$D STAKE_DUMP=<out>/found-$H.json STAKE_VALUES=<out>/values-$H.json \
  npx vitest run --maxWorkers=4 test/zz-scratch-stakeparity-head.test.ts ; rm test/zz-scratch-stakeparity-head.test.ts
# 3) consumers on base
npx vitest run --maxWorkers=4 test/stake-parity-rust-static.test.ts test/stake-parity-spec-killers.test.ts \
  test/parity-fixtures.test.ts test/stake-account-lists-processor.test.ts test/close-slab-aux-v22.test.ts
```
Results: 214c3e3 / fb8fb6e / b3c9d1c each 28/28; values-fb8fb6e.json == values-b3c9d1c.json == values-214c3e3.json;
found = 1 known entry (tag 33 trailing clock). Consumers on base 83/83. Corrected spec 3 failed / 35 passed.
Extraction reproduces the pinned 214c3e3 fixture sha256 values exactly (4/4).
