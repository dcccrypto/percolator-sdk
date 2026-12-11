# Devnet account fixtures vs live devnet (J-20261211-SDK-REPORT-DEVNETACCTFIXTURESDRIFT)

Base: feat/v22-sdk-growth 7b18ba6f. Refetched read-only from https://api.devnet.solana.com at slot 532031192
(2026-12-11 21:01 UTC). Fixtures were captured at slot 456513856 (2026-04-19).

## Verdict

- No drift. All 3 accounts still exist, with the same owner, length, lamports and bytes. The common prefix has 0 differing bytes.
- No decode bug. With the current SDK decoders, the old and new bytes decode to the same values for every field.
- None of these fixtures shows the deployed v2.2 layout. They belong to two pre-v2.2 programs that have not been
  upgraded since before the capture:
  - Stake 6aJb1F9C: last deployed at slot 442912043. This id is not in the SDK's stake allowlist (v2.2 7Jrg…, v1 VmpV…).
  - Wrapper FxfD37s1: last deployed at slot 449756942. This is the legacy pre-PERC-118 wrapper.

  The tests already treat these fixtures as historical. The stake tests assert that the raw bytes are REFUSED. The
  v1d tests pin V1D legacy decoding. The deployed v2.2 stake pool (V5, 480 B) is covered by
  test/fixtures/devnet-stake-pool-v5-first-loss-20261120.json, which is a different file.
- One stale fixture metadata value: devnet-stake-pool.json `total_data_length` is 384, but the chain account is 352 B
  (= STAKE_POOL_SIZE_V1). The `fixtureBytes()` helper in test/account-decode.test.ts pads to 384. So the test
  "data length matches STAKE_POOL_SIZE_V2" passes only on the padded bytes. On the true live length it fails (see below).
- The V1D slab fixture's `_note` says the region after byte 1500 is empty. It is not: live bytes [1500,1594) hold the rest of the
  next_free freelist (u16 at 1082 + 2i = i+1, last = 0xFFFF). The fixture zeroes next_free[209..255]. No SDK decoder reads
  next_free entries. parseUsedIndices / parseAllAccounts / maxAccountIndex give the same results on both ([] / 0 / 256).

## Per fixture

| fixture | address | exists | owner match | len fixture/live | differing bytes | decoded field diffs |
|---|---|---|---|---|---|---|
| devnet-stake-pool.json | 6ZTM2QuizB13k3meXbdRETQsHL2LcGBnTd6QyhY2g54Q | yes | yes (6aJb1F9C…) | 352 (meta claims 384) / 352 | none | raw: both throw `StakePool invalid discriminator`; stamped-v2 decode: 0 diffs, all expected_decoded equal |
| devnet-stake-deposit.json | YLnUn8c7X74BA1aJbMstvjUsAx5wPknJVK8aSCTjR2y | yes | yes (6aJb1F9C…) | 152 / 152 | none | raw: both throw `StakeDeposit invalid discriminator` |
| devnet-wrapper-slab-v1d.json | 2swBcS47wkp19hMsLVAw1y1GihkP9EYAoLkPRQHX43dM | yes | yes (FxfD37s1…) | 1500 prefix (meta 65088) / 65088 | none in [0,1500); 48 nonzero bytes in [1500,1594) = freelist tail | detectSlabLayout v1/456/248/256 both; parseHeader/Config/Params/Engine: 0 diffs |

## Consuming tests (git grep fixture names)

- test/account-decode.test.ts (pool, deposit, slab)
- test/account-decode.killers.test.ts (pool, deposit, slab)
- test/account-decode.v1d-config-tail.test.ts (slab)
- test/account-decode.v1d-misdecode.test.ts (slab)
- test/account-decode.v1d-mutant-killers.test.ts (slab)

(test/v22-stake-v5-first-loss.test.ts appears in the grep only as a substring match. It loads a different, v5 fixture.)

Scratch runs. Each used `vitest run --maxWorkers=4` on the 5 files; the live runs used a throwaway worktree:

```
fixture bytes (base):                         Test Files 5 passed (5)  Tests 94 passed (94)
live bytes swapped into data_base64:          Test Files 5 passed (5)  Tests 94 passed (94)
live bytes + true pool length (352):          Tests 1 failed | 34 passed (35)   [account-decode.test.ts + killers]
  × account-decode: StakePool (devnet) > data length matches STAKE_POOL_SIZE_V2 (fixture predates the v3 H-1 field)
    AssertionError: expected 352 to be 384
```

The only test that passes on the fixture but fails against the chain:
test/account-decode.test.ts "data length matches STAKE_POOL_SIZE_V2".

## Recommendation (no fixture rewritten in this job)

1. Set devnet-stake-pool.json `total_data_length` to 352. Change the test to expect STAKE_POOL_SIZE_V1, and keep the
   "rejects: invalid discriminator" assertion (it still holds on the 352 B bytes). This is test-only and low priority.
2. Correct the V1D `_note`: the tail holds the freelist, not zeros. Or store bytes up to 1594 (the freelist end) so the
   prefix matches the chain. This is cosmetic: no decoder reads next_free.
3. Do not treat these three files as "what v2.2 looks like". For v2.2 decode trust, use the V5 stake fixture and the
   v2.2 census captures (6kpg / 5NGg) instead.

## Reproduce

```
npx tsx reports/devnet-acct-fixtures-drift/fetch.ts /tmp/live.json   # read-only getAccountInfo x3 + program/programdata
npx tsx reports/devnet-acct-fixtures-drift/diff.ts /tmp/live.json    # byte ranges + decoded field diffs
npx tsx reports/devnet-acct-fixtures-drift/tail.ts                   # freelist tail check (reads /tmp/J1211drift-live.json)
```
