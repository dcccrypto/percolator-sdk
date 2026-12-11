# quoteStakeWithdrawNowV5 vs stake process_withdraw on devnet (J-20261211)

SDK base `feat/v22-sdk-growth` 7b18ba6f. Oracle transliterated from percolator-stake `fix/v22-stake-310-313-combined` fb8fb6e
(the v5 withdraw arm is the same in deployed 53f54803: `processor.rs:1617-1624` there). No cargo. Read-only public devnet RPC.

## Read

| stake program | slots (gPA .. aux) | accounts | v5 pools (480 B) | deposit records (152 B) | live records | non-zero LP records |
|---|---|---|---|---|---|---|
| 7JrgAUHi (SDK `PROGRAM_IDS_DEVNET_V22.vault`) | 532006873..532006965 | 99 | 52 (23 FIRST_LOSS, 29 FEE_ONLY, 4 tranche) | 47 | 38 | 38 |
| A6DVNubv (v2.1-RC, live v5) | 532006979..532007043 | 19 | 8 (2 FIRST_LOSS, 6 FEE_ONLY) | 11 | 6 | 6 |

The table counts 60 pools and 44 positions. Every position has a pool (0 orphans). There were 0 pool decode failures, in both the SDK `decodeStakePoolV5` and the oracle. The 14 deposit-record failures are all `is_initialized == 0`: closed records, not a decode bug. `decodeInsuranceUnitsV20` agrees with the oracle's `read_wrapper_ins_units` (state.rs:457) on all 11 ledgers that exist. 4 FIRST_LOSS pools have units deployed (`units_stake > 0`).

Of the 44 positions, 33+4 have a burnable LP of 0. The burnable LP is min(`deposit.lp_amount`, LP ATA balance), and these are the 1,000 dead-share records with an empty ATA. That leaves 7 positions that price a real burn: 3 that the full burn fits and 4 where the liquid cap binds.

## Oracle (file:line, fb8fb6e)

- `total_pool_value` state.rs:1464. `deployed_value` math.rs:761. `pool_value_v5` math.rs:796.
- `calc_collateral_for_withdraw` math.rs:108: floor(L*(pv+1)/(S+1)), with VIRTUAL_* = 1 at math.rs:39-40.
- `liquid_withdrawal_ok` math.rs:857.
- The arm is processor.rs:1658-1688. The cap `L <= deposit.lp_amount` is at processor.rs:1555, and ZeroAmount is at processor.rs:1720.

## Result: 2 mismatches, both in the dangerous direction (quote > what the program can pay), each 1-3 atoms

| position (StakeDeposit) | pool | liquidCap | SDK maxLpNow | SDK maxCollateralNow | program pays for maxLpNow | most any burn pays | over-quote |
|---|---|---|---|---|---|---|---|
| 9CKzdvpV… (7Jrg) | CcRu14fp… | 625,674,026 | 127,243,994 | 625,674,026 | 625,674,023 | 625,674,023 (maxLpNow+1 is refused with 36) | 3 atoms |
| EbcxJusG… (A6DV) | 4EGE73Z8… | 500,564 | 470,079 | 500,564 | 500,563 | 500,563 | 1 atom |

Cause: `src/abi/v22-stake.ts:676` sets `maxCollateralNow = min(redeemable, liquidCap)`. When the cap binds, the program pays `floor(maxLpNow*(pv+1)/(S+1))` (math.rs:108). That is below the cap whenever pv/S > 1, so no burn of any size pays `liquidCap`. `deferred` is understated by the same number of atoms.

The rounding direction is floor on both sides. The pool keeps the dust and the leaver gets less than the "up to X now" line. Funds are never at risk: the program pays floor, and `maxLpNow` is exactly the program's largest accepted burn on all 4 cap-binding rows. The overshoot is bounded by ceil(pv/S) - 1 atoms per quote.

All other fields match on all 44 positions:
- `redeemable` matches 44/44.
- `maxLpNow` equals the oracle's largest accepted burn 7/7.
- The full-burn payout matches 3/3 where the cap does not bind.
- `capBinds` matches 4/4.

The raw bytes (pool, units, deposit) for both mismatch rows are in `overquote-fixtures.jsonl`.

## Failing-first test (recorded fixture)

`overquote-failing-first.test.ts.txt`. To rerun it, copy it to `test/swq-overquote-devnet.test.ts` and copy the fixture to `test/swq-overquote-fixtures.jsonl`.

- On base 7b18ba6f: 2/2 fail. Expected 625674023n, received 625674026n. Expected 500563n, received 500564n.
- With the scratch fix (`maxCollateralNow = floor(maxLpNow*(pv+1)/(S+1))` when the cap binds): 2/2 pass. `test/stake-withdraw-quote.test.ts` 6/6 and `test/mixed-slot-atomic-read.test.ts` 18/18 also pass. The fix was reverted.

No src edit and no PR. Open PR #639 (head b692ed6d, CONFLICTING since 2026-11-20) edits `src/abi/v22-stake.ts` `quoteStakeWithdrawNowV5`, and it does not change this rounding.

## Self-test

`--plant` switches the oracle's `calc_collateral_for_withdraw` to ceil (see `plant.log`, fresh read at slots 532007399..532007540). It flags 4 rows: `redeemable` is off by 1 on 4 rows, and on 7XZCPz the SDK's `maxLpNow` is "refused with 36". So the diff detects a 1-atom rounding change.

## Not covered by these accounts

- Insurance reading: the program refreshes `snap_free` in the transaction (`v5_read_units` -> `cpi_refresh_ins_units`). The harness priced both the SDK and the oracle at the stored snapshot. Snapshots are up to about 17.5M slots old (snap 514486211). That is an input difference, not math: the SDK's `liveInsurance` argument covers it, and it was not compared here.
- Fee pre-accrual (processor.rs:1511 `pre_accrue_fee_modes`): vault == liquid on all 60 pools, so it is a no-op on today's devnet and was not exercised.
- Tranche pools: there are 4, all with 0 burnable LP. The SDK quote has no senior/junior branch. That class is untested.
- Maturity gate and HWM: 0 pools have HWM. The maturity gate is in fb8fb6e but not in deployed 53f54803. Neither is modelled.

## Commands

```
cd ~/agent-work/J-20261211-SDK-REPORT-STAKEWITHDRAWQUOTEDEVNET-harness   # node_modules -> SDK worktree node_modules
SDK_DIR=<sdk worktree> PERCOLATOR_RPC_URL=https://api.devnet.solana.com ./node_modules/.bin/tsx run.mts out           # real
SDK_DIR=<sdk worktree> PERCOLATOR_RPC_URL=https://api.devnet.solana.com ./node_modules/.bin/tsx run.mts out --plant   # self-test
npx vitest run --maxWorkers=4 test/swq-overquote-devnet.test.ts
```
