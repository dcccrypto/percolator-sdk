# Lighthouse guard cost on SDK money-path txs (devnet, read-only) — 2026-12-09

SDK feat/v22-sdk-growth 6ab989c4, `src/runtime/lighthouse.ts`. No sends, no signing: `simulateTransaction` with
`sigVerify:false, replaceRecentBlockhash:true` on public devnet RPC. Raw output: `sim.json`, `scan.json` in the out dir.

## Setup
- Market: live v2.2 devnet wrapper 5NGgnU2j (the SDK's 6kpg id is idle), SOL slab 2xM857tp, trader 2Fbzdtdt
  (portfolio 9Jgxatm5, live long leg 16377 q), LP 7w7ZxPLs. Stake: SDK v22 stake 7JrgAUHi, depositor/pool from the
  newest landed stake Deposit.
- Ixs built with SDK builders (`buildIx` + `ACCOUNTS_*` + `encode*`, `depositAccounts` + `encodeStakeDeposit`).
- Tx shape = SDK `simulateOrSend`: legacy tx, `requestHeapFrame(128 KiB)` + `setComputeUnitLimit` + ix(s). Bytes =
  serialized size incl. 64 B per signature.
- Lighthouse shapes:
  - **fixture**: `test/lighthouse.test.ts` `makeLighthouseIx()` (1 ro key = slab, data `01 02 03`).
  - **AssertAccountInfo**: the shape actually seen on devnet: `06 00 00 <u64 lamports> 04|05`, 12 B, 1 key (the
    payer, already in the tx). Wallets inject it in pairs (>= lo, <= hi) — the "2x" row.

## Per-tx results (CU = unitsConsumed of the whole tx)

| tx | none: bytes / left | none: CU | +1 assert: bytes / left / CU | +2 asserts: bytes / left / CU | +fixture |
|---|---|---|---|---|---|
| deposit (1 USDC) | 416 / 816 | 31,186 ok | 464 / 768 / 31,706 ok | 480 / 752 / 32,226 ok | 455 B, fails 0x177f, 54,260 CU |
| withdraw (1 USDC) | 449 / 783 | 20,664 (fails 19 EngineStale: open leg) | 497 / 735 / — | 513 / 719 / — | 488 B |
| trade open (~$15) | 501 / 731 | 279,669 to failure (121 EngineLossStale) | 549 / 683 / — | 565 / 667 / — | 540 B |
| trade close (bare) | 501 / 731 | 148,434 to failure (19 EngineStale) | 549 / 683 / — | 565 / 667 / — | 540 B |
| trade close (2 cranks + close) | 539 / 693 | 349,741 ok | 587 / 645 / 350,256 ok | 603 / 629 / 350,829 ok | 578 B, fails 0x177f |
| stake deposit | 590 / 642 | 30,639 ok | 638 / 594 / 31,159 ok | 654 / 578 / 31,679 ok | 661 B (+71: slab key new), fails 0x177f |

- Lighthouse cost: **+48 B and ~520 CU for the first assert** (496 CU inside Lighthouse), **+16 B and ~520 CU per extra
  assert** on an account already in the tx; +32 B more for each new account key. Worst headroom measured: stake deposit
  with 2 asserts = 578 B left; worst CU: close with cranks + 2 asserts = 350,829 (of 1.4M). Neither limit is close.
- withdraw / open fail on devnet state before the appended Lighthouse ix runs (withdraw needs the leg closed first;
  open hit EngineLossStale / matcher 8002 stale mark depending on keeper timing). Their bytes are exact; their CU
  is the cost to the failure point; the Lighthouse add-on is the same ~520 CU/assert (it is a separate appended ix).
- The test fixture is not a realistic shape: it decodes as an account-key assertion against the slab, burns 23,050 CU
  and fails the tx with 0x177f (6015). Tests using it are fine for strip/detect logic, not for cost.

## Real devnet txs with Lighthouse

- Newest 2,000 signatures on L2TEx (about 11 h of devnet history, blockTime 1796812919..1796853348): 980 failed.
- Full fetch of 220 (failed first, newest first): 220/220 have a top-level Lighthouse ix; all 220 are failed txs.
- **Failed by Lighthouse: 0. Failed by Lighthouse with a code outside `LIGHTHOUSE_ERROR_CODES`: 0.**
  All 220 failed in program Arcj82… with 0x183c (an Anchor app code), after the Lighthouse ixs.
- SDK verdicts on those 220: `isLighthouseError(SendTransactionError msg)`, `isLighthouseError(bare err text)` and
  `isLighthouseFailureInLogs(logs)` gave 0 false positives and 0 false negatives.
- Every Lighthouse ix seen (440) is `disc 6 / 12 B / 1 key` (AssertAccountInfo lamports, a >= / <= pair).
- Limit: devnet Lighthouse traffic is one app (a card-game bot) with one assert shape, so this sample has no
  Lighthouse-originated failure to test the code set against. A real-wallet sample needs the other cluster (out of scope).

## Notes for a future spec (no code change here)
- `LIGHTHOUSE_ERROR_CODES` (lighthouse.ts:77-95) is exported but no classifier reads it. `isLighthouseError` decides by
  the `Program L2TEx… failed` log line (present in web3.js 1.99 `SendTransactionError.message`, last 10 logs) or the
  literal 0x1900/6400. A bare error string with 0x1771/0x177f etc. and no logs is not classified as Lighthouse.

## Rerun
```
cd <sdk checkout at 6ab989c4 or later, pnpm install>
git fetch origin agent/J-20261209-SDK-REPORT-LIGHTHOUSEGUARDCOST && git checkout FETCH_HEAD -- scripts/lighthouse-cost
SDK_DIR=$PWD npx tsx scripts/lighthouse-cost/measure.mts sim  /tmp/lh-cost       # ~3 min
SDK_DIR=$PWD npx tsx scripts/lighthouse-cost/measure.mts scan /tmp/lh-cost 200   # MAX_FETCH caps full fetches (default 220)
```
